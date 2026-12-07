import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "../../../../lib/auth-session";
import { getAllowedPipelineIds } from "../../../../lib/rbac";
import {
  getAllowedCrmReportIds,
  getCrmReportOptions,
  requireAnyCrmReportAccess,
} from "../../../../lib/crm/reports-service";

export const Route = createFileRoute("/api/crm/reports/options")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;

          const denied = requireAnyCrmReportAccess(session);
          if (denied) return denied;

          const allowedReportIds = getAllowedCrmReportIds(session);
          const authorizedPipelineIds = getAllowedPipelineIds(session);
          const options = await getCrmReportOptions(tenantId, undefined, {
            allowedReportIds,
            authorizedPipelineIds,
          });

          return Response.json(options, {
            status: 200,
            headers: { "Cache-Control": "no-store" },
          });
        } catch (err) {
          console.error("[CRM Reports Options API] Erro no GET:", err);
          return Response.json(
            { error: "Não foi possível carregar as opções de relatórios." },
            { status: 500 },
          );
        }
      },
    },
  },
});
