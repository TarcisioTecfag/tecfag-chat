import { createFileRoute } from "@tanstack/react-router";
import { requirePermission, requireSession } from "../../../lib/auth-session";
import { buildTriageAssertivenessDigest } from "../../../lib/crm/reports/triage-assertiveness-weekly";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export const Route = createFileRoute("/api/gestao/triage-assertiveness")({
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
            perms?.views?.monitor !== false &&
            (perms?.monitor?.canAccessMarketingAudit === true ||
              perms?.views?.valentina === true ||
              session.operator.role === "admin"),
          "Permissão insuficiente para consultar assertividade do pré-vendas.",
        );
        if (denied) return denied;

        const url = new URL(request.url);
        const dateFrom = (url.searchParams.get("dateFrom") || "").trim() || undefined;
        const dateTo = (url.searchParams.get("dateTo") || "").trim() || undefined;
        const daysRaw = parseInt(url.searchParams.get("days") || "7", 10);
        const days = Number.isFinite(daysRaw) ? daysRaw : 7;

        try {
          const digest = await buildTriageAssertivenessDigest(tenantId, {
            dateFrom,
            dateTo,
            days,
            request,
          });
          return new Response(JSON.stringify(digest), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err) {
          console.error("[API /gestao/triage-assertiveness] Erro:", err);
          return new Response(
            JSON.stringify({
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao gerar resumo de assertividade do pré-vendas.",
            }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }
      },
    },
  },
});
