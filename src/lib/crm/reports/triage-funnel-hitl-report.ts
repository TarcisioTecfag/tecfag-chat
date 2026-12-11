import type postgres from "postgres";
import { client as defaultSqlClient } from "../../../db";
import { getAiPersona } from "../../ai-persona";
import { normalizeRodizioPolicyText } from "../../valentina/rodizio-transfer-policy";
import {
  formatUtcIsoToBrtParts,
  resolveConversationChannelLabel,
  type ReportSqlClient,
} from "../reports-service";
import {
  cleanApprovalActorName,
  formatPhoneBrReadable,
  resolveReportPublicOrigin,
  resolveReportTimeWindow,
} from "../rodizio-transfers-report-service";
import {
  buildExecutiveWorkbookBuffer,
  computeBusinessSecondsBetween,
  computeMedian,
  EXECUTIVE_REPORT_XLSX_MAX_ROWS,
  executiveReportFilterSchema,
  formatDurationPtBr,
  generateCsvStringFromTabular,
  parseTimestampSafeMs,
  toPgNaiveUtcTimestampString,
  type BadgeTone,
  type ExecutiveReportFilters,
  type ExecutiveReportPreviewResult,
} from "../excel-report-kit";

// ═══════════════════════════════════════════════════════════════════════════
// 🤖 RELATÓRIO #2 — FUNIL DE TRIAGEM IA & ASSERTIVIDADE HITL (WA + SITE)
// Mede sessões engajadas (separando outbound frio), conversão por etapa,
// assertividade HITL (Setor, Linha, Operador), completude e ponte Site→WA.
// ═══════════════════════════════════════════════════════════════════════════

type SqlRow = postgres.Row;

function parseObj(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const p = JSON.parse(raw);
      return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

function readCollected(collected: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = collected[k];
    if (!v) continue;
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "object" && !Array.isArray(v)) {
      const rec = v as Record<string, unknown>;
      if (rec.status && rec.status !== "filled") continue;
      if (typeof rec.value === "string" && rec.value.trim()) return rec.value.trim();
    }
  }
  return "";
}

export type QueueEntryBand = "business_hours" | "after_hours" | "weekend";

/**
 * Item 17 / N7: classifica a faixa de entrada na fila de aprovação em horário BRT (UTC-3):
 * - Seg–Sex 08h–18h → "business_hours"
 * - Seg–Sex fora de 08h–18h → "after_hours"
 * - Sáb / Dom → "weekend"
 */
export function classifyBrtQueueEntryBand(timestampMs: number | null | undefined): QueueEntryBand | null {
  if (!timestampMs || !Number.isFinite(timestampMs)) return null;
  const BRT_OFFSET_MS = -3 * 60 * 60 * 1000;
  const brt = new Date(timestampMs + BRT_OFFSET_MS);
  const dow = brt.getUTCDay(); // 0=Dom..6=Sab
  if (dow === 0 || dow === 6) return "weekend";
  const hour = brt.getUTCHours();
  return hour >= 8 && hour < 18 ? "business_hours" : "after_hours";
}

export function formatQueueEntryBandLabel(band: QueueEntryBand | null): string {
  if (band === "business_hours") return "Horário Comercial";
  if (band === "after_hours") return "Fora de Expediente";
  if (band === "weekend") return "Fim de Semana";
  return "—";
}

export type TriageBucketKey =
  | "transferred"
  | "awaiting_approval"
  | "collecting"
  | "auto_closed_non_lead"
  | "abandoned"
  | "stopped_other";

export interface TriageSessionRow {
  flowId: string;
  startedAtIso: string;
  startedAtBrt: string;
  dateBrt: string;
  completedAtBrt: string;
  clientName: string;
  phone: string;
  companyName: string;
  channel: "whatsapp_official" | "whatsapp_baileys" | "site";
  channelLabel: string;
  isSiteToWhatsappBridge: boolean;
  bucket: TriageBucketKey;
  bucketLabel: string;
  outcomeRaw: string;
  currentStep: string;
  closeReason: string;
  machineOfInterest: string;
  line: string;
  targetFunnel: string;
  targetOperatorName: string;
  fieldsCompletionPct: number;
  // HITL Accuracy
  hasHitlReview: boolean;
  approvedByName: string;
  aiSuggestedSector: string;
  sdrApprovedSector: string;
  aiSuggestedLine: string;
  sdrApprovedLine: string;
  aiSuggestedOperator: string;
  sdrApprovedOperator: string;
  sectorMatched: boolean | null;
  lineMatched: boolean | null;
  operatorMatched: boolean | null;
  hitlVerdict: string;
  // N7 — Governança, Divergências, Justificativa R2, Classificação e Dois Relógios (Item 17)
  isDivergent: boolean;
  divergedFields: string[];
  divergenceReasonLabel: string;
  divergenceNote: string;
  formattedDivergenceReason: string;
  hasJustification: boolean;
  hadClassificationOnApproval: boolean;
  fagnerDurationSeconds: number | null;
  approvalQueueWaitBusinessSeconds: number | null;
  approvalEntryBand: QueueEntryBand | null;
  conversationId: string;
  dealId: string;
  conversationUrl: string;
  dealUrl: string;
  triageUrl: string;
}

export interface TriageFunnelHitlDataset {
  tenantId: string;
  companyName: string;
  aiPersonaName: string;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  generatedAtIso: string;
  generatedAtBrt: string;
  summary: {
    totalEngagedSessions: number;
    outboundColdExcluded: number;
    transferredCount: number;
    transferRatePct: number;
    awaitingApprovalCount: number;
    collectingCount: number;
    autoClosedNonLeadCount: number;
    abandonedCount: number;
    siteSessionsCount: number;
    siteToWhatsappBridgeCount: number;
    avgFieldsCompletionPct: number;
    hitlReviewedCount: number;
    hitlSectorAccuracyPct: number;
    hitlLineAccuracyPct: number;
    hitlOperatorAccuracyPct: number;
    hitlFullMatchCount: number;
    hitlSdrPullCount: number;
    // N7 — Assertividade, Justificativas, Classificação e Dois Relógios (Tempo Útil BRT)
    hitlDivergenceCount: number;
    hitlDivergenceRatePct: number;
    hitlWithoutJustificationCount: number;
    hitlWithoutJustificationPct: number;
    hitlWithoutClassificationCount: number;
    hitlWithoutClassificationPct: number;
    clockAFagnerMedianSeconds: number | null;
    clockBApprovalBusinessMedianSeconds: number | null;
    clockBApprovalBusinessAvgSeconds: number | null;
    clockBOver1hCount: number;
    clockBOver6hCount: number;
    clockBBusinessHoursMedianSeconds: number | null;
    clockBAfterHoursMedianSeconds: number | null;
    clockBWeekendMedianSeconds: number | null;
  };
  byBucket: Array<{ bucketKey: TriageBucketKey; label: string; count: number; sharePct: number }>;
  byTargetFunnel: Array<{ funnel: string; count: number; transferred: number; sharePct: number }>;
  byCloseReason: Array<{ reason: string; count: number; sharePct: number }>;
  byDay: Array<{
    dateBrt: string;
    dateYmd: string;
    engaged: number;
    transferred: number;
    autoClosed: number;
    abandoned: number;
    transferRatePct: number;
  }>;
  hitlRows: TriageSessionRow[];
  sessions: TriageSessionRow[];
}

function bucketBadge(key: TriageBucketKey): BadgeTone {
  switch (key) {
    case "transferred":
      return "success";
    case "awaiting_approval":
      return "warning";
    case "collecting":
      return "info";
    case "auto_closed_non_lead":
      return "purple";
    case "abandoned":
      return "danger";
    default:
      return "neutral";
  }
}

export async function buildTriageFunnelHitlDataset(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<TriageFunnelHitlDataset> {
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

  const [flowRows, opsRows, rdSyncRows] = await Promise.all([
    sql`
      SELECT
        fs.id AS flow_id,
        fs.conversation_id,
        fs.current_step,
        fs.collected_data,
        fs.metadata,
        fs.started_at,
        fs.last_interaction_at,
        fs.completed_at,
        fs.outcome,
        conv.queue_state,
        conv.operator_id AS conv_operator_id,
        conv.whatsapp_connection_id,
        conv.contact_phone,
        ct.name AS contact_name,
        ct.phone AS contact_phone_primary,
        ct.is_test AS contact_is_test,
        acc.name AS account_name,
        deal_link.deal_id AS linked_deal_id,
        COALESCE(msg_stats.client_msgs, 0)::int AS client_msgs_count
      FROM agent_flow_states fs
      LEFT JOIN conversations conv ON conv.tenant_id = fs.tenant_id AND conv.id = fs.conversation_id
      LEFT JOIN contacts ct ON ct.tenant_id = conv.tenant_id AND ct.id = conv.contact_id
      LEFT JOIN crm_accounts acc ON acc.tenant_id = ct.tenant_id AND acc.id = ct.account_id
      LEFT JOIN LATERAL (
        SELECT cd.deal_id
        FROM crm_conversation_deals cd
        WHERE cd.tenant_id = fs.tenant_id AND cd.conversation_id = fs.conversation_id AND cd.is_active = true
        ORDER BY cd.created_at DESC
        LIMIT 1
      ) deal_link ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*) AS client_msgs
        FROM messages m
        WHERE m.tenant_id = fs.tenant_id
          AND m.conversation_id = fs.conversation_id
          AND m.sender_type = 'client'
          AND m.is_internal_note = false
          AND m.sent_at >= fs.started_at - INTERVAL '2 minutes'
      ) msg_stats ON true
      WHERE fs.tenant_id = ${tenantId}
        AND fs.agent_type = 'sdr'
        AND (${startTs}::text IS NULL OR fs.started_at >= ${startTs}::timestamp)
        AND (${endTs}::text IS NULL OR fs.started_at <= ${endTs}::timestamp)
      ORDER BY fs.started_at DESC
      LIMIT 15000
    `,
    sql`SELECT id, name FROM operators WHERE tenant_id = ${tenantId}`,
    sql`SELECT public_base_url FROM rd_marketing_sync_settings WHERE tenant_id = ${tenantId} LIMIT 1`,
  ]);

  const opNameById = new Map<string, string>();
  for (const r of opsRows) {
    opNameById.set(String(r.id), String(r.name || ""));
  }
  const appOrigin = resolveReportPublicOrigin(
    options.request,
    rdSyncRows[0]?.public_base_url ? String(rdSyncRows[0].public_base_url) : null,
  );

  const normalizedSearch = normalizeRodizioPolicyText(filters.search);
  const sessions: TriageSessionRow[] = [];
  let outboundColdExcluded = 0;

  for (const row of flowRows) {
    if (!filters.includeTestContacts && Boolean(row.contact_is_test)) continue;

    const convId = String(row.conversation_id || "");
    const collected = parseObj(row.collected_data);
    const meta = parseObj(row.metadata);
    const outcomeRaw = String(row.outcome || "").trim().toLowerCase();
    const currentStep = String(row.current_step || "").trim();
    const clientMsgs = Number(row.client_msgs_count ?? 0);

    // Separar disparos outbound frios sem nenhuma resposta do cliente
    const isColdOutbound =
      clientMsgs === 0 &&
      !outcomeRaw &&
      !meta.approvedBy &&
      (Boolean(meta.outboundTemplateSent) ||
        Boolean(meta.rdMarketingOutbound) ||
        currentStep === "outbound_waiting_reply" ||
        currentStep === "queue_only");
    if (isColdOutbound) {
      outboundColdExcluded += 1;
      continue;
    }

    const chInfo = resolveConversationChannelLabel(
      convId,
      row.whatsapp_connection_id ? String(row.whatsapp_connection_id) : null,
    );
    if (filters.channel && filters.channel !== "all" && chInfo.code !== filters.channel) {
      continue;
    }

    const approvedBy = parseObj(meta.approvedBy);
    const pendingApproval = parseObj(meta.pendingApproval);
    const accuracy = parseObj(meta.triageAccuracy);
    const aiSuggested =
      Object.keys(parseObj(accuracy.originalSuggestion)).length > 0
        ? parseObj(accuracy.originalSuggestion)
        : parseObj(accuracy.aiSuggested);
    const approvedOutcome = parseObj(accuracy.approvedOutcome);
    const handoffReceipt = parseObj(meta.handoffReceipt);

    const isNonLeadAutoClosed =
      Boolean(meta.nonLeadAutoClosed) ||
      Boolean(meta.optOutRequested) ||
      outcomeRaw === "resolved" ||
      outcomeRaw === "informative";

    let bucket: TriageBucketKey = "collecting";
    let bucketLabel = "Em Qualificação";
    const hasTransferTarget = Boolean(
      approvedBy.operatorId ||
        handoffReceipt.operatorId ||
        meta.allocatedOperatorId ||
        meta.targetOperatorId,
    );

    if (outcomeRaw === "transferred" && hasTransferTarget) {
      bucket = "transferred";
      bucketLabel = "Transferido";
    } else if (outcomeRaw === "awaiting_approval" || currentStep === "awaiting_approval") {
      bucket = "awaiting_approval";
      bucketLabel = "Aguardando Aprovação SDR";
    } else if (isNonLeadAutoClosed) {
      bucket = "auto_closed_non_lead";
      bucketLabel = "Auto-Descartado / Informativo";
    } else if (outcomeRaw === "abandoned" || outcomeRaw === "no_response") {
      bucket = "abandoned";
      bucketLabel = "Abandonado / Sem Resposta";
    } else if (outcomeRaw === "stopped" || outcomeRaw === "completed" || outcomeRaw === "dismissed") {
      bucket = "stopped_other";
      bucketLabel = "Encerrado Sem Transferência";
    }

    const targetOpId = String(
      approvedBy.operatorId ||
        handoffReceipt.operatorId ||
        meta.allocatedOperatorId ||
        meta.targetOperatorId ||
        row.conv_operator_id ||
        "",
    ).trim();
    const targetOperatorName =
      String(
        approvedBy.operatorName ||
          approvedOutcome.operatorName ||
          meta.allocatedOperatorName ||
          (targetOpId ? opNameById.get(targetOpId) : "") ||
          "",
      ).trim() || "—";

    if (filters.operatorId && targetOpId !== filters.operatorId) continue;

    const targetFunnel =
      String(
        approvedOutcome.targetFunnel ||
          approvedBy.targetFunnel ||
          meta.targetFunnel ||
          pendingApproval.suggestedFunnel ||
          readCollected(collected, ["SETOR / FUNIL DE DESTINO"]) ||
          "",
      ).trim() || "—";

    const machineOfInterest =
      String(
        approvedOutcome.machineOfInterest ||
          pendingApproval.suggestedMachineOfInterest ||
          readCollected(collected, [
            "MÁQUINA / PEÇA / INTERESSE",
            "MAQUINA / PECA / INTERESSE",
            "MÁQUINA DE INTERESSE",
            "maquina",
          ]) ||
          "",
      ).trim();

    const rawLine = String(
      approvedOutcome.semiPersonnalite ||
        pendingApproval.suggestedLine ||
        aiSuggested.line ||
        "",
    ).trim();
    const line =
      rawLine === "SEMI-INDUSTRIAL"
        ? "Semi"
        : rawLine === "PERSONNALITE"
          ? "Personnalité"
          : rawLine;

    // Completude dos 5 campos essenciais da triagem
    const coreFilled = [
      readCollected(collected, ["NOME COMPLETO", "nome"]) || String(row.contact_name || ""),
      readCollected(collected, ["EMPRESA", "empresa"]) || String(row.account_name || ""),
      readCollected(collected, ["CNPJ OU CPF", "CNPJ", "CPF"]),
      machineOfInterest,
      readCollected(collected, ["APLICAÇÃO / PRODUTO", "VOLUME / PRODUÇÃO", "VOLUME"]),
    ].filter((v) => v && v.trim().length > 0).length;
    const fieldsCompletionPct = Math.round((coreFilled / 5) * 100);

    // Assertividade HITL
    const hasHitlReview = Boolean(
      approvedBy.operatorId ||
        approvedBy.operatorName ||
        approvedBy.approvedByName ||
        Object.keys(accuracy).length > 0,
    );
    const approvedByName = cleanApprovalActorName(
      String(approvedBy.operatorName || approvedBy.approvedByName || approvedBy.by || ""),
    );
    const aiSuggestedSector = String(
      aiSuggested.sectorName ||
        aiSuggested.targetFunnel ||
        aiSuggested.sector ||
        pendingApproval.suggestedSectorName ||
        pendingApproval.suggestedFunnel ||
        "",
    ).trim();
    const sdrApprovedSector = String(
      approvedOutcome.sectorName ||
        approvedOutcome.targetFunnel ||
        approvedBy.targetFunnel ||
        targetFunnel ||
        "",
    ).trim();
    const aiSuggestedLine = String(
      aiSuggested.semiPersonnalite || aiSuggested.machineLine || aiSuggested.line || "",
    ).trim();
    const sdrApprovedLine = String(approvedOutcome.semiPersonnalite || line || "").trim();
    const aiSuggestedOperator = String(
      aiSuggested.operatorName || pendingApproval.suggestedOperatorName || "",
    ).trim();
    const sdrApprovedOperator = String(
      approvedOutcome.operatorName || approvedBy.operatorName || targetOperatorName || "",
    ).trim();

    const sectorMatched =
      typeof accuracy.sectorMatched === "boolean"
        ? accuracy.sectorMatched
        : hasHitlReview && aiSuggestedSector && sdrApprovedSector
          ? normalizeRodizioPolicyText(aiSuggestedSector) ===
            normalizeRodizioPolicyText(sdrApprovedSector)
          : null;
    const lineMatched =
      typeof accuracy.lineMatched === "boolean"
        ? accuracy.lineMatched
        : hasHitlReview && aiSuggestedLine && sdrApprovedLine
          ? normalizeRodizioPolicyText(aiSuggestedLine) ===
            normalizeRodizioPolicyText(sdrApprovedLine)
          : null;
    const operatorMatched =
      typeof accuracy.operatorMatched === "boolean"
        ? accuracy.operatorMatched
        : hasHitlReview && aiSuggestedOperator && sdrApprovedOperator
          ? normalizeRodizioPolicyText(aiSuggestedOperator) ===
            normalizeRodizioPolicyText(sdrApprovedOperator)
          : null;

    const divergedFields = Array.isArray(accuracy.divergedFields)
      ? accuracy.divergedFields.map((x) => String(x))
      : [
          ...(sectorMatched === false ? ["sector"] : []),
          ...(lineMatched === false ? ["line"] : []),
          ...(operatorMatched === false ? ["operator"] : []),
        ];
    const isDivergent =
      typeof accuracy.diverged === "boolean"
        ? accuracy.diverged
        : hasHitlReview && (sectorMatched === false || lineMatched === false || operatorMatched === false);

    const divergenceReasonLabel = String(
      accuracy.divergenceReasonLabel || approvedBy.reasonLabel || "",
    ).trim();
    const divergenceNote = String(accuracy.divergenceNote || approvedBy.note || "").trim();
    const formattedDivergenceReason = String(
      accuracy.formattedDivergenceReason ||
        approvedBy.formattedReason ||
        (divergenceReasonLabel && divergenceNote
          ? `${divergenceReasonLabel} — ${divergenceNote}`
          : divergenceReasonLabel || divergenceNote),
    ).trim();
    const hasJustification = Boolean(
      formattedDivergenceReason &&
        !/^classifica[cç][aã]o autom[aá]tica/i.test(formattedDivergenceReason),
    );
    const hadClassificationOnApproval = Boolean(
      sdrApprovedLine && !/^(—|indefinido|nao se aplica)/i.test(normalizeRodizioPolicyText(sdrApprovedLine)),
    );

    const isSdrPull =
      hasHitlReview &&
      normalizeRodizioPolicyText(sdrApprovedSector).includes("sdr") &&
      !normalizeRodizioPolicyText(aiSuggestedSector).includes("sdr");

    let hitlVerdict = "—";
    if (hasHitlReview) {
      if (sectorMatched === true && operatorMatched === true && lineMatched !== false) {
        hitlVerdict = "Acerto Total (IA = SDR)";
      } else if (sectorMatched === true && operatorMatched === false) {
        hitlVerdict = "Troca de Operador (Mesmo Setor)";
      } else if (isSdrPull) {
        hitlVerdict = "Puxada p/ SDR";
      } else if (sectorMatched === false || lineMatched === false) {
        hitlVerdict = "Divergência de Setor/Linha";
      } else {
        hitlVerdict = "Aprovado no Painel";
      }
    }

    const closeReason = String(
      meta.closeReason ||
        meta.stopReason ||
        meta.dismissReason ||
        (meta.optOutRequested ? "Opt-out / Recusa" : "") ||
        (isNonLeadAutoClosed ? "Descarte limpo / Informativo" : "") ||
        "",
    ).trim();

    const isSiteToWhatsappBridge = Boolean(
      meta.migratedFromSite ||
        meta.siteToWhatsappHandoff ||
        meta.sourceChannel === "site_bridge" ||
        (chInfo.code === "site" && Boolean(meta.whatsappConversationId)),
    );

    const startedMs = parseTimestampSafeMs(row.started_at) ?? now.getTime();
    const startedIso = new Date(startedMs).toISOString();
    const brtStart = formatUtcIsoToBrtParts(startedIso);
    const compMs = parseTimestampSafeMs(row.completed_at);
    const completedAtBrt = compMs ? formatUtcIsoToBrtParts(new Date(compMs).toISOString()).full : "—";

    // Item 17 / N7 — Dois Relógios (Relógio A = Fagner; Relógio B = fila pré-vendas em tempo útil BRT)
    const approvalPreparedMs = parseTimestampSafeMs(
      accuracy.approvalPreparedAt ||
        meta.approvalPreparedAt ||
        pendingApproval.preparedAt ||
        meta.handoffPreparedAt,
    );
    const approvedAtMs = parseTimestampSafeMs(
      approvedBy.approvedAt || accuracy.recordedAt || handoffReceipt.committedAt || row.completed_at,
    );
    const fagnerDurationSeconds =
      approvalPreparedMs && approvalPreparedMs >= startedMs
        ? Math.round((approvalPreparedMs - startedMs) / 1000)
        : null;
    const approvalQueueWaitBusinessSeconds =
      hasHitlReview && approvalPreparedMs && approvedAtMs && approvedAtMs >= approvalPreparedMs
        ? computeBusinessSecondsBetween(approvalPreparedMs, approvedAtMs)
        : null;
    const approvalEntryBand = approvalPreparedMs
      ? classifyBrtQueueEntryBand(approvalPreparedMs)
      : null;

    const clientName =
      readCollected(collected, ["NOME COMPLETO", "nome"]) ||
      String(row.contact_name || "").trim() ||
      "Lead";
    const companyName =
      readCollected(collected, ["EMPRESA", "empresa"]) ||
      String(row.account_name || "").trim();
    const phone = formatPhoneBrReadable(
      String(row.contact_phone_primary || row.contact_phone || ""),
    );

    const dealId = String(row.linked_deal_id || meta.dealId || "").trim();
    const convUrl = convId
      ? appOrigin
        ? `${appOrigin}/chat/${encodeURIComponent(convId)}`
        : `/chat/${encodeURIComponent(convId)}`
      : "";
    const dealUrl = dealId
      ? appOrigin
        ? `${appOrigin}/crm/deals/${encodeURIComponent(dealId)}?from=valentina`
        : `/crm/deals/${encodeURIComponent(dealId)}?from=valentina`
      : "";
    const triageUrl = convId
      ? appOrigin
        ? `${appOrigin}/ia/sdr?conversationId=${encodeURIComponent(convId)}`
        : `/ia/sdr?conversationId=${encodeURIComponent(convId)}`
      : "";

    if (normalizedSearch) {
      const hay = normalizeRodizioPolicyText(
        [
          clientName,
          companyName,
          phone,
          machineOfInterest,
          targetFunnel,
          targetOperatorName,
          approvedByName,
          closeReason,
        ].join(" "),
      );
      if (!hay.includes(normalizedSearch)) continue;
    }

    sessions.push({
      flowId: String(row.flow_id),
      startedAtIso: startedIso,
      startedAtBrt: brtStart.full,
      dateBrt: brtStart.date,
      completedAtBrt,
      clientName,
      phone,
      companyName,
      channel: chInfo.code,
      channelLabel: chInfo.label,
      isSiteToWhatsappBridge,
      bucket,
      bucketLabel,
      outcomeRaw: outcomeRaw || "em_andamento",
      currentStep,
      closeReason,
      machineOfInterest,
      line,
      targetFunnel,
      targetOperatorName,
      fieldsCompletionPct,
      hasHitlReview,
      approvedByName: approvedByName || "—",
      aiSuggestedSector: aiSuggestedSector || "—",
      sdrApprovedSector: sdrApprovedSector || "—",
      aiSuggestedLine: aiSuggestedLine || "—",
      sdrApprovedLine: sdrApprovedLine || "—",
      aiSuggestedOperator: aiSuggestedOperator || "—",
      sdrApprovedOperator: sdrApprovedOperator || "—",
      sectorMatched,
      lineMatched,
      operatorMatched,
      hitlVerdict,
      isDivergent,
      divergedFields,
      divergenceReasonLabel,
      divergenceNote,
      formattedDivergenceReason,
      hasJustification,
      hadClassificationOnApproval,
      fagnerDurationSeconds,
      approvalQueueWaitBusinessSeconds,
      approvalEntryBand,
      conversationId: convId,
      dealId,
      conversationUrl: convUrl,
      dealUrl,
      triageUrl,
    });
  }

  const total = sessions.length;
  const bucketDefs: Array<{ key: TriageBucketKey; label: string }> = [
    { key: "transferred", label: "Transferido" },
    { key: "awaiting_approval", label: "Aguardando Aprovação SDR" },
    { key: "collecting", label: "Em Qualificação" },
    { key: "auto_closed_non_lead", label: "Auto-Descartado / Informativo" },
    { key: "abandoned", label: "Abandonado / Sem Resposta" },
    { key: "stopped_other", label: "Encerrado Sem Transferência" },
  ];
  const byBucket = bucketDefs.map((b) => {
    const count = sessions.filter((s) => s.bucket === b.key).length;
    return {
      bucketKey: b.key,
      label: b.label,
      count,
      sharePct: total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0,
    };
  });

  const funnelMap = new Map<string, { count: number; transferred: number }>();
  const reasonMap = new Map<string, number>();
  const dayMap = new Map<
    string,
    { dateBrt: string; dateYmd: string; engaged: number; transferred: number; autoClosed: number; abandoned: number }
  >();

  for (const s of sessions) {
    const f = funnelMap.get(s.targetFunnel) ?? { count: 0, transferred: 0 };
    f.count += 1;
    if (s.bucket === "transferred") f.transferred += 1;
    funnelMap.set(s.targetFunnel, f);

    if (s.closeReason) {
      reasonMap.set(s.closeReason, (reasonMap.get(s.closeReason) ?? 0) + 1);
    }

    const ymd = s.dateBrt.split("/").reverse().join("-");
    const d = dayMap.get(ymd) ?? {
      dateBrt: s.dateBrt,
      dateYmd: ymd,
      engaged: 0,
      transferred: 0,
      autoClosed: 0,
      abandoned: 0,
    };
    d.engaged += 1;
    if (s.bucket === "transferred") d.transferred += 1;
    if (s.bucket === "auto_closed_non_lead") d.autoClosed += 1;
    if (s.bucket === "abandoned") d.abandoned += 1;
    dayMap.set(ymd, d);
  }

  const hitlRows = sessions.filter((s) => s.hasHitlReview);
  const sectorEvaluated = hitlRows.filter((h) => h.sectorMatched !== null);
  const lineEvaluated = hitlRows.filter((h) => h.lineMatched !== null);
  const opEvaluated = hitlRows.filter((h) => h.operatorMatched !== null);

  const divergentRows = hitlRows.filter((h) => h.isDivergent);
  const hitlWithoutJustificationCount = divergentRows.filter((h) => !h.hasJustification).length;
  const hitlWithoutClassificationCount = hitlRows.filter((h) => !h.hadClassificationOnApproval).length;
  const clockAValues = sessions
    .map((s) => s.fagnerDurationSeconds)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
  const clockBValues = hitlRows
    .map((h) => h.approvalQueueWaitBusinessSeconds)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
  const clockBBusinessValues = hitlRows
    .filter((h) => h.approvalEntryBand === "business_hours")
    .map((h) => h.approvalQueueWaitBusinessSeconds)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
  const clockBAfterHoursValues = hitlRows
    .filter((h) => h.approvalEntryBand === "after_hours")
    .map((h) => h.approvalQueueWaitBusinessSeconds)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
  const clockBWeekendValues = hitlRows
    .filter((h) => h.approvalEntryBand === "weekend")
    .map((h) => h.approvalQueueWaitBusinessSeconds)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);

  const transferredCount = sessions.filter((s) => s.bucket === "transferred").length;
  const avgFieldsCompletionPct =
    total > 0
      ? Math.round(sessions.reduce((sum, s) => sum + s.fieldsCompletionPct, 0) / total)
      : 0;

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
      totalEngagedSessions: total,
      outboundColdExcluded,
      transferredCount,
      transferRatePct: total > 0 ? Number(((transferredCount / total) * 100).toFixed(1)) : 0,
      awaitingApprovalCount: sessions.filter((s) => s.bucket === "awaiting_approval").length,
      collectingCount: sessions.filter((s) => s.bucket === "collecting").length,
      autoClosedNonLeadCount: sessions.filter((s) => s.bucket === "auto_closed_non_lead").length,
      abandonedCount: sessions.filter((s) => s.bucket === "abandoned").length,
      siteSessionsCount: sessions.filter((s) => s.channel === "site").length,
      siteToWhatsappBridgeCount: sessions.filter((s) => s.isSiteToWhatsappBridge).length,
      avgFieldsCompletionPct,
      hitlReviewedCount: hitlRows.length,
      hitlSectorAccuracyPct:
        sectorEvaluated.length > 0
          ? Number(
              ((sectorEvaluated.filter((h) => h.sectorMatched).length / sectorEvaluated.length) * 100).toFixed(1),
            )
          : 0,
      hitlLineAccuracyPct:
        lineEvaluated.length > 0
          ? Number(
              ((lineEvaluated.filter((h) => h.lineMatched).length / lineEvaluated.length) * 100).toFixed(1),
            )
          : 0,
      hitlOperatorAccuracyPct:
        opEvaluated.length > 0
          ? Number(
              ((opEvaluated.filter((h) => h.operatorMatched).length / opEvaluated.length) * 100).toFixed(1),
            )
          : 0,
      hitlFullMatchCount: hitlRows.filter((h) => h.hitlVerdict === "Acerto Total (IA = SDR)").length,
      hitlSdrPullCount: hitlRows.filter((h) => h.hitlVerdict === "Puxada p/ SDR").length,
      hitlDivergenceCount: divergentRows.length,
      hitlDivergenceRatePct:
        hitlRows.length > 0 ? Number(((divergentRows.length / hitlRows.length) * 100).toFixed(1)) : 0,
      hitlWithoutJustificationCount,
      hitlWithoutJustificationPct:
        divergentRows.length > 0
          ? Number(((hitlWithoutJustificationCount / divergentRows.length) * 100).toFixed(1))
          : 0,
      hitlWithoutClassificationCount,
      hitlWithoutClassificationPct:
        hitlRows.length > 0
          ? Number(((hitlWithoutClassificationCount / hitlRows.length) * 100).toFixed(1))
          : 0,
      clockAFagnerMedianSeconds: computeMedian(clockAValues),
      clockBApprovalBusinessMedianSeconds: computeMedian(clockBValues),
      clockBApprovalBusinessAvgSeconds:
        clockBValues.length > 0
          ? Math.round(clockBValues.reduce((sum, v) => sum + v, 0) / clockBValues.length)
          : null,
      clockBOver1hCount: clockBValues.filter((v) => v > 3600).length,
      clockBOver6hCount: clockBValues.filter((v) => v > 6 * 3600).length,
      clockBBusinessHoursMedianSeconds: computeMedian(clockBBusinessValues),
      clockBAfterHoursMedianSeconds: computeMedian(clockBAfterHoursValues),
      clockBWeekendMedianSeconds: computeMedian(clockBWeekendValues),
    },
    byBucket,
    byTargetFunnel: Array.from(funnelMap.entries())
      .map(([funnel, v]) => ({
        funnel,
        count: v.count,
        transferred: v.transferred,
        sharePct: total > 0 ? Number(((v.count / total) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.count - a.count),
    byCloseReason: Array.from(reasonMap.entries())
      .map(([reason, count]) => ({
        reason,
        count,
        sharePct: total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.count - a.count),
    byDay: Array.from(dayMap.values())
      .sort((a, b) => a.dateYmd.localeCompare(b.dateYmd))
      .map((d) => ({
        ...d,
        transferRatePct: d.engaged > 0 ? Number(((d.transferred / d.engaged) * 100).toFixed(1)) : 0,
      })),
    hitlRows,
    sessions,
  };
}

export async function previewTriageFunnelHitlReport(
  tenantId: string,
  rawFilters: Partial<ExecutiveReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<ExecutiveReportPreviewResult> {
  const ds = await buildTriageFunnelHitlDataset(tenantId, rawFilters, options);
  const sample = ds.sessions.slice(0, 25);

  return {
    reportId: "triage_funnel_hitl",
    tenantId: ds.tenantId,
    aiPersonaName: ds.aiPersonaName,
    periodLabel: ds.periodLabel,
    dateFrom: ds.dateFrom,
    dateTo: ds.dateTo,
    totalRows: ds.summary.totalEngagedSessions,
    xlsxAllowed: ds.summary.totalEngagedSessions <= EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    xlsxMaxRows: EXECUTIVE_REPORT_XLSX_MAX_ROWS,
    kpis: [
      {
        id: "engaged",
        label: "Sessões Engajadas",
        value: ds.summary.totalEngagedSessions.toLocaleString("pt-BR"),
        sublabel: `${ds.summary.outboundColdExcluded.toLocaleString("pt-BR")} outbound frio separado`,
        highlight: true,
      },
      {
        id: "transferred",
        label: "Transferidos",
        value: `${ds.summary.transferredCount.toLocaleString("pt-BR")} (${ds.summary.transferRatePct}%)`,
        sublabel: `${ds.summary.awaitingApprovalCount} aguardando SDR`,
      },
      {
        id: "hitl_sector",
        label: "Assertividade Setor HITL",
        value: `${ds.summary.hitlSectorAccuracyPct}%`,
        sublabel: `${ds.summary.hitlReviewedCount} aprovações avaliadas`,
      },
      {
        id: "hitl_line",
        label: "Assertividade Linha",
        value: `${ds.summary.hitlLineAccuracyPct}%`,
        sublabel: `Divergências: ${ds.summary.hitlDivergenceCount} (${ds.summary.hitlWithoutJustificationCount} s/ justif.)`,
      },
      {
        id: "clock_b",
        label: "Fila SDR (Relógio B Útil)",
        value: formatDurationPtBr(ds.summary.clockBApprovalBusinessMedianSeconds),
        sublabel: `Média: ${formatDurationPtBr(ds.summary.clockBApprovalBusinessAvgSeconds)} · >1h: ${ds.summary.clockBOver1hCount}`,
      },
      {
        id: "completion",
        label: "Completude / Classif.",
        value: `${ds.summary.avgFieldsCompletionPct}%`,
        sublabel: `S/ classif. aprov.: ${ds.summary.hitlWithoutClassificationCount} · Site→WA: ${ds.summary.siteToWhatsappBridgeCount}`,
      },
    ],
    rankingTitle: "Funil de Triagem por Desfecho",
    rankingColumns: [
      { key: "label", label: "Etapa / Desfecho", bold: true },
      { key: "count", label: "Sessões", align: "center", mono: true, bold: true },
      { key: "share", label: "% do Total", align: "center", mono: true },
    ],
    rankingRows: ds.byBucket.map((b) => ({
      label: b.label,
      count: b.count,
      share: `${b.sharePct}%`,
    })),
    sampleTitle: `Amostra de Sessões de Triagem (${sample.length} de ${ds.sessions.length})`,
    sampleColumns: [
      { key: "started", label: "Início (BRT)", mono: true },
      { key: "client", label: "Cliente / Empresa", bold: true },
      { key: "channel", label: "Canal" },
      { key: "bucket", label: "Desfecho", isBadge: true },
      { key: "funnel", label: "Funil / Máquina" },
      { key: "hitl", label: "Decisão HITL" },
    ],
    sampleRows: sample.map((s) => ({
      id: s.flowId,
      cells: {
        started: s.startedAtBrt,
        client: s.companyName ? `${s.clientName} · ${s.companyName}` : s.clientName,
        channel: s.channelLabel,
        bucket: s.bucketLabel,
        funnel: s.machineOfInterest ? `${s.targetFunnel} · ${s.machineOfInterest}` : s.targetFunnel,
        hitl: s.hitlVerdict,
      },
      links: [
        ...(s.dealUrl ? [{ label: "Card", url: s.dealUrl, kind: "deal" as const }] : []),
        ...(s.conversationUrl ? [{ label: "Chat", url: s.conversationUrl, kind: "chat" as const }] : []),
        ...(s.triageUrl ? [{ label: "Triagem", url: s.triageUrl, kind: "triage" as const }] : []),
      ],
    })),
    availableSectors: [],
    availableOperators: [],
    availablePipelines: [],
    availableSources: [],
    availableCampaigns: [],
  };
}

export async function generateTriageFunnelHitlXlsxBuffer(
  ds: TriageFunnelHitlDataset,
  generatedByName: string,
): Promise<Buffer> {
  return buildExecutiveWorkbookBuffer({
    creator: `${ds.companyName} — ${ds.aiPersonaName}`,
    sheets: [
      {
        name: "Resumo Executivo",
        tabColorArgb: "FF7C3AED",
        bannerTitle: `FUNIL DE TRIAGEM IA & ASSERTIVIDADE HITL (${ds.aiPersonaName.toUpperCase()})`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Gerado em ${ds.generatedAtBrt} BRT por ${generatedByName}`,
        guideText:
          "Como ler este relatório: analisa todas as sessões engajadas pela IA (WhatsApp + Site), excluindo disparos outbound frios sem resposta para refletir a taxa de conversão real. A aba 'Assertividade HITL' compara o que a IA sugeriu (Setor, Linha e Operador) com a aprovação final do SDR humano.",
        kpis: [
          { label: "Sessões Engajadas", value: ds.summary.totalEngagedSessions, sublabel: `${ds.summary.outboundColdExcluded} outbound frio fora`, numFmt: "#,##0", accentArgb: "FF7C3AED" },
          { label: "Transferidos", value: ds.summary.transferredCount, sublabel: `Taxa real: ${ds.summary.transferRatePct}%`, numFmt: "#,##0", accentArgb: "FF059669" },
          { label: "Assert. Setor HITL", value: `${ds.summary.hitlSectorAccuracyPct}%`, sublabel: `${ds.summary.hitlReviewedCount} aprovações`, accentArgb: "FF2563EB" },
          { label: "Divergências HITL", value: ds.summary.hitlDivergenceCount, sublabel: `${ds.summary.hitlWithoutJustificationCount} s/ justificativa · ${ds.summary.hitlWithoutClassificationCount} s/ classif.`, numFmt: "#,##0", accentArgb: "FFDC2626" },
          { label: "Fila SDR (Relógio B Útil)", value: formatDurationPtBr(ds.summary.clockBApprovalBusinessMedianSeconds), sublabel: `Média ${formatDurationPtBr(ds.summary.clockBApprovalBusinessAvgSeconds)} · >1h: ${ds.summary.clockBOver1hCount} · >6h: ${ds.summary.clockBOver6hCount}`, accentArgb: "FF1E3A8A" },
          { label: "Completude Média", value: `${ds.summary.avgFieldsCompletionPct}%`, sublabel: `Relógio A med.: ${formatDurationPtBr(ds.summary.clockAFagnerMedianSeconds)} · Site→WA: ${ds.summary.siteToWhatsappBridgeCount}`, accentArgb: "FF0F766E" },
        ],
        sections: [
          {
            title: "1. FUNIL CONSOLIDADO POR DESFECHO",
            columns: [
              { header: "Desfecho / Etapa do Funil", width: 34, bold: true },
              { header: "Sessões", width: 16, align: "center", numFmt: "#,##0", bold: true },
              { header: "% do Total", width: 14, align: "center", numFmt: "0.0%" },
            ],
            rows: ds.byBucket.map((b) => [
              { value: b.label, badge: bucketBadge(b.bucketKey) },
              b.count,
              b.sharePct / 100,
            ]),
          },
          {
            title: "2. DISTRIBUIÇÃO POR FUNIL / SETOR DE DESTINO",
            columns: [
              { header: "Funil / Setor Alvo", width: 32, bold: true },
              { header: "Sessões Totais", width: 16, align: "center", numFmt: "#,##0" },
              { header: "Efetivamente Transferidos", width: 22, align: "center", numFmt: "#,##0", bold: true },
              { header: "% do Volume", width: 14, align: "center", numFmt: "0.0%" },
            ],
            rows: ds.byTargetFunnel.map((f) => [f.funnel, f.count, f.transferred, f.sharePct / 100]),
          },
        ],
      },
      {
        name: "Assertividade HITL",
        tabColorArgb: "FF2563EB",
        bannerTitle: `AUDITORIA DE ASSERTIVIDADE HITL — IA × APROVAÇÃO SDR (${ds.hitlRows.length})`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Comparativo entre sugestão da IA e decisão final humana`,
        freezeRows: 4,
        freezeCols: 3,
        sections: [
          {
            enableAutoFilter: true,
            emptyMessage: "Nenhuma aprovação HITL encontrada no período.",
            columns: [
              { header: "Data (BRT)", width: 19, align: "center" },
              { header: "Cliente", width: 24, bold: true },
              { header: "Empresa", width: 26, wrapText: true },
              { header: "SDR Aprovador", width: 22 },
              { header: "Veredito HITL", width: 26, align: "center" },
              { header: "Setor IA", width: 20 },
              { header: "Setor SDR", width: 20, bold: true },
              { header: "Linha IA", width: 16, align: "center" },
              { header: "Linha SDR", width: 16, align: "center" },
              { header: "Operador IA", width: 22 },
              { header: "Operador SDR", width: 22, bold: true },
              { header: "Justificativa R2", width: 34, wrapText: true },
              { header: "Classificado?", width: 15, align: "center" },
              { header: "Relógio A (IA)", width: 16, align: "center" },
              { header: "Relógio B (Útil BRT)", width: 19, align: "center" },
              { header: "Faixa Entrada", width: 18, align: "center" },
              { header: "Máquina", width: 30, wrapText: true },
              { header: "Link da Triagem", width: 40 },
              { header: "Link do Card", width: 40 },
            ],
            rows: ds.hitlRows.map((h) => [
              h.startedAtBrt,
              h.clientName,
              h.companyName || "—",
              h.approvedByName,
              {
                value: h.hitlVerdict,
                badge:
                  h.hitlVerdict === "Acerto Total (IA = SDR)"
                    ? "success"
                    : h.hitlVerdict.startsWith("Divergência")
                      ? "danger"
                      : h.hitlVerdict === "Puxada p/ SDR"
                        ? "purple"
                        : "warning",
              },
              h.aiSuggestedSector,
              h.sdrApprovedSector,
              h.aiSuggestedLine,
              h.sdrApprovedLine,
              h.aiSuggestedOperator,
              h.sdrApprovedOperator,
              h.formattedDivergenceReason || (h.isDivergent ? "Sem justificativa" : "—"),
              h.hadClassificationOnApproval
                ? { value: "Sim", badge: "success" }
                : { value: "Sem classif.", badge: "danger" },
              formatDurationPtBr(h.fagnerDurationSeconds),
              formatDurationPtBr(h.approvalQueueWaitBusinessSeconds),
              formatQueueEntryBandLabel(h.approvalEntryBand),
              h.machineOfInterest || "—",
              h.triageUrl ? { text: h.triageUrl, hyperlink: h.triageUrl, tooltip: "Abrir Triagem" } : "—",
              h.dealUrl ? { text: h.dealUrl, hyperlink: h.dealUrl, tooltip: "Abrir Card CRM" } : "—",
            ]),
          },
        ],
      },
      {
        name: "Sessões Detalhadas",
        tabColorArgb: "FF059669",
        bannerTitle: `SESSÕES ENGAJADAS DE TRIAGEM IA (${ds.sessions.length} registros)`,
        bannerSubtitle: `Período: ${ds.periodLabel} • Inclui status, completude de dados, motivo de encerramento e links`,
        freezeRows: 4,
        freezeCols: 3,
        sections: [
          {
            enableAutoFilter: true,
            columns: [
              { header: "Início (BRT)", width: 19, align: "center" },
              { header: "Conclusão (BRT)", width: 19, align: "center" },
              { header: "Cliente", width: 24, bold: true },
              { header: "Telefone", width: 19 },
              { header: "Empresa", width: 26, wrapText: true },
              { header: "Canal", width: 19 },
              { header: "Ponte Site→WA", width: 14, align: "center" },
              { header: "Desfecho", width: 24, align: "center" },
              { header: "Completude", width: 13, align: "center", numFmt: "0%" },
              { header: "Máquina / Interesse", width: 32, wrapText: true },
              { header: "Linha", width: 14, align: "center" },
              { header: "Funil Destino", width: 20 },
              { header: "Operador Destino", width: 22 },
              { header: "Motivo / Observação", width: 28, wrapText: true },
              { header: "Link da Conversa", width: 40 },
              { header: "Link do Card", width: 40 },
            ],
            rows: ds.sessions.map((s) => [
              s.startedAtBrt,
              s.completedAtBrt,
              s.clientName,
              s.phone,
              s.companyName || "—",
              s.channelLabel,
              s.isSiteToWhatsappBridge ? { value: "Sim", badge: "info" } : "Não",
              { value: s.bucketLabel, badge: bucketBadge(s.bucket) },
              s.fieldsCompletionPct / 100,
              s.machineOfInterest || "—",
              s.line || "—",
              s.targetFunnel,
              s.targetOperatorName,
              s.closeReason || "—",
              s.conversationUrl
                ? { text: s.conversationUrl, hyperlink: s.conversationUrl, tooltip: "Abrir Conversa" }
                : "—",
              s.dealUrl ? { text: s.dealUrl, hyperlink: s.dealUrl, tooltip: "Abrir Card" } : "—",
            ]),
          },
        ],
      },
      {
        name: "Descartes & Evolução Diária",
        tabColorArgb: "FFD97706",
        bannerTitle: `MOTIVOS DE DESCARTE & EVOLUÇÃO DIÁRIA DA TRIAGEM — ${ds.periodLabel}`,
        bannerSubtitle: `Volume diário engajado vs. transferido e motivos de encerramento sem transferência`,
        sections: [
          {
            title: "1. EVOLUÇÃO DIÁRIA DO FUNIL DE TRIAGEM",
            headerBgArgb: "FF065F46",
            columns: [
              { header: "Data (BRT)", width: 15, align: "center", bold: true },
              { header: "Engajados", width: 14, align: "center", numFmt: "#,##0", bold: true },
              { header: "Transferidos", width: 15, align: "center", numFmt: "#,##0" },
              { header: "Taxa Transf.", width: 14, align: "center", numFmt: "0.0%" },
              { header: "Auto-Descartados", width: 18, align: "center", numFmt: "#,##0" },
              { header: "Abandonados", width: 15, align: "center", numFmt: "#,##0" },
            ],
            rows: ds.byDay.map((d) => [
              d.dateBrt,
              d.engaged,
              d.transferred,
              d.transferRatePct / 100,
              d.autoClosed,
              d.abandoned,
            ]),
          },
          {
            title: "2. RANKING DE MOTIVOS DE DESCARTE / ENCERRAMENTO",
            headerBgArgb: "FF92400E",
            columns: [
              { header: "Motivo Registrado", width: 42, bold: true },
              { header: "Ocorrências", width: 16, align: "center", numFmt: "#,##0" },
              { header: "% das Sessões", width: 16, align: "center", numFmt: "0.0%" },
            ],
            rows: ds.byCloseReason.map((r) => [r.reason, r.count, r.sharePct / 100]),
          },
        ],
      },
    ],
  });
}

export function generateTriageFunnelHitlCsvString(ds: TriageFunnelHitlDataset): string {
  return generateCsvStringFromTabular(
    [
      "Início (BRT)",
      "Conclusão (BRT)",
      "Cliente",
      "Telefone",
      "Empresa",
      "Canal",
      "Ponte Site->WA",
      "Desfecho",
      "Completude (%)",
      "Máquina / Interesse",
      "Linha",
      "Funil Destino",
      "Operador Destino",
      "SDR Aprovador",
      "Veredito HITL",
      "Setor IA",
      "Setor SDR",
      "Divergência?",
      "Justificativa R2",
      "Classificado na Aprovação?",
      "Relógio A (Fagner)",
      "Relógio B (Fila Útil BRT)",
      "Faixa Entrada Fila",
      "Motivo / Observação",
      "Link Conversa",
      "Link Card",
    ],
    ds.sessions.map((s) => [
      s.startedAtBrt,
      s.completedAtBrt,
      s.clientName,
      s.phone,
      s.companyName,
      s.channelLabel,
      s.isSiteToWhatsappBridge ? "Sim" : "Não",
      s.bucketLabel,
      s.fieldsCompletionPct,
      s.machineOfInterest,
      s.line,
      s.targetFunnel,
      s.targetOperatorName,
      s.approvedByName,
      s.hitlVerdict,
      s.aiSuggestedSector,
      s.sdrApprovedSector,
      s.isDivergent ? "Sim" : "Não",
      s.formattedDivergenceReason,
      s.hasHitlReview ? (s.hadClassificationOnApproval ? "Sim" : "Não") : "—",
      formatDurationPtBr(s.fagnerDurationSeconds),
      formatDurationPtBr(s.approvalQueueWaitBusinessSeconds),
      formatQueueEntryBandLabel(s.approvalEntryBand),
      s.closeReason,
      s.conversationUrl,
      s.dealUrl,
    ]),
  );
}

export function generateTriageFunnelHitlJsonString(
  ds: TriageFunnelHitlDataset,
  generatedByName: string,
): string {
  return JSON.stringify(
    {
      report: "triage_funnel_hitl",
      generatedBy: generatedByName,
      ...ds,
    },
    null,
    2,
  );
}
