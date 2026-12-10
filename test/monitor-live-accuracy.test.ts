import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  BOILERPLATE_SYSTEM_RE,
  evaluateLiveConversationState,
  isBotHandoffTransferMessage,
  LIVE_DELIVERY_FAILURE_WINDOW_MS,
  type LiveConvSqlSummary,
} from "../src/lib/monitor/live-evaluator";
import {
  computeLiveSummary,
  filterLiveDataset,
  recomputeOperatorMetrics,
} from "../src/lib/monitor/live-filters";
import type { LiveConversation, LiveData, LiveOperator } from "../src/lib/monitor-mock-data";

const NOW = new Date("2026-12-10T13:18:00.000Z"); // 10:18 BRT
const TODAY_BRT = "2026-12-10";

function emptySummary(overrides: Partial<LiveConvSqlSummary> = {}): LiveConvSqlSummary {
  return {
    hasCycleRealMsg: false,
    hasAnyRealMsg: false,
    lastValidMsgId: null,
    lastValidSenderType: null,
    lastValidContent: null,
    lastValidSentAt: null,
    lastValidProvider: null,
    lastAnyContent: null,
    lastClientMsgId: null,
    lastClientContent: null,
    lastClientSentAt: null,
    lastClientProvider: null,
    firstUnansweredClientSentAt: null,
    hasHumanReplyAfterLastClient: false,
    unresolvedFailedCount48h: 0,
    lastFailedContent48h: null,
    ...overrides,
  };
}

describe("Monitoramento Ao Vivo — Motor de Precisão (evaluateLiveConversationState)", () => {
  it("1. Cadastros vazios na fila ou com operador ('Atendimento iniciado.', 'Contato criado...', 'Atendimento iniciado pelo CRM') NUNCA entram em atraso e vão para S/ Início", () => {
    const samples = [
      "Atendimento iniciado.",
      "Contato criado. Aguardando captura do atendimento.",
      "Contato criado e atendimento iniciado.",
      "Atendimento iniciado pelo CRM",
      "Aguardando atendente…",
    ];

    for (const txt of samples) {
      expect(BOILERPLATE_SYSTEM_RE.test(txt)).toBe(true);
      const res = evaluateLiveConversationState({
        now: NOW,
        todayBrt: TODAY_BRT,
        conversation: {
          queueState: "fila",
          operatorId: null,
          lastMessageText: txt,
          lastMessageTime: "2026-11-10T19:35:06.000Z", // 29 dias atrás (caso Jailson Marins / Rômulo)
        },
        summary: emptySummary(),
      });

      expect(res.isUnanswered).toBe(false);
      expect(res.waitingMinutes).toBe(0);
      expect(res.hasRealInteraction).toBe(false);
      expect(res.isActiveToday).toBe(false);
      expect(res.activityCategory).toBe("awaiting_first_contact");
    }
  });

  it("2. Conversas na fila já respondidas por operador (casos Ivan Rezende 34d / Luiz Figueira 28d) NÃO entram como esperando resposta", () => {
    const res = evaluateLiveConversationState({
      now: NOW,
      todayBrt: TODAY_BRT,
      conversation: {
        queueState: "fila",
        operatorId: null,
        lastMessageText: "Atendimento iniciado.",
        lastMessageTime: "2026-11-11T17:36:17.000Z",
      },
      summary: emptySummary({
        hasCycleRealMsg: true,
        hasAnyRealMsg: true,
        lastValidMsgId: "msg-agent-denise",
        lastValidSenderType: "agent",
        lastValidContent: "Olá. Boa tarde! Tudo bem?",
        lastValidSentAt: "2026-11-05T20:44:45.000Z",
        lastValidProvider: "rd_conversas",
        lastClientMsgId: "msg-client-ivan",
        lastClientContent: "Áudio enviado",
        lastClientSentAt: "2026-11-04T16:45:07.000Z",
        lastClientProvider: "rd_conversas",
        hasHumanReplyAfterLastClient: true,
      }),
    });

    expect(res.isUnanswered).toBe(false);
    expect(res.waitingMinutes).toBe(0);
    expect(res.hasRealInteraction).toBe(true);
    expect(res.isActiveToday).toBe(false);
    expect(res.activityCategory).toBe("dormant");
  });

  it("3. Conversa já encerrada e reaberta em fila sem novas mensagens (casos Qualidade Danilla / Gerson / Francisco Garroux) NÃO entra em espera nem em S/ Início", () => {
    const res = evaluateLiveConversationState({
      now: NOW,
      todayBrt: TODAY_BRT,
      conversation: {
        queueState: "fila",
        operatorId: null,
        lastMessageText: "Muito obrigada pela atenção, então.",
        lastMessageTime: "2026-11-16T12:45:12.000Z",
      },
      summary: emptySummary({
        hasCycleRealMsg: false, // pós-last_closed não houve nenhuma nova mensagem
        hasAnyRealMsg: true,
        lastAnyContent: "Atendimento encerrado e encaminhado para os Finalizados.",
      }),
    });

    expect(res.isUnanswered).toBe(false);
    expect(res.waitingMinutes).toBe(0);
    expect(res.hasRealInteraction).toBe(false);
    expect(res.activityCategory).toBe("dormant");
  });

  it("4. Transferência do bot para consultor humano sem resposta do consultor (casos Débora / Laureano) conta como esperando resposta desde o handoff", () => {
    const botHandoffText =
      "Seu atendimento foi encaminhado para Keicy Cardoso. A equipe dará continuidade por aqui.";
    expect(isBotHandoffTransferMessage(botHandoffText, "meta")).toBe(true);
    expect(isBotHandoffTransferMessage(botHandoffText, "rd_conversas")).toBe(false);

    const res = evaluateLiveConversationState({
      now: NOW,
      todayBrt: TODAY_BRT,
      conversation: {
        queueState: "meus",
        operatorId: "op-keicy",
        lastMessageText: botHandoffText,
        lastMessageTime: "2026-12-10T12:18:00.000Z",
      },
      summary: emptySummary({
        hasCycleRealMsg: true,
        hasAnyRealMsg: true,
        lastValidMsgId: "msg-bot-handoff",
        lastValidSenderType: "bot",
        lastValidContent: botHandoffText,
        lastValidSentAt: "2026-12-10T12:18:00.000Z", // 60 min antes de NOW
        lastValidProvider: "meta",
        lastClientMsgId: "msg-client-escova",
        lastClientContent: "Preciso da escova de reposição da seladora",
        lastClientSentAt: "2026-12-10T12:10:00.000Z",
        lastClientProvider: "meta",
        hasHumanReplyAfterLastClient: false,
      }),
    });

    expect(res.isUnanswered).toBe(true);
    expect(res.waitingMinutes).toBe(60);
    expect(res.lastMessage).toBe("Preciso da escova de reposição da seladora");
    expect(res.isActiveToday).toBe(true);
    expect(res.activityCategory).toBe("waiting_reply");

    // Em contraste: bot de pesquisa NPS legado do RD Conversas NÃO gera falso atraso
    const legacyBot = evaluateLiveConversationState({
      now: NOW,
      todayBrt: TODAY_BRT,
      conversation: {
        queueState: "meus",
        operatorId: "op-melissa",
        lastMessageText: "Ajude-nos avaliando a qualidade do atendimento.",
        lastMessageTime: "2025-04-11T20:21:56.000Z",
      },
      summary: emptySummary({
        hasCycleRealMsg: true,
        hasAnyRealMsg: true,
        lastValidMsgId: "msg-rd-nps",
        lastValidSenderType: "bot",
        lastValidContent: "Ajude-nos avaliando a qualidade do atendimento.",
        lastValidSentAt: "2025-04-11T20:21:56.000Z",
        lastValidProvider: "rd_conversas",
        lastClientMsgId: "msg-rd-c1",
        lastClientContent: "Obrigado",
        lastClientSentAt: "2025-04-11T20:20:00.000Z",
        lastClientProvider: "rd_conversas",
        hasHumanReplyAfterLastClient: false,
      }),
    });

    expect(legacyBot.isUnanswered).toBe(false);
    expect(legacyBot.waitingMinutes).toBe(0);
  });

  it("5. Respeita supressão contextual (conversation_alert_assessments) para cortesias finais e invalida se chegar nova mensagem do cliente", () => {
    const baseSummary = emptySummary({
      hasCycleRealMsg: true,
      hasAnyRealMsg: true,
      lastValidMsgId: "msg-ok-1",
      lastValidSenderType: "client",
      lastValidContent: "Ok, fico no aguardo",
      lastValidSentAt: "2026-12-10T11:18:00.000Z",
      lastValidProvider: "meta",
      lastClientMsgId: "msg-ok-1",
      lastClientContent: "Ok, fico no aguardo",
      lastClientSentAt: "2026-12-10T11:18:00.000Z",
      lastClientProvider: "meta",
      firstUnansweredClientSentAt: "2026-12-10T11:18:00.000Z",
    });

    // Com assessment IA closing_courtesy >= 0.80 para a MESMA mensagem -> suprimido!
    const suppressed = evaluateLiveConversationState({
      now: NOW,
      todayBrt: TODAY_BRT,
      conversation: {
        queueState: "meus",
        operatorId: "op-keicy",
        lastMessageText: "Ok, fico no aguardo",
        lastMessageTime: "2026-12-10T11:18:00.000Z",
      },
      summary: baseSummary,
      assessment: {
        lastClientMessageId: "msg-ok-1",
        classification: "closing_courtesy",
        confidence: 0.94,
        manualOverride: null,
      },
    });

    expect(suppressed.isUnanswered).toBe(false);
    expect(suppressed.waitingMinutes).toBe(0);
    expect(suppressed.suppressedByAssessment).toBe(true);
    expect(suppressed.isActiveToday).toBe(true);
    expect(suppressed.activityCategory).toBe("active_today");

    // Se o cliente mandou uma NOVA mensagem (msg-new-2) -> supressão invalidada automaticamente!
    const reactivated = evaluateLiveConversationState({
      now: NOW,
      todayBrt: TODAY_BRT,
      conversation: {
        queueState: "meus",
        operatorId: "op-keicy",
        lastMessageText: "Conseguiu o boleto?",
        lastMessageTime: "2026-12-10T12:48:00.000Z",
      },
      summary: {
        ...baseSummary,
        lastValidMsgId: "msg-new-2",
        lastValidContent: "Conseguiu o boleto?",
        lastValidSentAt: "2026-12-10T12:48:00.000Z",
        lastClientMsgId: "msg-new-2",
        lastClientContent: "Conseguiu o boleto?",
        lastClientSentAt: "2026-12-10T12:48:00.000Z",
        firstUnansweredClientSentAt: "2026-12-10T12:48:00.000Z",
      },
      assessment: {
        lastClientMessageId: "msg-ok-1",
        classification: "closing_courtesy",
        confidence: 0.94,
        manualOverride: null,
      },
    });

    expect(reactivated.isUnanswered).toBe(true);
    expect(reactivated.waitingMinutes).toBe(30);
    expect(reactivated.suppressedByAssessment).toBe(false);
  });
});

describe("Monitoramento Ao Vivo — Correções de Métricas e Paridade em live-filters.ts", () => {
  function makeConv(overrides: Partial<LiveConversation> = {}): LiveConversation {
    return {
      id: overrides.id ?? "c-1",
      contactName: overrides.contactName ?? "Cliente",
      contactPhone: overrides.contactPhone ?? "5511999990000",
      queueState: overrides.queueState ?? "meus",
      lastMessage: overrides.lastMessage ?? "Oi",
      lastMessageTime: overrides.lastMessageTime ?? "2026-12-10T12:00:00.000Z",
      waitingMinutes: overrides.waitingMinutes ?? 0,
      isUnanswered: overrides.isUnanswered ?? false,
      hasRealInteraction: overrides.hasRealInteraction ?? true,
      isActiveToday: overrides.isActiveToday ?? false,
      activityCategory: overrides.activityCategory ?? "dormant",
      sentMessagesToday: overrides.sentMessagesToday ?? 0,
      responseDeltasMinutes: overrides.responseDeltasMinutes ?? [],
      messages: [],
      ...overrides,
    };
  }

  it("CONVERSANDO HOJE não soma mais chats antigos em espera (!isActiveToday) e contabiliza chats finalizados hoje", () => {
    const op: LiveOperator = {
      operatorId: "op-keicy",
      operatorName: "Keicy Cardoso",
      status: "disponivel",
      isOnline: true,
      extraSentMessagesToday: 12,
      extraResponseDeltasToday: [4, 6],
      closedActiveTodayCount: 3,
      conversations: [
        // Antiga em espera (ontem -> NÃO é "hoje"!)
        makeConv({
          id: "c-old-wait",
          operatorId: "op-keicy",
          isUnanswered: true,
          waitingMinutes: 1500,
          isActiveToday: false,
          activityCategory: "waiting_reply",
          sentMessagesToday: 0,
        }),
        // Interação real hoje
        makeConv({
          id: "c-today",
          operatorId: "op-keicy",
          isUnanswered: false,
          isActiveToday: true,
          activityCategory: "active_today",
          sentMessagesToday: 8,
          responseDeltasMinutes: [8],
        }),
      ],
    };

    const updated = recomputeOperatorMetrics(op, op.conversations, {
      includeExtraTodayMetrics: true,
    });
    expect(updated.waitingReplyCount).toBe(1);
    // 1 aberta hoje + 3 finalizadas hoje = 4 (NÃO inclui c-old-wait!)
    expect(updated.activeTodayCount).toBe(4);
    // 8 abertas + 12 finalizadas hoje = 20
    expect(updated.sentMessagesToday).toBe(20);
    // média(8, 4, 6) = 6
    expect(updated.avgResponseMinutesToday).toBe(6);
  });

  it("computeLiveSummary e filterLiveDataset contabilizam S/ Início da fila e excluem fila vazia/respondida de Espera", () => {
    const liveData: LiveData = {
      operators: [
        {
          operatorId: "op-1",
          operatorName: "Consultor A",
          status: "disponivel",
          isOnline: true,
          conversations: [
            makeConv({
              id: "op-wait",
              operatorId: "op-1",
              isUnanswered: true,
              waitingMinutes: 25,
              isActiveToday: true,
              activityCategory: "waiting_reply",
            }),
            makeConv({
              id: "op-unstarted",
              operatorId: "op-1",
              isUnanswered: false,
              waitingMinutes: 0,
              hasRealInteraction: false,
              isActiveToday: false,
              activityCategory: "awaiting_first_contact",
            }),
          ],
        },
      ],
      unassigned: [
        // Cadastro vazio na fila (caso Jailson Marins) -> vai para S/ Início, NUNCA para Espera!
        makeConv({
          id: "q-empty",
          queueState: "fila",
          isUnanswered: false,
          waitingMinutes: 0,
          hasRealInteraction: false,
          activityCategory: "awaiting_first_contact",
        }),
        // Fila já respondida (caso Ivan Rezende) -> NÃO entra em Espera nem em S/ Início!
        makeConv({
          id: "q-answered",
          queueState: "fila",
          isUnanswered: false,
          waitingMinutes: 0,
          hasRealInteraction: true,
          activityCategory: "dormant",
        }),
        // Cliente real aguardando na fila
        makeConv({
          id: "q-real-wait",
          queueState: "fila",
          isUnanswered: true,
          waitingMinutes: 40,
          hasRealInteraction: true,
          isActiveToday: true,
          activityCategory: "waiting_reply",
        }),
      ],
      automation: [
        makeConv({
          id: "auto-1",
          queueState: "automacao",
          isUnanswered: true,
          waitingMinutes: 2,
          isActiveToday: true,
          activityCategory: "waiting_reply",
        }),
      ],
    };

    const filtered = filterLiveDataset(liveData, {});
    expect(filtered.summary.waitingReplyCount).toBe(1); // operadores
    expect(filtered.summary.unassignedQueueCount).toBe(3); // total na fila
    expect(filtered.summary.unassignedWaitingCount).toBe(1); // apenas q-real-wait
    // Total esperando atendimento humano: 1 (op) + 1 (fila real) = 2 (criticalWaitCount = 2, maxWait = 40)
    expect(filtered.summary.criticalWaitCount).toBe(2);
    expect(filtered.summary.maxWaitMinutes).toBe(40);
    // S/ Início soma 1 do operador + 1 vazio da fila = 2
    expect(filtered.summary.awaitingFirstContactCount).toBe(2);

    const directSummary = computeLiveSummary(
      filtered.operators,
      filtered.unassigned,
      filtered.automation,
    );
    expect(directSummary.unassignedWaitingCount).toBe(1);
    expect(directSummary.awaitingFirstContactCount).toBe(2);
  });
});

describe("Monitoramento Ao Vivo — Validação Real da Nova Query SQL em PostgreSQL (PGlite)", () => {
  it("valida corte de ciclo pós-encerramento, falha não resolvida vs resolvida (<48h), hiato rd_conversas->meta (Camila) e isolamento multi-tenant", async () => {
    const pg = new PGlite();
    await pg.exec(`
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        sender_type TEXT NOT NULL,
        content TEXT NOT NULL,
        sent_at TIMESTAMP NOT NULL,
        is_internal_note BOOLEAN DEFAULT FALSE,
        status TEXT DEFAULT 'accepted',
        provider TEXT DEFAULT 'meta'
      );

      INSERT INTO conversations (id, tenant_id) VALUES
        ('conv-camila', 'tecfag'),
        ('conv-danilla-closed', 'tecfag'),
        ('conv-jailson-empty', 'tecfag'),
        ('conv-fail-open', 'tecfag'),
        ('conv-fail-resolved', 'tecfag'),
        ('conv-fail-old', 'tecfag'),
        ('conv-bot-handoff', 'tecfag'),
        ('conv-valem-isolated', 'valem');

      -- 1. Camila: histórico RD Conversas de setembro + nova mensagem Meta em 03/12 -> espera começa em 03/12, NÃO 18/09!
      INSERT INTO messages VALUES
        ('c1', 'tecfag', 'conv-camila', 'agent', 'Vou mandar para engenharia', '2026-09-18 12:38:00', false, 'delivered', 'rd_conversas'),
        ('c2', 'tecfag', 'conv-camila', 'client', 'Tá bom', '2026-09-18 12:39:11', false, 'delivered', 'rd_conversas'),
        ('c3', 'tecfag', 'conv-camila', 'client', 'Boa tarde', '2026-12-03 16:41:52', false, 'accepted', 'meta'),
        ('c4', 'tecfag', 'conv-camila', 'client', 'Precisava de linha de cápsula', '2026-12-03 16:42:03', false, 'accepted', 'meta');

      -- 2. Qualidade Danilla: respondida e encerrada em 16/11 sem novas msgs depois
      INSERT INTO messages VALUES
        ('d1', 'tecfag', 'conv-danilla-closed', 'client', 'Muito obrigada!', '2026-11-16 12:43:43', false, 'accepted', 'meta'),
        ('d2', 'tecfag', 'conv-danilla-closed', 'agent', '💚', '2026-11-16 12:45:12', false, 'read', 'meta'),
        ('d3', 'tecfag', 'conv-danilla-closed', 'system', 'Atendimento encerrado e encaminhado para os Finalizados.', '2026-11-16 12:58:40', true, 'accepted', 'system');

      -- 3. Falha não resolvida (<48h): agente tentou responder e falhou -> cliente continua sem resposta válida e failed=1
      INSERT INTO messages VALUES
        ('f1', 'tecfag', 'conv-fail-open', 'client', 'Olá, quero orçamento', '2026-12-10 10:00:00', false, 'accepted', 'meta'),
        ('f2', 'tecfag', 'conv-fail-open', 'agent', 'Claro! Segue...', '2026-12-10 10:05:00', false, 'failed', 'meta');

      -- 4. Falha resolvida: falhou 10:05 mas reenviou template com sucesso 10:06 -> failed=0 e lastValidSenderType='agent'
      INSERT INTO messages VALUES
        ('r1', 'tecfag', 'conv-fail-resolved', 'client', 'Olá', '2026-12-10 10:00:00', false, 'accepted', 'meta'),
        ('r2', 'tecfag', 'conv-fail-resolved', 'agent', 'Texto fora janela', '2026-12-10 10:05:00', false, 'failed', 'meta'),
        ('r3', 'tecfag', 'conv-fail-resolved', 'agent', 'Template aprovado', '2026-12-10 10:06:00', false, 'delivered', 'meta');

      -- 5. Falha antiga (>48h, de 01/12) -> failed=0
      INSERT INTO messages VALUES
        ('o1', 'tecfag', 'conv-fail-old', 'agent', 'Envio antigo falhou', '2026-12-01 10:00:00', false, 'failed', 'meta');

      -- 6. Bot transferiu para humano sem resposta humana posterior
      INSERT INTO messages VALUES
        ('b1', 'tecfag', 'conv-bot-handoff', 'client', 'Quero peça da seladora', '2026-12-10 11:00:00', false, 'accepted', 'meta'),
        ('b2', 'tecfag', 'conv-bot-handoff', 'bot', 'Seu atendimento foi encaminhado para Keicy Cardoso. A equipe dará continuidade por aqui.', '2026-12-10 11:01:00', false, 'delivered', 'meta');

      -- 7. Isolamento multi-tenant (valem)
      INSERT INTO messages VALUES
        ('v1', 'valem', 'conv-valem-isolated', 'client', 'Orçamento válvula spray', '2026-12-10 11:00:00', false, 'accepted', 'baileys');
    `);

    const failedCutoffIso = new Date(NOW.getTime() - LIVE_DELIVERY_FAILURE_WINDOW_MS).toISOString();

    const result = await pg.query<LiveConvSqlSummary & { conversationId: string }>(
      `
      SELECT
        c.id AS "conversationId",
        s."hasCycleRealMsg",
        s."hasAnyRealMsg",
        s."lastValidMsgId",
        s."lastValidSenderType",
        s."lastValidContent",
        s."lastValidSentAt",
        s."lastValidProvider",
        s."lastAnyContent",
        s."lastClientMsgId",
        s."lastClientContent",
        s."lastClientSentAt",
        s."lastClientProvider",
        s."firstUnansweredClientSentAt",
        s."hasHumanReplyAfterLastClient",
        s."unresolvedFailedCount48h",
        s."lastFailedContent48h"
      FROM conversations c
      CROSS JOIN LATERAL (
        WITH last_closed AS (
          SELECT m.sent_at AS closed_at
          FROM messages m
          WHERE m.tenant_id = $1
            AND m.conversation_id = c.id
            AND m.sender_type = 'system'
            AND (
              m.content ILIKE '%encaminhado para os Finalizados%'
              OR m.content ILIKE '%Atendimento encerrado%'
              OR m.content ILIKE '%Triagem concluída sem transferência%'
              OR m.content ILIKE '%Ciclo concluído/arquivado%'
            )
          ORDER BY m.sent_at DESC, m.id DESC
          LIMIT 1
        ),
        recent_real_all AS (
          SELECT
            m.id,
            m.sender_type,
            m.content,
            m.sent_at,
            m.status,
            m.provider
          FROM messages m
          WHERE m.tenant_id = $1
            AND m.conversation_id = c.id
            AND NOT COALESCE(m.is_internal_note, false)
            AND m.sender_type <> 'system'
          ORDER BY m.sent_at DESC, m.id DESC
          LIMIT 25
        ),
        cycle_real AS (
          SELECT
            r.id,
            r.sender_type,
            r.content,
            r.sent_at,
            r.status,
            r.provider,
            ROW_NUMBER() OVER (ORDER BY r.sent_at DESC, r.id DESC) AS rn_cycle,
            CASE
              WHEN COALESCE(r.status, 'accepted') <> 'failed'
              THEN ROW_NUMBER() OVER (
                PARTITION BY (COALESCE(r.status, 'accepted') <> 'failed')
                ORDER BY r.sent_at DESC, r.id DESC
              )
              ELSE NULL
            END AS rn_valid
          FROM recent_real_all r
          LEFT JOIN last_closed lc ON TRUE
          WHERE lc.closed_at IS NULL OR r.sent_at > lc.closed_at
        ),
        last_non_client_valid AS (
          SELECT MIN(rn_valid) AS non_client_rn
          FROM cycle_real
          WHERE rn_valid IS NOT NULL AND sender_type <> 'client'
        ),
        last_client_valid AS (
          SELECT
            id AS client_id,
            LEFT(content, 280) AS client_content,
            sent_at AS client_sent_at,
            provider AS client_provider,
            rn_valid AS client_rn
          FROM cycle_real
          WHERE rn_valid IS NOT NULL AND sender_type = 'client'
          ORDER BY rn_valid ASC
          LIMIT 1
        ),
        last_failed_48h AS (
          SELECT
            MIN(rn_cycle) AS latest_failed_rn,
            COUNT(*)::int AS failed_cnt
          FROM cycle_real
          WHERE status = 'failed'
            AND sender_type IN ('agent', 'bot')
            AND sent_at >= $2::timestamp
        ),
        last_any AS (
          SELECT LEFT(m.content, 280) AS content
          FROM messages m
          WHERE m.tenant_id = $1
            AND m.conversation_id = c.id
          ORDER BY m.sent_at DESC, m.id DESC
          LIMIT 1
        )
        SELECT
          (COUNT(cr.id) > 0) AS "hasCycleRealMsg",
          EXISTS (SELECT 1 FROM recent_real_all) AS "hasAnyRealMsg",
          MAX(cr.id) FILTER (WHERE cr.rn_valid = 1) AS "lastValidMsgId",
          MAX(cr.sender_type) FILTER (WHERE cr.rn_valid = 1) AS "lastValidSenderType",
          MAX(LEFT(cr.content, 280)) FILTER (WHERE cr.rn_valid = 1) AS "lastValidContent",
          MAX(cr.sent_at) FILTER (WHERE cr.rn_valid = 1) AS "lastValidSentAt",
          MAX(cr.provider) FILTER (WHERE cr.rn_valid = 1) AS "lastValidProvider",
          (SELECT content FROM last_any) AS "lastAnyContent",
          (SELECT client_id FROM last_client_valid) AS "lastClientMsgId",
          (SELECT client_content FROM last_client_valid) AS "lastClientContent",
          (SELECT client_sent_at FROM last_client_valid) AS "lastClientSentAt",
          (SELECT client_provider FROM last_client_valid) AS "lastClientProvider",
          MIN(cr.sent_at) FILTER (
            WHERE cr.rn_valid IS NOT NULL
              AND cr.sender_type = 'client'
              AND (lnc.non_client_rn IS NULL OR cr.rn_valid < lnc.non_client_rn)
              AND (
                COALESCE((SELECT client_provider FROM last_client_valid), '') = 'rd_conversas'
                OR COALESCE(cr.provider, '') <> 'rd_conversas'
              )
          ) AS "firstUnansweredClientSentAt",
          EXISTS (
            SELECT 1
            FROM cycle_real crh
            CROSS JOIN last_client_valid lcv
            WHERE crh.rn_valid IS NOT NULL
              AND crh.sender_type = 'agent'
              AND crh.rn_valid < lcv.client_rn
          ) AS "hasHumanReplyAfterLastClient",
          CASE
            WHEN lf.latest_failed_rn IS NOT NULL
              AND NOT EXISTS (
                SELECT 1
                FROM cycle_real cr_after
                WHERE cr_after.rn_cycle < lf.latest_failed_rn
                  AND COALESCE(cr_after.status, 'accepted') <> 'failed'
              )
            THEN lf.failed_cnt
            ELSE 0
          END AS "unresolvedFailedCount48h",
          CASE
            WHEN lf.latest_failed_rn IS NOT NULL
              AND NOT EXISTS (
                SELECT 1
                FROM cycle_real cr_after
                WHERE cr_after.rn_cycle < lf.latest_failed_rn
                  AND COALESCE(cr_after.status, 'accepted') <> 'failed'
              )
            THEN MAX(LEFT(cr.content, 280)) FILTER (WHERE cr.rn_cycle = lf.latest_failed_rn)
            ELSE NULL
          END AS "lastFailedContent48h"
        FROM last_failed_48h lf
        LEFT JOIN cycle_real cr ON TRUE
        LEFT JOIN last_non_client_valid lnc ON TRUE
        GROUP BY lf.latest_failed_rn, lf.failed_cnt
      ) s
      WHERE c.tenant_id = $1
      ORDER BY c.id
      `,
      ["tecfag", failedCutoffIso],
    );

    // Multi-tenant: apenas 7 conversas de tecfag (valem isolada!)
    expect(result.rows).toHaveLength(7);

    const byId = new Map(result.rows.map((r) => [r.conversationId, r]));

    // 1. Camila: firstUnansweredClientSentAt começa em 03/12 16:41:52 (NÃO 18/09!)
    const camila = byId.get("conv-camila")!;
    expect(camila.hasCycleRealMsg).toBe(true);
    expect(camila.lastValidSenderType).toBe("client");
    expect(new Date(camila.firstUnansweredClientSentAt!).toISOString().slice(0, 10)).toBe(
      "2026-12-03",
    );

    // 2. Danilla encerrada: hasCycleRealMsg=false, hasAnyRealMsg=true
    const danilla = byId.get("conv-danilla-closed")!;
    expect(danilla.hasCycleRealMsg).toBe(false);
    expect(danilla.hasAnyRealMsg).toBe(true);
    expect(danilla.lastValidSenderType).toBeNull();

    // 3. Jailson vazio: retorna linha com hasCycleRealMsg=false, hasAnyRealMsg=false
    const jailson = byId.get("conv-jailson-empty")!;
    expect(jailson.hasCycleRealMsg).toBe(false);
    expect(jailson.hasAnyRealMsg).toBe(false);
    expect(jailson.unresolvedFailedCount48h).toBe(0);

    // 4. Falha aberta (<48h): cliente continua lastValidSenderType='client' e failed=1
    const failOpen = byId.get("conv-fail-open")!;
    expect(failOpen.lastValidSenderType).toBe("client");
    expect(failOpen.unresolvedFailedCount48h).toBe(1);
    expect(failOpen.lastFailedContent48h).toBe("Claro! Segue...");

    // 5. Falha resolvida: failed=0 e lastValidSenderType='agent'
    const failResolved = byId.get("conv-fail-resolved")!;
    expect(failResolved.lastValidSenderType).toBe("agent");
    expect(failResolved.unresolvedFailedCount48h).toBe(0);

    // 6. Falha antiga (>48h): failed=0
    const failOld = byId.get("conv-fail-old")!;
    expect(failOld.unresolvedFailedCount48h).toBe(0);

    // 7. Bot handoff: lastValidSenderType='bot', hasHumanReplyAfterLastClient=false
    const botHandoff = byId.get("conv-bot-handoff")!;
    expect(botHandoff.lastValidSenderType).toBe("bot");
    expect(botHandoff.hasHumanReplyAfterLastClient).toBe(false);
    expect(botHandoff.lastClientContent).toBe("Quero peça da seladora");

    await pg.close();
  });

  it("garante que operators.ts não ressuscita conversas finalizadas para 'fila' ao excluir operador", () => {
    const operatorsSrc = readFileSync(
      resolve(process.cwd(), "src/routes/api/operators.ts"),
      "utf-8",
    );
    expect(operatorsSrc).toContain('ne(conversations.queueState, "finalizados")');
  });
});
