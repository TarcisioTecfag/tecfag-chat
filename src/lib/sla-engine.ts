import { runtimeSingleton } from "./runtime-singleton";
import { isSdrTenant } from "./ai-persona";
/**
 * SLA Engine — Motor de Monitoramento de Tempo de Resposta e Relatórios Automáticos
 *
 * Singleton que roda jobs em background:
 *  - Job 1 (a cada 60s): Varre ciclos SLA pendentes e marca como overdue
 *    quando o cliente aguarda mais do que o threshold configurado.
 *  - Job 2 (a cada 15min): Varre configurações de tenants e dispara relatórios
 *    analíticos executivos diários/semanais gerados por IA para WhatsApp e E-mail.
 *
 *  NOTA: O disparo real agora é delegado ao ReportDispatcher (report-dispatcher.ts).
 *  Se config.reportRequiresApproval=true, o cron apenas salva o rascunho sem enviar.
 */

import { db } from "../db";
import {
  responseTimeLogs,
  operatorDailyMetrics,
  operators,
  tenants,
  channelConfigs,
  conversations,
  messages,
  aiConversationAudits,
  aiReports,
} from "../db/schema";
import { eq, isNull, and, sql, gte, desc, asc, ne } from "drizzle-orm";
import { invalidateGestaoNamespaceForTenant } from "./gestao-response-cache";
import {
  ALERT_AI_MIN_WAIT_SECONDS,
  enqueueAlertIntentAssessments,
  isAssessmentSuppressingAlert,
  loadAlertAssessmentsForConversations,
  shouldEvaluateConversationAlertIntent,
  type AlertCandidateForAi,
} from "./alert-intent-classifier";

// Helper para obter a semana em formato YYYY-WNN
function getWeekString(d: Date) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export class SlaEngine {
  private static instance: SlaEngine;
  private overdueJobInterval: ReturnType<typeof setInterval> | null = null;
  private reportJobInterval: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;

  private constructor() {}

  static getInstance(): SlaEngine {
    if (!SlaEngine.instance) {
      SlaEngine.instance = runtimeSingleton("SlaEngine", () => new SlaEngine());
    }
    return SlaEngine.instance;
  }

  /**
   * Inicia todos os jobs da engine. Idempotente — chamar várias vezes não duplica os jobs.
   */
  start() {
    if (this.isRunning) return;
    this.isRunning = true;

    console.log("[SlaEngine] Iniciando jobs de monitoramento e relatórios...");

    // Job 1: Verificar overdue a cada 60 segundos
    this.overdueJobInterval = setInterval(() => {
      this.runOverdueCheck().catch((e) =>
        console.error("[SlaEngine] Erro no job de overdue:", e)
      );
    }, 60_000);

    // Job 2: Verificar e gerar relatórios executivos a cada 15 minutos
    this.reportJobInterval = setInterval(() => {
      this.runReportEngine().catch((e) =>
        console.error("[SlaEngine] Erro no job de relatórios:", e)
      );
    }, 15 * 60 * 1000);

    // Roda imediatamente na inicialização
    this.runOverdueCheck().catch((e) =>
      console.error("[SlaEngine] Erro na verificação inicial de overdue:", e)
    );

    this.runReportEngine().catch((e) =>
      console.error("[SlaEngine] Erro na geração inicial de relatórios:", e)
    );

    console.log("[SlaEngine] ✓ Jobs iniciados (overdue check: 60s, report engine: 15min)");
  }

  stop() {
    if (this.overdueJobInterval) {
      clearInterval(this.overdueJobInterval);
      this.overdueJobInterval = null;
    }
    if (this.reportJobInterval) {
      clearInterval(this.reportJobInterval);
      this.reportJobInterval = null;
    }
    this.isRunning = false;
    console.log("[SlaEngine] Jobs encerrados.");
  }

  /**
   * Varre todos os ciclos SLA ainda sem resposta.
   * - Pré-classifica conversas >= 3 min sem resposta via Vertex AI (assíncrono) para evitar
   *   penalizar encerramentos/cortesias/adiamentos antes de atingir o limite de 15 min.
   * - Antes de marcar como overdue, valida se o operador já respondeu ou se a conversa foi
   *   dispensada pela IA / gestão para o `lastClientMessageId` atual.
   */
  private async runOverdueCheck() {
    const now = new Date();

    // 1. Pré-aquecimento inteligente: ciclos abertos com >= 3 min sem resposta ainda não vencidos
    // são enfileirados para classificação contextual (Vertex AI) antes de bater o threshold SLA.
    try {
      const preOverdueLogs = await db
        .select({
          tenantId: responseTimeLogs.tenantId,
          conversationId: responseTimeLogs.conversationId,
          clientMessageAt: responseTimeLogs.clientMessageAt,
        })
        .from(responseTimeLogs)
        .where(
          and(
            isNull(responseTimeLogs.agentResponseId),
            sql`EXTRACT(EPOCH FROM (NOW() - ${responseTimeLogs.clientMessageAt})) >= ${ALERT_AI_MIN_WAIT_SECONDS}`,
          ),
        )
        .limit(60);

      if (preOverdueLogs.length > 0) {
        const byTenant = new Map<string, typeof preOverdueLogs>();
        for (const item of preOverdueLogs) {
          const list = byTenant.get(item.tenantId) || [];
          list.push(item);
          byTenant.set(item.tenantId, list);
        }

        for (const [tId, tenantLogs] of byTenant.entries()) {
          const convIds = Array.from(new Set(tenantLogs.map((l) => l.conversationId)));
          const existingAssessments = await loadAlertAssessmentsForConversations(tId, convIds);
          const candidates: AlertCandidateForAi[] = [];

          for (const logItem of tenantLogs) {
            const recentMsgs = await db
              .select({
                id: messages.id,
                senderType: messages.senderType,
                senderName: messages.senderName,
                content: messages.content,
                mediaInterpretation: messages.mediaInterpretation,
                sentAt: messages.sentAt,
                status: messages.status,
              })
              .from(messages)
              .where(
                and(
                  eq(messages.tenantId, tId),
                  eq(messages.conversationId, logItem.conversationId),
                  eq(messages.isInternalNote, false),
                  ne(messages.senderType, "system"),
                ),
              )
              .orderBy(desc(messages.sentAt), desc(messages.id))
              .limit(10);

            if (recentMsgs.length === 0) continue;
            const chronological = [...recentMsgs].reverse();
            const lastValid = [...chronological]
              .reverse()
              .find((m) => m.status !== "failed");
            if (!lastValid || lastValid.senderType !== "client") continue;

            const existing = existingAssessments.get(logItem.conversationId);
            if (existing && existing.lastClientMessageId === lastValid.id) continue;

            const hasPriorOutbound = chronological.some(
              (m) =>
                (m.senderType === "agent" || m.senderType === "bot") &&
                m.status !== "failed" &&
                m.sentAt.getTime() <= lastValid.sentAt.getTime(),
            );
            const waitSecs = Math.max(
              0,
              Math.floor((now.getTime() - new Date(logItem.clientMessageAt).getTime()) / 1000),
            );
            if (
              !shouldEvaluateConversationAlertIntent({
                isUnanswered: true,
                waitingSeconds: waitSecs,
                isConflictRisk: false,
                hasUnresolvedDeliveryFailure: false,
                hasPriorOutboundInCycle: hasPriorOutbound,
                lastClientMessageId: lastValid.id,
              })
            ) {
              continue;
            }

            candidates.push({
              conversationId: logItem.conversationId,
              lastClientMessageId: lastValid.id,
              lastClientMessageAt: lastValid.sentAt,
              recentCycleMessages: chronological.map((m) => ({
                id: m.id,
                senderType: m.senderType as "client" | "agent" | "bot" | "system",
                senderName: m.senderName,
                content: m.content,
                mediaInterpretation: m.mediaInterpretation,
                sentAt: m.sentAt,
              })),
            });
          }

          if (candidates.length > 0) {
            enqueueAlertIntentAssessments(tId, candidates);
          }
        }
      }
    } catch (preErr: any) {
      console.warn("[SlaEngine] Aviso no pré-aquecimento IA de alertas:", preErr?.message || preErr);
    }

    // 2. Busca ciclos pendentes que ainda não foram marcados como overdue
    // e cujo tempo de espera já excedeu o threshold
    const pendingLogs = await db
      .select()
      .from(responseTimeLogs)
      .where(
        and(
          isNull(responseTimeLogs.agentResponseId), // Ainda sem resposta
          eq(responseTimeLogs.isOverdue, false), // Ainda não marcado como overdue
          // Verifica: (now - clientMessageAt) > overdueThresholdSeconds
          sql`EXTRACT(EPOCH FROM (NOW() - ${responseTimeLogs.clientMessageAt})) > ${responseTimeLogs.overdueThresholdSeconds}`
        )
      );

    if (pendingLogs.length === 0) return;

    console.log(`[SlaEngine] Avaliando ${pendingLogs.length} ciclo(s) SLA acima do threshold.`);

    // Carrega avaliações IA/manuais por tenant em lote
    const assessmentsByTenant = new Map<
      string,
      Awaited<ReturnType<typeof loadAlertAssessmentsForConversations>>
    >();
    const convIdsByTenant = new Map<string, string[]>();
    for (const log of pendingLogs) {
      const arr = convIdsByTenant.get(log.tenantId) || [];
      arr.push(log.conversationId);
      convIdsByTenant.set(log.tenantId, arr);
    }
    for (const [tId, ids] of convIdsByTenant.entries()) {
      assessmentsByTenant.set(tId, await loadAlertAssessmentsForConversations(tId, Array.from(new Set(ids))));
    }

    for (const log of pendingLogs) {
      const [conv] = await db
        .select({
          operatorId: conversations.operatorId,
          queueState: conversations.queueState,
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.id, log.conversationId),
            eq(conversations.tenantId, log.tenantId)
          )
        )
        .limit(1);

      if (!conv || conv.queueState === "finalizados") {
        await db
          .update(responseTimeLogs)
          .set({
            agentResponseId: "closed_by_finalization",
            agentResponseAt: now,
            responseTimeSeconds: 0,
          })
          .where(and(eq(responseTimeLogs.id, log.id), eq(responseTimeLogs.tenantId, log.tenantId)));
        invalidateGestaoNamespaceForTenant(log.tenantId, "alerts");
        continue;
      }

      // Verifica última mensagem real válida: se o operador já respondeu, auto-fecha o ciclo sem penalizar
      const [latestReal] = await db
        .select({
          id: messages.id,
          senderType: messages.senderType,
          sentAt: messages.sentAt,
          status: messages.status,
        })
        .from(messages)
        .where(
          and(
            eq(messages.tenantId, log.tenantId),
            eq(messages.conversationId, log.conversationId),
            eq(messages.isInternalNote, false),
            ne(messages.senderType, "system"),
            ne(messages.status, "failed"),
          ),
        )
        .orderBy(desc(messages.sentAt), desc(messages.id))
        .limit(1);

      if (
        latestReal &&
        (latestReal.senderType === "agent" || latestReal.senderType === "bot") &&
        latestReal.sentAt.getTime() >= new Date(log.clientMessageAt).getTime()
      ) {
        await this.closeOpenSlaCycles({
          tenantId: log.tenantId,
          conversationId: log.conversationId,
          agentResponseId: latestReal.id,
          agentResponseAt: latestReal.sentAt,
          operatorId: log.operatorId || conv.operatorId || null,
        });
        continue;
      }

      // Proteção de SLA: se a classificação IA / override manual dispensou o lastClientMessageId atual,
      // isenta o ciclo em vez de marcar overdue e penalizar o consultor.
      const assessment = assessmentsByTenant.get(log.tenantId)?.get(log.conversationId);
      const currentClientMsgId =
        latestReal?.senderType === "client" ? latestReal.id : log.clientMessageId;
      if (isAssessmentSuppressingAlert(assessment, currentClientMsgId)) {
        await this.waiveOpenSlaCycleByAiDismissal({
          tenantId: log.tenantId,
          conversationId: log.conversationId,
          reason: assessment?.reason || "Dispensado por classificação contextual",
        });
        continue;
      }

      const effectiveOperatorId = log.operatorId || conv.operatorId || null;

      // Marca como overdue
      await db
        .update(responseTimeLogs)
        .set({
          isOverdue: true,
          overdueNotifiedAt: now,
          ...(effectiveOperatorId && !log.operatorId ? { operatorId: effectiveOperatorId } : {}),
        })
        .where(and(eq(responseTimeLogs.id, log.id), eq(responseTimeLogs.tenantId, log.tenantId)));

      // Atualiza o overdueCount nas métricas diárias do operador (se houver um atribuído)
      if (effectiveOperatorId) {
        const today = now.toISOString().split("T")[0];
        await this.incrementOperatorOverdue(log.tenantId, effectiveOperatorId, today);
      }
      invalidateGestaoNamespaceForTenant(log.tenantId, "alerts");
    }
  }

  /**
   * Abre um ciclo de SLA para a mensagem do cliente, se ainda não houver um ciclo aberto
   * na mesma conversa (evita criar múltiplos ciclos zumbis quando o cliente manda várias
   * mensagens seguidas antes da resposta do operador).
   */
  async openClientSlaCycle(params: {
    tenantId: string;
    conversationId: string;
    clientMessageId: string;
    clientMessageAt?: Date;
    operatorId?: string | null;
    overdueThresholdSeconds?: number;
  }) {
    const {
      tenantId,
      conversationId,
      clientMessageId,
      clientMessageAt = new Date(),
      operatorId = null,
      overdueThresholdSeconds = 900,
    } = params;

    try {
      const existingOpen = await db
        .select({
          id: responseTimeLogs.id,
          operatorId: responseTimeLogs.operatorId,
        })
        .from(responseTimeLogs)
        .where(
          and(
            eq(responseTimeLogs.tenantId, tenantId),
            eq(responseTimeLogs.conversationId, conversationId),
            isNull(responseTimeLogs.agentResponseId)
          )
        )
        .orderBy(asc(responseTimeLogs.clientMessageAt))
        .limit(1);

      if (existingOpen.length > 0) {
        if (operatorId && !existingOpen[0].operatorId) {
          await db
            .update(responseTimeLogs)
            .set({ operatorId })
            .where(
              and(
                eq(responseTimeLogs.id, existingOpen[0].id),
                eq(responseTimeLogs.tenantId, tenantId)
              )
            );
        }
        return existingOpen[0].id;
      }

      const id = `sla-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await db.insert(responseTimeLogs).values({
        id,
        tenantId,
        conversationId,
        operatorId: operatorId ?? null,
        clientMessageId,
        clientMessageAt,
        overdueThresholdSeconds,
      });
      invalidateGestaoNamespaceForTenant(tenantId, "alerts");
      return id;
    } catch (e: any) {
      console.warn("[SlaEngine] Erro ao abrir ciclo SLA:", e?.message);
      return null;
    }
  }

  /**
   * Fecha TODOS os ciclos SLA abertos de uma conversa quando o operador responde,
   * calculando o tempo de resposta a partir da primeira mensagem não respondida da sequência
   * e atualizando as métricas diárias do operador.
   */
  async closeOpenSlaCycles(params: {
    tenantId: string;
    conversationId: string;
    agentResponseId: string;
    agentResponseAt?: Date;
    operatorId?: string | null;
  }) {
    const {
      tenantId,
      conversationId,
      agentResponseId,
      agentResponseAt = new Date(),
      operatorId = null,
    } = params;

    try {
      const openLogs = await db
        .select()
        .from(responseTimeLogs)
        .where(
          and(
            eq(responseTimeLogs.tenantId, tenantId),
            eq(responseTimeLogs.conversationId, conversationId),
            isNull(responseTimeLogs.agentResponseId)
          )
        )
        .orderBy(asc(responseTimeLogs.clientMessageAt));

      if (openLogs.length === 0) return;

      const earliest = openLogs[0];
      const deltaSeconds = Math.max(
        0,
        Math.floor(
          (agentResponseAt.getTime() - new Date(earliest.clientMessageAt).getTime()) / 1000
        )
      );

      let effectiveOperatorId = operatorId || earliest.operatorId || null;
      if (!effectiveOperatorId) {
        const [conv] = await db
          .select({ operatorId: conversations.operatorId })
          .from(conversations)
          .where(
            and(
              eq(conversations.id, conversationId),
              eq(conversations.tenantId, tenantId)
            )
          )
          .limit(1);
        effectiveOperatorId = conv?.operatorId ?? null;
      }

      await db
        .update(responseTimeLogs)
        .set({
          agentResponseId,
          agentResponseAt,
          responseTimeSeconds: deltaSeconds,
          ...(effectiveOperatorId ? { operatorId: effectiveOperatorId } : {}),
        })
        .where(
          and(
            eq(responseTimeLogs.tenantId, tenantId),
            eq(responseTimeLogs.conversationId, conversationId),
            isNull(responseTimeLogs.agentResponseId)
          )
        );

      if (effectiveOperatorId) {
        await this.updateResponseMetrics(tenantId, effectiveOperatorId, deltaSeconds);
      }
      invalidateGestaoNamespaceForTenant(tenantId, "alerts");
    } catch (e: any) {
      console.warn("[SlaEngine] Erro ao fechar ciclo(s) SLA:", e?.message);
    }
  }

  /**
   * Isenta ciclos SLA abertos quando a IA (ou o gestor manualmente) confirma que a última
   * mensagem do cliente não exige resposta (ex.: agradecimento, encerramento, retorno futuro).
   * Se o ciclo já tiver contabilizado `overdueCount` na métrica diária do operador, estorna 1.
   */
  async waiveOpenSlaCycleByAiDismissal(params: {
    tenantId: string;
    conversationId: string;
    reason?: string;
  }) {
    const { tenantId, conversationId } = params;
    try {
      const openLogs = await db
        .select({
          id: responseTimeLogs.id,
          operatorId: responseTimeLogs.operatorId,
          isOverdue: responseTimeLogs.isOverdue,
          overdueNotifiedAt: responseTimeLogs.overdueNotifiedAt,
        })
        .from(responseTimeLogs)
        .where(
          and(
            eq(responseTimeLogs.tenantId, tenantId),
            eq(responseTimeLogs.conversationId, conversationId),
            isNull(responseTimeLogs.agentResponseId),
          ),
        );

      if (openLogs.length === 0) {
        invalidateGestaoNamespaceForTenant(tenantId, "alerts");
        return;
      }

      const now = new Date();
      await db
        .update(responseTimeLogs)
        .set({
          agentResponseId: "dismissed_no_reply_needed",
          agentResponseAt: now,
          responseTimeSeconds: 0,
          isOverdue: false,
        })
        .where(
          and(
            eq(responseTimeLogs.tenantId, tenantId),
            eq(responseTimeLogs.conversationId, conversationId),
            isNull(responseTimeLogs.agentResponseId),
          ),
        );

      // Estorna eventual overdueCount contabilizado hoje para ciclos que já tinham vencido antes da classificação
      for (const log of openLogs) {
        if (log.isOverdue && log.operatorId && log.overdueNotifiedAt) {
          const dayKey = new Date(log.overdueNotifiedAt).toISOString().split("T")[0];
          await this.decrementOperatorOverdue(tenantId, log.operatorId, dayKey);
        }
      }

      invalidateGestaoNamespaceForTenant(tenantId, "alerts");
    } catch (e: any) {
      console.warn("[SlaEngine] Erro ao isentar ciclo SLA por dispensa IA:", e?.message || e);
    }
  }

  private async decrementOperatorOverdue(tenantId: string, operatorId: string, date: string) {
    try {
      await db
        .update(operatorDailyMetrics)
        .set({
          overdueCount: sql`GREATEST(0, COALESCE(${operatorDailyMetrics.overdueCount}, 0) - 1)`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(operatorDailyMetrics.tenantId, tenantId),
            eq(operatorDailyMetrics.operatorId, operatorId),
            eq(operatorDailyMetrics.date, date),
          ),
        );
    } catch (e: any) {
      console.warn("[SlaEngine] Aviso ao estornar overdueCount:", e?.message || e);
    }
  }

  /**
   * Sincroniza ciclos SLA abertos quando a conversa muda de fila/operador ou é finalizada.
   */
  async syncConversationQueueChange(params: {
    tenantId: string;
    conversationId: string;
    queueState: string;
    operatorId?: string | null;
  }) {
    const { tenantId, conversationId, queueState, operatorId = null } = params;
    try {
      if (queueState === "finalizados") {
        const now = new Date();
        await db
          .update(responseTimeLogs)
          .set({
            agentResponseId: "closed_by_finalization",
            agentResponseAt: now,
            responseTimeSeconds: 0,
          })
          .where(
            and(
              eq(responseTimeLogs.tenantId, tenantId),
              eq(responseTimeLogs.conversationId, conversationId),
              isNull(responseTimeLogs.agentResponseId)
            )
          );
      } else if (queueState === "meus" && operatorId) {
        await db
          .update(responseTimeLogs)
          .set({ operatorId })
          .where(
            and(
              eq(responseTimeLogs.tenantId, tenantId),
              eq(responseTimeLogs.conversationId, conversationId),
              isNull(responseTimeLogs.agentResponseId)
            )
          );
      }
      invalidateGestaoNamespaceForTenant(tenantId, "alerts");
    } catch (e: any) {
      console.warn("[SlaEngine] Erro ao sincronizar fila no SLA:", e?.message);
    }
  }

  /**
   * Varre todos os tenants cadastrados e compila os relatórios executivos diários/semanais
   * no banco (ai_reports) para consulta no painel de BI, disparando via WhatsApp/E-mail
   * apenas quando os canais externos estiverem ativos e sem trava de aprovação humana.
   */
  private async runReportEngine() {
    const activeTenants = await db.select().from(tenants);

    for (const t of activeTenants) {
      if (!isSdrTenant(t.id)) continue;
      const config = await db.query.channelConfigs.findFirst({
        where: eq(channelConfigs.tenantId, t.id),
      });

      const now = new Date();
      const brtFmt = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hour12: false,
      });
      const parts = brtFmt.formatToParts(now);
      const map: Record<string, string> = {};
      for (const p of parts) {
        if (p.type !== "literal") map[p.type] = p.value;
      }
      const brtHour = parseInt(map.hour === "24" ? "0" : (map.hour || "0"), 10);
      const todayStr = `${map.year}-${map.month}-${map.day}`;
      const isPast6PM = brtHour >= 18;

      if (isPast6PM) {
        // 1. Relatório Diário Global (sempre compila para o painel de BI após 18h BRT)
        const exists = await db.query.aiReports.findFirst({
          where: and(
            eq(aiReports.tenantId, t.id),
            eq(aiReports.type, "daily"),
            eq(aiReports.period, todayStr),
            eq(aiReports.scopeKey, "all"),
          ),
        });

        if (!exists) {
          console.log(
            `[SlaEngine] Iniciando geração de Relatório Diário para o tenant: ${t.id} (${todayStr})`
          );
          await this.generateAndSendReport(t.id, "daily", todayStr, config);
        }

        // 1.5. Relatórios Diários segmentados por grupo de gestão (sem disparo externo automático)
        await this.compileScopedManagerReports(t.id, "daily", todayStr);

        // 2. Relatório Semanal (compila na Sexta-feira após as 18h BRT)
        const brtDow = new Date(`${todayStr}T12:00:00.000-03:00`).getDay();
        const isFriday = brtDow === 5;
        if (isFriday) {
          const weekStr = getWeekString(new Date(`${todayStr}T12:00:00.000-03:00`));
          const existsWeekly = await db.query.aiReports.findFirst({
            where: and(
              eq(aiReports.tenantId, t.id),
              eq(aiReports.type, "weekly"),
              eq(aiReports.period, weekStr),
              eq(aiReports.scopeKey, "all"),
            ),
          });

          if (!existsWeekly) {
            console.log(
              `[SlaEngine] Iniciando geração de Relatório Semanal para o tenant: ${t.id} (${weekStr})`
            );
            await this.generateAndSendReport(t.id, "weekly", weekStr, config);
          }

          await this.compileScopedManagerReports(t.id, "weekly", weekStr);
        }
      }
    }
  }

  /**
   * Compila 1 relatório IA segmentado por conjunto único de gestão cadastrado nos setores do tenant.
   * Mantém o disparo externo (WhatsApp/E-mail) exclusivo do relatório global conforme arquitetura.
   */
  private async compileScopedManagerReports(
    tenantId: string,
    type: "daily" | "weekly",
    period: string,
  ) {
    try {
      const { getUniqueManagementScopesForTenant } = await import("./gestao-scope");
      const { buildStoredReport } = await import("./report-builder");
      const { aiReportVersions } = await import("../db/schema");

      const scopes = await getUniqueManagementScopesForTenant(tenantId);
      if (scopes.length === 0) return;

      const now = new Date();
      for (const sc of scopes) {
        const exists = await db.query.aiReports.findFirst({
          where: and(
            eq(aiReports.tenantId, tenantId),
            eq(aiReports.type, type),
            eq(aiReports.period, period),
            eq(aiReports.scopeKey, sc.scopeKey),
          ),
        });
        if (exists) continue;

        const { storedReport, markdown } = await buildStoredReport(
          tenantId,
          type,
          period,
          now,
          {
            scope: {
              scopeKey: sc.scopeKey,
              scopeLabel: sc.scopeLabel,
              sectorIds: sc.sectorIds,
              operatorIds: sc.operatorIds,
              pipelineIds: sc.pipelineIds,
              includeUnassigned: false,
              reportProfile: sc.reportProfile,
            },
          },
        );

        await db
          .insert(aiReports)
          .values({
            id: storedReport.id,
            tenantId,
            type,
            period,
            scopeKey: sc.scopeKey,
            scopeLabel: sc.scopeLabel,
            scopeSectorIds: sc.sectorIds,
            reportMarkdown: markdown,
            reportData: storedReport as any,
            stage: "rascunho",
            currentVersion: "v1",
            headline: storedReport.headline,
            summary: storedReport.summary,
            confidence: storedReport.confidence,
            generatedAt: now,
          })
          .onConflictDoNothing();

        await db
          .insert(aiReportVersions)
          .values({
            id: `rev-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            reportId: storedReport.id,
            tenantId,
            version: "v1",
            createdAt: storedReport.versions[0]?.createdAt ?? storedReport.syncedAt,
            author: storedReport.versions[0]?.author ?? "IA · sla_advisor",
            note: `Síntese automática segmentada (${sc.scopeLabel}).`,
            stage: "rascunho",
            reportData: storedReport as any,
          })
          .onConflictDoNothing();

        console.log(
          `[SlaEngine] ✓ Relatório segmentado salvo (${storedReport.id} · ${sc.scopeLabel})`,
        );
      }
    } catch (err: any) {
      console.warn(
        `[SlaEngine] Aviso ao compilar relatórios segmentados (${tenantId}/${type}/${period}):`,
        err?.message,
      );
    }
  }

  /**
   * Reúne dados consolidados do período, invoca a IA para gerar o relatório Markdown
   * e envia por e-mail (SMTP) e/ou WhatsApp (Baileys/Meta) para múltiplos destinatários.
   * Se config.reportRequiresApproval=true, apenas salva o rascunho sem enviar.
   */
  private async generateAndSendReport(
    tenantId: string,
    type: "daily" | "weekly",
    period: string,
    config: any
  ) {
    try {
      const { buildStoredReport } = await import("./report-builder");
      const { ReportDispatcher } = await import("./report-dispatcher");

      const now = new Date();
      console.log(`[SlaEngine] Construindo relatório v2 (${type}) para ${tenantId}...`);

      // ── Constrói o StoredReport completo via Report Builder ──
      const { storedReport, markdown: markdownReport } = await buildStoredReport(
        tenantId,
        type,
        period,
        now
      );

      // ── Salvar o relatório na tabela aiReports (v2 — com JSON rico) ──
      const reportId = storedReport.id;
      await db
        .insert(aiReports)
        .values({
          id: reportId,
          tenantId,
          type,
          period,
          scopeKey: "all",
          scopeLabel: null,
          scopeSectorIds: [],
          reportMarkdown: markdownReport,
          reportData: storedReport as any,
          stage: "rascunho",
          currentVersion: "v1",
          headline: storedReport.headline,
          summary: storedReport.summary,
          confidence: storedReport.confidence,
          generatedAt: now,
        })
        .onConflictDoNothing();

      // ── Cria o registro de versão v1 ──
      const { aiReportVersions } = await import("../db/schema");
      await db.insert(aiReportVersions).values({
        id: `rev-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        reportId,
        tenantId,
        version: "v1",
        createdAt: storedReport.versions[0]?.createdAt ?? storedReport.syncedAt,
        author: storedReport.versions[0]?.author ?? "IA · sla_advisor",
        note: "Primeira síntese automática do ciclo.",
        stage: "rascunho",
        reportData: storedReport as any,
      });

      console.log(`[SlaEngine] ✓ Relatório v2 salvo em ai_reports (${reportId})`);

      if (!config) return;

      const wantExternalDispatch =
        type === "daily"
          ? Boolean(config.reportDailyWhatsapp || config.reportDailyEmail)
          : Boolean(config.reportWeeklyWhatsapp || config.reportWeeklyEmail);

      if (!wantExternalDispatch) {
        console.log(
          `[SlaEngine] Relatório ${reportId} salvo no painel BI. Disparo externo (WhatsApp/E-mail) desativado para o ciclo.`
        );
        return;
      }

      // ── Disparo: só envia se NÃO exigir aprovação humana ──
      if (config.reportRequiresApproval) {
        console.log(
          `[SlaEngine] Modo aprovação ativo: relatório ${reportId} aguardando aprovação humana. Envio suspenso.`
        );
        return;
      }

      // Disparo automático via ReportDispatcher
      const dispatchResult = await ReportDispatcher.dispatch(tenantId, storedReport, markdownReport);

      if (dispatchResult.whatsappSent.length > 0) {
        console.log(
          `[SlaEngine] ✓ WhatsApp enviado para: ${dispatchResult.whatsappSent.join(", ")}`
        );
      }
      if (dispatchResult.emailSent.length > 0) {
        console.log(`[SlaEngine] ✓ E-mail enviado para: ${dispatchResult.emailSent.join(", ")}`);
      }
      if (dispatchResult.errors.length > 0) {
        console.error(`[SlaEngine] Erros no dispatch:`, dispatchResult.errors);
      }
      if (dispatchResult.skipped.length > 0) {
        console.log(`[SlaEngine] Dispatch pulado: ${dispatchResult.skipped.join("; ")}`);
      }

      // Marca como enviado se ao menos um canal disparou
      if (dispatchResult.whatsappSent.length > 0 || dispatchResult.emailSent.length > 0) {
        await ReportDispatcher.markAsEnviado(reportId, tenantId);
      }
    } catch (e: any) {
      console.error("[SlaEngine] Erro fatal no gerador de relatório v2:", e.message);
    }
  }

  /**
   * Incrementa o contador de overdue do operador nas métricas do dia.
   * Cria o registro se ainda não existir.
   */
  private async incrementOperatorOverdue(tenantId: string, operatorId: string, date: string) {
    const existing = await db
      .select()
      .from(operatorDailyMetrics)
      .where(
        and(
          eq(operatorDailyMetrics.tenantId, tenantId),
          eq(operatorDailyMetrics.operatorId, operatorId),
          eq(operatorDailyMetrics.date, date)
        )
      )
      .limit(1);

    if (existing.length > 0) {
      await db
        .update(operatorDailyMetrics)
        .set({
          overdueCount: (existing[0].overdueCount ?? 0) + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(operatorDailyMetrics.id, existing[0].id),
            eq(operatorDailyMetrics.tenantId, tenantId)
          )
        );
    } else {
      // Busca o nome do operador para desnormalizar
      const op = await db
        .select({ name: operators.name })
        .from(operators)
        .where(and(eq(operators.id, operatorId), eq(operators.tenantId, tenantId)))
        .limit(1);

      await db.insert(operatorDailyMetrics).values({
        id: `odm-${tenantId}-${operatorId}-${date}`,
        tenantId,
        operatorId,
        operatorName: op[0]?.name ?? "Desconhecido",
        date,
        overdueCount: 1,
        totalConversations: 0,
        updatedAt: new Date(),
      });
    }
  }

  /**
   * Atualiza as métricas de tempo de resposta de um operador após cada resposta dada.
   * Chamado externamente após fechar um ciclo SLA.
   */
  async updateResponseMetrics(tenantId: string, operatorId: string, responseTimeSeconds: number) {
    const today = new Date().toISOString().split("T")[0];

    const existing = await db
      .select()
      .from(operatorDailyMetrics)
      .where(
        and(
          eq(operatorDailyMetrics.tenantId, tenantId),
          eq(operatorDailyMetrics.operatorId, operatorId),
          eq(operatorDailyMetrics.date, today)
        )
      )
      .limit(1);

    if (existing.length > 0) {
      const m = existing[0];
      const prevAvg = m.avgResponseTimeSeconds ?? 0;
      const prevMax = m.maxResponseTimeSeconds ?? 0;
      const prevTotal = m.totalConversations ?? 0;

      // Média acumulada incremental: newAvg = (prevAvg * n + newValue) / (n + 1)
      const newAvg = Math.floor((prevAvg * prevTotal + responseTimeSeconds) / (prevTotal + 1));
      const newMax = Math.max(prevMax, responseTimeSeconds);

      await db
        .update(operatorDailyMetrics)
        .set({
          avgResponseTimeSeconds: newAvg,
          maxResponseTimeSeconds: newMax,
          totalConversations: prevTotal + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(operatorDailyMetrics.id, existing[0].id),
            eq(operatorDailyMetrics.tenantId, tenantId)
          )
        );
    } else {
      const op = await db
        .select({ name: operators.name })
        .from(operators)
        .where(and(eq(operators.id, operatorId), eq(operators.tenantId, tenantId)))
        .limit(1);

      await db
        .insert(operatorDailyMetrics)
        .values({
          id: `odm-${tenantId}-${operatorId}-${today}`,
          tenantId,
          operatorId,
          operatorName: op[0]?.name ?? "Desconhecido",
          date: today,
          totalConversations: 1,
          avgResponseTimeSeconds: responseTimeSeconds,
          maxResponseTimeSeconds: responseTimeSeconds,
          overdueCount: 0,
          updatedAt: new Date(),
        })
        .onConflictDoNothing();
    }
  }
}
