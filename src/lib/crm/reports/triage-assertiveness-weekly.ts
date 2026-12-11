import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { tenants } from "../../../db/schema";
import { getAiPersona } from "../../ai-persona";
import { runtimeSingleton } from "../../runtime-singleton";
import { dispatchWeeklyAssertivenessReportWebhook } from "../../webhooks/dispatcher";
import { formatDurationPtBr } from "../excel-report-kit";
import {
  buildTriageFunnelHitlDataset,
  formatQueueEntryBandLabel,
} from "./triage-funnel-hitl-report";

// ═══════════════════════════════════════════════════════════════════════════
// 📊 N7 — RESUMO SEMANAL CONTÍNUO DE ASSERTIVIDADE DO PRÉ-VENDAS
// Divergências do período, aprovações sem justificativa, passagens sem
// classificação e tempos de fila pela régua do Item 17 (tempo útil BRT 08h–18h).
// ═══════════════════════════════════════════════════════════════════════════

export interface TriageAssertivenessDigest {
  tenantId: string;
  aiPersonaName: string;
  weekKey: string;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  generatedAtIso: string;
  generatedAtBrt: string;
  summary: {
    totalEngagedSessions: number;
    hitlReviewedCount: number;
    hitlSectorAccuracyPct: number;
    hitlLineAccuracyPct: number;
    hitlOperatorAccuracyPct: number;
    hitlDivergenceCount: number;
    hitlDivergenceRatePct: number;
    hitlWithoutJustificationCount: number;
    hitlWithoutJustificationPct: number;
    hitlWithoutClassificationCount: number;
    hitlWithoutClassificationPct: number;
    clockAFagnerMedianLabel: string;
    clockBApprovalBusinessMedianLabel: string;
    clockBApprovalBusinessAvgLabel: string;
    clockBOver1hCount: number;
    clockBOver6hCount: number;
    clockBBusinessHoursMedianLabel: string;
    clockBAfterHoursMedianLabel: string;
    clockBWeekendMedianLabel: string;
  };
  divergences: Array<{
    flowId: string;
    startedAtBrt: string;
    clientName: string;
    companyName: string;
    approvedByName: string;
    hitlVerdict: string;
    divergedFields: string[];
    aiSuggestedSector: string;
    sdrApprovedSector: string;
    aiSuggestedLine: string;
    sdrApprovedLine: string;
    aiSuggestedOperator: string;
    sdrApprovedOperator: string;
    hasJustification: boolean;
    formattedDivergenceReason: string;
    hadClassificationOnApproval: boolean;
    clockBWaitBusinessLabel: string;
    entryBandLabel: string;
    triageUrl: string;
    dealUrl: string;
  }>;
  withoutClassificationSample: Array<{
    flowId: string;
    startedAtBrt: string;
    clientName: string;
    approvedByName: string;
    sdrApprovedSector: string;
    sdrApprovedOperator: string;
    dealUrl: string;
  }>;
}

function getBrtDateParts(date: Date): {
  year: number;
  month: number;
  day: number;
  dow: number;
  hour: number;
  ymd: string;
} {
  const BRT_OFFSET_MS = -3 * 60 * 60 * 1000;
  const brt = new Date(date.getTime() + BRT_OFFSET_MS);
  const year = brt.getUTCFullYear();
  const month = brt.getUTCMonth() + 1;
  const day = brt.getUTCDate();
  const dow = brt.getUTCDay();
  const hour = brt.getUTCHours();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    year,
    month,
    day,
    dow,
    hour,
    ymd: `${year}-${pad(month)}-${pad(day)}`,
  };
}

export function computeIsoWeekKeyBrt(date: Date = new Date()): string {
  const BRT_OFFSET_MS = -3 * 60 * 60 * 1000;
  const brt = new Date(date.getTime() + BRT_OFFSET_MS);
  const tmp = new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export async function buildTriageAssertivenessDigest(
  tenantId: string,
  options: {
    dateFrom?: string;
    dateTo?: string;
    days?: number;
    request?: Request;
    now?: Date;
  } = {},
): Promise<TriageAssertivenessDigest> {
  const now = options.now ?? new Date();
  const opDays =
    options.dateFrom || options.dateTo
      ? undefined
      : Math.min(Math.max(Number(options.days) || 7, 1), 90);

  const ds = await buildTriageFunnelHitlDataset(
    tenantId,
    {
      dateFrom: options.dateFrom,
      dateTo: options.dateTo,
      opDays,
    },
    { request: options.request, now },
  );

  const divergences = ds.hitlRows
    .filter((h) => h.isDivergent)
    .slice(0, 100)
    .map((h) => ({
      flowId: h.flowId,
      startedAtBrt: h.startedAtBrt,
      clientName: h.clientName,
      companyName: h.companyName,
      approvedByName: h.approvedByName,
      hitlVerdict: h.hitlVerdict,
      divergedFields: h.divergedFields,
      aiSuggestedSector: h.aiSuggestedSector,
      sdrApprovedSector: h.sdrApprovedSector,
      aiSuggestedLine: h.aiSuggestedLine,
      sdrApprovedLine: h.sdrApprovedLine,
      aiSuggestedOperator: h.aiSuggestedOperator,
      sdrApprovedOperator: h.sdrApprovedOperator,
      hasJustification: h.hasJustification,
      formattedDivergenceReason: h.formattedDivergenceReason || "Sem justificativa",
      hadClassificationOnApproval: h.hadClassificationOnApproval,
      clockBWaitBusinessLabel: formatDurationPtBr(h.approvalQueueWaitBusinessSeconds),
      entryBandLabel: formatQueueEntryBandLabel(h.approvalEntryBand),
      triageUrl: h.triageUrl,
      dealUrl: h.dealUrl,
    }));

  const withoutClassificationSample = ds.hitlRows
    .filter((h) => !h.hadClassificationOnApproval)
    .slice(0, 50)
    .map((h) => ({
      flowId: h.flowId,
      startedAtBrt: h.startedAtBrt,
      clientName: h.clientName,
      approvedByName: h.approvedByName,
      sdrApprovedSector: h.sdrApprovedSector,
      sdrApprovedOperator: h.sdrApprovedOperator,
      dealUrl: h.dealUrl,
    }));

  return {
    tenantId: ds.tenantId,
    aiPersonaName: ds.aiPersonaName,
    weekKey: computeIsoWeekKeyBrt(now),
    periodLabel: ds.periodLabel,
    dateFrom: ds.dateFrom,
    dateTo: ds.dateTo,
    generatedAtIso: ds.generatedAtIso,
    generatedAtBrt: ds.generatedAtBrt,
    summary: {
      totalEngagedSessions: ds.summary.totalEngagedSessions,
      hitlReviewedCount: ds.summary.hitlReviewedCount,
      hitlSectorAccuracyPct: ds.summary.hitlSectorAccuracyPct,
      hitlLineAccuracyPct: ds.summary.hitlLineAccuracyPct,
      hitlOperatorAccuracyPct: ds.summary.hitlOperatorAccuracyPct,
      hitlDivergenceCount: ds.summary.hitlDivergenceCount,
      hitlDivergenceRatePct: ds.summary.hitlDivergenceRatePct,
      hitlWithoutJustificationCount: ds.summary.hitlWithoutJustificationCount,
      hitlWithoutJustificationPct: ds.summary.hitlWithoutJustificationPct,
      hitlWithoutClassificationCount: ds.summary.hitlWithoutClassificationCount,
      hitlWithoutClassificationPct: ds.summary.hitlWithoutClassificationPct,
      clockAFagnerMedianLabel: formatDurationPtBr(ds.summary.clockAFagnerMedianSeconds),
      clockBApprovalBusinessMedianLabel: formatDurationPtBr(
        ds.summary.clockBApprovalBusinessMedianSeconds,
      ),
      clockBApprovalBusinessAvgLabel: formatDurationPtBr(
        ds.summary.clockBApprovalBusinessAvgSeconds,
      ),
      clockBOver1hCount: ds.summary.clockBOver1hCount,
      clockBOver6hCount: ds.summary.clockBOver6hCount,
      clockBBusinessHoursMedianLabel: formatDurationPtBr(
        ds.summary.clockBBusinessHoursMedianSeconds,
      ),
      clockBAfterHoursMedianLabel: formatDurationPtBr(ds.summary.clockBAfterHoursMedianSeconds),
      clockBWeekendMedianLabel: formatDurationPtBr(ds.summary.clockBWeekendMedianSeconds),
    },
    divergences,
    withoutClassificationSample,
  };
}

const weeklyDispatchState = runtimeSingleton("TriageWeeklyAssertivenessState", () => ({
  dispatchedWeekByTenant: new Map<string, string>(),
  timer: null as ReturnType<typeof setInterval> | null,
}));

/**
 * Executa o disparo semanal (segunda-feira >= 08h BRT) do resumo contínuo de assertividade
 * via webhook `triage.weekly_assertiveness_report` com idempotência por semana ISO + tenant.
 */
export async function runWeeklyAssertivenessDigestCheck(now: Date = new Date()): Promise<void> {
  const parts = getBrtDateParts(now);
  // Dispara apenas às segundas-feiras (dow === 1) entre 08h e 11h BRT
  if (parts.dow !== 1 || parts.hour < 8 || parts.hour > 11) return;

  const weekKey = computeIsoWeekKeyBrt(now);
  const allTenants = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.isActive, true))
    .catch(() => []);

  for (const t of allTenants) {
    if (getAiPersona(t.id).triagePolicy !== "industrial") continue;
    if (weeklyDispatchState.dispatchedWeekByTenant.get(t.id) === weekKey) continue;

    try {
      const digest = await buildTriageAssertivenessDigest(t.id, { days: 7, now });
      await dispatchWeeklyAssertivenessReportWebhook(t.id, {
        weekKey,
        periodLabel: digest.periodLabel,
        dateFrom: digest.dateFrom || "",
        dateTo: digest.dateTo || "",
        summary: digest.summary as unknown as Record<string, unknown>,
        topDivergences: digest.divergences.slice(0, 25) as unknown as Array<
          Record<string, unknown>
        >,
      });
      weeklyDispatchState.dispatchedWeekByTenant.set(t.id, weekKey);
    } catch (err) {
      console.warn(
        `[WeeklyAssertivenessDigest][${t.id}] Falha não-bloqueante ao gerar resumo semanal:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}

export function startWeeklyAssertivenessScheduler(): void {
  if (weeklyDispatchState.timer) return;
  weeklyDispatchState.timer = setInterval(() => {
    void runWeeklyAssertivenessDigestCheck().catch(() => {});
  }, 30 * 60_000);
  if (typeof weeklyDispatchState.timer.unref === "function") {
    weeklyDispatchState.timer.unref();
  }
}
