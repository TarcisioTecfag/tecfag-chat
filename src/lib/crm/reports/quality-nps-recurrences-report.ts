import type postgres from "postgres";
import { client as defaultSqlClient } from "../../../db";
import { getAiPersona } from "../../ai-persona";
import { parseAuditManagerAck, resolveAuditTrendDate } from "../../audit-cycle-policy";
import {
  buildMissingPartUniqueModelMap,
  pickPreferredPartDisplayName,
  resolveMissingPartGroupKey,
} from "../../recurrence-taxonomy";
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
  generateCsvStringFromTabular,
  parseTimestampSafeMs,
  toPgNaiveUtcTimestampString,
  type BadgeTone,
  type ExecutiveReportFilters,
  type ExecutiveReportPreviewResult,
} from "../excel-report-kit";

// ═══════════════════════════════════════════════════════════════════════════
// ⭐ RELATÓRIO #5 — QUALIDADE, NPS IMPLÍCITO IA & MATRIZ MÁQUINA × RECORRÊNCIAS
// Planilha executiva manipulável em Excel complementar ao Deck 1:1 PDF.
// ═══════════════════════════════════════════════════════════════════════════

type SqlRow = postgres.Row;

export interface QualityAuditDetailRow {
  auditId: string;
  conversationId: string;
  eventDateBrt: string;
  clientName: string;
  phone: string;
  operatorId: string;
  operatorName: string;
  sectorId: string;
  sectorName: string;
  auditProfile: string;
  npsScore: number | null;
  npsBand: string;
  npsBandLabel: string;
  qaScore: number | null;
  sentiment: string;
  issueResolved: boolean | null;
  recurrenceCategoryLabel: string;
  recurrenceSubtheme: string;
  machineModel: string;
  hasMissingPart: boolean;
  frictionFlags: string;
  managerAckStatus: string;
  summary: string;
  actionableInsight: string;
  conversationUrl: string;
}

export interface QualityOperatorRankingRow {
  operatorId: string;
  operatorName: string;
  sectorName: string;
  auditedCount: number;
  withNpsCount: number;
  npsIndex: number | null;
  avgNps: number | null;
  avgQa: number | null;
  promoters: number;
  passives: number;
  detractors: number;
  resolvedPct: number;
  longGapCount: number;
}

export interface QualityMachineRecurrenceRow {
  machineModel: string;
  categoryLabel: string;
  count: number;
  avgNps: number | null;
  resolvedPct: number;
}

export interface QualityMissingPartRankRow {
  partDisplay: string;
  partType: string;
  machineModel: string;
  occurrences: number;
  distinctClients: number;
  openCount: number;
  sentToPurchasingCount: number;
  restockedCount: number;
}

export interface QualityMissingPartOccurrenceRow {
  signalId: string;
  detectedAtBrt: string;
  partNameRaw: string;
  partType: string;
  machineModel: string;
  clientName: string;
  operatorName: string;
  status: string;
  statusLabel: string;
  confidence: number;
  evidenceQuote: string;
  conversationUrl: string;
}

export interface QualityNpsRecurrencesDataset {
  tenantId: string;
  companyName: string;
  aiPersonaName: string;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  generatedAtIso: string;
  generatedAtBrt: string;
  summary: {
    totalAudited: number;
    withNativeNps: number;
    npsIndex: number | null;
    avgNps: number | null;
    avgQa: number | null;
    promotersCount: number;
    passivesCount: number;
    detractorsCount: number;
    promotersPct: number;
    detractorsPct: number;
    resolvedPct: number;
    longGapCount: number;
    detractorsSeenCount: number;
    missingPartsSignalsTotal: number;
    missingPartsOpenCount: number;
  };
  byOperator: QualityOperatorRankingRow[];
  byCategory: Array<{ categoryLabel: string; count: number; sharePct: number; avgNps: number | null }>;
  machineRecurrenceMatrix: QualityMachineRecurrenceRow[];
  missingPartsRanking: QualityMissingPartRankRow[];
  missingPartsOccurrences: QualityMissingPartOccurrenceRow[];
  audits: QualityAuditDetailRow[];
  availableSectors: Array<{ key: string; label: string }>;
  availableOperators: Array<{ id: string; name: string }>;
}

function npsBandLabelPt(band: string | null, score: number | null): { label: string; badge: BadgeTone } {
  const b = (band || "").toLowerCase();
  if (b === "promoter" || (score !== null && score >= 9)) {
    return { label: "Promotor (9–10)", badge: "success" };
  }
  if (b === "passive" || (score !== null && score >= 7)) {
    return { label: "Neutro (7–8)", badge: "warning" };
  }
  if (b === "detractor" || (score !== null && score <= 6)) {
    return { label: "Detrator (0–6)", badge: "danger" };
  }
  return { label: "Pré-NPS (Legado)", badge: "neutral" };
}

function missingPartStatusLabel(status: string): { label: string; badge: BadgeTone } {
  switch (status) {
    case "open":
      return { label: "Aberta", badge: "danger" };
    case "sent_to_purchasing":
      return { label: "Enviada a Compras", badge: "warning" };
    case "restocked":
      return { label: "Reposta", badge: "success" };
    case "false_positive":
      return { label: "Falso Positivo", badge: "neutral" };
    default:
      return { label: status || "Aberta", badge: "neutral" };
  }
}

export async function buildQualityNpsRecurrencesDataset(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<QualityNpsRecurrencesDataset> {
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

  const [auditRows, missingRows, opsRows, sectorRows, rdSyncRows] = await Promise.all([
    sql`
      SELECT
        a.id,
        a.conversation_id,
        a.operator_id,
        a.sector_id,
        a.contact_name,
        a.performance_score,
        a.client_sentiment,
        a.had_long_response_gap,
        a.had_missed_objection,
        a.had_rude_language,
        a.had_no_follow_up,
        a.summary,
        a.actionable_insight,
        a.audit_profile,
        a.nps_score,
        a.nps_band,
        a.recurrence_category_label,
        a.recurrence_subtheme,
        a.machine_model,
        a.issue_resolved,
        a.has_missing_part_signal,
        a.raw_ai_response,
        a.audited_at,
        a.created_at,
        conv.last_message_time,
        ct.phone AS contact_phone,
        ct.is_test AS contact_is_test
      FROM ai_conversation_audits a
      LEFT JOIN conversations conv ON conv.tenant_id = a.tenant_id AND conv.id = a.conversation_id
      LEFT JOIN contacts ct ON ct.tenant_id = conv.tenant_id AND ct.id = conv.contact_id
      WHERE a.tenant_id = ${tenantId}
        AND a.status = 'done'
        AND (${startTs}::text IS NULL OR COALESCE(a.audited_at, a.created_at) >= ${startTs}::timestamp)
        AND (${endTs}::text IS NULL OR COALESCE(a.audited_at, a.created_at) <= ${endTs}::timestamp)
        AND (${filters.operatorId || null}::text IS NULL OR a.operator_id = ${filters.operatorId || null}::text)
      ORDER BY COALESCE(a.audited_at, a.created_at) DESC
      LIMIT 15000
    `,
    sql`
      SELECT
        s.id,
        s.conversation_id,
        s.operator_id,
        s.sector_id,
        s.contact_name,
        s.part_name_raw,
        s.part_name_normalized,
        s.part_type,
        s.machine_model,
        s.evidence_quote,
        s.confidence,
        s.status,
        s.detected_at
      FROM ai_missing_parts_signals s
      WHERE s.tenant_id = ${tenantId}
        AND s.status <> 'false_positive'
        AND (${startTs}::text IS NULL OR s.detected_at >= ${startTs}::timestamp)
        AND (${endTs}::text IS NULL OR s.detected_at <= ${endTs}::timestamp)
        AND (${filters.operatorId || null}::text IS NULL OR s.operator_id = ${filters.operatorId || null}::text)
      ORDER BY s.detected_at DESC
      LIMIT 5000
    `,
    sql`SELECT id, name FROM operators WHERE tenant_id = ${tenantId}`,
    sql`SELECT id, name, operator_ids FROM sectors WHERE tenant_id = ${tenantId}`,
    sql`SELECT public_base_url FROM rd_marketing_sync_settings WHERE tenant_id = ${tenantId} LIMIT 1`,
  ]);

  const opNameById = new Map<string, string>();
  for (const o of opsRows) opNameById.set(String(o.id), String(o.name || ""));

  const sectorNameById = new Map<string, string>();
  const sectorNameByOpId = new Map<string, string>();
  for (const s of sectorRows) {
    const sid = String(s.id);
    const sname = String(s.name || "");
    sectorNameById.set(sid, sname);
    const members = Array.isArray(s.operator_ids) ? (s.operator_ids as string[]) : [];
    for (const mid of members) {
      if (!sectorNameByOpId.has(String(mid))) sectorNameByOpId.set(String(mid), sname);
    }
  }

  const appOrigin = resolveReportPublicOrigin(
    options.request,
    rdSyncRows[0]?.public_base_url ? String(rdSyncRows[0].public_base_url) : null,
  );

  const filterSectorNorm = normalizeRodizioPolicyText(filters.sectorKey);
  const searchNorm = normalizeRodizioPolicyText(filters.search);

  const audits: QualityAuditDetailRow[] = [];
  for (const r of auditRows) {
    if (!filters.includeTestContacts && Boolean(r.contact_is_test)) continue;
    const opId = r.operator_id ? String(r.operator_id) : "";
    const opName = (opId ? opNameById.get(opId) : "") || "Sem operador";
    const secId = r.sector_id ? String(r.sector_id) : "";
    const secName =
      (secId ? sectorNameById.get(secId) : "") ||
      (opId ? sectorNameByOpId.get(opId) : "") ||
      "Sem setor";

    if (
      filterSectorNorm &&
      normalizeRodizioPolicyText(secId) !== filterSectorNorm &&
      normalizeRodizioPolicyText(secName) !== filterSectorNorm
    ) {
      continue;
    }

    const npsScore =
      r.nps_score !== null && r.nps_score !== undefined && Number.isFinite(Number(r.nps_score))
        ? Number(r.nps_score)
        : null;
    const qaScore =
      r.performance_score !== null &&
      r.performance_score !== undefined &&
      Number.isFinite(Number(r.performance_score))
        ? Number(r.performance_score)
        : null;
    const npsInfo = npsBandLabelPt(r.nps_band ? String(r.nps_band) : null, npsScore);
    const ack = parseAuditManagerAck(
      r.raw_ai_response && typeof r.raw_ai_response === "object"
        ? (r.raw_ai_response as Record<string, unknown>).managerAck
        : null,
    );

    const trendDate = resolveAuditTrendDate({
      rawAiResponse: r.raw_ai_response,
      lastMessageTime: r.last_message_time ? new Date(parseTimestampSafeMs(r.last_message_time) ?? 0) : null,
      auditedAt: r.audited_at ? new Date(parseTimestampSafeMs(r.audited_at) ?? 0) : null,
      createdAt: r.created_at ? new Date(parseTimestampSafeMs(r.created_at) ?? 0) : null,
    });
    const eventDateBrt = trendDate
      ? formatUtcIsoToBrtParts(trendDate.toISOString()).full
      : "—";

    const flags: string[] = [];
    if (r.had_long_response_gap) flags.push("Demora");
    if (r.had_missed_objection) flags.push("Objeção");
    if (r.had_rude_language) flags.push("Tom/Postura");
    if (r.had_no_follow_up) flags.push("Sem Follow-up");

    const convId = String(r.conversation_id || "");
    const convUrl = convId
      ? appOrigin
        ? `${appOrigin}/chat/${encodeURIComponent(convId)}`
        : `/chat/${encodeURIComponent(convId)}`
      : "";

    const row: QualityAuditDetailRow = {
      auditId: String(r.id),
      conversationId: convId,
      eventDateBrt,
      clientName: String(r.contact_name || "Cliente"),
      phone: formatPhoneBrReadable(r.contact_phone ? String(r.contact_phone) : ""),
      operatorId: opId,
      operatorName: opName,
      sectorId: secId,
      sectorName: secName,
      auditProfile: String(r.audit_profile || "comercial"),
      npsScore,
      npsBand: r.nps_band ? String(r.nps_band) : "",
      npsBandLabel: npsInfo.label,
      qaScore,
      sentiment: String(r.client_sentiment || "—"),
      issueResolved: typeof r.issue_resolved === "boolean" ? r.issue_resolved : null,
      recurrenceCategoryLabel: String(r.recurrence_category_label || ""),
      recurrenceSubtheme: String(r.recurrence_subtheme || ""),
      machineModel: String(r.machine_model || ""),
      hasMissingPart: Boolean(r.has_missing_part_signal),
      frictionFlags: flags.join(", ") || "Nenhum",
      managerAckStatus: ack ? `Visto por ${ack.seenByOperatorName}` : npsScore !== null && npsScore <= 6 ? "Pendente revisão" : "—",
      summary: String(r.summary || ""),
      actionableInsight: String(r.actionable_insight || ""),
      conversationUrl: convUrl,
    };

    if (searchNorm) {
      const hay = normalizeRodizioPolicyText(
        [
          row.clientName,
          row.operatorName,
          row.sectorName,
          row.recurrenceCategoryLabel,
          row.machineModel,
          row.summary,
        ].join(" "),
      );
      if (!hay.includes(searchNorm)) continue;
    }

    audits.push(row);
  }

  // Agregações: Operador, Categoria, Matriz Máquina × Recorrência
  const opMap = new Map<
    string,
    {
      operatorId: string;
      operatorName: string;
      sectorName: string;
      audited: number;
      npsSum: number;
      npsCnt: number;
      qaSum: number;
      qaCnt: number;
      prom: number;
      pass: number;
      det: number;
      resTrue: number;
      resKnown: number;
      longGap: number;
    }
  >();
  const catMap = new Map<string, { count: number; npsSum: number; npsCnt: number }>();
  const matMap = new Map<
    string,
    { machineModel: string; categoryLabel: string; count: number; npsSum: number; npsCnt: number; resTrue: number; resKnown: number }
  >();

  let totalNpsSum = 0;
  let totalNpsCnt = 0;
  let totalQaSum = 0;
  let totalQaCnt = 0;
  let promotersCount = 0;
  let passivesCount = 0;
  let detractorsCount = 0;
  let detractorsSeenCount = 0;
  let resTrueTotal = 0;
  let resKnownTotal = 0;
  let longGapTotal = 0;

  for (const a of audits) {
    const isProm = a.npsScore !== null && a.npsScore >= 9;
    const isPass = a.npsScore !== null && a.npsScore >= 7 && a.npsScore <= 8;
    const isDet = a.npsScore !== null && a.npsScore <= 6;
    if (a.npsScore !== null) {
      totalNpsSum += a.npsScore;
      totalNpsCnt += 1;
      if (isProm) promotersCount += 1;
      else if (isPass) passivesCount += 1;
      else if (isDet) {
        detractorsCount += 1;
        if (a.managerAckStatus.startsWith("Visto")) detractorsSeenCount += 1;
      }
    }
    if (a.qaScore !== null) {
      totalQaSum += a.qaScore;
      totalQaCnt += 1;
    }
    if (a.issueResolved !== null) {
      resKnownTotal += 1;
      if (a.issueResolved) resTrueTotal += 1;
    }
    const hasGap = a.frictionFlags.includes("Demora");
    if (hasGap) longGapTotal += 1;

    const opKey = a.operatorId || a.operatorName;
    const op = opMap.get(opKey) ?? {
      operatorId: a.operatorId,
      operatorName: a.operatorName,
      sectorName: a.sectorName,
      audited: 0,
      npsSum: 0,
      npsCnt: 0,
      qaSum: 0,
      qaCnt: 0,
      prom: 0,
      pass: 0,
      det: 0,
      resTrue: 0,
      resKnown: 0,
      longGap: 0,
    };
    op.audited += 1;
    if (a.npsScore !== null) {
      op.npsSum += a.npsScore;
      op.npsCnt += 1;
      if (isProm) op.prom += 1;
      else if (isPass) op.pass += 1;
      else if (isDet) op.det += 1;
    }
    if (a.qaScore !== null) {
      op.qaSum += a.qaScore;
      op.qaCnt += 1;
    }
    if (a.issueResolved !== null) {
      op.resKnown += 1;
      if (a.issueResolved) op.resTrue += 1;
    }
    if (hasGap) op.longGap += 1;
    opMap.set(opKey, op);

    if (a.recurrenceCategoryLabel) {
      const cat = catMap.get(a.recurrenceCategoryLabel) ?? { count: 0, npsSum: 0, npsCnt: 0 };
      cat.count += 1;
      if (a.npsScore !== null) {
        cat.npsSum += a.npsScore;
        cat.npsCnt += 1;
      }
      catMap.set(a.recurrenceCategoryLabel, cat);

      const mLabel = a.machineModel || "Não especificada";
      const mk = `${mLabel}|||${a.recurrenceCategoryLabel}`;
      const mEntry = matMap.get(mk) ?? {
        machineModel: mLabel,
        categoryLabel: a.recurrenceCategoryLabel,
        count: 0,
        npsSum: 0,
        npsCnt: 0,
        resTrue: 0,
        resKnown: 0,
      };
      mEntry.count += 1;
      if (a.npsScore !== null) {
        mEntry.npsSum += a.npsScore;
        mEntry.npsCnt += 1;
      }
      if (a.issueResolved !== null) {
        mEntry.resKnown += 1;
        if (a.issueResolved) mEntry.resTrue += 1;
      }
      matMap.set(mk, mEntry);
    }
  }

  // Peças Faltantes (usando consolidação oficial de recurrence-taxonomy.ts)
  const filteredMissingRows = missingRows.filter((r) => {
    if (!filterSectorNorm) return true;
    const secId = r.sector_id ? String(r.sector_id) : "";
    const opId = r.operator_id ? String(r.operator_id) : "";
    const secName = (secId ? sectorNameById.get(secId) : "") || (opId ? sectorNameByOpId.get(opId) : "") || "";
    return (
      normalizeRodizioPolicyText(secId) === filterSectorNorm ||
      normalizeRodizioPolicyText(secName) === filterSectorNorm
    );
  });

  const uniqueModelMap = buildMissingPartUniqueModelMap(
    filteredMissingRows.map((r) => ({
      partNameNormalized: String(r.part_name_normalized || ""),
      machineModel: r.machine_model ? String(r.machine_model) : null,
    })),
  );

  const partGroupMap = new Map<
    string,
    {
      display: string;
      partType: string;
      machineModel: string;
      occurrences: number;
      clients: Set<string>;
      openCount: number;
      sentCount: number;
      restockedCount: number;
    }
  >();

  const missingPartsOccurrences: QualityMissingPartOccurrenceRow[] = [];
  for (const r of filteredMissingRows) {
    const partNorm = String(r.part_name_normalized || "");
    const rawPart = String(r.part_name_raw || partNorm || "Peça");
    const machineModel = r.machine_model ? String(r.machine_model) : "";
    const gKey = resolveMissingPartGroupKey(partNorm, machineModel || null, uniqueModelMap);
    const status = String(r.status || "open");
    const grp = partGroupMap.get(gKey) ?? {
      display: rawPart,
      partType: String(r.part_type || "peca"),
      machineModel: machineModel || uniqueModelMap.get(partNorm) || "Geral",
      occurrences: 0,
      clients: new Set<string>(),
      openCount: 0,
      sentCount: 0,
      restockedCount: 0,
    };
    grp.display = pickPreferredPartDisplayName(grp.display, rawPart);
    grp.occurrences += 1;
    grp.clients.add(String(r.contact_name || r.conversation_id || r.id));
    if (status === "open") grp.openCount += 1;
    else if (status === "sent_to_purchasing") grp.sentCount += 1;
    else if (status === "restocked") grp.restockedCount += 1;
    partGroupMap.set(gKey, grp);

    const detMs = parseTimestampSafeMs(r.detected_at) ?? now.getTime();
    const convId = String(r.conversation_id || "");
    missingPartsOccurrences.push({
      signalId: String(r.id),
      detectedAtBrt: formatUtcIsoToBrtParts(new Date(detMs).toISOString()).full,
      partNameRaw: rawPart,
      partType: String(r.part_type || "peca"),
      machineModel: machineModel || "—",
      clientName: String(r.contact_name || "Cliente"),
      operatorName: r.operator_id ? opNameById.get(String(r.operator_id)) || "—" : "—",
      status,
      statusLabel: missingPartStatusLabel(status).label,
      confidence: Number(r.confidence ?? 0.8),
      evidenceQuote: String(r.evidence_quote || ""),
      conversationUrl: convId
        ? appOrigin
          ? `${appOrigin}/chat/${encodeURIComponent(convId)}`
          : `/chat/${encodeURIComponent(convId)}`
        : "",
    });
  }

  const byOperator: QualityOperatorRankingRow[] = Array.from(opMap.values())
    .map((o) => ({
      operatorId: o.operatorId,
      operatorName: o.operatorName,
      sectorName: o.sectorName,
      auditedCount: o.audited,
      withNpsCount: o.npsCnt,
      npsIndex: o.npsCnt > 0 ? Math.round(((o.prom - o.det) / o.npsCnt) * 100) : null,
      avgNps: o.npsCnt > 0 ? Number((o.npsSum / o.npsCnt).toFixed(1)) : null,
      avgQa: o.qaCnt > 0 ? Math.round(o.qaSum / o.qaCnt) : null,
      promoters: o.prom,
      passives: o.pass,
      detractors: o.det,
      resolvedPct: o.resKnown > 0 ? Number(((o.resTrue / o.resKnown) * 100).toFixed(1)) : 0,
      longGapCount: o.longGap,
    }))
    .sort((a, b) => b.auditedCount - a.auditedCount);

  const totalCatAudits = Array.from(catMap.values()).reduce((s, c) => s + c.count, 0);
  const byCategory = Array.from(catMap.entries())
    .map(([categoryLabel, c]) => ({
      categoryLabel,
      count: c.count,
      sharePct: totalCatAudits > 0 ? Number(((c.count / totalCatAudits) * 100).toFixed(1)) : 0,
      avgNps: c.npsCnt > 0 ? Number((c.npsSum / c.npsCnt).toFixed(1)) : null,
    }))
    .sort((a, b) => b.count - a.count);

  const machineRecurrenceMatrix: QualityMachineRecurrenceRow[] = Array.from(matMap.values())
    .map((m) => ({
      machineModel: m.machineModel,
      categoryLabel: m.categoryLabel,
      count: m.count,
      avgNps: m.npsCnt > 0 ? Number((m.npsSum / m.npsCnt).toFixed(1)) : null,
      resolvedPct: m.resKnown > 0 ? Number(((m.resTrue / m.resKnown) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  const missingPartsRanking: QualityMissingPartRankRow[] = Array.from(partGroupMap.values())
    .map((g) => ({
      partDisplay: g.display,
      partType: g.partType,
      machineModel: g.machineModel,
      occurrences: g.occurrences,
      distinctClients: g.clients.size,
      openCount: g.openCount,
      sentToPurchasingCount: g.sentCount,
      restockedCount: g.restockedCount,
    }))
    .sort((a, b) => b.occurrences - a.occurrences);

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
      totalAudited: audits.length,
      withNativeNps: totalNpsCnt,
      npsIndex: totalNpsCnt > 0 ? Math.round(((promotersCount - detractorsCount) / totalNpsCnt) * 100) : null,
      avgNps: totalNpsCnt > 0 ? Number((totalNpsSum / totalNpsCnt).toFixed(1)) : null,
      avgQa: totalQaCnt > 0 ? Math.round(totalQaSum / totalQaCnt) : null,
      promotersCount,
      passivesCount,
      detractorsCount,
      promotersPct: totalNpsCnt > 0 ? Number(((promotersCount / totalNpsCnt) * 100).toFixed(1)) : 0,
      detractorsPct: totalNpsCnt > 0 ? Number(((detractorsCount / totalNpsCnt) * 100).toFixed(1)) : 0,
      resolvedPct: resKnownTotal > 0 ? Number(((resTrueTotal / resKnownTotal) * 100).toFixed(1)) : 0,
      longGapCount: longGapTotal,
      detractorsSeenCount,
      missingPartsSignalsTotal: missingPartsOccurrences.length,
      missingPartsOpenCount: missingPartsOccurrences.filter((m) => m.status === "open").length,
    },
    byOperator,
    byCategory,
    machineRecurrenceMatrix,
    missingPartsRanking,
    missingPartsOccurrences,
    audits,
    availableSectors: sectorRows.map((s) => ({ key: String(s.id), label: String(s.name || "") })),
    availableOperators: opsRows.map((o) => ({ id: String(o.id), name: String(o.name || "") })),
  };
}

export async function previewQualityNpsRecurrencesReport(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<ExecutiveReportPreviewResult> {
  const ds = await buildQualityNpsRecurrencesDataset(tenantId, rawFilters, options);
  const sample = ds.audits.slice(0, 25);

  return {
    reportId: "quality_nps_recurrences",
    tenantId: ds.tenantId,
    aiPersonaName: ds.aiPersonaName,
    periodLabel: ds.periodLabel,
    dateFrom: ds.dateFrom,
    dateTo: ds.dateTo,
    totalRows: ds.summary.totalAudited,
    xlsxAllowed: ds.summary.totalAudited <= EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    xlsxMaxRows: EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    kpis: [
      {
        id: "nps",
        label: "Índice NPS IA",
        value: ds.summary.npsIndex !== null ? `${ds.summary.npsIndex}` : "—",
        sublabel: `Nota média: ${ds.summary.avgNps ?? "—"}/10 (${ds.summary.withNativeNps} nativas)`,
        highlight: true,
      },
      {
        id: "qa",
        label: "Score QA Médio",
        value: ds.summary.avgQa !== null ? `${ds.summary.avgQa}/100` : "—",
        sublabel: `${ds.summary.totalAudited} atendimentos auditados`,
      },
      {
        id: "bands",
        label: "Prom. / Neut. / Detr.",
        value: `${ds.summary.promotersCount} / ${ds.summary.passivesCount} / ${ds.summary.detractorsCount}`,
        sublabel: `${ds.summary.detractorsSeenCount} detratores já vistos`,
      },
      {
        id: "resolved",
        label: "Taxa de Resolução",
        value: `${ds.summary.resolvedPct}%`,
        sublabel: `${ds.summary.longGapCount} com demora sinalizada`,
      },
      {
        id: "parts",
        label: "Peças Faltantes",
        value: ds.summary.missingPartsSignalsTotal.toLocaleString("pt-BR"),
        sublabel: `${ds.summary.missingPartsOpenCount} em aberto`,
      },
    ],
    rankingTitle: `Ranking de Qualidade & NPS por Operador (${ds.byOperator.length})`,
    rankingColumns: [
      { key: "sector", label: "Setor", isBadge: true },
      { key: "operator", label: "Operador", bold: true },
      { key: "audited", label: "Auditados", align: "center", mono: true, bold: true },
      { key: "nps", label: "Índice NPS", align: "center", mono: true, bold: true },
      { key: "avgNps", label: "Nota 0–10", align: "center", mono: true },
      { key: "qa", label: "Score QA", align: "center", mono: true },
      { key: "det", label: "Detratores", align: "center", mono: true },
      { key: "res", label: "Resolução %", align: "center", mono: true },
    ],
    rankingRows: ds.byOperator.map((o) => ({
      sector: o.sectorName,
      operator: o.operatorName,
      audited: o.auditedCount,
      nps: o.npsIndex !== null ? o.npsIndex : "—",
      avgNps: o.avgNps !== null ? o.avgNps.toFixed(1) : "—",
      qa: o.avgQa !== null ? `${o.avgQa}/100` : "—",
      det: o.detractors,
      res: `${o.resolvedPct}%`,
    })),
    sampleTitle: `Amostra de Atendimentos Auditados (${sample.length} de ${ds.audits.length})`,
    sampleColumns: [
      { key: "date", label: "Data", mono: true },
      { key: "client", label: "Cliente", bold: true },
      { key: "operator", label: "Operador / Setor" },
      { key: "nps", label: "NPS / Faixa", isBadge: true },
      { key: "recurrence", label: "Recorrência / Máquina" },
      { key: "ack", label: "Revisão" },
    ],
    sampleRows: sample.map((a) => ({
      id: a.auditId,
      cells: {
        date: a.eventDateBrt,
        client: a.clientName,
        operator: `${a.operatorName} (${a.sectorName})`,
        nps: a.npsScore !== null ? `${a.npsScore}/10 · ${a.npsBandLabel}` : a.npsBandLabel,
        recurrence: a.recurrenceCategoryLabel
          ? `${a.recurrenceCategoryLabel}${a.machineModel ? ` · ${a.machineModel}` : ""}`
          : a.machineModel || "—",
        ack: a.managerAckStatus,
      },
      links: a.conversationUrl
        ? [{ label: "Chat", url: a.conversationUrl, kind: "chat" as const }]
        : [],
    })),
    availableSectors: ds.availableSectors,
    availableOperators: ds.availableOperators,
    availablePipelines: [],
    availableSources: [],
    availableCampaigns: [],
  };
}

export async function generateQualityNpsRecurrencesXlsxBuffer(
  ds: QualityNpsRecurrencesDataset,
  generatedByName: string,
): Promise<Buffer> {
  return buildExecutiveWorkbookBuffer({
    creator: `${ds.companyName} — ${ds.aiPersonaName}`,
    sheets: [
      {
        name: "Resumo Executivo",
        tabColorArgb: "FF7C3AED",
        bannerTitle: `QUALIDADE, NPS IMPLÍCITO IA & RECORRÊNCIAS — ${ds.companyName.toUpperCase()}`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Gerado em ${ds.generatedAtBrt} BRT por ${generatedByName}`,
        guideText:
          "Como ler este relatório: Índice NPS = (% Promotores [9–10] - % Detratores [0–6]), variando de -100 a +100 (Neutros 7–8 não somam nem subtraem). Score QA (0–100) mede a técnica de atendimento do consultor. Inclui Matriz Máquina × Recorrência e consolidação de Peças Faltantes.",
        kpis: [
          { label: "Índice NPS IA", value: ds.summary.npsIndex !== null ? ds.summary.npsIndex : "—", sublabel: `Nota média: ${ds.summary.avgNps ?? "—"}/10`, accentArgb: "FF7C3AED" },
          { label: "Score QA Médio", value: ds.summary.avgQa !== null ? `${ds.summary.avgQa}/100` : "—", sublabel: `${ds.summary.totalAudited} auditados`, accentArgb: "FF1E3A8A" },
          { label: "Promotores (9–10)", value: ds.summary.promotersCount, sublabel: `${ds.summary.promotersPct}%`, numFmt: "#,##0", accentArgb: "FF059669" },
          { label: "Detratores (0–6)", value: ds.summary.detractorsCount, sublabel: `${ds.summary.detractorsPct}% · ${ds.summary.detractorsSeenCount} vistos`, numFmt: "#,##0", accentArgb: "FFDC2626" },
          { label: "Resolução", value: `${ds.summary.resolvedPct}%`, sublabel: `${ds.summary.longGapCount} demoras`, accentArgb: "FF2563EB" },
          { label: "Peças Faltantes", value: ds.summary.missingPartsSignalsTotal, sublabel: `${ds.summary.missingPartsOpenCount} abertas`, numFmt: "#,##0", accentArgb: "FFD97706" },
        ],
        sections: [
          {
            title: "1. RANKING DE QUALIDADE & NPS IA POR OPERADOR",
            columns: [
              { header: "Setor", width: 20 },
              { header: "Operador", width: 26, bold: true },
              { header: "Auditados", width: 12, align: "center", numFmt: "#,##0", bold: true },
              { header: "Índice NPS", width: 13, align: "center", numFmt: "#,##0", bold: true },
              { header: "Nota Média", width: 13, align: "center", numFmt: "0.0" },
              { header: "Score QA", width: 12, align: "center", numFmt: "#,##0" },
              { header: "Promotores", width: 13, align: "center", numFmt: "#,##0" },
              { header: "Neutros", width: 11, align: "center", numFmt: "#,##0" },
              { header: "Detratores", width: 13, align: "center", numFmt: "#,##0" },
              { header: "Resolução %", width: 14, align: "center", numFmt: "0.0%" },
              { header: "Demoras", width: 11, align: "center", numFmt: "#,##0" },
            ],
            rows: ds.byOperator.map((o) => [
              o.sectorName,
              o.operatorName,
              o.auditedCount,
              o.npsIndex ?? "—",
              o.avgNps ?? "—",
              o.avgQa ?? "—",
              o.promoters,
              o.passives,
              o.detractors > 0 ? { value: o.detractors, badge: "danger" } : 0,
              o.resolvedPct / 100,
              o.longGapCount,
            ]),
          },
        ],
      },
      {
        name: "Atendimentos Auditados",
        tabColorArgb: "FF2563EB",
        bannerTitle: `BASE COMPLETA DE ATENDIMENTOS AUDITADOS (${ds.audits.length} registros)`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Nota NPS, Score QA, Recorrência, Resumo IA e Link da Conversa`,
        freezeRows: 4,
        freezeCols: 3,
        sections: [
          {
            enableAutoFilter: true,
            columns: [
              { header: "Data Conversa (BRT)", width: 19, align: "center" },
              { header: "Cliente", width: 24, bold: true },
              { header: "Telefone", width: 19 },
              { header: "Operador", width: 22, bold: true },
              { header: "Setor", width: 18 },
              { header: "Nota NPS", width: 11, align: "center", numFmt: "#,##0" },
              { header: "Faixa NPS", width: 18, align: "center" },
              { header: "Score QA", width: 11, align: "center", numFmt: "#,##0" },
              { header: "Sentimento", width: 14, align: "center" },
              { header: "Resolvido?", width: 12, align: "center" },
              { header: "Categoria Recorrência", width: 26 },
              { header: "Máquina / Modelo", width: 22 },
              { header: "Peça Faltante?", width: 14, align: "center" },
              { header: "Atritos", width: 20 },
              { header: "Revisão Gestor", width: 22 },
              { header: "Resumo IA", width: 46, wrapText: true },
              { header: "Ação Recomendada", width: 40, wrapText: true },
              { header: "Link da Conversa", width: 42 },
            ],
            rows: ds.audits.map((a) => {
              const b = npsBandLabelPt(a.npsBand, a.npsScore);
              return [
                a.eventDateBrt,
                a.clientName,
                a.phone,
                a.operatorName,
                a.sectorName,
                a.npsScore ?? "—",
                { value: b.label, badge: b.badge },
                a.qaScore ?? "—",
                a.sentiment,
                a.issueResolved === true
                  ? { value: "Sim", badge: "success" }
                  : a.issueResolved === false
                    ? { value: "Não", badge: "danger" }
                    : "—",
                a.recurrenceCategoryLabel || "—",
                a.machineModel || "—",
                a.hasMissingPart ? { value: "Sim", badge: "warning" } : "Não",
                a.frictionFlags,
                a.managerAckStatus,
                a.summary || "—",
                a.actionableInsight || "—",
                a.conversationUrl
                  ? { text: a.conversationUrl, hyperlink: a.conversationUrl, tooltip: "Abrir Conversa" }
                  : "—",
              ];
            }),
          },
        ],
      },
      {
        name: "Matriz Máquina × Recorrência",
        tabColorArgb: "FF059669",
        bannerTitle: `RECORRÊNCIAS POR CATEGORIA & MATRIZ MÁQUINA × PROBLEMA — ${ds.periodLabel}`,
        bannerSubtitle: `Visão consolidada para Pós-Venda, Suporte Técnico e Engenharia/Fábrica`,
        sections: [
          {
            title: "1. RANKING DE CATEGORIAS DE RECORRÊNCIA",
            headerBgArgb: "FF065F46",
            columns: [
              { header: "Categoria de Recorrência", width: 36, bold: true },
              { header: "Ocorrências", width: 14, align: "center", numFmt: "#,##0", bold: true },
              { header: "% do Total", width: 13, align: "center", numFmt: "0.0%" },
              { header: "Nota NPS Média", width: 16, align: "center", numFmt: "0.0" },
            ],
            rows: ds.byCategory.map((c) => [c.categoryLabel, c.count, c.sharePct / 100, c.avgNps ?? "—"]),
          },
          {
            title: "2. MATRIZ MÁQUINA / MODELO × PROBLEMA RECORRENTE",
            headerBgArgb: "FF1E3A5F",
            columns: [
              { header: "Máquina / Modelo", width: 28, bold: true },
              { header: "Problema / Recorrência", width: 36 },
              { header: "Casos", width: 12, align: "center", numFmt: "#,##0", bold: true },
              { header: "Nota NPS Média", width: 16, align: "center", numFmt: "0.0" },
              { header: "Taxa Resolução", width: 16, align: "center", numFmt: "0.0%" },
            ],
            rows: ds.machineRecurrenceMatrix.map((m) => [
              m.machineModel,
              m.categoryLabel,
              m.count,
              m.avgNps ?? "—",
              m.resolvedPct / 100,
            ]),
          },
        ],
      },
      {
        name: "Peças Faltantes",
        tabColorArgb: "FFD97706",
        bannerTitle: `SINAIS DE PEÇAS & INSUMOS FALTANTES (${ds.missingPartsOccurrences.length} ocorrências)`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Ranking consolidado + evidência literal nas conversas`,
        sections: [
          {
            title: "1. RANKING CONSOLIDADO DE PEÇAS / INSUMOS FALTANTES",
            headerBgArgb: "FF92400E",
            columns: [
              { header: "Peça / Insumo", width: 32, bold: true },
              { header: "Tipo", width: 14, align: "center" },
              { header: "Máquina / Modelo", width: 22 },
              { header: "Ocorrências", width: 14, align: "center", numFmt: "#,##0", bold: true },
              { header: "Clientes Únicos", width: 16, align: "center", numFmt: "#,##0" },
              { header: "Em Aberto", width: 13, align: "center", numFmt: "#,##0" },
              { header: "Env. Compras", width: 14, align: "center", numFmt: "#,##0" },
              { header: "Repostas", width: 12, align: "center", numFmt: "#,##0" },
            ],
            rows: ds.missingPartsRanking.map((p) => [
              p.partDisplay,
              p.partType,
              p.machineModel,
              p.occurrences,
              p.distinctClients,
              p.openCount > 0 ? { value: p.openCount, badge: "danger" } : 0,
              p.sentToPurchasingCount,
              p.restockedCount,
            ]),
          },
          {
            title: "2. OCORRÊNCIAS DETALHADAS COM EVIDÊNCIA LITERAL",
            headerBgArgb: "FF334155",
            columns: [
              { header: "Detectado em (BRT)", width: 19, align: "center" },
              { header: "Peça / Insumo", width: 26, bold: true },
              { header: "Máquina", width: 20 },
              { header: "Cliente", width: 24 },
              { header: "Operador", width: 22 },
              { header: "Status", width: 18, align: "center" },
              { header: "Trecho Evidência", width: 48, wrapText: true },
              { header: "Link da Conversa", width: 40 },
            ],
            rows: ds.missingPartsOccurrences.map((m) => [
              m.detectedAtBrt,
              m.partNameRaw,
              m.machineModel,
              m.clientName,
              m.operatorName,
              { value: m.statusLabel, badge: missingPartStatusLabel(m.status).badge },
              m.evidenceQuote,
              m.conversationUrl
                ? { text: m.conversationUrl, hyperlink: m.conversationUrl, tooltip: "Abrir Conversa" }
                : "—",
            ]),
          },
        ],
      },
    ],
  });
}

export function generateQualityNpsRecurrencesCsvString(ds: QualityNpsRecurrencesDataset): string {
  return generateCsvStringFromTabular(
    [
      "Data Conversa (BRT)",
      "Cliente",
      "Telefone",
      "Operador",
      "Setor",
      "Nota NPS",
      "Faixa NPS",
      "Score QA",
      "Sentimento",
      "Resolvido",
      "Categoria Recorrência",
      "Máquina / Modelo",
      "Peça Faltante",
      "Atritos",
      "Revisão Gestor",
      "Resumo IA",
      "Ação Recomendada",
      "Link da Conversa",
    ],
    ds.audits.map((a) => [
      a.eventDateBrt,
      a.clientName,
      a.phone,
      a.operatorName,
      a.sectorName,
      a.npsScore ?? "",
      a.npsBandLabel,
      a.qaScore ?? "",
      a.sentiment,
      a.issueResolved === true ? "Sim" : a.issueResolved === false ? "Não" : "",
      a.recurrenceCategoryLabel,
      a.machineModel,
      a.hasMissingPart ? "Sim" : "Não",
      a.frictionFlags,
      a.managerAckStatus,
      a.summary,
      a.actionableInsight,
      a.conversationUrl,
    ]),
  );
}

export function generateQualityNpsRecurrencesJsonString(
  ds: QualityNpsRecurrencesDataset,
  generatedByName: string,
): string {
  return JSON.stringify(
    {
      report: "quality_nps_recurrences",
      generatedBy: generatedByName,
      ...ds,
    },
    null,
    2,
  );
}
