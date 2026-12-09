import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  auditMarketingApiCall,
  jsonMarketingResponse,
  optionsMarketingResponse,
  requireMarketingApiAccess,
} from "../../../../../lib/marketing/api-auth";
import { CrmReportLimitError, type CrmReportExportFormat } from "../../../../../lib/crm/reports-service";
import { CrmDealsReportLimitError } from "../../../../../lib/crm/deals-report-service";
import { RodizioTransfersReportLimitError } from "../../../../../lib/crm/rodizio-transfers-report-service";
import {
  buildUnifiedSystemReportDownloadResponse,
  isValidSystemReportId,
} from "../../../../../lib/crm/reports/report-hub";

function parseFormat(raw: unknown): CrmReportExportFormat {
  const s = String(raw || "xlsx").trim().toLowerCase();
  if (s === "csv" || s === "json" || s === "xlsx") return s;
  return "xlsx";
}

function extractFiltersFromUrl(url: URL): Record<string, unknown> {
  const filters: Record<string, unknown> = {};
  const scalarKeys = [
    "dateFrom",
    "dateTo",
    "opDays",
    "transferScope",
    "sectorKey",
    "operatorId",
    "approvedByOperatorId",
    "pipelineId",
    "stageId",
    "dealStatus",
    "channel",
    "source",
    "campaign",
    "minStalledDays",
    "search",
    "dateTarget",
  ];
  for (const key of scalarKeys) {
    const val = url.searchParams.get(key);
    if (val !== null && val !== "") {
      filters[key] = val;
    }
  }
  const incTest = url.searchParams.get("includeTestContacts");
  if (incTest === "true") filters.includeTestContacts = true;
  return filters;
}

async function handleDownload(
  request: Request,
  rawReportId: string,
  format: CrmReportExportFormat,
  rawFilters: Record<string, unknown>,
): Promise<Response> {
  const auth = await requireMarketingApiAccess(request);
  if ("response" in auth) return auth.response;

  const reportId = rawReportId.trim();
  if (!isValidSystemReportId(reportId)) {
    return jsonMarketingResponse(
      {
        error: `Relatório '${reportId}' não encontrado. Consulte GET /api/v1/reports para ver os 8 relatórios disponíveis.`,
        code: "NOT_FOUND",
      },
      404,
    );
  }

  try {
    const actorName = auth.access.keyLabel
      ? `API (${auth.access.keyLabel})`
      : auth.access.clientName || "API v1";

    const { response, filename, itemCount } = await buildUnifiedSystemReportDownloadResponse({
      reportId,
      tenantId: auth.tenantId,
      format,
      rawFilters,
      actorName,
      request,
    });

    await auditMarketingApiCall({
      auth,
      endpointName: `reports_download_${reportId}`,
      endpointLabel: `Download Direto Relatório (${reportId} · ${format})`,
      queryArgs: { reportId, format, filename, ...rawFilters },
      returnedCount: itemCount,
    });

    return response;
  } catch (err) {
    if (
      err instanceof CrmReportLimitError ||
      err instanceof CrmDealsReportLimitError ||
      err instanceof RodizioTransfersReportLimitError
    ) {
      return jsonMarketingResponse({ error: err.message, code: err.code }, 422);
    }
    if (err instanceof z.ZodError) {
      return jsonMarketingResponse(
        { error: "Filtros inválidos.", details: err.issues.map((i) => i.message) },
        400,
      );
    }
    console.error(`[API v1 Reports Download] Erro em ${reportId}:`, err);
    return jsonMarketingResponse(
      { error: "Erro interno ao gerar o arquivo do relatório." },
      500,
    );
  }
}

export const Route = createFileRoute("/api/v1/reports/$reportId/download")({
  server: {
    handlers: {
      OPTIONS: async () => optionsMarketingResponse(),

      GET: async ({ request, params }) => {
        const url = new URL(request.url);
        const format = parseFormat(url.searchParams.get("format"));
        const filters = extractFiltersFromUrl(url);
        return handleDownload(request, String(params.reportId || ""), format, filters);
      },

      POST: async ({ request, params }) => {
        const rawBody = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const format = parseFormat(rawBody.format);
        const filters =
          rawBody.filters && typeof rawBody.filters === "object" && !Array.isArray(rawBody.filters)
            ? (rawBody.filters as Record<string, unknown>)
            : rawBody;
        return handleDownload(request, String(params.reportId || ""), format, filters);
      },
    },
  },
});
