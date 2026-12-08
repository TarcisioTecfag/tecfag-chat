/**
 * report-builder.ts — Serviço de construção de relatórios IA v2
 *
 * Consolida dados brutos do banco (conversas, mensagens, SLA, auditorias QA,
 * sentimento, funil comercial CRM, atividades/tarefas e performance por consultor)
 * e produz um StoredReport com a shape EXATA que o frontend insight-navigator espera.
 *
 * Fluxo:
 *  1. Resolve a janela exata do período (America/Sao_Paulo)
 *  2. Agrega KPIs operacionais e comerciais do período atual e anterior (para deltas)
 *  3. Calcula volumeSeries (distribuição horária/diária em BRT)
 *  4. Chama Vertex AI (feature: "sla_advisor", persona por tenant) para gerar análise executiva
 *  5. Monta o StoredReport completo com ID isolado por tenant
 */

import { createHash } from "crypto";
import { and, eq, gte, inArray, lt, desc, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  conversations,
  messages,
  responseTimeLogs,
  aiConversationAudits,
  aiReportFeedback,
  operatorDailyMetrics,
  operators,
  crmDeals,
  crmDealActivities,
  crmStages,
  crmPipelines,
  tasks,
} from "../db/schema";
import { getAiPersona } from "./ai-persona";
import type { ScopeReportProfile } from "./gestao-scope";
import {
  computeEffectiveResolutionSeconds,
  computeServiceSlaSnapshot,
  isRetentionOutcome,
  normalizePipelineMode,
  normalizeServiceConfig,
} from "./crm/service-pipeline-policy";

// ── Tipos compatíveis com o frontend (importados de @/data/reports no front) ──

type Signal = "positive" | "warning" | "critical" | "info";

type Metric = {
  label: string;
  value: string;
  unit?: string;
  delta?: number;
  deltaLabel?: string;
  goodWhen?: "up" | "down";
  target?: string;
  progress?: number;
};

type Finding = {
  title: string;
  detail: string;
  signal: Signal;
  tag: string;
  impact?: string;
};

type Action = {
  title: string;
  detail: string;
  owner: string;
  horizon: string;
  priority: "Crítica" | "Alta" | "Média";
  expected: string;
};

type Sentiment = { label: string; value: number; signal: Signal };

type ReportVersion = {
  version: string;
  createdAt: string;
  author: string;
  note: string;
  stage: "rascunho" | "revisao" | "aprovado" | "enviado";
};

type ReviewStep = {
  role: string;
  name: string;
  stage: "rascunho" | "revisao" | "aprovado" | "enviado";
  at?: string;
  note?: string;
};

type ReportKpis = {
  volume: number;
  sla: number;
  frt: number;
  qa: number;
  satisfied: number;
};

export interface ReportScopeFilter {
  scopeKey: string;
  scopeLabel?: string | null;
  sectorIds?: string[];
  operatorIds?: string[] | null;
  pipelineIds?: string[] | null;
  includeUnassigned?: boolean;
  reportProfile?: ScopeReportProfile;
}

export function buildScopedReportId(
  tenantId: string,
  type: "daily" | "weekly",
  period: string,
  scopeKey: string = "all",
): string {
  const base = type === "daily" ? `d-${period}-${tenantId}` : `${period}-${tenantId}`;
  if (!scopeKey || scopeKey === "all") return base;
  const hash = createHash("sha256").update(scopeKey).digest("hex").slice(0, 10);
  return `${base}-sc-${hash}`;
}

export const REPORT_BUILDER_VERSION = 4;

export type StoredReport = {
  id: string;
  kind: "Semanal" | "Diário";
  code: string;
  date: string;
  period: string;
  scopeKey?: string;
  scopeLabel?: string | null;
  reportProfile?: ScopeReportProfile;
  linkedPipelineIds?: string[];
  builderVersion?: number;
  generatedAt: string;
  syncedAt: string;
  confidence: number;
  headline: string;
  summary: string;
  metrics: Metric[];
  sentiment: Sentiment[];
  volumeSeries: { label: string; value: number }[];
  highlights: Finding[];
  gaps: Finding[];
  actions: Action[];
  sources: string[];
  stage: "rascunho" | "revisao" | "aprovado" | "enviado";
  currentVersion: string;
  versions: ReportVersion[];
  review: ReviewStep[];
  themes: string[];
  kpis: ReportKpis;
  feedbackSummary: { up: number; down: number; comments: number };
};

// ── Constantes & Formatadores (Fuso America/Sao_Paulo) ──────────────────────

const MONTH_NAMES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];
const pad = (n: number) => String(n).padStart(2, "0");

function getBrtParts(date: Date) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const year = parseInt(map.year || String(date.getFullYear()), 10);
  const month = parseInt(map.month || String(date.getMonth() + 1), 10);
  const day = parseInt(map.day || String(date.getDate()), 10);
  const hour = parseInt(map.hour === "24" ? "0" : (map.hour || "0"), 10);
  const minute = parseInt(map.minute || "0", 10);
  const brtDate = new Date(year, month - 1, day, hour, minute);
  return { year, month, day, hour, minute, dow: brtDate.getDay() };
}

export function resolvePeriodWindow(
  type: "daily" | "weekly",
  period: string,
  fallbackDate: Date = new Date(),
): {
  startCurrent: Date;
  endCurrent: Date;
  startPrevious: Date;
  endPrevious: Date;
  anchorDate: Date;
  dateIso: string;
} {
  if (type === "daily" && /^\d{4}-\d{2}-\d{2}$/.test(period)) {
    const startCurrent = new Date(`${period}T00:00:00.000-03:00`);
    const endCurrent = new Date(`${period}T23:59:59.999-03:00`);
    const anchorDate = new Date(`${period}T12:00:00.000-03:00`);
    const durationMs = 24 * 60 * 60 * 1000;
    const startPrevious = new Date(startCurrent.getTime() - durationMs);
    const endPrevious = startCurrent;
    return {
      startCurrent,
      endCurrent,
      startPrevious,
      endPrevious,
      anchorDate,
      dateIso: period,
    };
  }

  const weekMatch = period.match(/^(\d{4})-W(\d{2})$/);
  if (type === "weekly" && weekMatch) {
    const year = parseInt(weekMatch[1], 10);
    const week = parseInt(weekMatch[2], 10);
    // ISO week: Jan 4 is always in week 1
    const jan4 = new Date(Date.UTC(year, 0, 4));
    const jan4Dow = jan4.getUTCDay() || 7;
    const mondayUtc = new Date(jan4);
    mondayUtc.setUTCDate(jan4.getUTCDate() - (jan4Dow - 1) + (week - 1) * 7);
    const y = mondayUtc.getUTCFullYear();
    const m = pad(mondayUtc.getUTCMonth() + 1);
    const d = pad(mondayUtc.getUTCDate());
    const dateIso = `${y}-${m}-${d}`;
    const startCurrent = new Date(`${dateIso}T00:00:00.000-03:00`);
    const durationMs = 7 * 24 * 60 * 60 * 1000;
    const endCurrent = new Date(startCurrent.getTime() + durationMs - 1);
    const anchorDate = new Date(startCurrent.getTime() + 6 * 24 * 60 * 60 * 1000 + 12 * 3600 * 1000);
    const startPrevious = new Date(startCurrent.getTime() - durationMs);
    const endPrevious = startCurrent;
    return {
      startCurrent,
      endCurrent,
      startPrevious,
      endPrevious,
      anchorDate,
      dateIso,
    };
  }

  const brt = getBrtParts(fallbackDate);
  const dateIso = `${brt.year}-${pad(brt.month)}-${pad(brt.day)}`;
  if (type === "daily") {
    const startCurrent = new Date(`${dateIso}T00:00:00.000-03:00`);
    const endCurrent = new Date(`${dateIso}T23:59:59.999-03:00`);
    const durationMs = 24 * 60 * 60 * 1000;
    return {
      startCurrent,
      endCurrent,
      startPrevious: new Date(startCurrent.getTime() - durationMs),
      endPrevious: startCurrent,
      anchorDate: new Date(`${dateIso}T12:00:00.000-03:00`),
      dateIso,
    };
  }

  const endCurrent = new Date(`${dateIso}T23:59:59.999-03:00`);
  const durationMs = 7 * 24 * 60 * 60 * 1000;
  const startCurrent = new Date(endCurrent.getTime() - durationMs + 1);
  const startBrt = getBrtParts(startCurrent);
  const weekIso = `${startBrt.year}-${pad(startBrt.month)}-${pad(startBrt.day)}`;
  return {
    startCurrent,
    endCurrent,
    startPrevious: new Date(startCurrent.getTime() - durationMs),
    endPrevious: startCurrent,
    anchorDate: endCurrent,
    dateIso: weekIso,
  };
}

function formatPeriodLabel(start: Date, end: Date, type: "daily" | "weekly"): string {
  const s = getBrtParts(start);
  const e = getBrtParts(end);
  if (type === "daily") {
    return `${pad(s.day)} de ${MONTH_NAMES[s.month - 1]} de ${s.year}`;
  }
  return `${pad(s.day)} a ${pad(e.day)} de ${MONTH_NAMES[e.month - 1]} de ${e.year}`;
}

function formatBR(date: Date): string {
  const p = getBrtParts(date);
  return `${pad(p.day)}/${pad(p.month)}/${p.year}`;
}

function formatBRTime(date: Date): string {
  const p = getBrtParts(date);
  return `${pad(p.day)}/${pad(p.month)}/${p.year}, ${pad(p.hour)}:${pad(p.minute)}`;
}

function formatFRT(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? `${m}m ${pad(s)}s` : `${s}s`;
}

function formatCurrencyBR(value: number): string {
  if (value >= 1_000_000) {
    return `R$ ${(value / 1_000_000).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mi`;
  }
  if (value >= 10_000) {
    return `R$ ${(value / 1_000).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mil`;
  }
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
}

function pctDelta(current: number, previous: number): number {
  if (previous === 0) return current > 0 ? 100 : 0;
  return parseFloat((((current - previous) / previous) * 100).toFixed(1));
}

// ── Agregação de KPIs Operacionais + Comerciais (360º) ──────────────────────

type ConsultantSummary = {
  operatorId: string;
  name: string;
  interactions: number;
  dealsWon: number;
  wonValue: number;
  dealsCreated: number;
  resolvedCards: number;
  overdueCount: number;
  avgQa: number | null;
};

type StageDistributionItem = {
  stageName: string;
  pipelineName: string;
  count: number;
};

export type RawKpis = {
  volume: number;
  totalChats: number;
  closed: number;
  unansweredChats: number;
  sla: number;
  hasSlaSample: boolean;
  overdueSlaCount: number;
  frt: number;
  hasFrtSample: boolean;
  qa: number;
  hasQaSample: boolean;
  satisfied: number;
  neutral: number;
  frustrated: number;
  hasSentimentSample: boolean;
  totalAudits: number;
  frictionAuditsCount: number;
  // Métricas comerciais CRM
  dealsCreatedCount: number;
  dealsCreatedValue: number;
  dealsWonCount: number;
  dealsWonValue: number;
  dealsLostCount: number;
  dealsLostValue: number;
  openPipelineCount: number;
  openPipelineValue: number;
  topLossReasons: { reason: string; count: number; value: number }[];
  // Métricas de Funil de Atendimentos / Pós-Venda / Financeiro
  cardsOpenedCount: number;
  cardsResolvedCount: number;
  cardsTouchedCount: number;
  openBacklogCount: number;
  resolutionRatePct: number;
  stageDistribution: StageDistributionItem[];
  serviceAvgResolutionHours: number | null;
  serviceSlaCompliancePct: number | null;
  serviceSlaSampleCount: number;
  serviceOverdueOpenCount: number;
  serviceRetentionSavedCount: number;
  serviceConversionsGeneratedCount: number;
  serviceReopenedCount: number;
  serviceCsatAvg: number | null;
  serviceCsatCount: number;
  // Atividades e Tarefas
  tasksCompletedCount: number;
  tasksOverdueCount: number;
  // Ranking de Consultores
  topConsultants: ConsultantSummary[];
  alertConsultants: ConsultantSummary[];
  sources: string[];
};

const RESOLVED_STAGE_REGEX = /(finaliz|conclu|resolvid|encerrad|entregue|solucionad)/i;
const TEST_PIPELINE_REGEX = /(funil\s+de\s+teste|\btestes?\b)/i;
const POS_VENDA_PIPELINE_REGEX = /(suporte|pos[\s-]?venda|p[oó]s[\s-]?venda|assist[eê]ncia|atendimento|sac|chamado|ouvidoria)/i;
const FINANCEIRO_PIPELINE_REGEX = /(financ|cobran[cç]a|faturamento|fiscal|contab)/i;

export function matchesDealReportProfile(
  reportProfile: ScopeReportProfile,
  pipelineName: string,
  sectorCurrent?: string | null,
): boolean {
  if (TEST_PIPELINE_REGEX.test(pipelineName)) return false;
  if (reportProfile === "pos_venda") {
    const secNorm = (sectorCurrent || "").toLowerCase();
    return (
      POS_VENDA_PIPELINE_REGEX.test(pipelineName) ||
      /(suporte|pos_venda|pos-venda|assistencia|sac)/.test(secNorm)
    );
  }
  if (reportProfile === "financeiro") {
    const secNorm = (sectorCurrent || "").toLowerCase();
    return FINANCEIRO_PIPELINE_REGEX.test(pipelineName) || secNorm.includes("financ");
  }
  return true;
}

/**
 * Filtro híbrido de negociações/chamados por escopo:
 * 1. Nunca inclui funis de teste (ex.: FUNIL DE TESTE / FUNIL DE TESTES).
 * 2. Se o(s) setor(es) do escopo possuem funis CRM vinculados (`scopedPipelineIds`),
 *    exige que o card pertença explicitamente a um desses funis (além do filtro de
 *    operadores do setor aplicado pelo chamador).
 * 3. Caso contrário, aplica a classificação de perfil operacional (`matchesDealReportProfile`).
 */
export function matchesDealForScope(
  deal: { pipelineId?: string | null; sectorCurrent?: string | null },
  pipelineName: string,
  reportProfile: ScopeReportProfile,
  scopedPipelineIds?: Set<string> | null,
): boolean {
  if (TEST_PIPELINE_REGEX.test(pipelineName)) return false;
  if (scopedPipelineIds && scopedPipelineIds.size > 0) {
    return Boolean(deal.pipelineId && scopedPipelineIds.has(deal.pipelineId));
  }
  return matchesDealReportProfile(reportProfile, pipelineName, deal.sectorCurrent);
}

async function aggregateKpis(
  tenantId: string,
  start: Date,
  end: Date,
  scope?: ReportScopeFilter | null,
): Promise<RawKpis> {
  const isScoped = Boolean(scope && scope.scopeKey && scope.scopeKey !== "all");
  const reportProfile: ScopeReportProfile = scope?.reportProfile ?? "comercial";
  const isServiceProfile = reportProfile === "pos_venda" || reportProfile === "financeiro";
  const scopedOpSet =
    isScoped && Array.isArray(scope?.operatorIds) ? new Set(scope.operatorIds) : null;
  const scopedSecSet =
    isScoped && Array.isArray(scope?.sectorIds) ? new Set(scope.sectorIds) : null;
  const scopedPipelineSet =
    isScoped && Array.isArray(scope?.pipelineIds) && scope.pipelineIds.length > 0
      ? new Set(scope.pipelineIds)
      : null;
  const includeUnassigned = Boolean(scope?.includeUnassigned);

  const matchesConvScope = (c: { operatorId?: string | null; sectorId?: string | null }) => {
    if (!isScoped) return true;
    if (c.operatorId) return Boolean(scopedOpSet?.has(c.operatorId));
    if (c.sectorId) return Boolean(scopedSecSet?.has(c.sectorId));
    return includeUnassigned;
  };
  const matchesOpScope = (opId?: string | null) => {
    if (!isScoped) return true;
    if (!opId) return includeUnassigned;
    return Boolean(scopedOpSet?.has(opId));
  };

  // 1. Operadores do tenant
  const rawTenantOperators = await db
    .select({ id: operators.id, name: operators.name, email: operators.email })
    .from(operators)
    .where(eq(operators.tenantId, tenantId));
  const opIdByEmail = new Map<string, string>();
  for (const op of rawTenantOperators) {
    if (op.email) opIdByEmail.set(op.email.trim().toLowerCase(), op.id);
  }
  const tenantOperators = isScoped
    ? rawTenantOperators.filter((o) => matchesOpScope(o.id))
    : rawTenantOperators;
  const opNameById = new Map<string, string>(tenantOperators.map((o) => [o.id, o.name]));

  // 2. Conversas ativas/criadas no período + TODAS as mensagens enviadas/recebidas no período
  const [rawConvs, rawPeriodMessages] = await Promise.all([
    db
      .select({
        id: conversations.id,
        operatorId: conversations.operatorId,
        sectorId: conversations.sectorId,
        queueState: conversations.queueState,
        unreadCount: conversations.unreadCount,
        createdAt: conversations.createdAt,
        lastMessageTime: conversations.lastMessageTime,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.tenantId, tenantId),
          sql`NOT (${conversations.id} LIKE 'conv-rdc-%' AND ${conversations.queueState} = 'finalizados')`,
          or(
            and(gte(conversations.createdAt, start), lt(conversations.createdAt, end)),
            and(gte(conversations.lastMessageTime, start), lt(conversations.lastMessageTime, end)),
          ),
        ),
      ),
    db
      .select({
        id: messages.id,
        conversationId: messages.conversationId,
        senderType: messages.senderType,
        sentAt: messages.sentAt,
      })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, tenantId),
          sql`COALESCE(${messages.provider}, '') <> 'rd_conversas'`,
          gte(messages.sentAt, start),
          lt(messages.sentAt, end),
        ),
      ),
  ]);

  // Resolve conversas que tiveram mensagens neste período, mesmo que `lastMessageTime` tenha
  // sido atualizado em dias posteriores (corrige bug que zerava relatórios retroativos escopados).
  const convMap = new Map<
    string,
    {
      id: string;
      operatorId: string | null;
      sectorId: string | null;
      queueState: string | null;
      unreadCount: number | null;
    }
  >();
  for (const c of rawConvs) {
    convMap.set(c.id, c);
  }

  const missingMsgConvIds: string[] = [];
  const seenMissing = new Set<string>();
  for (const m of rawPeriodMessages) {
    if (!convMap.has(m.conversationId) && !seenMissing.has(m.conversationId)) {
      seenMissing.add(m.conversationId);
      missingMsgConvIds.push(m.conversationId);
    }
  }

  if (missingMsgConvIds.length > 0) {
    const CHUNK = 500;
    for (let i = 0; i < missingMsgConvIds.length; i += CHUNK) {
      const slice = missingMsgConvIds.slice(i, i + CHUNK);
      const extraConvs = await db
        .select({
          id: conversations.id,
          operatorId: conversations.operatorId,
          sectorId: conversations.sectorId,
          queueState: conversations.queueState,
          unreadCount: conversations.unreadCount,
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.tenantId, tenantId),
            inArray(conversations.id, slice),
          ),
        );
      for (const ec of extraConvs) {
        convMap.set(ec.id, ec);
      }
    }
  }

  const allResolvedConvs = Array.from(convMap.values());
  const convs = isScoped ? allResolvedConvs.filter((c) => matchesConvScope(c)) : allResolvedConvs;
  const scopedConvIdSet = new Set(convs.map((c) => c.id));

  const periodMessages = isScoped
    ? rawPeriodMessages.filter((m) => scopedConvIdSet.has(m.conversationId))
    : rawPeriodMessages;

  const uniqueActiveConvIds = new Set<string>([
    ...convs.map((c) => c.id),
    ...periodMessages.map((m) => m.conversationId),
  ]);

  const totalChats = uniqueActiveConvIds.size;
  const closedChats = convs.filter((c) => c.queueState === "finalizados").length;
  const unansweredChats = convs.filter((c) => c.queueState !== "finalizados" && (c.unreadCount ?? 0) > 0).length;

  // 3. SLA e Tempo de 1ª Resposta
  const rawSlaLogs = await db
    .select()
    .from(responseTimeLogs)
    .where(
      and(
        eq(responseTimeLogs.tenantId, tenantId),
        gte(responseTimeLogs.clientMessageAt, start),
        lt(responseTimeLogs.clientMessageAt, end),
      ),
    );
  const slaLogs = isScoped
    ? rawSlaLogs.filter((l) => matchesOpScope(l.operatorId) || scopedConvIdSet.has(l.conversationId))
    : rawSlaLogs;

  // Garante que conversas onde um operador do escopo respondeu no período entrem na contagem,
  // mesmo que a conversa tenha sido reatribuída para outro setor em dias posteriores.
  for (const l of slaLogs) {
    if (l.conversationId && (!isScoped || matchesOpScope(l.operatorId))) {
      uniqueActiveConvIds.add(l.conversationId);
    }
  }
  const effectiveTotalChats = uniqueActiveConvIds.size;

  const startIsoDate = start.toISOString().slice(0, 10);
  const endIsoDate = end.toISOString().slice(0, 10);
  const rawDailyMetricsRows = await db
    .select()
    .from(operatorDailyMetrics)
    .where(
      and(
        eq(operatorDailyMetrics.tenantId, tenantId),
        gte(operatorDailyMetrics.date, startIsoDate),
        lt(operatorDailyMetrics.date, `${endIsoDate}Z`),
      ),
    );
  const dailyMetricsRows = isScoped
    ? rawDailyMetricsRows.filter((r) => matchesOpScope(r.operatorId))
    : rawDailyMetricsRows;

  // 4. Negociações / Chamados CRM e Atividades no período (exclui testes e legados arquivados)
  const [rawTenantDeals, rawStages, rawPipelines] = await Promise.all([
    db
      .select()
      .from(crmDeals)
      .where(
        and(
          eq(crmDeals.tenantId, tenantId),
          eq(crmDeals.isTest, false),
          eq(crmDeals.isLegacy, false),
        ),
      ),
    db
      .select({
        id: crmStages.id,
        name: crmStages.name,
        pipelineId: crmStages.pipelineId,
      })
      .from(crmStages)
      .where(eq(crmStages.tenantId, tenantId)),
    db
      .select({
        id: crmPipelines.id,
        name: crmPipelines.name,
        mode: crmPipelines.mode,
        serviceConfig: crmPipelines.serviceConfig,
      })
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId)),
  ]);

  const pipelineNameById = new Map<string, string>(rawPipelines.map((p) => [p.id, p.name]));
  const pipelineById = new Map(rawPipelines.map((p) => [p.id, p]));
  const stageById = new Map<string, { name: string; pipelineName: string; isResolvedStage: boolean }>();
  for (const st of rawStages) {
    stageById.set(st.id, {
      name: st.name,
      pipelineName: pipelineNameById.get(st.pipelineId) || "Funil",
      isResolvedStage: RESOLVED_STAGE_REGEX.test(st.name || ""),
    });
  }

  const allTenantDeals = rawTenantDeals.filter((d) => {
    if (isScoped && !matchesOpScope(d.operatorId)) return false;
    const pipe = pipelineById.get(d.pipelineId);
    const pName = pipe?.name || "";
    if (reportProfile === "pos_venda" && !scopedPipelineSet && normalizePipelineMode(pipe?.mode) === "service") {
      return true;
    }
    return matchesDealForScope(d, pName, reportProfile, scopedPipelineSet);
  });

  const dealsCreated = allTenantDeals.filter(
    (d) => d.createdAt >= start && d.createdAt < end,
  );
  const dealsWon = allTenantDeals.filter(
    (d) =>
      d.status === "won" &&
      ((d.closedAt && d.closedAt >= start && d.closedAt < end) ||
        (!d.closedAt && d.updatedAt >= start && d.updatedAt < end)),
  );
  const dealsLost = allTenantDeals.filter(
    (d) =>
      d.status === "lost" &&
      ((d.closedAt && d.closedAt >= start && d.closedAt < end) ||
        (!d.closedAt && d.updatedAt >= start && d.updatedAt < end)),
  );
  const dealsTouched = allTenantDeals.filter(
    (d) =>
      (d.createdAt >= start && d.createdAt < end) ||
      (d.updatedAt >= start && d.updatedAt < end) ||
      (d.closedAt && d.closedAt >= start && d.closedAt < end),
  );
  const openDeals = allTenantDeals.filter((d) => d.status === "open");

  // Para funis de Pós-Venda / Suporte / Financeiro, cards movidos para etapa "Finalizados/Concluídos/Resolvidos"
  // contam como resolvidos no período mesmo quando status permanece 'open'.
  const resolvedCardsInPeriod = allTenantDeals.filter((d) => {
    const stageInfo = d.stageId ? stageById.get(d.stageId) : undefined;
    const isResolvedStatus = d.status === "won";
    const isResolvedByStage = Boolean(stageInfo?.isResolvedStage);
    if (!isResolvedStatus && !isResolvedByStage) return false;
    const refTime = d.closedAt ?? d.updatedAt;
    return Boolean(refTime && refTime >= start && refTime < end);
  });

  // Backlog aberto real (excluindo etapas de finalização/conclusão) + distribuição por etapa
  const stageCounts = new Map<string, StageDistributionItem>();
  let openBacklogCount = 0;
  for (const d of openDeals) {
    const stageInfo = d.stageId ? stageById.get(d.stageId) : undefined;
    if (stageInfo?.isResolvedStage) continue;
    openBacklogCount += 1;
    const key = d.stageId || "__sem_etapa__";
    const cur = stageCounts.get(key) ?? {
      stageName: stageInfo?.name || "Sem etapa",
      pipelineName: stageInfo?.pipelineName || "Atendimentos",
      count: 0,
    };
    cur.count += 1;
    stageCounts.set(key, cur);
  }
  const stageDistribution = [...stageCounts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 4);

  const cardsOpenedCount = dealsCreated.length;
  const cardsResolvedCount = resolvedCardsInPeriod.length;
  const cardsTouchedCount = dealsTouched.length;
  const resolutionRatePct =
    cardsOpenedCount + cardsResolvedCount > 0
      ? Math.round((cardsResolvedCount / Math.max(1, cardsOpenedCount + cardsResolvedCount)) * 100)
      : effectiveTotalChats > 0
      ? Math.round((closedChats / effectiveTotalChats) * 100)
      : 0;

  // Métricas reais de Modalidade Serviço / Pós-Venda (TMA líquido, SLA de chamados, Retenção, Conversões Comerciais, Reaberturas, CSAT)
  const scopedDealIdSet = new Set(allTenantDeals.map((d) => d.id));
  const serviceConversionsGeneratedCount = rawTenantDeals.filter(
    (d) => d.originDealId && scopedDealIdSet.has(d.originDealId) && d.createdAt >= start && d.createdAt < end,
  ).length;

  let serviceResHoursSum = 0;
  let serviceResHoursCount = 0;
  let serviceSlaMet = 0;
  let serviceSlaMissed = 0;
  let serviceRetentionSavedCount = 0;
  let serviceCsatSum = 0;
  let serviceCsatCount = 0;
  for (const d of resolvedCardsInPeriod) {
    if (isRetentionOutcome(d.resolutionOutcome, d.isRetentionSaved)) {
      serviceRetentionSavedCount += 1;
    }
    if (d.resolutionOutcome !== "Finalizado (histórico)") {
      const effSec = computeEffectiveResolutionSeconds(d);
      if (effSec !== null) {
        serviceResHoursSum += effSec / 3600;
        serviceResHoursCount += 1;
      }
      const svcCfg = normalizeServiceConfig(pipelineById.get(d.pipelineId)?.serviceConfig);
      const slaSnap = computeServiceSlaSnapshot(d, { fallbackSlaHours: svcCfg.defaultSlaHours, now: end });
      if (slaSnap.state === "met") serviceSlaMet += 1;
      else if (slaSnap.state === "missed") serviceSlaMissed += 1;
    }
    if (typeof d.csatScore === "number" && d.csatScore >= 1 && d.csatScore <= 5) {
      serviceCsatSum += d.csatScore;
      serviceCsatCount += 1;
    }
  }
  let serviceOverdueOpenCount = 0;
  for (const d of openDeals) {
    const stageInfo = d.stageId ? stageById.get(d.stageId) : undefined;
    if (stageInfo?.isResolvedStage) continue;
    const svcCfg = normalizeServiceConfig(pipelineById.get(d.pipelineId)?.serviceConfig);
    const slaSnap = computeServiceSlaSnapshot(d, { fallbackSlaHours: svcCfg.defaultSlaHours, now: end });
    if (slaSnap.state === "breached") serviceOverdueOpenCount += 1;
  }
  const serviceReopenedCount = allTenantDeals.filter(
    (d) => (d.reopenCount ?? 0) > 0 && d.lastReopenedAt && d.lastReopenedAt >= start && d.lastReopenedAt < end,
  ).length;
  const serviceAvgResolutionHours =
    serviceResHoursCount > 0 ? Math.round((serviceResHoursSum / serviceResHoursCount) * 10) / 10 : null;
  const serviceSlaSampleCount = serviceSlaMet + serviceSlaMissed;
  const serviceSlaCompliancePct =
    serviceSlaSampleCount > 0 ? Math.round((serviceSlaMet / serviceSlaSampleCount) * 100) : null;
  const serviceCsatAvg =
    serviceCsatCount > 0 ? Math.round((serviceCsatSum / serviceCsatCount) * 10) / 10 : null;

  const sumDealVal = (list: typeof allTenantDeals) =>
    list.reduce((acc, d) => acc + (parseFloat(String(d.value ?? "0")) || 0), 0);

  const dealsCreatedValue = sumDealVal(dealsCreated);
  const dealsWonValue = sumDealVal(dealsWon);
  const dealsLostValue = sumDealVal(dealsLost);
  const openPipelineValue = sumDealVal(openDeals);

  // Top motivos de perda no período
  const lossMap = new Map<string, { reason: string; count: number; value: number }>();
  for (const d of dealsLost) {
    const r = (d.lossReason || "Motivo não informado").trim();
    const cur = lossMap.get(r) ?? { reason: r, count: 0, value: 0 };
    cur.count += 1;
    cur.value += parseFloat(String(d.value ?? "0")) || 0;
    lossMap.set(r, cur);
  }
  const topLossReasons = [...lossMap.values()].sort((a, b) => b.count - a.count).slice(0, 3);

  // Atividades do CRM e Tarefas
  const rawPeriodActivities = await db
    .select()
    .from(crmDealActivities)
    .where(
      and(
        eq(crmDealActivities.tenantId, tenantId),
        or(
          and(gte(crmDealActivities.createdAt, start), lt(crmDealActivities.createdAt, end)),
          and(gte(crmDealActivities.updatedAt, start), lt(crmDealActivities.updatedAt, end)),
        ),
      ),
    );
  const periodActivities = isScoped
    ? rawPeriodActivities.filter((a) =>
        matchesOpScope(a.assignedToOperatorId || a.operatorId),
      )
    : rawPeriodActivities;

  const rawPendingActivities = await db
    .select()
    .from(crmDealActivities)
    .where(
      and(
        eq(crmDealActivities.tenantId, tenantId),
        eq(crmDealActivities.status, "pending"),
        lt(crmDealActivities.dueDate, end),
      ),
    );
  const allPendingActivities = isScoped
    ? rawPendingActivities.filter((a) =>
        matchesOpScope(a.assignedToOperatorId || a.operatorId),
      )
    : rawPendingActivities;

  const rawPeriodTasks = await db
    .select()
    .from(tasks)
    .where(eq(tasks.tenantId, tenantId));
  const periodTasks = isScoped
    ? rawPeriodTasks.filter((t) => {
        const emailKey = t.operatorEmail ? t.operatorEmail.trim().toLowerCase() : "";
        const resolvedOpId = emailKey ? (opIdByEmail.get(emailKey) ?? null) : null;
        if (resolvedOpId) return matchesOpScope(resolvedOpId);
        if (t.chatConversationId && scopedConvIdSet.has(t.chatConversationId)) return true;
        return !emailKey && includeUnassigned;
      })
    : rawPeriodTasks;

  const tasksCompletedCount =
    periodActivities.filter((a) => a.status === "completed").length +
    periodTasks.filter((t) => t.status === "done" || t.status === "completed").length;

  const tasksOverdueCount =
    allPendingActivities.filter((a) => a.dueDate && a.dueDate < end).length +
    periodTasks.filter((t) => t.status !== "done" && t.status !== "completed" && t.dueDate && t.dueDate < end).length;

  // Cálculo consolidado de SLA e FRT — APENAS com amostra real (zero números inventados/hardcoded)
  const totalSlaLogs = slaLogs.length;
  const overdueSlaLogs = slaLogs.filter((l) => l.isOverdue).length;
  const odmConvs = dailyMetricsRows.reduce((s, r) => s + (r.totalConversations ?? 0), 0);
  const odmOverdue = dailyMetricsRows.reduce((s, r) => s + (r.overdueCount ?? 0), 0);

  const hasSlaSample = totalSlaLogs > 0 || odmConvs > 0;
  let metSlaPct = 0;
  const overdueSlaCount = overdueSlaLogs + odmOverdue;
  if (totalSlaLogs > 0) {
    metSlaPct = ((totalSlaLogs - overdueSlaLogs) / totalSlaLogs) * 100;
  } else if (odmConvs > 0) {
    metSlaPct = Math.max(0, ((odmConvs - odmOverdue) / odmConvs) * 100);
  }

  const validResponseTimes = slaLogs
    .map((l) => l.responseTimeSeconds)
    .filter((v): v is number => typeof v === "number" && v > 0);
  const odmResponseTimes = dailyMetricsRows
    .map((r) => r.avgResponseTimeSeconds)
    .filter((v): v is number => typeof v === "number" && v > 0);

  const hasFrtSample = validResponseTimes.length > 0 || odmResponseTimes.length > 0;
  let avgFRT = 0;
  if (validResponseTimes.length > 0) {
    avgFRT = validResponseTimes.reduce((sum, val) => sum + val, 0) / validResponseTimes.length;
  } else if (odmResponseTimes.length > 0) {
    avgFRT = odmResponseTimes.reduce((sum, val) => sum + val, 0) / odmResponseTimes.length;
  }

  // 5. Auditorias de QA e Sentimento (ignorando testes descartados e sem inventar dados quando não houve atendimento)
  const rawAudits = await db
    .select()
    .from(aiConversationAudits)
    .where(
      and(
        eq(aiConversationAudits.tenantId, tenantId),
        gte(aiConversationAudits.auditedAt, start),
        lt(aiConversationAudits.auditedAt, end),
        sql`COALESCE(${aiConversationAudits.rawAiResponse}->>'dismissedAsTest', 'false') != 'true'`,
      ),
    );
  const audits = isScoped
    ? rawAudits.filter((a) => matchesOpScope(a.operatorId) || scopedConvIdSet.has(a.conversationId))
    : rawAudits;

  // Só usa amostra recente (últimos 14 dias) se houve atendimentos no período mas ainda sem auditoria concluída na janela
  const recentAuditCutoff = new Date(end.getTime() - 14 * 24 * 60 * 60 * 1000);
  const fallbackAudits =
    audits.length > 0
      ? audits
      : effectiveTotalChats > 0
      ? await db
          .select()
          .from(aiConversationAudits)
          .where(
            and(
              eq(aiConversationAudits.tenantId, tenantId),
              gte(aiConversationAudits.auditedAt, recentAuditCutoff),
              lt(aiConversationAudits.auditedAt, end),
              sql`COALESCE(${aiConversationAudits.rawAiResponse}->>'dismissedAsTest', 'false') != 'true'`,
            ),
          )
          .orderBy(desc(aiConversationAudits.auditedAt))
          .limit(isScoped ? 80 : 25)
      : [];

  const effectiveAudits = isScoped
    ? fallbackAudits
        .filter((a) => matchesOpScope(a.operatorId) || scopedConvIdSet.has(a.conversationId))
        .slice(0, 25)
    : fallbackAudits;

  const scores = effectiveAudits
    .map((a) => a.performanceScore)
    .filter((v): v is number => typeof v === "number" && v > 0);

  const hasQaSample = scores.length > 0;
  const avgScore = hasQaSample
    ? scores.reduce((sum, val) => sum + val, 0) / scores.length
    : 0;

  const satisfiedCount = effectiveAudits.filter((a) => a.clientSentiment === "satisfeito").length;
  const neutralCount = effectiveAudits.filter((a) => a.clientSentiment === "neutro").length;
  const frustratedCount = effectiveAudits.filter((a) => a.clientSentiment === "frustrado").length;
  const frictionAuditsCount = effectiveAudits.filter(
    (a) => a.clientSentiment === "frustrado" || a.hadRudeLanguage || a.hadLongResponseGap,
  ).length;
  const totalSentiment = satisfiedCount + neutralCount + frustratedCount;

  const hasSentimentSample = totalSentiment > 0;
  let satisfiedPct = 0;
  let neutralPct = 0;
  let frustratedPct = 0;
  if (hasSentimentSample) {
    satisfiedPct = Math.round((satisfiedCount / totalSentiment) * 100);
    neutralPct = Math.round((neutralCount / totalSentiment) * 100);
    frustratedPct = Math.max(0, 100 - satisfiedPct - neutralPct);
  }

  // 6. Performance por Consultor no período
  const consultantStatsMap = new Map<string, ConsultantSummary>();
  const ensureConsultant = (opId: string | null | undefined) => {
    if (!opId) return null;
    const name = opNameById.get(opId);
    if (!name) return null;
    let entry = consultantStatsMap.get(opId);
    if (!entry) {
      entry = {
        operatorId: opId,
        name,
        interactions: 0,
        dealsWon: 0,
        wonValue: 0,
        dealsCreated: 0,
        resolvedCards: 0,
        overdueCount: 0,
        avgQa: null,
      };
      consultantStatsMap.set(opId, entry);
    }
    return entry;
  };

  for (const c of convs) {
    const entry = ensureConsultant(c.operatorId);
    if (entry) entry.interactions += 1;
  }
  for (const d of dealsCreated) {
    const entry = ensureConsultant(d.operatorId);
    if (entry) {
      entry.dealsCreated += 1;
      entry.interactions += 1;
    }
  }
  for (const d of resolvedCardsInPeriod) {
    const entry = ensureConsultant(d.operatorId);
    if (entry) {
      entry.resolvedCards += 1;
    }
  }
  for (const d of dealsWon) {
    const entry = ensureConsultant(d.operatorId);
    if (entry) {
      entry.dealsWon += 1;
      entry.wonValue += parseFloat(String(d.value ?? "0")) || 0;
      entry.interactions += 1;
    }
  }
  for (const a of periodActivities) {
    const entry = ensureConsultant(a.assignedToOperatorId || a.operatorId);
    if (entry) entry.interactions += 1;
  }
  for (const l of slaLogs) {
    if (l.isOverdue) {
      const entry = ensureConsultant(l.operatorId);
      if (entry) entry.overdueCount += 1;
    }
  }
  for (const a of allPendingActivities) {
    if (a.dueDate && a.dueDate < end) {
      const entry = ensureConsultant(a.assignedToOperatorId || a.operatorId);
      if (entry) entry.overdueCount += 1;
    }
  }

  const allConsultants = [...consultantStatsMap.values()].filter(
    (c) => c.interactions > 0 || c.dealsWon > 0 || c.resolvedCards > 0 || c.overdueCount > 0,
  );
  const topConsultants = [...allConsultants]
    .sort((a, b) =>
      isServiceProfile
        ? b.resolvedCards - a.resolvedCards || b.interactions - a.interactions
        : b.wonValue - a.wonValue || b.dealsWon - a.dealsWon || b.interactions - a.interactions,
    )
    .slice(0, 3);
  const alertConsultants = [...allConsultants]
    .filter((c) => c.overdueCount > 0)
    .sort((a, b) => b.overdueCount - a.overdueCount)
    .slice(0, 3);

  // Volume total operacional (conversas ativas + movimentações no funil quando aplicável)
  const effectiveVolume =
    effectiveTotalChats > 0
      ? effectiveTotalChats
      : Math.max(dealsTouched.length + periodActivities.length, dealsCreated.length);

  // Fontes dinâmicas exibidas nos chips do Hero (apenas evidências reais — zero chips fantasma)
  const sources: string[] = [];
  if (reportProfile === "pos_venda") {
    if (effectiveTotalChats > 0) sources.push(`${effectiveTotalChats} atendimentos ativos`);
    if (cardsTouchedCount > 0) sources.push(`${cardsTouchedCount} chamados movimentados`);
    if (cardsResolvedCount > 0) sources.push(`${cardsResolvedCount} chamados resolvidos`);
    if (audits.length > 0) sources.push(`${audits.length} auditorias QA`);
    if (periodActivities.length > 0) sources.push(`${periodActivities.length} acompanhamentos`);
    if (hasSlaSample && sources.length < 4) sources.push("SLA & Tempos");
    if (hasSentimentSample && sources.length < 4) sources.push("Satisfação do Cliente");
    if (openBacklogCount > 0) sources.push(`${openBacklogCount} chamados em aberto`);
    if (effectiveVolume === 0) sources.unshift("Sem novos atendimentos no período");
  } else if (reportProfile === "financeiro") {
    if (effectiveTotalChats > 0) sources.push(`${effectiveTotalChats} atendimentos ativos`);
    if (cardsTouchedCount > 0) sources.push(`${cardsTouchedCount} demandas financeiras`);
    if (cardsResolvedCount > 0) sources.push(`${cardsResolvedCount} demandas concluídas`);
    if (audits.length > 0) sources.push(`${audits.length} auditorias QA`);
    if (periodActivities.length > 0) sources.push(`${periodActivities.length} rotinas registradas`);
    if (hasSlaSample && sources.length < 4) sources.push("SLA & Tempos");
    if (hasSentimentSample && sources.length < 4) sources.push("Qualidade & Retorno");
    if (openBacklogCount > 0) sources.push(`${openBacklogCount} pendências abertas`);
    if (effectiveVolume === 0) sources.unshift("Sem novos atendimentos no período");
  } else {
    if (effectiveTotalChats > 0) sources.push(`${effectiveTotalChats} conversas ativas`);
    if (dealsTouched.length > 0) sources.push(`${dealsTouched.length} negociações CRM`);
    if (dealsWon.length > 0) sources.push(`${dealsWon.length} vendas (${formatCurrencyBR(dealsWonValue)})`);
    if (audits.length > 0) sources.push(`${audits.length} auditorias QA`);
    if (periodActivities.length > 0) sources.push(`${periodActivities.length} atividades CRM`);
    if (hasSlaSample && sources.length < 4) sources.push("SLA & Tempos");
    if (hasSentimentSample && sources.length < 4) sources.push("Sentimento por IA");
    if (openPipelineCount > 0) sources.push(`Pipeline ${formatCurrencyBR(openPipelineValue)}`);
    if (effectiveVolume === 0) sources.unshift("Sem movimentação no período");
  }

  return {
    volume: effectiveVolume,
    totalChats: effectiveTotalChats,
    closed: closedChats > 0 ? closedChats : (isServiceProfile ? cardsResolvedCount : dealsWon.length) + tasksCompletedCount,
    unansweredChats,
    sla: hasSlaSample ? parseFloat(metSlaPct.toFixed(1)) : 0,
    hasSlaSample,
    overdueSlaCount,
    frt: hasFrtSample ? Math.round(avgFRT) : 0,
    hasFrtSample,
    qa: hasQaSample ? parseFloat((avgScore / 10).toFixed(1)) : 0,
    hasQaSample,
    satisfied: satisfiedPct,
    neutral: neutralPct,
    frustrated: frustratedPct,
    hasSentimentSample,
    totalAudits: audits.length,
    frictionAuditsCount,
    dealsCreatedCount: dealsCreated.length,
    dealsCreatedValue,
    dealsWonCount: dealsWon.length,
    dealsWonValue,
    dealsLostCount: dealsLost.length,
    dealsLostValue,
    openPipelineCount: openDeals.length,
    openPipelineValue,
    topLossReasons,
    cardsOpenedCount,
    cardsResolvedCount,
    cardsTouchedCount,
    openBacklogCount,
    resolutionRatePct,
    stageDistribution,
    serviceAvgResolutionHours,
    serviceSlaCompliancePct,
    serviceSlaSampleCount,
    serviceOverdueOpenCount,
    serviceRetentionSavedCount,
    serviceConversionsGeneratedCount,
    serviceReopenedCount,
    serviceCsatAvg,
    serviceCsatCount,
    tasksCompletedCount,
    tasksOverdueCount,
    topConsultants,
    alertConsultants,
    sources: sources.slice(0, 5),
  };
}

// ── Volume Series (Fuso America/Sao_Paulo) ──────────────────────────────────

async function buildVolumeSeries(
  tenantId: string,
  start: Date,
  end: Date,
  type: "daily" | "weekly",
  scope?: ReportScopeFilter | null,
) {
  const isScoped = Boolean(scope && scope.scopeKey && scope.scopeKey !== "all");
  const scopedOpSet =
    isScoped && Array.isArray(scope?.operatorIds) ? new Set(scope.operatorIds) : null;
  const scopedSecSet =
    isScoped && Array.isArray(scope?.sectorIds) ? new Set(scope.sectorIds) : null;
  const includeUnassigned = Boolean(scope?.includeUnassigned);

  const matchesConvScope = (c: { operatorId?: string | null; sectorId?: string | null }) => {
    if (!isScoped) return true;
    if (c.operatorId) return Boolean(scopedOpSet?.has(c.operatorId));
    if (c.sectorId) return Boolean(scopedSecSet?.has(c.sectorId));
    return includeUnassigned;
  };

  // Usa mensagens reais da janela [start, end] para preservar a curva histórica mesmo quando
  // a conversa recebeu novas mensagens em dias posteriores.
  const rawMsgs = await db
    .select({
      conversationId: messages.conversationId,
      sentAt: messages.sentAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, tenantId),
        sql`COALESCE(${messages.provider}, '') <> 'rd_conversas'`,
        gte(messages.sentAt, start),
        lt(messages.sentAt, end),
      ),
    );

  let allowedMsgConvIds: Set<string> | null = null;
  if (isScoped && rawMsgs.length > 0) {
    allowedMsgConvIds = new Set<string>();
    const uniqueConvIds = Array.from(new Set(rawMsgs.map((m) => m.conversationId)));
    const CHUNK = 500;
    for (let i = 0; i < uniqueConvIds.length; i += CHUNK) {
      const slice = uniqueConvIds.slice(i, i + CHUNK);
      const convOwners = await db
        .select({
          id: conversations.id,
          operatorId: conversations.operatorId,
          sectorId: conversations.sectorId,
        })
        .from(conversations)
        .where(and(eq(conversations.tenantId, tenantId), inArray(conversations.id, slice)));
      for (const c of convOwners) {
        if (matchesConvScope(c)) allowedMsgConvIds.add(c.id);
      }
    }
  }

  const scopedMsgs = allowedMsgConvIds
    ? rawMsgs.filter((m) => allowedMsgConvIds!.has(m.conversationId))
    : rawMsgs;

  // Deduplica por (conversationId + bucket) para contar conversas ativas por faixa horária/dia
  const bucketKeyOf = (dt: Date): string => {
    const p = getBrtParts(dt);
    if (type === "daily") {
      const h = p.hour;
      return h < 9 ? "08h" : h < 11 ? "10h" : h < 13 ? "12h" : h < 15 ? "14h" : h < 17 ? "16h" : h < 19 ? "18h" : "20h";
    }
    const days = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
    return days[(p.dow + 6) % 7];
  };

  const labels =
    type === "daily"
      ? ["08h", "10h", "12h", "14h", "16h", "18h", "20h"]
      : ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
  const buckets = new Map<string, number>();
  labels.forEach((l) => buckets.set(l, 0));

  if (scopedMsgs.length > 0) {
    const seenConvBucket = new Set<string>();
    for (const m of scopedMsgs) {
      const b = bucketKeyOf(m.sentAt);
      const key = `${m.conversationId}|${b}`;
      if (seenConvBucket.has(key)) continue;
      seenConvBucket.add(key);
      buckets.set(b, (buckets.get(b) ?? 0) + 1);
    }
    return labels.map((label) => ({ label, value: buckets.get(label) ?? 0 }));
  }

  // Fallback para cards CRM reais criados/atualizados no período quando não houve mensagens no WhatsApp
  const reportProfile: ScopeReportProfile = scope?.reportProfile ?? "comercial";
  const scopedPipelineSet =
    isScoped && Array.isArray(scope?.pipelineIds) && scope.pipelineIds.length > 0
      ? new Set(scope.pipelineIds)
      : null;
  const allPipelines = await db
    .select({ id: crmPipelines.id, name: crmPipelines.name })
    .from(crmPipelines)
    .where(eq(crmPipelines.tenantId, tenantId));
  const pipeNameById = new Map(allPipelines.map((p) => [p.id, p.name]));

  const rawDeals = await db
    .select({
      createdAt: crmDeals.createdAt,
      updatedAt: crmDeals.updatedAt,
      operatorId: crmDeals.operatorId,
      pipelineId: crmDeals.pipelineId,
      sectorCurrent: crmDeals.sectorCurrent,
    })
    .from(crmDeals)
    .where(
      and(
        eq(crmDeals.tenantId, tenantId),
        eq(crmDeals.isTest, false),
        eq(crmDeals.isLegacy, false),
        or(
          and(gte(crmDeals.createdAt, start), lt(crmDeals.createdAt, end)),
          and(gte(crmDeals.updatedAt, start), lt(crmDeals.updatedAt, end)),
        ),
      ),
    );
  const deals = rawDeals.filter((d) => {
    if (!matchesDealForScope(d, pipeNameById.get(d.pipelineId) || "", reportProfile, scopedPipelineSet)) {
      return false;
    }
    if (!isScoped) return true;
    return d.operatorId ? Boolean(scopedOpSet?.has(d.operatorId)) : includeUnassigned;
  });

  for (const d of deals) {
    const dt = d.createdAt >= start && d.createdAt < end ? d.createdAt : d.updatedAt;
    const b = bucketKeyOf(dt);
    buckets.set(b, (buckets.get(b) ?? 0) + 1);
  }
  return labels.map((label) => ({ label, value: buckets.get(label) ?? 0 }));
}

// ── Feedback Context (aprendizado das avaliações anteriores) ────────────────

async function fetchFeedbackContext(tenantId: string): Promise<string> {
  try {
    const feedbacks = await db
      .select()
      .from(aiReportFeedback)
      .where(eq(aiReportFeedback.tenantId, tenantId))
      .orderBy(desc(aiReportFeedback.createdAt))
      .limit(50);

    if (feedbacks.length === 0) return "";

    const bySection = new Map<string, { up: number; down: number; comments: string[] }>();
    for (const fb of feedbacks) {
      const key = fb.sectionId;
      if (!bySection.has(key)) bySection.set(key, { up: 0, down: 0, comments: [] });
      const s = bySection.get(key)!;
      if (fb.vote === "up") s.up++;
      if (fb.vote === "down") s.down++;
      if (fb.comment && fb.comment.trim()) s.comments.push(fb.comment.trim());
    }

    const sectionLabels: Record<string, string> = {
      resumo: "Resumo executivo",
      volume: "Distribuição de volume",
      destaques: "Destaques positivos",
      sentimento: "Sentimento do cliente",
      gaps: "Oportunidades de melhoria",
      acoes: "Plano de ação",
    };

    const lines: string[] = [
      "Contexto de aprendizado baseado no feedback da diretoria/supervisão nos últimos relatórios:",
    ];
    for (const [sectionId, stats] of bySection.entries()) {
      const label = sectionLabels[sectionId] ?? sectionId;
      const totalVotes = stats.up + stats.down;
      if (totalVotes === 0 && stats.comments.length === 0) continue;
      const approval = totalVotes > 0 ? Math.round((stats.up / totalVotes) * 100) : 100;
      let line = `- "${label}": ${stats.up} úteis / ${stats.down} não úteis (${approval}% aprovação)`;
      if (stats.comments.length > 0) {
        line += `. Notas: "${stats.comments.slice(0, 3).join('"; "')}"`;
      }
      lines.push(line);
    }

    lines.push(
      "\nAjuste as seções com baixa aprovação para atender às expectativas da diretoria. Seja específico, cite valores em R$, nomes de consultores e motivos reais de perda.",
    );

    return lines.join("\n");
  } catch (e: any) {
    console.warn("[ReportBuilder] Não foi possível carregar feedback context:", e?.message);
    return "";
  }
}

// ── Chamada Vertex AI ───────────────────────────────────────────────────────

type AiAnalysis = {
  headline: string;
  summary: string;
  confidence: number;
  highlights: Finding[];
  gaps: Finding[];
  actions: Action[];
};

async function generateAiAnalysis(
  tenantId: string,
  type: "daily" | "weekly",
  period: string,
  current: RawKpis,
  previous: RawKpis,
  scope?: ReportScopeFilter | null,
): Promise<AiAnalysis> {
  const reportProfile: ScopeReportProfile = scope?.reportProfile ?? "comercial";
  const isPosVenda = reportProfile === "pos_venda";
  const isFinanceiro = reportProfile === "financeiro";
  const isServiceProfile = isPosVenda || isFinanceiro;

  // Quando não houve nenhuma movimentação na janela, retorna síntese determinística honesta
  // (evita custo desnecessário de LLM e qualquer risco de alucinação sobre métricas sem amostra).
  const hasAnyPeriodActivity =
    current.volume > 0 ||
    current.cardsOpenedCount > 0 ||
    current.cardsResolvedCount > 0 ||
    current.dealsCreatedCount > 0 ||
    current.dealsWonCount > 0 ||
    current.dealsLostCount > 0;
  if (!hasAnyPeriodActivity) {
    return buildFallbackAnalysis(current, previous, type, reportProfile);
  }

  try {
    const { vertexAi } = await import("./vertex-ai");
    const persona = getAiPersona(tenantId);
    const feedbackContext = await fetchFeedbackContext(tenantId);

    const slaText = current.hasSlaSample ? `${current.sla}%` : "Sem amostra no período";
    const prevSlaText = previous.hasSlaSample ? `${previous.sla}%` : "Sem amostra";
    const frtText = current.hasFrtSample ? formatFRT(current.frt) : "Sem amostra no período";
    const prevFrtText = previous.hasFrtSample ? formatFRT(previous.frt) : "Sem amostra";
    const qaText = current.hasQaSample ? `${current.qa.toFixed(1)}/10` : "Sem auditorias no período";
    const prevQaText = previous.hasQaSample ? `${previous.qa.toFixed(1)}/10` : "Sem auditorias";
    const sentimentText = current.hasSentimentSample
      ? `Satisfeitos: ${current.satisfied}% · Neutros: ${current.neutral}% · Frustrados: ${current.frustrated}%`
      : "Sem avaliações de sentimento auditadas no período";

    const topPerformersText =
      current.topConsultants.length > 0
        ? current.topConsultants
            .map((c) =>
              isServiceProfile
                ? `${c.name} (${c.interactions} atendimentos/movimentações, ${c.resolvedCards} ${isFinanceiro ? "demandas concluídas" : "chamados resolvidos"})`
                : `${c.name} (${c.interactions} interações, ${c.dealsWon} vendas = ${formatCurrencyBR(c.wonValue)})`,
            )
            .join("; ")
        : "Sem destaque individual registrado no ciclo";

    const alertConsultantsText =
      current.alertConsultants.length > 0
        ? current.alertConsultants.map((c) => `${c.name} (${c.overdueCount} pendências/atrasos)`).join("; ")
        : "Nenhum colaborador com atraso crítico";

    const stageDistributionText =
      current.stageDistribution.length > 0
        ? current.stageDistribution
            .map((s) => `${s.stageName} (${s.pipelineName}): ${s.count}`)
            .join(" · ")
        : "Sem backlog acumulado em aberto";

    const lossReasonsText =
      current.topLossReasons.length > 0
        ? current.topLossReasons
            .map((l) => `${l.reason} (${l.count}x · ${formatCurrencyBR(l.value)})`)
            .join("; ")
        : "Sem perdas registradas no período";

    const scopeContextBlock =
      scope && scope.scopeKey !== "all" && scope.scopeLabel
        ? `\nESCOPO SEGMENTADO DESTE RELATÓRIO: ${scope.scopeLabel}.\nAnalise exclusivamente os resultados, SLA, equipe e gargalos deste recorte gerencial, direcionando as recomendações ao gestor desta área.\n`
        : "";

    const strictNoHallucinationRule = `- NUNCA invente percentuais, tempos ou notas que não estejam explícitos nos dados acima. Se SLA, 1ª resposta, QA ou Sentimento aparecerem como "Sem amostra" ou "Sem auditorias", declare ausência de amostra sem gerar alarmes falsos.`;

    let prompt: string;
    if (isPosVenda) {
      prompt = `Você é ${persona.name}, a Inteligência Artificial Analítica Executiva da ${persona.company} (${persona.segment}).
Sua missão é gerar o Relatório Executivo ${type === "weekly" ? "Semanal" : "Diário"} (${period}) para a **Gestão de Pós-Venda & Suporte Técnico**, focado no **Funil de Atendimentos / Chamados Técnicos** (resolução, backlog por etapa, SLA, tempo de resposta, qualidade QA, atrito/satisfação e disciplina de retornos).${scopeContextBlock}

REGRAS CRÍTICAS DESTE PERFIL (PÓS-VENDA / SUPORTE TÉCNICO):
- NÃO trate esta operação como funil comercial de vendas.
- NÃO mencione "Vendas Ganhas", "Receita fechada em R$" ou "Diretoria Comercial".
- Foque 100% em: atendimentos/chamados abertos vs. resolvidos, taxa de resolução, backlog por etapa do funil de atendimento, conformidade de SLA, tempo médio de 1ª resposta, satisfação/atrito do cliente e gargalos da equipe técnica.
${strictNoHallucinationRule}

DADOS CONSOLIDADOS DO PERÍODO (${period}):
- Volume de Atendimentos / Chamados Ativos: ${current.volume} (anterior: ${previous.volume}) · Aguardando resposta agora: ${current.unansweredChats}
- SLA Cumprido: ${slaText} (anterior: ${prevSlaText}) · Tempo médio 1ª resposta: ${frtText} (anterior: ${prevFrtText}) · Alertas de atraso: ${current.overdueSlaCount}
- Qualidade & Satisfação: Nota Média QA ${qaText} (anterior: ${prevQaText}) · ${sentimentText} · Sinalizações de atrito/demora: ${current.frictionAuditsCount}
- Funil de Atendimentos / Suporte no Período:
  • Novos Chamados / Cards Abertos: ${current.cardsOpenedCount}
  • Chamados Resolvidos / Finalizados no Período: ${current.cardsResolvedCount} (Taxa de resolução estimada: ${current.resolutionRatePct}%)
  • TMA Líquido de Resolução: ${current.serviceAvgResolutionHours !== null ? `${current.serviceAvgResolutionHours}h` : "Sem amostra no período"} · SLA de Chamados: ${current.serviceSlaCompliancePct !== null ? `${current.serviceSlaCompliancePct}% (${current.serviceSlaSampleCount} avaliados)` : "Sem amostra"}
  • Backlog Aberto em Atendimento: ${current.openBacklogCount} chamados (${current.serviceOverdueOpenCount} com SLA vencido)
  • Distribuição do Backlog por Etapa: ${stageDistributionText}
  • Retenção / Devoluções Revertidas: ${current.serviceRetentionSavedCount} · Oportunidades Comerciais Geradas pelo Suporte: ${current.serviceConversionsGeneratedCount} · Chamados Reabertos: ${current.serviceReopenedCount}
  • Pesquisa CSAT WhatsApp: ${current.serviceCsatAvg !== null ? `${current.serviceCsatAvg}/5 (${current.serviceCsatCount} respostas)` : "Sem respostas no período"}
- Disciplina de Acompanhamento / Follow-up Técnico: ${current.tasksCompletedCount} concluídos · ${current.tasksOverdueCount} pendentes/atrasados
- Destaques da Equipe Técnica: ${topPerformersText}
- Atenção na Equipe (acúmulo/atrasos): ${alertConsultantsText}${feedbackContext ? `\n\n${feedbackContext}` : ""}

Retorne EXATAMENTE este formato JSON (sem markdown, sem backticks):
{
  "headline": "Título executivo curto e objetivo sobre o funil de atendimentos/suporte e SLA (max 85 chars)",
  "summary": "Resumo executivo denso de 2 a 3 frases conectando volume de chamados, resolução, backlog por etapa, SLA e satisfação do cliente para a gestão de Pós-Venda/Suporte.",
  "confidence": 94,
  "highlights": [
    {"title": "...", "detail": "...", "signal": "positive", "tag": "Suporte|Pós-Venda|Qualidade|SLA|Processo", "impact": "..."}
  ],
  "gaps": [
    {"title": "...", "detail": "...", "signal": "warning|critical", "tag": "Suporte|Pós-Venda|Qualidade|SLA|Processo|Backlog", "impact": "..."}
  ],
  "actions": [
    {"title": "...", "detail": "...", "owner": "Gestão de Pós-Venda / Suporte|Supervisão Técnica|Coordenação de Atendimento", "horizon": "Hoje|48 horas|Esta semana|Próximo ciclo", "priority": "Crítica|Alta|Média", "expected": "..."}
  ]
}

Gere 3 highlights, 3 gaps e 3 actions baseados nos dados reais acima. Cite etapas reais do funil de atendimento, tempos de SLA e nomes dos técnicos/analistas quando disponíveis.`;
    } else if (isFinanceiro) {
      prompt = `Você é ${persona.name}, a Inteligência Artificial Analítica Executiva da ${persona.company} (${persona.segment}).
Sua missão é gerar o Relatório Executivo ${type === "weekly" ? "Semanal" : "Diário"} (${period}) para a **Gestão Financeira**, focado em **Atendimentos & Pendências Financeiras** (demandas abertas/concluídas, SLA de retorno, qualidade, satisfação e disciplina de acompanhamento).${scopeContextBlock}

REGRAS CRÍTICAS DESTE PERFIL (FINANCEIRO):
- NÃO trate esta operação como funil comercial de vendas nem mencione "Diretoria Comercial" ou "vendas ganhas".
- Foque em atendimento ao cliente financeiro, agilidade de resposta, regularização de demandas/pendências, SLA e organização das rotinas da equipe.
${strictNoHallucinationRule}

DADOS CONSOLIDADOS DO PERÍODO (${period}):
- Volume de Atendimentos Financeiros: ${current.volume} (anterior: ${previous.volume}) · Aguardando resposta: ${current.unansweredChats}
- SLA Cumprido: ${slaText} (anterior: ${prevSlaText}) · Tempo médio 1ª resposta: ${frtText} (anterior: ${prevFrtText})
- Qualidade & Satisfação: Nota QA ${qaText} · ${sentimentText}
- Fluxo de Demandas Financeiras: ${current.cardsOpenedCount} abertas · ${current.cardsResolvedCount} concluídas (${current.resolutionRatePct}% resolução) · ${current.openBacklogCount} pendências abertas (${stageDistributionText})
- Rotinas & Follow-ups: ${current.tasksCompletedCount} concluídos · ${current.tasksOverdueCount} atrasados
- Destaques da Equipe: ${topPerformersText}
- Atenção na Equipe: ${alertConsultantsText}${feedbackContext ? `\n\n${feedbackContext}` : ""}

Retorne EXATAMENTE este formato JSON (sem markdown, sem backticks):
{
  "headline": "Título executivo curto sobre atendimentos financeiros, SLA e resolução (max 85 chars)",
  "summary": "Resumo executivo de 2 a 3 frases sobre atendimentos, resolução de demandas financeiras, SLA e satisfação.",
  "confidence": 94,
  "highlights": [
    {"title": "...", "detail": "...", "signal": "positive", "tag": "Financeiro|SLA|Qualidade|Processo", "impact": "..."}
  ],
  "gaps": [
    {"title": "...", "detail": "...", "signal": "warning|critical", "tag": "Financeiro|SLA|Qualidade|Processo", "impact": "..."}
  ],
  "actions": [
    {"title": "...", "detail": "...", "owner": "Gestão Financeira|Coordenação Financeira", "horizon": "Hoje|48 horas|Esta semana|Próximo ciclo", "priority": "Crítica|Alta|Média", "expected": "..."}
  ]
}

Gere 3 highlights, 3 gaps e 3 actions baseados nos dados reais acima.`;
    } else {
      prompt = `Você é ${persona.name}, a Inteligência Artificial Analítica Executiva da ${persona.company} (${persona.segment}).
Sua missão é gerar o Relatório Executivo ${type === "weekly" ? "Semanal" : "Diário"} (${period}) para a Gestão/Diretoria com visão 360º da operação (Atendimento, SLA, Qualidade QA, Funil Comercial CRM e Equipe).${scopeContextBlock}

REGRAS CRÍTICAS:
${strictNoHallucinationRule}

DADOS CONSOLIDADOS DO PERÍODO (${period}):
- Volume Operacional (Conversas/Interações): ${current.volume} (anterior: ${previous.volume})
- SLA Cumprido: ${slaText} (anterior: ${prevSlaText}) · Tempo médio 1ª resposta: ${frtText} (anterior: ${prevFrtText})
- Nota Média de QA: ${qaText} (anterior: ${prevQaText}) · ${sentimentText}
- Funil Comercial CRM no Período:
  • Novas Negociações Criadas: ${current.dealsCreatedCount} (${formatCurrencyBR(current.dealsCreatedValue)})
  • Vendas Ganhas (Fechadas): ${current.dealsWonCount} (${formatCurrencyBR(current.dealsWonValue)})
  • Negociações Perdidas: ${current.dealsLostCount} (${formatCurrencyBR(current.dealsLostValue)}) — Principais motivos: ${lossReasonsText}
  • Pipeline Aberto Total em Carteira: ${current.openPipelineCount} negócios (${formatCurrencyBR(current.openPipelineValue)})
- Disciplina de Tarefas/Follow-up: ${current.tasksCompletedCount} concluídas · ${current.tasksOverdueCount} pendentes/atrasadas
- Destaques da Equipe: ${topPerformersText}
- Atenção na Equipe: ${alertConsultantsText}${feedbackContext ? `\n\n${feedbackContext}` : ""}

Retorne EXATAMENTE este formato JSON (sem markdown, sem backticks):
{
  "headline": "Título executivo curto e impactante citando o principal resultado comercial ou operacional (max 85 chars)",
  "summary": "Resumo executivo denso de 2 a 3 frases conectando atendimento, SLA e resultado comercial em R$ para a diretoria.",
  "confidence": 94,
  "highlights": [
    {"title": "...", "detail": "...", "signal": "positive", "tag": "Comercial|Suporte|Qualidade|Processo", "impact": "..."}
  ],
  "gaps": [
    {"title": "...", "detail": "...", "signal": "warning|critical", "tag": "Comercial|Suporte|Qualidade|Processo|Escala", "impact": "..."}
  ],
  "actions": [
    {"title": "...", "detail": "...", "owner": "Diretoria Comercial|Supervisão Operacional|Coordenação de...", "horizon": "Esta semana|48 horas|Próximo ciclo|Amanhã", "priority": "Crítica|Alta|Média", "expected": "..."}
  ]
}

Gere 3 highlights, 3 gaps e 3 actions baseados nos dados reais acima. Cite valores reais em R$, nomes de consultores e motivos de perda quando disponíveis.`;
    }

    const result = await vertexAi.generateText(prompt, "gemini-2.5-pro", undefined, {
      tenantId,
      feature: "sla_advisor",
      metadata: {
        period,
        type,
        scopeKey: scope?.scopeKey ?? "all",
        reportProfile,
        reportBuilder: true,
      },
    });

    if (result) {
      const cleaned = result.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
      const parsed = JSON.parse(cleaned);
      if (parsed && parsed.headline) {
        const fallback = buildFallbackAnalysis(current, previous, type, reportProfile);
        return {
          headline: parsed.headline,
          summary: parsed.summary ?? "",
          confidence: parsed.confidence ?? 92,
          highlights:
            Array.isArray(parsed.highlights) && parsed.highlights.length > 0
              ? parsed.highlights
              : fallback.highlights,
          gaps:
            Array.isArray(parsed.gaps) && parsed.gaps.length > 0
              ? parsed.gaps
              : fallback.gaps,
          actions:
            Array.isArray(parsed.actions) && parsed.actions.length > 0
              ? parsed.actions
              : fallback.actions,
        };
      }
    }
  } catch (e: any) {
    console.warn("[ReportBuilder] Usando síntese analítica determinística:", e?.message);
  }

  return buildFallbackAnalysis(current, previous, type, reportProfile);
}

export function buildFallbackAnalysis(
  current: RawKpis,
  previous: RawKpis,
  type: "daily" | "weekly",
  reportProfile: ScopeReportProfile = "comercial",
): AiAnalysis {
  const label = type === "weekly" ? "na semana" : "no dia";

  // ── PERFIL PÓS-VENDA / SUPORTE TÉCNICO & FINANCEIRO (FUNIL DE ATENDIMENTOS) ──
  if (reportProfile === "pos_venda" || reportProfile === "financeiro") {
    const isFin = reportProfile === "financeiro";
    const itemNoun = isFin ? "demanda(s)" : "chamado(s)";
    const areaOwner = isFin ? "Gestão Financeira" : "Gestão de Pós-Venda / Suporte";
    const leadTag = isFin ? "Financeiro" : "Suporte";
    const stageSummary =
      current.stageDistribution.length > 0
        ? current.stageDistribution.map((s) => `${s.stageName} (${s.count})`).join(", ")
        : "";

    const hasServiceActivity =
      current.volume > 0 || current.cardsOpenedCount > 0 || current.cardsResolvedCount > 0;

    // Caso 1: Período sem nenhum atendimento/movimentação registrada no recorte
    if (!hasServiceActivity) {
      const headline =
        current.openBacklogCount > 0
          ? `Sem novos atendimentos ${label} · ${current.openBacklogCount} ${itemNoun} no backlog`
          : `Sem atendimentos registrados ${label}`;

      const summaryParts: string[] = [
        `Não foram registrados novos atendimentos nem movimentações de ${isFin ? "demandas financeiras" : "chamados"} ${label} neste recorte, portanto não há amostra de SLA, 1ª resposta, QA ou sentimento para o período.`,
      ];
      if (current.openBacklogCount > 0) {
        summaryParts.push(
          `O funil de ${isFin ? "pendências financeiras" : "atendimentos"} mantém ${current.openBacklogCount} ${itemNoun} em aberto${stageSummary ? ` (${stageSummary})` : ""}${current.tasksOverdueCount > 0 ? `, além de ${current.tasksOverdueCount} follow-up(s) com prazo vencido` : ""}.`,
        );
      } else if (current.tasksOverdueCount > 0) {
        summaryParts.push(
          `Há ${current.tasksOverdueCount} follow-up(s) agendado(s) com prazo vencido aguardando atualização pela equipe.`,
        );
      } else {
        summaryParts.push(
          `Não há backlog aberto nem pendências vencidas vinculadas aos operadores deste setor.`,
        );
      }

      const highlights: Finding[] = [
        {
          title: "Sem novas ocorrências abertas no período",
          detail: `Nenhuma conversa ativa ou novo registro foi capturado para os operadores deste recorte ${label}.`,
          signal: "info",
          tag: leadTag,
          impact: "0 novos atendimentos no período",
        },
        current.tasksCompletedCount > 0
          ? {
              title: `${current.tasksCompletedCount} acompanhamento(s) concluído(s)`,
              detail: `Mesmo sem novas entradas no chat, a equipe concluiu ${current.tasksCompletedCount} rotina(s) de acompanhamento ${label}.`,
              signal: "positive",
              tag: "Processo",
              impact: `${current.tasksCompletedCount} tarefas concluídas`,
            }
          : {
              title: "Sem alertas ou estouros de SLA gerados",
              detail: "Como não houve interações no período, não foram registrados estouros de primeira resposta nem sinais de atrito.",
              signal: "info",
              tag: "SLA",
              impact: "Sem amostra de SLA",
            },
      ];

      const gaps: Finding[] = [];
      if (current.openBacklogCount > 0) {
        const topStage = current.stageDistribution[0];
        gaps.push({
          title: `Backlog acumulado no funil: ${current.openBacklogCount} ${itemNoun} em aberto`,
          detail: topStage
            ? `A etapa com maior concentração é "${topStage.stageName}" (${topStage.count} em aberto)${stageSummary ? `. Distribuição atual: ${stageSummary}.` : "."}`
            : `Há ${current.openBacklogCount} ${itemNoun} abertos sem novas movimentações no período.`,
          signal: current.openBacklogCount > 30 ? "critical" : "warning",
          tag: isFin ? "Financeiro" : "Pós-Venda",
          impact: `${current.openBacklogCount} em aberto no funil`,
        });
      }
      if (current.tasksOverdueCount > 0) {
        const alertNames = current.alertConsultants
          .map((c) => `${c.name} (${c.overdueCount})`)
          .join(", ");
        gaps.push({
          title: `Retornos e acompanhamentos vencidos: ${current.tasksOverdueCount}`,
          detail: `Existem pendências de retorno expiradas aguardando baixa ou redistribuição${alertNames ? ` — concentração em: ${alertNames}` : ""}.`,
          signal: current.tasksOverdueCount > 20 ? "critical" : "warning",
          tag: "Processo",
          impact: `${current.tasksOverdueCount} follow-ups vencidos`,
        });
      }
      gaps.push({
        title: "Sem volume de atendimento capturado neste setor",
        detail:
          "Confira em Grupos de Acesso → Setores se todos os operadores ativos desta frente estão vinculados a este setor ou se a demanda do período ocorreu em outro setor da gestão.",
        signal: "warning",
        tag: "Processo",
        impact: "0 atendimentos no recorte",
      });

      const actions: Action[] = [
        current.openBacklogCount > 0
          ? {
              title: isFin
                ? "Saneamento das pendências financeiras paradas"
                : "Saneamento do backlog parado no funil de atendimentos",
              detail: `Revisar e atualizar os ${current.openBacklogCount} ${itemNoun} em aberto${current.stageDistribution[0] ? `, começando por "${current.stageDistribution[0].stageName}" (${current.stageDistribution[0].count})` : ""}, redistribuindo cards de operadores inativos se necessário.`,
              owner: areaOwner,
              horizon: "48 horas",
              priority: current.openBacklogCount > 25 ? "Crítica" : "Alta",
              expected: "Reduzir backlog parado e manter fila real higienizada",
            }
          : {
              title: "Validar alocação de operadores no setor",
              detail: "Conferir se os analistas ativos responsáveis pelo atendimento diário estão vinculados a este setor para que os indicadores de SLA e volume sejam consolidados aqui.",
              owner: areaOwner,
              horizon: "Esta semana",
              priority: "Alta",
              expected: "Garantir cobertura fiel dos relatórios segmentados",
            },
        current.tasksOverdueCount > 0
          ? {
              title: "Dar baixa ou redistribuir follow-ups vencidos",
              detail: `Regularizar os ${current.tasksOverdueCount} acompanhamentos vencidos vinculados aos operadores do setor para evitar ruído na gestão diária.`,
              owner: areaOwner,
              horizon: "Hoje",
              priority: current.tasksOverdueCount > 15 ? "Crítica" : "Alta",
              expected: "Zerar tarefas vencidas de contas antigas ou inativas",
            }
          : {
              title: "Acompanhar visão consolidada da gestão",
              detail: "Utilizar a aba Minha Gestão quando desejar analisar em conjunto todos os setores sob sua responsabilidade no mesmo relatório.",
              owner: areaOwner,
              horizon: "Próximo ciclo",
              priority: "Média",
              expected: "Visibilidade completa da operação da equipe",
            },
      ];

      return {
        headline: headline.slice(0, 95),
        summary: summaryParts.join(" "),
        confidence: 80,
        highlights: highlights.slice(0, 3),
        gaps: gaps.slice(0, 3),
        actions: actions.slice(0, 3),
      };
    }

    // Caso 2: Houve atendimentos ou movimentações reais no período
    const headline =
      current.cardsResolvedCount > 0
        ? `${current.volume} atendimentos · ${current.cardsResolvedCount} ${itemNoun} resolvido(s)${current.hasSlaSample ? ` · SLA ${current.sla}%` : ""} ${label}`
        : current.hasSlaSample && current.sla >= 92
        ? `${current.volume} atendimentos com SLA de ${current.sla}%${current.hasFrtSample ? ` e 1ª resposta em ${formatFRT(current.frt)}` : ""}`
        : current.hasSlaSample
        ? `Atenção no SLA (${current.sla}%): ${current.volume} atendimentos${current.openBacklogCount > 0 ? ` e ${current.openBacklogCount} em aberto` : ""} ${label}`
        : `${current.volume} atendimentos registrados ${label}${current.openBacklogCount > 0 ? ` · ${current.openBacklogCount} ${itemNoun} em aberto` : ""}`;

    const firstSentence =
      current.hasSlaSample && current.hasFrtSample
        ? `Foram registrados ${current.volume} atendimentos ${label}, com SLA cumprido em ${current.sla}% e tempo médio de 1ª resposta de ${formatFRT(current.frt)}.`
        : current.hasSlaSample
        ? `Foram registrados ${current.volume} atendimentos ${label}, com SLA cumprido em ${current.sla}% (sem amostra consolidada de 1ª resposta).`
        : current.hasFrtSample
        ? `Foram registrados ${current.volume} atendimentos ${label}, com tempo médio de 1ª resposta de ${formatFRT(current.frt)} (sem ciclos de SLA fechados na janela).`
        : `Foram registrados ${current.volume} atendimentos ${label} (sem ciclos de SLA/1ª resposta consolidados ainda no período).`;

    const summaryParts: string[] = [firstSentence];
    if (current.cardsOpenedCount > 0 || current.cardsResolvedCount > 0 || current.openBacklogCount > 0) {
      const extras: string[] = [];
      if (current.serviceAvgResolutionHours !== null) {
        extras.push(`TMA líquido de ${current.serviceAvgResolutionHours}h`);
      }
      if (current.serviceRetentionSavedCount > 0) {
        extras.push(`${current.serviceRetentionSavedCount} retenção(ões)`);
      }
      if (current.serviceConversionsGeneratedCount > 0) {
        extras.push(`${current.serviceConversionsGeneratedCount} oportunidade(s) gerada(s) para o comercial`);
      }
      if (current.serviceCsatAvg !== null) {
        extras.push(`CSAT ${current.serviceCsatAvg}/5`);
      }
      summaryParts.push(
        `No funil de atendimentos, foram abertos ${current.cardsOpenedCount} novos registros e concluídos ${current.cardsResolvedCount} (taxa de resolução de ${current.resolutionRatePct}%), mantendo backlog ativo de ${current.openBacklogCount} ${itemNoun} em aberto${current.serviceOverdueOpenCount > 0 ? ` (${current.serviceOverdueOpenCount} com SLA vencido)` : ""}${stageSummary ? ` (${stageSummary})` : ""}${extras.length > 0 ? ` — ${extras.join(", ")}` : ""}.`,
      );
    }
    if (current.hasQaSample && current.hasSentimentSample) {
      summaryParts.push(
        `A qualidade QA fechou em ${current.qa.toFixed(1)}/10, com ${current.satisfied}% de clientes satisfeitos e ${current.frustrated}% sinalizados com atrito/frustração.`,
      );
    } else if (current.hasQaSample) {
      summaryParts.push(`A qualidade QA fechou em ${current.qa.toFixed(1)}/10 nas auditorias do período.`);
    } else if (current.hasSentimentSample) {
      summaryParts.push(
        `Nas auditorias de sentimento, ${current.satisfied}% dos clientes demonstraram satisfação e ${current.frustrated}% sinalizaram atrito/frustração.`,
      );
    } else {
      summaryParts.push(`Ainda não há auditorias qualitativas de QA ou sentimento concluídas para este período.`);
    }

    const highlights: Finding[] = [];
    if (current.cardsResolvedCount > 0) {
      highlights.push({
        title: `Resolução no funil de atendimentos: ${current.cardsResolvedCount} concluído(s)`,
        detail: `A equipe concluiu ${current.cardsResolvedCount} ${itemNoun} ${label} frente a ${current.cardsOpenedCount} novo(s) aberto(s), atingindo ${current.resolutionRatePct}% de resolução no ciclo.`,
        signal: "positive",
        tag: leadTag,
        impact: `${current.resolutionRatePct}% de taxa de resolução`,
      });
    } else {
      highlights.push({
        title: `Volume assistido no período (${current.volume} atendimentos)`,
        detail: `${current.volume} conversas acompanhadas ${label}${current.tasksCompletedCount > 0 ? ` com ${current.tasksCompletedCount} retornos e acompanhamentos concluídos pela equipe` : ""}.`,
        signal: "positive",
        tag: leadTag,
        impact: current.tasksCompletedCount > 0 ? `${current.tasksCompletedCount} acompanhamentos finalizados` : `${current.volume} atendimentos ativos`,
      });
    }

    if (current.topConsultants.length > 0) {
      const top = current.topConsultants[0];
      const others = current.topConsultants.slice(1).map((c) => c.name).join(", ");
      highlights.push({
        title: `Destaque da equipe: ${top.name}`,
        detail: `Liderou a vazão operacional com ${top.interactions} atendimentos/movimentações${top.resolvedCards > 0 ? ` e ${top.resolvedCards} ${itemNoun} finalizado(s)` : ""}${others ? `, seguido por ${others}` : ""}.`,
        signal: "positive",
        tag: "Qualidade",
        impact: current.hasQaSample ? `QA médio da equipe em ${current.qa.toFixed(1)}/10` : `${top.interactions} atendimentos conduzidos`,
      });
    }

    if (current.hasSlaSample || current.hasSentimentSample) {
      highlights.push({
        title: current.hasSlaSample
          ? `Conformidade de resposta monitorada (${current.sla}% SLA)`
          : `Satisfação percebida em ${current.satisfied}%`,
        detail: `${current.hasFrtSample ? `Tempo médio de 1ª resposta de ${formatFRT(current.frt)}` : "Tempo de 1ª resposta em consolidação"}${current.hasSentimentSample ? ` com ${current.satisfied}% de sentimento positivo nas interações auditadas` : ""}.`,
        signal: current.hasSlaSample && current.sla < 85 ? "warning" : "positive",
        tag: "SLA",
        impact: current.hasSentimentSample ? `${current.satisfied}% de satisfação percebida` : `${current.sla}% SLA cumprido`,
      });
    }

    const gaps: Finding[] = [];
    if ((current.hasSlaSample && current.sla < 92) || current.unansweredChats > 0 || current.overdueSlaCount > 0) {
      gaps.push({
        title:
          current.hasSlaSample && current.sla < 92
            ? `SLA em ${current.sla}% (abaixo da meta de 92%)`
            : `${current.unansweredChats} cliente(s) aguardando retorno na fila`,
        detail: `Foram registrados ${current.overdueSlaCount} ciclo(s) acima do prazo${current.hasFrtSample ? ` e tempo médio de 1ª resposta de ${formatFRT(current.frt)}` : ""} ${label}.`,
        signal: current.hasSlaSample && current.sla < 85 ? "critical" : "warning",
        tag: "SLA",
        impact: `Meta institucional: ≥ 92% SLA`,
      });
    }

    if (current.openBacklogCount > 0) {
      const topStage = current.stageDistribution[0];
      gaps.push({
        title: `Backlog aberto no funil: ${current.openBacklogCount} ${itemNoun} em andamento`,
        detail: topStage
          ? `A etapa com maior concentração é "${topStage.stageName}" (${topStage.count} em aberto)${stageSummary ? `. Distribuição atual: ${stageSummary}.` : "."}`
          : `Há ${current.openBacklogCount} ${itemNoun} abertos exigindo acompanhamento até a finalização.`,
        signal: current.openBacklogCount > 30 ? "critical" : "warning",
        tag: isFin ? "Financeiro" : "Pós-Venda",
        impact: `${current.openBacklogCount} em aberto no funil`,
      });
    }

    if (current.tasksOverdueCount > 0) {
      const alertNames = current.alertConsultants
        .map((c) => `${c.name} (${c.overdueCount})`)
        .join(", ");
      gaps.push({
        title: `Retornos e acompanhamentos vencidos: ${current.tasksOverdueCount}`,
        detail: `Existem retornos agendados com prazo expirado aguardando baixa ou atualização${alertNames ? ` — maior concentração em: ${alertNames}` : ""}.`,
        signal: current.tasksOverdueCount > 20 ? "critical" : "warning",
        tag: "Processo",
        impact: `${current.tasksOverdueCount} follow-ups pendentes`,
      });
    }

    if (gaps.length === 0) {
      gaps.push({
        title: "Monitoramento preventivo de qualidade e reincidência",
        detail: current.hasSentimentSample
          ? `Manter o acompanhamento de clientes com sentimento neutro/frustrado (${current.frustrated}%) para evitar reabertura de chamados.`
          : "Ampliar a cobertura de auditorias de QA e sentimento sobre os atendimentos encerrados no período.",
        signal: "warning",
        tag: "Qualidade",
        impact: current.hasSentimentSample ? `${current.frustrated}% de sinalização de atrito` : "Cobertura de QA preventiva",
      });
    }

    const actions: Action[] = [
      {
        title: isFin
          ? "Zerar fila de retornos financeiros vencidos"
          : "Saneamento do backlog e chamados críticos em aberto",
        detail:
          current.openBacklogCount > 0
            ? `Priorizar a triagem e resolução dos ${current.openBacklogCount} ${itemNoun} em aberto${current.stageDistribution[0] ? `, começando pela etapa "${current.stageDistribution[0].stageName}" (${current.stageDistribution[0].count})` : ""}.`
            : `Manter revisão diária da fila de atendimentos garantindo retorno em até 15 minutos.`,
        owner: areaOwner,
        horizon: "48 horas",
        priority: current.openBacklogCount > 25 || (current.hasSlaSample && current.sla < 85) ? "Crítica" : "Alta",
        expected: "Reduzir fila acumulada e acelerar resolução de chamados",
      },
      {
        title: "Regularizar follow-ups e retornos atrasados com clientes",
        detail:
          current.tasksOverdueCount > 0
            ? `Dar baixa ou reagendar as ${current.tasksOverdueCount} pendências de acompanhamento vencidas para evitar cobrança repetida dos clientes.`
            : `Garantir que todo chamado em andamento possua próximo retorno agendado com o cliente.`,
        owner: areaOwner,
        horizon: "Hoje",
        priority: current.tasksOverdueCount > 15 ? "Crítica" : "Alta",
        expected: "Elevar satisfação do cliente e zerar esquecimentos",
      },
      {
        title: "Balanceamento de fila nas faixas de pico de atendimento",
        detail: `Rebalancear atendimentos entre os analistas nos horários de pico para manter a 1ª resposta abaixo de 15m${current.hasFrtSample ? ` (atual: ${formatFRT(current.frt)})` : ""}.`,
        owner: isFin ? "Coordenação Financeira" : "Supervisão Técnica",
        horizon: "Esta semana",
        priority: current.hasSlaSample && current.sla < 90 ? "Crítica" : "Média",
        expected: "Sustentar conformidade de SLA acima de 92%",
      },
    ];

    return {
      headline: headline.slice(0, 95),
      summary: summaryParts.join(" "),
      confidence: current.hasSlaSample || current.hasQaSample ? 92 : 85,
      highlights: highlights.slice(0, 3),
      gaps: gaps.slice(0, 3),
      actions: actions.slice(0, 3),
    };
  }

  // ── PERFIL COMERCIAL / MISTO (360º) ──
  const hasCrmSales = current.dealsWonCount > 0 || current.dealsCreatedCount > 0;
  const hasCommercialActivity =
    current.volume > 0 || current.dealsCreatedCount > 0 || current.dealsWonCount > 0 || current.dealsLostCount > 0;

  if (!hasCommercialActivity) {
    const headline =
      current.openPipelineCount > 0
        ? `Sem novas interações ${label} · ${current.openPipelineCount} negócios em carteira`
        : `Sem movimentação registrada ${label}`;

    const summaryParts: string[] = [
      `Não foram registradas novas conversas nem movimentações comerciais ${label} neste recorte, portanto não há amostra de SLA, 1ª resposta, QA ou sentimento para o período.`,
    ];
    if (current.openPipelineCount > 0) {
      summaryParts.push(
        `A carteira comercial permanece com ${current.openPipelineCount} negócio(s) aberto(s) somando ${formatCurrencyBR(current.openPipelineValue)}${current.tasksOverdueCount > 0 ? ` e ${current.tasksOverdueCount} tarefa(s) vencida(s)` : ""}.`,
      );
    }

    return {
      headline: headline.slice(0, 95),
      summary: summaryParts.join(" "),
      confidence: 80,
      highlights: [
        {
          title: "Sem novas interações abertas no ciclo",
          detail: `Nenhuma conversa ou negociação foi aberta/atualizada pelos operadores deste recorte ${label}.`,
          signal: "info",
          tag: "Comercial",
          impact: "0 novas interações no período",
        },
      ],
      gaps: [
        ...(current.tasksOverdueCount > 0
          ? [
              {
                title: `Follow-ups vencidos em carteira: ${current.tasksOverdueCount}`,
                detail: `Existem ${current.tasksOverdueCount} tarefas comerciais vencidas aguardando atualização no CRM.`,
                signal: (current.tasksOverdueCount > 25 ? "critical" : "warning") as Signal,
                tag: "Processo",
                impact: `${current.tasksOverdueCount} follow-ups em atraso`,
              },
            ]
          : []),
        {
          title: "Ausência de movimentação capturada no período",
          detail: "Verifique o vínculo de operadores ao setor ou o expediente do período consultado.",
          signal: "warning",
          tag: "Processo",
          impact: "0 interações registradas",
        },
      ],
      actions: [
        {
          title: "Saneamento da carteira e tarefas vencidas",
          detail:
            current.tasksOverdueCount > 0
              ? `Priorizar a regularização das ${current.tasksOverdueCount} atividades atrasadas para destravar os ${formatCurrencyBR(current.openPipelineValue)} em carteira.`
              : `Revisar a carteira ativa (${current.openPipelineCount} negócios) garantindo próxima atividade agendada.`,
          owner: "Supervisão Comercial",
          horizon: "48 horas",
          priority: current.tasksOverdueCount > 20 ? "Crítica" : "Alta",
          expected: "Retomar cadência comercial e manter pipeline higienizado",
        },
      ],
    };
  }

  const headline =
    current.dealsWonCount > 0
      ? `${current.dealsWonCount} venda(s) ganha(s) (${formatCurrencyBR(current.dealsWonValue)})${current.hasSlaSample ? ` e SLA de ${current.sla}%` : ""} ${label}`
      : current.dealsCreatedCount > 0
        ? `${current.dealsCreatedCount} novas oportunidades (${formatCurrencyBR(current.dealsCreatedValue)})${current.hasSlaSample ? ` · SLA ${current.sla}%` : ""}`
        : current.hasSlaSample
          ? current.sla >= previous.sla
            ? `Operação estável: ${current.volume} interações com SLA de ${current.sla}% ${label}`
            : `Atenção operacional: SLA oscilou para ${current.sla}% ${label}`
          : `${current.volume} interações operacionais registradas ${label}`;

  const commFirstSentence =
    current.hasSlaSample && current.hasFrtSample
      ? `Foram processadas ${current.volume} interações operacionais ${label}, com cumprimento de SLA em ${current.sla}% e tempo médio de 1ª resposta de ${formatFRT(current.frt)}.`
      : current.hasSlaSample
      ? `Foram processadas ${current.volume} interações operacionais ${label}, com cumprimento de SLA em ${current.sla}%.`
      : current.hasFrtSample
      ? `Foram processadas ${current.volume} interações operacionais ${label}, com tempo médio de 1ª resposta de ${formatFRT(current.frt)}.`
      : `Foram processadas ${current.volume} interações operacionais ${label} (sem ciclos de SLA/1ª resposta consolidados ainda no período).`;

  const summaryParts: string[] = [commFirstSentence];
  if (hasCrmSales || current.openPipelineCount > 0) {
    summaryParts.push(
      `No funil comercial, entraram ${current.dealsCreatedCount} novas negociações (${formatCurrencyBR(current.dealsCreatedValue)}), com ${current.dealsWonCount} fechamento(s) ganho(s) somando ${formatCurrencyBR(current.dealsWonValue)} e pipeline ativo de ${formatCurrencyBR(current.openPipelineValue)} (${current.openPipelineCount} cards).`,
    );
  }
  if (current.hasQaSample && current.hasSentimentSample) {
    summaryParts.push(
      `O índice de qualidade QA fechou em ${current.qa.toFixed(1)}/10 com ${current.satisfied}% de sentimento positivo dos clientes.`,
    );
  } else if (current.hasQaSample) {
    summaryParts.push(`O índice de qualidade QA fechou em ${current.qa.toFixed(1)}/10.`);
  } else if (current.hasSentimentSample) {
    summaryParts.push(`Nas interações auditadas, ${current.satisfied}% dos clientes apresentaram sentimento positivo.`);
  } else {
    summaryParts.push(`Ainda não há auditorias qualitativas de QA ou sentimento concluídas para este período.`);
  }

  const highlights: Finding[] = [];

  if (current.dealsWonCount > 0) {
    highlights.push({
      title: `Conversão comercial: ${current.dealsWonCount} negócio(s) ganho(s)`,
      detail: `Fechamento de ${formatCurrencyBR(current.dealsWonValue)} em vendas confirmadas ${label}, com ticket médio de ${formatCurrencyBR(current.dealsWonValue / current.dealsWonCount)}.`,
      signal: "positive",
      tag: "Comercial",
      impact: `+${formatCurrencyBR(current.dealsWonValue)} em receita fechada`,
    });
  } else if (current.dealsCreatedCount > 0) {
    highlights.push({
      title: `Expansão de pipeline: ${current.dealsCreatedCount} novas oportunidades`,
      detail: `Adição de ${formatCurrencyBR(current.dealsCreatedValue)} em novas negociações abertas no CRM durante o período.`,
      signal: "positive",
      tag: "Comercial",
      impact: `${formatCurrencyBR(current.openPipelineValue)} em carteira ativa`,
    });
  }

  if (current.topConsultants.length > 0) {
    const top = current.topConsultants[0];
    const others = current.topConsultants
      .slice(1)
      .map((c) => c.name)
      .join(", ");
    highlights.push({
      title: `Destaque de produtividade: ${top.name}`,
      detail: `Liderou a tração do período com ${top.interactions} movimentações${top.dealsWon > 0 ? ` e ${top.dealsWon} venda(s) (${formatCurrencyBR(top.wonValue)})` : ""}${others ? `, seguido por ${others}` : ""}.`,
      signal: "positive",
      tag: "Qualidade",
      impact: current.hasQaSample ? `${current.qa.toFixed(1)}/10 de nota QA média da operação` : `${top.interactions} interações conduzidas`,
    });
  }

  highlights.push({
    title: current.hasSlaSample
      ? `Capacidade de atendimento e resolução (${current.sla}% SLA)`
      : `Capacidade operacional (${current.volume} interações)`,
    detail: `${current.volume} interações operacionais acompanhadas com ${current.tasksCompletedCount} atividades/follow-ups concluídos pela equipe.`,
    signal: "positive",
    tag: "Processo",
    impact: current.hasFrtSample ? `1ª resposta média em ${formatFRT(current.frt)}` : `${current.tasksCompletedCount} atividades concluídas`,
  });

  const gaps: Finding[] = [];

  if (current.dealsLostCount > 0) {
    const mainReason = current.topLossReasons[0];
    gaps.push({
      title: `${current.dealsLostCount} negociação(ões) perdida(s) no período`,
      detail: `Volume perdido de ${formatCurrencyBR(current.dealsLostValue)} no funil comercial.${mainReason ? ` Principal motivo apontado: "${mainReason.reason}" (${mainReason.count}x · ${formatCurrencyBR(mainReason.value)}).` : ""}`,
      signal: current.dealsLostValue > current.dealsWonValue && current.dealsLostCount >= 3 ? "critical" : "warning",
      tag: "Comercial",
      impact: `${formatCurrencyBR(current.dealsLostValue)} não convertidos`,
    });
  }

  if (current.tasksOverdueCount > 0) {
    const alertNames = current.alertConsultants.map((c) => `${c.name} (${c.overdueCount})`).join(", ");
    gaps.push({
      title: `Disciplina de follow-up: ${current.tasksOverdueCount} atividade(s) vencida(s)`,
      detail: `Existem tarefas e compromissos comerciais com prazo expirado aguardando baixa ou reagendamento no CRM${alertNames ? ` — maior concentração em: ${alertNames}` : ""}.`,
      signal: current.tasksOverdueCount > 25 ? "critical" : "warning",
      tag: "Processo",
      impact: `${current.tasksOverdueCount} follow-ups em atraso`,
    });
  }

  if ((current.hasSlaSample && current.sla < 92) || current.unansweredChats > 0) {
    gaps.push({
      title:
        current.hasSlaSample && current.sla < 92
          ? `SLA em ${current.sla}% (abaixo da meta de 92%)`
          : `${current.unansweredChats} conversa(s) aguardando retorno`,
      detail: `${current.hasFrtSample ? `O tempo médio de primeira resposta ficou em ${formatFRT(current.frt)} com ` : "Foram registrados "}${current.overdueSlaCount} alerta(s) de atraso no período.`,
      signal: current.hasSlaSample && current.sla < 85 ? "critical" : "warning",
      tag: "Suporte",
      impact: `Meta institucional: ≥ 92% SLA`,
    });
  }

  if (gaps.length === 0) {
    gaps.push({
      title: "Aceleração de propostas em aberto no funil",
      detail: `A carteira acumula ${current.openPipelineCount} negociações ativas (${formatCurrencyBR(current.openPipelineValue)}) que exigem cadência estruturada de fechamento.`,
      signal: "warning",
      tag: "Comercial",
      impact: `${formatCurrencyBR(current.openPipelineValue)} em negociação aberta`,
    });
  }

  const actions: Action[] = [
    {
      title: "Saneamento de follow-ups e tarefas vencidas",
      detail:
        current.tasksOverdueCount > 0
          ? `Priorizar a regularização das ${current.tasksOverdueCount} atividades atrasadas no CRM para destravar os ${formatCurrencyBR(current.openPipelineValue)} em carteira aberta.`
          : `Manter a rotina diária de conferência das ${current.openPipelineCount} negociações ativas garantindo próxima tarefa agendada em 100% dos cards.`,
      owner: "Supervisão Comercial",
      horizon: "48 horas",
      priority: current.tasksOverdueCount > 20 ? "Crítica" : "Alta",
      expected: "Reduzir atrasos de follow-up em 80%",
    },
    {
      title:
        current.topLossReasons.length > 0
          ? `Contorno estratégico para "${current.topLossReasons[0].reason}"`
          : "Auditoria de qualidade e contorno de objeções",
      detail:
        current.topLossReasons.length > 0
          ? `Revisar script de abordagem e condições comerciais nos cards que alegaram "${current.topLossReasons[0].reason}", responsável pelo maior volume de perda (${formatCurrencyBR(current.topLossReasons[0].value)}).`
          : `Reforçar com os consultores os 4 pilares do Playbook de QA (Agilidade, Qualificação, Objeções e Fechamento) nas negociações de maior ticket.`,
      owner: "Diretoria Comercial",
      horizon: "Esta semana",
      priority: "Alta",
      expected: `Recuperar +15% de conversão no funil`,
    },
    {
      title: "Blindagem do SLA nas janelas de pico",
      detail: `Redistribuir atendimentos ativos nos horários de maior demanda e monitorar o tempo de 1ª resposta${current.hasFrtSample ? ` (atual: ${formatFRT(current.frt)})` : ""}.`,
      owner: "Supervisão Operacional",
      horizon: "Próximo ciclo",
      priority: current.hasSlaSample && current.sla < 90 ? "Crítica" : "Média",
      expected: `Sustentar SLA acima de 92%`,
    },
  ];

  return {
    headline: headline.slice(0, 95),
    summary: summaryParts.join(" "),
    confidence: current.hasSlaSample || current.hasQaSample ? 92 : 85,
    highlights: highlights.slice(0, 3),
    gaps: gaps.slice(0, 3),
    actions: actions.slice(0, 3),
  };
}

// ── Função principal ────────────────────────────────────────────────────────

export async function buildStoredReport(
  tenantId: string,
  type: "daily" | "weekly",
  period: string,
  date: Date = new Date(),
  options?: { skipAi?: boolean; scope?: ReportScopeFilter | null },
): Promise<{ storedReport: StoredReport; markdown: string }> {
  const now = new Date();
  const persona = getAiPersona(tenantId);
  const scope = options?.scope ?? null;
  const scopeKey = scope?.scopeKey || "all";
  const scopeLabel = scopeKey !== "all" ? (scope?.scopeLabel ?? null) : null;
  const reportProfile: ScopeReportProfile = scope?.reportProfile ?? "comercial";
  const isPosVenda = reportProfile === "pos_venda";
  const isFinanceiro = reportProfile === "financeiro";

  // Resolve a janela exata do período em BRT (America/Sao_Paulo)
  const {
    startCurrent,
    endCurrent,
    startPrevious,
    endPrevious,
    dateIso,
  } = resolvePeriodWindow(type, period, date);

  // Agrega KPIs (escopados quando houver recorte por gestor/setor)
  const current = await aggregateKpis(tenantId, startCurrent, endCurrent, scope);
  const previous = await aggregateKpis(tenantId, startPrevious, endPrevious, scope);

  // Volume series
  const volumeSeries = await buildVolumeSeries(tenantId, startCurrent, endCurrent, type, scope);

  // IA analysis (ou síntese analítica rápida quando em backfill em lote)
  const analysis = options?.skipAi
    ? buildFallbackAnalysis(current, previous, type, reportProfile)
    : await generateAiAnalysis(tenantId, type, period, current, previous, scope);

  // Monta as 4 métricas (MetricCards do layout original, adaptadas ao perfil operacional)
  const firstMetricLabel = isPosVenda
    ? current.totalChats > 0
      ? "Atendimentos & chamados"
      : "Chamados movimentados"
    : isFinanceiro
    ? "Atendimentos financeiros"
    : current.totalChats > 0
    ? "Conversas atendidas"
    : "Interações & negócios";

  const periodDeltaLabel = type === "weekly" ? "vs. semana anterior" : "vs. dia anterior";

  const metrics: Metric[] = [
    {
      label: firstMetricLabel,
      value: current.volume.toLocaleString("pt-BR"),
      delta: previous.volume > 0 || current.volume > 0 ? pctDelta(current.volume, previous.volume) : undefined,
      deltaLabel: previous.volume > 0 || current.volume > 0 ? periodDeltaLabel : "Sem movimentação no período",
      goodWhen: "up",
    },
    current.hasFrtSample
      ? {
          label: "1ª resposta (média)",
          value: formatFRT(current.frt),
          delta: previous.hasFrtSample ? pctDelta(current.frt, previous.frt) : undefined,
          deltaLabel: previous.hasFrtSample ? periodDeltaLabel : "Meta 15m",
          goodWhen: "down",
          target: "Meta 15m",
        }
      : {
          label: "1ª resposta (média)",
          value: "–",
          deltaLabel: "Sem amostra no período",
          goodWhen: "down",
        },
    current.hasSlaSample
      ? {
          label: "SLA cumprido",
          value: current.sla.toLocaleString("pt-BR", { maximumFractionDigits: 1 }),
          unit: "%",
          delta: previous.hasSlaSample ? pctDelta(current.sla, previous.sla) : undefined,
          deltaLabel: previous.hasSlaSample ? periodDeltaLabel : "Meta 92%",
          goodWhen: "up",
          progress: current.sla,
          target: "Meta 92%",
        }
      : {
          label: "SLA cumprido",
          value: "–",
          deltaLabel: "Sem ciclos de SLA no período",
          goodWhen: "up",
        },
    current.hasQaSample
      ? {
          label: "Nota média de QA",
          value: current.qa.toLocaleString("pt-BR", { minimumFractionDigits: 1 }),
          unit: "/10",
          delta: previous.hasQaSample ? pctDelta(current.qa, previous.qa) : undefined,
          deltaLabel: previous.hasQaSample ? periodDeltaLabel : "Avaliação por IA",
          goodWhen: "up",
          progress: current.qa * 10,
        }
      : {
          label: "Nota média de QA",
          value: "–",
          deltaLabel: "Sem auditorias no período",
          goodWhen: "up",
        },
  ];

  // Sentimento
  const sentiment: Sentiment[] = [
    { label: "Satisfeito", value: current.satisfied, signal: "positive" },
    { label: "Neutro", value: current.neutral, signal: "info" },
    { label: "Frustrado", value: current.frustrated, signal: "critical" },
  ];

  // IDs isolados por tenant e escopo para nunca colidir na PK de ai_reports
  const reportId = buildScopedReportId(tenantId, type, period, scopeKey);
  const code = period;

  const storedReport: StoredReport = {
    id: reportId,
    kind: type === "weekly" ? "Semanal" : "Diário",
    code,
    date: dateIso,
    period: formatPeriodLabel(startCurrent, endCurrent, type),
    scopeKey,
    scopeLabel,
    reportProfile,
    linkedPipelineIds: Array.isArray(scope?.pipelineIds) ? [...scope.pipelineIds].sort() : [],
    builderVersion: REPORT_BUILDER_VERSION,
    generatedAt: formatBR(now),
    syncedAt: formatBRTime(now),
    confidence: analysis.confidence,
    headline: analysis.headline,
    summary: analysis.summary,
    metrics,
    sentiment,
    volumeSeries,
    highlights: analysis.highlights,
    gaps: analysis.gaps,
    actions: analysis.actions,
    sources: current.sources,
    stage: "rascunho",
    currentVersion: "v1",
    versions: [
      {
        version: "v1",
        createdAt: formatBRTime(now),
        author: `${persona.name} · IA Executiva`,
        note: "Primeira síntese automática do ciclo.",
        stage: "rascunho",
      },
    ],
    review: [
      { role: "Geração", name: `${persona.name} · Gemini 2.5 Pro`, stage: "rascunho", at: formatBRTime(now) },
      { role: "Revisão operacional", name: "Supervisão", stage: "revisao" },
      { role: "Aprovação executiva", name: "Diretoria / Admin", stage: "aprovado" },
      { role: "Distribuição", name: "Diretoria · WhatsApp + e-mail", stage: "enviado" },
    ],
    themes: analysis.gaps.map((g) => g.tag),
    kpis: {
      volume: current.volume,
      sla: current.sla,
      frt: current.frt,
      qa: current.qa,
      satisfied: current.satisfied,
    },
    feedbackSummary: { up: 0, down: 0, comments: 0 },
  };

  const markdown = buildMarkdownFromStoredReport(storedReport);

  return { storedReport, markdown };
}

// ── Markdown builder (para compatibilidade com envios WhatsApp/Email) ──────

export function buildMarkdownFromStoredReport(r: StoredReport): string {
  const lines: string[] = [];
  lines.push(`## Relatório Analítico Executivo (${r.kind})`);
  if (r.scopeLabel) {
    lines.push(`**Escopo:** ${r.scopeLabel}`);
  }
  if (r.reportProfile === "pos_venda") {
    lines.push(`**Perfil:** Pós-Venda & Suporte Técnico (Funil de Atendimentos)`);
  } else if (r.reportProfile === "financeiro") {
    lines.push(`**Perfil:** Gestão Financeira (Atendimentos & Pendências)`);
  }
  lines.push(`**Período:** ${r.period}`);
  lines.push("");
  lines.push(`### 1. Visão Geral da Operação`);
  lines.push(r.summary);
  lines.push("");
  lines.push(`**KPIs do período:**`);
  for (const m of r.metrics) {
    const deltaSuffix =
      m.delta !== undefined
        ? ` (${m.delta >= 0 ? "+" : ""}${m.delta}% ${m.deltaLabel ?? ""})`
        : m.deltaLabel
        ? ` (${m.deltaLabel})`
        : "";
    lines.push(`- **${m.label}:** ${m.value}${m.unit ?? ""}${deltaSuffix}`);
  }
  lines.push("");
  if (r.highlights.length > 0) {
    lines.push("### 2. Destaques Positivos");
    for (const h of r.highlights) {
      lines.push(`- **${h.title}:** ${h.detail}${h.impact ? ` (${h.impact})` : ""}`);
    }
    lines.push("");
  }
  if (r.gaps.length > 0) {
    lines.push("### 3. Oportunidades de Melhoria");
    for (const g of r.gaps) {
      lines.push(`- **${g.title}:** ${g.detail}${g.impact ? ` (${g.impact})` : ""}`);
    }
    lines.push("");
  }
  if (r.actions.length > 0) {
    lines.push("### 4. Plano de Ação & Recomendações");
    for (const a of r.actions) {
      lines.push(`> [!NOTE]`);
      lines.push(`> **${a.title}** (${a.priority}) — ${a.detail}`);
      lines.push(`> Responsável: ${a.owner} · Prazo: ${a.horizon} · Impacto esperado: ${a.expected}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}
