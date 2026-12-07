import { createFileRoute } from "@tanstack/react-router";
import { db } from "../../../db";
import {
  operators,
  responseTimeLogs,
  conversations
} from "../../../db/schema";
import { eq, and, count, avg, isNotNull, inArray, gte, sql } from "drizzle-orm";
import { requireSession } from "../../../lib/auth-session";
import {
  resolveGestaoScope,
  matchesScopedOperator,
  serializeGestaoScopeMeta,
} from "../../../lib/gestao-scope";
import { conversationReadCondition } from "../../../lib/access-control/conversation-access";
import { conversationReadRules } from "../../../lib/access-control/conversation-policy";
import { buildConsultantAvatarResolver } from "../../../lib/commercial/avatar-matcher";
import { getGestaoResponseCache } from "../../../lib/gestao-response-cache";

const slaCache = getGestaoResponseCache("sla", {
  ttlMs: 30_000,
  staleWindowMs: 90_000,
  maxEntries: 80,
});

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

/**
 * Calcula o Tempo Médio de Resposta (TME) operacional expurgando distorções
 * de virada de noite/fim de semana (Winsorized mean no P85 para amostras >= 4).
 */
function computeOperationalAvgSeconds(rawTimes: (number | null | undefined)[]): number {
  const valid = rawTimes.filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  if (valid.length === 0) return 0;
  if (valid.length < 4) {
    return Math.round(valid.reduce((acc, curr) => acc + curr, 0) / valid.length);
  }
  const inShift = valid.filter((v) => v <= 4 * 3600);
  const base = inShift.length >= Math.ceil(valid.length * 0.5) ? inShift : valid;
  const sorted = [...base].sort((a, b) => a - b);
  const p85Cap = sorted[Math.floor((sorted.length - 1) * 0.85)] ?? sorted[sorted.length - 1];
  const cappedSum = sorted.reduce((acc, v) => acc + Math.min(v, p85Cap), 0);
  return Math.round(cappedSum / sorted.length);
}

export const Route = createFileRoute("/api/gestao/sla")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (session.permissions?.views?.analytics !== true || session.permissions?.analytics?.canAccessSla !== true) {
          return new Response(
            JSON.stringify({ error: "Permissão insuficiente para acessar métricas de SLA.", code: "FORBIDDEN" }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        const readScope = conversationReadCondition(session);
        const rules = conversationReadRules(session);
        const restrictOperatorScope = rules.ownOnly || !rules.others;

        const url = new URL(request.url);
        const queryTenantId = url.searchParams.get("tenantId");
        if (queryTenantId && queryTenantId !== tenantId) {
          return new Response(
            JSON.stringify({ error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        const rawPeriod = (url.searchParams.get("period") || "all").toLowerCase();
        const bypassCache = url.searchParams.get("fresh") === "1";
        const periodSinceDate = (() => {
          const now = Date.now();
          if (rawPeriod === "today" || rawPeriod === "1d") {
            const brt = new Date(now - 3 * 3600_000);
            const y = brt.getUTCFullYear();
            const m = String(brt.getUTCMonth() + 1).padStart(2, "0");
            const d = String(brt.getUTCDate()).padStart(2, "0");
            return new Date(`${y}-${m}-${d}T00:00:00.000-03:00`);
          }
          if (rawPeriod === "7d") return new Date(now - 7 * 86400_000);
          if (rawPeriod === "15d") return new Date(now - 15 * 86400_000);
          if (rawPeriod === "30d") return new Date(now - 30 * 86400_000);
          if (rawPeriod === "90d") return new Date(now - 90 * 86400_000);
          if (rawPeriod === "month") {
            const brt = new Date(now - 3 * 3600_000);
            const y = brt.getUTCFullYear();
            const m = String(brt.getUTCMonth() + 1).padStart(2, "0");
            return new Date(`${y}-${m}-01T00:00:00.000-03:00`);
          }
          return null;
        })();

        try {
          const gestaoScope = await resolveGestaoScope(session, url.searchParams);
          const cacheKey = `${restrictOperatorScope || gestaoScope.isLocked ? session.operator.id : "shared"}:${rawPeriod}:${gestaoScope.scopeKey}:${gestaoScope.requestedOperatorId ?? "all"}:${gestaoScope.includeUnassigned ? "u1" : "u0"}:${gestaoScope.isLocked ? "L" : "U"}`;

          const { payload, status: cacheStatus } = await slaCache.getOrCompute(
            tenantId,
            cacheKey,
            async () => {
          const scopedOpIds = gestaoScope.effectiveOperatorIds
            ? Array.from(gestaoScope.effectiveOperatorIds)
            : null;
          const slaOpScopeCondition =
            scopedOpIds !== null
              ? scopedOpIds.length > 0
                ? inArray(responseTimeLogs.operatorId, scopedOpIds)
                : sql`FALSE`
              : undefined;

          // ── 1. Métricas Gerais de SLA (escopadas por gestão e período) ─────
          const allSlaLogs = await db
            .select({
              isOverdue: responseTimeLogs.isOverdue,
              responseTimeSeconds: responseTimeLogs.responseTimeSeconds,
            })
            .from(responseTimeLogs)
            .innerJoin(conversations, and(eq(conversations.id, responseTimeLogs.conversationId), eq(conversations.tenantId, tenantId)))
            .where(
              and(
                eq(responseTimeLogs.tenantId, tenantId),
                readScope,
                slaOpScopeCondition,
                periodSinceDate ? gte(responseTimeLogs.clientMessageAt, periodSinceDate) : undefined,
              ),
            );

          const totalSlaCount = allSlaLogs.length;
          const overdueCount = allSlaLogs.filter((l) => l.isOverdue).length;
          const withinSlaCount = Math.max(0, totalSlaCount - overdueCount);
          const overallSlaPct = totalSlaCount > 0
            ? Math.round((withinSlaCount / totalSlaCount) * 100)
            : 100;
          const allValidTimes = allSlaLogs
            .map((l) => l.responseTimeSeconds)
            .filter((v): v is number => typeof v === "number" && v > 0);
          const overallAvgResponseSeconds = computeOperationalAvgSeconds(allValidTimes);

          // ── 2. Ranking de SLA por Operador (escopado) ──────────────────────
          const allTenantOperators = await db
            .select({
              id: operators.id,
              name: operators.name,
              avatar: operators.avatar,
            })
            .from(operators)
            .where(eq(operators.tenantId, tenantId));

          const avatarResolver = buildConsultantAvatarResolver([allTenantOperators]);
          const allOperators = (restrictOperatorScope
            ? allTenantOperators.filter((op) => op.id === session.operator.id)
            : allTenantOperators
          ).filter((op) => matchesScopedOperator(gestaoScope, op.id));

          const operatorSlaMetrics = await Promise.all(
            allOperators.map(async (op) => {
              const [chatsRes, logsRes] = await Promise.all([
                db
                  .select({ count: count() })
                  .from(conversations)
                  .where(
                    and(
                      eq(conversations.tenantId, tenantId),
                      readScope,
                      eq(conversations.operatorId, op.id),
                      periodSinceDate ? gte(conversations.lastMessageTime, periodSinceDate) : undefined,
                    )
                  ),
                db
                  .select({
                    responseTimeSeconds: responseTimeLogs.responseTimeSeconds,
                    isOverdue: responseTimeLogs.isOverdue,
                  })
                  .from(responseTimeLogs)
                  .innerJoin(conversations, and(eq(conversations.id, responseTimeLogs.conversationId), eq(conversations.tenantId, tenantId)))
                  .where(
                    and(
                      eq(responseTimeLogs.tenantId, tenantId),
                      readScope,
                      eq(responseTimeLogs.operatorId, op.id),
                      periodSinceDate ? gte(responseTimeLogs.clientMessageAt, periodSinceDate) : undefined,
                    )
                  ),
              ]);

              const chats = Number(chatsRes[0]?.count ?? 0);
              const validTimes = logsRes.map((l) => l.responseTimeSeconds).filter(Boolean) as number[];
              const avgResponseSeconds = computeOperationalAvgSeconds(validTimes);

              const opTotal = logsRes.length;
              const opOverdue = logsRes.filter((l) => l.isOverdue).length;
              const opWithin = Math.max(0, opTotal - opOverdue);
              const slaPct = opTotal > 0 ? Math.round((opWithin / opTotal) * 100) : 0;
              const secInfo = gestaoScope.operatorSectorMap.get(op.id) ?? null;

              return {
                id: op.id,
                name: op.name,
                avatar: op.avatar || avatarResolver.getAvatar(op.id, op.name) || null,
                sectorId: secInfo?.sectorId ?? null,
                sectorName: secInfo?.sectorName ?? null,
                chats,
                avgResponseSeconds,
                slaPct,
                slaSampleCount: opTotal,
                overdueCount: opOverdue,
                withinSlaCount: opWithin,
              };
            })
          );

          operatorSlaMetrics.sort((a, b) => {
            const aActive = a.chats > 0 || a.slaSampleCount > 0 ? 1 : 0;
            const bActive = b.chats > 0 || b.slaSampleCount > 0 ? 1 : 0;
            if (bActive !== aActive) return bActive - aActive;
            if (b.chats !== a.chats) return b.chats - a.chats;
            if (b.slaPct !== a.slaPct) return b.slaPct - a.slaPct;
            return a.name.localeCompare(b.name, "pt-BR");
          });

          return JSON.stringify({
            overallSlaPct,
            overdueCount,
            totalSlaCount,
            withinSlaCount,
            overallAvgResponseSeconds,
            operators: operatorSlaMetrics,
            scopeMeta: serializeGestaoScopeMeta(gestaoScope),
          });
            },
            { bypassCache },
          );

          return new Response(payload, {
            headers: { ...corsHeaders, "Content-Type": "application/json", "X-Cache": cacheStatus },
          });
        } catch (e: any) {
          console.error("[gestao/sla] Erro GET:", e);
          return new Response(
            JSON.stringify({
              overallSlaPct: 100,
              overdueCount: 0,
              operators: [],
            }),
            {
              status: 200,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }
      },
    },
  },
});
