import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { evaluateConversationAlert, parseAlertMediaContent } from "../src/lib/gestao-alerts-engine";
import {
  ALERT_AI_MIN_WAIT_SECONDS,
  ALERT_AI_SUPPRESSION_MIN_CONFIDENCE,
  buildBatchAlertIntentPrompt,
  isAssessmentSuppressingAlert,
  parseBatchAlertIntentResponse,
  shouldEvaluateConversationAlertIntent,
  type AlertAssessmentRecord,
} from "../src/lib/alert-intent-classifier";
import {
  getGestaoResponseCache,
  invalidateGestaoNamespaceForTenant,
} from "../src/lib/gestao-response-cache";
import type { LiveMessage } from "../src/lib/monitor-mock-data";

function msg(
  id: string,
  senderType: "client" | "agent" | "bot",
  content: string,
  sentAtIso: string,
  extra?: Partial<LiveMessage>,
): LiveMessage {
  return {
    id,
    conversationId: "conv-1",
    senderType,
    senderName: senderType === "client" ? "Cliente" : senderType === "bot" ? "IA" : "Consultor",
    content,
    sentAt: sentAtIso,
    isInternalNote: false,
    status: "accepted",
    ...extra,
  };
}

describe("Central de Alertas — Motor de Avaliação (Item 2)", () => {
  const NOW = Date.parse("2026-12-08T12:10:00.000Z");

  test("1. Operador já respondeu por último NÃO gera alerta (mesmo com negociação aberta, tarefa vencida, janela 24h ou conflito antigo)", () => {
    const res = evaluateConversationAlert({
      nowMs: NOW,
      conversation: {
        id: "conv-answered",
        queueState: "meus",
        operatorId: "op-1",
        lastMessageTime: "2026-12-08T12:00:00.000Z",
        createdAt: "2026-12-07T10:00:00.000Z",
      },
      realMessages: [
        msg("m1", "client", "Isso é um absurdo, quero cancelar!", "2026-12-07T14:00:00.000Z"),
        msg(
          "m2",
          "agent",
          "Já resolvi tudo para o senhor, segue o boleto atualizado.",
          "2026-12-08T11:50:00.000Z",
        ),
      ],
      openLog: {
        id: "log-stale",
        clientMessageAt: new Date("2026-12-07T14:00:00.000Z"),
        overdueThresholdSeconds: 900,
      },
      latestAudit: {
        clientSentiment: "frustrado",
        hadRudeLanguage: true,
        auditedAt: new Date("2026-12-08T11:00:00.000Z"),
      },
      tasksInfo: { openCount: 2, overdueCount: 1, nextTitle: "Follow-up" },
      activeDeal: {
        id: "deal-1",
        title: "Máquina X",
        value: 50000,
        status: "open",
        pipelineName: "Máquinas",
        stageName: "Negociação",
      },
    });

    expect(res.status).toBe("none");
    expect(res.isUnanswered).toBe(false);
    expect(res.shouldAutoCloseStaleSlaLog).toBe(true);
    expect(res.staleLogAgentMsg?.id).toBe("m2");
  });

  test("2. Única exceção pós-resposta: Falha de Entrega AINDA NÃO RESOLVIDA aparece — mas some se o operador reenviou com sucesso", () => {
    // 2a. Falha não resolvida (nenhum envio válido posterior)
    const unresolved = evaluateConversationAlert({
      nowMs: NOW,
      conversation: {
        id: "conv-fail-open",
        queueState: "meus",
        operatorId: "op-1",
        lastMessageTime: "2026-12-08T11:55:00.000Z",
        createdAt: "2026-12-08T10:00:00.000Z",
      },
      realMessages: [
        msg("m1", "agent", "Olá, bom dia!", "2026-12-08T11:55:00.000Z", {
          status: "failed",
          errorMessage: "131047 Re-engagement message",
        }),
      ],
      tasksInfo: { openCount: 0, overdueCount: 0, nextTitle: null },
      activeDeal: null,
    });

    expect(unresolved.status).toBe("active");
    expect(unresolved.isUnanswered).toBe(false);
    expect(unresolved.alertType).toBe("delivery_failure");
    expect(unresolved.alertTags).toEqual(["delivery_failed"]);
    expect(unresolved.isOverdue).toBe(false);
    expect(unresolved.displayMsg?.id).toBe("m1");
    expect(unresolved.displayMsg?.senderType).toBe("agent");

    // 2b. Falha RESOLVIDA por envio posterior bem-sucedido -> ZERO alerta
    const resolved = evaluateConversationAlert({
      nowMs: NOW,
      conversation: {
        id: "conv-fail-resolved",
        queueState: "meus",
        operatorId: "op-1",
        lastMessageTime: "2026-12-08T11:56:00.000Z",
        createdAt: "2026-12-08T10:00:00.000Z",
      },
      realMessages: [
        msg("m1", "agent", "Olá, bom dia!", "2026-12-08T11:55:00.000Z", {
          status: "failed",
          errorMessage: "131047 Re-engagement message",
        }),
        msg("m2", "agent", "Template oficial enviado", "2026-12-08T11:56:00.000Z", {
          status: "delivered",
        }),
      ],
      tasksInfo: { openCount: 0, overdueCount: 0, nextTitle: null },
      activeDeal: null,
    });

    expect(resolved.status).toBe("none");
    expect(resolved.failedMessagesCount).toBe(0);
  });

  test("3. Caso real Eduardo: cronômetro respeita encerramento anterior (finalizados) e auditoria antiga não marca Atrito em 'Bom dia'", () => {
    const res = evaluateConversationAlert({
      nowMs: Date.parse("2026-12-08T12:10:00.000Z"),
      conversation: {
        id: "conv-rdc-551797523429",
        queueState: "meus",
        operatorId: "op-keicy",
        lastMessageTime: "2026-12-04T16:55:29.001Z",
        createdAt: "2026-09-04T11:21:13.000Z",
      },
      realMessages: [
        msg("old-1", "client", "Bom dia", "2026-11-25T14:24:46.001Z"),
        msg("old-2", "client", "Tudo bem", "2026-11-25T14:24:49.000Z"),
        msg("new-1", "client", "Bom dia", "2026-12-04T16:55:29.001Z"),
      ],
      lastFinalizedAt: new Date("2026-12-01T23:29:12.594Z"),
      latestAudit: {
        clientSentiment: "frustrado",
        hadRudeLanguage: false,
        auditedAt: new Date("2026-11-20T18:00:00.000Z"), // ciclo anterior!
      },
      tasksInfo: { openCount: 0, overdueCount: 0, nextTitle: null },
      activeDeal: null,
    });

    expect(res.status).toBe("active");
    expect(res.isUnanswered).toBe(true);
    // Espera calculada apenas a partir de 04/12 (~91h14m), nunca de 25/11 (12d 21h)!
    expect(res.waitingMinutes).toBeLessThan(95 * 60);
    expect(res.waitingMinutes).toBeGreaterThan(90 * 60);
    expect(res.alertTags).not.toContain("conflict_risk");
    expect(res.displayMsg?.id).toBe("new-1");
    expect(res.displayMsg?.senderType).toBe("client");
    // Novo ciclo sem resposta prévia do consultor -> NUNCA manda para supressão IA!
    expect(res.needsAiClassification).toBe(false);
  });

  test("4. Fila sem consultor após transferência do bot aponta ESTRITAMENTE a mensagem do CLIENTE (nunca a do bot)", () => {
    const res = evaluateConversationAlert({
      nowMs: NOW,
      conversation: {
        id: "conv-fila-handoff",
        queueState: "fila",
        operatorId: null,
        lastMessageTime: "2026-12-08T11:50:00.000Z",
        createdAt: "2026-12-08T11:45:00.000Z",
      },
      realMessages: [
        msg("c1", "client", "Quero cotar uma seladora a vácuo", "2026-12-08T11:49:00.000Z"),
        msg(
          "b1",
          "bot",
          "Perfeito! Estou transferindo para um especialista.",
          "2026-12-08T11:50:00.000Z",
        ),
      ],
      tasksInfo: { openCount: 0, overdueCount: 0, nextTitle: null },
      activeDeal: null,
    });

    expect(res.status).toBe("active");
    expect(res.isUnanswered).toBe(true);
    expect(res.alertTags).toContain("unassigned_queue");
    expect(res.displayMsg?.id).toBe("c1");
    expect(res.displayMsg?.senderType).toBe("client");
    expect(res.displayMsg?.content).toBe("Quero cotar uma seladora a vácuo");
  });

  test("5. Fila sem consultor onde o operador já respondeu por último (sem resposta do cliente) NÃO gera alerta", () => {
    const res = evaluateConversationAlert({
      nowMs: NOW,
      conversation: {
        id: "conv-fila-agent-last",
        queueState: "fila",
        operatorId: null,
        lastMessageTime: "2026-12-08T11:50:00.000Z",
        createdAt: "2026-12-08T11:45:00.000Z",
      },
      realMessages: [
        msg("c1", "client", "Qual o valor?", "2026-12-08T11:45:00.000Z"),
        msg("a1", "agent", "Segue orçamento, fico no aguardo.", "2026-12-08T11:50:00.000Z"),
      ],
      tasksInfo: { openCount: 0, overdueCount: 0, nextTitle: null },
      activeDeal: null,
    });

    expect(res.status).toBe("none");
    expect(res.isUnanswered).toBe(false);
  });

  test("6. Cliente aguardando + resposta do operador que FALHOU: aponta mensagem do cliente E mantém diagnóstico da falha", () => {
    const res = evaluateConversationAlert({
      nowMs: NOW,
      conversation: {
        id: "conv-client-plus-fail",
        queueState: "meus",
        operatorId: "op-1",
        lastMessageTime: "2026-12-08T11:40:00.000Z",
        createdAt: "2026-12-08T11:00:00.000Z",
      },
      realMessages: [
        msg("c1", "client", "Pode me mandar o boleto atualizado?", "2026-12-08T11:30:00.000Z"),
        msg("a1", "agent", "Segue o boleto em anexo", "2026-12-08T11:40:00.000Z", {
          status: "failed",
          errorMessage: "131047 Janela 24h fechada",
        }),
      ],
      tasksInfo: { openCount: 0, overdueCount: 0, nextTitle: null },
      activeDeal: null,
    });

    expect(res.status).toBe("active");
    expect(res.isUnanswered).toBe(true);
    expect(res.displayMsg?.id).toBe("c1");
    expect(res.displayMsg?.senderType).toBe("client");
    expect(res.lastFailedMsg?.id).toBe("a1");
    expect(res.alertTags).toContain("delivery_failed");
    expect(res.alertTags).toContain("sla_critical");
    // Nunca suprime pela IA quando há falha de entrega ativa
    expect(res.needsAiClassification).toBe(false);
  });
});

describe("Supressão Inteligente de Alertas (Vertex AI & Override — Item 3)", () => {
  const NOW = Date.parse("2026-12-08T12:10:00.000Z");

  test("7. Caso real Compras Hilê Mônica: sem avaliação pede classificação IA; após classificação 'closing_courtesy' (>= 0.80) move para 'dismissed'", () => {
    const messages: LiveMessage[] = [
      msg("a1", "agent", "[MEDIA:document]media-1:Hile - 78335.pdf", "2026-11-26T14:40:18.000Z"),
      msg("a2", "agent", "quem comprou já não tenho essa informação", "2026-11-26T14:40:33.000Z"),
      msg("c1", "client", "descobri hehe", "2026-11-26T17:42:45.000Z"),
      msg("c2", "client", "foi o Sidi", "2026-11-26T17:42:54.000Z"),
    ];

    // Antes da classificação IA
    const beforeAi = evaluateConversationAlert({
      nowMs: NOW,
      conversation: {
        id: "conv-hile",
        queueState: "meus",
        operatorId: "op-jessica",
        lastMessageTime: "2026-11-26T17:42:54.000Z",
        createdAt: "2026-11-16T19:11:49.000Z",
      },
      realMessages: messages,
      tasksInfo: { openCount: 0, overdueCount: 0, nextTitle: null },
      activeDeal: null,
    });
    expect(beforeAi.status).toBe("active");
    expect(beforeAi.needsAiClassification).toBe(true);

    // Após classificação IA persistida para c2
    const assessment: AlertAssessmentRecord = {
      id: "caa-1",
      tenantId: "tecfag",
      conversationId: "conv-hile",
      lastClientMessageId: "c2",
      lastClientMessageAt: new Date("2026-11-26T17:42:54.000Z"),
      classification: "closing_courtesy",
      confidence: 0.94,
      reason: "Consultora entregou a NF e cliente apenas compartilhou o desfecho casualmente.",
      suggestedFollowupAt: null,
      model: "gemini-2.5-flash",
      manualOverride: null,
      overrideByOperatorId: null,
      overrideAt: null,
      overrideNote: null,
      assessedAt: new Date("2026-12-08T12:05:00.000Z"),
      updatedAt: new Date("2026-12-08T12:05:00.000Z"),
    };

    const afterAi = evaluateConversationAlert({
      nowMs: NOW,
      conversation: {
        id: "conv-hile",
        queueState: "meus",
        operatorId: "op-jessica",
        lastMessageTime: "2026-11-26T17:42:54.000Z",
        createdAt: "2026-11-16T19:11:49.000Z",
      },
      realMessages: messages,
      tasksInfo: { openCount: 0, overdueCount: 0, nextTitle: null },
      activeDeal: null,
      assessment,
    });
    expect(afterAi.status).toBe("dismissed");
    expect(afterAi.dismissal?.source).toBe("ai");
    expect(afterAi.dismissal?.classification).toBe("closing_courtesy");
    expect(afterAi.dismissal?.confidence).toBe(0.94);

    // INVALDAÇÃO AUTOMÁTICA: cliente manda nova mensagem 'c3' -> alerta volta instantaneamente!
    const afterNewClientMsg = evaluateConversationAlert({
      nowMs: NOW,
      conversation: {
        id: "conv-hile",
        queueState: "meus",
        operatorId: "op-jessica",
        lastMessageTime: "2026-12-08T12:08:00.000Z",
        createdAt: "2026-11-16T19:11:49.000Z",
      },
      realMessages: [
        ...messages,
        msg(
          "c3",
          "client",
          "Agora preciso da segunda via do boleto de dezembro",
          "2026-12-08T12:08:00.000Z",
        ),
      ],
      tasksInfo: { openCount: 0, overdueCount: 0, nextTitle: null },
      activeDeal: null,
      assessment, // ainda apontando para 'c2'
    });
    expect(afterNewClientMsg.status).toBe("active");
    expect(afterNewClientMsg.dismissal).toBeNull();
    expect(afterNewClientMsg.displayMsg?.id).toBe("c3");
  });

  test("8. Fail-open: confiança < 0.80, conflito ativo ou override 'force_alert' nunca suprimem o alerta", () => {
    const lowConf = {
      lastClientMessageId: "c1",
      classification: "closing_courtesy" as const,
      confidence: ALERT_AI_SUPPRESSION_MIN_CONFIDENCE - 0.05,
      manualOverride: null,
    };
    expect(isAssessmentSuppressingAlert(lowConf, "c1")).toBe(false);

    const highConf = {
      lastClientMessageId: "c1",
      classification: "deferred_by_client" as const,
      confidence: 0.95,
      manualOverride: null,
    };
    expect(isAssessmentSuppressingAlert(highConf, "c1")).toBe(true);
    expect(isAssessmentSuppressingAlert(highConf, "c1", { isConflictRisk: true })).toBe(false);
    expect(
      isAssessmentSuppressingAlert(highConf, "c1", { hasUnresolvedDeliveryFailure: true }),
    ).toBe(false);
    expect(isAssessmentSuppressingAlert({ ...highConf, manualOverride: "force_alert" }, "c1")).toBe(
      false,
    );
    expect(
      isAssessmentSuppressingAlert(
        {
          lastClientMessageId: "c1",
          classification: "needs_reply",
          confidence: 0.99,
          manualOverride: "force_dismiss",
        },
        "c1",
      ),
    ).toBe(true);
  });

  test("9. Mensagens com menos de 3 min de espera não disparam IA (economia de tokens)", () => {
    expect(
      shouldEvaluateConversationAlertIntent({
        isUnanswered: true,
        waitingSeconds: ALERT_AI_MIN_WAIT_SECONDS - 1,
        isConflictRisk: false,
        hasUnresolvedDeliveryFailure: false,
        hasPriorOutboundInCycle: true,
        lastClientMessageId: "c1",
      }),
    ).toBe(false);

    expect(
      shouldEvaluateConversationAlertIntent({
        isUnanswered: true,
        waitingSeconds: ALERT_AI_MIN_WAIT_SECONDS,
        isConflictRisk: false,
        hasUnresolvedDeliveryFailure: false,
        hasPriorOutboundInCycle: true,
        lastClientMessageId: "c1",
      }),
    ).toBe(true);
  });

  test("10. Prompt em lote + parser de resposta estruturada do Vertex AI validam e sanitizam todos os campos", () => {
    const prompt = buildBatchAlertIntentPrompt(
      [
        {
          conversationId: "conv-a",
          lastClientMessageId: "m2",
          lastClientMessageAt: new Date("2026-12-08T11:30:00.000Z"),
          recentCycleMessages: [
            {
              id: "m1",
              senderType: "agent",
              content: "Proposta enviada, fico à disposição!",
              sentAt: "2026-12-08T11:20:00.000Z",
            },
            {
              id: "m2",
              senderType: "client",
              content: "Segunda conversamos, vou alinhar com o sócio",
              sentAt: "2026-12-08T11:30:00.000Z",
            },
          ],
        },
      ],
      "2026-12-08T12:10:00.000Z",
    );
    expect(prompt).toContain('id="conv-a"');
    expect(prompt).toContain("deferred_by_client");

    const parsed = parseBatchAlertIntentResponse(
      {
        assessments: [
          {
            conversationId: "conv-a",
            classification: "deferred_by_client",
            confidence: 0.93,
            reason: "Cliente avisou que vai alinhar com o sócio e retorna segunda.",
            suggestedFollowUpDate: "2026-12-14",
          },
          {
            conversationId: "conv-inexistente",
            classification: "closing_courtesy",
            confidence: 0.99,
            reason: "Ignorar ID fora do lote",
          },
        ],
      },
      new Set(["conv-a"]),
    );

    expect(parsed.length).toBe(1);
    expect(parsed[0].conversationId).toBe("conv-a");
    expect(parsed[0].classification).toBe("deferred_by_client");
    expect(parsed[0].confidence).toBe(0.93);
    expect(parsed[0].suggestedFollowUpDate).toBeInstanceOf(Date);
  });

  test("11. Invalidação segmentada de cache por namespace preserva isolamento multi-tenant", async () => {
    const cache = getGestaoResponseCache("alerts-test-ns", { ttlMs: 30_000 });
    let tecfagCalls = 0;
    let valemCalls = 0;

    await cache.getOrCompute("tecfag", "k1", async () => {
      tecfagCalls += 1;
      return `tecfag-${tecfagCalls}`;
    });
    await cache.getOrCompute("valem", "k1", async () => {
      valemCalls += 1;
      return `valem-${valemCalls}`;
    });

    invalidateGestaoNamespaceForTenant("tecfag", "alerts-test-ns");

    const tecfagNext = await cache.getOrCompute("tecfag", "k1", async () => {
      tecfagCalls += 1;
      return `tecfag-${tecfagCalls}`;
    });
    const valemNext = await cache.getOrCompute("valem", "k1", async () => {
      valemCalls += 1;
      return `valem-${valemCalls}`;
    });

    expect(tecfagNext.status).toBe("MISS");
    expect(tecfagNext.payload).toBe("tecfag-2");
    expect(valemNext.status).toBe("HIT");
    expect(valemNext.payload).toBe("valem-1");
  });

  test("12. Migração 0081_conversation_alert_assessments registrada no runner de deploy e idempotente em PostgreSQL real (PGlite)", async () => {
    const runnerContent = readFileSync(
      resolve(process.cwd(), "scripts/apply-platform-access-migration.mjs"),
      "utf8",
    );
    expect(runnerContent).toContain("0081_conversation_alert_assessments");

    const sqlMigration = readFileSync(
      resolve(process.cwd(), "src/db/migrations/0081_conversation_alert_assessments.sql"),
      "utf8",
    );
    const pg = new PGlite();
    await pg.exec(`
      CREATE TABLE tenants (id TEXT PRIMARY KEY);
      CREATE TABLE operators (id TEXT PRIMARY KEY);
      CREATE TABLE conversations (id TEXT PRIMARY KEY);
      INSERT INTO tenants (id) VALUES ('tecfag'), ('valem');
      INSERT INTO operators (id) VALUES ('op-1');
      INSERT INTO conversations (id) VALUES ('conv-1');
    `);

    // Executa 2x para garantir idempotência absoluta
    await pg.exec(sqlMigration);
    await pg.exec(sqlMigration);

    await pg.exec(`
      INSERT INTO conversation_alert_assessments (
        id, tenant_id, conversation_id, last_client_message_id, last_client_message_at,
        classification, confidence, reason, model
      ) VALUES (
        'caa-test-1', 'tecfag', 'conv-1', 'msg-1', NOW(),
        'closing_courtesy', 0.95, 'Cliente agradeceu após envio do boleto', 'gemini-2.5-flash'
      );
    `);

    const rows = await pg.query<{ classification: string; confidence: number }>(
      `SELECT classification, confidence FROM conversation_alert_assessments WHERE tenant_id = 'tecfag' AND conversation_id = 'conv-1'`,
    );
    expect(rows.rows.length).toBe(1);
    expect(rows.rows[0].classification).toBe("closing_courtesy");
    expect(rows.rows[0].confidence).toBeCloseTo(0.95, 2);

    // parseAlertMediaContent garante transcrição de áudio no preview
    const parsedAudio = parseAlertMediaContent("[MEDIA:audio]media-123", "Retorno segunda-feira");
    expect(parsedAudio.mediaType).toBe("audio");
    expect(parsedAudio.preview).toContain("Retorno segunda-feira");
    await pg.close();
  });
});
