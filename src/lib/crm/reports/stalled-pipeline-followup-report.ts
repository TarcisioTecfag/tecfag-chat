import type postgres from "postgres";
import { client as defaultSqlClient } from "../../../db";
import { getAiPersona } from "../../ai-persona";
import { normalizeRodizioPolicyText } from "../../valentina/rodizio-transfer-policy";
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
// 🧊 RELATÓRIO #6 — CARTEIRA PARADA & DISCIPLINA DE FOLLOW-UP ("CEMITÉRIO")
// Mede cards abertos esfriando/parados, valor em risco, cards sem próxima
// tarefa agendada, tarefas atrasadas e concluídas por vendedor e etapa.
// ═══════════════════════════════════════════════════════════════════════════

type SqlRow = postgres.Row;

export type AgingBandKey = "0_3d" | "4_7d" | "8_15d" | "16_30d" | "gt_30d";

export interface StalledDealRow {
  dealId: string;
  title: string;
  clientName: string;
  phone: string;
  companyName: string;
  pipelineId: string;
  pipelineName: string;
  stageName: string;
  coolingDaysLimit: number;
  operatorId: string;
  operatorName: string;
  sectorName: string;
  value: number;
  source: string;
  campaign: string;
  createdAtBrt: string;
  lastActivityAtBrt: string;
  daysStalled: number;
  agingBand: AgingBandKey;
  agingBandLabel: string;
  isStalled: boolean;
  pendingTasksCount: number;
  overdueTasksCount: number;
  nextTaskDueBrt: string;
  hasFutureTask: boolean;
  dealUrl: string;
  conversationUrl: string;
}

export interface OverdueTaskRow {
  taskId: string;
  origin: "crm_activity" | "rd_task";
  title: string;
  type: string;
  dueDateBrt: string;
  daysOverdue: number;
  operatorName: string;
  dealId: string;
  dealTitle: string;
  clientName: string;
  dealUrl: string;
}

export interface StalledOperatorHealthRow {
  operatorId: string;
  operatorName: string;
  sectorName: string;
  openDealsCount: number;
  openValue: number;
  stalledDealsCount: number;
  stalledPct: number;
  stalledValue: number;
  noFutureTaskCount: number;
  overdueTasksCount: number;
  completedTasksInPeriod: number;
  avgDaysStalled: number;
}

export interface StalledStageBottleneckRow {
  pipelineName: string;
  stageName: string;
  openDealsCount: number;
  stalledDealsCount: number;
  stalledValue: number;
  noFutureTaskPct: number;
  avgDaysStalled: number;
}

export interface StalledPipelineFollowupDataset {
  tenantId: string;
  companyName: string;
  aiPersonaName: string;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  minStalledDays: number;
  generatedAtIso: string;
  generatedAtBrt: string;
  summary: {
    totalOpenDeals: number;
    totalOpenValue: number;
    stalledDealsCount: number;
    stalledPct: number;
    stalledValue: number;
    noFutureTaskCount: number;
    noFutureTaskPct: number;
    overdueTasksTotal: number;
    completedTasksInPeriod: number;
    avgDaysStalled: number;
  };
  byAgingBand: Array<{
    bandKey: AgingBandKey;
    label: string;
    dealsCount: number;
    value: number;
    sharePct: number;
  }>;
  byOperator: StalledOperatorHealthRow[];
  byStage: StalledStageBottleneckRow[];
  stalledDeals: StalledDealRow[];
  allOpenDeals: StalledDealRow[];
  overdueTasks: OverdueTaskRow[];
  availablePipelines: Array<{ id: string; name: string }>;
  availableOperators: Array<{ id: string; name: string }>;
}

function classifyAgingBand(days: number): { key: AgingBandKey; label: string; badge: BadgeTone } {
  if (days <= 3) return { key: "0_3d", label: "0–3 dias (Saudável)", badge: "success" };
  if (days <= 7) return { key: "4_7d", label: "4–7 dias (Atenção)", badge: "info" };
  if (days <= 15) return { key: "8_15d", label: "8–15 dias (Esfriando)", badge: "warning" };
  if (days <= 30) return { key: "16_30d", label: "16–30 dias (Parado)", badge: "danger" };
  return { key: "gt_30d", label: "> 30 dias (Crítico)", badge: "danger" };
}

export async function buildStalledPipelineFollowupDataset(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<StalledPipelineFollowupDataset> {
  const sql = options.sql ?? defaultSqlClient;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const filters = executiveReportFilterSchema.parse(rawFilters || {});
  const minStalledDays = filters.minStalledDays ?? 7;
  const persona = getAiPersona(tenantId);
  const timeWindow = resolveReportTimeWindow(filters, now);
  const startTs = timeWindow.startDate
    ? toPgNaiveUtcTimestampString(timeWindow.startDate.toISOString())
    : null;
  const endTs = timeWindow.endDate
    ? toPgNaiveUtcTimestampString(timeWindow.endDate.toISOString())
    : null;

  const [openDealRows, pendingActRows, completedActRows, opsRows, sectorRows, pipeRows, rdSyncRows] =
    await Promise.all([
      sql`
        SELECT
          d.id,
          d.title,
          d.value,
          d.source,
          d.campaign,
          d.pipeline_id,
          d.operator_id,
          d.created_at,
          d.last_activity_at,
          d.updated_at,
          p.name AS pipeline_name,
          COALESCE(ss.cooling_days, p.cooling_days, 10)::int AS cooling_days_limit,
          st.name AS stage_name,
          acc.name AS account_name,
          prim_ct.contact_name,
          prim_ct.contact_phone,
          conv_link.conversation_id,
          conv_link.last_message_time
        FROM crm_deals d
        LEFT JOIN crm_pipelines p ON p.tenant_id = d.tenant_id AND p.id = d.pipeline_id
        LEFT JOIN crm_stages st ON st.tenant_id = d.tenant_id AND st.id = d.stage_id
        LEFT JOIN crm_stage_settings ss ON ss.tenant_id = d.tenant_id AND ss.stage_id = d.stage_id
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
          SELECT cd.conversation_id, c.last_message_time
          FROM crm_conversation_deals cd
          LEFT JOIN conversations c ON c.tenant_id = cd.tenant_id AND c.id = cd.conversation_id
          WHERE cd.tenant_id = d.tenant_id AND cd.deal_id = d.id AND cd.is_active = true
          ORDER BY cd.created_at DESC
          LIMIT 1
        ) conv_link ON true
        WHERE d.tenant_id = ${tenantId}
          AND d.status = 'open'
          AND (${filters.includeTestContacts}::boolean = true OR d.is_test = false)
          AND (${filters.pipelineId || null}::text IS NULL OR d.pipeline_id = ${filters.pipelineId || null}::text)
          AND (${filters.operatorId || null}::text IS NULL OR d.operator_id = ${filters.operatorId || null}::text)
        ORDER BY d.last_activity_at ASC
        LIMIT 15000
      `,
      sql`
        SELECT
          a.id,
          a.deal_id,
          a.title,
          a.type,
          a.due_date,
          COALESCE(a.assigned_to_operator_id, a.operator_id) AS responsible_op_id
        FROM crm_deal_activities a
        WHERE a.tenant_id = ${tenantId}
          AND a.status = 'pending'
          AND a.type NOT IN ('note', 'system_event')
      `,
      sql`
        SELECT
          COALESCE(a.assigned_to_operator_id, a.operator_id) AS responsible_op_id,
          COUNT(*)::int AS cnt
        FROM crm_deal_activities a
        WHERE a.tenant_id = ${tenantId}
          AND a.status = 'completed'
          AND a.type NOT IN ('note', 'system_event')
          AND (${startTs}::text IS NULL OR COALESCE(a.completed_at, a.updated_at) >= ${startTs}::timestamp)
          AND (${endTs}::text IS NULL OR COALESCE(a.completed_at, a.updated_at) <= ${endTs}::timestamp)
        GROUP BY 1
      `,
      sql`SELECT id, name FROM operators WHERE tenant_id = ${tenantId}`,
      sql`SELECT id, name, operator_ids FROM sectors WHERE tenant_id = ${tenantId}`,
      sql`SELECT id, name FROM crm_pipelines WHERE tenant_id = ${tenantId} ORDER BY order_index ASC`,
      sql`SELECT public_base_url FROM rd_marketing_sync_settings WHERE tenant_id = ${tenantId} LIMIT 1`,
    ]);

  const opNameById = new Map<string, string>();
  for (const o of opsRows) opNameById.set(String(o.id), String(o.name || ""));

  const sectorNameByOpId = new Map<string, string>();
  for (const s of sectorRows) {
    const sname = String(s.name || "");
    const members = Array.isArray(s.operator_ids) ? (s.operator_ids as string[]) : [];
    for (const mid of members) {
      if (!sectorNameByOpId.has(String(mid))) sectorNameByOpId.set(String(mid), sname);
    }
  }

  const completedByOpId = new Map<string, number>();
  let completedTasksInPeriodTotal = 0;
  for (const r of completedActRows) {
    const cnt = Number(r.cnt ?? 0);
    completedTasksInPeriodTotal += cnt;
    if (r.responsible_op_id) completedByOpId.set(String(r.responsible_op_id), cnt);
  }

  const appOrigin = resolveReportPublicOrigin(
    options.request,
    rdSyncRows[0]?.public_base_url ? String(rdSyncRows[0].public_base_url) : null,
  );

  // Agrupar tarefas pendentes por dealId
  const pendingByDeal = new Map<
    string,
    Array<{
      id: string;
      title: string;
      type: string;
      dueMs: number | null;
      responsibleOpId: string;
    }>
  >();
  for (const a of pendingActRows) {
    const did = String(a.deal_id || "");
    if (!did) continue;
    const list = pendingByDeal.get(did) ?? [];
    list.push({
      id: String(a.id),
      title: String(a.title || "Tarefa"),
      type: String(a.type || "task"),
      dueMs: parseTimestampSafeMs(a.due_date),
      responsibleOpId: a.responsible_op_id ? String(a.responsible_op_id) : "",
    });
    pendingByDeal.set(did, list);
  }

  const filterSectorNorm = normalizeRodizioPolicyText(filters.sectorKey);
  const searchNorm = normalizeRodizioPolicyText(filters.search);

  const allOpenDeals: StalledDealRow[] = [];
  const overdueTasks: OverdueTaskRow[] = [];

  for (const r of openDealRows) {
    const dealId = String(r.id);
    const opId = r.operator_id ? String(r.operator_id) : "";
    const opName = (opId ? opNameById.get(opId) : "") || "Sem responsável";
    const secName = (opId ? sectorNameByOpId.get(opId) : "") || "Sem setor";

    if (filterSectorNorm && normalizeRodizioPolicyText(secName) !== filterSectorNorm) {
      continue;
    }

    const lastActMs =
      Math.max(
        parseTimestampSafeMs(r.last_activity_at) ?? 0,
        parseTimestampSafeMs(r.last_message_time) ?? 0,
      ) ||
      parseTimestampSafeMs(r.updated_at) ||
      parseTimestampSafeMs(r.created_at) ||
      nowMs;

    const daysStalled = Math.max(0, Math.floor((nowMs - lastActMs) / (1000 * 60 * 60 * 24)));
    const coolingLimit = Number(r.cooling_days_limit ?? 10);
    const isStalled = daysStalled >= minStalledDays;
    const agingInfo = classifyAgingBand(daysStalled);

    const dealPending = pendingByDeal.get(dealId) ?? [];
    const overdueForDeal = dealPending.filter((t) => t.dueMs !== null && t.dueMs < nowMs);
    const futureTasks = dealPending
      .filter((t) => t.dueMs !== null && t.dueMs >= nowMs)
      .sort((a, b) => (a.dueMs ?? 0) - (b.dueMs ?? 0));
    const nextTask = futureTasks[0] ?? null;

    const value = Number(r.value ?? 0);
    const safeValue = Number.isFinite(value) ? value : 0;
    const createdMs = parseTimestampSafeMs(r.created_at) ?? nowMs;
    const convId = r.conversation_id ? String(r.conversation_id) : "";

    const dealUrl = appOrigin
      ? `${appOrigin}/crm/deals/${encodeURIComponent(dealId)}`
      : `/crm/deals/${encodeURIComponent(dealId)}`;
    const conversationUrl = convId
      ? appOrigin
        ? `${appOrigin}/chat/${encodeURIComponent(convId)}`
        : `/chat/${encodeURIComponent(convId)}`
      : "";

    const row: StalledDealRow = {
      dealId,
      title: String(r.title || "Negociação"),
      clientName: String(r.contact_name || r.title || "Cliente"),
      phone: formatPhoneBrReadable(r.contact_phone ? String(r.contact_phone) : ""),
      companyName: String(r.account_name || ""),
      pipelineId: String(r.pipeline_id || ""),
      pipelineName: String(r.pipeline_name || "—"),
      stageName: String(r.stage_name || "—"),
      coolingDaysLimit: coolingLimit,
      operatorId: opId,
      operatorName: opName,
      sectorName: secName,
      value: safeValue,
      source: String(r.source || ""),
      campaign: String(r.campaign || ""),
      createdAtBrt: formatUtcIsoToBrtParts(new Date(createdMs).toISOString()).date,
      lastActivityAtBrt: formatUtcIsoToBrtParts(new Date(lastActMs).toISOString()).full,
      daysStalled,
      agingBand: agingInfo.key,
      agingBandLabel: agingInfo.label,
      isStalled,
      pendingTasksCount: dealPending.length,
      overdueTasksCount: overdueForDeal.length,
      nextTaskDueBrt: nextTask?.dueMs
        ? formatUtcIsoToBrtParts(new Date(nextTask.dueMs).toISOString()).full
        : overdueForDeal.length > 0
          ? "Apenas tarefa atrasada"
          : "Sem próxima tarefa!",
      hasFutureTask: Boolean(nextTask),
      dealUrl,
      conversationUrl,
    };

    if (searchNorm) {
      const hay = normalizeRodizioPolicyText(
        [
          row.title,
          row.clientName,
          row.companyName,
          row.operatorName,
          row.pipelineName,
          row.stageName,
          row.source,
          row.campaign,
        ].join(" "),
      );
      if (!hay.includes(searchNorm)) continue;
    }

    allOpenDeals.push(row);

    for (const ov of overdueForDeal) {
      if (ov.dueMs === null) continue;
      overdueTasks.push({
        taskId: ov.id,
        origin: "crm_activity",
        title: ov.title,
        type: ov.type,
        dueDateBrt: formatUtcIsoToBrtParts(new Date(ov.dueMs).toISOString()).full,
        daysOverdue: Math.max(1, Math.floor((nowMs - ov.dueMs) / (1000 * 60 * 60 * 24))),
        operatorName: (ov.responsibleOpId ? opNameById.get(ov.responsibleOpId) : "") || opName,
        dealId,
        dealTitle: row.title,
        clientName: row.clientName,
        dealUrl,
      });
    }
  }

  overdueTasks.sort((a, b) => b.daysOverdue - a.daysOverdue);
  const stalledDeals = allOpenDeals
    .filter((d) => d.isStalled)
    .sort((a, b) => b.daysStalled - a.daysStalled || b.value - a.value);

  // Faixas de envelhecimento
  const bandDefs: Array<{ key: AgingBandKey; label: string }> = [
    { key: "0_3d", label: "0–3 dias (Saudável)" },
    { key: "4_7d", label: "4–7 dias (Atenção)" },
    { key: "8_15d", label: "8–15 dias (Esfriando)" },
    { key: "16_30d", label: "16–30 dias (Parado)" },
    { key: "gt_30d", label: "> 30 dias (Crítico)" },
  ];
  const byAgingBand = bandDefs.map((b) => {
    const items = allOpenDeals.filter((d) => d.agingBand === b.key);
    return {
      bandKey: b.key,
      label: b.label,
      dealsCount: items.length,
      value: items.reduce((s, d) => s + d.value, 0),
      sharePct:
        allOpenDeals.length > 0 ? Number(((items.length / allOpenDeals.length) * 100).toFixed(1)) : 0,
    };
  });

  // Por Operador e Por Etapa
  const opMap = new Map<
    string,
    {
      operatorId: string;
      operatorName: string;
      sectorName: string;
      open: number;
      openVal: number;
      stalled: number;
      stalledVal: number;
      noFuture: number;
      overdue: number;
      daysSum: number;
    }
  >();
  const stageMap = new Map<
    string,
    {
      pipelineName: string;
      stageName: string;
      open: number;
      stalled: number;
      stalledVal: number;
      noFuture: number;
      daysSum: number;
    }
  >();

  let totalOpenValue = 0;
  let stalledValue = 0;
  let noFutureTaskCount = 0;
  let daysSumTotal = 0;

  for (const d of allOpenDeals) {
    totalOpenValue += d.value;
    daysSumTotal += d.daysStalled;
    if (d.isStalled) stalledValue += d.value;
    if (!d.hasFutureTask) noFutureTaskCount += 1;

    const opKey = d.operatorId || d.operatorName;
    const op = opMap.get(opKey) ?? {
      operatorId: d.operatorId,
      operatorName: d.operatorName,
      sectorName: d.sectorName,
      open: 0,
      openVal: 0,
      stalled: 0,
      stalledVal: 0,
      noFuture: 0,
      overdue: 0,
      daysSum: 0,
    };
    op.open += 1;
    op.openVal += d.value;
    op.daysSum += d.daysStalled;
    if (d.isStalled) {
      op.stalled += 1;
      op.stalledVal += d.value;
    }
    if (!d.hasFutureTask) op.noFuture += 1;
    op.overdue += d.overdueTasksCount;
    opMap.set(opKey, op);

    const sk = `${d.pipelineName}|||${d.stageName}`;
    const st = stageMap.get(sk) ?? {
      pipelineName: d.pipelineName,
      stageName: d.stageName,
      open: 0,
      stalled: 0,
      stalledVal: 0,
      noFuture: 0,
      daysSum: 0,
    };
    st.open += 1;
    st.daysSum += d.daysStalled;
    if (d.isStalled) {
      st.stalled += 1;
      st.stalledVal += d.value;
    }
    if (!d.hasFutureTask) st.noFuture += 1;
    stageMap.set(sk, st);
  }

  const byOperator: StalledOperatorHealthRow[] = Array.from(opMap.values())
    .map((o) => ({
      operatorId: o.operatorId,
      operatorName: o.operatorName,
      sectorName: o.sectorName,
      openDealsCount: o.open,
      openValue: o.openVal,
      stalledDealsCount: o.stalled,
      stalledPct: o.open > 0 ? Number(((o.stalled / o.open) * 100).toFixed(1)) : 0,
      stalledValue: o.stalledVal,
      noFutureTaskCount: o.noFuture,
      overdueTasksCount: o.overdue,
      completedTasksInPeriod: o.operatorId ? completedByOpId.get(o.operatorId) ?? 0 : 0,
      avgDaysStalled: o.open > 0 ? Number((o.daysSum / o.open).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.stalledDealsCount - a.stalledDealsCount || b.stalledValue - a.stalledValue);

  const byStage: StalledStageBottleneckRow[] = Array.from(stageMap.values())
    .map((s) => ({
      pipelineName: s.pipelineName,
      stageName: s.stageName,
      openDealsCount: s.open,
      stalledDealsCount: s.stalled,
      stalledValue: s.stalledVal,
      noFutureTaskPct: s.open > 0 ? Number(((s.noFuture / s.open) * 100).toFixed(1)) : 0,
      avgDaysStalled: s.open > 0 ? Number((s.daysSum / s.open).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.stalledDealsCount - a.stalledDealsCount);

  return {
    tenantId,
    companyName: persona.companyName,
    aiPersonaName: persona.name,
    periodLabel: timeWindow.periodLabel,
    dateFrom: timeWindow.dateFromYmd,
    dateTo: timeWindow.dateToYmd,
    minStalledDays,
    generatedAtIso: now.toISOString(),
    generatedAtBrt: formatUtcIsoToBrtParts(now.toISOString()).full,
    summary: {
      totalOpenDeals: allOpenDeals.length,
      totalOpenValue,
      stalledDealsCount: stalledDeals.length,
      stalledPct:
        allOpenDeals.length > 0
          ? Number(((stalledDeals.length / allOpenDeals.length) * 100).toFixed(1))
          : 0,
      stalledValue,
      noFutureTaskCount,
      noFutureTaskPct:
        allOpenDeals.length > 0
          ? Number(((noFutureTaskCount / allOpenDeals.length) * 100).toFixed(1))
          : 0,
      overdueTasksTotal: overdueTasks.length,
      completedTasksInPeriod: completedTasksInPeriodTotal,
      avgDaysStalled:
        allOpenDeals.length > 0 ? Number((daysSumTotal / allOpenDeals.length).toFixed(1)) : 0,
    },
    byAgingBand,
    byOperator,
    byStage,
    stalledDeals,
    allOpenDeals,
    overdueTasks,
    availablePipelines: pipeRows.map((p) => ({ id: String(p.id), name: String(p.name) })),
    availableOperators: opsRows.map((o) => ({ id: String(o.id), name: String(o.name || "") })),
  };
}

export async function previewStalledPipelineFollowupReport(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<ExecutiveReportPreviewResult> {
  const ds = await buildStalledPipelineFollowupDataset(tenantId, rawFilters, options);
  const sample = ds.stalledDeals.slice(0, 25);

  return {
    reportId: "stalled_pipeline_followup",
    tenantId: ds.tenantId,
    aiPersonaName: ds.aiPersonaName,
    periodLabel: `Carteira aberta atual (parados ≥ ${ds.minStalledDays}d) · Tarefas: ${ds.periodLabel}`,
    dateFrom: ds.dateFrom,
    dateTo: ds.dateTo,
    totalRows: ds.summary.stalledDealsCount,
    xlsxAllowed: ds.summary.totalOpenDeals <= EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    xlsxMaxRows: EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    kpis: [
      {
        id: "stalled",
        label: `Cards Parados (≥ ${ds.minStalledDays}d)`,
        value: `${ds.summary.stalledDealsCount.toLocaleString("pt-BR")} (${ds.summary.stalledPct}%)`,
        sublabel: `de ${ds.summary.totalOpenDeals.toLocaleString("pt-BR")} abertos`,
        highlight: true,
      },
      {
        id: "risk_val",
        label: "Valor em Risco",
        value: formatBrlCurrency(ds.summary.stalledValue),
        sublabel: `Carteira total: ${formatBrlCurrency(ds.summary.totalOpenValue)}`,
      },
      {
        id: "no_task",
        label: "Sem Próxima Tarefa",
        value: `${ds.summary.noFutureTaskCount.toLocaleString("pt-BR")} (${ds.summary.noFutureTaskPct}%)`,
        sublabel: "cards abertos sem follow-up futuro",
      },
      {
        id: "overdue",
        label: "Tarefas Atrasadas",
        value: ds.summary.overdueTasksTotal.toLocaleString("pt-BR"),
        sublabel: `${ds.summary.completedTasksInPeriod} concluídas no período`,
      },
      {
        id: "avg_days",
        label: "Média Dias Sem Ação",
        value: `${ds.summary.avgDaysStalled}d`,
        sublabel: "considerando atividade CRM + chat",
      },
    ],
    rankingTitle: `Saúde da Carteira por Operador (${ds.byOperator.length})`,
    rankingColumns: [
      { key: "sector", label: "Setor", isBadge: true },
      { key: "operator", label: "Operador", bold: true },
      { key: "open", label: "Abertos", align: "center", mono: true },
      { key: "stalled", label: `Parados ≥${ds.minStalledDays}d`, align: "center", mono: true, bold: true },
      { key: "riskVal", label: "R$ em Risco", align: "right", mono: true },
      { key: "noTask", label: "Sem Tarefa", align: "center", mono: true },
      { key: "overdue", label: "Atrasadas", align: "center", mono: true },
      { key: "done", label: "Concluídas", align: "center", mono: true },
    ],
    rankingRows: ds.byOperator.map((o) => ({
      sector: o.sectorName,
      operator: o.operatorName,
      open: o.openDealsCount,
      stalled: `${o.stalledDealsCount} (${o.stalledPct}%)`,
      riskVal: formatBrlCurrency(o.stalledValue),
      noTask: o.noFutureTaskCount,
      overdue: o.overdueTasksCount,
      done: o.completedTasksInPeriod,
    })),
    sampleTitle: `Cards Parados Mais Críticos (${sample.length} de ${ds.stalledDeals.length})`,
    sampleColumns: [
      { key: "days", label: "Parado há", align: "center", mono: true, bold: true },
      { key: "client", label: "Card / Empresa", bold: true },
      { key: "stage", label: "Funil / Etapa" },
      { key: "operator", label: "Responsável" },
      { key: "value", label: "Valor", align: "right", mono: true },
      { key: "nextTask", label: "Próximo Follow-up", isBadge: true },
    ],
    sampleRows: sample.map((d) => ({
      id: d.dealId,
      cells: {
        days: `${d.daysStalled}d`,
        client: d.companyName ? `${d.title} · ${d.companyName}` : d.title,
        stage: `${d.pipelineName} › ${d.stageName}`,
        operator: d.operatorName,
        value: formatBrlCurrency(d.value),
        nextTask: d.nextTaskDueBrt,
      },
      links: [
        { label: "Card", url: d.dealUrl, kind: "deal" as const },
        ...(d.conversationUrl ? [{ label: "Chat", url: d.conversationUrl, kind: "chat" as const }] : []),
      ],
    })),
    availableSectors: [],
    availableOperators: ds.availableOperators,
    availablePipelines: ds.availablePipelines,
    availableSources: [],
    availableCampaigns: [],
  };
}

export async function generateStalledPipelineFollowupXlsxBuffer(
  ds: StalledPipelineFollowupDataset,
  generatedByName: string,
): Promise<Buffer> {
  return buildExecutiveWorkbookBuffer({
    creator: `${ds.companyName} — ${ds.aiPersonaName}`,
    sheets: [
      {
        name: "Resumo Executivo",
        tabColorArgb: "FFD97706",
        bannerTitle: `CARTEIRA PARADA & DISCIPLINA DE FOLLOW-UP — ${ds.companyName.toUpperCase()}`,
        bannerSubtitle: `Corte de estagnação: ≥ ${ds.minStalledDays} dias sem atividade • Gerado em ${ds.generatedAtBrt} BRT por ${generatedByName}`,
        guideText:
          "Como ler este relatório: audita toda a carteira de negociações abertas ('open') cruzando a última atividade do CRM e a última mensagem da conversa vinculada. Identifica cards parados, valor parado em risco, falta de próxima tarefa agendada e tarefas atrasadas por operador e etapa.",
        kpis: [
          { label: "Carteira Aberta", value: ds.summary.totalOpenDeals, sublabel: formatBrlCurrency(ds.summary.totalOpenValue), numFmt: "#,##0", accentArgb: "FF1E3A8A" },
          { label: `Parados (≥ ${ds.minStalledDays}d)`, value: ds.summary.stalledDealsCount, sublabel: `${ds.summary.stalledPct}% da carteira`, numFmt: "#,##0", accentArgb: "FFDC2626" },
          { label: "Valor em Risco", value: ds.summary.stalledValue, sublabel: "em cards parados", numFmt: "R$ #,##0.00", accentArgb: "FFD97706" },
          { label: "Sem Próxima Tarefa", value: ds.summary.noFutureTaskCount, sublabel: `${ds.summary.noFutureTaskPct}% sem follow-up`, numFmt: "#,##0", accentArgb: "FF7C3AED" },
          { label: "Tarefas Atrasadas", value: ds.summary.overdueTasksTotal, sublabel: "pendentes vencidas", numFmt: "#,##0", accentArgb: "FF991B1B" },
          { label: "Tarefas Concluídas", value: ds.summary.completedTasksInPeriod, sublabel: `no período (${ds.periodLabel})`, numFmt: "#,##0", accentArgb: "FF059669" },
        ],
        sections: [
          {
            title: "1. SAÚDE DA CARTEIRA & FOLLOW-UP POR OPERADOR",
            columns: [
              { header: "Setor", width: 18 },
              { header: "Operador", width: 24, bold: true },
              { header: "Cards Abertos", width: 14, align: "center", numFmt: "#,##0" },
              { header: `Parados ≥${ds.minStalledDays}d`, width: 15, align: "center", numFmt: "#,##0", bold: true },
              { header: "% Parado", width: 12, align: "center", numFmt: "0.0%" },
              { header: "Valor em Risco", width: 18, align: "right", numFmt: "R$ #,##0.00", bold: true },
              { header: "Sem Tarefa Futura", width: 17, align: "center", numFmt: "#,##0" },
              { header: "Tarefas Atrasadas", width: 17, align: "center", numFmt: "#,##0" },
              { header: "Concluídas Período", width: 17, align: "center", numFmt: "#,##0" },
              { header: "Média Dias Parado", width: 17, align: "center", numFmt: "0.0" },
            ],
            rows: ds.byOperator.map((o) => [
              o.sectorName,
              o.operatorName,
              o.openDealsCount,
              o.stalledDealsCount > 0 ? { value: o.stalledDealsCount, badge: "danger" } : 0,
              o.stalledPct / 100,
              o.stalledValue,
              o.noFutureTaskCount,
              o.overdueTasksCount > 0 ? { value: o.overdueTasksCount, badge: "warning" } : 0,
              o.completedTasksInPeriod,
              o.avgDaysStalled,
            ]),
          },
          {
            title: "2. ENVELHECIMENTO DA CARTEIRA ABERTA POR FAIXA",
            columns: [
              { header: "Faixa de Envelhecimento", width: 28, bold: true },
              { header: "Cards Abertos", width: 16, align: "center", numFmt: "#,##0", bold: true },
              { header: "% da Carteira", width: 15, align: "center", numFmt: "0.0%" },
              { header: "Valor Total (R$)", width: 20, align: "right", numFmt: "R$ #,##0.00" },
            ],
            rows: ds.byAgingBand.map((b) => [
              { value: b.label, badge: classifyAgingBand(b.bandKey === "0_3d" ? 1 : b.bandKey === "4_7d" ? 5 : b.bandKey === "8_15d" ? 10 : 25).badge },
              b.dealsCount,
              b.sharePct / 100,
              b.value,
            ]),
          },
        ],
      },
      {
        name: "Cards Parados",
        tabColorArgb: "FFDC2626",
        bannerTitle: `CARDS PARADOS HÁ ≥ ${ds.minStalledDays} DIAS (${ds.stalledDeals.length} negociações)`,
        bannerSubtitle: `Ordenado por maior tempo sem movimentação e maior valor • Links clicáveis para cobrança`,
        freezeRows: 4,
        freezeCols: 3,
        sections: [
          {
            headerBgArgb: "FF991B1B",
            enableAutoFilter: true,
            emptyMessage: `Nenhum card parado há ≥ ${ds.minStalledDays} dias encontrado.`,
            columns: [
              { header: "Dias Parado", width: 13, align: "center", numFmt: "#,##0", bold: true },
              { header: "Faixa", width: 22, align: "center" },
              { header: "Título do Card", width: 28, bold: true },
              { header: "Cliente", width: 24 },
              { header: "Empresa", width: 26, wrapText: true },
              { header: "Telefone", width: 19 },
              { header: "Funil", width: 20 },
              { header: "Etapa", width: 20 },
              { header: "Responsável", width: 22, bold: true },
              { header: "Valor (R$)", width: 16, align: "right", numFmt: "R$ #,##0.00" },
              { header: "Última Atividade (BRT)", width: 20, align: "center" },
              { header: "Próxima Tarefa", width: 22, align: "center" },
              { header: "Tarefas Atrasadas", width: 16, align: "center", numFmt: "#,##0" },
              { header: "Fonte", width: 22 },
              { header: "Campanha", width: 22 },
              { header: "Link do Card", width: 40 },
              { header: "Link da Conversa", width: 40 },
            ],
            rows: ds.stalledDeals.map((d) => [
              d.daysStalled,
              { value: d.agingBandLabel, badge: classifyAgingBand(d.daysStalled).badge },
              d.title,
              d.clientName,
              d.companyName || "—",
              d.phone,
              d.pipelineName,
              d.stageName,
              d.operatorName,
              d.value,
              d.lastActivityAtBrt,
              d.hasFutureTask ? d.nextTaskDueBrt : { value: d.nextTaskDueBrt, badge: "danger" },
              d.overdueTasksCount,
              d.source || "—",
              d.campaign || "—",
              { text: d.dealUrl, hyperlink: d.dealUrl, tooltip: "Abrir Card CRM" },
              d.conversationUrl
                ? { text: d.conversationUrl, hyperlink: d.conversationUrl, tooltip: "Abrir Conversa" }
                : "—",
            ]),
          },
        ],
      },
      {
        name: "Tarefas Atrasadas",
        tabColorArgb: "FFEF4444",
        bannerTitle: `TAREFAS PENDENTES EM ATRASO (${ds.overdueTasks.length})`,
        bannerSubtitle: `Ordenado pelo maior número de dias de atraso • Clique no Link do Card para regularizar`,
        freezeRows: 4,
        sections: [
          {
            headerBgArgb: "FF7F1D1D",
            enableAutoFilter: true,
            emptyMessage: "Excelente! Nenhuma tarefa em atraso encontrada.",
            columns: [
              { header: "Dias Atraso", width: 13, align: "center", numFmt: "#,##0", bold: true },
              { header: "Vencimento (BRT)", width: 20, align: "center" },
              { header: "Responsável", width: 24, bold: true },
              { header: "Tarefa", width: 36, wrapText: true },
              { header: "Tipo", width: 14, align: "center" },
              { header: "Negociação / Card", width: 28 },
              { header: "Cliente", width: 24 },
              { header: "Link do Card", width: 42 },
            ],
            rows: ds.overdueTasks.map((t) => [
              { value: t.daysOverdue, badge: "danger" },
              t.dueDateBrt,
              t.operatorName,
              t.title,
              t.type,
              t.dealTitle,
              t.clientName,
              { text: t.dealUrl, hyperlink: t.dealUrl, tooltip: "Abrir Card CRM" },
            ]),
          },
        ],
      },
      {
        name: "Gargalos por Etapa",
        tabColorArgb: "FF2563EB",
        bannerTitle: `GARGALOS DE ESTAGNAÇÃO POR FUNIL & ETAPA`,
        bannerSubtitle: `Onde os cards abertos mais travam e qual o valor parado em cada etapa`,
        sections: [
          {
            columns: [
              { header: "Funil", width: 24, bold: true },
              { header: "Etapa", width: 26, bold: true },
              { header: "Cards Abertos", width: 15, align: "center", numFmt: "#,##0" },
              { header: `Parados ≥${ds.minStalledDays}d`, width: 15, align: "center", numFmt: "#,##0", bold: true },
              { header: "Valor Parado (R$)", width: 20, align: "right", numFmt: "R$ #,##0.00", bold: true },
              { header: "% Sem Tarefa Futura", width: 20, align: "center", numFmt: "0.0%" },
              { header: "Média Dias Parado", width: 18, align: "center", numFmt: "0.0" },
            ],
            rows: ds.byStage.map((s) => [
              s.pipelineName,
              s.stageName,
              s.openDealsCount,
              s.stalledDealsCount,
              s.stalledValue,
              s.noFutureTaskPct / 100,
              s.avgDaysStalled,
            ]),
          },
        ],
      },
    ],
  });
}

export function generateStalledPipelineFollowupCsvString(
  ds: StalledPipelineFollowupDataset,
): string {
  return generateCsvStringFromTabular(
    [
      "Dias Parado",
      "Faixa",
      "Título do Card",
      "Cliente",
      "Empresa",
      "Telefone",
      "Funil",
      "Etapa",
      "Responsável",
      "Setor",
      "Valor (R$)",
      "Última Atividade (BRT)",
      "Próxima Tarefa",
      "Tarefas Atrasadas",
      "Fonte",
      "Campanha",
      "Link do Card",
      "Link da Conversa",
    ],
    ds.stalledDeals.map((d) => [
      d.daysStalled,
      d.agingBandLabel,
      d.title,
      d.clientName,
      d.companyName,
      d.phone,
      d.pipelineName,
      d.stageName,
      d.operatorName,
      d.sectorName,
      d.value,
      d.lastActivityAtBrt,
      d.nextTaskDueBrt,
      d.overdueTasksCount,
      d.source,
      d.campaign,
      d.dealUrl,
      d.conversationUrl,
    ]),
  );
}

export function generateStalledPipelineFollowupJsonString(
  ds: StalledPipelineFollowupDataset,
  generatedByName: string,
): string {
  return JSON.stringify(
    {
      report: "stalled_pipeline_followup",
      generatedBy: generatedByName,
      ...ds,
    },
    null,
    2,
  );
}
