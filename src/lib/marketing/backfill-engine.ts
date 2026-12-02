import crypto from "node:crypto";
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../db";
import {
  crmConversationDeals,
  crmDealEvents,
  crmDealProducts,
  crmDeals,
  marketingAttributionAudits,
  marketingBackfillJobItems,
  marketingBackfillJobs,
  marketingCwrClassificationAudits,
  marketingDealClassificationState,
  type MarketingAuditSettings,
  type MarketingBackfillJob,
  type MarketingBackfillJobItem,
  type MarketingPhraseDeparaRule,
} from "../../db/schema";
import { runtimeSingleton } from "../runtime-singleton";
import {
  dispatchMarketingAttributionWebhook,
  dispatchMarketingClassificationWebhook,
} from "../webhooks/dispatcher";
import { isOperationalChannelLabel } from "./crm-attribution";
import {
  isCommercialClassificationPipeline,
  readDealCwrClassification,
  resolveCwrCustomFieldRefs,
  writeDealCwrClassification,
  type CwrMachineLineLabel,
} from "./cwr-custom-fields";
import { getMarketingAuditSettings } from "./marketing-audit-settings";

export type BackfillJobType = "cwr_classification" | "rd_wa_attribution";
export type BackfillJobMode = "dry_run" | "apply";
export type BackfillJobStatus =
  "pending" | "running" | "ready_to_apply" | "paused" | "completed" | "failed" | "cancelled";

export interface BackfillFilters {
  createdFrom?: string;
  createdTo?: string;
  statuses?: string[];
  excludeBlackNovemberBulk2211?: boolean;
  onlyEmpty?: boolean;
  limit?: number;
  pipelineId?: string;
}

export interface CreateBackfillJobInput {
  jobType: BackfillJobType;
  filters?: BackfillFilters;
  createdBy?: string | null;
}

export interface HistoricalAttributionEvalResult {
  status: "preview" | "skipped";
  method: "deterministic_phrase" | "none" | string;
  confidence: number | null;
  requiresApproval: boolean;
  beforeData: Record<string, unknown> | null;
  proposedData: Record<string, unknown> | null;
  rationale: string;
  conversationId?: string | null;
}

export interface CwrClassificationBackfillEvalResult {
  line: CwrMachineLineLabel | null;
  machineOfInterest: string | null;
  catalogMachineId: string | null;
  confidence: number;
  method: "deterministic_product" | "deterministic_black" | "vertex_ai" | "none" | string;
  rationale: string;
  evidence?: Record<string, unknown>;
  aiModel?: string;
  aiTokensIn?: number;
  aiTokensOut?: number;
}

export interface BackfillEngineDeps {
  listPhraseDeparaRules?: (
    tenantId: string,
    opts?: { onlyEnabled?: boolean },
  ) => Promise<MarketingPhraseDeparaRule[]>;
  evaluateHistoricalDealAttribution?: (
    tenantId: string,
    dealId: string,
    rules: MarketingPhraseDeparaRule[],
    settings: MarketingAuditSettings,
  ) => Promise<HistoricalAttributionEvalResult>;
  evaluateDealCwrClassification?: (
    tenantId: string,
    dealId: string,
    opts?: {
      triggerType?: string;
      conversationId?: string | null;
      allowAi?: boolean;
      dryRun?: boolean;
    },
  ) => Promise<CwrClassificationBackfillEvalResult>;
}

/**
 * Janela exata da importação em massa da Black November (22/11/2026 10:30–11:35 BRT).
 */
export const BLACK_NOVEMBER_2211_START_MS = Date.parse("2026-11-22T10:30:00.000-03:00");
export const BLACK_NOVEMBER_2211_END_MS = Date.parse("2026-11-22T11:35:59.999-03:00");

/**
 * Custo estimado de referência para `gemini-2.5-flash` por negociação não-determinística (~$0.00045/deal).
 */
export const VERTEX_FLASH_ESTIMATED_COST_PER_DEAL_USD = 0.00045;
const GEMINI_25_FLASH_INPUT_USD_PER_1M = 0.3;
const GEMINI_25_FLASH_OUTPUT_USD_PER_1M = 2.5;

const backfillWorkerState = runtimeSingleton("MarketingBackfillWorkerState", () => ({
  processing: false,
}));

function normKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function hasNonEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "string") return val.trim().length > 0;
  if (typeof val === "number") return Number.isFinite(val);
  if (typeof val === "boolean") return true;
  if (Array.isArray(val)) return val.length > 0;
  return false;
}

function hasBlackNovemberBulkCustomFieldMarker(customFields: unknown): boolean {
  const obj = parseJsonObject(customFields);
  for (const [k, v] of Object.entries(obj)) {
    if (!hasNonEmptyValue(v)) continue;
    const nk = normKey(k);
    if (
      nk === "black_maquina" ||
      nk === "black_preco" ||
      nk === "maquina_black" ||
      nk === "preco_black" ||
      nk.includes("black_maquina") ||
      nk.includes("black_preco")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Detecta cards oriundos da criação em massa da Black November (22/11/2026 10:30–11:35 BRT)
 * OU que contenham marcadores de lote `black_maquina` / `black_preco` preenchidos.
 */
export function isBlackNovember2211BulkDeal(deal: {
  createdAt?: Date | string | null;
  created_at?: Date | string | null;
  customFields?: unknown;
  custom_fields?: unknown;
}): boolean {
  if (!deal) return false;

  const rawDate = deal.createdAt ?? deal.created_at ?? null;
  if (rawDate) {
    const ts = rawDate instanceof Date ? rawDate.getTime() : Date.parse(String(rawDate));
    if (
      Number.isFinite(ts) &&
      ts >= BLACK_NOVEMBER_2211_START_MS &&
      ts <= BLACK_NOVEMBER_2211_END_MS
    ) {
      return true;
    }
  }

  const cf = deal.customFields ?? deal.custom_fields ?? null;
  if (cf && hasBlackNovemberBulkCustomFieldMarker(cf)) {
    return true;
  }

  return false;
}

export function estimateBackfillCostUsd(params: {
  jobType: BackfillJobType;
  totalCandidates: number;
  deterministicCount?: number;
}): number {
  if (params.jobType !== "cwr_classification") return 0;
  const total = Math.max(0, Math.floor(params.totalCandidates));
  const det = Math.max(0, Math.min(total, Math.floor(params.deterministicCount ?? 0)));
  const aiCandidates = Math.max(0, total - det);
  return Number((aiCandidates * VERTEX_FLASH_ESTIMATED_COST_PER_DEAL_USD).toFixed(6));
}

export function computeActualAiCostUsd(
  tokensIn?: number | null,
  tokensOut?: number | null,
): number {
  const tIn = Number(tokensIn);
  const tOut = Number(tokensOut);
  if (Number.isFinite(tIn) && Number.isFinite(tOut) && (tIn > 0 || tOut > 0)) {
    const cost =
      (Math.max(0, tIn) / 1_000_000) * GEMINI_25_FLASH_INPUT_USD_PER_1M +
      (Math.max(0, tOut) / 1_000_000) * GEMINI_25_FLASH_OUTPUT_USD_PER_1M;
    return Number(cost.toFixed(6));
  }
  return VERTEX_FLASH_ESTIMATED_COST_PER_DEAL_USD;
}

function parseFilterDate(raw: string | undefined, bound: "start" | "end"): Date | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso =
      bound === "start" ? `${trimmed}T00:00:00.000-03:00` : `${trimmed}T23:59:59.999-03:00`;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function normalizeFilters(raw?: BackfillFilters): BackfillFilters {
  if (!raw || typeof raw !== "object") return {};
  const cleanStatuses = Array.isArray(raw.statuses)
    ? raw.statuses
        .filter((s): s is string => typeof s === "string")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => ["open", "won", "lost", "paused"].includes(s))
    : undefined;
  const limitNum =
    raw.limit !== undefined && Number.isFinite(Number(raw.limit)) && Number(raw.limit) > 0
      ? Math.min(50_000, Math.floor(Number(raw.limit)))
      : undefined;

  return {
    ...(raw.createdFrom ? { createdFrom: String(raw.createdFrom).trim() } : {}),
    ...(raw.createdTo ? { createdTo: String(raw.createdTo).trim() } : {}),
    ...(cleanStatuses && cleanStatuses.length > 0 ? { statuses: cleanStatuses } : {}),
    ...(raw.excludeBlackNovemberBulk2211 !== undefined
      ? { excludeBlackNovemberBulk2211: Boolean(raw.excludeBlackNovemberBulk2211) }
      : {}),
    ...(raw.onlyEmpty !== undefined ? { onlyEmpty: Boolean(raw.onlyEmpty) } : {}),
    ...(limitNum !== undefined ? { limit: limitNum } : {}),
    ...(raw.pipelineId ? { pipelineId: String(raw.pipelineId).trim() } : {}),
  };
}

/**
 * Verifica se um item de backfill de atribuição retroativa exige aprovação humana obrigatória.
 * Por regra de segurança, qualquer proposta que envolva mesclagem de contatos/negociações ou ambiguidade
 * NUNCA é aplicada automaticamente — é sempre direcionada à fila `pending_review` de `marketing_attribution_audits`.
 */
export function requiresAttributionManualApproval(item: {
  requiresApproval?: boolean | null;
  proposedData?: Record<string, unknown> | null;
}): boolean {
  if (item.requiresApproval) return true;
  const proposed = parseJsonObject(item.proposedData);
  if (
    proposed.requiresApproval === true ||
    proposed.needsMerge === true ||
    proposed.mergeProposed === true ||
    proposed.contactMerge === true ||
    proposed.dealMerge === true ||
    Boolean(proposed.loserContactId) ||
    Boolean(proposed.loserDealId) ||
    Boolean(proposed.rdContactId) ||
    Boolean(proposed.rdDealId)
  ) {
    return true;
  }
  return false;
}

async function resolveDefaultDeps(
  overrides?: BackfillEngineDeps,
): Promise<Required<BackfillEngineDeps>> {
  const listPhraseDeparaRules =
    overrides?.listPhraseDeparaRules ??
    (async (tenantId: string, opts?: { onlyEnabled?: boolean }) => {
      const mod = await import("./phrase-depara-matcher");
      return mod.listPhraseDeparaRules(tenantId, opts);
    });

  const evaluateHistoricalDealAttribution =
    overrides?.evaluateHistoricalDealAttribution ??
    (async (
      tenantId: string,
      dealId: string,
      rules: MarketingPhraseDeparaRule[],
      settings: MarketingAuditSettings,
    ) => {
      const mod = await import("./rd-wa-attribution-engine");
      return mod.evaluateHistoricalDealAttribution(tenantId, dealId, rules, settings);
    });

  const evaluateDealCwrClassification =
    overrides?.evaluateDealCwrClassification ??
    (async (
      tenantId: string,
      dealId: string,
      opts?: {
        triggerType?: string;
        conversationId?: string | null;
        allowAi?: boolean;
        dryRun?: boolean;
      },
    ) => {
      const mod = await import("./cwr-classification-reeval");
      return mod.evaluateDealCwrClassification(tenantId, dealId, opts);
    });

  return {
    listPhraseDeparaRules,
    evaluateHistoricalDealAttribution,
    evaluateDealCwrClassification,
  };
}

interface CandidateDealRow {
  id: string;
  title: string;
  pipelineId: string;
  originalPipelineId: string | null;
  status: string;
  source: string | null;
  campaign: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  clickId: string | null;
  landingPage: string | null;
  customFields: unknown;
  createdAt: Date;
}

async function fetchCandidateDeals(params: {
  tenantId: string;
  jobType: BackfillJobType;
  filters: BackfillFilters;
  cwrPipelineId: string | null;
  scopedPipelineIds?: string[];
  cursorDealId?: string | null;
  batchLimit: number;
}): Promise<CandidateDealRow[]> {
  const { tenantId, jobType, filters, cwrPipelineId, scopedPipelineIds, cursorDealId, batchLimit } =
    params;

  const conditions: Array<SQL | undefined> = [
    eq(crmDeals.tenantId, tenantId),
    eq(crmDeals.isTest, false),
  ];

  if (cursorDealId) {
    conditions.push(gt(crmDeals.id, cursorDealId));
  }

  if (jobType === "cwr_classification") {
    const commercialIds = Array.from(
      new Set([
        ...(Array.isArray(scopedPipelineIds) ? scopedPipelineIds : []),
        ...(cwrPipelineId ? [cwrPipelineId] : []),
      ]),
    );
    if (filters.pipelineId) {
      if (commercialIds.length > 0 && !commercialIds.includes(filters.pipelineId)) {
        return [];
      }
      conditions.push(eq(crmDeals.pipelineId, filters.pipelineId));
    } else {
      const targetPipeId = cwrPipelineId;
      if (!targetPipeId) {
        return [];
      }
      // Classifica apenas cards atualmente em funis comerciais (nunca cards que já saíram para Peças/Suporte/Financeiro/Externo)
      conditions.push(
        or(eq(crmDeals.pipelineId, targetPipeId), eq(crmDeals.originalPipelineId, targetPipeId)),
      );
      if (commercialIds.length > 0) {
        conditions.push(inArray(crmDeals.pipelineId, commercialIds));
      }
    }
  } else {
    if (filters.pipelineId) {
      conditions.push(eq(crmDeals.pipelineId, filters.pipelineId));
    }
    // Deals sem campanha OU sem fonte preenchida
    conditions.push(
      or(
        isNull(crmDeals.campaign),
        sql`btrim(COALESCE(${crmDeals.campaign}, '')) = ''`,
        isNull(crmDeals.source),
        sql`btrim(COALESCE(${crmDeals.source}, '')) = ''`,
      ),
    );
  }

  const createdFrom = parseFilterDate(filters.createdFrom, "start");
  if (createdFrom) conditions.push(gte(crmDeals.createdAt, createdFrom));
  const createdTo = parseFilterDate(filters.createdTo, "end");
  if (createdTo) conditions.push(lte(crmDeals.createdAt, createdTo));

  if (filters.statuses && filters.statuses.length > 0) {
    conditions.push(inArray(crmDeals.status, filters.statuses));
  }

  const rows = await db
    .select({
      id: crmDeals.id,
      title: crmDeals.title,
      pipelineId: crmDeals.pipelineId,
      originalPipelineId: crmDeals.originalPipelineId,
      status: crmDeals.status,
      source: crmDeals.source,
      campaign: crmDeals.campaign,
      utmSource: crmDeals.utmSource,
      utmMedium: crmDeals.utmMedium,
      utmCampaign: crmDeals.utmCampaign,
      utmContent: crmDeals.utmContent,
      utmTerm: crmDeals.utmTerm,
      clickId: crmDeals.clickId,
      landingPage: crmDeals.landingPage,
      customFields: crmDeals.customFields,
      createdAt: crmDeals.createdAt,
    })
    .from(crmDeals)
    .where(and(...conditions))
    .orderBy(asc(crmDeals.id))
    .limit(batchLimit);

  return rows;
}

/**
 * Cria um novo job de backfill em modo `dry_run` (`status: "pending"` ou `"ready_to_apply"` se 0 candidatos),
 * contabilizando candidatos elegíveis e estimativa conservadora de custo Vertex AI (`gemini-2.5-flash`).
 */
export async function createMarketingBackfillJob(
  tenantId: string,
  input: CreateBackfillJobInput,
): Promise<MarketingBackfillJob> {
  const cleanTenant = tenantId.trim();
  if (!cleanTenant) {
    throw new Error("tenantId é obrigatório para criar job de backfill.");
  }
  if (input.jobType !== "cwr_classification" && input.jobType !== "rd_wa_attribution") {
    throw new Error(`jobType inválido: '${String(input.jobType)}'.`);
  }

  const filters = normalizeFilters(input.filters);
  const refs = await resolveCwrCustomFieldRefs(cleanTenant);

  if (
    input.jobType === "cwr_classification" &&
    filters.pipelineId &&
    !isCommercialClassificationPipeline(filters.pipelineId, refs)
  ) {
    throw new Error(
      "A classificação retroativa Semi × Personnalité é permitida somente em funis comerciais (ex.: FUNIL CWR, Máquinas, Personnalité, Projetos).",
    );
  }

  // Scaneia candidatos elegíveis para calcular contagem exata e estimativa de custo determinístico vs IA
  const scanCap = filters.limit ? Math.min(filters.limit * 3, 25_000) : 25_000;
  const rawCandidates = await fetchCandidateDeals({
    tenantId: cleanTenant,
    jobType: input.jobType,
    filters,
    cwrPipelineId: refs.cwrPipelineId,
    scopedPipelineIds: refs.scopedPipelineIds,
    batchLimit: scanCap,
  });

  const eligible: CandidateDealRow[] = [];
  for (const deal of rawCandidates) {
    if (filters.excludeBlackNovemberBulk2211 && isBlackNovember2211BulkDeal(deal)) {
      continue;
    }
    if (input.jobType === "cwr_classification" && filters.onlyEmpty) {
      const current = readDealCwrClassification(refs, deal.customFields);
      if (current.semiPersonnalite && current.machineOfInterest) {
        continue;
      }
    }
    eligible.push(deal);
    if (filters.limit && eligible.length >= filters.limit) {
      break;
    }
  }

  let deterministicEstimate = 0;
  if (input.jobType === "rd_wa_attribution") {
    deterministicEstimate = eligible.length;
  } else if (eligible.length > 0) {
    const eligibleIds = eligible.map((d) => d.id);
    const dealIdsWithProducts = new Set<string>();

    // Chunked query para detectar deals que já têm produtos vinculados (camada 1 determinística = $0)
    const CHUNK = 500;
    for (let i = 0; i < eligibleIds.length; i += CHUNK) {
      const slice = eligibleIds.slice(i, i + CHUNK);
      const prodRows = await db
        .select({ dealId: crmDealProducts.dealId })
        .from(crmDealProducts)
        .where(
          and(eq(crmDealProducts.tenantId, cleanTenant), inArray(crmDealProducts.dealId, slice)),
        );
      for (const pr of prodRows) {
        dealIdsWithProducts.add(pr.dealId);
      }
    }

    for (const deal of eligible) {
      if (
        dealIdsWithProducts.has(deal.id) ||
        hasBlackNovemberBulkCustomFieldMarker(deal.customFields)
      ) {
        deterministicEstimate += 1;
      }
    }
  }

  const estimatedCostUsd = estimateBackfillCostUsd({
    jobType: input.jobType,
    totalCandidates: eligible.length,
    deterministicCount: deterministicEstimate,
  });

  const now = new Date();
  const jobId = `mbf-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const initialStatus: BackfillJobStatus = eligible.length === 0 ? "ready_to_apply" : "pending";

  const [created] = await db
    .insert(marketingBackfillJobs)
    .values({
      id: jobId,
      tenantId: cleanTenant,
      jobType: input.jobType,
      mode: "dry_run",
      status: initialStatus,
      filters: filters as Record<string, unknown>,
      totalCandidates: eligible.length,
      processedCount: 0,
      deterministicCount: 0,
      aiCount: 0,
      autoAppliedCount: 0,
      reviewQueuedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      estimatedCostUsd,
      actualCostUsd: 0,
      cursorDealId: null,
      lastError: null,
      createdBy: input.createdBy ?? null,
      startedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return created;
}

async function processDryRunBatchForJob(
  job: MarketingBackfillJob,
  budget: number,
  deps: Required<BackfillEngineDeps>,
): Promise<number> {
  const tenantId = job.tenantId;
  const filters = normalizeFilters(job.filters as BackfillFilters);
  const refs = await resolveCwrCustomFieldRefs(tenantId);
  const settings = await getMarketingAuditSettings(tenantId);

  const remainingCap =
    filters.limit !== undefined ? Math.max(0, filters.limit - job.processedCount) : budget;
  const targetTake = Math.min(budget, remainingCap);

  if (targetTake <= 0) {
    await db
      .update(marketingBackfillJobs)
      .set({ status: "ready_to_apply", updatedAt: new Date() })
      .where(
        and(eq(marketingBackfillJobs.id, job.id), eq(marketingBackfillJobs.tenantId, tenantId)),
      );
    return 0;
  }

  // Busca com folga caso filtros em memória (Black Nov 22/11 / onlyEmpty) descartem itens
  const fetchSize = Math.min(targetTake * 3, 150);
  const rawBatch = await fetchCandidateDeals({
    tenantId,
    jobType: job.jobType as BackfillJobType,
    filters,
    cwrPipelineId: refs.cwrPipelineId,
    scopedPipelineIds: refs.scopedPipelineIds,
    cursorDealId: job.cursorDealId,
    batchLimit: fetchSize,
  });

  if (rawBatch.length === 0) {
    await db
      .update(marketingBackfillJobs)
      .set({ status: "ready_to_apply", updatedAt: new Date() })
      .where(
        and(eq(marketingBackfillJobs.id, job.id), eq(marketingBackfillJobs.tenantId, tenantId)),
      );
    return 0;
  }

  const chosen: CandidateDealRow[] = [];
  let lastScannedId = job.cursorDealId;
  for (const deal of rawBatch) {
    lastScannedId = deal.id;
    if (filters.excludeBlackNovemberBulk2211 && isBlackNovember2211BulkDeal(deal)) {
      continue;
    }
    if (job.jobType === "cwr_classification" && filters.onlyEmpty) {
      const current = readDealCwrClassification(refs, deal.customFields);
      if (current.semiPersonnalite && current.machineOfInterest) {
        continue;
      }
    }
    chosen.push(deal);
    if (chosen.length >= targetTake) break;
  }

  const dealIds = chosen.map((d) => d.id);
  const [existingItems, convLinks, lockStates] =
    dealIds.length > 0
      ? await Promise.all([
          db
            .select({ dealId: marketingBackfillJobItems.dealId })
            .from(marketingBackfillJobItems)
            .where(
              and(
                eq(marketingBackfillJobItems.jobId, job.id),
                eq(marketingBackfillJobItems.tenantId, tenantId),
                inArray(marketingBackfillJobItems.dealId, dealIds),
              ),
            ),
          db
            .select({
              dealId: crmConversationDeals.dealId,
              conversationId: crmConversationDeals.conversationId,
            })
            .from(crmConversationDeals)
            .where(
              and(
                eq(crmConversationDeals.tenantId, tenantId),
                inArray(crmConversationDeals.dealId, dealIds),
                eq(crmConversationDeals.isActive, true),
              ),
            ),
          job.jobType === "cwr_classification"
            ? db
                .select({
                  dealId: marketingDealClassificationState.dealId,
                  manualLocked: marketingDealClassificationState.manualLocked,
                })
                .from(marketingDealClassificationState)
                .where(
                  and(
                    eq(marketingDealClassificationState.tenantId, tenantId),
                    inArray(marketingDealClassificationState.dealId, dealIds),
                  ),
                )
            : Promise.resolve([]),
        ])
      : [[], [], []];

  const alreadyProcessed = new Set(existingItems.map((x) => x.dealId));
  const convByDeal = new Map<string, string>();
  for (const cl of convLinks) {
    if (!convByDeal.has(cl.dealId)) convByDeal.set(cl.dealId, cl.conversationId);
  }
  const lockedDealIds = new Set(lockStates.filter((s) => s.manualLocked).map((s) => s.dealId));

  const rules =
    job.jobType === "rd_wa_attribution"
      ? await deps.listPhraseDeparaRules(tenantId, { onlyEnabled: true })
      : [];

  let processedDelta = 0;
  let deterministicDelta = 0;
  let aiDelta = 0;
  let reviewQueuedDelta = 0;
  let skippedDelta = 0;
  let errorDelta = 0;
  let actualCostDelta = 0;
  let lastErrorMsg: string | null = null;

  for (const deal of chosen) {
    if (alreadyProcessed.has(deal.id)) continue;
    const convId = convByDeal.get(deal.id) ?? null;
    const now = new Date();
    const itemId = `mbfi-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;

    try {
      if (job.jobType === "cwr_classification") {
        const before = readDealCwrClassification(refs, deal.customFields);
        const beforeData: Record<string, unknown> = {
          semiPersonnalite: before.semiPersonnalite,
          machineOfInterest: before.machineOfInterest,
        };

        if (lockedDealIds.has(deal.id)) {
          await db.insert(marketingBackfillJobItems).values({
            id: itemId,
            jobId: job.id,
            tenantId,
            dealId: deal.id,
            conversationId: convId,
            dealTitle: deal.title,
            status: "skipped",
            method: "none",
            confidence: null,
            beforeData,
            proposedData: null,
            rationale: "Negociação bloqueada por trava manual de classificação.",
            requiresApproval: false,
            approved: null,
            errorMessage: null,
            createdAt: now,
            updatedAt: now,
          });
          processedDelta += 1;
          skippedDelta += 1;
          continue;
        }

        const evalRes = await deps.evaluateDealCwrClassification(tenantId, deal.id, {
          triggerType: "backfill",
          conversationId: convId,
          allowAi: true,
          dryRun: true,
        });

        const method = String(evalRes.method || "none");
        const isAi = method === "vertex_ai";
        const isDeterministic = method.startsWith("deterministic");
        if (isAi) {
          aiDelta += 1;
          actualCostDelta += computeActualAiCostUsd(evalRes.aiTokensIn, evalRes.aiTokensOut);
        } else if (isDeterministic) {
          deterministicDelta += 1;
        }

        const proposedLine = evalRes.line ?? null;
        const proposedMachine = evalRes.machineOfInterest?.trim() || null;
        const hasChange =
          (proposedLine !== null && proposedLine !== before.semiPersonnalite) ||
          (proposedMachine !== null && proposedMachine !== before.machineOfInterest);

        if (!hasChange || (!proposedLine && !proposedMachine)) {
          await db.insert(marketingBackfillJobItems).values({
            id: itemId,
            jobId: job.id,
            tenantId,
            dealId: deal.id,
            conversationId: convId,
            dealTitle: deal.title,
            status: "skipped",
            method,
            confidence: evalRes.confidence ?? null,
            beforeData,
            proposedData: {
              semiPersonnalite: proposedLine,
              machineOfInterest: proposedMachine,
              catalogMachineId: evalRes.catalogMachineId ?? null,
            },
            rationale: evalRes.rationale || "Sem alteração proposta para a classificação atual.",
            requiresApproval: false,
            approved: null,
            errorMessage: null,
            createdAt: now,
            updatedAt: now,
          });
          processedDelta += 1;
          skippedDelta += 1;
          continue;
        }

        const requiresApproval = Number(evalRes.confidence ?? 0) < settings.cwrConfidenceThreshold;
        if (requiresApproval) reviewQueuedDelta += 1;

        await db.insert(marketingBackfillJobItems).values({
          id: itemId,
          jobId: job.id,
          tenantId,
          dealId: deal.id,
          conversationId: convId,
          dealTitle: deal.title,
          status: "preview",
          method,
          confidence: evalRes.confidence ?? null,
          beforeData,
          proposedData: {
            semiPersonnalite: proposedLine,
            machineOfInterest: proposedMachine,
            catalogMachineId: evalRes.catalogMachineId ?? null,
            aiModel: evalRes.aiModel ?? null,
            aiTokensIn: evalRes.aiTokensIn ?? null,
            aiTokensOut: evalRes.aiTokensOut ?? null,
          },
          rationale: evalRes.rationale || "Classificação proposta em dry-run.",
          requiresApproval,
          approved: null,
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
        });
        processedDelta += 1;
      } else {
        // rd_wa_attribution dry-run
        const evalRes = await deps.evaluateHistoricalDealAttribution(
          tenantId,
          deal.id,
          rules,
          settings,
        );
        const needsApproval = requiresAttributionManualApproval({
          requiresApproval: evalRes.requiresApproval,
          proposedData: evalRes.proposedData,
        });

        const itemStatus = evalRes.status === "preview" ? "preview" : "skipped";
        if (itemStatus === "preview") {
          deterministicDelta += 1;
          if (needsApproval) reviewQueuedDelta += 1;
        } else {
          skippedDelta += 1;
        }

        await db.insert(marketingBackfillJobItems).values({
          id: itemId,
          jobId: job.id,
          tenantId,
          dealId: deal.id,
          conversationId: evalRes.conversationId ?? convId,
          dealTitle: deal.title,
          status: itemStatus,
          method: evalRes.method || "none",
          confidence: evalRes.confidence ?? null,
          beforeData: evalRes.beforeData ?? {
            source: deal.source,
            campaign: deal.campaign,
          },
          proposedData: evalRes.proposedData,
          rationale: evalRes.rationale,
          requiresApproval: needsApproval,
          approved: null,
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
        });
        processedDelta += 1;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err || "Erro ao avaliar item.");
      lastErrorMsg = msg;
      errorDelta += 1;
      processedDelta += 1;
      await db.insert(marketingBackfillJobItems).values({
        id: itemId,
        jobId: job.id,
        tenantId,
        dealId: deal.id,
        conversationId: convId,
        dealTitle: deal.title,
        status: "error",
        method: "none",
        confidence: null,
        beforeData: null,
        proposedData: null,
        rationale: null,
        requiresApproval: false,
        approved: null,
        errorMessage: msg.slice(0, 1000),
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  const nextProcessed = job.processedCount + processedDelta;
  const exhaustedDb = rawBatch.length < fetchSize && chosen.length < targetTake;
  const reachedLimit = filters.limit !== undefined && nextProcessed >= filters.limit;
  const nextStatus: BackfillJobStatus = exhaustedDb || reachedLimit ? "ready_to_apply" : "running";

  await db
    .update(marketingBackfillJobs)
    .set({
      status: nextStatus,
      processedCount: nextProcessed,
      deterministicCount: job.deterministicCount + deterministicDelta,
      aiCount: job.aiCount + aiDelta,
      reviewQueuedCount: job.reviewQueuedCount + reviewQueuedDelta,
      skippedCount: job.skippedCount + skippedDelta,
      errorCount: job.errorCount + errorDelta,
      actualCostUsd: Number((job.actualCostUsd + actualCostDelta).toFixed(6)),
      cursorDealId: lastScannedId,
      ...(lastErrorMsg ? { lastError: lastErrorMsg.slice(0, 1000) } : {}),
      startedAt: job.startedAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(marketingBackfillJobs.id, job.id), eq(marketingBackfillJobs.tenantId, tenantId)));

  return processedDelta;
}

async function processApplyBatchForJob(job: MarketingBackfillJob, budget: number): Promise<number> {
  const tenantId = job.tenantId;
  const previewItems = await db
    .select()
    .from(marketingBackfillJobItems)
    .where(
      and(
        eq(marketingBackfillJobItems.jobId, job.id),
        eq(marketingBackfillJobItems.tenantId, tenantId),
        eq(marketingBackfillJobItems.status, "preview"),
      ),
    )
    .orderBy(asc(marketingBackfillJobItems.id))
    .limit(budget);

  if (previewItems.length === 0) {
    const now = new Date();
    await db
      .update(marketingBackfillJobs)
      .set({
        status: "completed",
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(eq(marketingBackfillJobs.id, job.id), eq(marketingBackfillJobs.tenantId, tenantId)),
      );
    return 0;
  }

  const dealIds = previewItems.map((i) => i.dealId);
  const lockRows =
    job.jobType === "cwr_classification" && dealIds.length > 0
      ? await db
          .select({
            dealId: marketingDealClassificationState.dealId,
            manualLocked: marketingDealClassificationState.manualLocked,
          })
          .from(marketingDealClassificationState)
          .where(
            and(
              eq(marketingDealClassificationState.tenantId, tenantId),
              inArray(marketingDealClassificationState.dealId, dealIds),
            ),
          )
      : [];
  const lockedSet = new Set(lockRows.filter((r) => r.manualLocked).map((r) => r.dealId));

  let appliedDelta = 0;
  let reviewQueuedDelta = 0;
  let skippedDelta = 0;
  let errorDelta = 0;
  let lastErrorMsg: string | null = null;

  for (const item of previewItems) {
    const now = new Date();
    const proposed = parseJsonObject(item.proposedData);

    // Se explicitamente rejeitado na seleção de itens, marca como skipped
    if (item.approved === false) {
      await db
        .update(marketingBackfillJobItems)
        .set({ status: "skipped", updatedAt: now })
        .where(
          and(
            eq(marketingBackfillJobItems.id, item.id),
            eq(marketingBackfillJobItems.tenantId, tenantId),
          ),
        );
      skippedDelta += 1;
      continue;
    }

    try {
      if (job.jobType === "cwr_classification") {
        if (lockedSet.has(item.dealId)) {
          await db
            .update(marketingBackfillJobItems)
            .set({
              status: "skipped",
              rationale: "Ignorado na aplicação: negociação com trava manual ativa.",
              updatedAt: now,
            })
            .where(
              and(
                eq(marketingBackfillJobItems.id, item.id),
                eq(marketingBackfillJobItems.tenantId, tenantId),
              ),
            );
          await db.insert(marketingCwrClassificationAudits).values({
            id: `mcwr-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
            tenantId,
            dealId: item.dealId,
            conversationId: item.conversationId,
            triggerType: "backfill",
            status: "skipped_locked",
            previousLine:
              (parseJsonObject(item.beforeData).semiPersonnalite as string | null) ?? null,
            newLine: (proposed.semiPersonnalite as string | null) ?? null,
            previousMachine:
              (parseJsonObject(item.beforeData).machineOfInterest as string | null) ?? null,
            newMachine: (proposed.machineOfInterest as string | null) ?? null,
            catalogMachineId: (proposed.catalogMachineId as string | null) ?? null,
            confidence: item.confidence,
            evidence: { jobId: job.id, itemId: item.id, method: item.method },
            rationale: "Ignorado pelo backfill: trava manual ativa.",
            createdAt: now,
            updatedAt: now,
          });
          skippedDelta += 1;
          continue;
        }

        const proposedLine =
          (proposed.semiPersonnalite as string | null | undefined) ??
          (proposed.line as string | null | undefined);
        const proposedMachine = proposed.machineOfInterest as string | null | undefined;
        const catalogMachineId = (proposed.catalogMachineId as string | null | undefined) ?? null;

        const writeRes = await writeDealCwrClassification(
          tenantId,
          item.dealId,
          {
            ...(proposedLine !== undefined ? { semiPersonnalite: proposedLine } : {}),
            ...(proposedMachine !== undefined ? { machineOfInterest: proposedMachine } : {}),
          },
          {
            ensureFields: true,
            operatorId: job.createdBy ?? null,
            actorType: "system",
            actorName: "Auditoria MKT (Backfill)",
            sourceChannel: "api",
            origin: "fagner_mkt_backfill",
            reason: item.rationale ?? `Backfill CWR (${job.id})`,
          },
        );

        const auditId = `mcwr-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
        const auditStatus = writeRes.changed ? "applied" : "unchanged";

        await db.insert(marketingCwrClassificationAudits).values({
          id: auditId,
          tenantId,
          dealId: item.dealId,
          conversationId: item.conversationId,
          triggerType: "backfill",
          status: auditStatus,
          previousLine: writeRes.before.semiPersonnalite,
          newLine: writeRes.after.semiPersonnalite,
          previousMachine: writeRes.before.machineOfInterest,
          newMachine: writeRes.after.machineOfInterest,
          catalogMachineId,
          confidence: item.confidence,
          evidence: { jobId: job.id, itemId: item.id, method: item.method },
          rationale: item.rationale ?? null,
          aiModel: (proposed.aiModel as string | null | undefined) ?? null,
          aiTokensIn:
            typeof proposed.aiTokensIn === "number" ? Math.trunc(proposed.aiTokensIn) : null,
          aiTokensOut:
            typeof proposed.aiTokensOut === "number" ? Math.trunc(proposed.aiTokensOut) : null,
          createdAt: now,
          updatedAt: now,
        });

        await db
          .insert(marketingDealClassificationState)
          .values({
            tenantId,
            dealId: item.dealId,
            manualLocked: false,
            lastClassifiedAt: now,
            lastTrigger: "backfill",
            lastConfidence: item.confidence,
            lastCatalogMachineId: catalogMachineId,
            pendingTriggers: [],
            nextReevalAt: null,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              marketingDealClassificationState.tenantId,
              marketingDealClassificationState.dealId,
            ],
            set: {
              lastClassifiedAt: now,
              lastTrigger: "backfill",
              lastConfidence: item.confidence,
              lastCatalogMachineId: catalogMachineId,
              updatedAt: now,
            },
          });

        if (writeRes.changed) {
          void dispatchMarketingClassificationWebhook(tenantId, {
            auditId,
            dealId: item.dealId,
            conversationId: item.conversationId,
            triggerType: "backfill",
            status: auditStatus,
            previousLine: writeRes.before.semiPersonnalite,
            newLine: writeRes.after.semiPersonnalite,
            previousMachine: writeRes.before.machineOfInterest,
            newMachine: writeRes.after.machineOfInterest,
            catalogMachineId,
            confidence: item.confidence,
            rationale: item.rationale ?? null,
          }).catch(() => {});
        }

        await db
          .update(marketingBackfillJobItems)
          .set({
            status: "applied",
            approved: true,
            updatedAt: now,
          })
          .where(
            and(
              eq(marketingBackfillJobItems.id, item.id),
              eq(marketingBackfillJobItems.tenantId, tenantId),
            ),
          );
        appliedDelta += 1;
      } else {
        // rd_wa_attribution apply mode
        // REGRA ABSOLUTA: nunca mesclar contatos/cards retroativamente sem aprovação manual
        if (
          requiresAttributionManualApproval({
            requiresApproval: item.requiresApproval,
            proposedData: proposed,
          })
        ) {
          const auditId = `mattr-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
          await db.insert(marketingAttributionAudits).values({
            id: auditId,
            tenantId,
            status: "pending_review",
            direction: "backfill",
            confidenceScore: item.confidence,
            matchSignals: {
              jobId: job.id,
              itemId: item.id,
              method: item.method,
              rationale: item.rationale,
            },
            candidateCaptures: Array.isArray(proposed.candidateCaptures)
              ? (proposed.candidateCaptures as Array<Record<string, unknown>>)
              : [],
            ruleId: (proposed.ruleId as string | null | undefined) ?? null,
            waCaptureId: (proposed.waCaptureId as string | null | undefined) ?? null,
            rdCaptureId: (proposed.rdCaptureId as string | null | undefined) ?? null,
            conversationId: item.conversationId,
            winnerContactId:
              (proposed.winnerContactId as string | null | undefined) ??
              (proposed.waContactId as string | null | undefined) ??
              (proposed.contactId as string | null | undefined) ??
              null,
            loserContactId:
              (proposed.loserContactId as string | null | undefined) ??
              (proposed.rdContactId as string | null | undefined) ??
              null,
            winnerDealId: item.dealId,
            loserDealId:
              (proposed.loserDealId as string | null | undefined) ??
              (proposed.rdDealId as string | null | undefined) ??
              null,
            beforeSnapshot: item.beforeData,
            afterSnapshot: null,
            appliedAttribution: proposed,
            createdAt: now,
            updatedAt: now,
          });

          await db
            .update(marketingBackfillJobItems)
            .set({
              status: "pending_review",
              requiresApproval: true,
              updatedAt: now,
            })
            .where(
              and(
                eq(marketingBackfillJobItems.id, item.id),
                eq(marketingBackfillJobItems.tenantId, tenantId),
              ),
            );
          reviewQueuedDelta += 1;
          continue;
        }

        // Atribuição segura (apenas frase / fonte fixa — sem mesclagem de contato ou card)
        const [deal] = await db
          .select({
            id: crmDeals.id,
            source: crmDeals.source,
            campaign: crmDeals.campaign,
            utmSource: crmDeals.utmSource,
            utmMedium: crmDeals.utmMedium,
            utmCampaign: crmDeals.utmCampaign,
            utmContent: crmDeals.utmContent,
            utmTerm: crmDeals.utmTerm,
            clickId: crmDeals.clickId,
            landingPage: crmDeals.landingPage,
          })
          .from(crmDeals)
          .where(and(eq(crmDeals.id, item.dealId), eq(crmDeals.tenantId, tenantId)))
          .limit(1);

        if (!deal) {
          await db
            .update(marketingBackfillJobItems)
            .set({ status: "skipped", rationale: "Card não encontrado no tenant.", updatedAt: now })
            .where(
              and(
                eq(marketingBackfillJobItems.id, item.id),
                eq(marketingBackfillJobItems.tenantId, tenantId),
              ),
            );
          skippedDelta += 1;
          continue;
        }

        const hasRealSource = Boolean(
          deal.source && deal.source.trim() && !isOperationalChannelLabel(deal.source),
        );
        const nextSource =
          !hasRealSource && typeof proposed.source === "string" && proposed.source.trim()
            ? proposed.source.trim()
            : !hasRealSource &&
                typeof proposed.fixedSource === "string" &&
                proposed.fixedSource.trim()
              ? proposed.fixedSource.trim()
              : deal.source;
        const nextCampaign =
          (!deal.campaign || !deal.campaign.trim()) &&
          typeof proposed.campaign === "string" &&
          proposed.campaign.trim()
            ? proposed.campaign.trim()
            : deal.campaign;

        const patch: Partial<typeof crmDeals.$inferInsert> = {};
        if (nextSource !== deal.source) patch.source = nextSource;
        if (nextCampaign !== deal.campaign) patch.campaign = nextCampaign;
        if (
          !deal.utmSource &&
          typeof proposed.utmSource === "string" &&
          proposed.utmSource.trim()
        ) {
          patch.utmSource = proposed.utmSource.trim();
        }
        if (
          !deal.utmMedium &&
          typeof proposed.utmMedium === "string" &&
          proposed.utmMedium.trim()
        ) {
          patch.utmMedium = proposed.utmMedium.trim();
        }
        if (
          !deal.utmCampaign &&
          typeof proposed.utmCampaign === "string" &&
          proposed.utmCampaign.trim()
        ) {
          patch.utmCampaign = proposed.utmCampaign.trim();
        }
        if (
          !deal.utmContent &&
          typeof proposed.utmContent === "string" &&
          proposed.utmContent.trim()
        ) {
          patch.utmContent = proposed.utmContent.trim();
        }
        if (!deal.utmTerm && typeof proposed.utmTerm === "string" && proposed.utmTerm.trim()) {
          patch.utmTerm = proposed.utmTerm.trim();
        }
        if (!deal.clickId && typeof proposed.clickId === "string" && proposed.clickId.trim()) {
          patch.clickId = proposed.clickId.trim();
        }
        if (
          !deal.landingPage &&
          typeof proposed.landingPage === "string" &&
          proposed.landingPage.trim()
        ) {
          patch.landingPage = proposed.landingPage.trim();
        }

        if (Object.keys(patch).length === 0) {
          await db
            .update(marketingBackfillJobItems)
            .set({
              status: "skipped",
              rationale: "Atribuição já preenchida no card.",
              updatedAt: now,
            })
            .where(
              and(
                eq(marketingBackfillJobItems.id, item.id),
                eq(marketingBackfillJobItems.tenantId, tenantId),
              ),
            );
          skippedDelta += 1;
          continue;
        }

        await db
          .update(crmDeals)
          .set({
            ...patch,
            version: sql`${crmDeals.version} + 1`,
            updatedAt: now,
          })
          .where(and(eq(crmDeals.id, item.dealId), eq(crmDeals.tenantId, tenantId)));

        await db.insert(crmDealEvents).values({
          id: `ev-attr-bf-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
          tenantId,
          dealId: item.dealId,
          eventType: "attribution_backfilled",
          operatorId: job.createdBy ?? null,
          actorType: "system",
          sourceChannel: "api",
          actorName: "Auditoria MKT (Backfill)",
          metadata: {
            jobId: job.id,
            itemId: item.id,
            before: { source: deal.source, campaign: deal.campaign },
            after: { source: nextSource, campaign: nextCampaign, ...patch },
            skipCwrReeval: true,
          },
          createdAt: now,
        });

        const auditId = `mattr-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
        const auditStatus =
          proposed.ruleType === "fixed_source" || Boolean(proposed.fixedSource)
            ? "fixed_source_applied"
            : "phrase_only_applied";

        await db.insert(marketingAttributionAudits).values({
          id: auditId,
          tenantId,
          status: auditStatus,
          direction: "backfill",
          confidenceScore: item.confidence,
          matchSignals: { jobId: job.id, itemId: item.id, method: item.method },
          candidateCaptures: [],
          ruleId: (proposed.ruleId as string | null | undefined) ?? null,
          conversationId: item.conversationId,
          winnerDealId: item.dealId,
          beforeSnapshot: { source: deal.source, campaign: deal.campaign },
          afterSnapshot: { source: nextSource, campaign: nextCampaign, ...patch },
          appliedAttribution: patch as Record<string, unknown>,
          createdAt: now,
          updatedAt: now,
        });

        void dispatchMarketingAttributionWebhook(tenantId, {
          auditId,
          status: auditStatus,
          direction: "backfill",
          confidenceScore: item.confidence,
          ruleId: (proposed.ruleId as string | null | undefined) ?? null,
          conversationId: item.conversationId,
          winnerDealId: item.dealId,
          source: nextSource ?? null,
          campaign: nextCampaign ?? null,
          appliedAttribution: patch as Record<string, unknown>,
        }).catch(() => {});

        await db
          .update(marketingBackfillJobItems)
          .set({
            status: "applied",
            approved: true,
            updatedAt: now,
          })
          .where(
            and(
              eq(marketingBackfillJobItems.id, item.id),
              eq(marketingBackfillJobItems.tenantId, tenantId),
            ),
          );
        appliedDelta += 1;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err || "Erro ao aplicar item.");
      lastErrorMsg = msg;
      errorDelta += 1;
      await db
        .update(marketingBackfillJobItems)
        .set({
          status: "error",
          errorMessage: msg.slice(0, 1000),
          updatedAt: now,
        })
        .where(
          and(
            eq(marketingBackfillJobItems.id, item.id),
            eq(marketingBackfillJobItems.tenantId, tenantId),
          ),
        );
    }
  }

  // Checa se ainda restam itens `preview` neste job
  const remainingRows = await db
    .select({ id: marketingBackfillJobItems.id })
    .from(marketingBackfillJobItems)
    .where(
      and(
        eq(marketingBackfillJobItems.jobId, job.id),
        eq(marketingBackfillJobItems.tenantId, tenantId),
        eq(marketingBackfillJobItems.status, "preview"),
      ),
    )
    .limit(1);

  const now = new Date();
  const finished = remainingRows.length === 0;

  await db
    .update(marketingBackfillJobs)
    .set({
      status: finished ? "completed" : "running",
      autoAppliedCount: job.autoAppliedCount + appliedDelta,
      reviewQueuedCount: job.reviewQueuedCount + reviewQueuedDelta,
      skippedCount: job.skippedCount + skippedDelta,
      errorCount: job.errorCount + errorDelta,
      ...(lastErrorMsg ? { lastError: lastErrorMsg.slice(0, 1000) } : {}),
      ...(finished ? { completedAt: now } : {}),
      updatedAt: now,
    })
    .where(and(eq(marketingBackfillJobs.id, job.id), eq(marketingBackfillJobs.tenantId, tenantId)));

  return previewItems.length;
}

/**
 * Worker chamado em ticks periódicos (ex: a cada 15s em `server/plugins/recovery.ts`):
 * processa até `maxItemsPerTick` itens entre jobs ativos (`pending` / `running`) sem sobreposição.
 */
export async function processRunningMarketingBackfillJobs(
  maxItemsPerTick = 15,
  depsOverrides?: BackfillEngineDeps,
): Promise<{ jobsTouched: number; itemsProcessed: number }> {
  if (backfillWorkerState.processing) {
    return { jobsTouched: 0, itemsProcessed: 0 };
  }

  backfillWorkerState.processing = true;
  let jobsTouched = 0;
  let itemsProcessed = 0;

  try {
    const budgetTotal = Math.max(1, Math.min(200, Math.floor(maxItemsPerTick || 15)));
    const activeJobs = await db
      .select()
      .from(marketingBackfillJobs)
      .where(inArray(marketingBackfillJobs.status, ["pending", "running"]))
      .orderBy(asc(marketingBackfillJobs.createdAt))
      .limit(5);

    if (activeJobs.length === 0) {
      return { jobsTouched: 0, itemsProcessed: 0 };
    }

    const deps = await resolveDefaultDeps(depsOverrides);
    let remainingBudget = budgetTotal;

    for (const job of activeJobs) {
      if (remainingBudget <= 0) break;
      try {
        if (job.status === "pending") {
          await db
            .update(marketingBackfillJobs)
            .set({
              status: "running",
              startedAt: job.startedAt ?? new Date(),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(marketingBackfillJobs.id, job.id),
                eq(marketingBackfillJobs.tenantId, job.tenantId),
              ),
            );
        }

        const count =
          job.mode === "apply"
            ? await processApplyBatchForJob(job, remainingBudget)
            : await processDryRunBatchForJob(job, remainingBudget, deps);

        jobsTouched += 1;
        itemsProcessed += count;
        remainingBudget -= Math.max(1, count);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err || "Erro no job de backfill.");
        await db
          .update(marketingBackfillJobs)
          .set({
            status: "failed",
            lastError: msg.slice(0, 1000),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(marketingBackfillJobs.id, job.id),
              eq(marketingBackfillJobs.tenantId, job.tenantId),
            ),
          );
      }
    }

    return { jobsTouched, itemsProcessed };
  } catch (err: unknown) {
    // Fallback silencioso caso tabela 0076 ainda não exista em boot inicial
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "42P01") {
      return { jobsTouched: 0, itemsProcessed: 0 };
    }
    throw err;
  } finally {
    backfillWorkerState.processing = false;
  }
}

/**
 * Transiciona um job de backfill concluído em Dry-Run (`ready_to_apply`) para o modo `apply` (`running`).
 * Se `opts.itemIds` for informado, aprova apenas os itens selecionados e marca os demais `preview` como `skipped`.
 */
export async function applyMarketingBackfillJob(
  tenantId: string,
  jobId: string,
  operatorId: string | null,
  opts?: { itemIds?: string[] },
): Promise<MarketingBackfillJob> {
  const cleanTenant = tenantId.trim();
  const cleanJobId = jobId.trim();

  const [job] = await db
    .select()
    .from(marketingBackfillJobs)
    .where(
      and(
        eq(marketingBackfillJobs.id, cleanJobId),
        eq(marketingBackfillJobs.tenantId, cleanTenant),
      ),
    )
    .limit(1);

  if (!job) {
    throw new Error(`Job de backfill '${cleanJobId}' não encontrado no tenant '${cleanTenant}'.`);
  }

  if (job.status !== "ready_to_apply" && !(job.mode === "apply" && job.status === "paused")) {
    throw new Error(
      `Job '${cleanJobId}' não está pronto para aplicação (status atual: '${job.status}', modo: '${job.mode}').`,
    );
  }

  const now = new Date();
  if (Array.isArray(opts?.itemIds) && opts.itemIds.length > 0) {
    const selectedIds = Array.from(
      new Set(opts.itemIds.map((id) => String(id).trim()).filter(Boolean)),
    );
    if (selectedIds.length > 0) {
      // Marca os itens selecionados como aprovados e os demais previews como não selecionados
      const allPreviews = await db
        .select({ id: marketingBackfillJobItems.id })
        .from(marketingBackfillJobItems)
        .where(
          and(
            eq(marketingBackfillJobItems.jobId, cleanJobId),
            eq(marketingBackfillJobItems.tenantId, cleanTenant),
            eq(marketingBackfillJobItems.status, "preview"),
          ),
        );
      const selectedSet = new Set(selectedIds);
      const toApprove = allPreviews.filter((p) => selectedSet.has(p.id)).map((p) => p.id);
      const toSkip = allPreviews.filter((p) => !selectedSet.has(p.id)).map((p) => p.id);

      if (toApprove.length > 0) {
        await db
          .update(marketingBackfillJobItems)
          .set({ approved: true, updatedAt: now })
          .where(
            and(
              eq(marketingBackfillJobItems.jobId, cleanJobId),
              eq(marketingBackfillJobItems.tenantId, cleanTenant),
              inArray(marketingBackfillJobItems.id, toApprove),
            ),
          );
      }
      if (toSkip.length > 0) {
        await db
          .update(marketingBackfillJobItems)
          .set({ approved: false, status: "skipped", updatedAt: now })
          .where(
            and(
              eq(marketingBackfillJobItems.jobId, cleanJobId),
              eq(marketingBackfillJobItems.tenantId, cleanTenant),
              inArray(marketingBackfillJobItems.id, toSkip),
            ),
          );
      }
    }
  }

  const [updated] = await db
    .update(marketingBackfillJobs)
    .set({
      mode: "apply",
      status: "running",
      cursorDealId: null,
      ...(operatorId ? { createdBy: job.createdBy ?? operatorId } : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(marketingBackfillJobs.id, cleanJobId),
        eq(marketingBackfillJobs.tenantId, cleanTenant),
      ),
    )
    .returning();

  return updated;
}

/**
 * Controla o ciclo de vida operacional de um job de backfill (`pause` | `resume` | `cancel`).
 */
export async function controlMarketingBackfillJob(
  tenantId: string,
  jobId: string,
  action: "pause" | "resume" | "cancel",
): Promise<MarketingBackfillJob> {
  const cleanTenant = tenantId.trim();
  const cleanJobId = jobId.trim();

  const [job] = await db
    .select()
    .from(marketingBackfillJobs)
    .where(
      and(
        eq(marketingBackfillJobs.id, cleanJobId),
        eq(marketingBackfillJobs.tenantId, cleanTenant),
      ),
    )
    .limit(1);

  if (!job) {
    throw new Error(`Job de backfill '${cleanJobId}' não encontrado no tenant '${cleanTenant}'.`);
  }

  const now = new Date();
  let nextStatus: BackfillJobStatus;
  let completedAt = job.completedAt;

  if (action === "pause") {
    if (job.status !== "pending" && job.status !== "running") {
      throw new Error(`Não é possível pausar um job com status '${job.status}'.`);
    }
    nextStatus = "paused";
  } else if (action === "resume") {
    if (job.status !== "paused" && job.status !== "failed") {
      throw new Error(`Não é possível retomar um job com status '${job.status}'.`);
    }
    nextStatus = "running";
  } else if (action === "cancel") {
    if (job.status === "completed" || job.status === "cancelled") {
      return job;
    }
    nextStatus = "cancelled";
    completedAt = now;
  } else {
    throw new Error(`Ação de controle inválida: '${String(action)}'.`);
  }

  const [updated] = await db
    .update(marketingBackfillJobs)
    .set({
      status: nextStatus,
      completedAt,
      updatedAt: now,
    })
    .where(
      and(
        eq(marketingBackfillJobs.id, cleanJobId),
        eq(marketingBackfillJobs.tenantId, cleanTenant),
      ),
    )
    .returning();

  return updated;
}

export async function listMarketingBackfillJobs(
  tenantId: string,
  limit = 20,
): Promise<MarketingBackfillJob[]> {
  const cleanTenant = tenantId.trim();
  const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 20)));

  return db
    .select()
    .from(marketingBackfillJobs)
    .where(eq(marketingBackfillJobs.tenantId, cleanTenant))
    .orderBy(desc(marketingBackfillJobs.createdAt))
    .limit(safeLimit);
}

export async function getMarketingBackfillJobDetails(
  tenantId: string,
  jobId: string,
  opts?: { limit?: number; offset?: number; status?: string | null },
): Promise<{
  job: MarketingBackfillJob | null;
  items: MarketingBackfillJobItem[];
  totalItems: number;
  statusCounts: Record<string, number>;
}> {
  const cleanTenant = tenantId.trim();
  const cleanJobId = jobId.trim();
  const limit = Math.max(1, Math.min(200, Math.floor(Number(opts?.limit) || 50)));
  const offset = Math.max(0, Math.floor(Number(opts?.offset) || 0));

  const [job] = await db
    .select()
    .from(marketingBackfillJobs)
    .where(
      and(
        eq(marketingBackfillJobs.id, cleanJobId),
        eq(marketingBackfillJobs.tenantId, cleanTenant),
      ),
    )
    .limit(1);

  if (!job) {
    return { job: null, items: [], totalItems: 0, statusCounts: {} };
  }

  const itemConditions: SQL[] = [
    eq(marketingBackfillJobItems.jobId, cleanJobId),
    eq(marketingBackfillJobItems.tenantId, cleanTenant),
  ];
  if (opts?.status && opts.status.trim()) {
    itemConditions.push(eq(marketingBackfillJobItems.status, opts.status.trim()));
  }

  const [items, countRows] = await Promise.all([
    db
      .select()
      .from(marketingBackfillJobItems)
      .where(and(...itemConditions))
      .orderBy(asc(marketingBackfillJobItems.createdAt), asc(marketingBackfillJobItems.id))
      .limit(limit)
      .offset(offset),
    db
      .select({
        status: marketingBackfillJobItems.status,
        total: sql<number>`COUNT(*)::int`,
      })
      .from(marketingBackfillJobItems)
      .where(
        and(
          eq(marketingBackfillJobItems.jobId, cleanJobId),
          eq(marketingBackfillJobItems.tenantId, cleanTenant),
        ),
      )
      .groupBy(marketingBackfillJobItems.status),
  ]);

  const statusCounts: Record<string, number> = {};
  let totalAll = 0;
  for (const row of countRows) {
    const cnt = Number(row.total || 0);
    statusCounts[row.status] = cnt;
    totalAll += cnt;
  }

  const totalItems =
    opts?.status && opts.status.trim() ? (statusCounts[opts.status.trim()] ?? 0) : totalAll;

  return {
    job,
    items,
    totalItems,
    statusCounts,
  };
}
