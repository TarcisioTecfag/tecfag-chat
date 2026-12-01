export const CWR_LINE_OPTIONS = [
  "Semi",
  "Personnalité",
  "Ambos",
  "Não se aplica / Indefinido",
] as const;

export type CwrMachineLineLabel = (typeof CWR_LINE_OPTIONS)[number];

export type MarketingAuditSubtabId =
  "overview" | "attribution" | "classification" | "backfill" | "bi";

export interface MarketingAuditSettingsDto {
  tenantId: string;
  enabled: boolean;
  attributionEnabled: boolean;
  attributionAutoMerge: boolean;
  windowBeforeSeconds: number;
  windowAfterSeconds: number;
  delayedRdLookbackMinutes: number;
  cwrClassificationEnabled: boolean;
  cwrConfidenceThreshold: number;
  triggerOnValueChange: boolean;
  triggerOnProductsChange: boolean;
  triggerOnOwnerChange: boolean;
  triggerOnDealWon: boolean;
  reevalDebounceSeconds: number;
  bulkIgnoreThreshold: number;
  cwrPipelineId: string | null;
  semiPersonnaliteFieldId: string | null;
  machineInterestFieldId: string | null;
  updatedBy: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface MarketingAuditSettingsPatch {
  enabled?: boolean;
  attributionEnabled?: boolean;
  attributionAutoMerge?: boolean;
  windowBeforeSeconds?: number;
  windowAfterSeconds?: number;
  delayedRdLookbackMinutes?: number;
  cwrClassificationEnabled?: boolean;
  cwrConfidenceThreshold?: number;
  triggerOnValueChange?: boolean;
  triggerOnProductsChange?: boolean;
  triggerOnOwnerChange?: boolean;
  triggerOnDealWon?: boolean;
  reevalDebounceSeconds?: number;
  bulkIgnoreThreshold?: number;
  cwrPipelineId?: string | null;
  semiPersonnaliteFieldId?: string | null;
  machineInterestFieldId?: string | null;
  provisionCwrFields?: boolean;
}

export interface CwrFieldsProvisionedInfo {
  ready: boolean;
  semiPersonnaliteFieldId: string | null;
  machineInterestFieldId: string | null;
  cwrPipelineId: string | null;
}

export interface CwrCustomFieldDefSummary {
  id: string;
  name: string;
  fieldType?: string;
  options?: Array<{ id: string; label: string }>;
}

export interface CwrFieldsRefsDto {
  tenantId?: string;
  cwrPipelineId?: string | null;
  scopedPipelineIds?: string[];
  semiPersonnaliteField?: CwrCustomFieldDefSummary | null;
  machineInterestField?: CwrCustomFieldDefSummary | null;
  ready?: boolean;
  semiPersonnaliteFieldId?: string | null;
  machineInterestFieldId?: string | null;
}

export interface RdFlowOptionDto {
  id: string;
  name: string;
  enabled?: boolean;
}

export interface PipelineOptionDto {
  id: string;
  name: string;
}

export interface MarketingAuditOverviewKpis {
  totalAttributionAudits: number;
  autoMergedCount: number;
  fixedSourceAppliedCount: number;
  phraseOnlyAppliedCount: number;
  pendingAttributionReviews: number;
  pendingClassificationReviews: number;
  totalPendingReviews: number;
  dealsMissingCampaign30d: number;
  dealsMissingSource30d: number;
  cwrDistribution: Record<string, number>;
  activeDeparaRulesCount: number;
  activeBackfillJobsCount: number;
  monthAiCostUsd: number;
  monthAiCalls: number;
  duplicatesPreventedCount?: number;
}

export interface MarketingAuditOverviewResponse {
  settings: MarketingAuditSettingsDto;
  cwrFieldsProvisioned: CwrFieldsProvisionedInfo;
  kpis: MarketingAuditOverviewKpis;
}

export interface MarketingAuditSettingsResponse {
  settings: MarketingAuditSettingsDto;
  cwrFields: CwrFieldsRefsDto | null;
  rdFlows: RdFlowOptionDto[];
  pipelines: PipelineOptionDto[];
}

export type PhraseDeparaRuleType = "rd_conversion" | "fixed_source";

export interface MarketingPhraseDeparaRuleDto {
  id: string;
  tenantId: string;
  phrase: string;
  normalizedPhrase: string;
  ruleType: PhraseDeparaRuleType;
  primaryCampaign: string;
  secondaryCampaign: string | null;
  rdFlowIds: string[];
  fixedSource: string | null;
  ambiguousRequiresReview: boolean;
  priority: number;
  enabled: boolean;
  notes: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface DeparaRulesListResponse {
  rules: MarketingPhraseDeparaRuleDto[];
  rdFlows: RdFlowOptionDto[];
}

export interface DeparaSimulateMatch {
  rule: MarketingPhraseDeparaRuleDto;
  matchType: "exact" | "prefix" | "contains";
  normalizedText: string;
  matchedPhrase: string;
  score: number;
}

export interface DeparaSimulateResponse {
  normalized: string;
  match: DeparaSimulateMatch | null;
}

export type AttributionAuditStatus =
  | "auto_merged"
  | "fixed_source_applied"
  | "phrase_only_applied"
  | "pending_review"
  | "approved"
  | "rejected"
  | "no_rd_match";

export type AttributionAuditDirection = "wa_to_rd" | "rd_to_wa" | "fixed_rule" | "backfill";

export interface AttributionCandidateCapture {
  id?: string;
  rdCaptureId?: string;
  captureId?: string;
  flowId?: string | null;
  flowName?: string | null;
  contactId?: string | null;
  dealId?: string | null;
  leadName?: string | null;
  phone?: string | null;
  email?: string | null;
  ddd?: string | null;
  campaign?: string | null;
  source?: string | null;
  utmCampaign?: string | null;
  utmSource?: string | null;
  conversionOccurredAt?: string | null;
  deltaSeconds?: number | null;
  nameSimilarity?: number | null;
  score?: number | null;
  confidence?: number | null;
  [key: string]: unknown;
}

export interface AttributionAuditItemDto {
  id: string;
  tenantId: string;
  status: AttributionAuditStatus | string;
  direction: AttributionAuditDirection | string;
  confidenceScore: number | null;
  matchSignals: Record<string, unknown>;
  candidateCaptures: AttributionCandidateCapture[];
  ruleId: string | null;
  waCaptureId: string | null;
  rdCaptureId: string | null;
  conversationId: string | null;
  winnerContactId: string | null;
  loserContactId: string | null;
  winnerDealId: string | null;
  loserDealId: string | null;
  beforeSnapshot: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown> | null;
  appliedAttribution: Record<string, unknown> | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  updatedAt: string;
  // Campos enriquecidos pela API
  winnerDealTitle?: string | null;
  loserDealTitle?: string | null;
  winnerContactName?: string | null;
  winnerContactPhone?: string | null;
  loserContactName?: string | null;
  loserContactPhone?: string | null;
  rulePhrase?: string | null;
  rulePrimaryCampaign?: string | null;
  waRawText?: string | null;
  waPhone?: string | null;
  waDdd?: string | null;
  waPushName?: string | null;
  rdLeadName?: string | null;
  rdPhone?: string | null;
  rdFlowName?: string | null;
}

export interface AttributionAuditListResponse {
  items: AttributionAuditItemDto[];
  total: number;
}

export type CwrClassificationAuditStatus =
  "applied" | "pending_review" | "approved" | "rejected" | "skipped_locked" | "unchanged";

export type CwrClassificationTriggerType =
  | "hitl_auto"
  | "sdr_edit"
  | "value_changed"
  | "products_changed"
  | "owner_changed"
  | "deal_won"
  | "backfill"
  | "manual_override"
  | "manual_reeval";

export interface CwrClassificationAuditItemDto {
  id: string;
  tenantId: string;
  dealId: string;
  conversationId: string | null;
  triggerType: CwrClassificationTriggerType | string;
  status: CwrClassificationAuditStatus | string;
  previousLine: string | null;
  newLine: string | null;
  previousMachine: string | null;
  newMachine: string | null;
  catalogMachineId: string | null;
  confidence: number | null;
  evidence: Record<string, unknown>;
  rationale: string | null;
  aiModel: string | null;
  aiTokensIn: number | null;
  aiTokensOut: number | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  updatedAt: string;
  // Campos enriquecidos pela API
  dealTitle?: string | null;
  pipelineName?: string | null;
  manualLocked?: boolean;
  lockReason?: string | null;
  lockedAt?: string | null;
  currentLine?: string | null;
  currentMachine?: string | null;
}

export interface CwrClassificationAuditListResponse {
  items: CwrClassificationAuditItemDto[];
  total: number;
}

export type BackfillJobType = "cwr_classification" | "rd_wa_attribution";
export type BackfillJobMode = "dry_run" | "apply";
export type BackfillJobStatus =
  "pending" | "running" | "ready_to_apply" | "paused" | "completed" | "failed" | "cancelled";

export interface BackfillFiltersDto {
  createdFrom?: string;
  createdTo?: string;
  statuses?: string[];
  excludeBlackNovemberBulk2211?: boolean;
  onlyEmpty?: boolean;
  limit?: number;
  pipelineId?: string;
}

export interface MarketingBackfillJobDto {
  id: string;
  tenantId: string;
  jobType: BackfillJobType;
  mode: BackfillJobMode;
  status: BackfillJobStatus;
  filters: BackfillFiltersDto;
  totalCandidates: number;
  processedCount: number;
  deterministicCount: number;
  aiCount: number;
  autoAppliedCount: number;
  reviewQueuedCount: number;
  skippedCount: number;
  errorCount: number;
  estimatedCostUsd: number;
  actualCostUsd: number;
  cursorDealId: string | null;
  lastError: string | null;
  createdBy: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MarketingBackfillJobItemDto {
  id: string;
  jobId: string;
  tenantId: string;
  dealId: string;
  conversationId: string | null;
  dealTitle: string | null;
  status: "preview" | "applied" | "pending_review" | "skipped" | "error" | string;
  method: string | null;
  confidence: number | null;
  beforeData: Record<string, unknown> | null;
  proposedData: Record<string, unknown> | null;
  rationale: string | null;
  requiresApproval: boolean;
  approved: boolean | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MarketingBackfillJobsListResponse {
  jobs: MarketingBackfillJobDto[];
}

export interface MarketingBackfillJobDetailResponse {
  job: MarketingBackfillJobDto | null;
  items: MarketingBackfillJobItemDto[];
  totalItems: number;
  statusCounts: Record<string, number>;
}

export interface NormalizedCwrDistribution {
  semi: number;
  personnalite: number;
  ambos: number;
  naoSeAplica: number;
  unclassified: number;
  total: number;
}

export const ESTIMATED_USD_TO_BRL = 5.8;

export function normalizeCwrDistribution(
  raw: Record<string, number> | null | undefined,
): NormalizedCwrDistribution {
  const out: NormalizedCwrDistribution = {
    semi: 0,
    personnalite: 0,
    ambos: 0,
    naoSeAplica: 0,
    unclassified: 0,
    total: 0,
  };
  if (!raw || typeof raw !== "object") return out;

  for (const [key, val] of Object.entries(raw)) {
    const count = Number(val) || 0;
    if (count <= 0) continue;
    const norm = key
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();

    if (norm === "total") continue;
    if (norm === "semi" || norm === "semi_industrial" || norm === "semi-industrial") {
      out.semi += count;
    } else if (norm === "personnalite" || norm === "personalite") {
      out.personnalite += count;
    } else if (norm === "ambos") {
      out.ambos += count;
    } else if (
      norm.includes("nao se aplica") ||
      norm.includes("indefinido") ||
      norm === "nao_se_aplica" ||
      norm === "naoseaplica"
    ) {
      out.naoSeAplica += count;
    } else if (
      norm === "unclassified" ||
      norm === "empty" ||
      norm === "sem_classificacao" ||
      norm === "sem classificacao" ||
      norm === "none" ||
      norm === "null"
    ) {
      out.unclassified += count;
    } else {
      out.unclassified += count;
    }
  }

  out.total = out.semi + out.personnalite + out.ambos + out.naoSeAplica + out.unclassified;
  return out;
}

export function formatDateTimeBr(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatUsd(usd: number | null | undefined): string {
  const n = Number(usd || 0);
  if (!Number.isFinite(n)) return "$0.00";
  if (n > 0 && n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function formatBrlFromUsd(usd: number | null | undefined): string {
  const n = Number(usd || 0) * ESTIMATED_USD_TO_BRL;
  if (!Number.isFinite(n)) return "R$ 0,00";
  return n.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: n > 0 && n < 0.1 ? 4 : 2,
  });
}

export function formatConfidencePct(confidence: number | null | undefined): string {
  if (confidence === null || confidence === undefined || !Number.isFinite(confidence)) {
    return "—";
  }
  const pct = confidence <= 1 ? confidence * 100 : confidence;
  return `${Math.round(pct)}%`;
}

export function isVertexMethod(
  method?: string | null,
  aiModel?: string | null,
  evidence?: Record<string, unknown> | null,
): boolean {
  if (method === "vertex_ai") return true;
  if (aiModel && aiModel.trim().length > 0) return true;
  const evMethod = typeof evidence?.method === "string" ? evidence.method : "";
  return evMethod === "vertex_ai";
}

export function formatCwrTriggerLabel(trigger: string): string {
  switch (trigger) {
    case "hitl_auto":
      return "HITL (Automático)";
    case "sdr_edit":
      return "Edição SDR (HITL)";
    case "value_changed":
      return "Alteração de Valor";
    case "products_changed":
      return "Alteração de Produtos";
    case "owner_changed":
      return "Troca de Responsável";
    case "deal_won":
      return "Negociação Vendida";
    case "backfill":
      return "Backfill Histórico";
    case "manual_override":
      return "Override Manual";
    case "manual_reeval":
      return "Reavaliação Manual";
    default:
      return trigger || "—";
  }
}

export function formatAttributionStatusMeta(status: string): {
  label: string;
  className: string;
} {
  switch (status) {
    case "auto_merged":
      return {
        label: "Auto-Merge",
        className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
      };
    case "fixed_source_applied":
      return {
        label: "Fonte Fixa",
        className: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
      };
    case "phrase_only_applied":
      return {
        label: "Só Frase",
        className: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
      };
    case "pending_review":
      return {
        label: "Pendente Revisão",
        className: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35",
      };
    case "approved":
      return {
        label: "Aprovado",
        className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
      };
    case "rejected":
      return {
        label: "Rejeitado",
        className: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
      };
    case "no_rd_match":
      return {
        label: "Sem Match RD",
        className: "bg-muted text-muted-foreground border-border",
      };
    default:
      return {
        label: status || "—",
        className: "bg-muted text-muted-foreground border-border",
      };
  }
}

export function formatAttributionDirectionLabel(direction: string): string {
  switch (direction) {
    case "wa_to_rd":
      return "WA → RD";
    case "rd_to_wa":
      return "RD Atrasado → WA";
    case "fixed_rule":
      return "Regra Fixa";
    case "backfill":
      return "Backfill";
    default:
      return direction || "—";
  }
}

export function formatCwrStatusMeta(status: string): {
  label: string;
  className: string;
} {
  switch (status) {
    case "applied":
      return {
        label: "Aplicado",
        className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
      };
    case "approved":
      return {
        label: "Aprovado",
        className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
      };
    case "pending_review":
      return {
        label: "Pendente Revisão",
        className: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35",
      };
    case "rejected":
      return {
        label: "Rejeitado",
        className: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
      };
    case "skipped_locked":
      return {
        label: "Travado (Ignorado)",
        className: "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30",
      };
    case "unchanged":
      return {
        label: "Sem Alteração",
        className: "bg-muted text-muted-foreground border-border",
      };
    default:
      return {
        label: status || "—",
        className: "bg-muted text-muted-foreground border-border",
      };
  }
}

export function formatCwrLineBadgeClass(line: string | null | undefined): string {
  const norm = String(line || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (norm === "personnalite" || norm === "personalite") {
    return "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30";
  }
  if (norm === "semi") {
    return "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30";
  }
  if (norm === "ambos") {
    return "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30";
  }
  if (norm.includes("nao se aplica") || norm.includes("indefinido")) {
    return "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30";
  }
  return "bg-muted text-muted-foreground border-border";
}
