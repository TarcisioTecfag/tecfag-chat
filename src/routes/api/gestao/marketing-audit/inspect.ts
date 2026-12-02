import { createFileRoute } from "@tanstack/react-router";
import { requirePermission, requireSession } from "../../../../lib/auth-session";
import {
  inspectAttributionAuditCase,
  inspectClassificationAuditCase,
} from "../../../../lib/marketing/marketing-audit-inspector";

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

export const Route = createFileRoute("/api/gestao/marketing-audit/inspect")({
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
          "Permissão insuficiente para inspecionar casos da Auditoria MKT.",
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

        const type = (url.searchParams.get("type") || "").trim();
        const id = (url.searchParams.get("id") || "").trim();

        if (!id) {
          return jsonResponse(
            { error: "Parâmetro 'id' da auditoria é obrigatório.", code: "BAD_REQUEST" },
            400,
          );
        }
        if (type !== "attribution" && type !== "classification") {
          return jsonResponse(
            {
              error: "Parâmetro 'type' deve ser 'attribution' ou 'classification'.",
              code: "BAD_REQUEST",
            },
            400,
          );
        }

        try {
          const payload =
            type === "attribution"
              ? await inspectAttributionAuditCase(tenantId, id)
              : await inspectClassificationAuditCase(tenantId, id);

          if (!payload) {
            return jsonResponse(
              { error: "Registro de auditoria não encontrado nesta empresa.", code: "NOT_FOUND" },
              404,
            );
          }

          return jsonResponse(payload);
        } catch (err: unknown) {
          console.error("[GET /api/gestao/marketing-audit/inspect] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao carregar detalhes de investigação.",
              code: "INTERNAL_ERROR",
            },
            500,
          );
        }
      },
    },
  },
});
