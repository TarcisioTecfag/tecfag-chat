export const CWR_LINE_OPTIONS = [
  "Semi",
  "Personnalité",
  "Ambos",
  "Não se aplica / Indefinido",
] as const;

export type CwrMachineLineLabel = (typeof CWR_LINE_OPTIONS)[number];

export type MarketingAuditSubtabId =
  "overview" | "attribution" | "classification" | "sanitation" | "backfill" | "settings";

export interface WalletSanitationItemDto {
  dealId: string;
  title: string;
  status: string;
  value: number | null;
  operatorId: string;
  operatorName: string;
  walletSector: string;
  walletSectorLabel: string;
  expectedSector: string;
  expectedSectorLabel: string;
  pipelineId: string;
  pipelineName: string;
  stageName: string;
  sectorCurrent: string | null;
  classifiedLine: string | null;
  machineOfInterest: string | null;
  mismatchReason: string;
  createdAt: string;
  updatedAt: string;
  dealUrl: string;
}

export interface WalletSanitationOperatorSummaryDto {
  operatorId: string;
  operatorName: string;
  walletSector: string;
  walletSectorLabel: string;
  totalDeals: number;
  misalignedTotal: number;
  misalignedOpen: number;
  misalignedLost: number;
  misalignedWon: number;
  misalignedPaused: number;
  misalignedPct: number;
  breakdownByExpectedSector: Array<{
    expectedSector: string;
    expectedSectorLabel: string;
    count: number;
    openCount: number;
  }>;
}

export interface WalletSanitationQueueDto {
  tenantId: string;
  generatedAt: string;
  readOnlyPolicyNotice: string;
  summary: {
    totalDealsAnalyzed: number;
    totalMisaligned: number;
    misalignedOpen: number;
    misalignedLost: number;
    misalignedWon: number;
    misalignedPaused: number;
    affectedOperatorsCount: number;
  };
  byOperator: WalletSanitationOperatorSummaryDto[];
  matrix: Array<{
    walletSector: string;
    walletSectorLabel: string;
    expectedSector: string;
    expectedSectorLabel: string;
    count: number;
    openCount: number;
  }>;
  totalFilteredItems: number;
  items: WalletSanitationItemDto[];
}

export interface OperatorClassificationCoverageDto {
  operatorId: string | null;
  operatorName: string;
  walletSectorLabel: string;
  totalDeals: number;
  classifiedDeals: number;
  unclassifiedDeals: number;
  coveragePct: number;
  openTotalDeals: number;
  openClassifiedDeals: number;
  openUnclassifiedDeals: number;
  openCoveragePct: number;
  byLine: {
    semi: number;
    personnalite: number;
    ambos: number;
    indefinido: number;
  };
}

export interface ClassificationCoverageResponseDto {
  tenantId: string;
  generatedAt: string;
  scope: "all" | "commercial";
  summary: {
    totalDeals: number;
    classifiedDeals: number;
    unclassifiedDeals: number;
    coveragePct: number;
    openTotalDeals: number;
    openClassifiedDeals: number;
    openUnclassifiedDeals: number;
    openCoveragePct: number;
    byLine: {
      semi: number;
      personnalite: number;
      ambos: number;
      indefinido: number;
    };
  };
  byOperator: OperatorClassificationCoverageDto[];
}

export type MarketingAuditSettingsSectionId =
  "general" | "attribution_depara" | "cwr_triggers" | "integrations";

export const NO_SPIN_NUMBER_CLASS =
  "[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none";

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
  ruleType?: string | null;
  rulePrimaryCampaign?: string | null;
  ruleSecondaryCampaign?: string | null;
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

export type InspectChecklistState = "ok" | "warn" | "miss" | "info";

export interface InspectChecklistItemDto {
  label: string;
  detail: string;
  state: InspectChecklistState;
}

export interface InspectExplanationDto {
  headline: string;
  summary: string;
  nextStepHint: string;
  reasonCode: string | null;
  checklist: InspectChecklistItemDto[];
}

export interface InspectDealSummaryDto {
  id: string;
  title: string;
  status: string;
  pipelineId: string | null;
  pipelineName: string | null;
  stageId: string | null;
  stageName: string | null;
  operatorId: string | null;
  operatorName: string | null;
  value: number;
  source: string | null;
  campaign: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  landingPage: string | null;
  entryChannel: string | null;
  createdAt: string;
  updatedAt: string;
  isArchived: boolean;
  pausedReason: string | null;
}

export interface InspectMessageItemDto {
  id: string;
  senderType: string;
  senderName: string;
  content: string;
  isInternalNote: boolean;
  sentAt: string;
  provider: string | null;
  isCapturedPhrase: boolean;
}

export interface InspectRdCandidateItemDto {
  rdCaptureId: string;
  flowId: string;
  flowName: string | null;
  leadName: string | null;
  phone: string | null;
  ddd: string | null;
  email: string | null;
  source: string | null;
  campaign: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  landingPage: string | null;
  conversionOccurredAt: string;
  deltaSeconds: number | null;
  nameSimilarity: number | null;
  withinStrictWindow: boolean;
  sameDdd: boolean;
  sameContact: boolean;
  matchStatus: string;
  contactId: string | null;
  deal: InspectDealSummaryDto | null;
}

export interface AttributionInspectResponseDto {
  type: "attribution";
  audit: {
    id: string;
    status: string;
    direction: string;
    confidenceScore: number | null;
    conversationId: string | null;
    winnerContactId: string | null;
    loserContactId: string | null;
    winnerDealId: string | null;
    loserDealId: string | null;
    waCaptureId: string | null;
    rdCaptureId: string | null;
    reviewedByName: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
    createdAt: string;
    updatedAt: string;
  };
  rule: {
    id: string;
    phrase: string;
    ruleType: string;
    primaryCampaign: string;
    secondaryCampaign: string | null;
    fixedSource: string | null;
    ambiguousRequiresReview: boolean;
    rdFlowIds: string[];
  } | null;
  explanation: InspectExplanationDto;
  whatsappContext: {
    contact: {
      id: string;
      name: string;
      phone: string | null;
      email: string | null;
      secondaryPhones: Array<{ phone: string; label: string | null; type: string }>;
      firstSource: string | null;
      firstCampaign: string | null;
      utmSource: string | null;
      utmMedium: string | null;
      utmCampaign: string | null;
      utmContent: string | null;
      utmTerm: string | null;
    } | null;
    capture: {
      id: string;
      rawText: string;
      phone: string | null;
      ddd: string | null;
      pushName: string | null;
      messageOccurredAt: string;
      messageId: string | null;
    } | null;
    deal: InspectDealSummaryDto | null;
    messages: InspectMessageItemDto[];
  };
  rdContext: {
    capture: {
      id: string;
      flowId: string;
      flowName: string | null;
      leadName: string | null;
      phone: string | null;
      ddd: string | null;
      email: string | null;
      conversionOccurredAt: string;
      webhookReceivedAt: string;
      conversionTimestampSource: string;
      deltaSeconds: number | null;
      nameSimilarity: number | null;
      source: string | null;
      campaign: string | null;
      utmSource: string | null;
      utmMedium: string | null;
      utmCampaign: string | null;
      utmContent: string | null;
      utmTerm: string | null;
      landingPage: string | null;
      matchStatus: string;
    } | null;
    loserContact: {
      id: string;
      name: string;
      phone: string | null;
      email: string | null;
    } | null;
    deal: InspectDealSummaryDto | null;
    appliedAttribution: {
      source: string | null;
      campaign: string | null;
      utmSource: string | null;
      utmMedium: string | null;
      utmCampaign: string | null;
      utmContent: string | null;
      utmTerm: string | null;
      landingPage: string | null;
      entryChannel: string | null;
    };
  };
  candidates: InspectRdCandidateItemDto[];
  windowConfig: {
    beforeSeconds: number;
    afterSeconds: number;
    nearbySearchHours: number;
  };
}

export interface ClassificationInspectResponseDto {
  type: "classification";
  audit: {
    id: string;
    dealId: string;
    conversationId: string | null;
    triggerType: string;
    status: string;
    previousLine: string | null;
    newLine: string | null;
    previousMachine: string | null;
    newMachine: string | null;
    catalogMachineId: string | null;
    confidence: number | null;
    rationale: string | null;
    method: string;
    aiModel: string | null;
    aiTokensIn: number | null;
    aiTokensOut: number | null;
    reviewedByName: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
    createdAt: string;
  };
  explanation: InspectExplanationDto;
  deal:
    | (InspectDealSummaryDto & {
        currentLine: string | null;
        currentMachine: string | null;
        manualLocked: boolean;
        lockReason: string | null;
        products: Array<{
          id: string;
          name: string;
          quantity: number;
          unitPrice: number;
          totalPrice: number;
        }>;
      })
    | null;
  messages: InspectMessageItemDto[];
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
      return "Triagem (Automático)";
    case "sdr_edit":
      return "Ajuste na Aprovação";
    case "value_changed":
      return "Valor Alterado";
    case "products_changed":
      return "Produtos Alterados";
    case "owner_changed":
      return "Responsável Alterado";
    case "deal_won":
      return "Negociação Vendida";
    case "backfill":
      return "Preenchimento do Passado";
    case "manual_override":
      return "Ajuste Manual";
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
        label: "Unificado (Auto)",
        className: "bg-primary/12 text-primary border-primary/25",
      };
    case "fixed_source_applied":
      return {
        label: "Fonte Fixa",
        className: "bg-foreground/8 text-foreground border-border",
      };
    case "phrase_only_applied":
      return {
        label: "Campanha da Frase",
        className: "bg-muted text-foreground border-border",
      };
    case "pending_review":
      return {
        label: "Aguardando Revisão",
        className: "bg-warning/15 text-warning border-warning/35",
      };
    case "approved":
      return {
        label: "Aprovado",
        className: "bg-primary/12 text-primary border-primary/25",
      };
    case "rejected":
      return {
        label: "Descartado",
        className: "bg-destructive/12 text-destructive border-destructive/30",
      };
    case "no_rd_match":
      return {
        label: "Sem Match RD",
        className: "bg-muted/60 text-muted-foreground border-border",
      };
    default:
      return {
        label: status || "—",
        className: "bg-muted/60 text-muted-foreground border-border",
      };
  }
}

export function formatAttributionDirectionLabel(direction: string): string {
  switch (direction) {
    case "wa_to_rd":
      return "WhatsApp → RD";
    case "rd_to_wa":
      return "RD Atrasado → WhatsApp";
    case "fixed_rule":
      return "Regra Fixa";
    case "backfill":
      return "Retroativo";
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
        className: "bg-primary/12 text-primary border-primary/25",
      };
    case "approved":
      return {
        label: "Aprovado",
        className: "bg-primary/12 text-primary border-primary/25",
      };
    case "pending_review":
      return {
        label: "Aguardando Revisão",
        className: "bg-warning/15 text-warning border-warning/35",
      };
    case "rejected":
      return {
        label: "Rejeitado",
        className: "bg-destructive/12 text-destructive border-destructive/30",
      };
    case "skipped_locked":
      return {
        label: "Travado (Mantido)",
        className: "bg-muted text-muted-foreground border-border",
      };
    case "unchanged":
      return {
        label: "Sem Alteração",
        className: "bg-muted/60 text-muted-foreground border-border",
      };
    default:
      return {
        label: status || "—",
        className: "bg-muted/60 text-muted-foreground border-border",
      };
  }
}

export function formatCwrLineBadgeClass(line: string | null | undefined): string {
  const norm = String(line || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (norm === "personnalite" || norm === "personalite") {
    return "bg-primary/12 text-primary border-primary/25";
  }
  if (norm === "semi") {
    return "bg-foreground/8 text-foreground border-border";
  }
  if (norm === "ambos") {
    return "bg-primary/8 text-foreground border-primary/35";
  }
  if (norm.includes("nao se aplica") || norm.includes("indefinido")) {
    return "bg-muted/70 text-muted-foreground border-border";
  }
  return "bg-muted/60 text-muted-foreground border-border";
}
