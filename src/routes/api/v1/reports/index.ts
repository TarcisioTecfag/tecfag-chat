import { createFileRoute } from "@tanstack/react-router";
import {
  auditMarketingApiCall,
  jsonMarketingResponse,
  optionsMarketingResponse,
  requireMarketingApiAccess,
} from "../../../../lib/marketing/api-auth";
import { getCrmReportsCatalog } from "../../../../lib/crm/reports-service";
import { resolveReportPublicOrigin } from "../../../../lib/crm/rodizio-transfers-report-service";

export const Route = createFileRoute("/api/v1/reports/")({
  server: {
    handlers: {
      OPTIONS: async () => optionsMarketingResponse(),

      GET: async ({ request }) => {
        const auth = await requireMarketingApiAccess(request);
        if ("response" in auth) return auth.response;

        const origin = resolveReportPublicOrigin(request);
        const catalog = getCrmReportsCatalog(auth.tenantId);

        const payload = {
          service: "system-reports-api",
          version: "1.0.0",
          tenant_id: auth.tenantId,
          authenticated_key: auth.access.keyLabel || auth.access.authMode,
          usage: {
            direct_download_get: `${origin}/api/v1/reports/{reportId}/download?format=xlsx&dateFrom=2026-11-01&dateTo=2026-11-30`,
            direct_download_post: `${origin}/api/v1/reports/{reportId}/download`,
            auth_header: "Authorization: Bearer <API_KEY> ou x-api-key: <API_KEY>",
            mcp_tool: "export_system_report (retorna KPIs + link assinado de download válido por 15 min)",
          },
          reports: catalog.map((r) => ({
            id: r.id,
            title: r.title,
            short_title: r.shortTitle,
            description: r.description,
            formats: r.supportedFormats,
            download_url: `${origin}/api/v1/reports/${r.id}/download?format=xlsx`,
          })),
        };

        await auditMarketingApiCall({
          auth,
          endpointName: "reports_index",
          endpointLabel: "Catálogo de Relatórios (API v1)",
          queryArgs: {},
          returnedCount: catalog.length,
        });

        return jsonMarketingResponse(payload);
      },
    },
  },
});
