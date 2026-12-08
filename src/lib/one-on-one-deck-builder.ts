/**
 * one-on-one-deck-builder.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Construtor de dados + síntese narrativa via Vertex AI (feature: "sla_advisor")
 * para a Apresentação Executiva Mensal & Feedback Individual One-on-One (16:9).
 *
 * Inspirado fielmente na estrutura de 15 slides da Assistência Técnica,
 * adaptado para atendimento via Chat (Pós-Venda, Suporte Técnico, Peças,
 * Administrativo ou Comercial) com 100% isolamento multi-tenant e de escopo.
 */

import crypto from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  aiConversationAudits,
  aiMissingPartsSignals,
  conversations,
  messages,
  oneOnOneDecks,
  operators,
  responseTimeLogs,
  sectors,
} from "../db/schema";
import { getAiPersona } from "./ai-persona";
import {
  computeMedianSeconds,
  computeNpsSummary,
  computeSafeDeltaPct,
  resolveGestaoPeriod,
} from "./gestao-period";
import type { ResolvedGestaoScope } from "./gestao-scope";
import {
  buildMissingPartUniqueModelMap,
  pickPreferredPartDisplayName,
  resolveMissingPartGroupKey,
} from "./recurrence-taxonomy";

const CURRENT_DECK_PAYLOAD_VERSION = 2;

export function formatCriticalCaseNpsReason(npsScore: number | null | undefined): string {
  if (typeof npsScore !== "number" || !Number.isFinite(npsScore)) {
    return "Cliente frustrado";
  }
  if (npsScore <= 6) {
    return `NPS ${npsScore}/10 (Detrator)`;
  }
  if (npsScore <= 8) {
    return `NPS ${npsScore}/10 (Neutro · Atrito)`;
  }
  return `NPS ${npsScore}/10 (Atrito pontual)`;
}

export type DeckMode = "team" | "individual";

export interface OneOnOneOperatorSlide {
  operatorId: string;
  operatorName: string;
  operatorAvatar?: string | null;
  sectorName: string;
  handledCurrent: number;
  handledPrevious: number;
  handledDelta: number | null;
  sharePct: number;
  completedCurrent: number;
  slaPct: number | null;
  slaSampleCount: number;
  avgResponseSeconds: number | null;
  medianResponseSeconds: number | null;
  over24hCount: number;
  npsIndex: number | null;
  avgNps10: number | null;
  avgQaScore: number | null;
  auditedCount: number;
  promoters: number;
  passives: number;
  detractors: number;
  topCategories: Array<{ label: string; count: number }>;
  strengths: string;
  attention: string;
  focus: string;
}

export interface OneOnOneCriticalCase {
  conversationId: string;
  operatorId: string | null;
  operatorName: string;
  operatorAvatar?: string | null;
  contactName: string;
  categoryLabel: string;
  machineModel: string | null;
  reasonLabel: string;
  durationSeconds: number | null;
  npsScore: number | null;
}

export interface OneOnOneDeckPayload {
  payloadVersion?: number;
  deckId: string;
  tenantId: string;
  companyName: string;
  personaName: string;
  scopeKey: string;
  scopeLabel: string;
  periodKey: string;
  periodLabel: string;
  previousPeriodLabel: string | null;
  mode: DeckMode;
  targetOperatorId: string | null;
  targetOperatorName: string | null;
  targetOperatorAvatar?: string | null;
  generatedAt: string;
  aiSynthesized: boolean;

  // Slide 01 — Resumo Executivo
  executive: {
    totalHandled: number;
    prevTotalHandled: number;
    handledDeltaPct: number | null;
    totalCompleted: number;
    overallSlaPct: number | null;
    withinSlaCount: number;
    totalSlaSamples: number;
    overallMedianSeconds: number | null;
    prevMedianSeconds: number | null;
    overallAvgSeconds: number | null;
    npsIndex: number | null;
    prevNpsIndex: number | null;
    avgNps10: number | null;
    promotersPct: number;
    passivesPct: number;
    detractorsPct: number;
    auditedCount: number;
    resolutionRatePct: number | null;
    over24hTotal: number;
    summaryLine: string;
  };

  // Slide 02 & 03 — Operadores (Volume + Tempos & Qualidade)
  operators: OneOnOneOperatorSlide[];

  // Slide 05 — Composição das Demandas / Recorrências + Peças Faltantes
  recurrences: {
    totalClassified: number;
    byCategory: Array<{ label: string; count: number; sharePct: number }>;
    byMachine: Array<{ machineModel: string; count: number; topProblem: string }>;
    missingPartsTop: Array<{ partName: string; machineModel: string | null; count: number }>;
  };

  // Slide 06 — Destaques do Período
  highlights: Array<{
    title: string;
    operatorId?: string | null;
    operatorName: string;
    operatorAvatar?: string | null;
    sectorName?: string | null;
    detail: string;
  }>;

  // Slides 12–13 — Casos Críticos / Outliers
  criticalCases: OneOnOneCriticalCase[];

  // Slide 14 — Prioridades do Próximo Ciclo (3 pilares)
  cyclePriorities: Array<{
    title: string;
    detail: string;
  }>;

  // Slide 15 — Critérios de Leitura / Metodologia
  methodology: {
    scopeNote: string;
    timingNote: string;
    qualityNote: string;
  };
}

export interface OneOnOneDeckOverrides {
  summaryLine?: string;
  operators?: Record<
    string,
    {
      strengths?: string;
      attention?: string;
      focus?: string;
    }
  >;
  cyclePriorities?: Array<{ title: string; detail: string }>;
}

export function hydrateDeckOperatorAvatars(
  payload: OneOnOneDeckPayload,
  operatorRows: Array<{ id: string; name: string; avatar?: string | null }>,
): OneOnOneDeckPayload {
  const avatarById = new Map<string, string | null>();
  const avatarByName = new Map<string, string | null>();
  const idByName = new Map<string, string>();
  const sectorByOpId = new Map<string, string>();

  for (const row of operatorRows) {
    const cleanAvatar =
      typeof row.avatar === "string" && row.avatar.trim() ? row.avatar.trim() : null;
    avatarById.set(row.id, cleanAvatar);
    const normName = row.name.trim().toLowerCase();
    if (normName && !avatarByName.has(normName)) {
      avatarByName.set(normName, cleanAvatar);
      idByName.set(normName, row.id);
    }
  }
  for (const op of payload.operators || []) {
    if (op.operatorId && op.sectorName) {
      sectorByOpId.set(op.operatorId, op.sectorName);
    }
  }

  const resolveAvatar = (
    operatorId: string | null | undefined,
    operatorName: string | null | undefined,
    fallback?: string | null,
  ): string | null => {
    if (operatorId && avatarById.has(operatorId)) {
      return avatarById.get(operatorId) ?? null;
    }
    const norm = (operatorName || "").trim().toLowerCase();
    if (norm && avatarByName.has(norm)) {
      return avatarByName.get(norm) ?? null;
    }
    return fallback ?? null;
  };

  return {
    ...payload,
    targetOperatorAvatar: resolveAvatar(
      payload.targetOperatorId,
      payload.targetOperatorName,
      payload.targetOperatorAvatar,
    ),
    operators: (payload.operators || []).map((op) => ({
      ...op,
      operatorAvatar: resolveAvatar(op.operatorId, op.operatorName, op.operatorAvatar),
    })),
    highlights: (payload.highlights || []).map((h) => {
      const resolvedId =
        h.operatorId || idByName.get((h.operatorName || "").trim().toLowerCase()) || null;
      return {
        ...h,
        operatorId: resolvedId,
        operatorAvatar: resolveAvatar(resolvedId, h.operatorName, h.operatorAvatar),
        sectorName: h.sectorName ?? (resolvedId ? (sectorByOpId.get(resolvedId) ?? null) : null),
      };
    }),
    criticalCases: (payload.criticalCases || []).map((c) => ({
      ...c,
      operatorAvatar: resolveAvatar(c.operatorId, c.operatorName, c.operatorAvatar),
    })),
  };
}

export function applyDeckOverrides(
  payload: OneOnOneDeckPayload,
  overrides: OneOnOneDeckOverrides | null | undefined,
): OneOnOneDeckPayload {
  if (!overrides || typeof overrides !== "object") return payload;
  return {
    ...payload,
    executive: {
      ...payload.executive,
      summaryLine:
        typeof overrides.summaryLine === "string" && overrides.summaryLine.trim().length > 0
          ? overrides.summaryLine.trim()
          : payload.executive.summaryLine,
    },
    operators: payload.operators.map((op) => {
      const ov = overrides.operators?.[op.operatorId];
      if (!ov) return op;
      return {
        ...op,
        strengths:
          typeof ov.strengths === "string" && ov.strengths.trim().length > 0
            ? ov.strengths.trim()
            : op.strengths,
        attention:
          typeof ov.attention === "string" && ov.attention.trim().length > 0
            ? ov.attention.trim()
            : op.attention,
        focus:
          typeof ov.focus === "string" && ov.focus.trim().length > 0 ? ov.focus.trim() : op.focus,
      };
    }),
    cyclePriorities:
      Array.isArray(overrides.cyclePriorities) && overrides.cyclePriorities.length > 0
        ? overrides.cyclePriorities
        : payload.cyclePriorities,
  };
}

export function formatDurationShortPt(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return "-";
  }
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const rm = mins % 60;
  return rm > 0 ? `${h}h${String(rm).padStart(2, "0")}` : `${h}h`;
}

function buildDeterministicOperatorNarrative(
  op: Omit<OneOnOneOperatorSlide, "strengths" | "attention" | "focus">,
  opCriticalCases: OneOnOneCriticalCase[],
): { strengths: string; attention: string; focus: string } {
  const topCat = op.topCategories[0];
  const strengthsParts: string[] = [];
  if (op.handledCurrent > 0) {
    strengthsParts.push(
      `${op.handledCurrent} atendimentos conduzidos (${op.completedCurrent} finalizados)${
        op.handledDelta !== null && op.handledDelta > 0
          ? `, crescimento de +${op.handledDelta} frente ao período anterior`
          : ""
      }.`,
    );
  }
  if (op.npsIndex !== null && op.npsIndex >= 50) {
    strengthsParts.push(
      `NPS IA de ${op.npsIndex} (nota média ${op.avgNps10}/10 em ${op.auditedCount} avaliações).`,
    );
  } else if (op.slaPct !== null && op.slaPct >= 85) {
    strengthsParts.push(
      `SLA cumprido em ${op.slaPct}% das respostas com mediana de ${formatDurationShortPt(op.medianResponseSeconds)}.`,
    );
  } else if (topCat) {
    strengthsParts.push(`Forte atuação em ${topCat.label} (${topCat.count} ocorrências).`);
  }

  const attentionParts: string[] = [];
  if (op.detractors > 0) {
    attentionParts.push(
      `${op.detractors} atendimento(s) detrator(es) (NPS <= 6) identificados pela IA.`,
    );
  }
  if (op.over24hCount > 0) {
    attentionParts.push(
      `${op.over24hCount} ciclo(s) com resposta acima de 24h elevando a média para ${formatDurationShortPt(op.avgResponseSeconds)}.`,
    );
  } else if (op.slaPct !== null && op.slaPct < 80) {
    attentionParts.push(
      `SLA de ${op.slaPct}% abaixo da meta operacional (mediana ${formatDurationShortPt(op.medianResponseSeconds)}).`,
    );
  }
  if (op.handledDelta !== null && op.handledDelta < -5) {
    attentionParts.push(
      `Redução de ${Math.abs(op.handledDelta)} atendimentos frente ao período anterior (${op.handledPrevious}).`,
    );
  }

  const focusParts: string[] = [];
  if (opCriticalCases.length > 0) {
    const sample = opCriticalCases
      .slice(0, 2)
      .map((c) => `${c.contactName} (${c.reasonLabel})`)
      .join(" e ");
    focusParts.push(`Revisar os casos críticos ${sample} e alinhar tempo de retorno e fechamento.`);
  } else if (op.auditedCount === 0) {
    focusParts.push(
      "Manter finalização organizada dos chamados e acompanhar primeiras auditorias de NPS IA no próximo ciclo.",
    );
  } else {
    focusParts.push(
      `Sustentar a mediana de resposta (${formatDurationShortPt(op.medianResponseSeconds)}) e consolidar tratativas em ${
        topCat ? topCat.label : "principais recorrências"
      }.`,
    );
  }

  return {
    strengths:
      strengthsParts.join(" ") ||
      `${op.handledCurrent} atendimentos registrados com condução consistente no período.`,
    attention:
      attentionParts.join(" ") ||
      "Sem desvios críticos de SLA ou frustração registrados neste recorte.",
    focus: focusParts.join(" "),
  };
}

export async function buildOneOnOneDeck(params: {
  tenantId: string;
  scope: ResolvedGestaoScope;
  periodParam: string;
  mode: DeckMode;
  targetOperatorId?: string | null;
  createdBy?: string | null;
  skipAi?: boolean;
  forceRegenerate?: boolean;
}): Promise<{ payload: OneOnOneDeckPayload; overrides: OneOnOneDeckOverrides; cached: boolean }> {
  const {
    tenantId,
    scope,
    periodParam,
    mode,
    createdBy,
    skipAi = false,
    forceRegenerate = false,
  } = params;
  const period = resolveGestaoPeriod(periodParam);
  const persona = getAiPersona(tenantId);

  // Resolve target operator para modo individual (respeitando rigorosamente o escopo autorizado)
  let targetOperatorId: string | null =
    mode === "individual" ? params.targetOperatorId || scope.requestedOperatorId || null : null;

  if (mode === "individual" && targetOperatorId && scope.allowedOperatorIds) {
    if (!scope.allowedOperatorIds.has(targetOperatorId)) {
      throw new Error("Operador fora do escopo de gestão autorizado.");
    }
  }

  // ── 1. Carregar operadores e setores do escopo (antes do cache para resolver fallback individual) ──
  const [allOps, allSectors] = await Promise.all([
    db
      .select({
        id: operators.id,
        name: operators.name,
        role: operators.role,
        avatar: operators.avatar,
      })
      .from(operators)
      .where(eq(operators.tenantId, tenantId)),
    db
      .select({ id: sectors.id, name: sectors.name })
      .from(sectors)
      .where(eq(sectors.tenantId, tenantId)),
  ]);

  const opNameMap = new Map(allOps.map((o) => [o.id, o.name]));
  const opAvatarMap = new Map(allOps.map((o) => [o.id, o.avatar ?? null]));
  const secNameMap = new Map(allSectors.map((s) => [s.id, s.name]));

  // Operadores incluídos no deck
  let includedOpIds: string[];
  if (mode === "individual" && targetOperatorId) {
    includedOpIds = [targetOperatorId];
  } else if (scope.effectiveOperatorIds) {
    includedOpIds = Array.from(scope.effectiveOperatorIds);
  } else {
    includedOpIds = allOps.map((o) => o.id);
  }

  if (mode === "individual" && !targetOperatorId && includedOpIds.length > 0) {
    targetOperatorId = includedOpIds[0];
    includedOpIds = [targetOperatorId];
  }

  // Checa cache persistido em one_on_one_decks quando não for regeneração forçada
  const normalizedTargetKey = targetOperatorId || "__all__";
  const existingRows = await db
    .select()
    .from(oneOnOneDecks)
    .where(
      and(
        eq(oneOnOneDecks.tenantId, tenantId),
        eq(oneOnOneDecks.scopeKey, scope.scopeKey),
        eq(oneOnOneDecks.periodKey, period.periodKey),
        eq(oneOnOneDecks.mode, mode),
        targetOperatorId
          ? eq(oneOnOneDecks.targetOperatorId, targetOperatorId)
          : isNull(oneOnOneDecks.targetOperatorId),
      ),
    )
    .limit(1);

  if (!forceRegenerate && existingRows.length > 0) {
    const existing = existingRows[0];
    const existingPayload = existing.payloadJson as OneOnOneDeckPayload | null;
    const isCurrentVersion = existingPayload?.payloadVersion === CURRENT_DECK_PAYLOAD_VERSION;
    const ageMs = Date.now() - new Date(existing.updatedAt).getTime();
    // Cache quente de 30 min (ou ilimitado para mês fechado já editado), invalidado se payloadVersion mudou
    if (isCurrentVersion && (period.isClosedMonth || ageMs < 30 * 60_000)) {
      return {
        payload: hydrateDeckOperatorAvatars(existingPayload, allOps),
        overrides: (existing.editedOverrides as OneOnOneDeckOverrides) || {},
        cached: true,
      };
    }
  }

  const includedOpSet = new Set(includedOpIds);
  const prevStart = period.previousStart;
  const prevEnd = period.previousEnd;

  // ── 2. Consultas paralelas isoladas por tenantId ──
  const opConvCond =
    includedOpIds.length > 0 ? inArray(conversations.operatorId, includedOpIds) : sql`FALSE`;
  const opSlaCond =
    includedOpIds.length > 0 ? inArray(responseTimeLogs.operatorId, includedOpIds) : sql`FALSE`;
  const opAuditCond =
    includedOpIds.length > 0 ? inArray(aiConversationAudits.operatorId, includedOpIds) : sql`FALSE`;

  const auditTimeExpr = sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt})`;

  const [curMsgs, prevMsgs, curSlaLogs, prevSlaLogs, curAudits, prevAudits, missingSignals] =
    await Promise.all([
      db
        .select({
          conversationId: messages.conversationId,
          operatorId: conversations.operatorId,
          queueState: conversations.queueState,
        })
        .from(messages)
        .innerJoin(
          conversations,
          and(eq(conversations.id, messages.conversationId), eq(conversations.tenantId, tenantId)),
        )
        .where(
          and(
            eq(messages.tenantId, tenantId),
            opConvCond,
            sql`COALESCE(${messages.provider}, '') <> 'rd_conversas'`,
            gte(messages.sentAt, period.currentStart),
            lte(messages.sentAt, period.currentEnd),
          ),
        ),
      prevStart && prevEnd
        ? db
            .select({
              conversationId: messages.conversationId,
              operatorId: conversations.operatorId,
            })
            .from(messages)
            .innerJoin(
              conversations,
              and(
                eq(conversations.id, messages.conversationId),
                eq(conversations.tenantId, tenantId),
              ),
            )
            .where(
              and(
                eq(messages.tenantId, tenantId),
                opConvCond,
                sql`COALESCE(${messages.provider}, '') <> 'rd_conversas'`,
                gte(messages.sentAt, prevStart),
                lte(messages.sentAt, prevEnd),
              ),
            )
        : Promise.resolve([]),
      db
        .select({
          conversationId: responseTimeLogs.conversationId,
          operatorId: responseTimeLogs.operatorId,
          responseTimeSeconds: responseTimeLogs.responseTimeSeconds,
          isOverdue: responseTimeLogs.isOverdue,
        })
        .from(responseTimeLogs)
        .where(
          and(
            eq(responseTimeLogs.tenantId, tenantId),
            opSlaCond,
            gte(responseTimeLogs.clientMessageAt, period.currentStart),
            lte(responseTimeLogs.clientMessageAt, period.currentEnd),
          ),
        ),
      prevStart && prevEnd
        ? db
            .select({
              responseTimeSeconds: responseTimeLogs.responseTimeSeconds,
            })
            .from(responseTimeLogs)
            .where(
              and(
                eq(responseTimeLogs.tenantId, tenantId),
                opSlaCond,
                gte(responseTimeLogs.clientMessageAt, prevStart),
                lte(responseTimeLogs.clientMessageAt, prevEnd),
              ),
            )
        : Promise.resolve([]),
      db
        .select({
          id: aiConversationAudits.id,
          conversationId: aiConversationAudits.conversationId,
          operatorId: aiConversationAudits.operatorId,
          sectorId: aiConversationAudits.sectorId,
          contactName: aiConversationAudits.contactName,
          performanceScore: aiConversationAudits.performanceScore,
          npsScore: aiConversationAudits.npsScore,
          clientSentiment: aiConversationAudits.clientSentiment,
          recurrenceCategoryLabel: aiConversationAudits.recurrenceCategoryLabel,
          recurrenceCategoryKey: aiConversationAudits.recurrenceCategoryKey,
          machineModel: aiConversationAudits.machineModel,
          issueResolved: aiConversationAudits.issueResolved,
          hadLongResponseGap: aiConversationAudits.hadLongResponseGap,
          weaknesses: aiConversationAudits.weaknesses,
          strengths: aiConversationAudits.strengths,
          summary: aiConversationAudits.summary,
        })
        .from(aiConversationAudits)
        .where(
          and(
            eq(aiConversationAudits.tenantId, tenantId),
            eq(aiConversationAudits.status, "done"),
            opAuditCond,
            sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) >= ${period.currentStart.toISOString()}::timestamptz`,
            sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) <= ${period.currentEnd.toISOString()}::timestamptz`,
          ),
        )
        .orderBy(desc(auditTimeExpr)),
      prevStart && prevEnd
        ? db
            .select({
              npsScore: aiConversationAudits.npsScore,
              performanceScore: aiConversationAudits.performanceScore,
            })
            .from(aiConversationAudits)
            .where(
              and(
                eq(aiConversationAudits.tenantId, tenantId),
                eq(aiConversationAudits.status, "done"),
                opAuditCond,
                sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) >= ${prevStart.toISOString()}::timestamptz`,
                sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) <= ${prevEnd.toISOString()}::timestamptz`,
              ),
            )
        : Promise.resolve([]),
      db
        .select({
          partNameRaw: aiMissingPartsSignals.partNameRaw,
          partNameNormalized: aiMissingPartsSignals.partNameNormalized,
          machineModel: aiMissingPartsSignals.machineModel,
          operatorId: aiMissingPartsSignals.operatorId,
          status: aiMissingPartsSignals.status,
        })
        .from(aiMissingPartsSignals)
        .where(
          and(
            eq(aiMissingPartsSignals.tenantId, tenantId),
            gte(aiMissingPartsSignals.detectedAt, period.currentStart),
            lte(aiMissingPartsSignals.detectedAt, period.currentEnd),
          ),
        ),
    ]);

  // ── 3. Agregações por Operador ──
  const curConvByOp = new Map<string, Set<string>>();
  const completedConvByOp = new Map<string, Set<string>>();
  const prevConvByOp = new Map<string, Set<string>>();
  const totalCurConvs = new Set<string>();
  const totalPrevConvs = new Set<string>();
  const totalCompletedConvs = new Set<string>();

  for (const m of curMsgs) {
    if (!m.operatorId || !includedOpSet.has(m.operatorId)) continue;
    totalCurConvs.add(m.conversationId);
    const set = curConvByOp.get(m.operatorId) ?? new Set<string>();
    set.add(m.conversationId);
    curConvByOp.set(m.operatorId, set);
    if (m.queueState === "finalizados") {
      totalCompletedConvs.add(m.conversationId);
      const cSet = completedConvByOp.get(m.operatorId) ?? new Set<string>();
      cSet.add(m.conversationId);
      completedConvByOp.set(m.operatorId, cSet);
    }
  }
  for (const m of prevMsgs) {
    if (!m.operatorId || !includedOpSet.has(m.operatorId)) continue;
    totalPrevConvs.add(m.conversationId);
    const set = prevConvByOp.get(m.operatorId) ?? new Set<string>();
    set.add(m.conversationId);
    prevConvByOp.set(m.operatorId, set);
  }

  // Casos críticos (detratores NPS <= 6 primeiro, depois neutros com frustração real, depois > 24h)
  const criticalCases: OneOnOneCriticalCase[] = [];
  const seenCriticalKey = new Set<string>();
  const auditCriticalCandidates: Array<{ priority: number; item: OneOnOneCriticalCase }> = [];

  for (const a of curAudits) {
    const nps = typeof a.npsScore === "number" ? a.npsScore : null;
    if ((nps !== null && nps <= 6) || (nps !== null && a.clientSentiment === "frustrado")) {
      const k = `aud:${a.conversationId}`;
      if (seenCriticalKey.has(k)) continue;
      seenCriticalKey.add(k);
      auditCriticalCandidates.push({
        priority: nps !== null && nps <= 6 ? 0 : 1,
        item: {
          conversationId: a.conversationId,
          operatorId: a.operatorId,
          operatorName: a.operatorId ? opNameMap.get(a.operatorId) || "Operador" : "Sem operador",
          operatorAvatar: a.operatorId ? (opAvatarMap.get(a.operatorId) ?? null) : null,
          contactName: a.contactName || "Cliente",
          categoryLabel: a.recurrenceCategoryLabel || "Atendimento",
          machineModel: a.machineModel,
          reasonLabel: formatCriticalCaseNpsReason(nps),
          durationSeconds: null,
          npsScore: nps,
        },
      });
    }
  }
  auditCriticalCandidates.sort(
    (a, b) => a.priority - b.priority || (a.item.npsScore ?? 99) - (b.item.npsScore ?? 99),
  );
  for (const c of auditCriticalCandidates) {
    criticalCases.push(c.item);
  }

  // Também inclui maiores tempos de resposta acima de 24h
  const longSlaLogs = curSlaLogs
    .filter((l) => typeof l.responseTimeSeconds === "number" && l.responseTimeSeconds > 86400)
    .sort((a, b) => (b.responseTimeSeconds ?? 0) - (a.responseTimeSeconds ?? 0))
    .slice(0, 20);
  for (const l of longSlaLogs) {
    const k = `sla:${l.conversationId}`;
    if (seenCriticalKey.has(k)) continue;
    seenCriticalKey.add(k);
    const matchingAudit = curAudits.find((a) => a.conversationId === l.conversationId);
    criticalCases.push({
      conversationId: l.conversationId,
      operatorId: l.operatorId,
      operatorName: l.operatorId ? opNameMap.get(l.operatorId) || "Operador" : "Sem operador",
      operatorAvatar: l.operatorId ? (opAvatarMap.get(l.operatorId) ?? null) : null,
      contactName: matchingAudit?.contactName || `Conv. ${l.conversationId.slice(-8)}`,
      categoryLabel: matchingAudit?.recurrenceCategoryLabel || "Resposta prolongada",
      machineModel: matchingAudit?.machineModel ?? null,
      reasonLabel: `Espera ${formatDurationShortPt(l.responseTimeSeconds)} (>24h)`,
      durationSeconds: l.responseTimeSeconds ?? null,
      npsScore: matchingAudit?.npsScore ?? null,
    });
  }

  const totalHandledSumForShare = includedOpIds.reduce(
    (s, oid) => s + (curConvByOp.get(oid)?.size ?? 0),
    0,
  );

  const hasNativeScopeAudits = curAudits.some((a) => typeof a.npsScore === "number");

  const operatorSlidesBase: Array<
    Omit<OneOnOneOperatorSlide, "strengths" | "attention" | "focus">
  > = includedOpIds
    .map((opId) => {
      const handledCurrent = curConvByOp.get(opId)?.size ?? 0;
      const handledPrevious = prevConvByOp.get(opId)?.size ?? 0;
      const completedCurrent = completedConvByOp.get(opId)?.size ?? 0;
      const opSla = curSlaLogs.filter((l) => l.operatorId === opId);
      const opValidTimes = opSla
        .map((l) => l.responseTimeSeconds)
        .filter((v): v is number => typeof v === "number" && v > 0);
      const avgResponseSeconds =
        opValidTimes.length > 0
          ? Math.round(opValidTimes.reduce((s, v) => s + v, 0) / opValidTimes.length)
          : null;
      const medianResponseSeconds = computeMedianSeconds(opValidTimes);
      const over24hCount = opValidTimes.filter((v) => v > 86400).length;
      const opOverdue = opSla.filter((l) => l.isOverdue).length;
      const slaPct =
        opSla.length > 0 ? Math.round(((opSla.length - opOverdue) / opSla.length) * 100) : null;

      const opAudits = curAudits.filter((a) => a.operatorId === opId);
      const opNativeAudits = opAudits.filter((a) => typeof a.npsScore === "number");
      const effectiveOpAudits = hasNativeScopeAudits ? opNativeAudits : opAudits;
      const npsSummary = computeNpsSummary(
        opNativeAudits.map((a) => (typeof a.npsScore === "number" ? a.npsScore : null)),
      );
      const perfVals = effectiveOpAudits
        .map((a) => a.performanceScore)
        .filter((v): v is number => typeof v === "number");
      const avgQaScore =
        perfVals.length > 0
          ? Math.round(perfVals.reduce((s, v) => s + v, 0) / perfVals.length)
          : null;

      const catCount = new Map<string, number>();
      for (const a of effectiveOpAudits) {
        if (!a.recurrenceCategoryLabel) continue;
        catCount.set(a.recurrenceCategoryLabel, (catCount.get(a.recurrenceCategoryLabel) ?? 0) + 1);
      }
      const topCategories = Array.from(catCount.entries())
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 3);

      const secInfo = scope.operatorSectorMap.get(opId);
      return {
        operatorId: opId,
        operatorName: opNameMap.get(opId) || "Operador",
        operatorAvatar: opAvatarMap.get(opId) ?? null,
        sectorName:
          secInfo?.sectorName ||
          (opAudits[0]?.sectorId ? secNameMap.get(opAudits[0].sectorId) || "Setor" : "Equipe"),
        handledCurrent,
        handledPrevious,
        handledDelta: prevStart ? handledCurrent - handledPrevious : null,
        sharePct:
          totalHandledSumForShare > 0
            ? Math.round((handledCurrent / totalHandledSumForShare) * 1000) / 10
            : 0,
        completedCurrent,
        slaPct,
        slaSampleCount: opSla.length,
        avgResponseSeconds,
        medianResponseSeconds,
        over24hCount,
        npsIndex: npsSummary.npsIndex,
        avgNps10: npsSummary.avgNps10,
        avgQaScore,
        auditedCount: effectiveOpAudits.length,
        promoters: npsSummary.promoters,
        passives: npsSummary.passives,
        detractors: npsSummary.detractors,
        topCategories,
      };
    })
    .filter(
      (op) =>
        mode === "individual" ||
        op.handledCurrent > 0 ||
        op.handledPrevious > 0 ||
        op.auditedCount > 0,
    )
    .sort(
      (a, b) =>
        b.handledCurrent - a.handledCurrent ||
        a.operatorName.localeCompare(b.operatorName, "pt-BR"),
    );

  // ── 4. Recorrências & Peças Faltantes ──
  const classifiedAudits = curAudits.filter((a) => Boolean(a.recurrenceCategoryLabel));
  const catCounter = new Map<string, number>();
  const machCounter = new Map<string, { count: number; problems: Map<string, number> }>();
  for (const a of classifiedAudits) {
    const label = a.recurrenceCategoryLabel!;
    catCounter.set(label, (catCounter.get(label) ?? 0) + 1);
    if (a.machineModel) {
      const m = machCounter.get(a.machineModel) ?? {
        count: 0,
        problems: new Map<string, number>(),
      };
      m.count++;
      m.problems.set(label, (m.problems.get(label) ?? 0) + 1);
      machCounter.set(a.machineModel, m);
    }
  }
  const byCategory = Array.from(catCounter.entries())
    .map(([label, count]) => ({
      label,
      count,
      sharePct:
        classifiedAudits.length > 0 ? Math.round((count / classifiedAudits.length) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const byMachine = Array.from(machCounter.entries())
    .map(([machineModel, info]) => ({
      machineModel,
      count: info.count,
      topProblem:
        Array.from(info.problems.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "Geral",
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const scopedMissingSignals = missingSignals.filter((s) => {
    if (s.status === "false_positive") return false;
    if (mode === "individual") {
      return Boolean(s.operatorId && s.operatorId === targetOperatorId);
    }
    return !s.operatorId || includedOpSet.has(s.operatorId);
  });
  const missingUniqueModelMap = buildMissingPartUniqueModelMap(scopedMissingSignals);
  const missingCounter = new Map<
    string,
    { partName: string; machineModel: string | null; count: number }
  >();
  for (const s of scopedMissingSignals) {
    const { groupKey, effectiveMachineModel } = resolveMissingPartGroupKey(
      s.partNameNormalized,
      s.machineModel,
      missingUniqueModelMap,
    );
    const curr = missingCounter.get(groupKey);
    if (curr) {
      curr.count++;
      curr.partName = pickPreferredPartDisplayName(curr.partName, s.partNameRaw);
      if (!curr.machineModel && effectiveMachineModel) {
        curr.machineModel = effectiveMachineModel;
      }
    } else {
      missingCounter.set(groupKey, {
        partName: s.partNameRaw,
        machineModel: effectiveMachineModel,
        count: 1,
      });
    }
  }
  const missingPartsTop = Array.from(missingCounter.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  // ── 5. Resumo Executivo Global ──
  const allCurValidTimes = curSlaLogs
    .map((l) => l.responseTimeSeconds)
    .filter((v): v is number => typeof v === "number" && v > 0);
  const allPrevValidTimes = prevSlaLogs
    .map((l) => l.responseTimeSeconds)
    .filter((v): v is number => typeof v === "number" && v > 0);
  const overallAvgSeconds =
    allCurValidTimes.length > 0
      ? Math.round(allCurValidTimes.reduce((s, v) => s + v, 0) / allCurValidTimes.length)
      : null;
  const overallMedianSeconds = computeMedianSeconds(allCurValidTimes);
  const prevMedianSeconds = computeMedianSeconds(allPrevValidTimes);
  const over24hTotal = allCurValidTimes.filter((v) => v > 86400).length;
  const totalSlaSamples = curSlaLogs.length;
  const withinSlaCount = curSlaLogs.filter((l) => !l.isOverdue).length;
  const overallSlaPct =
    totalSlaSamples > 0 ? Math.round((withinSlaCount / totalSlaSamples) * 1000) / 10 : null;

  const globalNps = computeNpsSummary(
    curAudits.map((a) => (typeof a.npsScore === "number" ? a.npsScore : null)),
  );
  const prevGlobalNps = computeNpsSummary(
    prevAudits.map((a) => (typeof a.npsScore === "number" ? a.npsScore : null)),
  );
  const resolvedAll = curAudits.filter((a) => typeof a.issueResolved === "boolean");
  const resolutionRatePct =
    resolvedAll.length > 0
      ? Math.round(
          (resolvedAll.filter((a) => a.issueResolved === true).length / resolvedAll.length) * 100,
        )
      : null;

  const totalHandled = totalCurConvs.size;
  const prevTotalHandled = totalPrevConvs.size;
  // Proteção contra distorção "+999%" quando o período anterior é pré-virada (< 20 atendimentos nativos)
  const hasReliablePrevBaseline =
    Boolean(prevStart) && (prevTotalHandled >= 20 || totalHandled < 20);
  const handledDeltaPct = hasReliablePrevBaseline
    ? computeSafeDeltaPct(totalHandled, prevTotalHandled)
    : null;

  const summaryLine =
    handledDeltaPct !== null
      ? `O volume de atendimentos ${handledDeltaPct >= 0 ? `cresceu ${handledDeltaPct}%` : `variou ${handledDeltaPct}%`} frente a ${period.previousLabel || "o período anterior"}. Mediana de resposta em ${formatDurationShortPt(overallMedianSeconds)}${
          globalNps.npsIndex !== null
            ? ` e NPS Implícito IA em ${globalNps.npsIndex} (${globalNps.avgNps10}/10 em ${globalNps.sampleCount} aval.).`
            : "."
        }`
      : `Consolidado de ${totalHandled} atendimentos no período${
          prevStart && prevTotalHandled > 0 && prevTotalHandled < 20
            ? ` (base anterior pré-virada com ${prevTotalHandled} registros)`
            : ""
        }, com mediana de resposta em ${formatDurationShortPt(overallMedianSeconds)}${
          globalNps.npsIndex !== null
            ? ` e NPS Implícito IA em ${globalNps.npsIndex} (${globalNps.avgNps10}/10).`
            : "."
        }`;

  // ── 6. Destaques do Período (Slide 06) ──
  const highlights: OneOnOneDeckPayload["highlights"] = [];
  const topVol = operatorSlidesBase[0];
  if (topVol && topVol.handledCurrent > 0) {
    highlights.push({
      title: "Maior volume do período",
      operatorId: topVol.operatorId,
      operatorName: topVol.operatorName,
      operatorAvatar: topVol.operatorAvatar ?? null,
      sectorName: topVol.sectorName,
      detail: `${topVol.handledCurrent} atendimentos conduzidos (${topVol.sharePct}% da equipe)${
        topVol.handledDelta !== null && topVol.handledDelta > 0
          ? `, +${topVol.handledDelta} frente ao período anterior.`
          : "."
      }`,
    });
  }
  const topQual = [...operatorSlidesBase]
    .filter((o) => o.auditedCount > 0 && (o.npsIndex !== null || o.avgQaScore !== null))
    .sort((a, b) => (b.npsIndex ?? -999) - (a.npsIndex ?? -999))[0];
  if (topQual) {
    highlights.push({
      title: "Melhor avaliação (NPS IA)",
      operatorId: topQual.operatorId,
      operatorName: topQual.operatorName,
      operatorAvatar: topQual.operatorAvatar ?? null,
      sectorName: topQual.sectorName,
      detail: `NPS IA ${topQual.npsIndex ?? "-"} (média ${topQual.avgNps10 ?? "-"}/10 em ${topQual.auditedCount} avaliações) e ${topQual.promoters} promotor(es).`,
    });
  }
  const fastest = [...operatorSlidesBase]
    .filter(
      (o) =>
        o.medianResponseSeconds !== null &&
        o.handledCurrent >= Math.min(5, topVol?.handledCurrent || 1),
    )
    .sort((a, b) => (a.medianResponseSeconds ?? 9e9) - (b.medianResponseSeconds ?? 9e9))[0];
  if (fastest) {
    highlights.push({
      title: "Resposta mais rápida",
      operatorId: fastest.operatorId,
      operatorName: fastest.operatorName,
      operatorAvatar: fastest.operatorAvatar ?? null,
      sectorName: fastest.sectorName,
      detail: `Mediana de ${formatDurationShortPt(fastest.medianResponseSeconds)} por resposta${
        fastest.slaPct !== null ? ` com SLA de ${fastest.slaPct}%.` : "."
      }`,
    });
  }

  // ── 7. Narrativas Individuais & Prioridades (Fallback Determinístico + Vertex AI) ──
  let finalOperators: OneOnOneOperatorSlide[] = operatorSlidesBase.map((op) => {
    const opCases = criticalCases.filter((c) => c.operatorId === op.operatorId);
    const nar = buildDeterministicOperatorNarrative(op, opCases);
    return { ...op, ...nar };
  });

  let cyclePriorities: Array<{ title: string; detail: string }> = [
    {
      title: "Agilidade & Redução de Outliers",
      detail:
        over24hTotal > 0
          ? `Revisar os ${over24hTotal} ciclos acima de 24h e manter a mediana da equipe abaixo da meta de SLA.`
          : `Manter a mediana de resposta em ${formatDurationShortPt(overallMedianSeconds)} e o cumprimento de SLA em ${overallSlaPct ?? "-"}%.`,
    },
    {
      title: "Atuação nas Maiores Recorrências",
      detail: byCategory[0]
        ? `Atacar preventivamente "${byCategory[0].label}" (${byCategory[0].count} casos · ${byCategory[0].sharePct}%)${
            byMachine[0] ? ` com foco na máquina ${byMachine[0].machineModel}.` : "."
          }`
        : "Consolidar a classificação de recorrências por categoria e máquina para ações preventivas.",
    },
    {
      title:
        missingPartsTop.length > 0
          ? "Reposição de Peças de Alta Demanda"
          : "Elevação do NPS Implícito (One-on-One)",
      detail:
        missingPartsTop.length > 0
          ? `Alinhar com Compras a reposição prioritária de "${missingPartsTop[0].partName}" (${missingPartsTop[0].count} pedidos sem pronta entrega).`
          : `Usar os feedbacks 1:1 para converter atendimentos neutros/detratores (${globalNps.detractors}) em promotores.`,
    },
  ];

  let aiSynthesized = false;
  let aiSummaryLine: string | null = null;
  if (!skipAi && finalOperators.length > 0) {
    try {
      const { vertexAi } = await import("./vertex-ai");
      const compactOps = finalOperators.slice(0, 14).map((op) => ({
        operatorId: op.operatorId,
        name: op.operatorName,
        sector: op.sectorName,
        handled: op.handledCurrent,
        prevHandled: op.handledPrevious,
        completed: op.completedCurrent,
        slaPct: op.slaPct,
        median: formatDurationShortPt(op.medianResponseSeconds),
        over24h: op.over24hCount,
        npsIndex: op.npsIndex,
        avgNps10: op.avgNps10,
        detractors: op.detractors,
        topCategories: op.topCategories,
        criticalSample: criticalCases
          .filter((c) => c.operatorId === op.operatorId)
          .slice(0, 2)
          .map((c) => `${c.contactName}: ${c.reasonLabel} (${c.categoryLabel})`),
      }));

      const prompt = `Você é um Gestor Executivo da empresa ${persona.company} preparando uma apresentação de Feedback Mensal / One-on-One para o recorte "${scope.scopeLabel}" no período "${period.currentLabel}".
Escreva textos CURTOS, OBJETIVOS, FACTUAIS e RESPEITOSOS em português brasileiro (estilo apresentação executiva limpa — máximo 1 a 2 frases por campo, sem jargões vazios e sem inventar números que não estejam abaixo).

DADOS CONSOLIDADOS:
- Atendimentos: ${totalHandled} (anterior: ${prevTotalHandled}) | SLA: ${overallSlaPct ?? "N/A"}% | Mediana: ${formatDurationShortPt(overallMedianSeconds)} | NPS IA: ${globalNps.npsIndex ?? "N/A"} (${globalNps.avgNps10 ?? "N/A"}/10)
- Top Recorrências: ${
        byCategory
          .slice(0, 5)
          .map((c) => `${c.label} (${c.count})`)
          .join(", ") || "Sem amostra"
      }
- Top Máquinas: ${
        byMachine
          .slice(0, 4)
          .map((m) => `${m.machineModel} (${m.count})`)
          .join(", ") || "Sem amostra"
      }
- Peças Faltantes: ${
        missingPartsTop
          .slice(0, 4)
          .map((p) => `${p.partName} (${p.count})`)
          .join(", ") || "Nenhuma"
      }

OPERADORES:
${JSON.stringify(compactOps)}

Retorne APENAS JSON válido:
{
  "summaryLine": "<1 a 2 frases resumindo o resultado macro do período vs anterior>",
  "operators": {
    "<operatorId>": {
      "strengths": "<Ponto forte concreto com números reais>",
      "attention": "<Ponto de atenção concreto e construtivo>",
      "focus": "<Ação prática de foco para o próximo ciclo citando casos/temas reais>"
    }
  },
  "cyclePriorities": [
    { "title": "<Título curto 2-4 palavras>", "detail": "<1-2 frases práticas>" },
    { "title": "<Título curto 2-4 palavras>", "detail": "<1-2 frases práticas>" },
    { "title": "<Título curto 2-4 palavras>", "detail": "<1-2 frases práticas>" }
  ]
}`;

      const aiResp = await vertexAi.generateStructuredJson<{
        summaryLine?: string;
        operators?: Record<string, { strengths?: string; attention?: string; focus?: string }>;
        cyclePriorities?: Array<{ title: string; detail: string }>;
      }>(prompt, "gemini-2.5-flash", undefined, {
        feature: "sla_advisor",
        tenantId,
        metadata: { scopeKey: scope.scopeKey, periodKey: period.periodKey, mode },
        generationConfig: { temperature: 0.2, maxOutputTokens: 4096, thinkingBudget: 0 },
      });

      if (aiResp) {
        aiSynthesized = true;
        if (aiResp.operators && typeof aiResp.operators === "object") {
          finalOperators = finalOperators.map((op) => {
            const gen = aiResp.operators?.[op.operatorId];
            if (!gen) return op;
            return {
              ...op,
              strengths: gen.strengths?.trim() || op.strengths,
              attention: gen.attention?.trim() || op.attention,
              focus: gen.focus?.trim() || op.focus,
            };
          });
        }
        if (Array.isArray(aiResp.cyclePriorities) && aiResp.cyclePriorities.length >= 2) {
          cyclePriorities = aiResp.cyclePriorities.slice(0, 3);
        }
        if (typeof aiResp.summaryLine === "string" && aiResp.summaryLine.trim().length > 10) {
          aiSummaryLine = aiResp.summaryLine.trim();
        }
      }
    } catch (aiErr: unknown) {
      console.warn(
        "[one-on-one-deck] Fallback determinístico ativado:",
        aiErr instanceof Error ? aiErr.message : String(aiErr),
      );
    }
  }

  const deckId = `deck-${tenantId}-${crypto
    .createHash("sha256")
    .update(`${scope.scopeKey}|${period.periodKey}|${mode}|${normalizedTargetKey}`)
    .digest("hex")
    .slice(0, 14)}`;

  const payload: OneOnOneDeckPayload = {
    payloadVersion: CURRENT_DECK_PAYLOAD_VERSION,
    deckId,
    tenantId,
    companyName: persona.company,
    personaName: persona.name,
    scopeKey: scope.scopeKey,
    scopeLabel: scope.scopeLabel,
    periodKey: period.periodKey,
    periodLabel: period.currentLabel,
    previousPeriodLabel: period.previousLabel,
    mode,
    targetOperatorId,
    targetOperatorName: targetOperatorId ? opNameMap.get(targetOperatorId) || "Operador" : null,
    targetOperatorAvatar: targetOperatorId ? (opAvatarMap.get(targetOperatorId) ?? null) : null,
    generatedAt: new Date().toISOString(),
    aiSynthesized,
    executive: {
      totalHandled,
      prevTotalHandled,
      handledDeltaPct,
      totalCompleted: totalCompletedConvs.size,
      overallSlaPct,
      withinSlaCount,
      totalSlaSamples,
      overallMedianSeconds,
      prevMedianSeconds,
      overallAvgSeconds,
      npsIndex: globalNps.npsIndex,
      prevNpsIndex: prevGlobalNps.npsIndex,
      avgNps10: globalNps.avgNps10,
      promotersPct: globalNps.promotersPct,
      passivesPct: globalNps.passivesPct,
      detractorsPct: globalNps.detractorsPct,
      auditedCount: hasNativeScopeAudits ? globalNps.sampleCount : curAudits.length,
      resolutionRatePct,
      over24hTotal,
      summaryLine: aiSummaryLine || summaryLine,
    },
    operators: finalOperators,
    recurrences: {
      totalClassified: classifiedAudits.length,
      byCategory,
      byMachine,
      missingPartsTop,
    },
    highlights,
    criticalCases:
      mode === "individual" && targetOperatorId
        ? criticalCases.filter((c) => c.operatorId === targetOperatorId)
        : criticalCases,
    cyclePriorities,
    methodology: {
      scopeNote: `Recorte ${scope.scopeLabel} (${mode === "individual" ? `feedback privado individual` : `${finalOperators.length} operadores ativos`}) no período ${period.currentLabel}, excluindo importações históricas legadas encerradas.`,
      timingNote: `Tempos calculados sobre ciclos reais de resposta cliente -> operador (response_time_logs). Mediana reduz distorção de atendimentos fora do expediente; ciclos >24h são listados separadamente.`,
      qualityNote: `NPS Implícito IA (0–10; índice -100 a +100), Recorrências e Peças Faltantes são avaliados automaticamente pela IA (${persona.name}) sobre a transcrição completa das conversas.`,
    },
  };

  const preservedOverrides = (existingRows[0]?.editedOverrides as OneOnOneDeckOverrides) || {};

  // Upsert em one_on_one_decks
  if (existingRows.length > 0) {
    await db
      .update(oneOnOneDecks)
      .set({
        payloadJson: payload as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .where(and(eq(oneOnOneDecks.id, existingRows[0].id), eq(oneOnOneDecks.tenantId, tenantId)))
      .catch(() => {});
  } else {
    await db
      .insert(oneOnOneDecks)
      .values({
        id: deckId,
        tenantId,
        scopeKey: scope.scopeKey,
        periodKey: period.periodKey,
        mode,
        targetOperatorId,
        payloadJson: payload as unknown as Record<string, unknown>,
        editedOverrides: {} as Record<string, unknown>,
        createdBy: createdBy ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing()
      .catch(() => {});
  }

  return { payload, overrides: preservedOverrides, cached: false };
}
