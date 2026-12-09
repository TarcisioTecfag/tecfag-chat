/**
 * /api/gestao/quality-analytics
 * ─────────────────────────────────────────────────────────────────────────────
 * Consolida NPS Implícito IA (0–10 e índice -100..+100), Recorrências por
 * Categoria & Máquina/Modelo e Comparação Macro (período atual vs. anterior)
 * estritamente isolado por tenantId da sessão e pelo escopo do gestor.
 *
 * Também expõe POST { action: "backfill_period" } para enfileirar conversas
 * elegíveis do período/escopo atual que ainda não têm NPS/Recorrência.
 */

import { createFileRoute } from "@tanstack/react-router";
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { db } from "../../../db";
import {
  aiConversationAudits,
  aiMissingPartsSignals,
  conversations,
  operators,
  sectors,
} from "../../../db/schema";
import { requireSession, type AuthSessionContext } from "../../../lib/auth-session";
import { conversationReadCondition } from "../../../lib/access-control/conversation-access";
import { resolveGestaoScope, serializeGestaoScopeMeta } from "../../../lib/gestao-scope";
import {
  classifyNpsBand,
  computeNpsSummary,
  computeSafeDeltaPct,
  getBrtDateParts,
  resolveGestaoPeriod,
} from "../../../lib/gestao-period";
import {
  getGestaoResponseCache,
  invalidateAllGestaoCachesForTenant,
} from "../../../lib/gestao-response-cache";
import { ensureDefaultRecurrenceCategories } from "../../../lib/recurrence-taxonomy";
import { AuditService } from "../../../lib/audit-service";
import {
  parseAuditManagerAck,
  resolveAuditTrendDate,
  type AuditManagerAck,
} from "../../../lib/audit-cycle-policy";

const qualityCache = getGestaoResponseCache<string>("gestao:quality-analytics", {
  ttlMs: 25_000,
  staleWindowMs: 90_000,
  maxEntries: 100,
});

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...extraHeaders },
  });
}

function canAccessQualityAnalytics(session: AuthSessionContext): boolean {
  if (session?.operator?.role === "admin") return true;
  if (session?.permissions?.views?.analytics === true) {
    const a = session.permissions.analytics || {};
    if (
      a.canAccessPerformance === true ||
      a.canAccessOverview === true ||
      a.canAccessAiReports === true ||
      a.canAccessQuality === true
    ) {
      return true;
    }
  }
  if (
    session?.permissions?.views?.monitor === true &&
    session?.permissions?.monitor?.canAccessAudits === true
  ) {
    return true;
  }
  return false;
}

function extractRows<T = Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}

/**
 * Retorna exclusivamente o NPS Implícito IA nativo (0–10) gerado pelo motor 0082.
 * Auditorias legadas pré-0082 (npsScore === null) NÃO entram no índice NPS oficial
 * para evitar contaminação de playbooks comerciais antigos em equipes de Suporte/Pós-Venda/Peças.
 */
function getNativeAuditNpsScore(row: { npsScore: number | null }): number | null {
  if (typeof row.npsScore === "number" && Number.isFinite(row.npsScore)) {
    return Math.max(0, Math.min(10, Math.round(row.npsScore)));
  }
  return null;
}

export const Route = createFileRoute("/api/gestao/quality-analytics")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!canAccessQualityAnalytics(session)) {
          return json(
            {
              error: "Permissão insuficiente para acessar Qualidade, NPS IA e Recorrências.",
              code: "FORBIDDEN",
            },
            403,
          );
        }

        const url = new URL(request.url);
        const queryTenantId = url.searchParams.get("tenantId");
        if (queryTenantId && queryTenantId !== tenantId) {
          return json({ error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" }, 403);
        }

        const rawPeriod = url.searchParams.get("period") || "30d";
        const filterCategoryKey = (url.searchParams.get("categoryKey") || "").trim() || null;
        const filterMachineModel = (url.searchParams.get("machineModel") || "").trim() || null;
        const rawNpsBand = (url.searchParams.get("npsBand") || "").trim().toLowerCase();
        const npsBandFilter: "promoter" | "passive" | "detractor" | null =
          rawNpsBand === "promoter" || rawNpsBand === "passive" || rawNpsBand === "detractor"
            ? rawNpsBand
            : null;
        const bypassCache =
          url.searchParams.get("fresh") === "1" || url.searchParams.get("refresh") === "1";

        try {
          const gestaoScope = await resolveGestaoScope(session, url.searchParams);
          const period = resolveGestaoPeriod(rawPeriod);
          const readScope = conversationReadCondition(session);

          const cacheKey = [
            gestaoScope.isLocked ? session.operator.id : "U",
            session.operator.role === "admin" ? "admin" : session.operator.id,
            gestaoScope.scopeKey,
            gestaoScope.requestedOperatorId ?? "all",
            gestaoScope.includeUnassigned ? "u1" : "u0",
            period.periodKey,
            filterCategoryKey ?? "allcat",
            filterMachineModel ?? "allmach",
            npsBandFilter ?? "dashboard",
          ].join("|");

          const { payload, status: cacheStatus } = await qualityCache.getOrCompute(
            tenantId,
            cacheKey,
            async () => {
              const categories = await ensureDefaultRecurrenceCategories(tenantId);
              const categoryColorMap = new Map(
                categories.map((c) => [c.key, c.color || "#2563eb"]),
              );
              const categoryLabelMap = new Map(categories.map((c) => [c.key, c.label]));

              const scopedOpIds = gestaoScope.effectiveOperatorIds
                ? Array.from(gestaoScope.effectiveOperatorIds)
                : null;

              if (
                scopedOpIds !== null &&
                scopedOpIds.length === 0 &&
                !gestaoScope.includeUnassigned
              ) {
                if (npsBandFilter) {
                  return JSON.stringify({
                    band: npsBandFilter,
                    totalCount: 0,
                    returnedCount: 0,
                    periodLabel: period.currentLabel,
                    items: [],
                  });
                }
                return JSON.stringify({
                  period: {
                    periodKey: period.periodKey,
                    currentLabel: period.currentLabel,
                    previousLabel: period.previousLabel,
                    comparisonBadge: period.comparisonBadge,
                    currentStart: period.currentStart.toISOString(),
                    currentEnd: period.currentEnd.toISOString(),
                  },
                  scopeMeta: serializeGestaoScopeMeta(gestaoScope),
                  coverage: {
                    auditedCount: 0,
                    withStructuredNpsCount: 0,
                    legacyExcludedCount: 0,
                    eligiblePendingCount: 0,
                    pendingInQueueCount: 0,
                  },
                  nps: {
                    ...computeNpsSummary([]),
                    previousNpsIndex: null,
                    npsDeltaPoints: null,
                    avgScore100: null,
                    prevAvgScore100: null,
                    scoreDelta: null,
                    frictionFactors: {
                      longResponseGap: 0,
                      missedObjection: 0,
                      rudeLanguage: 0,
                      noFollowUp: 0,
                      unresolved: 0,
                      frustratedClient: 0,
                    },
                    trend: [],
                    byOperator: [],
                    bySector: [],
                    detractorCases: [],
                    detractorSummary: { total: 0, pending: 0, seen: 0 },
                  },
                  recurrences: {
                    totalClassified: 0,
                    previousClassified: 0,
                    deltaPct: null,
                    resolutionRatePct: null,
                    byCategory: [],
                    byMachine: [],
                    topSubthemes: [],
                    recentCases: [],
                  },
                  missingPartsSummary: {
                    totalSignals: 0,
                    openSignals: 0,
                    distinctParts: 0,
                  },
                  categories,
                });
              }

              // Condição de escopo SQL nas auditorias
              const buildAuditScopeCondition = () => {
                if (gestaoScope.requestedOperatorId) {
                  return eq(aiConversationAudits.operatorId, gestaoScope.requestedOperatorId);
                }
                if (gestaoScope.isFiltered) {
                  const branches: Array<SQL | undefined> = [];
                  if (scopedOpIds && scopedOpIds.length > 0) {
                    branches.push(inArray(aiConversationAudits.operatorId, scopedOpIds));
                  }
                  if (gestaoScope.selectedSectorIds.length > 0) {
                    branches.push(
                      inArray(aiConversationAudits.sectorId, gestaoScope.selectedSectorIds),
                    );
                  }
                  if (gestaoScope.includeUnassigned) {
                    branches.push(
                      and(
                        isNull(aiConversationAudits.operatorId),
                        isNull(aiConversationAudits.sectorId),
                      ),
                    );
                  }
                  return branches.length > 0 ? or(...branches) : sql`FALSE`;
                }
                return undefined;
              };

              const auditScopeCond = buildAuditScopeCondition();
              const auditTimeExpr = sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt})`;

              const visibleConvJoinCond = and(
                eq(conversations.id, aiConversationAudits.conversationId),
                eq(conversations.tenantId, tenantId),
                readScope,
              );

              const fetchAuditWindow = async (start: Date, end: Date) =>
                db
                  .select({
                    id: aiConversationAudits.id,
                    conversationId: aiConversationAudits.conversationId,
                    operatorId: aiConversationAudits.operatorId,
                    sectorId: aiConversationAudits.sectorId,
                    contactName: aiConversationAudits.contactName,
                    auditProfile: aiConversationAudits.auditProfile,
                    performanceScore: aiConversationAudits.performanceScore,
                    npsScore: aiConversationAudits.npsScore,
                    npsBand: aiConversationAudits.npsBand,
                    clientSentiment: aiConversationAudits.clientSentiment,
                    hadLongResponseGap: aiConversationAudits.hadLongResponseGap,
                    hadMissedObjection: aiConversationAudits.hadMissedObjection,
                    hadRudeLanguage: aiConversationAudits.hadRudeLanguage,
                    hadNoFollowUp: aiConversationAudits.hadNoFollowUp,
                    recurrenceCategoryKey: aiConversationAudits.recurrenceCategoryKey,
                    recurrenceCategoryLabel: aiConversationAudits.recurrenceCategoryLabel,
                    recurrenceSubtheme: aiConversationAudits.recurrenceSubtheme,
                    machineModel: aiConversationAudits.machineModel,
                    issueResolved: aiConversationAudits.issueResolved,
                    hasMissingPartSignal: aiConversationAudits.hasMissingPartSignal,
                    summary: aiConversationAudits.summary,
                    weaknesses: aiConversationAudits.weaknesses,
                    actionableInsight: aiConversationAudits.actionableInsight,
                    managerAck: sql<unknown>`CASE WHEN jsonb_typeof(${aiConversationAudits.rawAiResponse}) = 'object' THEN ${aiConversationAudits.rawAiResponse}->'managerAck' ELSE NULL END`,
                    cycleEndAt: sql<
                      string | null
                    >`CASE WHEN jsonb_typeof(${aiConversationAudits.rawAiResponse}) = 'object' THEN ${aiConversationAudits.rawAiResponse}->'cycleMetrics'->>'cycleEndAt' ELSE NULL END`,
                    conversationLastMessageTime: conversations.lastMessageTime,
                    auditedAt: aiConversationAudits.auditedAt,
                    createdAt: aiConversationAudits.createdAt,
                  })
                  .from(aiConversationAudits)
                  .innerJoin(conversations, visibleConvJoinCond)
                  .where(
                    and(
                      eq(aiConversationAudits.tenantId, tenantId),
                      eq(aiConversationAudits.status, "done"),
                      auditScopeCond,
                      sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) >= ${start.toISOString()}::timestamptz`,
                      sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) <= ${end.toISOString()}::timestamptz`,
                    ),
                  )
                  .orderBy(desc(auditTimeExpr));

              // Modo drill-down sob demanda para o modal de Promotores / Neutros / Detratores
              if (npsBandFilter) {
                const [currentAudits, allOperators, allSectors] = await Promise.all([
                  fetchAuditWindow(period.currentStart, period.currentEnd),
                  db
                    .select({
                      id: operators.id,
                      name: operators.name,
                      avatar: operators.avatar,
                    })
                    .from(operators)
                    .where(eq(operators.tenantId, tenantId)),
                  db
                    .select({ id: sectors.id, name: sectors.name })
                    .from(sectors)
                    .where(eq(sectors.tenantId, tenantId)),
                ]);

                const opMap = new Map(allOperators.map((o) => [o.id, o]));
                const secMap = new Map(allSectors.map((s) => [s.id, s.name]));

                const matched = currentAudits
                  .filter((a) => classifyNpsBand(getNativeAuditNpsScore(a)) === npsBandFilter)
                  .map((a) => {
                    const ack = parseAuditManagerAck(a.managerAck);
                    const attendanceDate = resolveAuditTrendDate({
                      cycleEndAt: a.cycleEndAt,
                      conversationLastMessageTime: a.conversationLastMessageTime,
                      auditedAt: a.auditedAt,
                      createdAt: a.createdAt,
                    });
                    return {
                      auditId: a.id,
                      conversationId: a.conversationId,
                      contactName: a.contactName || "Cliente",
                      operatorId: a.operatorId,
                      operatorName: a.operatorId
                        ? (opMap.get(a.operatorId)?.name ?? "Operador")
                        : "Sem operador",
                      operatorAvatar: a.operatorId
                        ? (opMap.get(a.operatorId)?.avatar ?? null)
                        : null,
                      sectorName:
                        (a.sectorId ? secMap.get(a.sectorId) : null) ??
                        (a.operatorId
                          ? gestaoScope.operatorSectorMap.get(a.operatorId)?.sectorName
                          : null) ??
                        "Sem setor",
                      npsScore: getNativeAuditNpsScore(a),
                      performanceScore: a.performanceScore,
                      clientSentiment: a.clientSentiment,
                      issueResolved: a.issueResolved,
                      recurrenceCategoryLabel:
                        a.recurrenceCategoryLabel ||
                        (a.recurrenceCategoryKey
                          ? categoryLabelMap.get(a.recurrenceCategoryKey)
                          : null),
                      machineModel: a.machineModel,
                      hadLongResponseGap: a.hadLongResponseGap,
                      summary: a.summary,
                      weaknesses: a.weaknesses,
                      actionableInsight: a.actionableInsight,
                      attendanceAt: attendanceDate.toISOString(),
                      auditedAt: (a.auditedAt ?? a.createdAt).toISOString(),
                      isSeen: Boolean(ack?.seen),
                      seenAt: ack?.seenAt ?? null,
                      seenByOperatorId: ack?.seenByOperatorId ?? null,
                      seenByOperatorName: ack?.seenByOperatorName ?? null,
                    };
                  });

                matched.sort((a, b) => {
                  const aTime = new Date(a.attendanceAt).getTime();
                  const bTime = new Date(b.attendanceAt).getTime();
                  if (npsBandFilter === "detractor") {
                    return (a.npsScore ?? 99) - (b.npsScore ?? 99) || bTime - aTime;
                  }
                  if (npsBandFilter === "promoter") {
                    return (b.npsScore ?? 0) - (a.npsScore ?? 0) || bTime - aTime;
                  }
                  return bTime - aTime;
                });

                const items = matched.slice(0, 500);
                return JSON.stringify({
                  band: npsBandFilter,
                  totalCount: matched.length,
                  returnedCount: items.length,
                  periodLabel: period.currentLabel,
                  items,
                });
              }

              const [
                currentAudits,
                prevAudits,
                allOperators,
                allSectors,
                queueCountsRes,
                eligibleRes,
                missingSummaryRes,
              ] = await Promise.all([
                fetchAuditWindow(period.currentStart, period.currentEnd),
                period.previousStart && period.previousEnd
                  ? fetchAuditWindow(period.previousStart, period.previousEnd)
                  : Promise.resolve([]),
                db
                  .select({
                    id: operators.id,
                    name: operators.name,
                    avatar: operators.avatar,
                  })
                  .from(operators)
                  .where(eq(operators.tenantId, tenantId)),
                db
                  .select({ id: sectors.id, name: sectors.name })
                  .from(sectors)
                  .where(eq(sectors.tenantId, tenantId)),
                db.execute(sql`
                    SELECT COUNT(*)::int AS pending_cnt
                    FROM ai_conversation_audits
                    WHERE tenant_id = ${tenantId}
                      AND status IN ('pending', 'processing')
                  `),
                db.execute(sql`
                    WITH active_convs AS (
                      SELECT
                        m.conversation_id,
                        MAX(m.sent_at) AS last_msg_at
                      FROM messages m
                      WHERE m.tenant_id = ${tenantId}
                        AND m.is_internal_note = false
                        AND m.sender_type IN ('client', 'agent')
                        AND COALESCE(m.provider, '') <> 'rd_conversas'
                        AND m.sent_at >= ${period.currentStart.toISOString()}::timestamptz
                        AND m.sent_at <= ${period.currentEnd.toISOString()}::timestamptz
                      GROUP BY m.conversation_id
                      HAVING COUNT(*) >= 3
                         AND COUNT(*) FILTER (WHERE m.sender_type = 'client') >= 1
                         AND COUNT(*) FILTER (WHERE m.sender_type = 'agent') >= 1
                    )
                    SELECT COUNT(*)::int AS cnt
                    FROM active_convs ac
                    JOIN conversations c
                      ON c.id = ac.conversation_id AND c.tenant_id = ${tenantId}
                    LEFT JOIN ai_conversation_audits a
                      ON a.conversation_id = c.id AND a.tenant_id = ${tenantId}
                    WHERE COALESCE(a.status, '') != 'dismissed_test'
                      AND (
                        c.queue_state = 'finalizados'
                        OR ac.last_msg_at <= NOW() - INTERVAL '24 hours'
                      )
                      ${
                        scopedOpIds !== null
                          ? scopedOpIds.length > 0
                            ? sql`AND c.operator_id IN (${sql.join(
                                scopedOpIds.map((id) => sql`${id}`),
                                sql`, `,
                              )})`
                            : sql`AND FALSE`
                          : sql``
                      }
                      AND (
                        a.id IS NULL
                        OR (a.status = 'done' AND a.nps_score IS NULL)
                        OR (
                          a.status = 'error'
                          AND (
                            (
                              COALESCE(a.error_message, '') NOT ILIKE '%muito curta%'
                              AND COALESCE(a.error_message, '') NOT ILIKE '%legado%'
                              AND COALESCE(a.error_message, '') NOT ILIKE '%rd_conversas%'
                              AND COALESCE(a.error_message, '') NOT ILIKE '%sem interação de consultor humano%'
                            )
                            OR ac.last_msg_at > COALESCE(a.audited_at, a.created_at) + INTERVAL '10 minutes'
                          )
                        )
                      )
                  `),
                db
                  .select({
                    id: aiMissingPartsSignals.id,
                    status: aiMissingPartsSignals.status,
                    partNameNormalized: aiMissingPartsSignals.partNameNormalized,
                    operatorId: aiMissingPartsSignals.operatorId,
                    sectorId: aiMissingPartsSignals.sectorId,
                  })
                  .from(aiMissingPartsSignals)
                  .where(
                    and(
                      eq(aiMissingPartsSignals.tenantId, tenantId),
                      gte(aiMissingPartsSignals.detectedAt, period.currentStart),
                      lte(aiMissingPartsSignals.detectedAt, period.currentEnd),
                    ),
                  ),
              ]);

              const opMap = new Map(allOperators.map((o) => [o.id, o]));
              const secMap = new Map(allSectors.map((s) => [s.id, s.name]));

              // ── 1. Bloco NPS Implícito IA (estritamente sobre auditorias nativas com nps_score) ──
              const nativeCurrentAudits = currentAudits.filter(
                (a) => getNativeAuditNpsScore(a) !== null,
              );
              const nativePrevAudits = prevAudits.filter((a) => getNativeAuditNpsScore(a) !== null);

              const currentNps = computeNpsSummary(nativeCurrentAudits.map(getNativeAuditNpsScore));
              const prevNps = computeNpsSummary(nativePrevAudits.map(getNativeAuditNpsScore));

              const qaSourceCur =
                nativeCurrentAudits.length > 0 ? nativeCurrentAudits : currentAudits;
              const qaSourcePrev = nativePrevAudits.length > 0 ? nativePrevAudits : prevAudits;
              const validPerfCur = qaSourceCur
                .map((a) => a.performanceScore)
                .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
              const validPerfPrev = qaSourcePrev
                .map((a) => a.performanceScore)
                .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
              const avgScore100 =
                validPerfCur.length > 0
                  ? Math.round(validPerfCur.reduce((s, v) => s + v, 0) / validPerfCur.length)
                  : null;
              const prevAvgScore100 =
                validPerfPrev.length > 0
                  ? Math.round(validPerfPrev.reduce((s, v) => s + v, 0) / validPerfPrev.length)
                  : null;

              const frictionSource =
                nativeCurrentAudits.length > 0 ? nativeCurrentAudits : currentAudits;
              const frictionFactors = {
                longResponseGap: frictionSource.filter((a) => a.hadLongResponseGap).length,
                missedObjection: frictionSource.filter((a) => a.hadMissedObjection).length,
                rudeLanguage: frictionSource.filter((a) => a.hadRudeLanguage).length,
                noFollowUp: frictionSource.filter((a) => a.hadNoFollowUp).length,
                unresolved: frictionSource.filter((a) => a.issueResolved === false).length,
                frustratedClient: frictionSource.filter((a) => a.clientSentiment === "frustrado")
                  .length,
              };

              // Tendência diária/período de NPS (apenas NPS nativo, plotado na data real do atendimento)
              const periodDaySet = new Set(period.days.map((d) => d.dateStr));
              const npsByDay = new Map<string, number[]>();
              for (const a of nativeCurrentAudits) {
                const nps = getNativeAuditNpsScore(a);
                if (nps === null) continue;
                const attendanceDate = resolveAuditTrendDate({
                  cycleEndAt: a.cycleEndAt,
                  conversationLastMessageTime: a.conversationLastMessageTime,
                  auditedAt: a.auditedAt,
                  createdAt: a.createdAt,
                });
                const attendanceDayKey = getBrtDateParts(attendanceDate).dateStr;
                const auditTs = a.auditedAt ?? a.createdAt;
                const auditDayKey = getBrtDateParts(
                  auditTs instanceof Date ? auditTs : new Date(auditTs),
                ).dateStr;
                const dKey = periodDaySet.has(attendanceDayKey) ? attendanceDayKey : auditDayKey;
                const list = npsByDay.get(dKey) ?? [];
                list.push(nps);
                npsByDay.set(dKey, list);
              }
              const trend = period.days.map((d) => {
                const bucket = npsByDay.get(d.dateStr) ?? [];
                const summary = computeNpsSummary(bucket);
                return {
                  dateStr: d.dateStr,
                  label: d.shortDateLabel,
                  npsIndex: summary.npsIndex,
                  avgNps10: summary.avgNps10,
                  promoters: summary.promoters,
                  passives: summary.passives,
                  detractors: summary.detractors,
                  sampleCount: summary.sampleCount,
                };
              });

              // Ranking NPS por operador (com escopo estrito de equipe quando filtrado)
              const scopedOpSet =
                gestaoScope.isFiltered && scopedOpIds ? new Set(scopedOpIds) : null;
              const curByOp = new Map<string, typeof nativeCurrentAudits>();
              const prevByOp = new Map<string, typeof nativePrevAudits>();
              for (const a of nativeCurrentAudits) {
                if (!a.operatorId) continue;
                if (scopedOpSet && !scopedOpSet.has(a.operatorId)) continue;
                const arr = curByOp.get(a.operatorId) ?? [];
                arr.push(a);
                curByOp.set(a.operatorId, arr);
              }
              for (const a of nativePrevAudits) {
                if (!a.operatorId) continue;
                if (scopedOpSet && !scopedOpSet.has(a.operatorId)) continue;
                const arr = prevByOp.get(a.operatorId) ?? [];
                arr.push(a);
                prevByOp.set(a.operatorId, arr);
              }

              const byOperator = Array.from(curByOp.entries())
                .map(([opId, rows]) => {
                  const op = opMap.get(opId);
                  const secInfo = gestaoScope.operatorSectorMap.get(opId);
                  const curSummary = computeNpsSummary(rows.map(getNativeAuditNpsScore));
                  const prevSummary = computeNpsSummary(
                    (prevByOp.get(opId) ?? []).map(getNativeAuditNpsScore),
                  );
                  const perfVals = rows
                    .map((r) => r.performanceScore)
                    .filter((v): v is number => typeof v === "number");
                  const resolvedRows = rows.filter((r) => typeof r.issueResolved === "boolean");
                  const resolvedCount = resolvedRows.filter((r) => r.issueResolved === true).length;
                  return {
                    operatorId: opId,
                    operatorName: op?.name ?? "Operador",
                    operatorAvatar: op?.avatar ?? null,
                    sectorName:
                      secInfo?.sectorName ??
                      (rows[0]?.sectorId
                        ? (secMap.get(rows[0].sectorId) ?? "Sem setor")
                        : "Sem setor"),
                    auditedCount: rows.length,
                    npsIndex: curSummary.npsIndex,
                    prevNpsIndex: prevSummary.npsIndex,
                    npsDeltaPoints:
                      curSummary.npsIndex !== null && prevSummary.npsIndex !== null
                        ? curSummary.npsIndex - prevSummary.npsIndex
                        : null,
                    avgNps10: curSummary.avgNps10,
                    avgScore100:
                      perfVals.length > 0
                        ? Math.round(perfVals.reduce((s, v) => s + v, 0) / perfVals.length)
                        : null,
                    promoters: curSummary.promoters,
                    passives: curSummary.passives,
                    detractors: curSummary.detractors,
                    frustratedCount: rows.filter((r) => r.clientSentiment === "frustrado").length,
                    longGapCount: rows.filter((r) => r.hadLongResponseGap).length,
                    resolutionRatePct:
                      resolvedRows.length > 0
                        ? Math.round((resolvedCount / resolvedRows.length) * 100)
                        : null,
                  };
                })
                .sort(
                  (a, b) =>
                    (b.npsIndex ?? -999) - (a.npsIndex ?? -999) || b.auditedCount - a.auditedCount,
                );

              // NPS por setor (apenas NPS nativo; quando filtrado por setores, mantém os setores do escopo)
              const selectedSectorSet =
                gestaoScope.isFiltered && gestaoScope.selectedSectorIds.length > 0
                  ? new Set(gestaoScope.selectedSectorIds)
                  : null;
              const curBySec = new Map<string, typeof nativeCurrentAudits>();
              for (const a of nativeCurrentAudits) {
                const sid =
                  a.sectorId ||
                  (a.operatorId
                    ? gestaoScope.operatorSectorMap.get(a.operatorId)?.sectorId
                    : null) ||
                  "__unassigned__";
                if (selectedSectorSet && sid !== "__unassigned__" && !selectedSectorSet.has(sid)) {
                  continue;
                }
                const arr = curBySec.get(sid) ?? [];
                arr.push(a);
                curBySec.set(sid, arr);
              }
              const bySector = Array.from(curBySec.entries())
                .map(([sid, rows]) => {
                  const summary = computeNpsSummary(rows.map(getNativeAuditNpsScore));
                  return {
                    sectorId: sid === "__unassigned__" ? null : sid,
                    sectorName:
                      sid === "__unassigned__" ? "Sem setor" : (secMap.get(sid) ?? "Setor"),
                    auditedCount: rows.length,
                    npsIndex: summary.npsIndex,
                    avgNps10: summary.avgNps10,
                    promotersPct: summary.promotersPct,
                    detractorsPct: summary.detractorsPct,
                  };
                })
                .sort((a, b) => b.auditedCount - a.auditedCount);

              // Casos detratores / frustrados para ação rápida do gestor (apenas NPS nativo)
              const allDetractorAudits = nativeCurrentAudits.filter((a) => {
                const nps = getNativeAuditNpsScore(a);
                return (nps !== null && nps <= 6) || a.clientSentiment === "frustrado";
              });
              let detractorSeenTotal = 0;
              const detractorCases = allDetractorAudits.slice(0, 120).map((a) => {
                const ack = parseAuditManagerAck(a.managerAck);
                const isSeen = Boolean(ack?.seen);
                if (isSeen) detractorSeenTotal++;
                return {
                  auditId: a.id,
                  conversationId: a.conversationId,
                  contactName: a.contactName || "Cliente",
                  operatorId: a.operatorId,
                  operatorName: a.operatorId
                    ? (opMap.get(a.operatorId)?.name ?? "Operador")
                    : "Sem operador",
                  operatorAvatar: a.operatorId ? (opMap.get(a.operatorId)?.avatar ?? null) : null,
                  sectorName:
                    (a.sectorId ? secMap.get(a.sectorId) : null) ??
                    (a.operatorId
                      ? gestaoScope.operatorSectorMap.get(a.operatorId)?.sectorName
                      : null) ??
                    "Sem setor",
                  npsScore: getNativeAuditNpsScore(a),
                  performanceScore: a.performanceScore,
                  clientSentiment: a.clientSentiment,
                  recurrenceCategoryLabel:
                    a.recurrenceCategoryLabel ||
                    (a.recurrenceCategoryKey
                      ? categoryLabelMap.get(a.recurrenceCategoryKey)
                      : null),
                  machineModel: a.machineModel,
                  hadLongResponseGap: a.hadLongResponseGap,
                  summary: a.summary,
                  weaknesses: a.weaknesses,
                  actionableInsight: a.actionableInsight,
                  auditedAt: (a.auditedAt ?? a.createdAt).toISOString(),
                  isSeen,
                  seenAt: ack?.seenAt ?? null,
                  seenByOperatorId: ack?.seenByOperatorId ?? null,
                  seenByOperatorName: ack?.seenByOperatorName ?? null,
                };
              });
              const detractorSummary = {
                total: detractorCases.length,
                pending: detractorCases.length - detractorSeenTotal,
                seen: detractorSeenTotal,
              };

              // ── 2. Bloco Recorrências (Eixo 1: Categoria | Eixo 2: Máquina × Problema) ──
              const classifiedCur = currentAudits.filter((a) => Boolean(a.recurrenceCategoryKey));
              const classifiedPrev = prevAudits.filter((a) => Boolean(a.recurrenceCategoryKey));

              const prevCatCounts = new Map<string, number>();
              for (const a of classifiedPrev) {
                const k = a.recurrenceCategoryKey!;
                prevCatCounts.set(k, (prevCatCounts.get(k) ?? 0) + 1);
              }

              const catGroups = new Map<string, typeof classifiedCur>();
              for (const a of classifiedCur) {
                const k = a.recurrenceCategoryKey!;
                const arr = catGroups.get(k) ?? [];
                arr.push(a);
                catGroups.set(k, arr);
              }

              const byCategory = Array.from(catGroups.entries())
                .map(([key, rows]) => {
                  const prevCount = prevCatCounts.get(key) ?? 0;
                  const npsSummary = computeNpsSummary(rows.map(getNativeAuditNpsScore));
                  const resolvedSample = rows.filter((r) => typeof r.issueResolved === "boolean");
                  const resolvedOk = resolvedSample.filter((r) => r.issueResolved === true).length;
                  return {
                    key,
                    label: categoryLabelMap.get(key) || rows[0]?.recurrenceCategoryLabel || key,
                    color: categoryColorMap.get(key) || "#2563eb",
                    count: rows.length,
                    prevCount,
                    delta: period.previousStart ? rows.length - prevCount : null,
                    deltaPct: period.previousStart
                      ? computeSafeDeltaPct(rows.length, prevCount)
                      : null,
                    sharePct:
                      classifiedCur.length > 0
                        ? Math.round((rows.length / classifiedCur.length) * 1000) / 10
                        : 0,
                    npsIndex: npsSummary.npsIndex,
                    resolutionRatePct:
                      resolvedSample.length > 0
                        ? Math.round((resolvedOk / resolvedSample.length) * 100)
                        : null,
                  };
                })
                .sort((a, b) => b.count - a.count);

              // Eixo 2: Por Máquina / Modelo (cruzando Máquina × Top Problemas)
              const prevMachineCounts = new Map<string, number>();
              for (const a of prevAudits) {
                if (!a.machineModel) continue;
                prevMachineCounts.set(
                  a.machineModel,
                  (prevMachineCounts.get(a.machineModel) ?? 0) + 1,
                );
              }
              const machineGroups = new Map<string, typeof currentAudits>();
              for (const a of currentAudits) {
                if (!a.machineModel) continue;
                const arr = machineGroups.get(a.machineModel) ?? [];
                arr.push(a);
                machineGroups.set(a.machineModel, arr);
              }
              const totalMachineMentions = Array.from(machineGroups.values()).reduce(
                (s, arr) => s + arr.length,
                0,
              );
              const byMachine = Array.from(machineGroups.entries())
                .map(([model, rows]) => {
                  const prevCount = prevMachineCounts.get(model) ?? 0;
                  const npsSummary = computeNpsSummary(rows.map(getNativeAuditNpsScore));
                  const catBreakdownMap = new Map<
                    string,
                    { key: string; label: string; count: number }
                  >();
                  for (const r of rows) {
                    const ck = r.recurrenceCategoryKey || "outros_pos_venda";
                    const cl = categoryLabelMap.get(ck) || r.recurrenceCategoryLabel || "Geral";
                    const existing = catBreakdownMap.get(ck);
                    if (existing) existing.count++;
                    else catBreakdownMap.set(ck, { key: ck, label: cl, count: 1 });
                  }
                  const topProblems = Array.from(catBreakdownMap.values())
                    .sort((a, b) => b.count - a.count)
                    .slice(0, 3);
                  return {
                    machineModel: model,
                    count: rows.length,
                    prevCount,
                    delta: period.previousStart ? rows.length - prevCount : null,
                    deltaPct: period.previousStart
                      ? computeSafeDeltaPct(rows.length, prevCount)
                      : null,
                    sharePct:
                      totalMachineMentions > 0
                        ? Math.round((rows.length / totalMachineMentions) * 1000) / 10
                        : 0,
                    npsIndex: npsSummary.npsIndex,
                    topProblems,
                  };
                })
                .sort((a, b) => b.count - a.count)
                .slice(0, 25);

              // Top subtemas
              const subthemeMap = new Map<
                string,
                {
                  subtheme: string;
                  categoryKey: string | null;
                  categoryLabel: string | null;
                  count: number;
                }
              >();
              for (const a of classifiedCur) {
                const sub = (a.recurrenceSubtheme || "").trim();
                if (!sub) continue;
                const normKey = sub.toLowerCase();
                const curr = subthemeMap.get(normKey);
                if (curr) curr.count++;
                else {
                  subthemeMap.set(normKey, {
                    subtheme: sub,
                    categoryKey: a.recurrenceCategoryKey,
                    categoryLabel:
                      (a.recurrenceCategoryKey
                        ? categoryLabelMap.get(a.recurrenceCategoryKey)
                        : null) || a.recurrenceCategoryLabel,
                    count: 1,
                  });
                }
              }
              const topSubthemes = Array.from(subthemeMap.values())
                .sort((a, b) => b.count - a.count)
                .slice(0, 15);

              // Lista drill-down de casos recentes (filtrável por categoryKey e/ou machineModel)
              const drilldownSource = currentAudits.filter((a) => {
                if (filterCategoryKey && a.recurrenceCategoryKey !== filterCategoryKey)
                  return false;
                if (filterMachineModel && a.machineModel !== filterMachineModel) return false;
                return Boolean(a.recurrenceCategoryKey || a.machineModel);
              });
              const recentCases = drilldownSource.slice(0, 50).map((a) => ({
                auditId: a.id,
                conversationId: a.conversationId,
                contactName: a.contactName || "Cliente",
                operatorId: a.operatorId,
                operatorName: a.operatorId
                  ? (opMap.get(a.operatorId)?.name ?? "Operador")
                  : "Sem operador",
                sectorName:
                  (a.sectorId ? secMap.get(a.sectorId) : null) ??
                  (a.operatorId
                    ? gestaoScope.operatorSectorMap.get(a.operatorId)?.sectorName
                    : null) ??
                  "Sem setor",
                categoryKey: a.recurrenceCategoryKey,
                categoryLabel:
                  (a.recurrenceCategoryKey
                    ? categoryLabelMap.get(a.recurrenceCategoryKey)
                    : null) || a.recurrenceCategoryLabel,
                subtheme: a.recurrenceSubtheme,
                machineModel: a.machineModel,
                issueResolved: a.issueResolved,
                npsScore: getNativeAuditNpsScore(a),
                performanceScore: a.performanceScore,
                clientSentiment: a.clientSentiment,
                summary: a.summary,
                auditedAt: (a.auditedAt ?? a.createdAt).toISOString(),
              }));

              // Taxa de resolução geral
              const resolvedAll = currentAudits.filter((a) => typeof a.issueResolved === "boolean");
              const resolutionRatePct =
                resolvedAll.length > 0
                  ? Math.round(
                      (resolvedAll.filter((a) => a.issueResolved === true).length /
                        resolvedAll.length) *
                        100,
                    )
                  : null;

              // Resumo de Peças Faltantes no escopo
              const scopedMissing = missingSummaryRes.filter((m) => {
                if (m.status === "false_positive") return false;
                if (gestaoScope.requestedOperatorId) {
                  return m.operatorId === gestaoScope.requestedOperatorId;
                }
                if (gestaoScope.isFiltered) {
                  const opMatch =
                    m.operatorId && scopedOpIds ? scopedOpIds.includes(m.operatorId) : false;
                  const secMatch = m.sectorId
                    ? gestaoScope.selectedSectorIds.includes(m.sectorId)
                    : false;
                  return opMatch || secMatch;
                }
                return true;
              });
              const distinctMissingParts = new Set(scopedMissing.map((m) => m.partNameNormalized))
                .size;

              const pendingInQueueCount = Number(
                extractRows<{ pending_cnt: number }>(queueCountsRes)[0]?.pending_cnt ?? 0,
              );
              const eligiblePendingCount = Number(
                extractRows<{ cnt: number }>(eligibleRes)[0]?.cnt ?? 0,
              );

              return JSON.stringify({
                period: {
                  periodKey: period.periodKey,
                  currentLabel: period.currentLabel,
                  previousLabel: period.previousLabel,
                  comparisonBadge: period.comparisonBadge,
                  currentStart: period.currentStart.toISOString(),
                  currentEnd: period.currentEnd.toISOString(),
                },
                scopeMeta: serializeGestaoScopeMeta(gestaoScope),
                coverage: {
                  auditedCount: currentAudits.length,
                  withStructuredNpsCount: nativeCurrentAudits.length,
                  legacyExcludedCount: currentAudits.length - nativeCurrentAudits.length,
                  eligiblePendingCount,
                  pendingInQueueCount,
                },
                nps: {
                  ...currentNps,
                  previousNpsIndex: prevNps.npsIndex,
                  npsDeltaPoints:
                    currentNps.npsIndex !== null && prevNps.npsIndex !== null
                      ? currentNps.npsIndex - prevNps.npsIndex
                      : null,
                  avgScore100,
                  prevAvgScore100,
                  scoreDelta:
                    avgScore100 !== null && prevAvgScore100 !== null
                      ? avgScore100 - prevAvgScore100
                      : null,
                  frictionFactors,
                  trend,
                  byOperator,
                  bySector,
                  detractorCases,
                  detractorSummary,
                },
                recurrences: {
                  totalClassified: classifiedCur.length,
                  previousClassified: classifiedPrev.length,
                  deltaPct: period.previousStart
                    ? computeSafeDeltaPct(classifiedCur.length, classifiedPrev.length)
                    : null,
                  resolutionRatePct,
                  byCategory,
                  byMachine,
                  topSubthemes,
                  recentCases,
                },
                missingPartsSummary: {
                  totalSignals: scopedMissing.length,
                  openSignals: scopedMissing.filter((m) => m.status === "open").length,
                  distinctParts: distinctMissingParts,
                },
                categories,
              });
            },
            { bypassCache },
          );

          return new Response(payload, {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type": "application/json",
              "X-Cache": cacheStatus,
            },
          });
        } catch (err: unknown) {
          console.error("[quality-analytics] Erro:", err);
          return json(
            {
              error: "Não foi possível carregar os indicadores de qualidade e recorrências.",
            },
            500,
          );
        }
      },

      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!canAccessQualityAnalytics(session)) {
          return json({ error: "Permissão insuficiente.", code: "FORBIDDEN" }, 403);
        }

        try {
          const body = await request.json().catch(() => ({}));
          const action = String(body?.action || "");

          // ── Ação 1: Marcar / desmarcar atendimento detrator como "Visto" pelo gestor ──
          if (action === "set_detractor_ack") {
            const rawIds: string[] = Array.isArray(body?.auditIds)
              ? body.auditIds
              : typeof body?.auditId === "string"
                ? [body.auditId]
                : [];
            const requestedIds = Array.from(
              new Set(
                rawIds
                  .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
                  .map((id) => id.trim()),
              ),
            ).slice(0, 60);

            if (requestedIds.length === 0) {
              return json({ error: "Informe ao menos um auditId válido." }, 400);
            }

            const seen = body?.seen !== false;
            const url = new URL(request.url);
            const gestaoScope = await resolveGestaoScope(session, url.searchParams);
            const readScope = conversationReadCondition(session);
            const scopedOpIds = gestaoScope.effectiveOperatorIds
              ? Array.from(gestaoScope.effectiveOperatorIds)
              : null;

            const scopeRestrictionCond = (() => {
              if (!gestaoScope.isLocked) return undefined;
              const branches: Array<SQL | undefined> = [];
              if (scopedOpIds && scopedOpIds.length > 0) {
                branches.push(inArray(aiConversationAudits.operatorId, scopedOpIds));
              }
              if (gestaoScope.selectedSectorIds.length > 0) {
                branches.push(
                  inArray(aiConversationAudits.sectorId, gestaoScope.selectedSectorIds),
                );
              }
              return branches.length > 0 ? or(...branches) : sql`FALSE`;
            })();

            const authorizedRows = await db
              .select({ id: aiConversationAudits.id })
              .from(aiConversationAudits)
              .innerJoin(
                conversations,
                and(
                  eq(conversations.id, aiConversationAudits.conversationId),
                  eq(conversations.tenantId, tenantId),
                  readScope,
                ),
              )
              .where(
                and(
                  eq(aiConversationAudits.tenantId, tenantId),
                  inArray(aiConversationAudits.id, requestedIds),
                  scopeRestrictionCond,
                ),
              );

            const authorizedIds = authorizedRows.map((r) => r.id);
            if (authorizedIds.length === 0) {
              return json({ error: "Nenhuma auditoria encontrada no seu escopo autorizado." }, 404);
            }

            const ackPayload: AuditManagerAck = {
              seen: true,
              seenAt: new Date().toISOString(),
              seenByOperatorId: session.operator.id,
              seenByOperatorName: session.operator.name,
            };

            if (seen) {
              await db
                .update(aiConversationAudits)
                .set({
                  rawAiResponse: sql`CASE WHEN jsonb_typeof(${aiConversationAudits.rawAiResponse}) = 'object' THEN jsonb_set(${aiConversationAudits.rawAiResponse}, '{managerAck}', ${JSON.stringify(ackPayload)}::jsonb, true) ELSE jsonb_build_object('managerAck', ${JSON.stringify(ackPayload)}::jsonb) END`,
                })
                .where(
                  and(
                    eq(aiConversationAudits.tenantId, tenantId),
                    inArray(aiConversationAudits.id, authorizedIds),
                  ),
                );
            } else {
              await db
                .update(aiConversationAudits)
                .set({
                  rawAiResponse: sql`CASE WHEN jsonb_typeof(${aiConversationAudits.rawAiResponse}) = 'object' THEN ${aiConversationAudits.rawAiResponse} - 'managerAck' ELSE ${aiConversationAudits.rawAiResponse} END`,
                })
                .where(
                  and(
                    eq(aiConversationAudits.tenantId, tenantId),
                    inArray(aiConversationAudits.id, authorizedIds),
                  ),
                );
            }

            invalidateAllGestaoCachesForTenant(tenantId);

            return json({
              success: true,
              updatedIds: authorizedIds,
              seen,
              managerAck: seen ? ackPayload : null,
            });
          }

          if (action !== "backfill_period") {
            return json({ error: "Ação inválida." }, 400);
          }

          const url = new URL(request.url);
          const gestaoScope = await resolveGestaoScope(session, url.searchParams);
          const period = resolveGestaoPeriod(
            body?.period || url.searchParams.get("period") || "30d",
          );
          const limit = Math.min(Math.max(Number(body?.limit) || 30, 1), 40);

          const scopedOpIds = gestaoScope.effectiveOperatorIds
            ? Array.from(gestaoScope.effectiveOperatorIds)
            : null;

          const scanRes = await AuditService.getInstance().scanAndEnqueueEligibleConversations(
            tenantId,
            {
              limit,
              operatorId: gestaoScope.requestedOperatorId ?? null,
              operatorIds: !gestaoScope.requestedOperatorId ? scopedOpIds : null,
              startDate: period.currentStart,
              endDate: period.currentEnd,
              includeLegacyWithoutNps: true,
              force: false,
            },
          );

          invalidateAllGestaoCachesForTenant(tenantId);

          return json({
            success: true,
            enqueuedCount: scanRes.enqueuedCount,
            pendingTotal: scanRes.pendingTotal,
            periodLabel: period.currentLabel,
          });
        } catch (err: unknown) {
          console.error("[quality-analytics] Erro no POST:", err);
          return json({ error: "Não foi possível concluir a ação solicitada." }, 500);
        }
      },
    },
  },
});
