import { createFileRoute } from "@tanstack/react-router";
import { requirePermission, requireSession } from "../../../../lib/auth-session";
import { buildClassificationCoverageByOperator } from "../../../../lib/crm/wallet-sanitation-service";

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

export const Route = createFileRoute("/api/gestao/marketing-audit/classification-coverage")({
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
          "Permissão insuficiente para visualizar a cobertura de classificação.",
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

        const rawScope = (url.searchParams.get("scope") || "all").trim().toLowerCase();
        const scope = rawScope === "commercial" ? "commercial" : "all";

        try {
          const result = await buildClassificationCoverageByOperator(tenantId, { scope });
          return jsonResponse(result);
        } catch (err) {
          console.error("[API /gestao/marketing-audit/classification-coverage] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao calcular cobertura de classificação por vendedor.",
            },
            500,
          );
        }
      },
    },
  },
});
