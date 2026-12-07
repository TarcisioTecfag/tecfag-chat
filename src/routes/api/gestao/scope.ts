import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "../../../lib/auth-session";
import { resolveGestaoScope, serializeGestaoScopeMeta } from "../../../lib/gestao-scope";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

/**
 * GET /api/gestao/scope
 * Retorna os metadados de escopo de gestão do usuário autenticado:
 * - Setores gerenciados ("Minha Gestão") e trava server-side (`isLocked`)
 * - Presets de gestão disponíveis (derivados de `sectors.managerIds`)
 * - Setores e operadores visíveis (já restritos quando `isLocked === true`)
 */
export const Route = createFileRoute("/api/gestao/scope")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;

        const canAccessGestao =
          session.operator.role === "admin" ||
          session.permissions?.views?.monitor === true ||
          session.permissions?.views?.analytics === true;

        if (!canAccessGestao) {
          return new Response(
            JSON.stringify({
              error: "Permissão insuficiente para acessar o escopo de gestão.",
              code: "FORBIDDEN",
            }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        try {
          const url = new URL(request.url);
          const scope = await resolveGestaoScope(session, url.searchParams);

          return new Response(
            JSON.stringify({
              tenantId: scope.tenantId,
              viewerOperatorId: scope.viewerOperatorId,
              viewerOperatorName: scope.viewerOperatorName,
              ...serializeGestaoScopeMeta(scope),
              sectors: scope.visibleSectors,
              operators: scope.visibleOperators,
              managerPresets: scope.managerPresets,
            }),
            {
              headers: {
                ...corsHeaders,
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
              },
            },
          );
        } catch (e: unknown) {
          console.error("[GET /api/gestao/scope] Erro:", e);
          const message = e instanceof Error ? e.message : "Erro ao resolver escopo de gestão.";
          return new Response(JSON.stringify({ error: message }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      },
    },
  },
});
