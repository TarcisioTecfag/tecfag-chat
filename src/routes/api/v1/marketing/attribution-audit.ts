import { createFileRoute } from "@tanstack/react-router";
import {
  auditMarketingApiCall,
  jsonMarketingResponse,
  optionsMarketingResponse,
  requireMarketingApiAccess,
} from "../../../../lib/marketing/api-auth";
import {
  clampPageLimit,
  listMarketingAttributionAudits,
} from "../../../../lib/marketing/crm-reporting-service";

export const Route = createFileRoute("/api/v1/marketing/attribution-audit")({
  server: {
    handlers: {
      OPTIONS: async () => optionsMarketingResponse(),

      GET: async ({ request }) => {
        const auth = await requireMarketingApiAccess(request);
        if ("response" in auth) return auth.response;

        try {
          const url = new URL(request.url);
          const sp = url.searchParams;

          const filters = {
            status: sp.get("status"),
            direction: sp.get("direction"),
            dealId: sp.get("deal_id") || sp.get("dealId"),
            conversationId: sp.get("conversation_id") || sp.get("conversationId"),
            updatedSince: sp.get("updated_since") || sp.get("updatedSince"),
            createdFrom: sp.get("created_from") || sp.get("createdFrom"),
            createdTo: sp.get("created_to") || sp.get("createdTo"),
            order: (sp.get("order") === "desc" ? "desc" : "asc") as "asc" | "desc",
            limit: clampPageLimit(sp.get("limit"), 200, 1000),
            cursor: sp.get("cursor"),
          };

          const result = await listMarketingAttributionAudits(auth.tenantId, filters);

          await auditMarketingApiCall({
            auth,
            endpointName: "attribution_audit",
            endpointLabel: "Auditoria de Atribuição RD × WhatsApp",
            queryArgs: Object.fromEntries(sp.entries()),
            returnedCount: result.items.length,
          });

          return jsonMarketingResponse(result);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : undefined;
          await auditMarketingApiCall({
            auth,
            endpointName: "attribution_audit",
            endpointLabel: "Auditoria de Atribuição RD × WhatsApp",
            queryArgs: {},
            returnedCount: 0,
            status: "error",
            errorMessage: message,
          });
          return jsonMarketingResponse(
            {
              error: message || "Erro ao listar auditoria de atribuição.",
              code: "INTERNAL_ERROR",
            },
            500,
          );
        }
      },
    },
  },
});
