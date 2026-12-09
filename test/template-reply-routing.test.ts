/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, test } from "bun:test";
import {
  extractTemplateNameFromOutbound,
  matchesTemplateReplyRule,
  normalizeTemplateReplyRoutingConfig,
  pickNextTemplateReplyOperator,
  routeTemplateReplyInTx,
  type TemplateReplyRoutingRule,
} from "../src/lib/whatsapp/template-reply-routing";
import {
  agentConfigs,
  agentFlowStates,
  contacts,
  conversations,
  messages,
  operators,
} from "../src/db/schema";

const DIANA_ID = "op-1791376744668";
const DENIS_ID = "op-1794223754650";
const PAMELA_ID = "op-1794224168499";
const ADRIANO_ID = "op-1791376660777";
const LUCAS_ID = "op-1791376812068";
const MARCELO_ID = "op-1791376825772";
const OTHER_OP_ID = "op-1791376776876";
const PERSONNALITE_SECTOR_ID = "sec-1793186160332";

function buildAbmRule(overrides: Partial<TemplateReplyRoutingRule> = {}): TemplateReplyRoutingRule {
  return {
    id: "abm_dez26_personnalite",
    name: "Campanha ABM Dezembro 2026 — Personnalité",
    enabled: true,
    templateNames: [
      "abm_dez26_fechados_complementar",
      "abm_dez26_p01_desistencia_maq",
      "abm_dez26_p01_desistencia_sem_maq",
      "abm_dez26_p02_valor_acima_maq",
      "abm_dez26_p09_solucao_maq",
    ],
    templateNamePrefixes: ["abm_dez26_"],
    bypassAiSdr: true,
    operatorIds: [DIANA_ID, DENIS_ID, PAMELA_ID, ADRIANO_ID, LUCAS_ID, MARCELO_ID],
    sectorId: PERSONNALITE_SECTOR_ID,
    updateContactWallet: true,
    respectExistingWallet: false,
    ignoreUraAutoReplies: true,
    maxAgeHours: 720,
    cursorIndex: 0,
    countsByOperatorId: {},
    lastAssignedAt: null,
    history: [],
    ...overrides,
  };
}

describe("template-reply-routing — helpers puros", () => {
  test("extrai templateName de metaDetails ou do fallback no content", () => {
    expect(
      extractTemplateNameFromOutbound({
        content: "Olá, tudo bem?",
        metaDetails: { templateName: "abm_dez26_fechados_complementar" },
      }),
    ).toBe("abm_dez26_fechados_complementar");

    expect(
      extractTemplateNameFromOutbound({
        content: "[Template Meta: abm_dez26_p01_desistencia_maq]",
        metaDetails: {},
      }),
    ).toBe("abm_dez26_p01_desistencia_maq");

    expect(
      extractTemplateNameFromOutbound({
        content: "Mensagem comum de texto livre",
        metaDetails: {},
      }),
    ).toBeNull();
  });

  test("casa template exato ou por prefixo e respeita enabled e maxAgeHours", () => {
    const rule = buildAbmRule();
    const now = new Date("2026-12-07T12:00:00.000Z");
    const sent2hAgo = new Date("2026-12-07T10:00:00.000Z");
    const sent40DaysAgo = new Date("2026-10-25T10:00:00.000Z");

    expect(matchesTemplateReplyRule(rule, "abm_dez26_fechados_complementar", sent2hAgo, now)).toBe(
      true,
    );
    expect(matchesTemplateReplyRule(rule, "ABM_DEZ26_P09_SOLUCAO_MAQ", sent2hAgo, now)).toBe(true);
    expect(matchesTemplateReplyRule(rule, "abm_dez26_extra_future", sent2hAgo, now)).toBe(true);
    expect(matchesTemplateReplyRule(rule, "black_novembro_01", sent2hAgo, now)).toBe(false);
    expect(
      matchesTemplateReplyRule(rule, "abm_dez26_fechados_complementar", sent40DaysAgo, now),
    ).toBe(false);
    expect(
      matchesTemplateReplyRule(
        buildAbmRule({ enabled: false }),
        "abm_dez26_fechados_complementar",
        sent2hAgo,
        now,
      ),
    ).toBe(false);
  });

  test("rodízio estrito alterna exclusivamente entre os 6 operadores Personnalité e volta à Diana", () => {
    const validOps = new Map([
      [DIANA_ID, { id: DIANA_ID, name: "Diana Vieira" }],
      [DENIS_ID, { id: DENIS_ID, name: "Denis Menezes" }],
      [PAMELA_ID, { id: PAMELA_ID, name: "Pamela Titato" }],
      [ADRIANO_ID, { id: ADRIANO_ID, name: "Adriano Ordonho" }],
      [LUCAS_ID, { id: LUCAS_ID, name: "R. Lucas" }],
      [MARCELO_ID, { id: MARCELO_ID, name: "Marcelo Nardelli" }],
      [OTHER_OP_ID, { id: OTHER_OP_ID, name: "Jhordan Rueda" }],
    ]);

    let rule = buildAbmRule({ cursorIndex: 0 });
    const sequence: string[] = [];
    for (let i = 0; i < 7; i++) {
      const picked = pickNextTemplateReplyOperator(rule, validOps);
      expect(picked).not.toBeNull();
      sequence.push(picked!.operator.name);
      rule = { ...rule, cursorIndex: picked!.nextCursorIndex };
    }

    expect(sequence).toEqual([
      "Diana Vieira",
      "Denis Menezes",
      "Pamela Titato",
      "Adriano Ordonho",
      "R. Lucas",
      "Marcelo Nardelli",
      "Diana Vieira",
    ]);
  });

  test("normaliza configuração removendo duplicidades de regras e operadores", () => {
    const normalized = normalizeTemplateReplyRoutingConfig({
      rules: [
        buildAbmRule({ operatorIds: [DIANA_ID, DENIS_ID, DIANA_ID, PAMELA_ID] }),
        buildAbmRule({ id: "abm_dez26_personnalite", name: "Duplicada" }),
      ],
    });
    expect(normalized.rules).toHaveLength(1);
    expect(normalized.rules[0].operatorIds).toEqual([DIANA_ID, DENIS_ID, PAMELA_ID]);
  });
});

interface MockDbState {
  configRows: Array<{
    id: string;
    tenantId: string;
    agentType: string;
    enabled: number;
    config: any;
  }>;
  convRows: Array<any>;
  contactRows: Array<any>;
  operatorRows: Array<any>;
  outboundMsgByConv: Record<string, any>;
  activeFlowRows: Array<any>;
  insertedMessages: Array<any>;
  attendanceActors: Array<string>;
}

function createMockTx(state: MockDbState) {
  let currentTable: any = null;
  let currentConversationLookupId: string | null = null;
  let currentTenantFilter: string | null = null;

  const extractEqValues = (whereClause: any): Record<string, any> => {
    const out: Record<string, any> = {};
    const visit = (node: any) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node.queryChunks)) {
        let colName: string | null = null;
        for (const chunk of node.queryChunks) {
          if (chunk && typeof chunk === "object" && typeof chunk.name === "string") {
            colName = chunk.name;
          } else if (
            chunk &&
            typeof chunk === "object" &&
            "value" in chunk &&
            !Array.isArray(chunk.value) &&
            colName
          ) {
            out[colName] = chunk.value;
            colName = null;
          } else {
            visit(chunk);
          }
        }
      }
    };
    visit(whereClause);
    return out;
  };

  const tx: any = {
    execute: async (query: any) => {
      const vals = extractEqValues(query);
      if (vals) state.attendanceActors.push(JSON.stringify(vals));
      return [];
    },
    select: () => ({
      from: (table: any) => {
        currentTable = table;
        const makeResult = (whereClause?: any) => {
          const vals = extractEqValues(whereClause);
          if (vals.tenant_id) currentTenantFilter = vals.tenant_id;
          if (table === conversations && vals.id) currentConversationLookupId = vals.id;

          let rows: any[] = [];
          if (table === agentConfigs) {
            rows = state.configRows.filter(
              (r) =>
                (!vals.tenant_id || r.tenantId === vals.tenant_id) &&
                (!vals.agent_type || r.agentType === vals.agent_type),
            );
          } else if (table === conversations) {
            rows = state.convRows.filter(
              (r) =>
                (!vals.tenant_id || r.tenantId === vals.tenant_id) &&
                (!vals.id || r.id === vals.id),
            );
          } else if (table === messages) {
            const convId = vals.conversation_id || currentConversationLookupId;
            const sample = convId ? state.outboundMsgByConv[convId] : null;
            rows =
              sample && (!vals.tenant_id || sample.tenantId === vals.tenant_id) ? [sample] : [];
          } else if (table === operators) {
            rows = state.operatorRows.filter(
              (r) =>
                (!vals.tenant_id || r.tenantId === vals.tenant_id) &&
                (!vals.id || r.id === vals.id),
            );
          } else if (table === contacts) {
            rows = state.contactRows.filter(
              (r) =>
                (!vals.tenant_id || r.tenantId === vals.tenant_id) &&
                (!vals.id || r.id === vals.id),
            );
          } else if (table === agentFlowStates) {
            rows = state.activeFlowRows.filter(
              (r) =>
                (!vals.tenant_id || r.tenantId === vals.tenant_id) &&
                (!vals.conversation_id || r.conversationId === vals.conversation_id) &&
                r.outcome === "in_progress",
            );
          } else {
            // whatsappConnections / dedicated routing -> nenhum dedicado neste mock
            rows = [];
          }

          const chain: any = Promise.resolve(rows);
          chain.for = () => Promise.resolve(rows);
          chain.limit = () => Promise.resolve(rows.slice(0, 1));
          chain.orderBy = () => ({
            limit: () => Promise.resolve(rows.slice(0, 1)),
            then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
          });
          return chain;
        };

        return {
          where: (whereClause: any) => makeResult(whereClause),
          limit: () => Promise.resolve([]),
        };
      },
    }),
    update: (table: any) => ({
      set: (patch: any) => ({
        where: (whereClause: any) => {
          const vals = extractEqValues(whereClause);
          const updated: any[] = [];
          if (table === conversations) {
            state.convRows = state.convRows.map((c) => {
              if (c.id === vals.id && c.tenantId === vals.tenant_id && c.operatorId === null) {
                const next = {
                  ...c,
                  operatorId: patch.operatorId,
                  sectorId: patch.sectorId,
                  queueState: patch.queueState,
                  version: (c.version || 1) + 1,
                };
                updated.push(next);
                return next;
              }
              return c;
            });
          } else if (table === contacts) {
            state.contactRows = state.contactRows.map((ct) => {
              if (ct.id === vals.id && ct.tenantId === vals.tenant_id) {
                const next = { ...ct, ...patch };
                updated.push(next);
                return next;
              }
              return ct;
            });
          } else if (table === agentConfigs) {
            state.configRows = state.configRows.map((cfg) => {
              if (cfg.id === vals.id && cfg.tenantId === vals.tenant_id) {
                const next = { ...cfg, ...patch };
                updated.push(next);
                return next;
              }
              return cfg;
            });
          } else if (table === agentFlowStates) {
            state.activeFlowRows = state.activeFlowRows.map((fl) => {
              if (fl.id === vals.id && fl.tenantId === vals.tenant_id) {
                const next = { ...fl, ...patch };
                updated.push(next);
                return next;
              }
              return fl;
            });
          }
          const promise: any = Promise.resolve(updated);
          promise.returning = () => Promise.resolve(updated);
          return promise;
        },
      }),
    }),
    insert: (table: any) => ({
      values: (val: any) => ({
        onConflictDoNothing: async () => {
          if (table === messages) state.insertedMessages.push(val);
          return [];
        },
      }),
    }),
  };

  void currentTable;
  void currentTenantFilter;
  return tx;
}

describe("template-reply-routing — execução transacional (ABM Dezembro 2026)", () => {
  const baseTime = new Date("2026-12-07T11:35:00.000Z");
  const templateSentAt = new Date("2026-12-07T11:30:00.000Z");

  function makeBaseState(): MockDbState {
    return {
      configRows: [
        {
          id: "tpl-routing-tenant-a",
          tenantId: "tenant-a",
          agentType: "template_reply_routing",
          enabled: 1,
          config: { version: 1, rules: [buildAbmRule()] },
        },
      ],
      operatorRows: [
        { id: DIANA_ID, tenantId: "tenant-a", name: "Diana Vieira", role: "agent" },
        { id: DENIS_ID, tenantId: "tenant-a", name: "Denis Menezes", role: "agent" },
        { id: PAMELA_ID, tenantId: "tenant-a", name: "Pamela Titato", role: "agent" },
        { id: ADRIANO_ID, tenantId: "tenant-a", name: "Adriano Ordonho", role: "agent" },
        { id: LUCAS_ID, tenantId: "tenant-a", name: "R. Lucas", role: "agent" },
        { id: MARCELO_ID, tenantId: "tenant-a", name: "Marcelo Nardelli", role: "agent" },
        { id: OTHER_OP_ID, tenantId: "tenant-a", name: "Jhordan Rueda", role: "agent" },
      ],
      contactRows: [
        {
          id: "c-1",
          tenantId: "tenant-a",
          name: "Cliente 1",
          walletOperatorId: null,
          responsibleName: "Na Fila",
        },
        {
          id: "c-2",
          tenantId: "tenant-a",
          name: "Cliente 2",
          walletOperatorId: null,
          responsibleName: "Na Fila",
        },
        {
          id: "c-3",
          tenantId: "tenant-a",
          name: "Cliente 3",
          walletOperatorId: null,
          responsibleName: "Na Fila",
        },
        {
          id: "c-4",
          tenantId: "tenant-a",
          name: "Cliente 4",
          walletOperatorId: null,
          responsibleName: "Na Fila",
        },
        {
          id: "c-5",
          tenantId: "tenant-a",
          name: "Cliente 5",
          walletOperatorId: null,
          responsibleName: "Na Fila",
        },
        {
          id: "c-6",
          tenantId: "tenant-a",
          name: "Cliente 6",
          walletOperatorId: null,
          responsibleName: "Na Fila",
        },
        {
          id: "c-7",
          tenantId: "tenant-a",
          name: "Cliente 7",
          walletOperatorId: null,
          responsibleName: "Na Fila",
        },
      ],
      convRows: [
        {
          id: "conv-1",
          tenantId: "tenant-a",
          contactId: "c-1",
          operatorId: null,
          sectorId: null,
          queueState: "automacao",
          whatsappConnectionId: null,
          version: 1,
        },
        {
          id: "conv-2",
          tenantId: "tenant-a",
          contactId: "c-2",
          operatorId: null,
          sectorId: null,
          queueState: "automacao",
          whatsappConnectionId: null,
          version: 1,
        },
        {
          id: "conv-3",
          tenantId: "tenant-a",
          contactId: "c-3",
          operatorId: null,
          sectorId: null,
          queueState: "automacao",
          whatsappConnectionId: null,
          version: 1,
        },
        {
          id: "conv-4",
          tenantId: "tenant-a",
          contactId: "c-4",
          operatorId: null,
          sectorId: null,
          queueState: "automacao",
          whatsappConnectionId: null,
          version: 1,
        },
        {
          id: "conv-5",
          tenantId: "tenant-a",
          contactId: "c-5",
          operatorId: null,
          sectorId: null,
          queueState: "automacao",
          whatsappConnectionId: null,
          version: 1,
        },
        {
          id: "conv-6",
          tenantId: "tenant-a",
          contactId: "c-6",
          operatorId: null,
          sectorId: null,
          queueState: "automacao",
          whatsappConnectionId: null,
          version: 1,
        },
        {
          id: "conv-7",
          tenantId: "tenant-a",
          contactId: "c-7",
          operatorId: null,
          sectorId: null,
          queueState: "automacao",
          whatsappConnectionId: null,
          version: 1,
        },
      ],
      outboundMsgByConv: {
        "conv-1": {
          id: "m1",
          tenantId: "tenant-a",
          senderType: "agent",
          content: "Olá",
          metaDetails: { templateName: "abm_dez26_fechados_complementar" },
          sentAt: templateSentAt,
        },
        "conv-2": {
          id: "m2",
          tenantId: "tenant-a",
          senderType: "agent",
          content: "Olá",
          metaDetails: { templateName: "abm_dez26_p01_desistencia_maq" },
          sentAt: templateSentAt,
        },
        "conv-3": {
          id: "m3",
          tenantId: "tenant-a",
          senderType: "agent",
          content: "Olá",
          metaDetails: { templateName: "abm_dez26_p02_valor_acima_maq" },
          sentAt: templateSentAt,
        },
        "conv-4": {
          id: "m4",
          tenantId: "tenant-a",
          senderType: "agent",
          content: "Olá",
          metaDetails: { templateName: "abm_dez26_p09_solucao_maq" },
          sentAt: templateSentAt,
        },
        "conv-5": {
          id: "m5",
          tenantId: "tenant-a",
          senderType: "agent",
          content: "Olá",
          metaDetails: { templateName: "abm_dez26_p01_desistencia_sem_maq" },
          sentAt: templateSentAt,
        },
        "conv-6": {
          id: "m6",
          tenantId: "tenant-a",
          senderType: "agent",
          content: "Olá",
          metaDetails: { templateName: "abm_dez26_fechados_complementar" },
          sentAt: templateSentAt,
        },
        "conv-7": {
          id: "m7",
          tenantId: "tenant-a",
          senderType: "agent",
          content: "Olá",
          metaDetails: { templateName: "abm_dez26_fechados_complementar" },
          sentAt: templateSentAt,
        },
      },
      activeFlowRows: [
        {
          id: "fs-1",
          tenantId: "tenant-a",
          conversationId: "conv-1",
          agentType: "sdr",
          outcome: "in_progress",
          metadata: {},
        },
      ],
      insertedMessages: [],
      attendanceActors: [],
    };
  }

  test("distribui 7 respostas em round-robin pelos 6 operadores Personnalité sem acionar SDR", async () => {
    const state = makeBaseState();
    const tx = createMockTx(state);

    const responses = [];
    for (let i = 1; i <= 7; i++) {
      responses.push(
        await routeTemplateReplyInTx(tx, {
          tenantId: "tenant-a",
          conversationId: `conv-${i}`,
          contactId: `c-${i}`,
          clientName: `Cliente ${i}`,
          incomingText: "Quero saber mais sobre a condição de 36x",
          now: baseTime,
        }),
      );
    }

    expect(responses.map((r) => r.operator?.name)).toEqual([
      "Diana Vieira",
      "Denis Menezes",
      "Pamela Titato",
      "Adriano Ordonho",
      "R. Lucas",
      "Marcelo Nardelli",
      "Diana Vieira",
    ]);
    const r1 = responses[0];
    expect(r1.suppressSdr).toBe(true);
    expect(r1.conversation?.queueState).toBe("meus");
    expect(r1.conversation?.sectorId).toBe(PERSONNALITE_SECTOR_ID);

    // Verifica que o agent_flow_states residual foi encerrado (dupla trava contra Fagner)
    expect(state.activeFlowRows[0].outcome).toBe("stopped");
    expect(state.activeFlowRows[0].metadata.bypassedByTemplateReplyRouting).toBe(true);

    // Verifica que a carteira foi atualizada e o contador isolado salvou 2/1/1/1/1/1 (Jhordan fora)
    expect(state.contactRows[0].walletOperatorId).toBe(DIANA_ID);
    expect(state.configRows[0].config.rules[0].countsByOperatorId).toEqual({
      [DIANA_ID]: 2,
      [DENIS_ID]: 1,
      [PAMELA_ID]: 1,
      [ADRIANO_ID]: 1,
      [LUCAS_ID]: 1,
      [MARCELO_ID]: 1,
    });
    expect(state.configRows[0].config.rules[0].cursorIndex).toBe(1);

    // 2ª mensagem do Cliente 1 não deve consumir outra rodada
    const r1Again = await routeTemplateReplyInTx(tx, {
      tenantId: "tenant-a",
      conversationId: "conv-1",
      contactId: "c-1",
      clientName: "Cliente 1",
      incomingText: "Qual o prazo?",
      now: baseTime,
    });
    expect(r1Again.routed).toBe(false);
    expect(r1Again.reason).toBe("already_assigned_or_closed");
    expect(state.configRows[0].config.rules[0].cursorIndex).toBe(1);
  });

  test("suprime URA automática sem desperdiçar rodada e mantendo Fagner bloqueado", async () => {
    const state = makeBaseState();
    const tx = createMockTx(state);

    const uraRes = await routeTemplateReplyInTx(tx, {
      tenantId: "tenant-a",
      conversationId: "conv-1",
      contactId: "c-1",
      clientName: "Cliente 1",
      incomingText:
        "Agradecemos sua mensagem. Não estamos disponíveis no momento. Seja bem vindo ao atendimento automático.",
      now: baseTime,
    });

    expect(uraRes.routed).toBe(false);
    expect(uraRes.mode).toBe("suppressed_ura");
    expect(uraRes.suppressSdr).toBe(true);
    expect(state.configRows[0].config.rules[0].cursorIndex).toBe(0);
    expect(state.convRows[0].operatorId).toBeNull();
  });

  test("não interfere em templates de outras campanhas nem em outro tenant", async () => {
    const state = makeBaseState();
    state.outboundMsgByConv["conv-1"].metaDetails.templateName = "campanha_outra_padrao";
    const tx = createMockTx(state);

    const otherTplRes = await routeTemplateReplyInTx(tx, {
      tenantId: "tenant-a",
      conversationId: "conv-1",
      contactId: "c-1",
      incomingText: "Oi",
      now: baseTime,
    });
    expect(otherTplRes.routed).toBe(false);
    expect(otherTplRes.suppressSdr).toBe(false);

    const otherTenantRes = await routeTemplateReplyInTx(tx, {
      tenantId: "tenant-b",
      conversationId: "conv-1",
      contactId: "c-1",
      incomingText: "Oi",
      now: baseTime,
    });
    expect(otherTenantRes.routed).toBe(false);
    expect(otherTenantRes.suppressSdr).toBe(false);
    expect(otherTenantRes.reason).toBe("routing_disabled_or_missing");
  });

  test("quando respectExistingWallet=true e contato tem walletOperatorId, direciona ao dono da carteira sem Fagner e sem girar o rodízio", async () => {
    const state = makeBaseState();
    state.configRows[0].config.rules[0].respectExistingWallet = true;
    // Cliente 1 pré-atribuído na carteira da Pamela (ex.: campanha de e-mail ABM)
    state.contactRows[0].walletOperatorId = PAMELA_ID;
    state.contactRows[0].responsibleName = "Pamela Titato";
    const tx = createMockTx(state);

    const rWallet = await routeTemplateReplyInTx(tx, {
      tenantId: "tenant-a",
      conversationId: "conv-1",
      contactId: "c-1",
      clientName: "Cliente 1",
      incomingText: "Recebi o e-mail da Pamela, quero falar sobre a condição 36x",
      now: baseTime,
    });

    expect(rWallet.routed).toBe(true);
    expect(rWallet.mode).toBe("assigned_wallet");
    expect(rWallet.suppressSdr).toBe(true);
    expect(rWallet.operator?.id).toBe(PAMELA_ID);
    expect(rWallet.operator?.name).toBe("Pamela Titato");
    expect(rWallet.conversation?.queueState).toBe("meus");
    expect(rWallet.conversation?.operatorId).toBe(PAMELA_ID);
    expect(rWallet.conversation?.sectorId).toBe(PERSONNALITE_SECTOR_ID);
    // Fluxo SDR residual encerrado
    expect(state.activeFlowRows[0].outcome).toBe("stopped");
    // Cursor do rodízio NÃO foi avançado
    expect(state.configRows[0].config.rules[0].cursorIndex).toBe(0);
    expect(state.insertedMessages[0].content).toContain("carteira pré-atribuída");
    expect(state.insertedMessages[0].metaDetails.routedViaExistingWallet).toBe(true);

    // Cliente 2 SEM carteira continua caindo normalmente no 1º do rodízio (Diana, cursor 0 -> 1)
    const rRodizio = await routeTemplateReplyInTx(tx, {
      tenantId: "tenant-a",
      conversationId: "conv-2",
      contactId: "c-2",
      clientName: "Cliente 2",
      incomingText: "Tenho interesse",
      now: baseTime,
    });

    expect(rRodizio.routed).toBe(true);
    expect(rRodizio.mode).toBe("assigned_rodizio");
    expect(rRodizio.operator?.id).toBe(DIANA_ID);
    expect(state.configRows[0].config.rules[0].cursorIndex).toBe(1);
  });

  test("quando respectExistingWallet=false, ignora walletOperatorId e mantém o rodízio exclusivo", async () => {
    const state = makeBaseState();
    state.configRows[0].config.rules[0].respectExistingWallet = false;
    state.contactRows[0].walletOperatorId = PAMELA_ID;
    const tx = createMockTx(state);

    const r = await routeTemplateReplyInTx(tx, {
      tenantId: "tenant-a",
      conversationId: "conv-1",
      contactId: "c-1",
      clientName: "Cliente 1",
      incomingText: "Quero falar sobre a máquina",
      now: baseTime,
    });

    expect(r.routed).toBe(true);
    expect(r.mode).toBe("assigned_rodizio");
    expect(r.operator?.id).toBe(DIANA_ID);
    expect(state.configRows[0].config.rules[0].cursorIndex).toBe(1);
  });
});
