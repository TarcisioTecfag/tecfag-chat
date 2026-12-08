import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "../../../../../lib/auth-session";
import { requireCrmDealAccess } from "../../../../../lib/access-control/crm-record-access";
import { isPipelineAllowed, requireCrmPermission } from "../../../../../lib/rbac";
import { crmService, handleCrmError } from "../../../../../lib/crm/crm-service";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export const Route = createFileRoute("/api/crm/deals/$dealId/convert-to-commercial")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      /**
       * POST /api/crm/deals/:dealId/convert-to-commercial
       * Gera uma oportunidade comercial vinculada (`originDealId`) a partir de um
       * chamado de Pós-Venda / Suporte Técnico, copiando empresa, contatos e conversa.
       */
      POST: async ({ request, params }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;
          const { dealId } = params as { dealId: string };

          const recordDenied = await requireCrmDealAccess(session, dealId);
          if (recordDenied) return recordDenied;

          const createPerm = requireCrmPermission(session, "canCreateDeals");
          if (createPerm) return createPerm;

          const body = await request.json().catch(() => ({}));
          const targetPipelineId =
            typeof body.targetPipelineId === "string" ? body.targetPipelineId.trim() : "";
          const targetStageId =
            typeof body.targetStageId === "string" ? body.targetStageId.trim() : undefined;

          if (!targetPipelineId) {
            return new Response(
              JSON.stringify({
                error: "Selecione o funil comercial de destino.",
                code: "BAD_REQUEST",
              }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          if (!isPipelineAllowed(session, targetPipelineId)) {
            return new Response(
              JSON.stringify({
                error: "Permissão insuficiente: seu grupo não pode criar negociações neste funil.",
                code: "FORBIDDEN",
              }),
              { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          const createdDeal = await crmService.convertServiceDealToCommercial(
            tenantId,
            dealId,
            session.operator.id,
            {
              targetPipelineId,
              targetStageId,
              title: typeof body.title === "string" ? body.title : undefined,
              operatorId:
                typeof body.operatorId === "string" && body.operatorId.trim()
                  ? body.operatorId.trim()
                  : undefined,
              note: typeof body.note === "string" ? body.note : undefined,
              value: body.value,
            },
          );

          return new Response(JSON.stringify({ deal: createdDeal }), {
            status: 201,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err: unknown) {
          console.error("[CRM Convert To Commercial API] Erro no POST:", err);
          return handleCrmError(err, corsHeaders);
        }
      },
    },
  },
});
