import { createFileRoute } from "@tanstack/react-router";
import { requirePermission, requireSession } from "../../../../lib/auth-session";
import {
  applyMarketingBackfillJob,
  controlMarketingBackfillJob,
  createMarketingBackfillJob,
  getMarketingBackfillJobDetails,
  listMarketingBackfillJobs,
  processRunningMarketingBackfillJobs,
  type BackfillFilters,
  type BackfillJobType,
} from "../../../../lib/marketing/backfill-engine";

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

export const Route = createFileRoute("/api/gestao/marketing-audit/backfill")({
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
          "Permissão insuficiente para visualizar jobs de backfill.",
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

        const jobId = (url.searchParams.get("jobId") || "").trim();

        try {
          if (jobId) {
            const limit = Math.min(
              Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1),
              200,
            );
            const offset = Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);
            const status = (url.searchParams.get("status") || "").trim() || null;

            const details = await getMarketingBackfillJobDetails(tenantId, jobId, {
              limit,
              offset,
              status: status && status !== "all" ? status : null,
            });
            if (!details.job) {
              return jsonResponse(
                { error: "Job de backfill não encontrado.", code: "NOT_FOUND" },
                404,
              );
            }
            return jsonResponse(details);
          }

          const limit = Math.min(
            Math.max(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1),
            100,
          );
          const jobs = await listMarketingBackfillJobs(tenantId, limit);
          return jsonResponse({ jobs });
        } catch (err: unknown) {
          if (isMissingTableError(err)) {
            return jobId
              ? jsonResponse({ error: "Job de backfill não encontrado.", code: "NOT_FOUND" }, 404)
              : jsonResponse({ jobs: [] });
          }
          console.error("[GET /api/gestao/marketing-audit/backfill] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao consultar jobs de backfill.",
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
          "Permissão insuficiente para executar ou controlar backfill.",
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
          if (action === "create_dry_run") {
            const jobType = body.jobType as BackfillJobType;
            if (jobType !== "cwr_classification" && jobType !== "rd_wa_attribution") {
              return jsonResponse(
                {
                  error: "Campo 'jobType' deve ser 'cwr_classification' ou 'rd_wa_attribution'.",
                  code: "BAD_REQUEST",
                },
                400,
              );
            }

            const filters =
              body.filters && typeof body.filters === "object" && !Array.isArray(body.filters)
                ? (body.filters as BackfillFilters)
                : undefined;

            const job = await createMarketingBackfillJob(tenantId, {
              jobType,
              filters,
              createdBy: session.operator.id,
            });

            void processRunningMarketingBackfillJobs(15).catch((err) => {
              console.error(
                "[POST /api/gestao/marketing-audit/backfill] Erro no kick-off dry-run:",
                err,
              );
            });

            return jsonResponse({ job }, 201);
          }

          if (action === "apply") {
            const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
            if (!jobId) {
              return jsonResponse(
                { error: "Campo 'jobId' é obrigatório.", code: "BAD_REQUEST" },
                400,
              );
            }

            const itemIds = Array.isArray(body.itemIds)
              ? body.itemIds.filter(
                  (id): id is string => typeof id === "string" && id.trim().length > 0,
                )
              : undefined;

            const job = await applyMarketingBackfillJob(tenantId, jobId, session.operator.id, {
              itemIds,
            });

            void processRunningMarketingBackfillJobs(15).catch((err) => {
              console.error(
                "[POST /api/gestao/marketing-audit/backfill] Erro no kick-off apply:",
                err,
              );
            });

            return jsonResponse({ job });
          }

          if (action === "pause" || action === "resume" || action === "cancel") {
            const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
            if (!jobId) {
              return jsonResponse(
                { error: "Campo 'jobId' é obrigatório.", code: "BAD_REQUEST" },
                400,
              );
            }

            const job = await controlMarketingBackfillJob(tenantId, jobId, action);

            if (action === "resume") {
              void processRunningMarketingBackfillJobs(15).catch((err) => {
                console.error(
                  "[POST /api/gestao/marketing-audit/backfill] Erro no kick-off resume:",
                  err,
                );
              });
            }

            return jsonResponse({ job });
          }

          return jsonResponse(
            {
              error: "Ação inválida. Use 'create_dry_run', 'apply', 'pause', 'resume' ou 'cancel'.",
              code: "BAD_REQUEST",
            },
            400,
          );
        } catch (err: unknown) {
          const msg =
            err instanceof Error && err.message
              ? err.message
              : "Erro ao controlar job de backfill.";
          const isNotFound = msg.includes("não encontrado");
          return jsonResponse(
            { error: msg, code: isNotFound ? "NOT_FOUND" : "BAD_REQUEST" },
            isNotFound ? 404 : 400,
          );
        }
      },
    },
  },
});
