import { createFileRoute } from "@tanstack/react-router";
import { and, eq, gte, inArray, or, sql } from "drizzle-orm";
import { db } from "../../../../db";
import {
  aiUsageLogs,
  crmDeals,
  marketingAttributionAudits,
  marketingBackfillJobs,
  marketingCwrClassificationAudits,
  marketingPhraseDeparaRules,
} from "../../../../db/schema";
import { requirePermission, requireSession } from "../../../../lib/auth-session";
import {
  CWR_MACHINE_INTEREST_FIELD_NAME,
  CWR_SEMI_PERSONNALITE_FIELD_NAME,
  mapOptionIdToLineLabel,
  resolveCwrCustomFieldRefs,
} from "../../../../lib/marketing/cwr-custom-fields";
import { getMarketingAuditSettings } from "../../../../lib/marketing/marketing-audit-settings";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isMissingTableError(err: unknown): boolean {
  const anyErr = err as { code?: string; cause?: { code?: string } } | null;
  return anyErr?.code === "42P01" || anyErr?.cause?.code === "42P01";
}

export const Route = createFileRoute("/api/gestao/marketing-audit/overview")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        const denied = requirePermission(
          session,
          (perms) =>
            perms?.views?.monitor !== false && perms?.monitor?.canAccessMarketingAudit === true,
          "Permissão insuficiente para visualizar a Auditoria MKT.",
        );
        if (denied) return denied;

        const url = new URL(request.url);
        const queryTenantId = url.searchParams.get("tenantId");
        if (queryTenantId && queryTenantId !== tenantId) {
          return jsonResponse(
            { error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" },
            403,
          );
        }

        try {
          const now = new Date();
          const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
          const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

          const [settings, refs] = await Promise.all([
            getMarketingAuditSettings(tenantId),
            resolveCwrCustomFieldRefs(tenantId),
          ]);

          const safeQuery = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
            try {
              return await fn();
            } catch (err) {
              if (isMissingTableError(err)) return fallback;
              throw err;
            }
          };

          const [
            attrStatusRows,
            duplicatesPreventedRows,
            pendingClassRows,
            missingDealsRows,
            activeDeparaRows,
            activeBackfillRows,
            monthAiRows,
          ] = await Promise.all([
            safeQuery(
              () =>
                db
                  .select({
                    status: marketingAttributionAudits.status,
                    cnt: sql<number>`COUNT(*)::int`,
                  })
                  .from(marketingAttributionAudits)
                  .where(eq(marketingAttributionAudits.tenantId, tenantId))
                  .groupBy(marketingAttributionAudits.status),
              [],
            ),
            safeQuery(
              () =>
                db
                  .select({
                    cnt: sql<number>`COUNT(*)::int`,
                  })
                  .from(marketingAttributionAudits)
                  .where(
                    and(
                      eq(marketingAttributionAudits.tenantId, tenantId),
                      inArray(marketingAttributionAudits.status, ["auto_merged", "approved"]),
                    ),
                  ),
              [{ cnt: 0 }],
            ),
            safeQuery(
              () =>
                db
                  .select({
                    cnt: sql<number>`COUNT(*)::int`,
                  })
                  .from(marketingCwrClassificationAudits)
                  .where(
                    and(
                      eq(marketingCwrClassificationAudits.tenantId, tenantId),
                      eq(marketingCwrClassificationAudits.status, "pending_review"),
                    ),
                  ),
              [{ cnt: 0 }],
            ),
            db
              .select({
                missingCampaign: sql<number>`COUNT(*) FILTER (WHERE ${crmDeals.campaign} IS NULL OR btrim(${crmDeals.campaign}) = '')::int`,
                missingSource: sql<number>`COUNT(*) FILTER (WHERE ${crmDeals.source} IS NULL OR btrim(${crmDeals.source}) = '')::int`,
              })
              .from(crmDeals)
              .where(
                and(
                  eq(crmDeals.tenantId, tenantId),
                  eq(crmDeals.isTest, false),
                  gte(crmDeals.createdAt, thirtyDaysAgo),
                ),
              ),
            safeQuery(
              () =>
                db
                  .select({ cnt: sql<number>`COUNT(*)::int` })
                  .from(marketingPhraseDeparaRules)
                  .where(
                    and(
                      eq(marketingPhraseDeparaRules.tenantId, tenantId),
                      eq(marketingPhraseDeparaRules.enabled, true),
                    ),
                  ),
              [{ cnt: 0 }],
            ),
            safeQuery(
              () =>
                db
                  .select({ cnt: sql<number>`COUNT(*)::int` })
                  .from(marketingBackfillJobs)
                  .where(
                    and(
                      eq(marketingBackfillJobs.tenantId, tenantId),
                      inArray(marketingBackfillJobs.status, [
                        "pending",
                        "running",
                        "ready_to_apply",
                      ]),
                    ),
                  ),
              [{ cnt: 0 }],
            ),
            db
              .select({
                costUsd: aiUsageLogs.costUsd,
              })
              .from(aiUsageLogs)
              .where(
                and(
                  eq(aiUsageLogs.tenantId, tenantId),
                  eq(aiUsageLogs.feature, "mkt_classification_audit"),
                  gte(aiUsageLogs.createdAt, monthStart),
                ),
              ),
          ]);

          // Distribuição CWR agrupada em SQL (evita carregar milhares de cards em memória)
          const cwrDistribution: Record<string, number> = {
            Semi: 0,
            Personnalité: 0,
            Ambos: 0,
            "Não se aplica / Indefinido": 0,
            unclassified: 0,
          };

          const cwrPipelineId = refs.cwrPipelineId ?? settings.cwrPipelineId ?? null;
          if (cwrPipelineId) {
            const fieldId =
              refs.semiPersonnaliteField?.id ?? settings.semiPersonnaliteFieldId ?? null;
            const fieldName = refs.semiPersonnaliteField?.name ?? CWR_SEMI_PERSONNALITE_FIELD_NAME;
            const rawExpr = fieldId
              ? sql<
                  string | null
                >`COALESCE(${crmDeals.customFields}->>${fieldId}, ${crmDeals.customFields}->>${fieldName})`
              : sql<string | null>`${crmDeals.customFields}->>${fieldName}`;

            const commercialPipelineIds = Array.from(
              new Set([
                ...(Array.isArray(refs.scopedPipelineIds) ? refs.scopedPipelineIds : []),
                cwrPipelineId,
              ]),
            );

            const distRows = await db
              .select({
                rawVal: rawExpr,
                cnt: sql<number>`COUNT(*)::int`,
              })
              .from(crmDeals)
              .where(
                and(
                  eq(crmDeals.tenantId, tenantId),
                  eq(crmDeals.isTest, false),
                  inArray(crmDeals.pipelineId, commercialPipelineIds),
                  or(
                    eq(crmDeals.pipelineId, cwrPipelineId),
                    eq(crmDeals.originalPipelineId, cwrPipelineId),
                  ),
                ),
              )
              .groupBy(sql`1`);

            for (const row of distRows) {
              const cnt = Number(row.cnt || 0);
              if (cnt <= 0) continue;
              const canonical = mapOptionIdToLineLabel(refs.semiPersonnaliteField, row.rawVal);
              if (canonical) {
                cwrDistribution[canonical] = (cwrDistribution[canonical] ?? 0) + cnt;
              } else {
                cwrDistribution.unclassified += cnt;
              }
            }
          }

          let totalAttributionAudits = 0;
          let autoMergedCount = 0;
          let fixedSourceAppliedCount = 0;
          let phraseOnlyAppliedCount = 0;
          let pendingAttributionReviews = 0;

          for (const row of attrStatusRows) {
            const cnt = Number(row.cnt || 0);
            totalAttributionAudits += cnt;
            if (row.status === "auto_merged") autoMergedCount = cnt;
            else if (row.status === "fixed_source_applied") fixedSourceAppliedCount = cnt;
            else if (row.status === "phrase_only_applied") phraseOnlyAppliedCount = cnt;
            else if (row.status === "pending_review") pendingAttributionReviews = cnt;
          }

          const pendingClassificationReviews = Number(pendingClassRows[0]?.cnt || 0);
          const totalPendingReviews = pendingAttributionReviews + pendingClassificationReviews;

          let monthAiCostUsd = 0;
          for (const row of monthAiRows) {
            const val = parseFloat(row.costUsd || "0");
            if (Number.isFinite(val)) monthAiCostUsd += val;
          }

          const semiPersonnaliteFieldId =
            refs.semiPersonnaliteField?.id ?? settings.semiPersonnaliteFieldId ?? null;
          const machineInterestFieldId =
            refs.machineInterestField?.id ?? settings.machineInterestFieldId ?? null;

          return jsonResponse({
            settings,
            cwrFieldsProvisioned: {
              ready: Boolean(refs.semiPersonnaliteField && refs.machineInterestField),
              semiPersonnaliteFieldId,
              machineInterestFieldId,
              cwrPipelineId,
              semiPersonnaliteFieldName:
                refs.semiPersonnaliteField?.name ?? CWR_SEMI_PERSONNALITE_FIELD_NAME,
              machineInterestFieldName:
                refs.machineInterestField?.name ?? CWR_MACHINE_INTEREST_FIELD_NAME,
            },
            kpis: {
              totalAttributionAudits,
              autoMergedCount,
              fixedSourceAppliedCount,
              phraseOnlyAppliedCount,
              pendingAttributionReviews,
              pendingClassificationReviews,
              totalPendingReviews,
              duplicatesPreventedCount: Number(duplicatesPreventedRows[0]?.cnt || 0),
              dealsMissingCampaign30d: Number(missingDealsRows[0]?.missingCampaign || 0),
              dealsMissingSource30d: Number(missingDealsRows[0]?.missingSource || 0),
              cwrDistribution,
              activeDeparaRulesCount: Number(activeDeparaRows[0]?.cnt || 0),
              activeBackfillJobsCount: Number(activeBackfillRows[0]?.cnt || 0),
              monthAiCostUsd: Number(monthAiCostUsd.toFixed(6)),
              monthAiCalls: monthAiRows.length,
            },
          });
        } catch (err: unknown) {
          console.error("[GET /api/gestao/marketing-audit/overview] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao carregar visão geral da Auditoria MKT.",
              code: "INTERNAL_ERROR",
            },
            500,
          );
        }
      },
    },
  },
});
