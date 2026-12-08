import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  canConfirmExistingDealSelection,
  isCrossClientDealSelection,
  shouldAutoSelectContactDeal,
} from "../src/lib/crm/contact-deal-picker-policy";
import {
  clearUnconfirmedContactAccountIfOrphaned,
  linkContactToDeal,
} from "../src/lib/crm/deal-associations";
import {
  contacts,
  crmContactAccountHistory,
  crmConversationDeals,
  crmDealContacts,
  crmDealEvents,
  crmDeals,
  conversations,
} from "../src/db/schema";

const rootDir = path.resolve(__dirname, "..");

describe("Prevenção de contaminação cruzada entre clientes (caso Everton/Depile vs. Paulinho/Lion)", () => {
  describe("ContactDealPicker policy — sem pré-seleção global e com guarda cross-client", () => {
    test("nunca pré-seleciona card quando o contato não possui vínculo direto (lista global ou busca solta)", () => {
      expect(
        shouldAutoSelectContactDeal({
          hasDirectContactOrAccountMatch: false,
          linkedDealsCount: 1,
          hasExplicitDealId: false,
          hasNewDealDraft: false,
        }),
      ).toBe(false);

      expect(
        shouldAutoSelectContactDeal({
          hasDirectContactOrAccountMatch: false,
          linkedDealsCount: 0,
          hasExplicitDealId: false,
          hasNewDealDraft: false,
        }),
      ).toBe(false);

      // Só pré-seleciona quando há vínculo direto por contactId ou accountId
      expect(
        shouldAutoSelectContactDeal({
          hasDirectContactOrAccountMatch: true,
          linkedDealsCount: 1,
          hasExplicitDealId: false,
          hasNewDealDraft: false,
        }),
      ).toBe(true);

      // Respeita se já existe escolha explícita ou rascunho de novo card
      expect(
        shouldAutoSelectContactDeal({
          hasDirectContactOrAccountMatch: true,
          linkedDealsCount: 2,
          hasExplicitDealId: true,
          hasNewDealDraft: false,
        }),
      ).toBe(false);
    });

    test("detecta vínculo cruzado quando card pertence a outro contato ou outra empresa/CNPJ", () => {
      // Caso real: Everton (sem conta) clicando no card Seladora em "L" (LION POLIMERS / Paulinho Mello)
      expect(
        isCrossClientDealSelection({
          dealId: "deal-rd-6acc2da82ccfa50001d194d9",
          isAlreadyLinkedToContact: false,
          contactId: "cont-rdc-553491999862",
          contactAccountId: null,
          dealAccountId: "acc-rd-6acc2f695c101e0029314a5d",
          dealContactsCount: 1,
          dealParticipantContactIds: ["cont-rd-6acc2da82ccfa50001d194d8"],
        }),
      ).toBe(true);

      // Mesmo sem participantIds carregados, accountId diferente já aciona alerta
      expect(
        isCrossClientDealSelection({
          dealId: "deal-lion",
          isAlreadyLinkedToContact: false,
          contactId: "cont-everton",
          contactAccountId: "acc-depile",
          dealAccountId: "acc-lion",
          dealContactsCount: 0,
          dealParticipantContactIds: [],
        }),
      ).toBe(true);

      // Card já vinculado ao próprio contato não dispara alerta cruzado
      expect(
        isCrossClientDealSelection({
          dealId: "deal-everton",
          isAlreadyLinkedToContact: true,
          contactId: "cont-everton",
          contactAccountId: "acc-depile",
          dealAccountId: "acc-depile",
          dealContactsCount: 2,
          dealParticipantContactIds: ["cont-everton", "cont-socio"],
        }),
      ).toBe(false);
    });

    test("bloqueia confirmação sem seleção explícita, durante loading de preview ou sem aceite do alerta cruzado", () => {
      // Sem seleção explícita -> bloqueado
      expect(
        canConfirmExistingDealSelection({
          selectedDealId: "",
          isAlreadyLinkedToContact: false,
          loadingDetail: false,
          requiresCrossClientConfirmation: false,
          crossClientConfirmed: false,
        }),
      ).toBe(false);

      // Race condition de 504ms: detalhes ainda carregando em card não vinculado -> bloqueado
      expect(
        canConfirmExistingDealSelection({
          selectedDealId: "deal-lion",
          isAlreadyLinkedToContact: false,
          loadingDetail: true,
          requiresCrossClientConfirmation: false,
          crossClientConfirmed: false,
        }),
      ).toBe(false);

      // Card de outro cliente sem marcar confirmação explícita -> bloqueado
      expect(
        canConfirmExistingDealSelection({
          selectedDealId: "deal-lion",
          isAlreadyLinkedToContact: false,
          loadingDetail: false,
          requiresCrossClientConfirmation: true,
          crossClientConfirmed: false,
        }),
      ).toBe(false);

      // Após carregar detalhes e marcar confirmação explícita -> liberado
      expect(
        canConfirmExistingDealSelection({
          selectedDealId: "deal-lion",
          isAlreadyLinkedToContact: false,
          loadingDetail: false,
          requiresCrossClientConfirmation: true,
          crossClientConfirmed: true,
        }),
      ).toBe(true);

      // Card já vinculado ao próprio contato -> liberado imediatamente
      expect(
        canConfirmExistingDealSelection({
          selectedDealId: "deal-everton",
          isAlreadyLinkedToContact: true,
          loadingDetail: true,
          requiresCrossClientConfirmation: false,
          crossClientConfirmed: false,
        }),
      ).toBe(true);
    });
  });

  describe("Auditoria obrigatória em linkContactToDeal", () => {
    type RecordedRow = Record<string, unknown>;
    type DealTxParam = Parameters<typeof linkContactToDeal>[0];

    const makeSelectChain = (rows: RecordedRow[]) => ({
      from: () => ({
        where: () => {
          const result = rows as RecordedRow[] & { limit?: () => Promise<RecordedRow[]> };
          result.limit = () => Promise.resolve(rows);
          return result;
        },
      }),
    });

    test("registra participant_added em crmDealEvents e sanitiza operatorId sintético de MCP", async () => {
      const insertedEvents: RecordedRow[] = [];
      const insertedParticipants: RecordedRow[] = [];

      let selectCall = 0;
      const fakeTx = {
        execute: async () => [],
        select: () => {
          selectCall += 1;
          if (selectCall === 1) {
            return makeSelectChain([
              { id: "cont-everton", name: "Everton - DEPILE PLUS", phone: "553491999862" },
            ]);
          }
          if (selectCall === 2) {
            return makeSelectChain([{ id: "deal-lion" }]);
          }
          if (selectCall === 3) {
            // Já existe Paulinho como participante primário
            return makeSelectChain([{ contactId: "cont-paulinho", isPrimary: true }]);
          }
          // Sem conversas para encerrar após o registro do evento
          return makeSelectChain([]);
        },
        insert: (table: unknown) => ({
          values: async (vals: RecordedRow) => {
            if (table === crmDealContacts) insertedParticipants.push(vals);
            if (table === crmDealEvents) insertedEvents.push(vals);
            return [vals];
          },
        }),
      } as unknown as DealTxParam;

      await linkContactToDeal(
        fakeTx,
        "tecfag",
        "cont-everton",
        "deal-lion",
        "mcp:mcp-key-5e394d970df9",
      );

      expect(insertedParticipants).toHaveLength(1);
      expect(insertedParticipants[0]).toMatchObject({
        tenantId: "tecfag",
        dealId: "deal-lion",
        contactId: "cont-everton",
        isPrimary: false,
      });

      expect(insertedEvents).toHaveLength(1);
      expect(insertedEvents[0]).toMatchObject({
        tenantId: "tecfag",
        dealId: "deal-lion",
        eventType: "participant_added",
        operatorId: null, // ID sintético 'mcp:...' nunca pode quebrar FK de operators.id
      });
      expect(insertedEvents[0].metadata).toMatchObject({
        contactId: "cont-everton",
        contactName: "Everton - DEPILE PLUS",
        contactPhone: "553491999862",
        isPrimary: false,
        source: "link_contact_to_deal",
      });
    });

    test("preserva operatorId humano real no evento participant_added", async () => {
      const insertedEvents: RecordedRow[] = [];
      let selectCall = 0;

      const fakeTx = {
        execute: async () => [],
        select: () => {
          selectCall += 1;
          if (selectCall === 1) {
            return makeSelectChain([{ id: "cont-2", name: "Maria", phone: "5511999990000" }]);
          }
          if (selectCall === 2) {
            return makeSelectChain([{ id: "deal-1" }]);
          }
          if (selectCall === 3) {
            return makeSelectChain([]);
          }
          return makeSelectChain([]);
        },
        insert: (table: unknown) => ({
          values: async (vals: RecordedRow) => {
            if (table === crmDealEvents) insertedEvents.push(vals);
            return [vals];
          },
        }),
      } as unknown as DealTxParam;

      await linkContactToDeal(fakeTx, "tecfag", "cont-2", "deal-1", "op-1793810331796");

      expect(insertedEvents).toHaveLength(1);
      expect(insertedEvents[0].operatorId).toBe("op-1793810331796");
      expect(insertedEvents[0].eventType).toBe("participant_added");
      expect((insertedEvents[0].metadata as RecordedRow).isPrimary).toBe(true);
    });
  });

  describe("Limpeza segura de accountId não confirmado ao desvincular participante", () => {
    type RecordedRow = Record<string, unknown>;
    type DealTxParam = Parameters<typeof clearUnconfirmedContactAccountIfOrphaned>[0];

    const makeTx = (selectResults: RecordedRow[][]) => {
      let idx = 0;
      const updates: RecordedRow[] = [];
      const historyInserts: RecordedRow[] = [];

      const makeChain = (rows: RecordedRow[]) => ({
        from: () => {
          const obj: {
            innerJoin: () => typeof obj;
            where: () => { limit: () => Promise<RecordedRow[]> };
          } = {
            innerJoin: () => obj,
            where: () => ({
              limit: () => Promise.resolve(rows),
            }),
          };
          return obj;
        },
      });

      const tx = {
        select: () => makeChain(selectResults[idx++] || []),
        update: (table: unknown) => ({
          set: (vals: RecordedRow) => ({
            where: async () => {
              if (table === contacts) updates.push(vals);
            },
          }),
        }),
        insert: (table: unknown) => ({
          values: async (vals: RecordedRow) => {
            if (table === crmContactAccountHistory) historyInserts.push(vals);
          },
        }),
      } as unknown as DealTxParam;
      return { tx, updates, historyInserts };
    };

    test("limpa accountId órfão quando sem CNPJ correspondente, sem outros cards e sem histórico explícito", async () => {
      const { tx, updates, historyInserts } = makeTx([
        [{ accountId: "acc-lion", cnpj: null }], // contact
        [{ document: "19.062.950/0001-79" }], // dealAccount
        [], // otherAccountDeal
        [], // explicitAccountHistory
      ]);

      const cleared = await clearUnconfirmedContactAccountIfOrphaned(
        tx,
        "tecfag",
        "cont-everton",
        "acc-lion",
        "op-isabella",
      );

      expect(cleared).toBe("acc-lion");
      expect(updates).toEqual([{ accountId: null }]);
      expect(historyInserts).toHaveLength(1);
      expect(historyInserts[0]).toMatchObject({
        tenantId: "tecfag",
        contactId: "cont-everton",
        accountId: null,
        changedByOperatorId: "op-isabella",
      });
    });

    test("preserva accountId quando o próprio CNPJ do contato bate com o da empresa", async () => {
      const { tx, updates, historyInserts } = makeTx([
        [{ accountId: "acc-lion", cnpj: "19062950000179" }], // contact com CNPJ da LION
        [{ document: "19.062.950/0001-79" }], // dealAccount
      ]);

      const cleared = await clearUnconfirmedContactAccountIfOrphaned(
        tx,
        "tecfag",
        "cont-paulinho",
        "acc-lion",
        "op-isabella",
      );

      expect(cleared).toBeNull();
      expect(updates).toHaveLength(0);
      expect(historyInserts).toHaveLength(0);
    });

    test("preserva accountId quando existe vínculo explícito em crm_contact_account_history", async () => {
      const { tx, updates, historyInserts } = makeTx([
        [{ accountId: "acc-lion", cnpj: null }],
        [{ document: "19.062.950/0001-79" }],
        [], // sem outros cards
        [{ id: "cah-explicit-1" }], // vínculo explícito anterior
      ]);

      const cleared = await clearUnconfirmedContactAccountIfOrphaned(
        tx,
        "tecfag",
        "cont-funcionario",
        "acc-lion",
        "op-isabella",
      );

      expect(cleared).toBeNull();
      expect(updates).toHaveLength(0);
      expect(historyInserts).toHaveLength(0);
    });
  });

  describe("Guardas estáticas contra regressão nos 5 módulos corrigidos", () => {
    test("ContactDealPicker não pré-seleciona list[0] global, não usa inspectedDealId para confirmar e respeita Design System", () => {
      const pickerSource = fs.readFileSync(
        path.join(rootDir, "src/components/crm/ContactDealPicker.tsx"),
        "utf-8",
      );
      expect(pickerSource).not.toContain("setInspectedDealId(list[0].id)");
      expect(pickerSource).not.toContain("value.dealId || inspectedDealId");
      expect(pickerSource).not.toContain("<select");
      expect(pickerSource).not.toMatch(/\stitle="/);
      expect(pickerSource).toContain("shouldAutoSelectContactDeal");
      expect(pickerSource).toContain("isCrossClientDealSelection");
      expect(pickerSource).toContain("canConfirmExistingDealSelection");
      expect(pickerSource).toContain("Atenção: este card já pertence a outro cliente/empresa");
    });

    test("GET /api/contacts/:contactId é estritamente somente leitura e não propaga accountId de deals alheios", () => {
      const routeSource = fs.readFileSync(
        path.join(rootDir, "src/routes/api/contacts/$contactId.ts"),
        "utf-8",
      );
      const getStart = routeSource.indexOf("GET: async");
      expect(getStart).toBeGreaterThan(-1);
      const getSection = routeSource.slice(getStart);
      expect(getSection).not.toContain(".update(contacts)");
      expect(getSection).not.toContain("from(crmDealContacts)");
    });

    test("contact-registration.ts não copia deal.accountId silenciosamente ao vincular card existente", () => {
      const regSource = fs.readFileSync(
        path.join(rootDir, "src/lib/crm/contact-registration.ts"),
        "utf-8",
      );
      expect(regSource).not.toContain("deal?.accountId");
    });

    test("crm-service.ts limpa accountId não confirmado em removeDealContact e corrige assinatura de linkContactToDeal em updateContactAccount", () => {
      const serviceSource = fs.readFileSync(
        path.join(rootDir, "src/lib/crm/crm-service.ts"),
        "utf-8",
      );
      expect(serviceSource).toContain("clearedUnconfirmedAccountId");
      expect(serviceSource).not.toContain("linkContactToDeal(tx, tenantId, accDeal.id, contactId,");
      expect(serviceSource).toContain(
        "linkContactToDeal(tx, tenantId, contactId, accDeal.id, operatorId ?? null)",
      );
    });

    test("cwr-custom-fields.ts sanitiza operatorId sintético de MCP antes de inserir em crmDealEvents", () => {
      const cwrSource = fs.readFileSync(
        path.join(rootDir, "src/lib/marketing/cwr-custom-fields.ts"),
        "utf-8",
      );
      expect(cwrSource).toContain('startsWith("mcp:")');
      expect(cwrSource).toContain("safeEventOperatorId");
    });
  });

  // Mantém referências explícitas de tabelas do schema para garantir tipagem
  test("schema symbols válidos", () => {
    expect(contacts).toBeDefined();
    expect(crmDeals).toBeDefined();
    expect(crmConversationDeals).toBeDefined();
    expect(conversations).toBeDefined();
  });
});
