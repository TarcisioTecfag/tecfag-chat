import type postgres from "postgres";
import { client as defaultSqlClient } from "../../../db";
import { formatUtcIsoToBrtParts, type ReportSqlClient } from "../reports-service";
import {
  buildRodizioTransfersReportDataset,
  type RodizioTransferRecord,
} from "../rodizio-transfers-report-service";
import {
  buildExecutiveWorkbookBuffer,
  computeBusinessSecondsBetween,
  computeMedian,
  computePercentile,
  EXECUTIVE_REPORT_XLSX_MAX_ROWS,
  executiveReportFilterSchema,
  formatDurationPtBr,
  generateCsvStringFromTabular,
  parseTimestampSafeMs,
  sectorKeyToBadgeTone,
  toPgNaiveUtcTimestampString,
  type BadgeTone,
  type ExecutiveReportFilters,
  type ExecutiveReportPreviewResult,
} from "../excel-report-kit";

// ═══════════════════════════════════════════════════════════════════════════
// ⏱️ RELATÓRIO #1 — SLA PÓS-TRANSFERÊNCIA & LEADS SEM RESPOSTA (h=0)
// Mede tempo real de 1ª resposta humana (corrido e horário comercial BRT),
// lista nominativa de h=0, status da janela Meta 24h e links clicáveis.
// ═══════════════════════════════════════════════════════════════════════════

type SqlRow = postgres.Row;

export type SlaBandKey = "lte_15m" | "15_60m" | "1_4h" | "gt_4h" | "h0_unanswered";
export type MetaWindowStatusKey = "open" | "expiring_4h" | "expired" | "na";

export interface PostTransferSlaRecord {
  transfer: RodizioTransferRecord;
  responded: boolean;
  firstHumanReplyAtIso: string | null;
  firstHumanReplyAtBrt: string;
  firstHumanReplyBy: string;
  calendarResponseSeconds: number | null;
  businessResponseSeconds: number | null;
  waitSecondsUntilNow: number;
  businessWaitSecondsUntilNow: number;
  slaBand: SlaBandKey;
  slaBandLabel: string;
  metaWindowStatus: MetaWindowStatusKey;
  metaWindowLabel: string;
  metaHoursRemaining: number | null;
}

export interface PostTransferSlaOperatorRow {
  operatorId: string;
  operatorName: string;
  sectorKey: string;
  sectorLabel: string;
  totalTransfers: number;
  respondedCount: number;
  h0Count: number;
  h0Pct: number;
  sla15mCount: number;
  sla15mPct: number;
  medianBusinessSec: number | null;
  avgBusinessSec: number | null;
  p90BusinessSec: number | null;
  maxBusinessSec: number | null;
  metaExpiredH0Count: number;
}

export interface PostTransferSlaSectorRow {
  sectorKey: string;
  sectorLabel: string;
  totalTransfers: number;
  respondedCount: number;
  h0Count: number;
  h0Pct: number;
  sla15mPct: number;
  medianBusinessSec: number | null;
}

export interface PostTransferSlaDailyRow {
  dateBrt: string;
  dateYmd: string;
  totalTransfers: number;
  respondedCount: number;
  h0Count: number;
  h0Pct: number;
  sla15mPct: number;
  medianBusinessSec: number | null;
}

export interface PostTransferSlaDataset {
  tenantId: string;
  companyName: string;
  aiPersonaName: string;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  generatedAtIso: string;
  generatedAtBrt: string;
  summary: {
    totalTransfers: number;
    respondedCount: number;
    respondedPct: number;
    h0Count: number;
    h0Pct: number;
    sla15mCount: number;
    sla15mPct: number;
    sla60mPct: number;
    medianBusinessSec: number | null;
    p90BusinessSec: number | null;
    metaExpiringH0Count: number;
    metaExpiredH0Count: number;
    distinctOperators: number;
    distinctSectors: number;
  };
  byOperator: PostTransferSlaOperatorRow[];
  bySector: PostTransferSlaSectorRow[];
  byDay: PostTransferSlaDailyRow[];
  h0Records: PostTransferSlaRecord[];
  records: PostTransferSlaRecord[];
  availableSectors: Array<{ key: string; label: string }>;
  availableOperators: Array<{ id: string; name: string }>;
}

function classifySlaBand(responded: boolean, businessSeconds: number | null): {
  key: SlaBandKey;
  label: string;
  badge: BadgeTone;
} {
  if (!responded || businessSeconds === null) {
    return { key: "h0_unanswered", label: "h=0 (Sem Resposta)", badge: "danger" };
  }
  if (businessSeconds <= 15 * 60) {
    return { key: "lte_15m", label: "≤ 15 min (Excelente)", badge: "success" };
  }
  if (businessSeconds <= 60 * 60) {
    return { key: "15_60m", label: "15–60 min (Bom)", badge: "info" };
  }
  if (businessSeconds <= 4 * 60 * 60) {
    return { key: "1_4h", label: "1–4h (Atenção)", badge: "warning" };
  }
  return { key: "gt_4h", label: "> 4h (Crítico)", badge: "danger" };
}

function metaWindowBadge(status: MetaWindowStatusKey): BadgeTone {
  switch (status) {
    case "open":
      return "success";
    case "expiring_4h":
      return "warning";
    case "expired":
      return "danger";
    default:
      return "neutral";
  }
}

export async function buildPostTransferSlaDataset(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<PostTransferSlaDataset> {
  const sql = options.sql ?? defaultSqlClient;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const filters = executiveReportFilterSchema.parse(rawFilters || {});

  // Reutiliza o motor consolidado do Rodízio (zero truncamento, Fonte/Campanha e links inclusos)
  const rodizioDataset = await buildRodizioTransfersReportDataset(
    tenantId,
    {
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      opDays: filters.opDays,
      transferScope: filters.transferScope,
      sectorKey: filters.sectorKey,
      operatorId: filters.operatorId,
      channel: filters.channel,
      search: filters.search,
      includeTestContacts: filters.includeTestContacts,
    },
    options,
  );

  const transfers = rodizioDataset.transfers;
  const convIds = Array.from(new Set(transfers.map((t) => t.conversationId).filter(Boolean)));

  // Menor timestamp entre as transferências para filtrar mensagens com índice
  let minTransferIso: string | null = null;
  for (const t of transfers) {
    if (!minTransferIso || t.transferredAtIso < minTransferIso) {
      minTransferIso = t.transferredAtIso;
    }
  }
  const minTransferTs = minTransferIso ? toPgNaiveUtcTimestampString(minTransferIso) : null;

  const [agentMsgRows, lastClientMsgRows] = await Promise.all([
    convIds.length > 0 && minTransferTs
      ? sql`
          SELECT
            conversation_id,
            sender_name,
            sent_at
          FROM messages
          WHERE tenant_id = ${tenantId}
            AND conversation_id = ANY(${convIds}::text[])
            AND sender_type = 'agent'
            AND is_internal_note = false
            AND COALESCE(provider, '') <> 'rd_conversas'
            AND sent_at >= ${minTransferTs}::timestamp
          ORDER BY conversation_id ASC, sent_at ASC
        `
      : Promise.resolve([] as SqlRow[]),
    convIds.length > 0
      ? sql`
          SELECT
            conversation_id,
            MAX(sent_at) AS last_client_sent_at
          FROM messages
          WHERE tenant_id = ${tenantId}
            AND conversation_id = ANY(${convIds}::text[])
            AND sender_type = 'client'
            AND is_internal_note = false
            AND COALESCE(provider, '') <> 'rd_conversas'
          GROUP BY conversation_id
        `
      : Promise.resolve([] as SqlRow[]),
  ]);

  // Agrupar mensagens humanas ordenadas por conversa
  const agentMsgsByConv = new Map<string, Array<{ ms: number; iso: string; senderName: string }>>();
  for (const row of agentMsgRows) {
    const cid = String(row.conversation_id || "");
    const ms = parseTimestampSafeMs(row.sent_at);
    if (!cid || ms === null) continue;
    const list = agentMsgsByConv.get(cid) ?? [];
    list.push({
      ms,
      iso: new Date(ms).toISOString(),
      senderName: String(row.sender_name || "").trim(),
    });
    agentMsgsByConv.set(cid, list);
  }

  const lastClientMsByConv = new Map<string, number>();
  for (const row of lastClientMsgRows) {
    const cid = String(row.conversation_id || "");
    const ms = parseTimestampSafeMs(row.last_client_sent_at);
    if (cid && ms !== null) lastClientMsByConv.set(cid, ms);
  }

  const records: PostTransferSlaRecord[] = [];
  for (const t of transfers) {
    const tMs = Date.parse(t.transferredAtIso);
    const msgs = t.conversationId ? agentMsgsByConv.get(t.conversationId) ?? [] : [];
    // Primeira resposta humana após a transferência (tolerância de -5s para clock skew)
    const firstReply = msgs.find((m) => m.ms >= tMs - 5_000) ?? null;

    const responded = Boolean(firstReply);
    const calSec = firstReply ? Math.max(0, Math.round((firstReply.ms - tMs) / 1000)) : null;
    const bizSec = firstReply ? computeBusinessSecondsBetween(tMs, firstReply.ms) : null;
    const waitUntilNow = Math.max(0, Math.round((nowMs - tMs) / 1000));
    const bizWaitUntilNow = computeBusinessSecondsBetween(tMs, nowMs);

    const slaInfo = classifySlaBand(responded, bizSec);

    // Status da janela Meta 24h (aplicável a WhatsApp Oficial)
    let metaWindowStatus: MetaWindowStatusKey = "na";
    let metaWindowLabel = "N/A";
    let metaHoursRemaining: number | null = null;
    if (t.channel === "whatsapp_official") {
      const lastCliMs = t.conversationId ? lastClientMsByConv.get(t.conversationId) ?? null : null;
      if (lastCliMs !== null) {
        const elapsedHours = (nowMs - lastCliMs) / (1000 * 60 * 60);
        const remaining = 24 - elapsedHours;
        metaHoursRemaining = Number(Math.max(0, remaining).toFixed(1));
        if (remaining <= 0) {
          metaWindowStatus = "expired";
          metaWindowLabel = "Expirada (> 24h)";
        } else if (remaining <= 4) {
          metaWindowStatus = "expiring_4h";
          metaWindowLabel = `Expirando (${metaHoursRemaining}h rest.)`;
        } else {
          metaWindowStatus = "open";
          metaWindowLabel = `Aberta (${metaHoursRemaining}h rest.)`;
        }
      } else {
        metaWindowStatus = "expired";
        metaWindowLabel = "Sem inbound recente";
      }
    }

    records.push({
      transfer: t,
      responded,
      firstHumanReplyAtIso: firstReply ? firstReply.iso : null,
      firstHumanReplyAtBrt: firstReply ? formatUtcIsoToBrtParts(firstReply.iso).full : "Sem resposta (h=0)",
      firstHumanReplyBy: firstReply ? firstReply.senderName || t.targetOperatorName : "—",
      calendarResponseSeconds: calSec,
      businessResponseSeconds: bizSec,
      waitSecondsUntilNow: waitUntilNow,
      businessWaitSecondsUntilNow: bizWaitUntilNow,
      slaBand: slaInfo.key,
      slaBandLabel: slaInfo.label,
      metaWindowStatus,
      metaWindowLabel,
      metaHoursRemaining,
    });
  }

  // Ordenar h=0 por urgência (Meta expirando primeiro, depois maior espera)
  const h0Records = records
    .filter((r) => !r.responded)
    .sort((a, b) => {
      const urgency = (r: PostTransferSlaRecord): number =>
        r.metaWindowStatus === "expiring_4h" ? 0 : r.metaWindowStatus === "open" ? 1 : 2;
      return urgency(a) - urgency(b) || b.waitSecondsUntilNow - a.waitSecondsUntilNow;
    });

  // Agregação por Operador
  const opMap = new Map<
    string,
    {
      operatorId: string;
      operatorName: string;
      sectorKey: string;
      sectorLabel: string;
      total: number;
      responded: number;
      h0: number;
      sla15m: number;
      bizSecs: number[];
      metaExpiredH0: number;
    }
  >();

  const secMap = new Map<
    string,
    {
      sectorKey: string;
      sectorLabel: string;
      total: number;
      responded: number;
      h0: number;
      sla15m: number;
      bizSecs: number[];
    }
  >();

  const dayMap = new Map<
    string,
    {
      dateBrt: string;
      dateYmd: string;
      total: number;
      responded: number;
      h0: number;
      sla15m: number;
      bizSecs: number[];
    }
  >();

  const allBizSecs: number[] = [];
  let sla15mTotal = 0;
  let sla60mTotal = 0;
  let metaExpiringH0Count = 0;
  let metaExpiredH0Count = 0;

  for (const r of records) {
    const t = r.transfer;
    const is15m = r.responded && r.businessResponseSeconds !== null && r.businessResponseSeconds <= 900;
    const is60m = r.responded && r.businessResponseSeconds !== null && r.businessResponseSeconds <= 3600;
    if (is15m) sla15mTotal += 1;
    if (is60m) sla60mTotal += 1;
    if (r.responded && r.businessResponseSeconds !== null) allBizSecs.push(r.businessResponseSeconds);
    if (!r.responded && r.metaWindowStatus === "expiring_4h") metaExpiringH0Count += 1;
    if (!r.responded && r.metaWindowStatus === "expired") metaExpiredH0Count += 1;

    let op = opMap.get(t.targetOperatorId);
    if (!op) {
      op = {
        operatorId: t.targetOperatorId,
        operatorName: t.targetOperatorName,
        sectorKey: t.targetSectorKey,
        sectorLabel: t.targetSectorLabel,
        total: 0,
        responded: 0,
        h0: 0,
        sla15m: 0,
        bizSecs: [],
        metaExpiredH0: 0,
      };
      opMap.set(t.targetOperatorId, op);
    }
    op.total += 1;
    if (r.responded) {
      op.responded += 1;
      if (is15m) op.sla15m += 1;
      if (r.businessResponseSeconds !== null) op.bizSecs.push(r.businessResponseSeconds);
    } else {
      op.h0 += 1;
      if (r.metaWindowStatus === "expired") op.metaExpiredH0 += 1;
    }

    let sec = secMap.get(t.targetSectorKey);
    if (!sec) {
      sec = {
        sectorKey: t.targetSectorKey,
        sectorLabel: t.targetSectorLabel,
        total: 0,
        responded: 0,
        h0: 0,
        sla15m: 0,
        bizSecs: [],
      };
      secMap.set(t.targetSectorKey, sec);
    }
    sec.total += 1;
    if (r.responded) {
      sec.responded += 1;
      if (is15m) sec.sla15m += 1;
      if (r.businessResponseSeconds !== null) sec.bizSecs.push(r.businessResponseSeconds);
    } else {
      sec.h0 += 1;
    }

    const ymd = t.dateBrt ? t.dateBrt.split("/").reverse().join("-") : "0000-00-00";
    let day = dayMap.get(ymd);
    if (!day) {
      day = {
        dateBrt: t.dateBrt || ymd,
        dateYmd: ymd,
        total: 0,
        responded: 0,
        h0: 0,
        sla15m: 0,
        bizSecs: [],
      };
      dayMap.set(ymd, day);
    }
    day.total += 1;
    if (r.responded) {
      day.responded += 1;
      if (is15m) day.sla15m += 1;
      if (r.businessResponseSeconds !== null) day.bizSecs.push(r.businessResponseSeconds);
    } else {
      day.h0 += 1;
    }
  }

  const byOperator: PostTransferSlaOperatorRow[] = Array.from(opMap.values())
    .map((o) => ({
      operatorId: o.operatorId,
      operatorName: o.operatorName,
      sectorKey: o.sectorKey,
      sectorLabel: o.sectorLabel,
      totalTransfers: o.total,
      respondedCount: o.responded,
      h0Count: o.h0,
      h0Pct: o.total > 0 ? Number(((o.h0 / o.total) * 100).toFixed(1)) : 0,
      sla15mCount: o.sla15m,
      sla15mPct: o.total > 0 ? Number(((o.sla15m / o.total) * 100).toFixed(1)) : 0,
      medianBusinessSec: computeMedian(o.bizSecs),
      avgBusinessSec:
        o.bizSecs.length > 0
          ? Math.round(o.bizSecs.reduce((s, v) => s + v, 0) / o.bizSecs.length)
          : null,
      p90BusinessSec: computePercentile(o.bizSecs, 90),
      maxBusinessSec: o.bizSecs.length > 0 ? Math.max(...o.bizSecs) : null,
      metaExpiredH0Count: o.metaExpiredH0,
    }))
    .sort((a, b) => b.h0Count - a.h0Count || b.totalTransfers - a.totalTransfers);

  const bySector: PostTransferSlaSectorRow[] = Array.from(secMap.values())
    .map((s) => ({
      sectorKey: s.sectorKey,
      sectorLabel: s.sectorLabel,
      totalTransfers: s.total,
      respondedCount: s.responded,
      h0Count: s.h0,
      h0Pct: s.total > 0 ? Number(((s.h0 / s.total) * 100).toFixed(1)) : 0,
      sla15mPct: s.total > 0 ? Number(((s.sla15m / s.total) * 100).toFixed(1)) : 0,
      medianBusinessSec: computeMedian(s.bizSecs),
    }))
    .sort((a, b) => b.h0Count - a.h0Count || b.totalTransfers - a.totalTransfers);

  const byDay: PostTransferSlaDailyRow[] = Array.from(dayMap.values())
    .sort((a, b) => a.dateYmd.localeCompare(b.dateYmd))
    .map((d) => ({
      dateBrt: d.dateBrt,
      dateYmd: d.dateYmd,
      totalTransfers: d.total,
      respondedCount: d.responded,
      h0Count: d.h0,
      h0Pct: d.total > 0 ? Number(((d.h0 / d.total) * 100).toFixed(1)) : 0,
      sla15mPct: d.total > 0 ? Number(((d.sla15m / d.total) * 100).toFixed(1)) : 0,
      medianBusinessSec: computeMedian(d.bizSecs),
    }));

  const totalTransfers = records.length;
  const respondedCount = records.filter((r) => r.responded).length;
  const h0Count = h0Records.length;

  return {
    tenantId,
    companyName: rodizioDataset.companyName,
    aiPersonaName: rodizioDataset.aiPersonaName,
    periodLabel: rodizioDataset.periodLabel,
    dateFrom: rodizioDataset.dateFrom,
    dateTo: rodizioDataset.dateTo,
    generatedAtIso: now.toISOString(),
    generatedAtBrt: formatUtcIsoToBrtParts(now.toISOString()).full,
    summary: {
      totalTransfers,
      respondedCount,
      respondedPct: totalTransfers > 0 ? Number(((respondedCount / totalTransfers) * 100).toFixed(1)) : 0,
      h0Count,
      h0Pct: totalTransfers > 0 ? Number(((h0Count / totalTransfers) * 100).toFixed(1)) : 0,
      sla15mCount: sla15mTotal,
      sla15mPct: totalTransfers > 0 ? Number(((sla15mTotal / totalTransfers) * 100).toFixed(1)) : 0,
      sla60mPct: totalTransfers > 0 ? Number(((sla60mTotal / totalTransfers) * 100).toFixed(1)) : 0,
      medianBusinessSec: computeMedian(allBizSecs),
      p90BusinessSec: computePercentile(allBizSecs, 90),
      metaExpiringH0Count,
      metaExpiredH0Count,
      distinctOperators: byOperator.length,
      distinctSectors: bySector.length,
    },
    byOperator,
    bySector,
    byDay,
    h0Records,
    records,
    availableSectors: bySector.map((s) => ({ key: s.sectorKey, label: s.sectorLabel })),
    availableOperators: byOperator.map((o) => ({ id: o.operatorId, name: o.operatorName })),
  };
}

export async function previewPostTransferSlaReport(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<ExecutiveReportPreviewResult> {
  const ds = await buildPostTransferSlaDataset(tenantId, rawFilters, options);
  const samplePool = ds.h0Records.length > 0 ? ds.h0Records.slice(0, 25) : ds.records.slice(0, 25);

  return {
    reportId: "post_transfer_sla",
    tenantId: ds.tenantId,
    aiPersonaName: ds.aiPersonaName,
    periodLabel: ds.periodLabel,
    dateFrom: ds.dateFrom,
    dateTo: ds.dateTo,
    totalRows: ds.summary.totalTransfers,
    xlsxAllowed: ds.summary.totalTransfers <= EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    xlsxMaxRows: EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    kpis: [
      {
        id: "total",
        label: "Transferidos no Período",
        value: ds.summary.totalTransfers.toLocaleString("pt-BR"),
        sublabel: `${ds.summary.distinctOperators} op. · ${ds.summary.distinctSectors} set.`,
      },
      {
        id: "h0",
        label: "Sem Resposta (h=0)",
        value: `${ds.summary.h0Count.toLocaleString("pt-BR")} (${ds.summary.h0Pct}%)`,
        sublabel: `${ds.summary.metaExpiringH0Count} expirando · ${ds.summary.metaExpiredH0Count} Meta >24h`,
        highlight: true,
      },
      {
        id: "responded",
        label: "Respondidos",
        value: `${ds.summary.respondedCount.toLocaleString("pt-BR")} (${ds.summary.respondedPct}%)`,
        sublabel: `${ds.summary.sla15mPct}% em ≤ 15 min úteis`,
      },
      {
        id: "median",
        label: "Mediana 1ª Resposta",
        value: formatDurationPtBr(ds.summary.medianBusinessSec),
        sublabel: `horário comercial 08h–18h`,
      },
      {
        id: "p90",
        label: "P90 1ª Resposta",
        value: formatDurationPtBr(ds.summary.p90BusinessSec),
        sublabel: `${ds.summary.sla60mPct}% em ≤ 1h útil`,
      },
    ],
    rankingTitle: `SLA Pós-Transferência por Operador (${ds.byOperator.length})`,
    rankingColumns: [
      { key: "sector", label: "Setor", isBadge: true },
      { key: "operator", label: "Operador", bold: true },
      { key: "total", label: "Transferidos", align: "center", mono: true, bold: true },
      { key: "responded", label: "Respondidos", align: "center", mono: true },
      { key: "h0", label: "h=0 (Vácuo)", align: "center", mono: true, bold: true },
      { key: "h0Pct", label: "% h=0", align: "center", mono: true },
      { key: "sla15m", label: "≤ 15m (%)", align: "center", mono: true },
      { key: "median", label: "Mediana Com.", align: "center", mono: true },
      { key: "p90", label: "P90 Com.", align: "center", mono: true },
    ],
    rankingRows: ds.byOperator.map((o) => ({
      sector: o.sectorLabel,
      operator: o.operatorName,
      total: o.totalTransfers,
      responded: o.respondedCount,
      h0: o.h0Count,
      h0Pct: `${o.h0Pct}%`,
      sla15m: `${o.sla15mPct}%`,
      median: formatDurationPtBr(o.medianBusinessSec),
      p90: formatDurationPtBr(o.p90BusinessSec),
    })),
    sampleTitle:
      ds.h0Records.length > 0
        ? `Amostra Prioritária — Leads Sem Resposta h=0 (${samplePool.length} de ${ds.h0Records.length})`
        : `Amostra de Transferências e SLA (${samplePool.length} de ${ds.records.length})`,
    sampleColumns: [
      { key: "transferredAt", label: "Transferido em", mono: true },
      { key: "client", label: "Cliente / Empresa", bold: true },
      { key: "operator", label: "Operador / Setor" },
      { key: "sla", label: "SLA / Status", isBadge: true },
      { key: "duration", label: "Tempo / Espera (Com.)", align: "center", mono: true },
      { key: "meta", label: "Janela Meta 24h", align: "center" },
    ],
    sampleRows: samplePool.map((r) => ({
      id: r.transfer.id,
      cells: {
        transferredAt: r.transfer.transferredAtBrt,
        client: r.transfer.companyName
          ? `${r.transfer.clientName} · ${r.transfer.companyName}`
          : r.transfer.clientName,
        operator: `${r.transfer.targetOperatorName} (${r.transfer.targetSectorLabel})`,
        sla: r.slaBandLabel,
        duration: r.responded
          ? formatDurationPtBr(r.businessResponseSeconds)
          : `Esperando ${formatDurationPtBr(r.businessWaitSecondsUntilNow)}`,
        meta: r.metaWindowLabel,
      },
      links: [
        ...(r.transfer.dealUrl ? [{ label: "Card", url: r.transfer.dealUrl, kind: "deal" as const }] : []),
        ...(r.transfer.conversationUrl
          ? [{ label: "Chat", url: r.transfer.conversationUrl, kind: "chat" as const }]
          : []),
      ],
    })),
    availableSectors: ds.availableSectors,
    availableOperators: ds.availableOperators,
    availablePipelines: [],
    availableSources: [],
    availableCampaigns: [],
  };
}

export async function generatePostTransferSlaXlsxBuffer(
  ds: PostTransferSlaDataset,
  generatedByName: string,
): Promise<Buffer> {
  const opStartRow = 10;
  const opEndRow = Math.max(opStartRow, opStartRow + ds.byOperator.length - 1);

  return buildExecutiveWorkbookBuffer({
    creator: `${ds.companyName} — ${ds.aiPersonaName}`,
    sheets: [
      {
        name: "Resumo Executivo",
        tabColorArgb: "FFDC2626",
        bannerTitle: `SLA PÓS-TRANSFERÊNCIA & LEADS SEM RESPOSTA (h=0) — ${ds.companyName.toUpperCase()}`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Gerado em ${ds.generatedAtBrt} BRT por ${generatedByName}`,
        guideText:
          "Como ler este relatório: mede o tempo real entre a transferência do lead para o operador e a 1ª mensagem humana enviada ao cliente (excluindo notas internas e bot). 'h=0' indica leads transferidos que ainda não receberam nenhuma resposta humana. O tempo comercial considera Seg–Sex das 08h às 18h (BRT).",
        kpis: [
          { label: "Total Transferidos", value: ds.summary.totalTransfers, sublabel: "no período", numFmt: "#,##0", accentArgb: "FF1E3A8A" },
          { label: "Sem Resposta (h=0)", value: ds.summary.h0Count, sublabel: `${ds.summary.h0Pct}% do total`, numFmt: "#,##0", accentArgb: "FFDC2626" },
          { label: "Respondidos", value: ds.summary.respondedCount, sublabel: `${ds.summary.respondedPct}% respondidos`, numFmt: "#,##0", accentArgb: "FF059669" },
          { label: "SLA ≤ 15 min (Com.)", value: `${ds.summary.sla15mPct}%`, sublabel: `${ds.summary.sla15mCount} leads`, accentArgb: "FF2563EB" },
          { label: "Mediana 1ª Resp.", value: formatDurationPtBr(ds.summary.medianBusinessSec), sublabel: `P90: ${formatDurationPtBr(ds.summary.p90BusinessSec)}`, accentArgb: "FF7C3AED" },
          { label: "Meta 24h Crítico (h=0)", value: ds.summary.metaExpiringH0Count + ds.summary.metaExpiredH0Count, sublabel: `${ds.summary.metaExpiringH0Count} expirando · ${ds.summary.metaExpiredH0Count} expirada`, numFmt: "#,##0", accentArgb: "FFD97706" },
        ],
        sections: [
          {
            title: "1. RANKING DE SLA PÓS-TRANSFERÊNCIA POR OPERADOR & SETOR",
            columns: [
              { header: "Setor", width: 20 },
              { header: "Operador", width: 26, bold: true },
              { header: "Transferidos", width: 14, align: "center", numFmt: "#,##0", bold: true },
              { header: "Respondidos", width: 14, align: "center", numFmt: "#,##0" },
              { header: "h=0 (Vácuo)", width: 14, align: "center", numFmt: "#,##0", bold: true },
              { header: "% h=0", width: 11, align: "center", numFmt: "0.0%" },
              { header: "SLA ≤ 15m", width: 13, align: "center", numFmt: "#,##0" },
              { header: "% ≤ 15m", width: 11, align: "center", numFmt: "0.0%" },
              { header: "Mediana (Com.)", width: 16, align: "center" },
              { header: "Média (Com.)", width: 15, align: "center" },
              { header: "P90 (Com.)", width: 15, align: "center" },
              { header: "Meta >24h (h=0)", width: 16, align: "center", numFmt: "#,##0" },
            ],
            rows: ds.byOperator.map((o) => [
              { value: o.sectorLabel, badge: sectorKeyToBadgeTone(o.sectorKey) },
              o.operatorName,
              o.totalTransfers,
              o.respondedCount,
              o.h0Count > 0 ? { value: o.h0Count, badge: "danger" } : 0,
              o.h0Pct / 100,
              o.sla15mCount,
              o.sla15mPct / 100,
              formatDurationPtBr(o.medianBusinessSec),
              formatDurationPtBr(o.avgBusinessSec),
              formatDurationPtBr(o.p90BusinessSec),
              o.metaExpiredH0Count,
            ]),
            totalRow:
              ds.byOperator.length > 0
                ? [
                    "TOTAL GERAL",
                    `${ds.byOperator.length} operador(es)`,
                    { formula: `SUM(C${opStartRow}:C${opEndRow})` },
                    { formula: `SUM(D${opStartRow}:D${opEndRow})` },
                    { formula: `SUM(E${opStartRow}:E${opEndRow})` },
                    ds.summary.h0Pct / 100,
                    { formula: `SUM(G${opStartRow}:G${opEndRow})` },
                    ds.summary.sla15mPct / 100,
                    formatDurationPtBr(ds.summary.medianBusinessSec),
                    "—",
                    formatDurationPtBr(ds.summary.p90BusinessSec),
                    { formula: `SUM(L${opStartRow}:L${opEndRow})` },
                  ]
                : undefined,
          },
          {
            title: "2. CONSOLIDADO POR SETOR",
            columns: [
              { header: "Setor", width: 22 },
              { header: "Transferidos", width: 15, align: "center", numFmt: "#,##0", bold: true },
              { header: "Respondidos", width: 15, align: "center", numFmt: "#,##0" },
              { header: "h=0 (Sem Resp.)", width: 16, align: "center", numFmt: "#,##0" },
              { header: "% h=0", width: 12, align: "center", numFmt: "0.0%" },
              { header: "% ≤ 15 min", width: 13, align: "center", numFmt: "0.0%" },
              { header: "Mediana Comercial", width: 18, align: "center" },
            ],
            rows: ds.bySector.map((s) => [
              { value: s.sectorLabel, badge: sectorKeyToBadgeTone(s.sectorKey) },
              s.totalTransfers,
              s.respondedCount,
              s.h0Count > 0 ? { value: s.h0Count, badge: "danger" } : 0,
              s.h0Pct / 100,
              s.sla15mPct / 100,
              formatDurationPtBr(s.medianBusinessSec),
            ]),
          },
        ],
      },
      {
        name: "Sem Resposta (h=0)",
        tabColorArgb: "FFEF4444",
        bannerTitle: `FILA PRIORITÁRIA — LEADS SEM RESPOSTA HUMANA h=0 (${ds.h0Records.length})`,
        bannerSubtitle: `Ordenado por urgência de janela Meta 24h e maior tempo sem resposta • Período: ${ds.periodLabel}`,
        guideText:
          "Ação imediata: todos os leads abaixo foram transferidos no período e não possuem nenhuma resposta humana registrada após a transferência. Clique direto no Link da Conversa ou do Card para atuar.",
        freezeRows: 5,
        freezeCols: 3,
        sections: [
          {
            headerBgArgb: "FF991B1B",
            enableAutoFilter: true,
            emptyMessage: "Excelente! Nenhum lead sem resposta (h=0) encontrado no período.",
            columns: [
              { header: "#", width: 6, align: "center", numFmt: "#,##0" },
              { header: "Transferido em (BRT)", width: 20, align: "center" },
              { header: "Cliente", width: 26, bold: true },
              { header: "Telefone", width: 20 },
              { header: "Empresa", width: 28, wrapText: true },
              { header: "Máquina de Interesse", width: 32, wrapText: true },
              { header: "Operador Destino", width: 24, bold: true },
              { header: "Setor", width: 18 },
              { header: "Espera (Corrido)", width: 16, align: "center" },
              { header: "Espera (Comercial)", width: 18, align: "center" },
              { header: "Janela Meta 24h", width: 22, align: "center" },
              { header: "Status Conversa", width: 18, align: "center" },
              { header: "Fonte", width: 24 },
              { header: "Campanha", width: 24 },
              { header: "Link da Conversa", width: 42 },
              { header: "Link do Card", width: 42 },
            ],
            rows: ds.h0Records.map((r, i) => [
              i + 1,
              r.transfer.transferredAtBrt,
              r.transfer.clientName,
              r.transfer.phoneFormatted || r.transfer.phone,
              r.transfer.companyName || "—",
              r.transfer.machineOfInterest || "—",
              r.transfer.targetOperatorName,
              { value: r.transfer.targetSectorLabel, badge: sectorKeyToBadgeTone(r.transfer.targetSectorKey) },
              formatDurationPtBr(r.waitSecondsUntilNow),
              formatDurationPtBr(r.businessWaitSecondsUntilNow),
              { value: r.metaWindowLabel, badge: metaWindowBadge(r.metaWindowStatus) },
              r.transfer.currentQueueStateLabel,
              r.transfer.dealSource || "—",
              r.transfer.dealCampaign || "—",
              r.transfer.conversationUrl
                ? { text: r.transfer.conversationUrl, hyperlink: r.transfer.conversationUrl, tooltip: "Abrir Conversa" }
                : "—",
              r.transfer.dealUrl
                ? { text: r.transfer.dealUrl, hyperlink: r.transfer.dealUrl, tooltip: "Abrir Card CRM" }
                : "—",
            ]),
          },
        ],
      },
      {
        name: "Todos os Transferidos",
        tabColorArgb: "FF2563EB",
        bannerTitle: `BASE COMPLETA DE SLA PÓS-TRANSFERÊNCIA (${ds.records.length} registros)`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Inclui tempo corrido, tempo comercial 08h–18h, faixa SLA e links`,
        freezeRows: 4,
        freezeCols: 3,
        sections: [
          {
            enableAutoFilter: true,
            columns: [
              { header: "#", width: 6, align: "center", numFmt: "#,##0" },
              { header: "Transferido em (BRT)", width: 20, align: "center" },
              { header: "Cliente", width: 26, bold: true },
              { header: "Telefone", width: 20 },
              { header: "Empresa", width: 28, wrapText: true },
              { header: "Máquina de Interesse", width: 32, wrapText: true },
              { header: "Operador Destino", width: 24, bold: true },
              { header: "Setor", width: 18 },
              { header: "SDR Aprovador", width: 22 },
              { header: "Respondido?", width: 14, align: "center" },
              { header: "1ª Resp. Humana (BRT)", width: 21, align: "center" },
              { header: "Quem Respondeu", width: 22 },
              { header: "Tempo Corrido", width: 15, align: "center" },
              { header: "Tempo Comercial", width: 16, align: "center" },
              { header: "Faixa SLA", width: 20, align: "center" },
              { header: "Janela Meta 24h", width: 22, align: "center" },
              { header: "Fonte", width: 24 },
              { header: "Campanha", width: 24 },
              { header: "Link do Card", width: 42 },
              { header: "Link da Conversa", width: 42 },
            ],
            rows: ds.records.map((r, i) => {
              const slaBadge = classifySlaBand(r.responded, r.businessResponseSeconds).badge;
              return [
                i + 1,
                r.transfer.transferredAtBrt,
                r.transfer.clientName,
                r.transfer.phoneFormatted || r.transfer.phone,
                r.transfer.companyName || "—",
                r.transfer.machineOfInterest || "—",
                r.transfer.targetOperatorName,
                { value: r.transfer.targetSectorLabel, badge: sectorKeyToBadgeTone(r.transfer.targetSectorKey) },
                r.transfer.approvedByName,
                r.responded ? { value: "Sim", badge: "success" } : { value: "h=0", badge: "danger" },
                r.firstHumanReplyAtBrt,
                r.firstHumanReplyBy,
                r.responded ? formatDurationPtBr(r.calendarResponseSeconds) : formatDurationPtBr(r.waitSecondsUntilNow),
                r.responded ? formatDurationPtBr(r.businessResponseSeconds) : formatDurationPtBr(r.businessWaitSecondsUntilNow),
                { value: r.slaBandLabel, badge: slaBadge },
                { value: r.metaWindowLabel, badge: metaWindowBadge(r.metaWindowStatus) },
                r.transfer.dealSource || "—",
                r.transfer.dealCampaign || "—",
                r.transfer.dealUrl
                  ? { text: r.transfer.dealUrl, hyperlink: r.transfer.dealUrl, tooltip: "Abrir Card CRM" }
                  : "—",
                r.transfer.conversationUrl
                  ? { text: r.transfer.conversationUrl, hyperlink: r.transfer.conversationUrl, tooltip: "Abrir Conversa" }
                  : "—",
              ];
            }),
          },
        ],
      },
      {
        name: "Evolução Diária SLA",
        tabColorArgb: "FF059669",
        bannerTitle: `EVOLUÇÃO DIÁRIA DE SLA & h=0 — ${ds.periodLabel}`,
        bannerSubtitle: `Volume diário de transferências, respostas humanas, taxa de h=0 e mediana comercial (BRT)`,
        freezeRows: 4,
        sections: [
          {
            headerBgArgb: "FF065F46",
            columns: [
              { header: "Data (BRT)", width: 15, align: "center", bold: true },
              { header: "Total Transferidos", width: 18, align: "center", numFmt: "#,##0", bold: true },
              { header: "Respondidos", width: 15, align: "center", numFmt: "#,##0" },
              { header: "Sem Resposta (h=0)", width: 18, align: "center", numFmt: "#,##0" },
              { header: "% h=0", width: 12, align: "center", numFmt: "0.0%" },
              { header: "% SLA ≤ 15m", width: 14, align: "center", numFmt: "0.0%" },
              { header: "Mediana Comercial", width: 18, align: "center" },
            ],
            rows: ds.byDay.map((d) => [
              d.dateBrt,
              d.totalTransfers,
              d.respondedCount,
              d.h0Count > 0 ? { value: d.h0Count, badge: "danger" } : 0,
              d.h0Pct / 100,
              d.sla15mPct / 100,
              formatDurationPtBr(d.medianBusinessSec),
            ]),
          },
        ],
      },
    ],
  });
}

export function generatePostTransferSlaCsvString(ds: PostTransferSlaDataset): string {
  return generateCsvStringFromTabular(
    [
      "Transferido em (BRT)",
      "Cliente",
      "Telefone",
      "Empresa",
      "Máquina de Interesse",
      "Operador Destino",
      "Setor",
      "SDR Aprovador",
      "Respondido",
      "1a Resposta Humana (BRT)",
      "Quem Respondeu",
      "Tempo Corrido (seg)",
      "Tempo Comercial (seg)",
      "Tempo Comercial Formatado",
      "Faixa SLA",
      "Janela Meta 24h",
      "Fonte",
      "Campanha",
      "Link do Card",
      "Link da Conversa",
    ],
    ds.records.map((r) => [
      r.transfer.transferredAtBrt,
      r.transfer.clientName,
      r.transfer.phoneFormatted || r.transfer.phone,
      r.transfer.companyName,
      r.transfer.machineOfInterest,
      r.transfer.targetOperatorName,
      r.transfer.targetSectorLabel,
      r.transfer.approvedByName,
      r.responded ? "Sim" : "Não (h=0)",
      r.firstHumanReplyAtBrt,
      r.firstHumanReplyBy,
      r.calendarResponseSeconds ?? "",
      r.businessResponseSeconds ?? "",
      r.responded
        ? formatDurationPtBr(r.businessResponseSeconds)
        : formatDurationPtBr(r.businessWaitSecondsUntilNow),
      r.slaBandLabel,
      r.metaWindowLabel,
      r.transfer.dealSource,
      r.transfer.dealCampaign,
      r.transfer.dealUrl,
      r.transfer.conversationUrl,
    ]),
  );
}

export function generatePostTransferSlaJsonString(
  ds: PostTransferSlaDataset,
  generatedByName: string,
): string {
  return JSON.stringify(
    {
      report: "post_transfer_sla",
      generatedBy: generatedByName,
      ...ds,
    },
    null,
    2,
  );
}
