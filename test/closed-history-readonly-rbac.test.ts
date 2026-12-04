import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  canReadConversation,
  conversationReadRules,
  isConversationLookupReadOnly,
  OWN_CONVERSATIONS_PRESET,
  VENDEDOR_MINE_AND_QUEUE_PRESET,
  type ConversationPrincipal,
} from "../src/lib/access-control/conversation-policy";
import { validatePermissionPatch } from "../src/lib/access-control/group-validation";
import { normalizeGroupPermissions, ROLE_PRESETS } from "../src/lib/rbac";

const root = path.resolve(import.meta.dir, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

function makeSellerPrincipal(
  chatOverrides: Partial<NonNullable<ConversationPrincipal["permissions"]>["chat"]> = {},
  overrides: Partial<ConversationPrincipal> = {},
): ConversationPrincipal {
  return {
    tenantId: "tecfag",
    operator: { id: "op-keicy", role: "agent", groupId: "group-1791375846317" },
    permissions: {
      views: { chat: true },
      chat: {
        ...VENDEDOR_MINE_AND_QUEUE_PRESET,
        canCaptureChat: true,
        canTransferChat: true,
        canFinishChat: true,
        canOverrideChat: false,
        ...chatOverrides,
      },
    },
    accessGroup: { allowedChannels: ["whatsapp"] },
    ...overrides,
  };
}

describe("RBAC: Histórico finalizado somente leitura complementa restrictToOwnChats", () => {
  test("Vendedor (Meus + Fila + restrictToOwnChats=true + canReadAllClosedHistory=true) lê qualquer histórico finalizado sem abrir atendimentos ativos alheios", () => {
    const seller = makeSellerPrincipal();
    const rules = conversationReadRules(seller);

    expect(rules.queues).toEqual(["meus", "fila"]);
    expect(rules.canViewAllTab).toBe(false);
    expect(rules.ownOnly).toBe(true);
    expect(rules.allowAllClosedHistory).toBe(true);

    // Próprios atendimentos ativos continuam liberados
    expect(
      canReadConversation(seller, {
        id: "conv-own-active",
        tenantId: "tecfag",
        operatorId: "op-keicy",
        queueState: "meus",
        mainChannel: "whatsapp",
      }),
    ).toBe(true);

    // Histórico finalizado: próprio, sem responsável (bot/sistema) e de outro operador => TODOS liberados (somente leitura)
    for (const owner of ["op-keicy", null, "op-outro-vendedor"]) {
      expect(
        canReadConversation(seller, {
          id: `conv-closed-${owner ?? "null"}`,
          tenantId: "tecfag",
          operatorId: owner,
          queueState: "finalizados",
          mainChannel: "whatsapp",
        }),
      ).toBe(true);
    }

    // Atendimentos ATIVOS de terceiros, fila sem dono e bot continuam estritamente BLOQUEADOS
    expect(
      canReadConversation(seller, {
        id: "conv-other-active",
        tenantId: "tecfag",
        operatorId: "op-outro-vendedor",
        queueState: "meus",
        mainChannel: "whatsapp",
      }),
    ).toBe(false);
    expect(
      canReadConversation(seller, {
        id: "conv-fila-unassigned",
        tenantId: "tecfag",
        operatorId: null,
        queueState: "fila",
        mainChannel: "whatsapp",
      }),
    ).toBe(false);
    expect(
      canReadConversation(seller, {
        id: "conv-bot",
        tenantId: "tecfag",
        operatorId: null,
        queueState: "automacao",
        mainChannel: "whatsapp",
      }),
    ).toBe(false);

    // Isolamento multi-tenant e de canal permanece inviolável mesmo em finalizados
    expect(
      canReadConversation(seller, {
        id: "conv-valem-closed",
        tenantId: "valem",
        operatorId: "op-keicy",
        queueState: "finalizados",
        mainChannel: "whatsapp",
      }),
    ).toBe(false);
    expect(
      canReadConversation(seller, {
        id: "conv-lc-closed",
        tenantId: "tecfag",
        operatorId: "op-outro-vendedor",
        queueState: "finalizados",
        mainChannel: "livechat",
      }),
    ).toBe(false);
    expect(
      canReadConversation(seller, {
        id: "conv-baileys-private-closed",
        tenantId: "tecfag",
        operatorId: "op-outro-vendedor",
        queueState: "finalizados",
        mainChannel: "whatsapp",
        whatsappConnectionId: "conn-private-other",
        connectionOwnerOperatorId: "op-outro-vendedor",
        connectionCanRead: false,
      }),
    ).toBe(false);
  });

  test("OWN_CONVERSATIONS_PRESET permanece totalmente restritivo e validatePermissionPatch aceita canReadAllClosedHistory", () => {
    const strict = makeSellerPrincipal(OWN_CONVERSATIONS_PRESET);
    expect(
      canReadConversation(strict, {
        id: "conv-closed-own",
        tenantId: "tecfag",
        operatorId: "op-keicy",
        queueState: "finalizados",
        mainChannel: "whatsapp",
      }),
    ).toBe(false);
    expect(
      canReadConversation(strict, {
        id: "conv-closed-other",
        tenantId: "tecfag",
        operatorId: "op-outro",
        queueState: "finalizados",
        mainChannel: "whatsapp",
      }),
    ).toBe(false);

    expect(validatePermissionPatch({ chat: { canReadAllClosedHistory: true } })).toBeNull();
    expect(validatePermissionPatch({ chat: { canReadAllClosedHistory: false } })).toBeNull();
    expect(validatePermissionPatch({ chat: { canReadAllClosedHistory: "true" } })).not.toBeNull();

    const normalized = normalizeGroupPermissions({
      permissions: ROLE_PRESETS.vendedor.permissions,
    });
    expect(normalized.chat.canReadAllClosedHistory).toBe(true);
    expect(normalized.chat.restrictToOwnChats).toBe(true);
    expect(normalized.chat.canViewQueueClosed).toBe(false);
  });

  test("UI, API e migração idempotente liberam reativação de finalizados para canCaptureChat, protegem ativos de terceiros e isolam tenant valem", () => {
    const groupsView = read("src/components/chat/GroupsView.tsx");
    expect(groupsView).toContain('key: "canReadAllClosedHistory"');
    expect(groupsView).toContain('else if (key === "canReadAllClosedHistory" && value === true)');

    const chatPanel = read("src/components/chat/ChatPanel.tsx");
    expect(chatPanel).toContain("const canReactivateClosed = !isLookupReadOnly && (isOwner || canCapture);");
    expect(chatPanel).toContain("Histórico Finalizado (Somente Leitura)");

    const updateQueueApi = read("src/routes/api/chats/update-queue.ts");
    expect(updateQueueApi).toContain(
      'conv.queueState !== "finalizados" && Boolean(conv.operatorId) && !isOwner',
    );

    const chatStateHook = read("src/hooks/useChatState.tsx");
    expect(chatStateHook).toContain('previousState?.queue !== "finalizados" &&');
    expect(chatStateHook).toContain('previousState.queue !== "finalizados" &&');

    const chatsApi = read("src/routes/api/chats.ts");
    expect(chatsApi).toContain('queueFilter === "finalizados"');

    const migration = read("scripts/apply-platform-access-migration.mjs");
    expect(migration).toContain("enable_tecfag_vendedor_closed_history_2026_12_03_v1");
    expect(migration).toContain("canReadAllClosedHistory: true");
  });

  test("Consulta somente leitura pela Base/CRM (canReadAllConversationsReadOnly) abre ativos de terceiros, Fagner/Bot e fila sem expor filtros nem permitir ações", () => {
    const seller = makeSellerPrincipal();
    const rules = conversationReadRules(seller);

    // Filtros/abas da sidebar permanecem 100% restritos (sem Todos, sem Bot, sem Fim)
    expect(rules.queues).toEqual(["meus", "fila"]);
    expect(rules.canViewAllTab).toBe(false);
    expect(rules.ownOnly).toBe(true);
    expect(rules.allowAllConversationsReadOnly).toBe(true);

    const ownActive = {
      id: "conv-own-active",
      tenantId: "tecfag",
      operatorId: "op-keicy",
      queueState: "meus",
      mainChannel: "whatsapp",
    };
    const otherActive = {
      id: "conv-rdc-551898120166",
      tenantId: "tecfag",
      operatorId: "op-patricia",
      queueState: "meus",
      mainChannel: "whatsapp",
    };
    const fagnerBot = {
      id: "conv-fagner-triagem",
      tenantId: "tecfag",
      operatorId: null,
      queueState: "automacao",
      mainChannel: "whatsapp",
    };
    const unassignedFila = {
      id: "conv-fila-global",
      tenantId: "tecfag",
      operatorId: null,
      queueState: "fila",
      mainChannel: "whatsapp",
    };
    const closedOther = {
      id: "conv-closed-patricia",
      tenantId: "tecfag",
      operatorId: "op-patricia",
      queueState: "finalizados",
      mainChannel: "whatsapp",
    };

    // Escopo operacional (sidebar/filtros/SSE/ações) continua BLOQUEANDO terceiros, bot e fila global
    expect(canReadConversation(seller, otherActive)).toBe(false);
    expect(canReadConversation(seller, fagnerBot)).toBe(false);
    expect(canReadConversation(seller, unassignedFila)).toBe(false);

    // Consulta pela Base/CRM (allowLookupReadOnly=true) LIBERA leitura de todos no mesmo tenant/canal
    expect(canReadConversation(seller, otherActive, { allowLookupReadOnly: true })).toBe(true);
    expect(canReadConversation(seller, fagnerBot, { allowLookupReadOnly: true })).toBe(true);
    expect(canReadConversation(seller, unassignedFila, { allowLookupReadOnly: true })).toBe(true);
    expect(canReadConversation(seller, closedOther, { allowLookupReadOnly: true })).toBe(true);

    // isConversationLookupReadOnly marca exatamente os chats fora do escopo operacional (somente leitura)
    expect(isConversationLookupReadOnly(seller, ownActive)).toBe(false);
    expect(isConversationLookupReadOnly(seller, closedOther)).toBe(false); // preserva reativação de finalizados (6153414)
    expect(isConversationLookupReadOnly(seller, otherActive)).toBe(true);
    expect(isConversationLookupReadOnly(seller, fagnerBot)).toBe(true);
    expect(isConversationLookupReadOnly(seller, unassignedFila)).toBe(true);

    // Isolamento multi-tenant, de canal e de Baileys privado continua inviolável mesmo em consulta
    expect(
      canReadConversation(
        seller,
        { ...otherActive, tenantId: "valem" },
        { allowLookupReadOnly: true },
      ),
    ).toBe(false);
    expect(
      canReadConversation(
        seller,
        { ...fagnerBot, id: "conv-lc-site-1", mainChannel: "livechat" },
        { allowLookupReadOnly: true },
      ),
    ).toBe(false);
    expect(
      canReadConversation(
        seller,
        {
          ...otherActive,
          whatsappConnectionId: "conn-private-patricia",
          connectionOwnerOperatorId: "op-patricia",
          connectionCanRead: false,
        },
        { allowLookupReadOnly: true },
      ),
    ).toBe(false);

    // OWN_CONVERSATIONS_PRESET permanece totalmente restritivo mesmo em lookup
    const strict = makeSellerPrincipal(OWN_CONVERSATIONS_PRESET);
    expect(canReadConversation(strict, otherActive, { allowLookupReadOnly: true })).toBe(false);
    expect(canReadConversation(strict, fagnerBot, { allowLookupReadOnly: true })).toBe(false);

    // Validação de patch de grupo e normalização
    expect(validatePermissionPatch({ chat: { canReadAllConversationsReadOnly: true } })).toBeNull();
    expect(validatePermissionPatch({ chat: { canReadAllConversationsReadOnly: false } })).toBeNull();
    expect(
      validatePermissionPatch({ chat: { canReadAllConversationsReadOnly: "true" } }),
    ).not.toBeNull();

    const normalized = normalizeGroupPermissions({
      permissions: ROLE_PRESETS.vendedor.permissions,
    });
    expect(normalized.chat.canReadAllConversationsReadOnly).toBe(true);
    expect(normalized.chat.restrictToOwnChats).toBe(true);
    expect(normalized.chat.canViewQueueAll).toBe(false);
    expect(normalized.chat.canViewQueueBot).toBe(false);
    expect(normalized.chat.canViewQueueClosed).toBe(false);

    // Rotas de ação e SSE jamais aceitam includeReadOnlyLookup (bloqueio real no servidor)
    const updateQueueApi = read("src/routes/api/chats/update-queue.ts");
    expect(updateQueueApi).not.toContain("includeReadOnlyLookup");
    const tagTaskApi = read("src/routes/api/chats/tag-task.ts");
    expect(tagTaskApi).not.toContain("includeReadOnlyLookup");
    const whatsappSendApi = read("src/routes/api/whatsapp/send.ts");
    expect(whatsappSendApi).not.toContain("includeReadOnlyLookup");
    const sseFilter = read("src/lib/access-control/conversation-events.ts");
    expect(sseFilter).not.toContain("includeReadOnlyLookup");

    // Rotas de abertura/leitura pela Base/CRM, UI somente leitura e migração exclusiva da Tecfag
    const contactConvApi = read("src/routes/api/contacts/$contactId/conversations.ts");
    expect(contactConvApi).toContain("includeReadOnlyLookup: true");
    expect(contactConvApi).toContain("lookupReadOnly: true");

    const chatPanel = read("src/components/chat/ChatPanel.tsx");
    expect(chatPanel).toContain("isLookupReadOnly");
    expect(chatPanel).toContain("Somente leitura");
    expect(chatPanel).toContain("canTransfer && canOverride");

    const sharedFiles = read("src/components/chat/SharedFiles.tsx");
    expect(sharedFiles).toContain("readOnly={isLookupReadOnly}");

    const groupsView = read("src/components/chat/GroupsView.tsx");
    expect(groupsView).toContain('key: "canReadAllConversationsReadOnly"');

    const migration = read("scripts/apply-platform-access-migration.mjs");
    expect(migration).toContain("enable_tecfag_vendedor_readonly_lookup_2026_12_04_v1");
    expect(migration).toContain("canReadAllConversationsReadOnly: true");
  });
});
