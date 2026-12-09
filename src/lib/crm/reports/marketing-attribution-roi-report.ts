import type postgres from "postgres";
import { client as defaultSqlClient } from "../../../db";
import { getAiPersona } from "../../ai-persona";
import {
  extractDealCwrProjection,
  type DealFieldDefLite,
} from "../../marketing/crm-reporting-service";
import { normalizeRodizioPolicyText } from "../../valentina/rodizio-transfer-policy";
import { formatDealStatusLabel } from "../deals-report-service";
import { formatUtcIsoToBrtParts, type ReportSqlClient } from "../reports-service";
import {
  formatPhoneBrReadable,
  resolveReportPublicOrigin,
  resolveReportTimeWindow,
} from "../rodizio-transfers-report-service";
import {
  buildExecutiveWorkbookBuffer,
  EXECUTIVE_REPORT_XLSX_MAX_ROWS,
  executiveReportFilterSchema,
  formatBrlCurrency,
  generateCsvStringFromTabular,
  parseTimestampSafeMs,
  toPgNaiveUtcTimestampString,
  type BadgeTone,
  type ExecutiveReportFilters,
  type ExecutiveReportPreviewResult,
} from "../excel-report-kit";

// ═══════════════════════════════════════════════════════════════════════════
// 📣 RELATÓRIO #4 — ATRIBUIÇÃO DE MARKETING & ROI POR FONTE / CAMPANHA
// Funil ponta a ponta por Fonte × Campanha × UTM: Cards, Semi×Personnalité,
// Propostas, Ganhos (R$), Perdidos (R$), Ticket Médio e Auditorias MKT.
// ═══════════════════════════════════════════════════════════════════════════

type SqlRow = postgres.Row;

export interface MarketingDealRow {
  dealId: string;
  createdAtBrt: string;
  title: string;
  clientName: string;
  phone: string;
  companyName: string;
  source: string;
  campaign: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  pipelineName: string;
  stageName: string;
  status: string;
  statusLabel: string;
  value: number;
  machineLine: string;
  machineOfInterest: string;
  proposalsCount: number;
  operatorName: string;
  lossReason: string;
  dealUrl: string;
  conversationUrl: string;
}

export interface MarketingCampaignAggRow {
  source: string;
  campaign: string;
  totalDeals: number;
  semiCount: number;
  personnaliteCount: number;
  withProposalCount: number;
  openCount: number;
  openValue: number;
  wonCount: number;
  wonValue: number;
  lostCount: number;
  lostValue: number;
  conversionPct: number;
  avgWonTicket: number;
  topMachine: string;
}

export interface MarketingSourceAggRow {
  source: string;
  totalDeals: number;
  semiCount: number;
  personnaliteCount: number;
  wonCount: number;
  wonValue: number;
  openValue: number;
  lostCount: number;
  conversionPct: number;
  avgWonTicket: number;
}

export interface MarketingAttributionAuditSummaryRow {
  status: string;
  direction: string;
  count: number;
}

export interface MarketingAttributionRoiDataset {
  tenantId: string;
  companyName: string;
  aiPersonaName: string;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  generatedAtIso: string;
  generatedAtBrt: string;
  summary: {
    totalDeals: number;
    openCount: number;
    openValue: number;
    wonCount: number;
    wonValue: number;
    lostCount: number;
    lostValue: number;
    conversionPct: number;
    avgWonTicket: number;
    semiCount: number;
    personnaliteCount: number;
    withProposalCount: number;
    distinctSources: number;
    distinctCampaigns: number;
    attributionAuditsTotal: number;
    attributionAutoMerged: number;
  };
  bySource: MarketingSourceAggRow[];
  byCampaign: MarketingCampaignAggRow[];
  byAttributionAudit: MarketingAttributionAuditSummaryRow[];
  deals: MarketingDealRow[];
  availablePipelines: Array<{ id: string; name: string }>;
  availableSources: string[];
  availableCampaigns: string[];
}

function dealStatusBadge(status: string): BadgeTone {
  switch (status) {
    case "won":
      return "success";
    case "lost":
      return "danger";
    case "paused":
      return "warning";
    default:
      return "info";
  }
}

export async function buildMarketingAttributionRoiDataset(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<MarketingAttributionRoiDataset> {
  const sql = options.sql ?? defaultSqlClient;
  const now = options.now ?? new Date();
  const filters = executiveReportFilterSchema.parse(rawFilters || {});
  const persona = getAiPersona(tenantId);
  const timeWindow = resolveReportTimeWindow(filters, now);
  const startTs = timeWindow.startDate
    ? toPgNaiveUtcTimestampString(timeWindow.startDate.toISOString())
    : null;
  const endTs = timeWindow.endDate
    ? toPgNaiveUtcTimestampString(timeWindow.endDate.toISOString())
    : null;

  const [dealRows, fieldDefRows, proposalRows, auditRows, pipeRows, rdSyncRows] = await Promise.all([
    sql`
      SELECT
        d.id,
        d.title,
        d.status,
        d.value,
        d.source,
        d.campaign,
        d.utm_source,
        d.utm_medium,
        d.utm_campaign,
        d.loss_reason,
        d.custom_fields,
        d.pipeline_id,
        d.operator_id,
        d.created_at,
        p.name AS pipeline_name,
        st.name AS stage_name,
        op.name AS operator_name,
        acc.name AS account_name,
        prim_ct.contact_name,
        prim_ct.contact_phone,
        conv_link.conversation_id
      FROM crm_deals d
      LEFT JOIN crm_pipelines p ON p.tenant_id = d.tenant_id AND p.id = d.pipeline_id
      LEFT JOIN crm_stages st ON st.tenant_id = d.tenant_id AND st.id = d.stage_id
      LEFT JOIN operators op ON op.tenant_id = d.tenant_id AND op.id = d.operator_id
      LEFT JOIN crm_accounts acc ON acc.tenant_id = d.tenant_id AND acc.id = d.account_id
      LEFT JOIN LATERAL (
        SELECT ct.name AS contact_name, ct.phone AS contact_phone
        FROM crm_deal_contacts dc
        INNER JOIN contacts ct ON ct.tenant_id = dc.tenant_id AND ct.id = dc.contact_id
        WHERE dc.tenant_id = d.tenant_id AND dc.deal_id = d.id
        ORDER BY dc.is_primary DESC, dc.created_at ASC
        LIMIT 1
      ) prim_ct ON true
      LEFT JOIN LATERAL (
        SELECT cd.conversation_id
        FROM crm_conversation_deals cd
        WHERE cd.tenant_id = d.tenant_id AND cd.deal_id = d.id AND cd.is_active = true
        ORDER BY cd.created_at DESC
        LIMIT 1
      ) conv_link ON true
      WHERE d.tenant_id = ${tenantId}
        AND (${filters.includeTestContacts}::boolean = true OR d.is_test = false)
        AND (${startTs}::text IS NULL OR d.created_at >= ${startTs}::timestamp)
        AND (${endTs}::text IS NULL OR d.created_at <= ${endTs}::timestamp)
        AND (${filters.pipelineId || null}::text IS NULL OR d.pipeline_id = ${filters.pipelineId || null}::text)
        AND (${filters.operatorId || null}::text IS NULL OR d.operator_id = ${filters.operatorId || null}::text)
      ORDER BY d.created_at DESC
      LIMIT 20000
    `,
    sql`
      SELECT id, name, options
      FROM crm_custom_field_definitions
      WHERE tenant_id = ${tenantId} AND entity_type = 'deal'
    `,
    sql`
      SELECT deal_id, COUNT(*)::int AS cnt
      FROM crm_proposals
      WHERE tenant_id = ${tenantId}
      GROUP BY deal_id
    `,
    sql`
      SELECT status, direction, COUNT(*)::int AS cnt
      FROM marketing_attribution_audits
      WHERE tenant_id = ${tenantId}
        AND (${startTs}::text IS NULL OR created_at >= ${startTs}::timestamp)
        AND (${endTs}::text IS NULL OR created_at <= ${endTs}::timestamp)
      GROUP BY status, direction
      ORDER BY cnt DESC
    `,
    sql`SELECT id, name FROM crm_pipelines WHERE tenant_id = ${tenantId} ORDER BY order_index ASC`,
    sql`SELECT public_base_url FROM rd_marketing_sync_settings WHERE tenant_id = ${tenantId} LIMIT 1`,
  ]);

  const fieldDefs: DealFieldDefLite[] = fieldDefRows.map((r) => ({
    id: String(r.id),
    name: String(r.name || ""),
    options: Array.isArray(r.options)
      ? (r.options as Array<{ id?: string; label?: string; value?: string }>)
      : [],
  }));

  const proposalsByDeal = new Map<string, number>();
  for (const r of proposalRows) {
    proposalsByDeal.set(String(r.deal_id), Number(r.cnt ?? 0));
  }

  const appOrigin = resolveReportPublicOrigin(
    options.request,
    rdSyncRows[0]?.public_base_url ? String(rdSyncRows[0].public_base_url) : null,
  );

  const filterSourceNorm = normalizeRodizioPolicyText(filters.source);
  const filterCampaignNorm = normalizeRodizioPolicyText(filters.campaign);
  const searchNorm = normalizeRodizioPolicyText(filters.search);

  const sourcesSet = new Set<string>();
  const campaignsSet = new Set<string>();
  const deals: MarketingDealRow[] = [];

  for (const r of dealRows) {
    const dealId = String(r.id);
    const source =
      String(r.source || "").trim() ||
      String(r.utm_source || "").trim() ||
      "Não informada";
    const campaign =
      String(r.campaign || "").trim() ||
      String(r.utm_campaign || "").trim() ||
      "Sem campanha";

    if (source !== "Não informada") sourcesSet.add(source);
    if (campaign !== "Sem campanha") campaignsSet.add(campaign);

    if (filterSourceNorm && normalizeRodizioPolicyText(source) !== filterSourceNorm) continue;
    if (filterCampaignNorm && normalizeRodizioPolicyText(campaign) !== filterCampaignNorm) continue;

    const cwr = extractDealCwrProjection(
      (r.custom_fields as Record<string, unknown>) || {},
      fieldDefs,
    );
    const createdMs = parseTimestampSafeMs(r.created_at) ?? now.getTime();
    const createdAtBrt = formatUtcIsoToBrtParts(new Date(createdMs).toISOString()).full;
    const status = String(r.status || "open");
    const value = Number(r.value ?? 0);
    const safeValue = Number.isFinite(value) ? value : 0;

    const convId = r.conversation_id ? String(r.conversation_id) : "";
    const dealUrl = appOrigin
      ? `${appOrigin}/crm/deals/${encodeURIComponent(dealId)}`
      : `/crm/deals/${encodeURIComponent(dealId)}`;
    const conversationUrl = convId
      ? appOrigin
        ? `${appOrigin}/chat/${encodeURIComponent(convId)}`
        : `/chat/${encodeURIComponent(convId)}`
      : "";

    const rowObj: MarketingDealRow = {
      dealId,
      createdAtBrt,
      title: String(r.title || "Negociação"),
      clientName: String(r.contact_name || r.title || "Cliente"),
      phone: formatPhoneBrReadable(r.contact_phone ? String(r.contact_phone) : ""),
      companyName: String(r.account_name || ""),
      source,
      campaign,
      utmSource: String(r.utm_source || ""),
      utmMedium: String(r.utm_medium || ""),
      utmCampaign: String(r.utm_campaign || ""),
      pipelineName: String(r.pipeline_name || "—"),
      stageName: String(r.stage_name || "—"),
      status,
      statusLabel: formatDealStatusLabel(status),
      value: safeValue,
      machineLine: String(cwr.machine_line || ""),
      machineOfInterest: String(cwr.machine_of_interest || ""),
      proposalsCount: proposalsByDeal.get(dealId) ?? 0,
      operatorName: String(r.operator_name || "Sem responsável"),
      lossReason: String(r.loss_reason || ""),
      dealUrl,
      conversationUrl,
    };

    if (searchNorm) {
      const hay = normalizeRodizioPolicyText(
        [
          rowObj.title,
          rowObj.clientName,
          rowObj.companyName,
          rowObj.source,
          rowObj.campaign,
          rowObj.utmCampaign,
          rowObj.machineOfInterest,
          rowObj.operatorName,
        ].join(" "),
      );
      if (!hay.includes(searchNorm)) continue;
    }

    deals.push(rowObj);
  }

  // Agregações por Fonte e por Fonte × Campanha
  const sourceAgg = new Map<
    string,
    {
      total: number;
      semi: number;
      pers: number;
      won: number;
      wonVal: number;
      openVal: number;
      lost: number;
    }
  >();
  const campAgg = new Map<
    string,
    {
      source: string;
      campaign: string;
      total: number;
      semi: number;
      pers: number;
      withProp: number;
      open: number;
      openVal: number;
      won: number;
      wonVal: number;
      lost: number;
      lostVal: number;
      machines: Map<string, number>;
    }
  >();

  let openCount = 0;
  let openValue = 0;
  let wonCount = 0;
  let wonValue = 0;
  let lostCount = 0;
  let lostValue = 0;
  let semiCount = 0;
  let personnaliteCount = 0;
  let withProposalCount = 0;

  for (const d of deals) {
    const lineNorm = normalizeRodizioPolicyText(d.machineLine);
    const isSemi = lineNorm.includes("semi");
    const isPers = lineNorm.includes("personnalite") || lineNorm.includes("personalite");
    if (isSemi) semiCount += 1;
    if (isPers) personnaliteCount += 1;
    if (d.proposalsCount > 0) withProposalCount += 1;

    if (d.status === "won") {
      wonCount += 1;
      wonValue += d.value;
    } else if (d.status === "lost") {
      lostCount += 1;
      lostValue += d.value;
    } else {
      openCount += 1;
      openValue += d.value;
    }

    const sEntry = sourceAgg.get(d.source) ?? {
      total: 0,
      semi: 0,
      pers: 0,
      won: 0,
      wonVal: 0,
      openVal: 0,
      lost: 0,
    };
    sEntry.total += 1;
    if (isSemi) sEntry.semi += 1;
    if (isPers) sEntry.pers += 1;
    if (d.status === "won") {
      sEntry.won += 1;
      sEntry.wonVal += d.value;
    } else if (d.status === "lost") {
      sEntry.lost += 1;
    } else {
      sEntry.openVal += d.value;
    }
    sourceAgg.set(d.source, sEntry);

    const ck = `${d.source}|||${d.campaign}`;
    const cEntry = campAgg.get(ck) ?? {
      source: d.source,
      campaign: d.campaign,
      total: 0,
      semi: 0,
      pers: 0,
      withProp: 0,
      open: 0,
      openVal: 0,
      won: 0,
      wonVal: 0,
      lost: 0,
      lostVal: 0,
      machines: new Map<string, number>(),
    };
    cEntry.total += 1;
    if (isSemi) cEntry.semi += 1;
    if (isPers) cEntry.pers += 1;
    if (d.proposalsCount > 0) cEntry.withProp += 1;
    if (d.status === "won") {
      cEntry.won += 1;
      cEntry.wonVal += d.value;
    } else if (d.status === "lost") {
      cEntry.lost += 1;
      cEntry.lostVal += d.value;
    } else {
      cEntry.open += 1;
      cEntry.openVal += d.value;
    }
    if (d.machineOfInterest) {
      cEntry.machines.set(d.machineOfInterest, (cEntry.machines.get(d.machineOfInterest) ?? 0) + 1);
    }
    campAgg.set(ck, cEntry);
  }

  const bySource: MarketingSourceAggRow[] = Array.from(sourceAgg.entries())
    .map(([source, v]) => ({
      source,
      totalDeals: v.total,
      semiCount: v.semi,
      personnaliteCount: v.pers,
      wonCount: v.won,
      wonValue: v.wonVal,
      openValue: v.openVal,
      lostCount: v.lost,
      conversionPct: v.total > 0 ? Number(((v.won / v.total) * 100).toFixed(1)) : 0,
      avgWonTicket: v.won > 0 ? Number((v.wonVal / v.won).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.wonValue - a.wonValue || b.totalDeals - a.totalDeals);

  const byCampaign: MarketingCampaignAggRow[] = Array.from(campAgg.values())
    .map((c) => {
      let topMachine = "—";
      let topCnt = 0;
      for (const [m, cnt] of c.machines.entries()) {
        if (cnt > topCnt) {
          topCnt = cnt;
          topMachine = m;
        }
      }
      return {
        source: c.source,
        campaign: c.campaign,
        totalDeals: c.total,
        semiCount: c.semi,
        personnaliteCount: c.pers,
        withProposalCount: c.withProp,
        openCount: c.open,
        openValue: c.openVal,
        wonCount: c.won,
        wonValue: c.wonVal,
        lostCount: c.lost,
        lostValue: c.lostVal,
        conversionPct: c.total > 0 ? Number(((c.won / c.total) * 100).toFixed(1)) : 0,
        avgWonTicket: c.won > 0 ? Number((c.wonVal / c.won).toFixed(2)) : 0,
        topMachine,
      };
    })
    .sort((a, b) => b.wonValue - a.wonValue || b.totalDeals - a.totalDeals);

  const byAttributionAudit: MarketingAttributionAuditSummaryRow[] = auditRows.map((r) => ({
    status: String(r.status || ""),
    direction: String(r.direction || ""),
    count: Number(r.cnt ?? 0),
  }));
  const attributionAuditsTotal = byAttributionAudit.reduce((s, r) => s + r.count, 0);
  const attributionAutoMerged = byAttributionAudit
    .filter((r) => r.status === "auto_merged" || r.status === "approved")
    .reduce((s, r) => s + r.count, 0);

  return {
    tenantId,
    companyName: persona.companyName,
    aiPersonaName: persona.name,
    periodLabel: timeWindow.periodLabel,
    dateFrom: timeWindow.dateFromYmd,
    dateTo: timeWindow.dateToYmd,
    generatedAtIso: now.toISOString(),
    generatedAtBrt: formatUtcIsoToBrtParts(now.toISOString()).full,
    summary: {
      totalDeals: deals.length,
      openCount,
      openValue,
      wonCount,
      wonValue,
      lostCount,
      lostValue,
      conversionPct: deals.length > 0 ? Number(((wonCount / deals.length) * 100).toFixed(1)) : 0,
      avgWonTicket: wonCount > 0 ? Number((wonValue / wonCount).toFixed(2)) : 0,
      semiCount,
      personnaliteCount,
      withProposalCount,
      distinctSources: bySource.length,
      distinctCampaigns: byCampaign.length,
      attributionAuditsTotal,
      attributionAutoMerged,
    },
    bySource,
    byCampaign,
    byAttributionAudit,
    deals,
    availablePipelines: pipeRows.map((p) => ({ id: String(p.id), name: String(p.name) })),
    availableSources: Array.from(sourcesSet).sort((a, b) => a.localeCompare(b, "pt-BR")),
    availableCampaigns: Array.from(campaignsSet).sort((a, b) => a.localeCompare(b, "pt-BR")),
  };
}

export async function previewMarketingAttributionRoiReport(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<ExecutiveReportPreviewResult> {
  const ds = await buildMarketingAttributionRoiDataset(tenantId, rawFilters, options);
  const sample = ds.deals.slice(0, 25);

  return {
    reportId: "marketing_attribution_roi",
    tenantId: ds.tenantId,
    aiPersonaName: ds.aiPersonaName,
    periodLabel: ds.periodLabel,
    dateFrom: ds.dateFrom,
    dateTo: ds.dateTo,
    totalRows: ds.summary.totalDeals,
    xlsxAllowed: ds.summary.totalDeals <= EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    xlsxMaxRows: EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    kpis: [
      {
        id: "deals",
        label: "Leads / Cards Criados",
        value: ds.summary.totalDeals.toLocaleString("pt-BR"),
        sublabel: `${ds.summary.distinctSources} fontes · ${ds.summary.distinctCampaigns} campanhas`,
      },
      {
        id: "won",
        label: "Receita Ganha",
        value: formatBrlCurrency(ds.summary.wonValue),
        sublabel: `${ds.summary.wonCount} venda(s) · Conv. ${ds.summary.conversionPct}%`,
        highlight: true,
      },
      {
        id: "pipeline",
        label: "Pipeline Aberto",
        value: formatBrlCurrency(ds.summary.openValue),
        sublabel: `${ds.summary.openCount} em andamento · ${ds.summary.withProposalCount} c/ proposta`,
      },
      {
        id: "lines",
        label: "Semi × Personnalité",
        value: `${ds.summary.semiCount} / ${ds.summary.personnaliteCount}`,
        sublabel: `Ticket médio: ${formatBrlCurrency(ds.summary.avgWonTicket)}`,
      },
      {
        id: "audits",
        label: "Matches MKT (RD×WA)",
        value: ds.summary.attributionAuditsTotal.toLocaleString("pt-BR"),
        sublabel: `${ds.summary.attributionAutoMerged} fundidos/aprovados`,
      },
    ],
    rankingTitle: `Desempenho por Fonte × Campanha (Top ${Math.min(30, ds.byCampaign.length)})`,
    rankingColumns: [
      { key: "source", label: "Fonte", bold: true },
      { key: "campaign", label: "Campanha" },
      { key: "total", label: "Leads", align: "center", mono: true, bold: true },
      { key: "semiPers", label: "Semi / Pers.", align: "center", mono: true },
      { key: "won", label: "Ganhos", align: "center", mono: true },
      { key: "wonVal", label: "Receita Ganha", align: "right", mono: true, bold: true },
      { key: "conv", label: "Conv. %", align: "center", mono: true },
      { key: "topMachine", label: "Máquina Líder" },
    ],
    rankingRows: ds.byCampaign.slice(0, 30).map((c) => ({
      source: c.source,
      campaign: c.campaign,
      total: c.totalDeals,
      semiPers: `${c.semiCount} / ${c.personnaliteCount}`,
      won: c.wonCount,
      wonVal: formatBrlCurrency(c.wonValue),
      conv: `${c.conversionPct}%`,
      topMachine: c.topMachine,
    })),
    sampleTitle: `Amostra de Leads & Atribuição (${sample.length} de ${ds.deals.length})`,
    sampleColumns: [
      { key: "created", label: "Criado em", mono: true },
      { key: "client", label: "Cliente / Empresa", bold: true },
      { key: "sourceCamp", label: "Fonte / Campanha" },
      { key: "machine", label: "Linha / Máquina" },
      { key: "status", label: "Status", isBadge: true },
      { key: "value", label: "Valor", align: "right", mono: true },
    ],
    sampleRows: sample.map((d) => ({
      id: d.dealId,
      cells: {
        created: d.createdAtBrt,
        client: d.companyName ? `${d.clientName} · ${d.companyName}` : d.clientName,
        sourceCamp: `${d.source} · ${d.campaign}`,
        machine: d.machineOfInterest
          ? `${d.machineLine ? `[${d.machineLine}] ` : ""}${d.machineOfInterest}`
          : d.machineLine || "—",
        status: d.statusLabel,
        value: formatBrlCurrency(d.value),
      },
      links: [
        { label: "Card", url: d.dealUrl, kind: "deal" as const },
        ...(d.conversationUrl ? [{ label: "Chat", url: d.conversationUrl, kind: "chat" as const }] : []),
      ],
    })),
    availableSectors: [],
    availableOperators: [],
    availablePipelines: ds.availablePipelines,
    availableSources: ds.availableSources,
    availableCampaigns: ds.availableCampaigns,
  };
}

export async function generateMarketingAttributionRoiXlsxBuffer(
  ds: MarketingAttributionRoiDataset,
  generatedByName: string,
): Promise<Buffer> {
  const campStartRow = 5;
  const campEndRow = Math.max(campStartRow, campStartRow + ds.byCampaign.length - 1);

  return buildExecutiveWorkbookBuffer({
    creator: `${ds.companyName} — ${ds.aiPersonaName}`,
    sheets: [
      {
        name: "Resumo Executivo",
        tabColorArgb: "FF2563EB",
        bannerTitle: `ATRIBUIÇÃO DE MARKETING & ROI POR FONTE / CAMPANHA — ${ds.companyName.toUpperCase()}`,
        bannerSubtitle: `Período de criação dos cards: ${ds.periodLabel} • Gerado em ${ds.generatedAtBrt} BRT por ${generatedByName}`,
        guideText:
          "Como ler este relatório: cruza cada negociação criada no período com sua Fonte, Campanha, UTMs, classificação Semi × Personnalité, propostas emitidas e receita ganha/perdida. Ideal para avaliar qualidade de mídia e retorno real por canal.",
        kpis: [
          { label: "Leads / Cards", value: ds.summary.totalDeals, sublabel: `${ds.summary.distinctSources} fontes`, numFmt: "#,##0", accentArgb: "FF1E3A8A" },
          { label: "Receita Ganha", value: ds.summary.wonValue, sublabel: `${ds.summary.wonCount} vendas`, numFmt: "R$ #,##0.00", accentArgb: "FF059669" },
          { label: "Pipeline Aberto", value: ds.summary.openValue, sublabel: `${ds.summary.openCount} abertos`, numFmt: "R$ #,##0.00", accentArgb: "FF2563EB" },
          { label: "Conversão Geral", value: `${ds.summary.conversionPct}%`, sublabel: `Ticket: ${formatBrlCurrency(ds.summary.avgWonTicket)}`, accentArgb: "FF7C3AED" },
          { label: "Semi / Personnalité", value: `${ds.summary.semiCount} / ${ds.summary.personnaliteCount}`, sublabel: `${ds.summary.withProposalCount} com proposta`, accentArgb: "FFDB2777" },
          { label: "Matches MKT RD×WA", value: ds.summary.attributionAuditsTotal, sublabel: `${ds.summary.attributionAutoMerged} fundidos`, numFmt: "#,##0", accentArgb: "FFD97706" },
        ],
        sections: [
          {
            title: "1. PERFORMANCE CONSOLIDADA POR FONTE DE AQUISIÇÃO",
            columns: [
              { header: "Fonte", width: 32, bold: true },
              { header: "Leads / Cards", width: 14, align: "center", numFmt: "#,##0", bold: true },
              { header: "Semi", width: 11, align: "center", numFmt: "#,##0" },
              { header: "Personnalité", width: 13, align: "center", numFmt: "#,##0" },
              { header: "Ganhos", width: 11, align: "center", numFmt: "#,##0" },
              { header: "Perdidos", width: 11, align: "center", numFmt: "#,##0" },
              { header: "Conversão %", width: 13, align: "center", numFmt: "0.0%" },
              { header: "Receita Ganha", width: 18, align: "right", numFmt: "R$ #,##0.00", bold: true },
              { header: "Pipeline Aberto", width: 18, align: "right", numFmt: "R$ #,##0.00" },
              { header: "Ticket Médio Ganho", width: 18, align: "right", numFmt: "R$ #,##0.00" },
            ],
            rows: ds.bySource.map((s) => [
              s.source,
              s.totalDeals,
              s.semiCount,
              s.personnaliteCount,
              s.wonCount,
              s.lostCount,
              s.conversionPct / 100,
              s.wonValue,
              s.openValue,
              s.avgWonTicket,
            ]),
          },
        ],
      },
      {
        name: "Por Campanha & Fonte",
        tabColorArgb: "FF059669",
        bannerTitle: `FUNIL DETALHADO POR FONTE × CAMPANHA (${ds.byCampaign.length} combinações)`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Ordenado por receita ganha e volume de leads`,
        freezeRows: 4,
        freezeCols: 2,
        sections: [
          {
            headerBgArgb: "FF065F46",
            enableAutoFilter: true,
            columns: [
              { header: "Fonte", width: 28, bold: true },
              { header: "Campanha", width: 32, bold: true },
              { header: "Leads / Cards", width: 14, align: "center", numFmt: "#,##0", bold: true },
              { header: "Semi", width: 10, align: "center", numFmt: "#,##0" },
              { header: "Personnalité", width: 13, align: "center", numFmt: "#,##0" },
              { header: "C/ Proposta", width: 12, align: "center", numFmt: "#,##0" },
              { header: "Abertos", width: 10, align: "center", numFmt: "#,##0" },
              { header: "Ganhos", width: 10, align: "center", numFmt: "#,##0" },
              { header: "Perdidos", width: 10, align: "center", numFmt: "#,##0" },
              { header: "Conv. %", width: 11, align: "center", numFmt: "0.0%" },
              { header: "Receita Ganha", width: 18, align: "right", numFmt: "R$ #,##0.00", bold: true },
              { header: "Pipeline Aberto", width: 18, align: "right", numFmt: "R$ #,##0.00" },
              { header: "Ticket Médio", width: 16, align: "right", numFmt: "R$ #,##0.00" },
              { header: "Máquina Mais Pedida", width: 32, wrapText: true },
            ],
            rows: ds.byCampaign.map((c) => [
              c.source,
              c.campaign,
              c.totalDeals,
              c.semiCount,
              c.personnaliteCount,
              c.withProposalCount,
              c.openCount,
              c.wonCount,
              c.lostCount,
              c.conversionPct / 100,
              c.wonValue,
              c.openValue,
              c.avgWonTicket,
              c.topMachine,
            ]),
            totalRow:
              ds.byCampaign.length > 0
                ? [
                    "TOTAL GERAL",
                    `${ds.byCampaign.length} campanha(s)`,
                    { formula: `SUM(C${campStartRow}:C${campEndRow})` },
                    { formula: `SUM(D${campStartRow}:D${campEndRow})` },
                    { formula: `SUM(E${campStartRow}:E${campEndRow})` },
                    { formula: `SUM(F${campStartRow}:F${campEndRow})` },
                    { formula: `SUM(G${campStartRow}:G${campEndRow})` },
                    { formula: `SUM(H${campStartRow}:H${campEndRow})` },
                    { formula: `SUM(I${campStartRow}:I${campEndRow})` },
                    ds.summary.conversionPct / 100,
                    { formula: `SUM(K${campStartRow}:K${campEndRow})` },
                    { formula: `SUM(L${campStartRow}:L${campEndRow})` },
                    ds.summary.avgWonTicket,
                    "—",
                  ]
                : undefined,
          },
        ],
      },
      {
        name: "Base de Leads & Atribuição",
        tabColorArgb: "FF7C3AED",
        bannerTitle: `BASE DE NEGOCIAÇÕES COM ATRIBUIÇÃO DE MARKETING (${ds.deals.length} cards)`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Fonte, Campanha, UTMs, Linha CWR, Máquina e Links Clicáveis`,
        freezeRows: 4,
        freezeCols: 3,
        sections: [
          {
            enableAutoFilter: true,
            columns: [
              { header: "Criado em (BRT)", width: 19, align: "center" },
              { header: "Cliente", width: 24, bold: true },
              { header: "Empresa", width: 26, wrapText: true },
              { header: "Telefone", width: 19 },
              { header: "Fonte", width: 26 },
              { header: "Campanha", width: 28 },
              { header: "UTM Source", width: 18 },
              { header: "UTM Medium", width: 18 },
              { header: "UTM Campaign", width: 24 },
              { header: "Linha", width: 14, align: "center" },
              { header: "Máquina de Interesse", width: 32, wrapText: true },
              { header: "Funil CRM", width: 20 },
              { header: "Etapa CRM", width: 20 },
              { header: "Status", width: 15, align: "center" },
              { header: "Valor (R$)", width: 16, align: "right", numFmt: "R$ #,##0.00" },
              { header: "Propostas", width: 11, align: "center", numFmt: "#,##0" },
              { header: "Responsável", width: 22 },
              { header: "Motivo Perda", width: 24 },
              { header: "Link do Card", width: 40 },
              { header: "Link da Conversa", width: 40 },
            ],
            rows: ds.deals.map((d) => [
              d.createdAtBrt,
              d.clientName,
              d.companyName || "—",
              d.phone,
              d.source,
              d.campaign,
              d.utmSource || "—",
              d.utmMedium || "—",
              d.utmCampaign || "—",
              d.machineLine || "—",
              d.machineOfInterest || "—",
              d.pipelineName,
              d.stageName,
              { value: d.statusLabel, badge: dealStatusBadge(d.status) },
              d.value,
              d.proposalsCount,
              d.operatorName,
              d.lossReason || "—",
              { text: d.dealUrl, hyperlink: d.dealUrl, tooltip: "Abrir Card CRM" },
              d.conversationUrl
                ? { text: d.conversationUrl, hyperlink: d.conversationUrl, tooltip: "Abrir Conversa" }
                : "—",
            ]),
          },
        ],
      },
      {
        name: "Auditoria MKT & Duplicidades",
        tabColorArgb: "FFD97706",
        bannerTitle: `AUDITORIA DE ATRIBUIÇÃO RD × WHATSAPP — ${ds.periodLabel}`,
        bannerSubtitle: `Resumo de matches automáticos, deduplicações e regras De-Para no período`,
        sections: [
          {
            headerBgArgb: "FF92400E",
            emptyMessage: "Nenhuma auditoria de atribuição RD × WhatsApp registrada neste período.",
            columns: [
              { header: "Status da Auditoria", width: 30, bold: true },
              { header: "Direção / Origem", width: 24 },
              { header: "Quantidade", width: 16, align: "center", numFmt: "#,##0", bold: true },
            ],
            rows: ds.byAttributionAudit.map((a) => [a.status, a.direction, a.count]),
          },
        ],
      },
    ],
  });
}

export function generateMarketingAttributionRoiCsvString(
  ds: MarketingAttributionRoiDataset,
): string {
  return generateCsvStringFromTabular(
    [
      "Criado em (BRT)",
      "Cliente",
      "Empresa",
      "Telefone",
      "Fonte",
      "Campanha",
      "UTM Source",
      "UTM Medium",
      "UTM Campaign",
      "Linha",
      "Máquina de Interesse",
      "Funil CRM",
      "Etapa CRM",
      "Status",
      "Valor (R$)",
      "Propostas",
      "Responsável",
      "Motivo Perda",
      "Link do Card",
      "Link da Conversa",
    ],
    ds.deals.map((d) => [
      d.createdAtBrt,
      d.clientName,
      d.companyName,
      d.phone,
      d.source,
      d.campaign,
      d.utmSource,
      d.utmMedium,
      d.utmCampaign,
      d.machineLine,
      d.machineOfInterest,
      d.pipelineName,
      d.stageName,
      d.statusLabel,
      d.value,
      d.proposalsCount,
      d.operatorName,
      d.lossReason,
      d.dealUrl,
      d.conversationUrl,
    ]),
  );
}

export function generateMarketingAttributionRoiJsonString(
  ds: MarketingAttributionRoiDataset,
  generatedByName: string,
): string {
  return JSON.stringify(
    {
      report: "marketing_attribution_roi",
      generatedBy: generatedByName,
      ...ds,
    },
    null,
    2,
  );
}
