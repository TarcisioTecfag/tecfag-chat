import { client as defaultSqlClient } from "../../../db";
import {
  buildConversationReportFilename,
  conversationReportFilterSchema,
  createConversationsCsvStream,
  createConversationsJsonStream,
  generateConversationsXlsxBuffer,
  getCrmReportsCatalog,
  previewConversationsFullHistoryReport,
  type CrmReportExportFormat,
  type CrmReportId,
  type ReportSqlClient,
} from "../reports-service";
import {
  buildDealsReportFilename,
  createDealsCsvStream,
  createDealsJsonStream,
  dealReportFilterSchema,
  generateDealsXlsxBuffer,
  previewDealsFullReport,
} from "../deals-report-service";
import {
  buildRodizioTransfersReportDataset,
  buildRodizioTransfersReportFilename,
  generateRodizioTransfersCsvString,
  generateRodizioTransfersJsonString,
  generateRodizioTransfersXlsxBuffer,
  previewRodizioTransfersReport,
  resolveReportPublicOrigin,
  rodizioTransfersReportFilterSchema,
} from "../rodizio-transfers-report-service";
import {
  buildExecutiveReportFilename,
  EXECUTIVE_REPORT_XLSX_MAX_ROWS,
  executiveReportFilterSchema,
  isExecutiveReportId,
  signReportDownloadToken,
  type ExecutiveReportFilters,
  type ExecutiveReportId,
  type ExecutiveReportPreviewResult,
} from "../excel-report-kit";
import {
  buildPostTransferSlaDataset,
  generatePostTransferSlaCsvString,
  generatePostTransferSlaJsonString,
  generatePostTransferSlaXlsxBuffer,
  previewPostTransferSlaReport,
} from "./post-transfer-sla-report";
import {
  buildTriageFunnelHitlDataset,
  generateTriageFunnelHitlCsvString,
  generateTriageFunnelHitlJsonString,
  generateTriageFunnelHitlXlsxBuffer,
  previewTriageFunnelHitlReport,
} from "./triage-funnel-hitl-report";
import {
  buildMarketingAttributionRoiDataset,
  generateMarketingAttributionRoiCsvString,
  generateMarketingAttributionRoiJsonString,
  generateMarketingAttributionRoiXlsxBuffer,
  previewMarketingAttributionRoiReport,
} from "./marketing-attribution-roi-report";
import {
  buildQualityNpsRecurrencesDataset,
  generateQualityNpsRecurrencesCsvString,
  generateQualityNpsRecurrencesJsonString,
  generateQualityNpsRecurrencesXlsxBuffer,
  previewQualityNpsRecurrencesReport,
} from "./quality-nps-recurrences-report";
import {
  buildStalledPipelineFollowupDataset,
  generateStalledPipelineFollowupCsvString,
  generateStalledPipelineFollowupJsonString,
  generateStalledPipelineFollowupXlsxBuffer,
  previewStalledPipelineFollowupReport,
} from "./stalled-pipeline-followup-report";

// ═══════════════════════════════════════════════════════════════════════════
// 🎯 REPORT HUB UNIFICADO — 8 Relatórios Oficiais (UI, REST API v1 & MCP)
// ═══════════════════════════════════════════════════════════════════════════

export const ALL_SYSTEM_REPORT_IDS: readonly CrmReportId[] = [
  "conversations_full_history",
  "deals_full_export",
  "rodizio_transfers",
  "post_transfer_sla",
  "triage_funnel_hitl",
  "marketing_attribution_roi",
  "quality_nps_recurrences",
  "stalled_pipeline_followup",
] as const;

export function isValidSystemReportId(id: string): id is CrmReportId {
  return (ALL_SYSTEM_REPORT_IDS as readonly string[]).includes(id);
}

const REPORT_FILENAME_SLUGS: Record<ExecutiveReportId, string> = {
  post_transfer_sla: "sla_pos_transferencia_h0",
  triage_funnel_hitl: "funil_triagem_ia_hitl",
  marketing_attribution_roi: "atribuicao_marketing_roi",
  quality_nps_recurrences: "qualidade_nps_recorrencias",
  stalled_pipeline_followup: "carteira_parada_followup",
};

export async function previewExecutiveReportById(
  reportId: ExecutiveReportId,
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<ExecutiveReportPreviewResult> {
  switch (reportId) {
    case "post_transfer_sla":
      return previewPostTransferSlaReport(tenantId, rawFilters, options);
    case "triage_funnel_hitl":
      return previewTriageFunnelHitlReport(tenantId, rawFilters, options);
    case "marketing_attribution_roi":
      return previewMarketingAttributionRoiReport(tenantId, rawFilters, options);
    case "quality_nps_recurrences":
      return previewQualityNpsRecurrencesReport(tenantId, rawFilters, options);
    case "stalled_pipeline_followup":
      return previewStalledPipelineFollowupReport(tenantId, rawFilters, options);
  }
}

export interface RenderedExecutiveReportResult {
  filename: string;
  contentType: string;
  body: Uint8Array | string;
  totalRows: number;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
}

export async function renderExecutiveReportById(
  reportId: ExecutiveReportId,
  tenantId: string,
  format: CrmReportExportFormat,
  rawFilters: Partial<ExecutiveReportFilters>,
  actorName: string,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<RenderedExecutiveReportResult> {
  const filters = executiveReportFilterSchema.parse(rawFilters || {});
  const slug = REPORT_FILENAME_SLUGS[reportId];

  const wrap = (
    body: Buffer | string,
    totalRows: number,
    periodLabel: string,
    dateFrom: string | null,
    dateTo: string | null,
  ): RenderedExecutiveReportResult => {
    const filename = buildExecutiveReportFilename(slug, tenantId, format, dateFrom, dateTo);
    const contentType =
      format === "xlsx"
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : format === "json"
          ? "application/json; charset=utf-8"
          : "text/csv; charset=utf-8";
    return {
      filename,
      contentType,
      body: typeof body === "string" ? body : new Uint8Array(body),
      totalRows,
      periodLabel,
      dateFrom,
      dateTo,
    };
  };

  if (reportId === "post_transfer_sla") {
    const ds = await buildPostTransferSlaDataset(tenantId, filters, options);
    const out =
      format === "xlsx"
        ? await generatePostTransferSlaXlsxBuffer(ds, actorName)
        : format === "json"
          ? generatePostTransferSlaJsonString(ds, actorName)
          : generatePostTransferSlaCsvString(ds);
    return wrap(out, ds.summary.totalTransfers, ds.periodLabel, ds.dateFrom, ds.dateTo);
  }

  if (reportId === "triage_funnel_hitl") {
    const ds = await buildTriageFunnelHitlDataset(tenantId, filters, options);
    const out =
      format === "xlsx"
        ? await generateTriageFunnelHitlXlsxBuffer(ds, actorName)
        : format === "json"
          ? generateTriageFunnelHitlJsonString(ds, actorName)
          : generateTriageFunnelHitlCsvString(ds);
    return wrap(out, ds.summary.totalEngagedSessions, ds.periodLabel, ds.dateFrom, ds.dateTo);
  }

  if (reportId === "marketing_attribution_roi") {
    const ds = await buildMarketingAttributionRoiDataset(tenantId, filters, options);
    const out =
      format === "xlsx"
        ? await generateMarketingAttributionRoiXlsxBuffer(ds, actorName)
        : format === "json"
          ? generateMarketingAttributionRoiJsonString(ds, actorName)
          : generateMarketingAttributionRoiCsvString(ds);
    return wrap(out, ds.summary.totalDeals, ds.periodLabel, ds.dateFrom, ds.dateTo);
  }

  if (reportId === "quality_nps_recurrences") {
    const ds = await buildQualityNpsRecurrencesDataset(tenantId, filters, options);
    const out =
      format === "xlsx"
        ? await generateQualityNpsRecurrencesXlsxBuffer(ds, actorName)
        : format === "json"
          ? generateQualityNpsRecurrencesJsonString(ds, actorName)
          : generateQualityNpsRecurrencesCsvString(ds);
    return wrap(out, ds.summary.totalAudited, ds.periodLabel, ds.dateFrom, ds.dateTo);
  }

  const ds = await buildStalledPipelineFollowupDataset(tenantId, filters, options);
  const out =
    format === "xlsx"
      ? await generateStalledPipelineFollowupXlsxBuffer(ds, actorName)
      : format === "json"
        ? generateStalledPipelineFollowupJsonString(ds, actorName)
        : generateStalledPipelineFollowupCsvString(ds);
  return wrap(out, ds.summary.stalledDealsCount, ds.periodLabel, ds.dateFrom, ds.dateTo);
}

/**
 * Gera a resposta HTTP de download binário/streaming para QUALQUER UM dos 8 relatórios oficiais
 * (usado pela REST API v1 `/api/v1/reports/:reportId/download` e pelo link assinado do MCP).
 */
export async function buildUnifiedSystemReportDownloadResponse(params: {
  reportId: CrmReportId;
  tenantId: string;
  format: CrmReportExportFormat;
  rawFilters: Record<string, unknown>;
  actorName: string;
  request?: Request;
  sql?: ReportSqlClient;
}): Promise<{ response: Response; filename: string; itemCount: number }> {
  const { reportId, tenantId, format, rawFilters, actorName, request, sql = defaultSqlClient } = params;

  const baseHeaders = (filename: string, contentType: string, extra: Record<string, string> = {}) => ({
    "Content-Type": contentType,
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Disposition, X-Report-Filename, X-Report-Rows",
    "X-Report-Filename": filename,
    ...extra,
  });

  // 1) Novos 5 relatórios executivos
  if (isExecutiveReportId(reportId)) {
    const rendered = await renderExecutiveReportById(
      reportId,
      tenantId,
      format,
      rawFilters as Partial<ExecutiveReportFilters>,
      actorName,
      { sql, request },
    );
    return {
      filename: rendered.filename,
      itemCount: rendered.totalRows,
      response: new Response(rendered.body, {
        status: 200,
        headers: baseHeaders(rendered.filename, rendered.contentType, {
          "X-Report-Rows": String(rendered.totalRows),
        }),
      }),
    };
  }

  // 2) Relatório de Transferências do Rodízio
  if (reportId === "rodizio_transfers") {
    const parsed = rodizioTransfersReportFilterSchema.parse(rawFilters || {});
    const ds = await buildRodizioTransfersReportDataset(tenantId, parsed, { sql, request });
    const filename = buildRodizioTransfersReportFilename(tenantId, format, ds.dateFrom, ds.dateTo);
    if (format === "xlsx") {
      const buf = await generateRodizioTransfersXlsxBuffer(ds, actorName);
      return {
        filename,
        itemCount: ds.summary.totalTransfers,
        response: new Response(new Uint8Array(buf), {
          status: 200,
          headers: baseHeaders(
            filename,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            { "X-Report-Rows": String(ds.summary.totalTransfers) },
          ),
        }),
      };
    }
    if (format === "json") {
      return {
        filename,
        itemCount: ds.summary.totalTransfers,
        response: new Response(generateRodizioTransfersJsonString(ds, actorName), {
          status: 200,
          headers: baseHeaders(filename, "application/json; charset=utf-8", {
            "X-Report-Rows": String(ds.summary.totalTransfers),
          }),
        }),
      };
    }
    return {
      filename,
      itemCount: ds.summary.totalTransfers,
      response: new Response(generateRodizioTransfersCsvString(ds), {
        status: 200,
        headers: baseHeaders(filename, "text/csv; charset=utf-8", {
          "X-Report-Rows": String(ds.summary.totalTransfers),
        }),
      }),
    };
  }

  // 3) Extração Completa de Negociações do CRM
  if (reportId === "deals_full_export") {
    const parsed = dealReportFilterSchema.parse(rawFilters || {});
    const filename = buildDealsReportFilename(tenantId, format);
    if (format === "xlsx") {
      const { buffer, totalDeals } = await generateDealsXlsxBuffer(
        tenantId,
        parsed,
        actorName,
        sql,
      );
      return {
        filename,
        itemCount: totalDeals,
        response: new Response(new Uint8Array(buffer), {
          status: 200,
          headers: baseHeaders(
            filename,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            { "X-Report-Rows": String(totalDeals) },
          ),
        }),
      };
    }
    if (format === "json") {
      const stream = createDealsJsonStream(tenantId, parsed, sql);
      return {
        filename,
        itemCount: 0,
        response: new Response(stream, {
          status: 200,
          headers: baseHeaders(filename, "application/json; charset=utf-8"),
        }),
      };
    }
    const stream = createDealsCsvStream(tenantId, parsed, sql);
    return {
      filename,
      itemCount: 0,
      response: new Response(stream, {
        status: 200,
        headers: baseHeaders(filename, "text/csv; charset=utf-8"),
      }),
    };
  }

  // 4) Histórico Completo de Conversas e Mensagens
  const parsed = conversationReportFilterSchema.parse(rawFilters || {});
  const filename = buildConversationReportFilename(tenantId, format);
  if (format === "xlsx") {
    const { buffer, totalRows } = await generateConversationsXlsxBuffer(
      tenantId,
      parsed,
      actorName,
      sql,
    );
    return {
      filename,
      itemCount: totalRows,
      response: new Response(new Uint8Array(buffer), {
        status: 200,
        headers: baseHeaders(
          filename,
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          { "X-Report-Rows": String(totalRows) },
        ),
      }),
    };
  }
  if (format === "json") {
    const stream = createConversationsJsonStream(tenantId, parsed, sql);
    return {
      filename,
      itemCount: 0,
      response: new Response(stream, {
        status: 200,
        headers: baseHeaders(filename, "application/json; charset=utf-8"),
      }),
    };
  }
  const stream = createConversationsCsvStream(tenantId, parsed, sql);
  return {
    filename,
    itemCount: 0,
    response: new Response(stream, {
      status: 200,
      headers: baseHeaders(filename, "text/csv; charset=utf-8"),
    }),
  };
}

/**
 * Gera resumo executivo instantâneo + link de download assinado (HMAC-SHA256, 15 min)
 * para uso em 1 única chamada MCP (`export_system_report`).
 */
export async function prepareMcpSystemReportExport(params: {
  reportId: CrmReportId;
  tenantId: string;
  format: CrmReportExportFormat;
  rawFilters: Record<string, unknown>;
  actorName: string;
  request?: Request;
  sql?: ReportSqlClient;
  ttlSeconds?: number;
}): Promise<{
  reportId: CrmReportId;
  reportTitle: string;
  tenantId: string;
  format: CrmReportExportFormat;
  periodLabel: string;
  totalRows: number;
  xlsxAllowed: boolean;
  kpis: Array<{ label: string; value: string; sublabel?: string }>;
  downloadUrl: string;
  expiresAtIso: string;
  expiresInSeconds: number;
  directApiEndpoint: string;
  filtersApplied: Record<string, unknown>;
}> {
  const { reportId, tenantId, format, rawFilters, actorName, request, sql = defaultSqlClient } = params;

  const catalog = getCrmReportsCatalog(tenantId);
  const meta = catalog.find((c) => c.id === reportId);
  const rdSyncRows = await sql`
    SELECT public_base_url FROM rd_marketing_sync_settings WHERE tenant_id = ${tenantId} LIMIT 1
  `.catch(() => []);
  const origin = resolveReportPublicOrigin(
    request,
    rdSyncRows[0]?.public_base_url ? String(rdSyncRows[0].public_base_url) : null,
  );

  let periodLabel = "Período selecionado";
  let totalRows = 0;
  let xlsxAllowed = true;
  let kpis: Array<{ label: string; value: string; sublabel?: string }> = [];

  if (isExecutiveReportId(reportId)) {
    const preview = await previewExecutiveReportById(
      reportId,
      tenantId,
      rawFilters as Partial<ExecutiveReportFilters>,
      { sql, request },
    );
    periodLabel = preview.periodLabel;
    totalRows = preview.totalRows;
    xlsxAllowed = preview.xlsxAllowed;
    kpis = preview.kpis.map((k) => ({ label: k.label, value: k.value, sublabel: k.sublabel }));
  } else if (reportId === "rodizio_transfers") {
    const preview = await previewRodizioTransfersReport(
      tenantId,
      rodizioTransfersReportFilterSchema.parse(rawFilters || {}),
      { sql, request },
    );
    periodLabel = preview.periodLabel;
    totalRows = preview.summary.totalTransfers;
    xlsxAllowed = preview.summary.xlsxAllowed;
    kpis = [
      { label: "Total Transferências", value: String(preview.summary.totalTransfers) },
      { label: "Leads Únicos", value: String(preview.summary.uniqueLeads) },
      { label: "Via Painel SDR", value: String(preview.summary.viaPanelApproval) },
      { label: "Direta SDR", value: String(preview.summary.viaDirectSdr) },
      { label: "Operadores Atendidos", value: String(preview.summary.distinctOperators) },
    ];
  } else if (reportId === "deals_full_export") {
    const preview = await previewDealsFullReport(
      tenantId,
      dealReportFilterSchema.parse(rawFilters || {}),
      sql,
    );
    totalRows = preview.totalDeals;
    xlsxAllowed = preview.xlsxAllowed;
    kpis = [
      { label: "Negociações", value: String(preview.totalDeals) },
      { label: "Linhas Estimadas", value: String(preview.estimatedXlsxTotalRows) },
    ];
  } else {
    const preview = await previewConversationsFullHistoryReport(
      tenantId,
      conversationReportFilterSchema.parse(rawFilters || {}),
      sql,
    );
    totalRows = preview.totalExportRows;
    xlsxAllowed = preview.xlsxAllowed;
    kpis = [
      { label: "Conversas", value: String(preview.totalConversations) },
      { label: "Mensagens", value: String(preview.totalMessages) },
    ];
  }

  const effectiveFormat: CrmReportExportFormat =
    format === "xlsx" && !xlsxAllowed ? "csv" : format;

  const signed = signReportDownloadToken({
    tenantId,
    reportId,
    format: effectiveFormat,
    filters: rawFilters,
    actorName,
    ttlSeconds: params.ttlSeconds,
  });

  const downloadPath = `/api/v1/reports/download?token=${encodeURIComponent(signed.token)}`;
  const downloadUrl = origin ? `${origin}${downloadPath}` : downloadPath;

  const qs = new URLSearchParams({ format: effectiveFormat });
  for (const [k, v] of Object.entries(rawFilters || {})) {
    if (v !== null && v !== undefined && v !== "") qs.set(k, String(v));
  }
  const directApiPath = `/api/v1/reports/${reportId}/download?${qs.toString()}`;
  const directApiEndpoint = origin ? `${origin}${directApiPath}` : directApiPath;

  return {
    reportId,
    reportTitle: meta?.title || reportId,
    tenantId,
    format: effectiveFormat,
    periodLabel,
    totalRows,
    xlsxAllowed,
    kpis,
    downloadUrl,
    expiresAtIso: signed.expiresAtIso,
    expiresInSeconds: signed.expiresInSeconds,
    directApiEndpoint,
    filtersApplied: rawFilters,
  };
}

export { EXECUTIVE_REPORT_XLSX_MAX_ROWS };
