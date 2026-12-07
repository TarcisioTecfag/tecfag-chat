import { createFileRoute } from "@tanstack/react-router";
import { db } from "../../../db";
import {
  operators,
  responseTimeLogs,
  aiConversationAudits,
  conversations,
} from "../../../db/schema";
import { eq, and, or, isNull, isNotNull, avg, count, ne, gte, lte, inArray, sql } from "drizzle-orm";
import {
  resolveGestaoScope,
  matchesScopedOperator,
  serializeGestaoScopeMeta,
} from "../../../lib/gestao-scope";
import { requireSession } from "../../../lib/auth-session.js";
import { conversationReadCondition } from "../../../lib/access-control/conversation-access";
import { conversationReadRules } from "../../../lib/access-control/conversation-policy";
import {
  computeOperatorsOverviewAnalytics,
  formatSecondsPt,
} from "../../../lib/operator-ranking-analytics";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const OVERVIEW_CACHE_TTL_MS = 25_000;
const OVERVIEW_CACHE_MAX_ENTRIES = 60;
const overviewResponseCache = new Map<string, { expiresAt: number; payload: string }>();
const overviewInFlight = new Map<string, Promise<string>>();

export const Route = createFileRoute("/api/gestao/overview")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response; // retorna 401 automaticamente
        const { session } = auth;
        const tenantId = session.tenantId; // SEMPRE da sessão

        const canViewOverview =
          (session.permissions?.views?.monitor === true && session.permissions?.monitor?.canAccessRanking === true) ||
          (session.permissions?.views?.analytics === true && session.permissions?.analytics?.canAccessOverview === true);
        if (!canViewOverview) {
          return new Response(
            JSON.stringify({ error: "Permissão insuficiente para acessar o painel de gestão.", code: "FORBIDDEN" }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        const readScope = conversationReadCondition(session);
        const rules = conversationReadRules(session);
        const restrictOperatorScope = rules.ownOnly || !rules.others;

        const url = new URL(request.url);
        const gestaoScope = await resolveGestaoScope(session, url.searchParams, {
          allowLegacyComercialFallback: true,
        });

        const cacheKey = `${tenantId}:${session.operator.id}:${restrictOperatorScope ? "own" : "all"}:${gestaoScope.scopeKey}:${gestaoScope.requestedOperatorId ?? "all"}:${gestaoScope.includeUnassigned ? "u1" : "u0"}:${gestaoScope.isLocked ? "L" : "U"}`;
        const cached = overviewResponseCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          return new Response(cached.payload, {
            headers: { ...corsHeaders, "Content-Type": "application/json", "X-Cache": "HIT" },
          });
        }

        const existingInFlight = overviewInFlight.get(cacheKey);
        if (existingInFlight) {
          const payload = await existingInFlight;
          return new Response(payload, {
            headers: { ...corsHeaders, "Content-Type": "application/json", "X-Cache": "COALESCED" },
          });
        }

        const computePromise = (async (): Promise<string> => {
          const today = new Date().toISOString().split("T")[0];
          const todayStart = new Date(today + "T00:00:00.000Z");
          const todayEnd   = new Date(today + "T23:59:59.999Z");

          // ── 0. Escopo de gestão resolvido (multi-setor + retrocompatibilidade) ──
          const scopedOpIds = gestaoScope.effectiveOperatorIds
            ? Array.from(gestaoScope.effectiveOperatorIds)
            : null;
          if (scopedOpIds !== null && scopedOpIds.length === 0 && !gestaoScope.includeUnassigned) {
            return JSON.stringify({
              today,
              activeConversations: 0,
              overdueAlerts: 0,
              avgResponseTimeSeconds: null,
              avgResponseTimeFormatted: "–",
              teamPerformanceScore: null,
              operators: [],
              scopeMeta: serializeGestaoScopeMeta(gestaoScope),
            });
          }

          // Condição SQL para alinhar KPIs agregados ao escopo selecionado
          let convGestaoCondition: any = undefined;
          if (gestaoScope.requestedOperatorId) {
            convGestaoCondition = eq(conversations.operatorId, gestaoScope.requestedOperatorId);
          } else if (gestaoScope.isFiltered) {
            const branches: any[] = [];
            if (scopedOpIds && scopedOpIds.length > 0) {
              branches.push(inArray(conversations.operatorId, scopedOpIds));
            }
            if (gestaoScope.selectedSectorIds.length > 0) {
              branches.push(
                and(
                  isNull(conversations.operatorId),
                  inArray(conversations.sectorId, gestaoScope.selectedSectorIds),
                ),
              );
            }
            if (gestaoScope.includeUnassigned) {
              branches.push(and(isNull(conversations.operatorId), isNull(conversations.sectorId)));
            }
            convGestaoCondition = branches.length > 0 ? or(...branches) : sql`FALSE`;
          } else if (gestaoScope.legacyComercialOperatorIds !== null && scopedOpIds && scopedOpIds.length > 0) {
            convGestaoCondition = or(
              inArray(conversations.operatorId, scopedOpIds),
              and(isNull(conversations.operatorId), eq(conversations.queueState, "fila")),
            );
          }

          // ── 1-5. Consultas independentes em paralelo ─────────────────────────
          const [
            activeConversations,
            logOverdueAlerts,
            logAvgResponseSeconds,
            auditTeamScore,
            allOperators,
          ] = await Promise.all([
            db
              .select({ count: count() })
              .from(conversations)
              .where(and(eq(conversations.tenantId, tenantId), readScope, convGestaoCondition, ne(conversations.queueState, "finalizados")))
              .then((r) => Number(r[0]?.count ?? 0))
              .catch((e: any) => {
                console.warn("[overview] conversas ativas falhou:", e?.message);
                return 0;
              }),
            db
              .select({ count: count() })
              .from(responseTimeLogs)
              .innerJoin(conversations, and(eq(conversations.id, responseTimeLogs.conversationId), eq(conversations.tenantId, tenantId)))
              .where(and(
                eq(responseTimeLogs.tenantId, tenantId),
                readScope,
                convGestaoCondition,
                isNull(responseTimeLogs.agentResponseId),
                eq(responseTimeLogs.isOverdue, true)
              ))
              .then((r) => Number(r[0]?.count ?? 0))
              .catch((e: any) => {
                console.warn("[overview] alertas SLA falhou:", e?.message);
                return 0;
              }),
            db
              .select({ avg: avg(responseTimeLogs.responseTimeSeconds) })
              .from(responseTimeLogs)
              .innerJoin(conversations, and(eq(conversations.id, responseTimeLogs.conversationId), eq(conversations.tenantId, tenantId)))
              .where(and(
                eq(responseTimeLogs.tenantId, tenantId),
                readScope,
                convGestaoCondition,
                isNotNull(responseTimeLogs.responseTimeSeconds),
                gte(responseTimeLogs.createdAt, todayStart),
                lte(responseTimeLogs.createdAt, todayEnd)
              ))
              .then((r) => (r[0]?.avg ? Math.floor(Number(r[0].avg)) : null))
              .catch((e: any) => {
                console.warn("[overview] tempo médio resposta falhou:", e?.message);
                return null;
              }),
            db
              .select({ avg: avg(aiConversationAudits.performanceScore) })
              .from(aiConversationAudits)
              .innerJoin(conversations, and(eq(conversations.id, aiConversationAudits.conversationId), eq(conversations.tenantId, tenantId)))
              .where(and(
                eq(aiConversationAudits.tenantId, tenantId),
                readScope,
                convGestaoCondition,
                eq(aiConversationAudits.status, "done"),
                gte(aiConversationAudits.auditedAt, todayStart),
                lte(aiConversationAudits.auditedAt, todayEnd)
              ))
              .then((r) => (r[0]?.avg ? Math.round(Number(r[0].avg)) : null))
              .catch((e: any) => {
                console.warn("[overview] score equipe falhou:", e?.message);
                return null;
              }),
            db
              .select({
                id: operators.id,
                name: operators.name,
                email: operators.email,
                role: operators.role,
                status: operators.status,
                avatar: operators.avatar,
                groupId: operators.groupId,
                isOnline: operators.isOnline,
                lastSeenAt: operators.lastSeenAt,
                usageDate: operators.usageDate,
                usageSecondsToday: operators.usageSecondsToday,
              })
              .from(operators)
              .where(and(
                eq(operators.tenantId, tenantId),
                scopedOpIds !== null
                  ? scopedOpIds.length > 0
                    ? inArray(operators.id, scopedOpIds)
                    : sql`FALSE`
                  : undefined,
                restrictOperatorScope ? eq(operators.id, session.operator.id) : undefined,
              ))
              .then((rows) => rows.filter((op) => matchesScopedOperator(gestaoScope, op.id)))
              .catch((e: any) => {
                console.warn("[overview] operadores falhou:", e?.message);
                return [];
              }),
          ]);

          // ── 6. Motor completo de Analytics dos Operadores (Real-Time + Histórico 7d/30d) ─
          const analytics = await computeOperatorsOverviewAnalytics({
            tenantId,
            viewerOperatorId: session.operator.id,
            readScope,
            allOperators,
          });

          const enrichedOperators = analytics.operators.map((op) => {
            const sec = gestaoScope.operatorSectorMap.get(op.operatorId) ?? null;
            return {
              ...op,
              sectorId: sec?.sectorId ?? null,
              sectorName: sec?.sectorName ?? null,
            };
          });

          const avgResponseSeconds = analytics.avgResponseSecondsToday ?? logAvgResponseSeconds;
          const overdueAlerts = Math.max(analytics.overdueAlertsCount, logOverdueAlerts);
          const teamPerformanceScore = auditTeamScore ?? analytics.teamPerformanceScore;

          return JSON.stringify({
            today: analytics.todayBrt || today,
            activeConversations,
            overdueAlerts,
            avgResponseTimeSeconds: avgResponseSeconds,
            avgResponseTimeFormatted: formatSecondsPt(avgResponseSeconds),
            teamPerformanceScore,
            operators: enrichedOperators,
            scopeMeta: serializeGestaoScopeMeta(gestaoScope),
          });
        })();

        overviewInFlight.set(cacheKey, computePromise);
        try {
          const payload = await computePromise;
          if (overviewResponseCache.size >= OVERVIEW_CACHE_MAX_ENTRIES) {
            const firstKey = overviewResponseCache.keys().next().value;
            if (firstKey) overviewResponseCache.delete(firstKey);
          }
          overviewResponseCache.set(cacheKey, {
            expiresAt: Date.now() + OVERVIEW_CACHE_TTL_MS,
            payload,
          });
          return new Response(payload, {
            headers: { ...corsHeaders, "Content-Type": "application/json", "X-Cache": "MISS" },
          });
        } finally {
          overviewInFlight.delete(cacheKey);
        }
      },
    },
  },
});
