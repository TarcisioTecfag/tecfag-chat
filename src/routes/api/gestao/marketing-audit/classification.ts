import { createFileRoute } from "@tanstack/react-router";
import { and, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../../../db";
import {
  crmDeals,
  crmPipelines,
  marketingCwrClassificationAudits,
  marketingDealClassificationState,
  operators,
} from "../../../../db/schema";
import { requirePermission, requireSession } from "../../../../lib/auth-session";
import {
  reclassifyDealOnDemand,
  resolveClassificationAudit,
  setDealClassificationLock,
} from "../../../../lib/marketing/cwr-classification-reeval";
import {
  normalizeCwrLineLabel,
  readDealCwrClassification,
  resolveCwrCustomFieldRefs,
  type CwrMachineLineLabel,
} from "../../../../lib/marketing/cwr-custom-fields";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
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

export const Route = createFileRoute("/api/gestao/marketing-audit/classification")({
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
          "Permissão insuficiente para visualizar auditoria de classificação CWR.",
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

        const status = (url.searchParams.get("status") || "").trim();
        const triggerType = (url.searchParams.get("triggerType") || "").trim();
        const line = (url.searchParams.get("line") || "").trim();
        const dealId = (url.searchParams.get("dealId") || "").trim();
        const search = (url.searchParams.get("search") || "").trim();
        const limit = Math.min(
          Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1),
          200,
        );
        const offset = Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);

        try {
          const conditions: Array<SQL | undefined> = [
            eq(marketingCwrClassificationAudits.tenantId, tenantId),
          ];

          if (status && status !== "all") {
            conditions.push(eq(marketingCwrClassificationAudits.status, status));
          }
          if (triggerType && triggerType !== "all") {
            conditions.push(eq(marketingCwrClassificationAudits.triggerType, triggerType));
          }
          if (line && line !== "all") {
            const lowerLine = line.toLowerCase();
            if (lowerLine === "unclassified" || lowerLine === "empty" || lowerLine === "none") {
              conditions.push(isNull(marketingCwrClassificationAudits.newLine));
            } else {
              const canonical = normalizeCwrLineLabel(line);
              conditions.push(eq(marketingCwrClassificationAudits.newLine, canonical || line));
            }
          }
          if (dealId) {
            conditions.push(eq(marketingCwrClassificationAudits.dealId, dealId));
          }
          if (search) {
            const like = `%${search}%`;
            conditions.push(
              or(
                ilike(marketingCwrClassificationAudits.id, like),
                ilike(marketingCwrClassificationAudits.dealId, like),
                ilike(marketingCwrClassificationAudits.newMachine, like),
                ilike(marketingCwrClassificationAudits.previousMachine, like),
                ilike(marketingCwrClassificationAudits.newLine, like),
                ilike(marketingCwrClassificationAudits.rationale, like),
                ilike(marketingCwrClassificationAudits.reviewNote, like),
                sql`EXISTS (
                  SELECT 1 FROM crm_deals d
                  WHERE d.tenant_id = ${tenantId}
                    AND d.id = ${marketingCwrClassificationAudits.dealId}
                    AND d.title ILIKE ${like}
                )`,
              )!,
            );
          }

          const whereClause = and(...conditions);

          const [rows, countRows] = await Promise.all([
            db
              .select()
              .from(marketingCwrClassificationAudits)
              .where(whereClause)
              .orderBy(
                desc(marketingCwrClassificationAudits.createdAt),
                desc(marketingCwrClassificationAudits.id),
              )
              .limit(limit)
              .offset(offset),
            db
              .select({ total: sql<number>`COUNT(*)::int` })
              .from(marketingCwrClassificationAudits)
              .where(whereClause),
          ]);

          const total = Number(countRows[0]?.total || 0);
          if (rows.length === 0) {
            return jsonResponse({ items: [], total });
          }

          const dealIds = Array.from(new Set(rows.map((r) => r.dealId).filter(Boolean)));
          const reviewerIds = Array.from(
            new Set(rows.map((r) => r.reviewedBy).filter((id): id is string => Boolean(id))),
          );

          const [refs, dealRows, stateRows, operatorRows] = await Promise.all([
            resolveCwrCustomFieldRefs(tenantId),
            dealIds.length > 0
              ? db
                  .select({
                    id: crmDeals.id,
                    title: crmDeals.title,
                    status: crmDeals.status,
                    pipelineId: crmDeals.pipelineId,
                    customFields: crmDeals.customFields,
                    pipelineName: crmPipelines.name,
                  })
                  .from(crmDeals)
                  .leftJoin(
                    crmPipelines,
                    and(
                      eq(crmPipelines.id, crmDeals.pipelineId),
                      eq(crmPipelines.tenantId, tenantId),
                    ),
                  )
                  .where(and(eq(crmDeals.tenantId, tenantId), inArray(crmDeals.id, dealIds)))
              : Promise.resolve([]),
            dealIds.length > 0
              ? db
                  .select()
                  .from(marketingDealClassificationState)
                  .where(
                    and(
                      eq(marketingDealClassificationState.tenantId, tenantId),
                      inArray(marketingDealClassificationState.dealId, dealIds),
                    ),
                  )
              : Promise.resolve([]),
            reviewerIds.length > 0
              ? db
                  .select({ id: operators.id, name: operators.name })
                  .from(operators)
                  .where(and(eq(operators.tenantId, tenantId), inArray(operators.id, reviewerIds)))
              : Promise.resolve([]),
          ]);

          const dealMap = new Map(dealRows.map((d) => [d.id, d]));
          const stateMap = new Map(stateRows.map((s) => [s.dealId, s]));
          const operatorMap = new Map(operatorRows.map((o) => [o.id, o.name]));

          const items = rows.map((row) => {
            const deal = dealMap.get(row.dealId);
            const state = stateMap.get(row.dealId);
            const current = deal ? readDealCwrClassification(refs, deal.customFields) : null;

            return {
              ...row,
              dealTitle: deal?.title ?? null,
              dealStatus: deal?.status ?? null,
              pipelineId: deal?.pipelineId ?? null,
              pipelineName: deal?.pipelineName ?? null,
              manualLocked: Boolean(state?.manualLocked),
              lockReason: state?.lockReason ?? null,
              lockedAt: state?.lockedAt ?? null,
              currentLine: current?.semiPersonnalite ?? null,
              currentMachine: current?.machineOfInterest ?? null,
              reviewedByName: row.reviewedBy ? (operatorMap.get(row.reviewedBy) ?? null) : null,
            };
          });

          return jsonResponse({ items, total });
        } catch (err: unknown) {
          if (isMissingTableError(err)) {
            return jsonResponse({ items: [], total: 0 });
          }
          console.error("[GET /api/gestao/marketing-audit/classification] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao listar auditoria de classificação CWR.",
              code: "INTERNAL_ERROR",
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

        const denied = requirePermission(
          session,
          (perms) =>
            perms?.views?.monitor !== false && perms?.monitor?.canManageMarketingAudit === true,
          "Permissão insuficiente para gerenciar classificações CWR.",
        );
        if (denied) return denied;

        let body: Record<string, unknown>;
        try {
          const parsed = await request.json();
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return jsonResponse({ error: "Payload JSON inválido.", code: "BAD_REQUEST" }, 400);
          }
          body = parsed as Record<string, unknown>;
        } catch {
          return jsonResponse({ error: "Corpo JSON inválido.", code: "BAD_REQUEST" }, 400);
        }

        if (
          typeof body.tenantId === "string" &&
          body.tenantId.trim() &&
          body.tenantId.trim() !== tenantId
        ) {
          return jsonResponse(
            { error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" },
            403,
          );
        }

        const action = typeof body.action === "string" ? body.action.trim() : "";

        try {
          if (action === "resolve") {
            const auditId = typeof body.auditId === "string" ? body.auditId.trim() : "";
            const decision = typeof body.decision === "string" ? body.decision.trim() : "";

            if (!auditId) {
              return jsonResponse(
                { error: "Campo 'auditId' é obrigatório.", code: "BAD_REQUEST" },
                400,
              );
            }
            if (decision !== "approve" && decision !== "reject") {
              return jsonResponse(
                { error: "Campo 'decision' deve ser 'approve' ou 'reject'.", code: "BAD_REQUEST" },
                400,
              );
            }

            let overrideLine: CwrMachineLineLabel | null | undefined = undefined;
            if (body.overrideLine !== undefined) {
              if (body.overrideLine === null || String(body.overrideLine).trim() === "") {
                overrideLine = null;
              } else {
                const normalized = normalizeCwrLineLabel(body.overrideLine);
                if (!normalized) {
                  return jsonResponse(
                    {
                      error: `Valor inválido em 'overrideLine': '${String(body.overrideLine)}'.`,
                      code: "BAD_REQUEST",
                    },
                    400,
                  );
                }
                overrideLine = normalized;
              }
            }

            const overrideMachine =
              body.overrideMachine !== undefined
                ? body.overrideMachine === null
                  ? null
                  : String(body.overrideMachine)
                : undefined;

            const result = await resolveClassificationAudit(
              tenantId,
              auditId,
              decision,
              session.operator.id,
              {
                overrideLine,
                overrideMachine,
                lockAfter: Boolean(body.lockAfter),
                note: typeof body.note === "string" ? body.note : undefined,
              },
            );

            return jsonResponse(result);
          }

          if (action === "lock") {
            const dealId = typeof body.dealId === "string" ? body.dealId.trim() : "";
            if (!dealId) {
              return jsonResponse(
                { error: "Campo 'dealId' é obrigatório.", code: "BAD_REQUEST" },
                400,
              );
            }
            if (typeof body.locked !== "boolean") {
              return jsonResponse(
                { error: "Campo 'locked' (booleano) é obrigatório.", code: "BAD_REQUEST" },
                400,
              );
            }

            const state = await setDealClassificationLock(
              tenantId,
              dealId,
              body.locked,
              session.operator.id,
              typeof body.reason === "string" ? body.reason : undefined,
            );

            return jsonResponse({ state });
          }

          if (action === "reeval") {
            const dealId = typeof body.dealId === "string" ? body.dealId.trim() : "";
            if (!dealId) {
              return jsonResponse(
                { error: "Campo 'dealId' é obrigatório.", code: "BAD_REQUEST" },
                400,
              );
            }

            const result = await reclassifyDealOnDemand(tenantId, dealId, session.operator.id, {
              force: Boolean(body.force),
            });

            return jsonResponse(result);
          }

          return jsonResponse(
            { error: "Ação inválida. Use 'resolve', 'lock' ou 'reeval'.", code: "BAD_REQUEST" },
            400,
          );
        } catch (err: unknown) {
          const msg =
            err instanceof Error && err.message
              ? err.message
              : "Erro ao executar ação de classificação CWR.";
          const isNotFound = msg.includes("não encontrada") || msg.includes("não encontrado");
          return jsonResponse(
            { error: msg, code: isNotFound ? "NOT_FOUND" : "BAD_REQUEST" },
            isNotFound ? 404 : 400,
          );
        }
      },
    },
  },
});
