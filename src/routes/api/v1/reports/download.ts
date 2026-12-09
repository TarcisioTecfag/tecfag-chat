import { createFileRoute } from "@tanstack/react-router";
import { verifyReportDownloadToken } from "../../../../lib/crm/excel-report-kit";
import {
  buildUnifiedSystemReportDownloadResponse,
  isValidSystemReportId,
} from "../../../../lib/crm/reports/report-hub";
import { CrmReportLimitError } from "../../../../lib/crm/reports-service";
import { CrmDealsReportLimitError } from "../../../../lib/crm/deals-report-service";
import { RodizioTransfersReportLimitError } from "../../../../lib/crm/rodizio-transfers-report-service";

/**
 * Rota de download 1-clique assinada por HMAC-SHA256 (gerada pelo MCP `export_system_report`).
 * - Não expõe a API Key na URL.
 * - Validade curta (15 min) e `tenantId` gravado dentro da assinatura criptográfica.
 */
export const Route = createFileRoute("/api/v1/reports/download")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const token = url.searchParams.get("token");
          const verified = verifyReportDownloadToken(token);
          if (!verified.valid) {
            return Response.json(
              { error: verified.reason, code: "INVALID_OR_EXPIRED_DOWNLOAD_TOKEN" },
              { status: 401 },
            );
          }

          const { tenantId, reportId, format, filters, actorName } = verified.payload;
          if (!isValidSystemReportId(reportId)) {
            return Response.json(
              { error: "Relatório inválido no token de download.", code: "NOT_FOUND" },
              { status: 404 },
            );
          }

          const { response } = await buildUnifiedSystemReportDownloadResponse({
            reportId,
            tenantId,
            format,
            rawFilters: filters || {},
            actorName,
            request,
          });
          return response;
        } catch (err) {
          if (
            err instanceof CrmReportLimitError ||
            err instanceof CrmDealsReportLimitError ||
            err instanceof RodizioTransfersReportLimitError
          ) {
            return Response.json({ error: err.message, code: err.code }, { status: 422 });
          }
          console.error("[Signed Report Download API] Erro:", err);
          return Response.json(
            { error: "Não foi possível gerar o arquivo do relatório." },
            { status: 500 },
          );
        }
      },
    },
  },
});
