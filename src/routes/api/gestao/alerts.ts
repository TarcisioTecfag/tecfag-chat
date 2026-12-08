import { createFileRoute } from "@tanstack/react-router";
import { db } from "../../../db";
import {
  responseTimeLogs,
  conversations,
  contacts,
  crmAccounts,
  operators,
  messages,
} from "../../../db/schema";
import { eq, isNull, and, or, inArray, ne, desc, sql } from "drizzle-orm";
import {
  resolveGestaoScope,
  matchesScopedConversation,
  serializeGestaoScopeMeta,
} from "../../../lib/gestao-scope";
import {
  getGestaoResponseCache,
  invalidateGestaoNamespaceForTenant,
} from "../../../lib/gestao-response-cache";
import { SlaEngine } from "../../../lib/sla-engine";
import { AuditService } from "../../../lib/audit-service";
import { SupervisorEngine } from "../../../lib/valentina/supervisor-engine";
import { requireSession } from "../../../lib/auth-session";
import { conversationReadCondition } from "../../../lib/access-control/conversation-access";
import { conversationReadRules } from "../../../lib/access-control/conversation-policy";
import { computeOperatorPresenceSnapshot, getBrtDateKey } from "../../../lib/operator-presence";
import {
  enqueueAlertIntentAssessments,
  loadAlertAssessmentsForConversations,
  upsertManualAlertOverride,
  type AlertCandidateForAi,
} from "../../../lib/alert-intent-classifier";
import {
  evaluateConversationAlert,
  parseAlertMediaContent,
} from "../../../lib/gestao-alerts-engine";
import type {
  AlertItem,
  AlertOperatorBottleneck,
  AlertsExecutiveSummary,
  LiveDealSummary,
  LiveMessage,
} from "../../../lib/monitor-mock-data";

const alertsCache = getGestaoResponseCache("alerts", {
  ttlMs: 8_000,
  staleWindowMs: 12_000,
  maxEntries: 80,
});

// Inicializa os engines na primeira request desta rota (lazy init)
SlaEngine.getInstance().start();
AuditService.getInstance().start();
SupervisorEngine.getInstance().start();

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

interface RawAlertMsgRow {
  id: string;
  conversationId: string;
  senderType: "client" | "agent" | "bot" | "system";
  senderName: string | null;
  content: string | null;
  sentAt: Date | string;
  isInternalNote: boolean;
  mediaInterpretation?: string | null;
  status?: string | null;
  errorMessage?: string | null;
  quotedMessageId?: string | null;
  quotedMessageSender?: string | null;
  quotedMessageContent?: string | null;
  metaDetails?: Record<string, unknown> | null;
}

interface RawFinalizedRow {
  conversationId: string;
  finalizedAt: Date | string;
}

interface RawDealRow {
  conversationId: string;
  dealId: string;
  title: string;
  value: string | number | null;
  status: string | null;
  rating: string | number | null;
  ownerId: string | null;
  pipelineName: string | null;
  stageName: string | null;
}

interface RawTaskRow {
  conversationId: string;
  openCount: string | number | null;
  overdueCount: string | number | null;
  nextTitle: string | null;
}

interface RawAuditRow {
  conversationId: string;
  clientSentiment: string | null;
  hadRudeLanguage: boolean | null;
  auditedAt: Date | string | null;
}

interface RawSlaStatRow {
  total: string | number | null;
  withinLimit: string | number | null;
}

function extractRows<T = Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result &&
    typeof result === "object" &&
    "rows" in result &&
    Array.isArray((result as { rows: unknown }).rows)
  ) {
    return (result as { rows: T[] }).rows;
  }
  return [];
}

function canSessionViewAlerts(session: {
  permissions?: {
    views?: { monitor?: boolean; analytics?: boolean };
    monitor?: { canAccessAlerts?: boolean };
    analytics?: { canAccessOverview?: boolean };
  } | null;
}): boolean {
  return (
    (session.permissions?.views?.monitor === true &&
      session.permissions?.monitor?.canAccessAlerts === true) ||
    (session.permissions?.views?.analytics === true &&
      session.permissions?.analytics?.canAccessOverview === true)
  );
}

export const Route = createFileRoute("/api/gestao/alerts")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!canSessionViewAlerts(session)) {
          return new Response(
            JSON.stringify({
              error: "Permissão insuficiente para acessar alertas.",
              code: "FORBIDDEN",
            }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        const url = new URL(request.url);
        const queryTenantId = url.searchParams.get("tenantId");
        if (queryTenantId && queryTenantId !== tenantId) {
          return new Response(
            JSON.stringify({
              error: "Acesso negado ao tenant especificado.",
              code: "FORBIDDEN",
            }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        const includeSummary = url.searchParams.get("summary") === "1";
        const bypassCache =
          url.searchParams.get("fresh") === "1" || url.searchParams.get("refresh") === "1";

        try {
          const rules = conversationReadRules(session);
          const isRestrictedReader = rules.ownOnly || !rules.others;
          const gestaoScope = await resolveGestaoScope(session, url.searchParams, {
            allowLegacyComercialFallback: true,
          });
          const cacheKey = `${isRestrictedReader || gestaoScope.isLocked ? session.operator.id : "shared"}:${includeSummary ? "sum" : "raw"}:${gestaoScope.scopeKey}:${gestaoScope.requestedOperatorId ?? "all"}:${gestaoScope.includeUnassigned ? "u1" : "u0"}:${gestaoScope.isLocked ? "L" : "U"}`;

          const { payload, status: cacheStatus } = await alertsCache.getOrCompute(
            tenantId,
            cacheKey,
            async () => {
              const now = new Date();
              const nowMs = now.getTime();
              const todayBrt = getBrtDateKey(now);

              // 1. Operadores do tenant + presença online em tempo real
              const opList = await db
                .select()
                .from(operators)
                .where(eq(operators.tenantId, tenantId));
              const sectorNameById = new Map(gestaoScope.visibleSectors.map((s) => [s.id, s.name]));

              const opMap = new Map(
                opList.map((op) => {
                  const presence = computeOperatorPresenceSnapshot(
                    op,
                    tenantId,
                    session.operator.id,
                  );
                  return [
                    op.id,
                    {
                      ...op,
                      isOnline: presence.isOnline,
                      lastSeenAtIso: presence.lastSeenAt,
                    },
                  ];
                }),
              );

              // 2. Conversas ativas (não finalizadas) pré-filtradas por escopo no SQL
              const sqlScopedOpIds =
                gestaoScope.isFiltered && gestaoScope.effectiveOperatorIds
                  ? Array.from(gestaoScope.effectiveOperatorIds)
                  : null;
              const sqlPrefilterCond =
                sqlScopedOpIds !== null
                  ? sqlScopedOpIds.length > 0
                    ? or(
                        inArray(conversations.operatorId, sqlScopedOpIds),
                        isNull(conversations.operatorId),
                      )
                    : isNull(conversations.operatorId)
                  : undefined;

              const activeConvs = await db
                .select({
                  id: conversations.id,
                  operatorId: conversations.operatorId,
                  sectorId: conversations.sectorId,
                  contactId: conversations.contactId,
                  queueState: conversations.queueState,
                  lastMessageTime: conversations.lastMessageTime,
                  lastMessageText: conversations.lastMessageText,
                  createdAt: conversations.createdAt,
                  contactName: contacts.name,
                  contactPhone: contacts.phone,
                  contactEmail: contacts.email,
                  contactAvatar: contacts.avatar,
                  walletOperatorId: contacts.walletOperatorId,
                  crmCardUrl: contacts.rdCrmDealLink,
                  accountName: crmAccounts.name,
                  accountTradeName: crmAccounts.tradeName,
                  accountDocument: crmAccounts.document,
                })
                .from(conversations)
                .innerJoin(
                  contacts,
                  and(eq(conversations.contactId, contacts.id), eq(contacts.tenantId, tenantId)),
                )
                .leftJoin(
                  crmAccounts,
                  and(eq(contacts.accountId, crmAccounts.id), eq(crmAccounts.tenantId, tenantId)),
                )
                .where(
                  and(
                    eq(conversations.tenantId, tenantId),
                    conversationReadCondition(session),
                    sqlPrefilterCond,
                    ne(conversations.queueState, "finalizados"),
                  ),
                )
                .orderBy(desc(conversations.lastMessageTime));

              const eligibleConvs = activeConvs.filter((c) => {
                if (!c.operatorId && !c.sectorId && gestaoScope.isFiltered) {
                  return true;
                }
                return matchesScopedConversation(gestaoScope, {
                  operatorId: c.operatorId,
                  sectorId: c.sectorId,
                  queueState: c.queueState,
                  walletOperatorId: c.walletOperatorId,
                  dealOperatorId: null,
                });
              });

              const eligibleIds = eligibleConvs.map((c) => c.id);

              // 3. Logs SLA pendentes abertos
              const openSlaLogs = await db
                .select({
                  id: responseTimeLogs.id,
                  conversationId: responseTimeLogs.conversationId,
                  clientMessageAt: responseTimeLogs.clientMessageAt,
                  overdueThresholdSeconds: responseTimeLogs.overdueThresholdSeconds,
                })
                .from(responseTimeLogs)
                .where(
                  and(
                    eq(responseTimeLogs.tenantId, tenantId),
                    isNull(responseTimeLogs.agentResponseId),
                  ),
                )
                .orderBy(desc(responseTimeLogs.clientMessageAt));

              const openLogByConv = new Map<
                string,
                { id: string; clientMessageAt: Date; overdueThresholdSeconds: number }
              >();
              for (const log of openSlaLogs) {
                if (!openLogByConv.has(log.conversationId)) {
                  openLogByConv.set(log.conversationId, log);
                }
              }

              // 4. Hidratação em lote (zero N+1):
              // - Últimas 16 mensagens REAIS (sem notas internas/sistema, nunca ofuscadas por logs)
              // - Último marco de finalização ("Atendimento encerrado / Finalizados") p/ corte de ciclo
              // - Último sussurro da Supervisão (p/ exibir selo de cobrança no card)
              // - Deals, Tarefas, Auditorias (com audited_at) e Classificações IA persistidas
              const realMessagesByConv = new Map<string, LiveMessage[]>();
              const lastFinalizedByConv = new Map<string, Date>();
              const lastWhisperByConv = new Map<string, LiveMessage>();
              const dealByConvMap = new Map<string, LiveDealSummary>();
              const dealOwnerByConvMap = new Map<string, string>();
              const tasksByConvMap = new Map<
                string,
                { openCount: number; overdueCount: number; nextTitle: string | null }
              >();
              const auditByConvMap = new Map<
                string,
                { clientSentiment: string | null; hadRudeLanguage: boolean; auditedAt: Date | null }
              >();
              let assessmentsByConv = new Map<
                string,
                Awaited<ReturnType<typeof loadAlertAssessmentsForConversations>> extends Map<
                  string,
                  infer V
                >
                  ? V
                  : never
              >();

              if (eligibleIds.length > 0) {
                const idParams = sql.join(
                  eligibleIds.map((id) => sql`${id}`),
                  sql`, `,
                );

                const [
                  rawRealMsgsResult,
                  finalizedRowsResult,
                  whisperRowsResult,
                  dealRowsResult,
                  taskRowsResult,
                  auditRowsResult,
                  loadedAssessments,
                ] = await Promise.all([
                  db.execute(sql`
                    SELECT
                      m.id,
                      m.conversation_id AS "conversationId",
                      m.sender_type AS "senderType",
                      m.sender_name AS "senderName",
                      m.content,
                      m.sent_at AS "sentAt",
                      m.is_internal_note AS "isInternalNote",
                      m.media_interpretation AS "mediaInterpretation",
                      m.status,
                      m.error_message AS "errorMessage",
                      m.quoted_message_id AS "quotedMessageId",
                      m.quoted_message_sender AS "quotedMessageSender",
                      m.quoted_message_content AS "quotedMessageContent",
                      m.meta_details AS "metaDetails"
                    FROM conversations c
                    CROSS JOIN LATERAL (
                      SELECT
                        m.id,
                        m.conversation_id,
                        m.sender_type,
                        m.sender_name,
                        LEFT(COALESCE(m.content, ''), 800) AS content,
                        m.sent_at,
                        m.is_internal_note,
                        m.media_interpretation,
                        m.status,
                        m.error_message,
                        m.quoted_message_id,
                        m.quoted_message_sender,
                        m.quoted_message_content,
                        m.meta_details
                      FROM messages m
                      WHERE m.tenant_id = ${tenantId}
                        AND m.conversation_id = c.id
                        AND m.is_internal_note = false
                        AND m.sender_type <> 'system'
                      ORDER BY m.sent_at DESC, m.id DESC
                      LIMIT 16
                    ) m
                    WHERE c.tenant_id = ${tenantId}
                      AND c.id IN (${idParams})
                    ORDER BY m.conversation_id, m.sent_at ASC, m.id ASC
                  `),

                  db
                    .execute(
                      sql`
                      SELECT DISTINCT ON (m.conversation_id)
                        m.conversation_id AS "conversationId",
                        m.sent_at AS "finalizedAt"
                      FROM messages m
                      WHERE m.tenant_id = ${tenantId}
                        AND m.conversation_id IN (${idParams})
                        AND m.sender_type = 'system'
                        AND (
                          m.content ILIKE '%encaminhado para os Finalizados%'
                          OR m.content ILIKE '%Atendimento encerrado%'
                        )
                      ORDER BY m.conversation_id, m.sent_at DESC, m.id DESC
                    `,
                    )
                    .catch(() => []),

                  db
                    .execute(
                      sql`
                      SELECT DISTINCT ON (m.conversation_id)
                        m.id,
                        m.conversation_id AS "conversationId",
                        m.sender_type AS "senderType",
                        m.sender_name AS "senderName",
                        LEFT(COALESCE(m.content, ''), 400) AS content,
                        m.sent_at AS "sentAt",
                        m.is_internal_note AS "isInternalNote",
                        m.meta_details AS "metaDetails"
                      FROM messages m
                      WHERE m.tenant_id = ${tenantId}
                        AND m.conversation_id IN (${idParams})
                        AND m.is_internal_note = true
                        AND (
                          m.sender_name ILIKE '%Supervisão%'
                          OR (m.meta_details IS NOT NULL AND m.meta_details::text LIKE '%supervisorWhisper%')
                        )
                      ORDER BY m.conversation_id, m.sent_at DESC, m.id DESC
                    `,
                    )
                    .catch(() => []),

                  db
                    .execute(
                      sql`
                      SELECT DISTINCT ON (conv_id)
                        conv_id AS "conversationId",
                        d.id AS "dealId",
                        d.title AS "title",
                        d.value AS "value",
                        d.status AS "status",
                        d.rating AS "rating",
                        d.operator_id AS "ownerId",
                        p.name AS "pipelineName",
                        s.name AS "stageName"
                      FROM (
                        SELECT c.id AS conv_id, cdc.current_deal_id AS deal_id, 1 AS priority
                        FROM conversations c
                        INNER JOIN conversation_deal_contexts cdc
                          ON cdc.conversation_id = c.id AND cdc.tenant_id = ${tenantId}
                        WHERE c.tenant_id = ${tenantId}
                          AND c.id IN (${idParams})
                          AND cdc.current_deal_id IS NOT NULL

                        UNION ALL

                        SELECT ccd.conversation_id AS conv_id, ccd.deal_id AS deal_id, 2 AS priority
                        FROM crm_conversation_deals ccd
                        WHERE ccd.tenant_id = ${tenantId}
                          AND ccd.conversation_id IN (${idParams})
                          AND ccd.is_active = true

                        UNION ALL

                        SELECT c.id AS conv_id, dc.deal_id AS deal_id, 3 AS priority
                        FROM conversations c
                        INNER JOIN crm_deal_contacts dc
                          ON dc.contact_id = c.contact_id AND dc.tenant_id = ${tenantId}
                        WHERE c.tenant_id = ${tenantId}
                          AND c.id IN (${idParams})
                      ) links
                      INNER JOIN crm_deals d
                        ON d.id = links.deal_id AND d.tenant_id = ${tenantId}
                      LEFT JOIN crm_pipelines p
                        ON p.id = d.pipeline_id AND p.tenant_id = ${tenantId}
                      LEFT JOIN crm_stages s
                        ON s.id = d.stage_id AND s.tenant_id = ${tenantId}
                      ORDER BY
                        conv_id,
                        CASE WHEN d.status = 'open' THEN 0 ELSE 1 END ASC,
                        links.priority ASC,
                        d.updated_at DESC
                    `,
                    )
                    .catch(() => []),

                  db
                    .execute(
                      sql`
                      SELECT
                        t.chat_conversation_id AS "conversationId",
                        COUNT(*)::int AS "openCount",
                        COUNT(*) FILTER (WHERE t.due_date IS NOT NULL AND t.due_date < NOW())::int AS "overdueCount",
                        (ARRAY_AGG(t.name ORDER BY t.due_date ASC NULLS LAST))[1] AS "nextTitle"
                      FROM tasks t
                      WHERE t.tenant_id = ${tenantId}
                        AND t.chat_conversation_id IN (${idParams})
                        AND t.status NOT IN ('done', 'completed', 'cancelled')
                      GROUP BY t.chat_conversation_id
                    `,
                    )
                    .catch(() => []),

                  db
                    .execute(
                      sql`
                      SELECT DISTINCT ON (conversation_id)
                        conversation_id AS "conversationId",
                        client_sentiment AS "clientSentiment",
                        had_rude_language AS "hadRudeLanguage",
                        audited_at AS "auditedAt"
                      FROM ai_conversation_audits
                      WHERE tenant_id = ${tenantId}
                        AND conversation_id IN (${idParams})
                      ORDER BY conversation_id, audited_at DESC
                    `,
                    )
                    .catch(() => []),

                  loadAlertAssessmentsForConversations(tenantId, eligibleIds),
                ]);

                assessmentsByConv = loadedAssessments;

                for (const msg of extractRows<RawAlertMsgRow>(rawRealMsgsResult)) {
                  const cid = msg.conversationId;
                  const list = realMessagesByConv.get(cid) || [];
                  list.push({
                    id: msg.id,
                    conversationId: cid,
                    senderType: msg.senderType,
                    senderName: msg.senderName ?? undefined,
                    content: msg.content ?? undefined,
                    sentAt:
                      msg.sentAt instanceof Date ? msg.sentAt.toISOString() : String(msg.sentAt),
                    isInternalNote: Boolean(msg.isInternalNote),
                    mediaInterpretation: msg.mediaInterpretation ?? null,
                    status: msg.status ?? "accepted",
                    errorMessage: msg.errorMessage ?? null,
                    quotedMessageId: msg.quotedMessageId ?? null,
                    quotedMessageSender: msg.quotedMessageSender ?? null,
                    quotedMessageContent: msg.quotedMessageContent ?? null,
                    metaDetails: msg.metaDetails ?? null,
                  });
                  realMessagesByConv.set(cid, list);
                }

                for (const row of extractRows<RawFinalizedRow>(finalizedRowsResult)) {
                  const dt =
                    row.finalizedAt instanceof Date ? row.finalizedAt : new Date(row.finalizedAt);
                  if (!Number.isNaN(dt.getTime())) {
                    lastFinalizedByConv.set(row.conversationId, dt);
                  }
                }

                for (const row of extractRows<RawAlertMsgRow>(whisperRowsResult)) {
                  lastWhisperByConv.set(row.conversationId, {
                    id: row.id,
                    conversationId: row.conversationId,
                    senderType: row.senderType,
                    senderName: row.senderName ?? undefined,
                    content: row.content ?? undefined,
                    sentAt:
                      row.sentAt instanceof Date ? row.sentAt.toISOString() : String(row.sentAt),
                    isInternalNote: true,
                    metaDetails: row.metaDetails ?? null,
                  });
                }

                for (const row of extractRows<RawDealRow>(dealRowsResult)) {
                  if (row.ownerId) {
                    dealOwnerByConvMap.set(row.conversationId, String(row.ownerId));
                  }
                  dealByConvMap.set(row.conversationId, {
                    id: row.dealId,
                    title: row.title,
                    value: row.value !== null && row.value !== undefined ? Number(row.value) : null,
                    status: row.status || "open",
                    pipelineName: row.pipelineName || null,
                    stageName: row.stageName || null,
                    rating: Number(row.rating || 0),
                  });
                }

                for (const row of extractRows<RawTaskRow>(taskRowsResult)) {
                  tasksByConvMap.set(row.conversationId, {
                    openCount: Number(row.openCount || 0),
                    overdueCount: Number(row.overdueCount || 0),
                    nextTitle: row.nextTitle || null,
                  });
                }

                for (const row of extractRows<RawAuditRow>(auditRowsResult)) {
                  const auditedAt = row.auditedAt
                    ? row.auditedAt instanceof Date
                      ? row.auditedAt
                      : new Date(row.auditedAt)
                    : null;
                  auditByConvMap.set(row.conversationId, {
                    clientSentiment: row.clientSentiment ? String(row.clientSentiment) : null,
                    hadRudeLanguage: Boolean(row.hadRudeLanguage),
                    auditedAt: auditedAt && !Number.isNaN(auditedAt.getTime()) ? auditedAt : null,
                  });
                }
              }

              // 5. Avaliar cada conversa via motor puro de alertas
              const alerts: AlertItem[] = [];
              const dismissedAlerts: AlertItem[] = [];
              const staleLogConvIdsToClose: {
                convId: string;
                agentMsgId: string;
                sentAt: Date;
                opId: string | null;
              }[] = [];
              const aiCandidatesToClassify: AlertCandidateForAi[] = [];
              const dismissedLogsToWaive: string[] = [];

              for (const conv of eligibleConvs) {
                // Rechecagem definitiva do escopo agora que dealOwnerByConvMap foi hidratado
                if (
                  !matchesScopedConversation(gestaoScope, {
                    operatorId: conv.operatorId,
                    sectorId: conv.sectorId,
                    queueState: conv.queueState,
                    walletOperatorId: conv.walletOperatorId,
                    dealOperatorId: dealOwnerByConvMap.get(conv.id) ?? null,
                  })
                ) {
                  continue;
                }

                const realMsgs = realMessagesByConv.get(conv.id) || [];
                const lastFinalizedAt = lastFinalizedByConv.get(conv.id) ?? null;
                const openLog = openLogByConv.get(conv.id) ?? null;
                const activeDeal = dealByConvMap.get(conv.id) || null;
                const tasksInfo = tasksByConvMap.get(conv.id) || {
                  openCount: 0,
                  overdueCount: 0,
                  nextTitle: null,
                };
                const latestAudit = auditByConvMap.get(conv.id) ?? null;
                const assessment = assessmentsByConv.get(conv.id) ?? null;

                const evaluation = evaluateConversationAlert({
                  nowMs,
                  conversation: {
                    id: conv.id,
                    queueState: conv.queueState,
                    operatorId: conv.operatorId ?? null,
                    lastMessageTime: conv.lastMessageTime,
                    createdAt: conv.createdAt,
                  },
                  realMessages: realMsgs,
                  lastFinalizedAt,
                  openLog,
                  latestAudit,
                  tasksInfo,
                  activeDeal,
                  assessment,
                });

                if (evaluation.shouldAutoCloseStaleSlaLog && evaluation.staleLogAgentMsg) {
                  staleLogConvIdsToClose.push({
                    convId: conv.id,
                    agentMsgId: evaluation.staleLogAgentMsg.id,
                    sentAt: evaluation.staleLogAgentMsg.sentAt,
                    opId: conv.operatorId ?? null,
                  });
                }

                if (evaluation.status === "none") {
                  continue;
                }

                if (evaluation.status === "dismissed" && openLog) {
                  dismissedLogsToWaive.push(conv.id);
                }

                if (
                  evaluation.needsAiClassification &&
                  evaluation.referenceClientMsg?.id &&
                  evaluation.referenceClientMsg?.sentAt
                ) {
                  aiCandidatesToClassify.push({
                    conversationId: conv.id,
                    lastClientMessageId: evaluation.referenceClientMsg.id,
                    lastClientMessageAt: new Date(evaluation.referenceClientMsg.sentAt),
                    contactName: conv.contactName,
                    recentCycleMessages: evaluation.cycleRealMessages.map((m) => ({
                      id: m.id,
                      senderType: (m.senderType || "client") as
                        "client" | "agent" | "bot" | "system",
                      senderName: m.senderName,
                      content: m.content,
                      mediaInterpretation: m.mediaInterpretation,
                      sentAt: m.sentAt || conv.lastMessageTime,
                    })),
                  });
                }

                // Dados do Operador e Setor
                const opInfo = conv.operatorId ? opMap.get(conv.operatorId) : undefined;
                const fallbackSuggestedOpId = !conv.operatorId
                  ? dealOwnerByConvMap.get(conv.id) || conv.walletOperatorId || null
                  : null;
                const suggestedOpInfo = fallbackSuggestedOpId
                  ? opMap.get(fallbackSuggestedOpId)
                  : undefined;
                const isUnassignedQueue = !conv.operatorId && conv.queueState === "fila";
                const isInAutomation = conv.queueState === "automacao";
                const operatorName = opInfo
                  ? opInfo.name
                  : isUnassignedQueue
                    ? "Fila Humana (Sem consultor)"
                    : isInAutomation
                      ? "Triagem I.A."
                      : "Sem operador";

                const displayMsg = evaluation.displayMsg;
                const parsedMedia = parseAlertMediaContent(
                  displayMsg?.content,
                  displayMsg?.mediaInterpretation,
                );
                const failedMediaPreview = evaluation.lastFailedMsg
                  ? parseAlertMediaContent(
                      evaluation.lastFailedMsg.content,
                      evaluation.lastFailedMsg.mediaInterpretation,
                    ).preview
                  : null;

                const startedAtDate = new Date(conv.createdAt);
                const formattedStartedAt = startedAtDate.toLocaleString("pt-BR", {
                  day: "2-digit",
                  month: "2-digit",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                });

                const resolvedSecInfo =
                  (conv.operatorId ? gestaoScope.operatorSectorMap.get(conv.operatorId) : null) ||
                  (conv.sectorId
                    ? {
                        sectorId: conv.sectorId,
                        sectorName: sectorNameById.get(conv.sectorId) ?? null,
                      }
                    : null) ||
                  (fallbackSuggestedOpId
                    ? (gestaoScope.operatorSectorMap.get(fallbackSuggestedOpId) ?? null)
                    : null);

                // Histórico enxuto para "Espiar Conversa": mensagens reais + último sussurro da Supervisão
                const latestWhisper = lastWhisperByConv.get(conv.id);
                const previewMsgs: LiveMessage[] = [...realMsgs.slice(-14)];
                if (latestWhisper) {
                  previewMsgs.push(latestWhisper);
                  previewMsgs.sort((a, b) => {
                    const ta = a.sentAt ? Date.parse(a.sentAt) : 0;
                    const tb = b.sentAt ? Date.parse(b.sentAt) : 0;
                    return ta - tb;
                  });
                }

                const alertItem: AlertItem = {
                  logId: openLog?.id || `alert-${conv.id}`,
                  conversationId: conv.id,
                  contactName: conv.contactName || "Cliente sem nome",
                  contactPhone: conv.contactPhone,
                  contactEmail: conv.contactEmail ?? null,
                  contactAvatar: conv.contactAvatar ?? null,
                  accountName: conv.accountTradeName || conv.accountName || null,
                  accountDocument: conv.accountDocument ?? null,
                  operatorId: conv.operatorId ?? null,
                  sectorId: resolvedSecInfo?.sectorId ?? null,
                  sectorName: resolvedSecInfo?.sectorName ?? null,
                  suggestedOperatorId: suggestedOpInfo?.id ?? null,
                  suggestedOperatorName: suggestedOpInfo?.name ?? null,
                  operatorName,
                  operatorAvatar: opInfo?.avatar ?? null,
                  operatorIsOnline: opInfo ? Boolean(opInfo.isOnline) : false,
                  operatorStatus:
                    (opInfo?.status as "disponivel" | "ocupado" | "ausente") || "ausente",
                  operatorLastSeenAt: opInfo?.lastSeenAtIso ?? null,
                  queueState: conv.queueState,
                  waitingSeconds: evaluation.waitingSeconds,
                  waitingMinutes: evaluation.waitingMinutes,
                  clientMessageAt: evaluation.clientWaitStartIso,
                  isOverdue: evaluation.isOverdue,
                  isCritical: evaluation.isCritical,
                  isUnanswered: evaluation.isUnanswered,
                  alertType: evaluation.alertType,
                  alertTags: evaluation.alertTags,
                  conflictTriggerText: evaluation.conflictTriggerText,
                  lastClientMessageId: evaluation.referenceClientMsg?.id ?? null,
                  lastMessagePreview: parsedMedia.preview,
                  lastMessageRaw: displayMsg?.content ?? null,
                  lastMessageMediaType: parsedMedia.mediaType,
                  lastMessageMediaId: parsedMedia.mediaId,
                  lastMessageTranscription: displayMsg?.mediaInterpretation ?? null,
                  lastMessageSenderType:
                    (displayMsg?.senderType as "client" | "agent" | "bot" | "system") ??
                    (evaluation.isUnanswered ? "client" : "agent"),
                  lastMessageStatus: displayMsg?.status ?? "accepted",
                  lastMessageError:
                    evaluation.lastFailedMsg?.errorMessage || displayMsg?.errorMessage || null,
                  failedMessagesCount: evaluation.failedMessagesCount,
                  failedMessagePreview: failedMediaPreview,
                  metaWindowOpen: evaluation.metaWindowOpen,
                  metaWindowRemainingMinutes: evaluation.metaWindowRemainingMinutes,
                  activeDeal,
                  crmCardUrl: conv.crmCardUrl ?? null,
                  openTasksCount: tasksInfo.openCount,
                  overdueTasksCount: tasksInfo.overdueCount,
                  nextTaskTitle: tasksInfo.nextTitle,
                  clientSentiment: evaluation.clientSentiment,
                  conversationStartedAt: formattedStartedAt,
                  recentMessages: previewMsgs,
                  dismissal: evaluation.dismissal,
                };

                if (evaluation.status === "dismissed") {
                  dismissedAlerts.push(alertItem);
                } else {
                  alerts.push(alertItem);
                }
              }

              // Auto-cura em background: fecha logs SLA órfãos de conversas já respondidas
              if (staleLogConvIdsToClose.length > 0) {
                void Promise.all(
                  staleLogConvIdsToClose.map((item) =>
                    SlaEngine.getInstance().closeOpenSlaCycles({
                      tenantId,
                      conversationId: item.convId,
                      agentResponseId: item.agentMsgId,
                      agentResponseAt: item.sentAt,
                      operatorId: item.opId,
                    }),
                  ),
                ).catch(() => {});
              }

              // Garante isenção de SLA para conversas já dispensadas que ainda tinham log aberto
              if (dismissedLogsToWaive.length > 0) {
                void Promise.all(
                  dismissedLogsToWaive.map((convId) =>
                    SlaEngine.getInstance().waiveOpenSlaCycleByAiDismissal({
                      tenantId,
                      conversationId: convId,
                    }),
                  ),
                ).catch(() => {});
              }

              // Enfileira classificação contextual Vertex AI em background (sem travar a resposta!)
              if (aiCandidatesToClassify.length > 0) {
                enqueueAlertIntentAssessments(tenantId, aiCandidatesToClassify);
              }

              // Ordenação executiva padrão: Críticos -> Conflito/Overdue -> Espera
              alerts.sort((a, b) => {
                if (a.isCritical !== b.isCritical) return a.isCritical ? -1 : 1;
                const aConflict = a.alertTags?.includes("conflict_risk") ? 1 : 0;
                const bConflict = b.alertTags?.includes("conflict_risk") ? 1 : 0;
                if (aConflict !== bConflict) return bConflict - aConflict;
                if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
                return b.waitingSeconds - a.waitingSeconds;
              });

              dismissedAlerts.sort((a, b) => {
                const ta = a.dismissal?.assessedAt ? Date.parse(a.dismissal.assessedAt) : 0;
                const tb = b.dismissal?.assessedAt ? Date.parse(b.dismissal.assessedAt) : 0;
                if (tb !== ta) return tb - ta;
                return b.waitingSeconds - a.waitingSeconds;
              });

              if (!includeSummary) {
                return JSON.stringify(alerts);
              }

              // 6. Conformidade SLA de Hoje no fuso de Brasília (excluindo ciclos isentados/finalizados)
              let slaCyclesTodayTotal = 0;
              let slaCyclesTodayWithinLimit = 0;
              try {
                const todayStartBrtIso = new Date(`${todayBrt}T00:00:00.000-03:00`).toISOString();
                const scopedOpList = gestaoScope.effectiveOperatorIds
                  ? Array.from(gestaoScope.effectiveOperatorIds)
                  : null;
                const slaScopeClause =
                  scopedOpList !== null
                    ? scopedOpList.length > 0
                      ? sql`AND operator_id IN (${sql.join(
                          scopedOpList.map((id) => sql`${id}`),
                          sql`, `,
                        )})`
                      : sql`AND FALSE`
                    : sql``;
                const slaStatsResult = await db.execute(sql`
                  SELECT
                    COUNT(*)::int AS "total",
                    COUNT(*) FILTER (
                      WHERE (
                        response_time_seconds IS NOT NULL
                        AND response_time_seconds <= overdue_threshold_seconds
                      ) OR (
                        response_time_seconds IS NULL
                        AND is_overdue = false
                        AND EXTRACT(EPOCH FROM (NOW() - client_message_at)) <= overdue_threshold_seconds
                      )
                    )::int AS "withinLimit"
                  FROM response_time_logs
                  WHERE tenant_id = ${tenantId}
                    AND client_message_at >= ${todayStartBrtIso}::timestamptz
                    AND (
                      agent_response_id IS NULL
                      OR agent_response_id NOT IN ('dismissed_no_reply_needed', 'closed_by_finalization')
                    )
                    ${slaScopeClause}
                `);
                const statRow = extractRows<RawSlaStatRow>(slaStatsResult)[0];
                if (statRow) {
                  slaCyclesTodayTotal = Number(statRow.total || 0);
                  slaCyclesTodayWithinLimit = Number(statRow.withinLimit || 0);
                }
              } catch (slaStatErr: unknown) {
                console.warn(
                  "[gestao/alerts] Falha ao calcular conformidade SLA hoje:",
                  slaStatErr instanceof Error ? slaStatErr.message : slaStatErr,
                );
              }

              const slaCompliancePctToday =
                slaCyclesTodayTotal > 0
                  ? Math.round((slaCyclesTodayWithinLimit / slaCyclesTodayTotal) * 100)
                  : null;

              // 7. Concentração de Alertas por Consultor (apenas alertas ativos!)
              const bottleneckMap = new Map<string, AlertOperatorBottleneck>();

              for (const item of alerts) {
                const key = item.operatorId || "__fila__";
                const label = item.operatorId ? item.operatorName : "Fila Humana (Sem consultor)";
                const existing = bottleneckMap.get(key) || {
                  operatorId: key,
                  operatorName: label,
                  operatorAvatar: item.operatorAvatar ?? null,
                  sectorId: item.sectorId ?? null,
                  sectorName: item.sectorName ?? null,
                  isOnline: item.operatorId ? Boolean(item.operatorIsOnline) : false,
                  status: item.operatorStatus || "ausente",
                  totalAlerts: 0,
                  criticalCount: 0,
                  overdueCount: 0,
                  conflictCount: 0,
                  maxWaitMinutes: 0,
                  pipelineAtRiskValue: 0,
                };

                existing.totalAlerts += 1;
                if (item.isCritical) existing.criticalCount += 1;
                if (item.isOverdue) existing.overdueCount += 1;
                if (item.alertTags?.includes("conflict_risk")) existing.conflictCount += 1;
                if (item.waitingMinutes > existing.maxWaitMinutes) {
                  existing.maxWaitMinutes = item.waitingMinutes;
                }
                if (item.activeDeal?.status === "open" && item.activeDeal.value) {
                  existing.pipelineAtRiskValue += Number(item.activeDeal.value);
                }

                bottleneckMap.set(key, existing);
              }

              const operatorBottlenecks = Array.from(bottleneckMap.values()).sort((a, b) => {
                if (b.criticalCount !== a.criticalCount) return b.criticalCount - a.criticalCount;
                if (b.overdueCount !== a.overdueCount) return b.overdueCount - a.overdueCount;
                return b.totalAlerts - a.totalAlerts;
              });

              // 8. Sumário Executivo
              const unansweredAlerts = alerts.filter((a) => a.isUnanswered);
              const maxWaitMinutes = unansweredAlerts.reduce(
                (max, a) => (a.waitingMinutes > max ? a.waitingMinutes : max),
                0,
              );
              const avgWaitMinutes =
                unansweredAlerts.length > 0
                  ? Math.round(
                      unansweredAlerts.reduce((acc, a) => acc + a.waitingMinutes, 0) /
                        unansweredAlerts.length,
                    )
                  : 0;

              const seenDeals = new Set<string>();
              let pipelineAtRiskValue = 0;
              for (const a of alerts) {
                if (
                  a.activeDeal &&
                  a.activeDeal.status === "open" &&
                  !seenDeals.has(a.activeDeal.id)
                ) {
                  seenDeals.add(a.activeDeal.id);
                  pipelineAtRiskValue += Number(a.activeDeal.value || 0);
                }
              }

              const offlineOperatorsWithAlertsCount = operatorBottlenecks.filter(
                (b) => b.operatorId !== "__fila__" && !b.isOnline && b.totalAlerts > 0,
              ).length;

              const summary: AlertsExecutiveSummary = {
                totalAlerts: alerts.length,
                criticalCount: alerts.filter((a) => a.isCritical).length,
                overdueCount: alerts.filter((a) => a.alertTags?.includes("sla_critical")).length,
                warningCount: alerts.filter((a) => a.alertTags?.includes("sla_warning")).length,
                unassignedQueueCount: alerts.filter((a) =>
                  a.alertTags?.includes("unassigned_queue"),
                ).length,
                conflictRiskCount: alerts.filter((a) => a.alertTags?.includes("conflict_risk"))
                  .length,
                metaWindowExpiringCount: alerts.filter((a) =>
                  a.alertTags?.includes("meta_window_expiring"),
                ).length,
                deliveryFailureCount: alerts.filter((a) => a.alertTags?.includes("delivery_failed"))
                  .length,
                overdueTasksAlertsCount: alerts.filter((a) => a.alertTags?.includes("overdue_task"))
                  .length,
                aiDismissedCount: dismissedAlerts.length,
                maxWaitMinutes,
                avgWaitMinutes,
                pipelineAtRiskValue,
                dealsAtRiskCount: seenDeals.size,
                offlineOperatorsWithAlertsCount,
                slaCompliancePctToday,
                slaCyclesTodayTotal,
                slaCyclesTodayWithinLimit,
              };

              return JSON.stringify({
                alerts,
                dismissedAlerts,
                summary,
                operatorBottlenecks,
                scopeMeta: serializeGestaoScopeMeta(gestaoScope),
              });
            },
            { bypassCache },
          );

          return new Response(payload, {
            headers: {
              ...corsHeaders,
              "Content-Type": "application/json",
              "X-Cache": cacheStatus,
            },
          });
        } catch (e: unknown) {
          const errObj = e && typeof e === "object" ? (e as Record<string, unknown>) : null;
          const causeObj =
            errObj?.cause && typeof errObj.cause === "object"
              ? (errObj.cause as Record<string, unknown>)
              : null;
          const errDetail = {
            message: errObj?.message,
            code: errObj?.code,
            detail: errObj?.detail,
            cause: causeObj ? { message: causeObj.message, code: causeObj.code } : null,
          };
          console.error("[gestao/alerts] ERRO:", JSON.stringify(errDetail));
          return new Response(
            JSON.stringify(
              includeSummary
                ? { alerts: [], dismissedAlerts: [], summary: null, operatorBottlenecks: [] }
                : [],
            ),
            {
              status: 200,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            },
          );
        }
      },

      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!canSessionViewAlerts(session)) {
          return new Response(
            JSON.stringify({
              error: "Permissão insuficiente para alterar alertas.",
              code: "FORBIDDEN",
            }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        try {
          const body = (await request.json().catch(() => null)) as {
            action?: "dismiss" | "reactivate";
            conversationId?: string;
            lastClientMessageId?: string | null;
            note?: string | null;
          } | null;

          const action = body?.action;
          const conversationId = String(body?.conversationId || "").trim();
          if (!conversationId || (action !== "dismiss" && action !== "reactivate")) {
            return new Response(
              JSON.stringify({
                error: "Parâmetros inválidos (action e conversationId são obrigatórios).",
                code: "BAD_REQUEST",
              }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          // Verifica existência e permissão de leitura da conversa dentro do tenant da sessão
          const [conv] = await db
            .select({
              id: conversations.id,
              operatorId: conversations.operatorId,
              queueState: conversations.queueState,
            })
            .from(conversations)
            .where(
              and(
                eq(conversations.id, conversationId),
                eq(conversations.tenantId, tenantId),
                conversationReadCondition(session),
              ),
            )
            .limit(1);

          if (!conv) {
            return new Response(
              JSON.stringify({
                error: "Conversa não encontrada ou sem acesso neste tenant.",
                code: "NOT_FOUND",
              }),
              { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          // Resolve a última mensagem real do cliente no banco (autoritativo)
          const [lastClientMsg] = await db
            .select({
              id: messages.id,
              sentAt: messages.sentAt,
            })
            .from(messages)
            .where(
              and(
                eq(messages.tenantId, tenantId),
                eq(messages.conversationId, conversationId),
                eq(messages.senderType, "client"),
                eq(messages.isInternalNote, false),
              ),
            )
            .orderBy(desc(messages.sentAt), desc(messages.id))
            .limit(1);

          const effectiveLastClientMsgId =
            lastClientMsg?.id || String(body?.lastClientMessageId || "").trim();
          const effectiveLastClientMsgAt = lastClientMsg?.sentAt || new Date();

          if (!effectiveLastClientMsgId) {
            return new Response(
              JSON.stringify({
                error: "Não há mensagem do cliente vinculada a este alerta.",
                code: "NO_CLIENT_MESSAGE",
              }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          await upsertManualAlertOverride({
            tenantId,
            conversationId,
            lastClientMessageId: effectiveLastClientMsgId,
            lastClientMessageAt: effectiveLastClientMsgAt,
            override: action === "dismiss" ? "force_dismiss" : "force_alert",
            operatorId: session.operator.id,
            note: body?.note ?? null,
          });

          if (action === "dismiss") {
            await SlaEngine.getInstance().waiveOpenSlaCycleByAiDismissal({
              tenantId,
              conversationId,
              reason: body?.note || "Dispensado manualmente pela gestão",
            });
          } else {
            // Ao reativar manualmente, garante ciclo SLA aberto para esta mensagem caso não exista
            await SlaEngine.getInstance().openClientSlaCycle({
              tenantId,
              conversationId,
              clientMessageId: effectiveLastClientMsgId,
              clientMessageAt: effectiveLastClientMsgAt,
              operatorId: conv.operatorId ?? null,
            });
          }

          invalidateGestaoNamespaceForTenant(tenantId, "alerts");

          return new Response(
            JSON.stringify({
              ok: true,
              action,
              conversationId,
              lastClientMessageId: effectiveLastClientMsgId,
            }),
            { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        } catch (err: unknown) {
          const message =
            err instanceof Error ? err.message : "Falha ao atualizar status do alerta.";
          console.error("[gestao/alerts POST] Erro:", message);
          return new Response(
            JSON.stringify({
              error: message,
              code: "INTERNAL_ERROR",
            }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
      },
    },
  },
});
