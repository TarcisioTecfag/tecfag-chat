import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
import * as schema from "../src/db/schema";
import {
  DEFAULT_ADMIN_PERMISSIONS,
  ROLE_PRESETS,
  normalizeGroupPermissions,
} from "../src/lib/rbac";
import {
  OWN_CONVERSATIONS_PRESET,
  VENDEDOR_MINE_AND_QUEUE_PRESET,
  canReadConversation,
  isConversationLookupReadOnly,
  type ConversationPrincipal,
} from "../src/lib/access-control/conversation-policy";
import { resolveNewConversationAssignment } from "../src/lib/contacts/new-conversation-assignment";

function makeSellerSession(
  overrides: Partial<{
    tenantId: string;
    operatorId: string;
    operatorName: string;
    chatOverrides: Partial<NonNullable<ConversationPrincipal["permissions"]>["chat"]>;
    allowedChannels: string[];
  }> = {},
) {
  const tenantId = overrides.tenantId ?? "tenant-meta";
  const operatorId = overrides.operatorId ?? "op-denise";
  const operatorName = overrides.operatorName ?? "Denise Gomes";
  const perms = normalizeGroupPermissions({
    permissions: ROLE_PRESETS.vendedor.permissions,
  });
  return {
    tenantId,
    operator: {
      id: operatorId,
      role: "agent" as const,
      name: operatorName,
      groupId: "group-vendedor",
    },
    permissions: {
      ...perms,
      chat: {
        ...perms.chat,
        ...VENDEDOR_MINE_AND_QUEUE_PRESET,
        canCaptureChat: true,
        ...overrides.chatOverrides,
      },
      contacts: {
        ...perms.contacts,
        contactScope: "all" as const,
        canCreateContact: true,
      },
      crm: {
        ...perms.crm,
        canViewCrm: true,
        canViewAllDeals: true,
        canCreateDeals: true,
        canEditDeals: true,
      },
    },
    accessGroup: {
      allowedChannels: overrides.allowedChannels ?? ["whatsapp"],
    },
  };
}

describe("resolveNewConversationAssignment: política de atribuição em contatos/conversas novas", () => {
  test("Vendedor (restrictToOwnChats=true, Meta) recebe atribuição direta em meus nos 3 fluxos de criação", () => {
    const seller = makeSellerSession();

    for (const origin of [
      "contact_create",
      "contact_conversation_start",
      "deal_conversation_ensure",
    ] as const) {
      const decision = resolveNewConversationAssignment({
        session: seller,
        mainChannel: "whatsapp",
        requiresExplicitCapture: true,
        origin,
        explicitAutoCapture: false,
      });
      expect(decision.assignToCreator).toBe(true);
      expect(decision.operatorId).toBe("op-denise");
      expect(decision.queueState).toBe("meus");
      expect(decision.canReadOwnMine).toBe(true);
      expect(decision.canReadUnassignedQueue).toBe(false);
    }
  });

  test("Operador sem canCaptureChat (ex.: Marketing) continua caindo com segurança na fila em tenant Meta", () => {
    const marketingPerms = normalizeGroupPermissions({
      permissions: ROLE_PRESETS.marketing.permissions,
    });
    const marketingSession = {
      tenantId: "tenant-meta",
      operator: { id: "op-mkt", role: "agent", name: "Marketing" },
      permissions: marketingPerms,
      accessGroup: { allowedChannels: ["whatsapp"] },
    };

    const decision = resolveNewConversationAssignment({
      session: marketingSession,
      mainChannel: "whatsapp",
      requiresExplicitCapture: true,
      origin: "contact_create",
    });
    expect(decision.assignToCreator).toBe(false);
    expect(decision.operatorId).toBeNull();
    expect(decision.queueState).toBe("fila");
  });

  test("Operador sem acesso ao canal escolhido (ex.: Instagram bloqueado no grupo) não recebe atribuição em meus", () => {
    const seller = makeSellerSession({ allowedChannels: ["whatsapp"] });
    const decision = resolveNewConversationAssignment({
      session: seller,
      mainChannel: "instagram",
      requiresExplicitCapture: true,
      origin: "contact_create",
    });
    expect(decision.assignToCreator).toBe(false);
    expect(decision.operatorId).toBeNull();
    expect(decision.queueState).toBe("fila");
  });

  test("Admin com acesso à fila mantém captura explícita em deal_conversation_ensure quando envia autoCapture:false, mas recebe direto em contact_create", () => {
    const adminSession = {
      tenantId: "tenant-meta",
      operator: { id: "op-admin", role: "admin", name: "Admin" },
      permissions: structuredClone(DEFAULT_ADMIN_PERMISSIONS),
    };

    const onContactCreate = resolveNewConversationAssignment({
      session: adminSession,
      mainChannel: "whatsapp",
      requiresExplicitCapture: true,
      origin: "contact_create",
    });
    expect(onContactCreate.assignToCreator).toBe(true);
    expect(onContactCreate.queueState).toBe("meus");

    const onDealEnsureExplicitFalse = resolveNewConversationAssignment({
      session: adminSession,
      mainChannel: "whatsapp",
      requiresExplicitCapture: true,
      origin: "deal_conversation_ensure",
      explicitAutoCapture: false,
    });
    expect(onDealEnsureExplicitFalse.assignToCreator).toBe(false);
    expect(onDealEnsureExplicitFalse.queueState).toBe("fila");
  });

  test("Tenant Baileys (requiresExplicitCapture=false, ex.: Valem) preserva atribuição direta ao criador", () => {
    const valemAgent = makeSellerSession({
      tenantId: "valem",
      chatOverrides: { ...OWN_CONVERSATIONS_PRESET, canCaptureChat: false },
    });
    const decision = resolveNewConversationAssignment({
      session: valemAgent,
      mainChannel: "whatsapp",
      requiresExplicitCapture: false,
      origin: "contact_create",
    });
    expect(decision.assignToCreator).toBe(true);
    expect(decision.operatorId).toBe("op-denise");
    expect(decision.queueState).toBe("meus");
  });
});

describe.skipIf(!process.env.PGLITE_TEST_MODULE)(
  "Integração PostgreSQL (PGlite): criação de contato/conversa nova atribui direto ao vendedor sem roubar conversas existentes",
  () => {
    let pg: { exec: (sql: string) => Promise<unknown>; close: () => Promise<void> } | null = null;
    let db: ReturnType<typeof import("drizzle-orm/pglite").drizzle<typeof schema>>;
    let contactsPost: (args: { request: Request }) => Promise<Response>;
    let contactConversationsPost: (args: {
      request: Request;
      params: { contactId: string };
    }) => Promise<Response>;
    let dealConversationsPost: (args: {
      request: Request;
      params: { dealId: string };
    }) => Promise<Response>;
    let activeSession: unknown;

    const sellerSession = makeSellerSession({
      tenantId: "tenant-meta",
      operatorId: "op-denise",
      operatorName: "Denise Gomes",
    });

    const marketingSession = {
      tenantId: "tenant-meta",
      operator: { id: "op-mkt", role: "agent", name: "Marketing User" },
      permissions: {
        ...normalizeGroupPermissions({ permissions: ROLE_PRESETS.marketing.permissions }),
        contacts: {
          contactScope: "all" as const,
          canCreateContact: true,
          canEditContact: true,
          canDeleteContact: false,
          canExportContacts: false,
        },
        crm: {
          ...normalizeGroupPermissions({ permissions: ROLE_PRESETS.marketing.permissions }).crm,
          canViewCrm: true,
          canViewAllDeals: true,
          canCreateDeals: true,
          canEditDeals: true,
        },
      },
      accessGroup: { allowedChannels: ["whatsapp"] },
    };

    const adminSession = {
      tenantId: "tenant-meta",
      operator: { id: "op-admin", role: "admin", name: "Admin Meta" },
      permissions: structuredClone(DEFAULT_ADMIN_PERMISSIONS),
    };

    const valemSellerSession = makeSellerSession({
      tenantId: "tenant-baileys",
      operatorId: "op-valem",
      operatorName: "Vendedor Valem",
    });

    beforeAll(async () => {
      const pglite = await import(process.env.PGLITE_TEST_MODULE!);
      const { PGlite } = pglite;
      mock.module("@electric-sql/pglite", () => pglite);
      const { drizzle } = await import("drizzle-orm/pglite");
      pg = new PGlite();
      db = drizzle(pg, { schema });
      const { generateDrizzleJson, generateMigration } = await import("drizzle-kit/api");
      const statements = await generateMigration(
        generateDrizzleJson({}),
        generateDrizzleJson(schema),
      );
      for (const statement of statements) await pg.exec(statement);
      for (const file of [
        "0024_customer_identity_guards.sql",
        "0043_contact_phone_mobile_identity.sql",
      ]) {
        await pg.exec(
          await readFile(new URL(`../src/db/migrations/${file}`, import.meta.url), "utf8"),
        );
      }

      mock.module("../src/db", () => ({
        db,
        client: () => {
          throw new Error("Conexões externas são proibidas nesta suíte.");
        },
      }));
      const authModule = await import("../src/lib/auth-session");
      activeSession = sellerSession;
      mock.module("../src/lib/auth-session", () => ({
        ...authModule,
        requireSession: async () => ({ session: activeSession }),
      }));

      await db.insert(schema.tenants).values([
        { id: "tenant-meta", name: "Tenant Meta", slug: "tenant-meta", connectionType: "meta" },
        {
          id: "tenant-baileys",
          name: "Tenant Baileys",
          slug: "tenant-baileys",
          connectionType: "baileys",
        },
      ]);
      await db.insert(schema.channelConfigs).values([
        { id: "cc-meta", tenantId: "tenant-meta", activeProvider: "meta" },
        { id: "cc-baileys", tenantId: "tenant-baileys", activeProvider: "baileys" },
      ]);
      await db.insert(schema.operators).values([
        {
          id: "op-denise",
          tenantId: "tenant-meta",
          name: "Denise Gomes",
          email: "denise@meta.test",
          passwordHash: "hash",
          role: "agent",
        },
        {
          id: "op-outro",
          tenantId: "tenant-meta",
          name: "Outro Vendedor",
          email: "outro@meta.test",
          passwordHash: "hash",
          role: "agent",
        },
        {
          id: "op-mkt",
          tenantId: "tenant-meta",
          name: "Marketing User",
          email: "mkt@meta.test",
          passwordHash: "hash",
          role: "agent",
        },
        {
          id: "op-admin",
          tenantId: "tenant-meta",
          name: "Admin Meta",
          email: "admin@meta.test",
          passwordHash: "hash",
          role: "admin",
        },
        {
          id: "op-valem",
          tenantId: "tenant-baileys",
          name: "Vendedor Valem",
          email: "vendedor@baileys.test",
          passwordHash: "hash",
          role: "agent",
        },
      ]);
      await db.insert(schema.crmPipelines).values([
        { id: "pipe-meta", tenantId: "tenant-meta", name: "FUNIL MÁQUINAS" },
        { id: "pipe-baileys", tenantId: "tenant-baileys", name: "FUNIL VALEM" },
      ]);
      await db.insert(schema.crmStages).values([
        {
          id: "stg-meta",
          tenantId: "tenant-meta",
          pipelineId: "pipe-meta",
          name: "NOVO",
          orderIndex: 0,
        },
        {
          id: "stg-baileys",
          tenantId: "tenant-baileys",
          pipelineId: "pipe-baileys",
          name: "NOVO",
          orderIndex: 0,
        },
      ]);

      const contactsRoute = await import("../src/routes/api/contacts");
      contactsPost = (
        contactsRoute.Route.options as unknown as {
          server: { handlers: { POST: (args: { request: Request }) => Promise<Response> } };
        }
      ).server.handlers.POST;
      const contactConvRoute = await import("../src/routes/api/contacts/$contactId/conversations");
      contactConversationsPost = (
        contactConvRoute.Route.options as unknown as {
          server: {
            handlers: {
              POST: (args: {
                request: Request;
                params: { contactId: string };
              }) => Promise<Response>;
            };
          };
        }
      ).server.handlers.POST;
      const dealConvRoute = await import("../src/routes/api/crm/deals/$dealId/conversations");
      dealConversationsPost = (
        dealConvRoute.Route.options as unknown as {
          server: {
            handlers: {
              POST: (args: { request: Request; params: { dealId: string } }) => Promise<Response>;
            };
          };
        }
      ).server.handlers.POST;
    }, 120000);

    afterAll(async () => {
      mock.restore();
      if (pg) await pg.close();
    });

    test("POST /api/contacts por Vendedor em tenant Meta cria contato e conversa direto em meus (operável sem pedir transferência)", async () => {
      activeSession = sellerSession;
      await db.insert(schema.crmDeals).values({
        id: "deal-denise-new-contact",
        tenantId: "tenant-meta",
        title: "Cliente Telefone Denise",
        pipelineId: "pipe-meta",
        stageId: "stg-meta",
        operatorId: "op-denise",
        status: "open",
      });
      const response = await contactsPost({
        request: new Request("http://localhost/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Cliente Telefone Denise",
            phone: "(11) 99230-9252",
            channel: "whatsapp",
            dealId: "deal-denise-new-contact",
          }),
        }),
      });

      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data.queueState).toBe("meus");

      const [contactRow] = await db
        .select()
        .from(schema.contacts)
        .where(
          and(eq(schema.contacts.tenantId, "tenant-meta"), eq(schema.contacts.id, data.contactId)),
        );
      expect(contactRow.walletOperatorId).toBe("op-denise");
      expect(contactRow.responsibleName).toBe("Denise Gomes");

      const [convRow] = await db
        .select()
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.tenantId, "tenant-meta"),
            eq(schema.conversations.id, data.conversationId),
          ),
        );
      expect(convRow.queueState).toBe("meus");
      expect(convRow.operatorId).toBe("op-denise");
      expect(convRow.lastMessageText).toBe("Contato criado e atendimento iniciado.");

      // Vendedor tem acesso operacional imediato (não cai em Somente Leitura)
      expect(
        canReadConversation(sellerSession, {
          id: convRow.id,
          tenantId: "tenant-meta",
          operatorId: convRow.operatorId,
          queueState: convRow.queueState,
          mainChannel: contactRow.mainChannel,
        }),
      ).toBe(true);
      expect(
        isConversationLookupReadOnly(sellerSession, {
          id: convRow.id,
          tenantId: "tenant-meta",
          operatorId: convRow.operatorId,
          queueState: convRow.queueState,
          mainChannel: contactRow.mainChannel,
        }),
      ).toBe(false);
    });

    test("POST /api/contacts por operador sem canCaptureChat continua enviando para fila em tenant Meta", async () => {
      activeSession = marketingSession;
      await db.insert(schema.crmDeals).values({
        id: "deal-mkt-new-contact",
        tenantId: "tenant-meta",
        title: "Lead Cadastro MKT",
        pipelineId: "pipe-meta",
        stageId: "stg-meta",
        operatorId: "op-mkt",
        status: "open",
      });
      const response = await contactsPost({
        request: new Request("http://localhost/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Lead Cadastro MKT",
            phone: "(11) 98111-2233",
            channel: "whatsapp",
            dealId: "deal-mkt-new-contact",
          }),
        }),
      });

      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data.queueState).toBe("fila");

      const [convRow] = await db
        .select()
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.tenantId, "tenant-meta"),
            eq(schema.conversations.id, data.conversationId),
          ),
        );
      expect(convRow.queueState).toBe("fila");
      expect(convRow.operatorId).toBeNull();
    });

    test("POST /api/contacts em tenant Baileys (Valem) preserva atribuição direta ao criador", async () => {
      activeSession = valemSellerSession;
      await db.insert(schema.crmDeals).values({
        id: "deal-valem-new-contact",
        tenantId: "tenant-baileys",
        title: "Cliente Valem",
        pipelineId: "pipe-baileys",
        stageId: "stg-baileys",
        operatorId: "op-valem",
        status: "open",
      });
      const response = await contactsPost({
        request: new Request("http://localhost/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Cliente Valem",
            phone: "(14) 99777-8899",
            channel: "whatsapp",
            dealId: "deal-valem-new-contact",
          }),
        }),
      });

      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data.queueState).toBe("meus");

      const [convRow] = await db
        .select()
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.tenantId, "tenant-baileys"),
            eq(schema.conversations.id, data.conversationId),
          ),
        );
      expect(convRow.operatorId).toBe("op-valem");
      expect(convRow.queueState).toBe("meus");
    });

    test("POST /api/contacts/:id/conversations por Vendedor (autoCapture:false) cria conversa NOVA direto em meus, mas NÃO rouba conversas pré-existentes", async () => {
      activeSession = sellerSession;

      // 1) Contato recém-criado via CRM sem conversa ainda (sem carteira)
      await db.insert(schema.contacts).values({
        id: "cont-no-conv-1",
        tenantId: "tenant-meta",
        name: "Contato CRM Sem Conversa",
        phone: "5511977771111",
        mainChannel: "whatsapp",
        walletOperatorId: null,
        responsibleName: "Na Fila",
      });
      await db.insert(schema.crmDeals).values({
        id: "deal-no-conv-1",
        tenantId: "tenant-meta",
        title: "Negócio Novo Vendedor",
        pipelineId: "pipe-meta",
        stageId: "stg-meta",
        operatorId: "op-denise",
        status: "open",
      });
      await db.insert(schema.crmDealContacts).values({
        id: "dc-no-conv-1",
        tenantId: "tenant-meta",
        dealId: "deal-no-conv-1",
        contactId: "cont-no-conv-1",
        role: "buyer",
        isPrimary: true,
      });

      const resNew = await contactConversationsPost({
        request: new Request("http://localhost/api/contacts/cont-no-conv-1/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dealId: "deal-no-conv-1", autoCapture: false }),
        }),
        params: { contactId: "cont-no-conv-1" },
      });

      expect(resNew.status).toBe(201);
      const bodyNew = await resNew.json();
      expect(bodyNew.created).toBe(true);
      expect(bodyNew.readOnly).toBe(false);
      expect(bodyNew.queueState).toBe("meus");

      const [createdConv] = await db
        .select()
        .from(schema.conversations)
        .where(eq(schema.conversations.id, bodyNew.conversationId));
      expect(createdConv.operatorId).toBe("op-denise");
      expect(createdConv.queueState).toBe("meus");

      const [updatedContact] = await db
        .select()
        .from(schema.contacts)
        .where(eq(schema.contacts.id, "cont-no-conv-1"));
      expect(updatedContact.walletOperatorId).toBe("op-denise");
      expect(updatedContact.responsibleName).toBe("Denise Gomes");

      // 2) Contato sem conversa mas já na carteira de OUTRO vendedor: inicia conversa em meus sem sobrescrever a carteira alheia
      await db.insert(schema.contacts).values({
        id: "cont-other-wallet",
        tenantId: "tenant-meta",
        name: "Contato Carteira Alheia",
        phone: "5511977772222",
        mainChannel: "whatsapp",
        walletOperatorId: "op-outro",
        responsibleName: "Outro Vendedor",
      });
      await db.insert(schema.crmDeals).values({
        id: "deal-other-wallet",
        tenantId: "tenant-meta",
        title: "Negócio Peças",
        pipelineId: "pipe-meta",
        stageId: "stg-meta",
        operatorId: "op-denise",
        status: "open",
      });
      await db.insert(schema.crmDealContacts).values({
        id: "dc-other-wallet",
        tenantId: "tenant-meta",
        dealId: "deal-other-wallet",
        contactId: "cont-other-wallet",
        role: "buyer",
        isPrimary: true,
      });

      const resOtherWallet = await contactConversationsPost({
        request: new Request("http://localhost/api/contacts/cont-other-wallet/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dealId: "deal-other-wallet", autoCapture: false }),
        }),
        params: { contactId: "cont-other-wallet" },
      });
      expect(resOtherWallet.status).toBe(201);
      const [otherWalletAfter] = await db
        .select()
        .from(schema.contacts)
        .where(eq(schema.contacts.id, "cont-other-wallet"));
      expect(otherWalletAfter.walletOperatorId).toBe("op-outro");

      // 3) Conversa PRÉ-EXISTENTE em fila ou com outro vendedor continua 100% protegida (Somente Leitura)
      await db.insert(schema.contacts).values({
        id: "cont-existing-fila",
        tenantId: "tenant-meta",
        name: "Lead Já Na Fila",
        phone: "5511977773333",
        mainChannel: "whatsapp",
        walletOperatorId: null,
        responsibleName: "Na Fila",
      });
      await db.insert(schema.conversations).values({
        id: "conv-existing-fila",
        tenantId: "tenant-meta",
        contactId: "cont-existing-fila",
        queueState: "fila",
        operatorId: null,
      });

      const resExistingFila = await contactConversationsPost({
        request: new Request("http://localhost/api/contacts/cont-existing-fila/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ autoCapture: false }),
        }),
        params: { contactId: "cont-existing-fila" },
      });
      expect(resExistingFila.status).toBe(200);
      const bodyExisting = await resExistingFila.json();
      expect(bodyExisting.lookupReadOnly).toBe(true);
      expect(bodyExisting.readOnly).toBe(true);
      expect(bodyExisting.queueState).toBe("fila");

      const [filaConvAfter] = await db
        .select()
        .from(schema.conversations)
        .where(eq(schema.conversations.id, "conv-existing-fila"));
      expect(filaConvAfter.operatorId).toBeNull();
      expect(filaConvAfter.queueState).toBe("fila");
    });

    test("POST /api/crm/deals/:dealId/conversations (ensure:true, autoCapture:false) atribui direto para Vendedor e preserva fila explícita para Admin", async () => {
      // 1) Vendedor (restrictToOwnChats=true): não trava em fila/Somente Leitura
      activeSession = sellerSession;
      await db.insert(schema.crmDeals).values({
        id: "deal-ensure-seller",
        tenantId: "tenant-meta",
        title: "Card Vendedor Sem Conversa",
        pipelineId: "pipe-meta",
        stageId: "stg-meta",
        operatorId: "op-denise",
        status: "open",
      });

      const resSeller = await dealConversationsPost({
        request: new Request("http://localhost/api/crm/deals/deal-ensure-seller/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ensure: true,
            autoCapture: false,
            name: "Cliente Card Vendedor",
            phone: "(11) 96666-1234",
          }),
        }),
        params: { dealId: "deal-ensure-seller" },
      });

      expect(resSeller.status).toBe(201);
      const sellerData = await resSeller.json();
      expect(sellerData.queueState).toBe("meus");
      expect(sellerData.readOnly).toBe(false);
      expect(sellerData.lookupReadOnly).toBe(false);

      const [sellerConv] = await db
        .select()
        .from(schema.conversations)
        .where(eq(schema.conversations.id, sellerData.conversationId));
      expect(sellerConv.operatorId).toBe("op-denise");
      expect(sellerConv.queueState).toBe("meus");

      // 2) Admin (com acesso à fila) pedindo explicitamente autoCapture:false mantém fila
      activeSession = adminSession;
      await db.insert(schema.crmDeals).values({
        id: "deal-ensure-admin",
        tenantId: "tenant-meta",
        title: "Card Admin Legado",
        pipelineId: "pipe-meta",
        stageId: "stg-meta",
        operatorId: "op-admin",
        status: "open",
      });

      const resAdmin = await dealConversationsPost({
        request: new Request("http://localhost/api/crm/deals/deal-ensure-admin/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ensure: true,
            autoCapture: false,
            name: "Cliente Card Admin",
            phone: "(11) 96666-5678",
          }),
        }),
        params: { dealId: "deal-ensure-admin" },
      });

      expect(resAdmin.status).toBe(201);
      const adminData = await resAdmin.json();
      expect(adminData.queueState).toBe("fila");
      expect(adminData.readOnly).toBe(true);

      const [adminConv] = await db
        .select()
        .from(schema.conversations)
        .where(eq(schema.conversations.id, adminData.conversationId));
      expect(adminConv.operatorId).toBeNull();
      expect(adminConv.queueState).toBe("fila");
    });
  },
);
