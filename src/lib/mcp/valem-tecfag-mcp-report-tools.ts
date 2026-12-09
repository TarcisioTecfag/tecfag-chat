import { getCrmReportsCatalog, type CrmReportExportFormat } from "../crm/reports-service";
import {
  ALL_SYSTEM_REPORT_IDS,
  isValidSystemReportId,
  prepareMcpSystemReportExport,
} from "../crm/reports/report-hub";

// ═══════════════════════════════════════════════════════════════════════════
// 📊 FERRAMENTAS MCP — CENTRAL DE RELATÓRIOS OFICIAIS (DOWNLOAD 1-CLIQUE)
// Permite listar os 8 relatórios do sistema e gerar em 1 única chamada MCP
// o resumo executivo + link assinado (15 min) para baixar .xlsx / .csv / .json
// sem precisar fazer dezenas de requisições paginadas.
// ═══════════════════════════════════════════════════════════════════════════

export interface ReportMcpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const REPORT_MCP_TOOLS: ReportMcpToolDef[] = [
  {
    name: "list_system_reports",
    description:
      "Lista todos os 8 relatórios executivos oficiais do sistema disponíveis para download direto (Excel .xlsx, CSV ou JSON) via MCP (`export_system_report`) ou REST API v1 (`/api/v1/reports/:reportId/download`): Conversas, Negociações CRM, Rodízio, SLA Pós-Transferência (h=0), Funil Triagem IA & HITL, Marketing & ROI, Qualidade/NPS/Recorrências e Carteira Parada.",
    inputSchema: {
      type: "object",
      properties: {
        tenant: {
          type: "string",
          enum: ["tecfag", "valem"],
          description: "Tenant alvo (opcional; respeita o tenant travado da chave MCP).",
        },
      },
    },
  },
  {
    name: "export_system_report",
    description:
      "Gera qualquer um dos 8 relatórios oficiais do sistema em 1 única chamada (sem precisar paginar requisições) e devolve: (1) KPIs executivos resumidos imediatamente no retorno e (2) link direto clicável de download assinado (HMAC-SHA256, válido por 15 minutos, sem expor API Key) para baixar o arquivo .xlsx formatado, .csv ou .json direto no computador, além da URL equivalente da REST API v1.",
    inputSchema: {
      type: "object",
      required: ["reportId"],
      properties: {
        reportId: {
          type: "string",
          enum: [...ALL_SYSTEM_REPORT_IDS],
          description:
            "ID do relatório oficial: 'rodizio_transfers' | 'post_transfer_sla' | 'triage_funnel_hitl' | 'marketing_attribution_roi' | 'quality_nps_recurrences' | 'stalled_pipeline_followup' | 'deals_full_export' | 'conversations_full_history'.",
        },
        format: {
          type: "string",
          enum: ["xlsx", "csv", "json"],
          description: "Formato do arquivo para download (padrão: 'xlsx').",
        },
        dateFrom: {
          type: "string",
          description: "Data inicial no formato YYYY-MM-DD (horário de Brasília BRT).",
        },
        dateTo: {
          type: "string",
          description: "Data final no formato YYYY-MM-DD (horário de Brasília BRT).",
        },
        opDays: {
          type: "number",
          description: "Atalho em dias caso não informe dateFrom/dateTo (ex: 1, 7, 30, 3650 para tudo).",
        },
        transferScope: {
          type: "string",
          enum: ["sdr_and_panel", "all_transfers"],
          description: "Escopo para relatórios de Rodízio/SLA (padrão: 'sdr_and_panel').",
        },
        sectorKey: {
          type: "string",
          description: "Filtro opcional por setor (ex: 'personalite', 'maquinas', 'pecas', 'suporte_tecnico').",
        },
        operatorId: {
          type: "string",
          description: "Filtro opcional por ID do operador.",
        },
        pipelineId: {
          type: "string",
          description: "Filtro opcional por ID do funil CRM.",
        },
        channel: {
          type: "string",
          enum: ["all", "whatsapp_official", "whatsapp_baileys", "site"],
          description: "Filtro opcional por canal.",
        },
        source: {
          type: "string",
          description: "Filtro opcional por Fonte do card CRM.",
        },
        campaign: {
          type: "string",
          description: "Filtro opcional por Campanha do card CRM.",
        },
        minStalledDays: {
          type: "number",
          description: "Corte mínimo de dias sem atividade para 'stalled_pipeline_followup' (padrão: 7).",
        },
        search: {
          type: "string",
          description: "Busca livre opcional (cliente, empresa, máquina, telefone, fonte ou campanha).",
        },
        tenant: {
          type: "string",
          enum: ["tecfag", "valem"],
          description: "Tenant alvo (opcional; respeita o tenant travado da chave MCP).",
        },
      },
    },
  },
];

export const REPORT_MCP_TOOL_NAMES = new Set<string>(REPORT_MCP_TOOLS.map((t) => t.name));

export async function executeReportMcpTool(params: {
  toolName: string;
  args: Record<string, unknown>;
  tenantId: string;
  actorName: string;
  request?: Request;
}): Promise<Record<string, unknown>> {
  const { toolName, args, tenantId, actorName, request } = params;

  if (toolName === "list_system_reports") {
    const catalog = getCrmReportsCatalog(tenantId);
    return {
      tenantId,
      totalReports: catalog.length,
      howToDownload: {
        viaMcp: "Chame `export_system_report` com `reportId` + filtros para receber KPIs e um link direto de download (válido por 15 min).",
        viaRestApiV1:
          "GET /api/v1/reports/{reportId}/download?format=xlsx&dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD com header `Authorization: Bearer <API_KEY>` (baixa o arquivo pronto em 1 única requisição).",
      },
      reports: catalog.map((r) => ({
        id: r.id,
        title: r.title,
        shortTitle: r.shortTitle,
        badge: r.badge,
        description: r.description,
        supportedFormats: r.supportedFormats,
      })),
    };
  }

  if (toolName === "export_system_report") {
    const rawReportId = String(args.reportId || "").trim();
    if (!isValidSystemReportId(rawReportId)) {
      throw new Error(
        `reportId inválido: "${rawReportId}". Use list_system_reports para listar os 8 IDs válidos.`,
      );
    }

    const rawFmt = String(args.format || "xlsx").trim().toLowerCase();
    const format: CrmReportExportFormat =
      rawFmt === "csv" || rawFmt === "json" || rawFmt === "xlsx" ? rawFmt : "xlsx";

    const filterKeys = [
      "dateFrom",
      "dateTo",
      "opDays",
      "transferScope",
      "sectorKey",
      "operatorId",
      "pipelineId",
      "channel",
      "source",
      "campaign",
      "minStalledDays",
      "search",
    ];
    const rawFilters: Record<string, unknown> = {};
    for (const k of filterKeys) {
      if (args[k] !== undefined && args[k] !== null && args[k] !== "") {
        rawFilters[k] = args[k];
      }
    }

    const prepared = await prepareMcpSystemReportExport({
      reportId: rawReportId,
      tenantId,
      format,
      rawFilters,
      actorName,
      request,
    });

    return {
      ok: true,
      reportId: prepared.reportId,
      reportTitle: prepared.reportTitle,
      tenantId: prepared.tenantId,
      format: prepared.format,
      periodLabel: prepared.periodLabel,
      totalRows: prepared.totalRows,
      xlsxAllowed: prepared.xlsxAllowed,
      kpis: prepared.kpis,
      downloadUrl: prepared.downloadUrl,
      downloadUrlExpiresAt: prepared.expiresAtIso,
      downloadUrlValidMinutes: Math.round(prepared.expiresInSeconds / 60),
      directRestApiUrl: prepared.directApiEndpoint,
      note: "Clique diretamente em `downloadUrl` (ou use `curl -L -o relatorio.xlsx \"<downloadUrl>\"`) para baixar o arquivo pronto sem precisar de login ou header extra. O link expira automaticamente em 15 minutos e está travado no tenant autorizado.",
    };
  }

  throw new Error(`Ferramenta de relatório desconhecida: ${toolName}`);
}
