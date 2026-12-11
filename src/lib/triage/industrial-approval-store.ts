import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  agentConfigs,
  agentFlowStates,
  contacts,
  conversations,
  crmConversationDeals,
  crmDealEvents,
  crmDeals,
  crmPipelines,
  crmStages,
  marketingCwrClassificationAudits,
  marketingDealClassificationState,
  messages,
  operators,
  sectors,
} from "../../db/schema";
import { getAiPersona } from "../ai-persona";
import { setAttendanceActor } from "../attendance-events";
import { SessionManager } from "../baileys/session-manager";
import { sendPushToOperator } from "../push-notifications";
import { notifyOperatorLeadTransferred } from "../valentina/operator-notifications";
import { resolveConfiguredWhatsappProvider, sendSdrChannelText } from "../valentina/sdr-channel-sender";
import { SdrDebouncer } from "../valentina/sdr-debouncer";
import { getBrtTodayYmd, isOperatorOnLeaveToday } from "../valentina/rodizio-types";
import { isSiteConversationId } from "../livechat/site-channel-policy";
import { getMetaServiceWindow } from "../whatsapp/meta-policy";
import { ensureCwrDealOnContacting, moveDealOnSdrApproval } from "./industrial-cwr-crm";
import { resolveServiceDealInitializationInTx } from "../crm/service-deal-initializer";
import { resolveEffectiveCatalogLine, type MachineDecision } from "./industrial-decisor";
import { industrialHandoffMessage } from "./industrial-handoff";
import { archiveDuplicateInProgressWhatsappFlowsForContact } from "./industrial-handoff-store";
import {
  assessIndustrialReadiness,
  INDUSTRIAL_POLICY_VERSION,
  INDUSTRIAL_REVIEW_FUNNEL,
  isEligibleIndustrialOperator,
  normalizeIndustrialFunnel,
  normalizeTriageText,
  type CollectedFields,
  type IndustrialRoute,
} from "./industrial-policy";
import {
  lockIndustrialRodizio,
  writeIndustrialRodizio,
  type IndustrialDatabase,
  type IndustrialTransaction,
  type RodizioConfig,
} from "./industrial-rodizio-store";
import {
  DESTINATION_KEYS,
  INDUSTRIAL_DESTINATIONS,
  industrialDestinationKey,
  resolveIndustrialDestination,
  type IndustrialDestinationKey,
} from "./industrial-settings";
import { readIndustrialSettings } from "./industrial-settings-store";
import { enrichCatalogEntriesWithCrmProducts } from "./industrial-catalog-enrichment";
import { getDefaultIndustrialCatalog } from "./tecfag-default-catalog";
import { deterministicIndustrialHandoffConfirmMessageId } from "./industrial-silence-policy";
import {
  buildFallbackIndustrialBusinessHoursClosing,
  type IndustrialBusinessHoursEvaluation,
} from "./industrial-business-hours";
import { loadIndustrialBusinessHoursForTenant } from "./industrial-business-hours-store";
import { composeIndustrialTransferNoticeWithGemini } from "./industrial-reply-rewriter";
import { appendIndustrialJournal } from "./industrial-triage-journal-store";
import { isSdrAnalysisFlowOperator } from "./sdr-disabled-routing";
import {
  handoffConversationAcrossChannels,
  listDedicatedConnectionsByOperator,
  resolveOperatorDedicatedConnection,
  type DedicatedConnectionInfo,
} from "../whatsapp/dedicated-routing";
import {
  isCommercialClassificationPipeline,
  normalizeCwrLineLabel,
  resolveCwrCustomFieldRefs,
  writeDealCwrClassification,
  type CwrMachineLineLabel,
} from "../marketing/cwr-custom-fields";
import { getMarketingAuditSettings } from "../marketing/marketing-audit-settings";
import {
  loadTenantIndustrialCatalog,
  matchMachineAgainstIndustrialCatalog,
} from "../marketing/cwr-classification-reeval";
import {
  classifyOperatorCommercialScope,
  evaluateAutomaticAllocationCoherence,
  evaluateIndustrialApprovalGovernance,
  resolveDestinationKeyFromCommercialLine,
  validateApprovalDivergenceReason,
} from "./industrial-approval-governance";

export class IndustrialApprovalError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
  }
}

export interface ApprovalActor {
  id: string | null;
  name: string;
  role: string;
  canAccessSdr: boolean;
}

export interface PendingApprovalSuggestion {
  version: 1;
  cycle: string;
  preparedAt: string;
  subflow: string | null;
  targetFunnel: string | null;
  destinationKey: IndustrialDestinationKey | null;
  suggestedSectorId: string | null;
  suggestedSectorName: string | null;
  suggestedOperatorId: string | null;
  suggestedOperatorName: string | null;
  suggestedOperatorIsAbsent: boolean;
  suggestedBySectorFallback?: boolean;
  operatorSelectionBasis?:
    | "direct_request"
    | "rodizio_sector"
    | "rodizio_funnel"
    | "sector_fallback"
    | "none";
  suggestedPipelineId: string | null;
  suggestedPipelineName: string | null;
  suggestedStageId: string | null;
  suggestedStageName: string | null;
  reason: string | null;
  needsReview: boolean;
  partialAbandonment?: boolean;
  whatsappFallbackReason?: string | null;
  highCapitalSocialAlert?: boolean;
  capitalSocial?: number | null;
  modelSelectionPending?: boolean;
  machineDecisionReason?: string | null;
  machineDecisionStatus?: "confirmed" | "review" | "not_offered" | null;
  machineDecisionMethod?: string | null;
  lineCorrectedFromCatalog?: boolean;
  allocationCoherenceChecked?: boolean;
  allocationCoherenceAdjustedReason?: string | null;
  suggestedSemiPersonnalite?: CwrMachineLineLabel | null;
  originalSuggestedSemiPersonnalite?: CwrMachineLineLabel | null;
  suggestedMachineOfInterest?: string | null;
  suggestedCatalogMachineId?: string | null;
  classificationConfidence?: number | null;
  classificationMethod?: string | null;
  dealId: string | null;
  clientName: string;
  companyName: string;
}

function assertApprovalPermission(actor: ApprovalActor) {
  if (actor.role !== "admin" && !actor.canAccessSdr) {
    throw new IndustrialApprovalError(
      403,
      "Permissão insuficiente. Apenas operadores com acesso à tela SDR ou administradores podem aprovar triagens.",
    );
  }
}

const RODIZIO_SKIP_WINDOW_MS = 24 * 60 * 60 * 1000;
const RODIZIO_SKIP_WEEKEND_WINDOW_MS = 72 * 60 * 60 * 1000;
const RODIZIO_SKIP_RETENTION_MS = 72 * 60 * 60 * 1000;
const RODIZIO_PENDING_FAIRNESS_WAVE_SIZE = 2;

/**
 * Resolve a janela efetiva de validade de `recentSkippedAt`:
 * - Dias úteis normais (terça a sexta): 24h.
 * - Fim de semana e segunda-feira (sábado, domingo ou segunda antes das 18h BRT): 72h,
 *   evitando que skips registrados na sexta-feira expirem antes da aprovação de segunda de manhã (W10.9).
 */
export function resolveEffectiveRodizioSkipWindowMs(nowMs: number = Date.now()): number {
  const brtDate = new Date(nowMs - 3 * 60 * 60 * 1000);
  const brtDay = brtDate.getUTCDay(); // 0=Dom, 1=Seg, 6=Sáb
  const brtHour = brtDate.getUTCHours();
  if (brtDay === 6 || brtDay === 0 || (brtDay === 1 && brtHour < 18)) {
    return RODIZIO_SKIP_WEEKEND_WINDOW_MS;
  }
  return RODIZIO_SKIP_WINDOW_MS;
}

export function countRecentRodizioSkips(
  recentSkippedAt: readonly string[] | null | undefined,
  nowMs: number = Date.now(),
): number {
  if (!Array.isArray(recentSkippedAt) || recentSkippedAt.length === 0) return 0;
  const windowMs = resolveEffectiveRodizioSkipWindowMs(nowMs);
  let count = 0;
  for (const raw of recentSkippedAt) {
    const ms = new Date(raw).getTime();
    if (Number.isFinite(ms) && nowMs - ms <= windowMs && nowMs - ms >= -60_000) {
      count += 1;
    }
  }
  return count;
}

/**
 * W11.4 (caso Denise Gomes 20/31 vs Victor Goes 0/31):
 * Conta quantos leads o operador recebeu efetivamente na janela ativa do rodízio (24h em dias úteis /
 * 72h no fim de semana e segunda até 18h BRT), permitindo que a onda justa (`cycleWave`) gire entre
 * todos os vendedores elegíveis mesmo quando há abismo acumulado histórico de semanas anteriores.
 */
export function countRecentRodizioLeads(
  recentLeads: ReadonlyArray<{ receivedAt?: string | null }> | null | undefined,
  nowMs: number = Date.now(),
): number {
  if (!Array.isArray(recentLeads) || recentLeads.length === 0) return 0;
  const windowMs = resolveEffectiveRodizioSkipWindowMs(nowMs);
  let count = 0;
  for (const lead of recentLeads) {
    const ms = lead?.receivedAt ? new Date(lead.receivedAt).getTime() : NaN;
    if (Number.isFinite(ms) && nowMs - ms <= windowMs && nowMs - ms >= -60_000) {
      count += 1;
    }
  }
  return count;
}

/**
 * Guarda de janela de serviço 24h da Meta antes do envio de `hconf-*` pós-aprovação (W10.10):
 * quando a aprovação ocorre >24h após a última mensagem do cliente na Meta (ex.: leads do fim
 * de semana aprovados na segunda de manhã), o envio de texto livre falharia na Meta.
 */
export function shouldSkipApprovalConfirmationForMetaWindow(params: {
  isSiteConversation: boolean;
  activeProvider: string | null;
  metaWindowOpen: boolean;
}): boolean {
  return !params.isSiteConversation && params.activeProvider === "meta" && !params.metaWindowOpen;
}

function resolveLastRodizioTouchMs(op: {
  recentLeads?: ReadonlyArray<{ receivedAt?: string | null }>;
  recentSkippedAt?: readonly string[] | null;
}): number {
  let latest = 0;
  if (Array.isArray(op.recentLeads)) {
    for (const lead of op.recentLeads) {
      const ms = lead?.receivedAt ? new Date(lead.receivedAt).getTime() : NaN;
      if (Number.isFinite(ms) && ms > latest) latest = ms;
    }
  }
  if (Array.isArray(op.recentSkippedAt)) {
    for (const raw of op.recentSkippedAt) {
      const ms = raw ? new Date(raw).getTime() : NaN;
      if (Number.isFinite(ms) && ms > latest) latest = ms;
    }
  }
  return latest;
}

/**
 * Ordena candidatos elegíveis do rodízio considerando:
 * 1) onda justa do ciclo ativo (`Math.floor((recentLeads + pending + skips) / 2)` — impede concentração
 *    extrema tanto em filas acumuladas fora de expediente quanto em aprovações sequenciais ao longo do dia
 *    quando um vendedor tem abismo histórico no acumulado global como Denise 20/31 vs Victor Goes 0/31,
 *    preservando catch-up de até 2 leads por onda — W10.9 + W11.4),
 * 2) saldo real (`leadsReceivedCount - compensation`) + carga virtual pendente + skips recentes,
 * 3) desempate justo LRU (`lastTouchMs` mais antigo primeiro) antes do fallback determinístico por `id`.
 */
export function sortIndustrialRodizioCandidatesWithPendingLoad<
  T extends {
    id: string;
    leadsReceivedCount?: number;
    compensation?: number;
    recentLeads?: ReadonlyArray<{ receivedAt?: string | null }>;
    recentSkippedAt?: readonly string[] | null;
  },
>(
  candidates: readonly T[],
  pendingCountByOperatorId: ReadonlyMap<string, number>,
  nowMs: number = Date.now(),
): T[] {
  return [...candidates].sort((a, b) => {
    const aReal = (a.leadsReceivedCount || 0) - (a.compensation || 0);
    const bReal = (b.leadsReceivedCount || 0) - (b.compensation || 0);
    const aPending = pendingCountByOperatorId.get(a.id) || 0;
    const bPending = pendingCountByOperatorId.get(b.id) || 0;
    const aSkips = countRecentRodizioSkips(a.recentSkippedAt, nowMs);
    const bSkips = countRecentRodizioSkips(b.recentSkippedAt, nowMs);
    const aRecentLeads = countRecentRodizioLeads(a.recentLeads, nowMs);
    const bRecentLeads = countRecentRodizioLeads(b.recentLeads, nowMs);
    const aCycleWave = Math.floor(
      (aRecentLeads + aPending + aSkips) / RODIZIO_PENDING_FAIRNESS_WAVE_SIZE,
    );
    const bCycleWave = Math.floor(
      (bRecentLeads + bPending + bSkips) / RODIZIO_PENDING_FAIRNESS_WAVE_SIZE,
    );
    const aVirtual = aReal + aPending + aSkips;
    const bVirtual = bReal + bPending + bSkips;
    return (
      aCycleWave - bCycleWave ||
      aVirtual - bVirtual ||
      aPending - bPending ||
      aSkips - bSkips ||
      aReal - bReal ||
      (a.leadsReceivedCount || 0) - (b.leadsReceivedCount || 0) ||
      resolveLastRodizioTouchMs(a) - resolveLastRodizioTouchMs(b) ||
      a.id.localeCompare(b.id)
    );
  });
}

const HARD_REVIEW_MACHINE_REASONS = new Set([
  "resale_or_tender",
  "ambiguous_line_conflict",
  "category_conflict",
]);

/**
 * Promove leads comerciais com todos os 5 dados obrigatórios preenchidos e linha comercial
 * já determinada (`Semi` → `Máquinas`, `Personnalité` → `Personnalité`) na tela de Aprovação SDR,
 * evitando contradição de exibir `SEMI - PERSONNALITÉ` preenchido com destino `Análise e revisão humana`
 * (casos Paulo Ricardo Ramos, Beto Montenegro, Cleider e Kiria).
 * Preserva 100% dos bloqueios reais de revisão: `not_offered`, `resale_or_tender`,
 * `ambiguous_line_conflict`, `category_conflict`, abandono parcial e campos faltantes.
 */
const COMMERCIAL_RODIZIO_FUNNELS_NORM = new Set(["maquinas", "personnalite"]);
const SDR_REVIEW_FUNNELS_NORM = new Set(["sdr", "analise e revisao humana", "outros"]);

/**
 * Determina se o operador pré-sugerido pelo rodízio deve receber um registro em `recentSkippedAt`
 * na aprovação humana para girar a pré-sugestão nas próximas triagens:
 * 1) Override de operador dentro do mesmo funil (ex.: Denise -> Evelyn em Máquinas);
 * 2) Lead comercial (Máquinas / Personnalité) pré-sugerido a um vendedor mas puxado pela SDR
 *    para `Sdr` / `Análise e revisão humana` (evita travar a pré-sugestão 3/3 no mesmo vendedor,
 *    como Jhordan Rueda em Personnalité, sem alterar `leadsReceivedCount` real).
 */
export function resolveSkippedRodizioOperatorId(params: {
  suggestedOperatorId?: string | null;
  approvedOperatorId: string;
  suggestedFunnel?: string | null;
  approvedFunnel?: string | null;
}): string | null {
  const sugOp = params.suggestedOperatorId?.trim() || "";
  if (!sugOp || sugOp === params.approvedOperatorId) return null;
  const sugFunnelNorm = params.suggestedFunnel
    ? normalizeTriageText(normalizeIndustrialFunnel(params.suggestedFunnel))
    : "";
  const aprFunnelNorm = params.approvedFunnel
    ? normalizeTriageText(normalizeIndustrialFunnel(params.approvedFunnel))
    : "";
  if (!sugFunnelNorm || !aprFunnelNorm) return null;
  if (sugFunnelNorm === aprFunnelNorm) return sugOp;
  if (
    COMMERCIAL_RODIZIO_FUNNELS_NORM.has(sugFunnelNorm) &&
    SDR_REVIEW_FUNNELS_NORM.has(aprFunnelNorm)
  ) {
    return sugOp;
  }
  return null;
}

export function resolveCommercialLinePromotionForApproval(params: {
  isCommercial: boolean;
  validCatalogDecision: boolean;
  route: IndustrialRoute;
  readinessMissingCount: number;
  machineDecision?: MachineDecision;
  hitlClassification?: { line: CwrMachineLineLabel | null; method: string } | null;
}): {
  promotedLine: "SEMI-INDUSTRIAL" | "PERSONNALITE" | null;
  effectiveRoute: IndustrialRoute;
  modelSelectionPending: boolean;
} {
  const { isCommercial, validCatalogDecision, route, readinessMissingCount, machineDecision, hitlClassification } =
    params;

  if (
    !isCommercial ||
    validCatalogDecision ||
    route.reason === "direct_operator_requested" ||
    route.reason === "specialist_review" ||
    route.reason === "site_partial_abandonment" ||
    readinessMissingCount > 0 ||
    machineDecision?.status === "not_offered" ||
    HARD_REVIEW_MACHINE_REASONS.has(String(machineDecision?.reason || ""))
  ) {
    return { promotedLine: null, effectiveRoute: route, modelSelectionPending: false };
  }

  let promotedLine: "SEMI-INDUSTRIAL" | "PERSONNALITE" | null = null;
  if (machineDecision?.line === "PERSONNALITE" || machineDecision?.line === "SEMI-INDUSTRIAL") {
    promotedLine = machineDecision.line;
  } else if (hitlClassification?.line === "Personnalité" && hitlClassification.method !== "none") {
    promotedLine = "PERSONNALITE";
  } else if (hitlClassification?.line === "Semi" && hitlClassification.method !== "none") {
    promotedLine = "SEMI-INDUSTRIAL";
  } else if (hitlClassification?.line === "Ambos" && hitlClassification.method !== "none") {
    // Decisão do Vini (R1/R3): linha "Ambos" vai para Personnalité quando a prioridade/ênfase da conversa foi Personnalité.
    const preferPersonnalite =
      route.subflow === "PERSONNALITE" ||
      normalizeTriageText(route.targetFunnel || "").includes("personnalite") ||
      normalizeTriageText(route.targetFunnel || "").includes("personalite");
    promotedLine = preferPersonnalite ? "PERSONNALITE" : "SEMI-INDUSTRIAL";
  }

  if (!promotedLine) {
    return { promotedLine: null, effectiveRoute: route, modelSelectionPending: false };
  }

  const nextSubflow = promotedLine === "PERSONNALITE" ? "PERSONNALITE" : "MAQUINAS";
  const nextFunnel = promotedLine === "PERSONNALITE" ? "Personnalité" : "Máquinas";
  return {
    promotedLine,
    effectiveRoute: {
      ...route,
      subflow: nextSubflow,
      funnelStage: promotedLine === "PERSONNALITE" ? "personnalite" : "maquinas",
      targetFunnel: nextFunnel,
      funnel: nextFunnel,
      needsReview: false,
    },
    modelSelectionPending: true,
  };
}

/**
 * Calcula a sugestão completa do Fagner (Setor + Operador do Rodízio + Funil/Etapa CRM)
 * em modo SOMENTE LEITURA (sem consumir slot do rodízio, sem transferir e sem mover o card).
 */
export async function computePendingApprovalSuggestion(
  tx: IndustrialDatabase | IndustrialTransaction,
  params: {
    tenantId: string;
    conversationId: string;
    cycle: string;
    route: IndustrialRoute;
    data: CollectedFields;
    clientName: string;
    companyName: string;
    machineDecision?: MachineDecision;
    dealId?: string | null;
    hitlClassification?: {
      line: CwrMachineLineLabel | null;
      machineOfInterest: string | null;
      catalogMachineId: string | null;
      confidence: number;
      method: string;
    } | null;
  },
): Promise<PendingApprovalSuggestion> {
  const { tenantId, conversationId, cycle, route, data } = params;

  const [
    settingsState,
    rodizioRow,
    tenantSectors,
    tenantOperators,
    tenantPipelines,
    tenantStages,
  ] = await Promise.all([
    readIndustrialSettings(tx, tenantId).catch(() => ({
      row: undefined,
      revision: 0,
      settings: { version: 1 as const, catalog: [], blockedFamilies: [], destinations: {} },
      catalogFingerprint: "",
    })),
    tx
      .select()
      .from(agentConfigs)
      .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.agentType, "rodizio")))
      .limit(1)
      .then((rows) => rows[0] || null),
    tx
      .select({ id: sectors.id, name: sectors.name, operatorIds: sectors.operatorIds })
      .from(sectors)
      .where(eq(sectors.tenantId, tenantId))
      .orderBy(asc(sectors.name)),
    tx
      .select({ id: operators.id, name: operators.name, status: operators.status })
      .from(operators)
      .where(eq(operators.tenantId, tenantId))
      .orderBy(asc(operators.name)),
    tx
      .select({ id: crmPipelines.id, name: crmPipelines.name })
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId))
      .orderBy(asc(crmPipelines.orderIndex)),
    tx
      .select({
        id: crmStages.id,
        name: crmStages.name,
        pipelineId: crmStages.pipelineId,
        isWinStage: crmStages.isWinStage,
        isLossStage: crmStages.isLossStage,
      })
      .from(crmStages)
      .where(eq(crmStages.tenantId, tenantId))
      .orderBy(asc(crmStages.orderIndex)),
  ]);

  const effectiveCatalog = enrichCatalogEntriesWithCrmProducts(
    settingsState.settings.catalog,
    [],
    getDefaultIndustrialCatalog(),
  );
  let effectiveRoute: IndustrialRoute = route;
  let readiness = assessIndustrialReadiness(effectiveRoute, data);
  const machine = params.machineDecision;
  const isCommercial = ["MAQUINAS", "PERSONNALITE"].includes(effectiveRoute.subflow || "");
  const validSingleModelDecision =
    machine?.status === "confirmed" &&
    (machine.line === "SEMI-INDUSTRIAL" || machine.line === "PERSONNALITE") &&
    Number.isFinite(machine.confidence) &&
    machine.confidence >= 0.95 &&
    machine.confidence <= 1 &&
    Boolean(machine.machineId) &&
    effectiveCatalog.some(
      (entry) =>
        entry.active &&
        entry.id === machine.machineId &&
        resolveEffectiveCatalogLine(entry).line === machine.line,
    );
  const validLineGroupDecision =
    machine?.status === "confirmed" &&
    (machine.line === "SEMI-INDUSTRIAL" || machine.line === "PERSONNALITE") &&
    (machine.method === "vertex_catalog_line" || machine.method === "exact_catalog_line") &&
    Number.isFinite(machine.confidence) &&
    machine.confidence >= 0.85 &&
    machine.confidence <= 1 &&
    Array.isArray(machine.candidateMachineIds) &&
    machine.candidateMachineIds.length > 0 &&
    machine.candidateMachineIds.every((id) =>
      effectiveCatalog.some(
        (entry) =>
          entry.active &&
          entry.id === id &&
          resolveEffectiveCatalogLine(entry).line === machine.line,
      ),
    );
  const validCatalogDecision = validSingleModelDecision || validLineGroupDecision;

  const linePromotion = resolveCommercialLinePromotionForApproval({
    isCommercial,
    validCatalogDecision,
    route: effectiveRoute,
    readinessMissingCount: readiness.missing.length,
    machineDecision: machine,
    hitlClassification: params.hitlClassification || null,
  });

  if (linePromotion.promotedLine) {
    effectiveRoute = linePromotion.effectiveRoute;
    readiness = assessIndustrialReadiness(effectiveRoute, data);
  } else if (isCommercial && !validCatalogDecision && effectiveRoute.reason !== "direct_operator_requested") {
    readiness = { ...readiness, action: "review", createsDeal: false };
  }

  // R3 + N2 — O destino comercial sugerido nasce da linha (`SEMI - PERSONNALITÉ`),
  // e nenhuma alocação automática comercial pode sair incoerente com a linha do lead.
  let allocationCoherenceAdjustedReason: string | null = null;
  const effectiveCommercialLineForN2 =
    params.hitlClassification?.line ||
    (machine?.line === "SEMI-INDUSTRIAL"
      ? "Semi"
      : machine?.line === "PERSONNALITE"
        ? "Personnalité"
        : null);

  if (
    isCommercial &&
    readiness.action !== "review" &&
    effectiveRoute.reason !== "direct_operator_requested"
  ) {
    if (effectiveCommercialLineForN2) {
      const preferPersonnaliteForAmbos =
        machine?.line === "PERSONNALITE" ||
        effectiveRoute.subflow === "PERSONNALITE" ||
        normalizeTriageText(effectiveRoute.targetFunnel || "").includes("personnalite") ||
        normalizeTriageText(effectiveRoute.targetFunnel || "").includes("personalite");
      const lineDerivedDestKey = resolveDestinationKeyFromCommercialLine({
        line: effectiveCommercialLineForN2,
        preferPersonnaliteForAmbos,
      });
      if (lineDerivedDestKey === "MAQUINAS" && effectiveRoute.subflow !== "MAQUINAS") {
        effectiveRoute = {
          ...effectiveRoute,
          subflow: "MAQUINAS",
          funnelStage: "maquinas",
          targetFunnel: "Máquinas",
          funnel: "Máquinas",
        };
        allocationCoherenceAdjustedReason =
          "N2/R3: destino comercial ajustado automaticamente para Máquinas pela linha Semi.";
      } else if (lineDerivedDestKey === "PERSONNALITE" && effectiveRoute.subflow !== "PERSONNALITE") {
        effectiveRoute = {
          ...effectiveRoute,
          subflow: "PERSONNALITE",
          funnelStage: "personnalite",
          targetFunnel: "Personnalité",
          funnel: "Personnalité",
        };
        allocationCoherenceAdjustedReason =
          "N2/R3: destino comercial ajustado automaticamente para Personnalité pela linha Personnalité.";
      } else if (!lineDerivedDestKey && effectiveRoute.subflow === "PERSONNALITE") {
        readiness = { ...readiness, action: "review", createsDeal: false };
        allocationCoherenceAdjustedReason =
          "N2: linha indefinida/vazia bloqueada para alocação automática em Personnalité (encaminhado para revisão humana).";
      }
    } else if (effectiveRoute.subflow === "PERSONNALITE") {
      readiness = { ...readiness, action: "review", createsDeal: false };
      allocationCoherenceAdjustedReason =
        "N2: sem classificação de linha confirmada para Personnalité (encaminhado para revisão humana).";
    }
  }

  const destinationKey: IndustrialDestinationKey | null =
    effectiveRoute.reason === "direct_operator_requested"
      ? industrialDestinationKey(effectiveRoute) || "REVIEW"
      : readiness.action === "review"
        ? "REVIEW"
        : industrialDestinationKey(effectiveRoute);

  const resolvedDest = destinationKey
    ? resolveIndustrialDestination(settingsState.settings, destinationKey).destination || null
    : null;

  const targetFunnel =
    readiness.action === "review" && effectiveRoute.reason !== "direct_operator_requested"
      ? INDUSTRIAL_REVIEW_FUNNEL
      : effectiveRoute.targetFunnel
        ? normalizeIndustrialFunnel(effectiveRoute.targetFunnel)
        : destinationKey
          ? INDUSTRIAL_DESTINATIONS[destinationKey].label
          : null;

  const rodizioConfig = ((rodizioRow?.config as RodizioConfig | undefined) || {}) as RodizioConfig;
  const flowOps = Array.isArray(rodizioConfig.flowOperators) ? rodizioConfig.flowOperators : [];
  const todayBrt = getBrtTodayYmd();
  const registeredIds = new Set(tenantOperators.map((o) => o.id));
  const opById = new Map(tenantOperators.map((o) => [o.id, o]));

  let suggestedSector = resolvedDest?.sectorId
    ? tenantSectors.find((s) => s.id === resolvedDest.sectorId) || null
    : null;

  let suggestedOperatorId: string | null = null;
  let suggestedOperatorName: string | null = null;
  let suggestedOperatorIsAbsent = false;
  let suggestedBySectorFallback = false;
  let operatorSelectionBasis:
    | "direct_request"
    | "rodizio_sector"
    | "rodizio_funnel"
    | "sector_fallback"
    | "none" = "none";

  // Caso 1: pedido nominal de operador específico (ainda assim aguarda aprovação do SDR!)
  if (route.reason === "direct_operator_requested" && route.targetOperator?.id) {
    const targetOp = opById.get(route.targetOperator.id);
    if (targetOp) {
      const flowOp = flowOps.find((o) => o.id === targetOp.id);
      suggestedOperatorId = targetOp.id;
      suggestedOperatorName = targetOp.name;
      operatorSelectionBasis = "direct_request";
      suggestedOperatorIsAbsent = Boolean(
        route.targetOperator.isAbsent ||
          (flowOp && isOperatorOnLeaveToday(flowOp, todayBrt)) ||
          normalizeTriageText(targetOp.status || "") === "ausente",
      );
      if (!suggestedSector) {
        suggestedSector =
          tenantSectors.find(
            (s) => Array.isArray(s.operatorIds) && s.operatorIds.includes(targetOp.id),
          ) || null;
      }
    }
  }

  // Caso 2: pré-seleção pelo Rodízio (somente leitura — NÃO incrementa leadsReceivedCount)
  if (!suggestedOperatorId && targetFunnel) {
    const sectorOpIds = Array.isArray(suggestedSector?.operatorIds)
      ? suggestedSector!.operatorIds
      : null;

    // Conta aprovações pendentes abertas no mesmo tenant para distribuir pré-sugestões
    // sem empilhar vários leads seguidos na mesma vendedora antes da aprovação SDR.
    const pendingCountByOperatorId = new Map<string, number>();
    const pendingFlows = await tx
      .select({
        conversationId: agentFlowStates.conversationId,
        metadata: agentFlowStates.metadata,
      })
      .from(agentFlowStates)
      .where(
        and(
          eq(agentFlowStates.tenantId, tenantId),
          eq(agentFlowStates.agentType, "sdr"),
          eq(agentFlowStates.outcome, "in_progress"),
        ),
      );

    for (const pf of pendingFlows) {
      if (pf.conversationId === conversationId) continue;
      const meta = (pf.metadata as Record<string, any> | null) || null;
      if (!meta || meta.handoffStatus !== "awaiting_approval") continue;
      const pendingOpId =
        (typeof meta.pendingApproval?.suggestedOperatorId === "string"
          ? meta.pendingApproval.suggestedOperatorId
          : null) ||
        (typeof meta.suggestedOperatorId === "string" ? meta.suggestedOperatorId : null);
      if (pendingOpId) {
        pendingCountByOperatorId.set(
          pendingOpId,
          (pendingCountByOperatorId.get(pendingOpId) || 0) + 1,
        );
      }
    }

    const normalizedSectorsForN2 = tenantSectors.map((s) => ({
      id: s.id,
      name: s.name,
      operatorIds: Array.isArray(s.operatorIds) ? s.operatorIds : [],
    }));

    const pickFromRodizio = (restrictToSector: boolean) => {
      const candidates = flowOps.filter((op) => {
        if (!op || !registeredIds.has(op.id)) return false;
        if (isOperatorOnLeaveToday(op, todayBrt)) return false;
        if (restrictToSector && sectorOpIds && !sectorOpIds.includes(op.id)) return false;
        if (
          !isEligibleIndustrialOperator(
            {
              id: op.id,
              funnels: op.funnels || [],
              isParticipating: op.isParticipating ?? true,
              isOnLeave: isOperatorOnLeaveToday(op, todayBrt),
              isPenalized: op.isPenalized,
            },
            targetFunnel,
            registeredIds,
          )
        ) {
          return false;
        }
        // N2: trava estrita de coerência linha × setor × operador na alocação automática
        const opRow = opById.get(op.id);
        const coherence = evaluateAutomaticAllocationCoherence({
          destinationKey,
          targetFunnel,
          targetSectorId: suggestedSector?.id || null,
          targetSectorName: suggestedSector?.name || null,
          commercialLine: effectiveCommercialLineForN2,
          operator: {
            id: op.id,
            name: opRow?.name || op.name || op.id,
            area: typeof op.area === "string" ? op.area : null,
            funnels: Array.isArray(op.funnels) ? op.funnels : [],
          },
          sectors: normalizedSectorsForN2,
        });
        return coherence.coherent;
      });

      const sorted = sortIndustrialRodizioCandidatesWithPendingLoad(
        candidates,
        pendingCountByOperatorId,
      );
      return sorted[0] || null;
    };

    const chosenInSector = pickFromRodizio(true);
    // N2: se o setor de destino tem membros configurados, nunca vazar para operadores fora do setor via fallback global.
    const hasConfiguredSectorMembers = Boolean(sectorOpIds && sectorOpIds.length > 0);
    const chosen = chosenInSector || (!hasConfiguredSectorMembers ? pickFromRodizio(false) : null);
    if (chosen) {
      const opRow = opById.get(chosen.id);
      if (opRow) {
        suggestedOperatorId = opRow.id;
        suggestedOperatorName = opRow.name;
        suggestedOperatorIsAbsent = normalizeTriageText(opRow.status || "") === "ausente";
        operatorSelectionBasis = chosenInSector ? "rodizio_sector" : "rodizio_funnel";
        if (!suggestedSector) {
          suggestedSector =
            tenantSectors.find(
              (s) => Array.isArray(s.operatorIds) && s.operatorIds.includes(opRow.id),
            ) || null;
        }
      }
    } else if (sectorOpIds && sectorOpIds.length > 0) {
      // Fallback por setor: considera apenas membros do setor que estejam ATIVOS no Fluxo
      // (`isParticipating === true`, sem folga e não ausentes) e sem conflito comercial
      // (R4b: Máquinas nunca aloca operadora exclusiva de Personnalité, e vice-versa).
      const flowById = new Map(flowOps.map((op) => [op.id, op]));
      const sectorCandidates = sectorOpIds
        .map((id) => opById.get(id))
        .filter((op): op is NonNullable<typeof op> => Boolean(op))
        .filter((op) => {
          const fOp = flowById.get(op.id);
          if (!fOp || !(fOp.isParticipating ?? false)) return false;
          const onLeave = isOperatorOnLeaveToday(fOp, todayBrt);
          const isAusente = normalizeTriageText(op.status || "") === "ausente";
          if (onLeave || isAusente) return false;
          const opScope = classifyOperatorCommercialScope({
            operator: {
              id: op.id,
              area: typeof fOp.area === "string" ? fOp.area : null,
              funnels: Array.isArray(fOp.funnels) ? fOp.funnels : [],
            },
            sectors: tenantSectors.map((s) => ({
              id: s.id,
              name: s.name,
              operatorIds: Array.isArray(s.operatorIds) ? s.operatorIds : [],
            })),
          });
          if (destinationKey === "MAQUINAS" && opScope === "PERSONNALITE_ONLY") return false;
          if (destinationKey === "PERSONNALITE" && opScope === "MAQUINAS_ONLY") return false;
          return true;
        })
        .map((op) => {
          const fOp = flowById.get(op.id);
          return {
            id: op.id,
            name: op.name,
            leadsReceivedCount: Number(fOp?.leadsReceivedCount || 0),
            compensation: Number(fOp?.compensation || 0),
            recentLeads: Array.isArray(fOp?.recentLeads) ? fOp.recentLeads : [],
            recentSkippedAt: Array.isArray(fOp?.recentSkippedAt) ? fOp.recentSkippedAt : [],
          };
        });
      const fallbackSorted = sortIndustrialRodizioCandidatesWithPendingLoad(
        sectorCandidates,
        pendingCountByOperatorId,
      );
      if (fallbackSorted[0]) {
        suggestedOperatorId = fallbackSorted[0].id;
        suggestedOperatorName = fallbackSorted[0].name;
        suggestedOperatorIsAbsent = false;
        suggestedBySectorFallback = true;
        operatorSelectionBasis = "sector_fallback";
      }
    }
  }

  // Resolver Funil + Etapa CRM sugeridos (de Fluxos / setor extra, ou fallback por nome do destino)
  const sectorExtraDest =
    suggestedSector?.id ? settingsState.settings.sectorDestinations?.[suggestedSector.id] || null : null;
  const effectivePipelineId = resolvedDest?.pipelineId || sectorExtraDest?.pipelineId || null;
  const effectiveStageId = resolvedDest?.stageId || sectorExtraDest?.stageId || null;
  let suggestedPipeline = effectivePipelineId
    ? tenantPipelines.find((p) => p.id === effectivePipelineId) || null
    : null;
  let suggestedStage = effectiveStageId
    ? tenantStages.find(
        (st) => st.id === effectiveStageId && (!suggestedPipeline || st.pipelineId === suggestedPipeline.id),
      ) || null
    : null;

  if (!suggestedPipeline && targetFunnel) {
    const normFunnel = normalizeTriageText(targetFunnel);
    suggestedPipeline =
      tenantPipelines.find((p) => normalizeTriageText(p.name).includes(normFunnel)) ||
      (normFunnel.includes("pos venda") || normFunnel.includes("assistencia")
        ? tenantPipelines.find((p) => normalizeTriageText(p.name).includes("suporte")) || null
        : null);
  }

  if (suggestedPipeline && !suggestedStage) {
    const openStages = tenantStages.filter(
      (st) => st.pipelineId === suggestedPipeline!.id && !st.isWinStage && !st.isLossStage,
    );
    if (targetFunnel && normalizeTriageText(targetFunnel).includes("pos venda")) {
      suggestedStage =
        openStages.find((st) => normalizeTriageText(st.name).includes("rastreio")) ||
        openStages[0] ||
        null;
    } else {
      suggestedStage = openStages[0] || null;
    }
  }

  let resolvedDealId = params.dealId || null;
  if (!resolvedDealId) {
    const [activeLink] = await tx
      .select({ dealId: crmConversationDeals.dealId })
      .from(crmConversationDeals)
      .where(
        and(
          eq(crmConversationDeals.tenantId, tenantId),
          eq(crmConversationDeals.conversationId, conversationId),
          eq(crmConversationDeals.isActive, true),
        ),
      )
      .orderBy(desc(crmConversationDeals.createdAt))
      .limit(1);
    resolvedDealId = activeLink?.dealId || null;
  }

  return {
    version: 1,
    cycle,
    preparedAt: new Date().toISOString(),
    subflow: effectiveRoute.subflow || null,
    targetFunnel,
    destinationKey,
    suggestedSectorId: suggestedSector?.id || null,
    suggestedSectorName: suggestedSector?.name || null,
    suggestedOperatorId,
    suggestedOperatorName,
    suggestedOperatorIsAbsent,
    suggestedBySectorFallback,
    operatorSelectionBasis,
    suggestedPipelineId: suggestedPipeline?.id || null,
    suggestedPipelineName: suggestedPipeline?.name || null,
    suggestedStageId: suggestedStage?.id || null,
    suggestedStageName: suggestedStage?.name || null,
    reason: effectiveRoute.reason || null,
    needsReview: Boolean(effectiveRoute.needsReview || readiness.action === "review"),
    highCapitalSocialAlert: Boolean(machine?.highCapitalSocialAlert),
    capitalSocial:
      typeof machine?.capitalSocial === "number" && Number.isFinite(machine.capitalSocial)
        ? machine.capitalSocial
        : null,
    modelSelectionPending: Boolean(
      linePromotion.modelSelectionPending ||
        (validLineGroupDecision && machine?.reason === "catalog_line_confirmed_model_tbd"),
    ),
    machineDecisionReason: machine?.reason || null,
    machineDecisionStatus: machine?.status || null,
    machineDecisionMethod: machine?.method || null,
    lineCorrectedFromCatalog: Boolean(machine?.lineCorrectedFromCatalog),
    allocationCoherenceChecked: true,
    allocationCoherenceAdjustedReason,
    dealId: resolvedDealId,
    clientName: params.clientName,
    companyName: params.companyName,
  };
}

const NON_COMMERCIAL_INDUSTRIAL_SUBFLOWS = new Set([
  "PECAS",
  "3_AT",
  "2A_BOLETO",
  "2B_NF",
  "2C_OUTROS",
  "POS_VENDA",
  "5A_CLIENTE",
  "5B_FORNECEDOR",
  "5C_RH",
  "5D_OUTROS",
]);

function extractFilledCollectedValue(data: CollectedFields | Record<string, any> | null | undefined, ...keys: string[]): string | null {
  if (!data) return null;
  for (const key of keys) {
    const entry = data[key];
    const val = typeof entry?.value === "string" ? entry.value.trim() : "";
    if (val && !/^aguardando/i.test(val)) return val;
  }
  return null;
}

export async function resolveHitlCwrClassification(
  tenantId: string,
  route: IndustrialRoute,
  data: CollectedFields,
  machineDecision?: MachineDecision,
): Promise<{
  line: CwrMachineLineLabel | null;
  machineOfInterest: string | null;
  catalogMachineId: string | null;
  confidence: number;
  method: string;
}> {
  const existingLine = normalizeCwrLineLabel(
    extractFilledCollectedValue(
      data,
      "SEMI - PERSONNALITÉ",
      "SEMI - PERSONALITÉ",
      "SEMI - PERSONNALITE",
      "SEMI_PERSONNALITE",
      "LINHA COMERCIAL",
      "MODALIDADE",
    ),
  );
  const rawInterest = extractFilledCollectedValue(
    data,
    "MÁQUINA DE INTERESSE",
    "MAQUINA DE INTERESSE",
    "MÁQUINA / PEÇA / INTERESSE",
    "QUAL O TIPO DE PRODUTO?",
    "PRODUTO DE INTERESSE",
  );
  const productionInfo = extractFilledCollectedValue(data, "VOLUME / PRODUÇÃO", "RAMO / O QUE EMBALA");

  // 1. Subfluxo explicitamente não-comercial (Peças, AT, Financeiro, Pós-Venda, Outros):
  // NÃO classifica nem preenche MÁQUINA DE INTERESSE para não poluir funis operacionais.
  if (route.subflow && NON_COMMERCIAL_INDUSTRIAL_SUBFLOWS.has(route.subflow)) {
    return {
      line: null,
      machineOfInterest: null,
      catalogMachineId: null,
      confidence: 0,
      method: "non_commercial_subflow",
    };
  }

  // 2. Decisão de máquina já confirmada pelo decisor industrial
  if (machineDecision?.status === "confirmed" && machineDecision.line) {
    let mappedLine: CwrMachineLineLabel =
      machineDecision.line === "PERSONNALITE" ? "Personnalité" : "Semi";
    let canonicalName: string | null = null;
    let catalogId = machineDecision.machineId?.trim() || null;

    if (catalogId) {
      try {
        const catalog = await loadTenantIndustrialCatalog(tenantId);
        const found = catalog.find((m) => m.id === catalogId);
        if (found) {
          canonicalName = found.name;
          mappedLine =
            resolveEffectiveCatalogLine(found).line === "PERSONNALITE" ? "Personnalité" : "Semi";
        }
      } catch {
        // Fallback silencioso
      }
    }

    if (!canonicalName && rawInterest) {
      try {
        const matched = await matchMachineAgainstIndustrialCatalog(tenantId, rawInterest);
        if (matched.canonicalMachineName) canonicalName = matched.canonicalMachineName;
        if (!catalogId && matched.catalogMachineId) catalogId = matched.catalogMachineId;
      } catch {
        // Fallback silencioso para o texto coletado
      }
    }

    return {
      line: mappedLine,
      machineOfInterest: canonicalName || rawInterest,
      catalogMachineId: catalogId,
      confidence: 0.95,
      method: "machine_decision_confirmed",
    };
  }

  // 3. Matching determinístico no catálogo industrial (inclusive para leads em REVIEW!)
  const queryParts = [rawInterest, productionInfo].filter((s): s is string => Boolean(s));
  if (rawInterest) {
    try {
      const catalogMatch = await matchMachineAgainstIndustrialCatalog(
        tenantId,
        rawInterest,
      );
      if (catalogMatch.line) {
        return {
          line: catalogMatch.line,
          machineOfInterest: catalogMatch.canonicalMachineName || rawInterest,
          catalogMachineId: catalogMatch.catalogMachineId,
          confidence: catalogMatch.confidence,
          method: "catalog_match",
        };
      }
      if (queryParts.length > 1) {
        const broaderMatch = await matchMachineAgainstIndustrialCatalog(
          tenantId,
          queryParts.join(" "),
        );
        if (broaderMatch.line) {
          return {
            line: broaderMatch.line,
            machineOfInterest: broaderMatch.canonicalMachineName || rawInterest,
            catalogMachineId: broaderMatch.catalogMachineId,
            confidence: broaderMatch.confidence,
            method: "catalog_match_broad",
          };
        }
      }
    } catch {
      // Fallback silencioso
    }
  }

  // 4. Linha já preenchida ou inferida pela rota/funil comercial (exceto quando o decisor pediu revisão sem match)
  if (existingLine) {
    return {
      line: existingLine,
      machineOfInterest: rawInterest,
      catalogMachineId: null,
      confidence: 0.85,
      method: "existing_collected_data",
    };
  }

  // R3: quando o decisor caiu em revisão humana sem confirmação de catálogo (ex.: no_category_match),
  // NÃO chutar "Semi" pelo subflow "MAQUINAS" — manter indefinido/vazio até a classificação humana SDR.
  if (route.needsReview || machineDecision?.status === "review") {
    return {
      line: null,
      machineOfInterest: rawInterest,
      catalogMachineId: null,
      confidence: 0,
      method: "review_unclassified",
    };
  }

  const normFunnel = normalizeTriageText(route.targetFunnel || "");
  if (route.subflow === "PERSONNALITE" || normFunnel.includes("personnalite") || normFunnel.includes("personalite")) {
    return {
      line: "Personnalité",
      machineOfInterest: rawInterest,
      catalogMachineId: null,
      confidence: 0.78,
      method: "route_fallback",
    };
  }
  if (route.subflow === "MAQUINAS" || normFunnel === "maquinas") {
    return {
      line: "Semi",
      machineOfInterest: rawInterest,
      catalogMachineId: null,
      confidence: 0.78,
      method: "route_fallback",
    };
  }

  return {
    line: null,
    machineOfInterest: rawInterest,
    catalogMachineId: null,
    confidence: 0,
    method: "none",
  };
}

/**
 * Coloca a triagem em modo Human-in-the-Loop (`awaiting_approval`):
 * - Salva a sugestão pré-calculada (sem consumir rodízio nem transferir o cliente).
 * - Garante que o card CWR exista em `CONTATANDO`.
 * - Pausa o Fagner nesta conversa até decisão do SDR humano.
 */
export async function prepareIndustrialApproval(
  database: IndustrialDatabase,
  key: { tenantId: string; conversationId: string; flowId: string; cycle: string },
  input: {
    route: IndustrialRoute;
    data: CollectedFields;
    clientName: string;
    companyName: string;
    contactId: string | null;
    machineDecision?: MachineDecision;
    siteContext?: unknown;
    missingFields?: string[];
    partialAbandonment?: {
      whatsappFallbackReason?: string | null;
    } | null;
    /** W12 / C-5: motivo de falha na ponte Site→WhatsApp (ex.: Meta #100 Invalid parameter) */
    siteWhatsappFallbackReason?: string | null;
  },
): Promise<{ prepared: boolean; suggestion: PendingApprovalSuggestion | null }> {
  const persona = getAiPersona(key.tenantId);
  const hitlClassification =
    persona.triagePolicy === "industrial"
      ? await resolveHitlCwrClassification(
          key.tenantId,
          input.route,
          input.data,
          input.machineDecision,
        )
      : {
          line: null,
          machineOfInterest: null,
          catalogMachineId: null,
          confidence: 0,
          method: "none",
        };

  const enrichedData: CollectedFields = { ...input.data };
  if (hitlClassification.line) {
    enrichedData["SEMI - PERSONNALITÉ"] = {
      value: hitlClassification.line,
      status: "filled",
    };
  }
  if (hitlClassification.machineOfInterest) {
    enrichedData["MÁQUINA DE INTERESSE"] = {
      value: hitlClassification.machineOfInterest,
      status: "filled",
    };
    const existingDisplayInterest = extractFilledCollectedValue(
      enrichedData,
      "MÁQUINA / PEÇA / INTERESSE",
    );
    if (!existingDisplayInterest) {
      enrichedData["MÁQUINA / PEÇA / INTERESSE"] = {
        value: hitlClassification.machineOfInterest,
        status: "filled",
      };
    }
  }

  return database.transaction(async (tx) => {
    const [conv] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.tenantId, key.tenantId), eq(conversations.id, key.conversationId)))
      .for("update");
    if (!conv || conv.operatorId || conv.queueState === "meus" || conv.queueState === "finalizados") {
      return { prepared: false, suggestion: null };
    }

    const [flow] = await tx
      .select()
      .from(agentFlowStates)
      .where(
        and(
          eq(agentFlowStates.tenantId, key.tenantId),
          eq(agentFlowStates.id, key.flowId),
          eq(agentFlowStates.conversationId, key.conversationId),
          eq(agentFlowStates.agentType, "sdr"),
        ),
      )
      .for("update");

    if (!flow || flow.outcome !== "in_progress") {
      return { prepared: false, suggestion: null };
    }

    // Garantir card no FUNIL CWR em CONTATANDO antes de aguardar aprovação —
    // EXCETO para o canal Site (`conv-lc-*`), onde nenhum card é criado no CRM antes de prosseguir no WhatsApp.
    const cwrResult = isSiteConversationId(key.conversationId)
      ? { ok: true, action: "skipped" as const, dealId: undefined, dealTitle: undefined }
      : await ensureCwrDealOnContacting(tx, {
          tenantId: key.tenantId,
          conversationId: key.conversationId,
          contactId: input.contactId || conv.contactId,
          clientName: input.clientName,
          companyName: input.companyName,
          actorName: persona.name,
        });

    const rawSuggestion = await computePendingApprovalSuggestion(tx, {
      tenantId: key.tenantId,
      conversationId: key.conversationId,
      cycle: key.cycle,
      route: input.route,
      data: enrichedData,
      clientName: input.clientName,
      companyName: input.companyName,
      machineDecision: input.machineDecision,
      dealId: cwrResult.dealId || null,
      hitlClassification,
    });
    if (
      rawSuggestion.targetFunnel &&
      rawSuggestion.targetFunnel !== INDUSTRIAL_REVIEW_FUNNEL &&
      ["MAQUINAS", "PERSONNALITE"].includes(rawSuggestion.subflow || "")
    ) {
      enrichedData["SETOR / FUNIL DE DESTINO"] = {
        value: rawSuggestion.targetFunnel,
        status: "filled",
      };
    }
    const isPartialAbandonment = Boolean(
      input.partialAbandonment || input.route.reason === "site_partial_abandonment",
    );
    const suggestionWithClassification: PendingApprovalSuggestion = {
      ...rawSuggestion,
      suggestedSemiPersonnalite: hitlClassification.line,
      originalSuggestedSemiPersonnalite: hitlClassification.line,
      suggestedMachineOfInterest: hitlClassification.machineOfInterest,
      suggestedCatalogMachineId: hitlClassification.catalogMachineId,
      classificationConfidence: hitlClassification.confidence,
      classificationMethod: hitlClassification.method,
    };
    const effectiveWhatsappFallbackReason =
      input.partialAbandonment?.whatsappFallbackReason || input.siteWhatsappFallbackReason || null;
    const suggestion: PendingApprovalSuggestion = isPartialAbandonment
      ? {
          ...suggestionWithClassification,
          partialAbandonment: true,
          whatsappFallbackReason: effectiveWhatsappFallbackReason,
        }
      : effectiveWhatsappFallbackReason
        ? {
            ...suggestionWithClassification,
            whatsappFallbackReason: effectiveWhatsappFallbackReason,
          }
        : suggestionWithClassification;
    const preservedMissingFields =
      isPartialAbandonment && Array.isArray(input.missingFields)
        ? input.missingFields.filter((f): f is string => typeof f === "string" && f.trim().length > 0)
        : [];

    // Nota: NÃO pré-grava campos CWR diretamente no card antes da aprovação humana SDR,
    // pois o SDR pode direcionar o card para um funil não-comercial (ex.: Peças, Suporte Técnico,
    // Financeiro). A sugestão fica salva em `pendingApproval` e só é gravada no card em
    // `approveIndustrialTriage` quando o funil final escolhido for comercial.

    const now = new Date();
    const { handoffRequest: _dropHandoffRequest, ...cleanMeta } =
      (flow.metadata as Record<string, unknown>) || {};
    const nextMeta: Record<string, unknown> = {
      ...cleanMeta,
      triagePolicyVersion: INDUSTRIAL_POLICY_VERSION,
      subflow: suggestion.subflow || input.route.subflow,
      funnelStage:
        suggestion.subflow === "PERSONNALITE"
          ? "personnalite"
          : suggestion.subflow === "MAQUINAS"
            ? "maquinas"
            : input.route.funnelStage,
      targetFunnel: suggestion.targetFunnel,
      needsReview: suggestion.needsReview,
      routeReason: input.route.reason,
      missingFields: preservedMissingFields,
      readyForHandoff: !isPartialAbandonment,
      handoffStatus: "awaiting_approval",
      pendingApproval: suggestion,
      cwrClassificationSuggestion: {
        line: hitlClassification.line,
        machineOfInterest: hitlClassification.machineOfInterest,
        catalogMachineId: hitlClassification.catalogMachineId,
        confidence: hitlClassification.confidence,
        method: hitlClassification.method,
        recordedAt: now.toISOString(),
      },
      ...(input.machineDecision ? { machineDecision: input.machineDecision } : {}),
      ...(suggestion.dealId ? { localCrmDealId: suggestion.dealId } : {}),
      ...(cwrResult.dealTitle ? { localCrmDealTitle: cwrResult.dealTitle } : {}),
      ...(suggestion.suggestedOperatorId ? { suggestedOperatorId: suggestion.suggestedOperatorId } : {}),
      ...(suggestion.suggestedOperatorName ? { suggestedOperatorName: suggestion.suggestedOperatorName } : {}),
    };

    const [updated] = await tx
      .update(agentFlowStates)
      .set({
        collectedData: enrichedData,
        currentStep: "Aguardando Aprovação SDR",
        outcome: "in_progress",
        completedAt: null,
        lastInteractionAt: now,
        metadata: nextMeta,
      })
      .where(and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, flow.id)))
      .returning();

    if (updated) {
      await appendIndustrialJournal(tx, flow, updated, "collection", `approval:${key.cycle}`);
    }

    // W12 / C-5 (caso Gabriel / Superiore): quando a ponte Site→WhatsApp falhou (ex.: Meta #100),
    // grava nota interna explícita na conversa do Site para que o operador destino saiba imediatamente
    // que deve responder pelo widget do Site ou por telefone/WhatsApp alternativo.
    if (isSiteConversationId(key.conversationId) && effectiveWhatsappFallbackReason) {
      const fallbackNoteHash = crypto
        .createHash("sha256")
        .update(`${key.tenantId}:${key.conversationId}:${key.cycle}:site-wa-fallback`)
        .digest("hex")
        .slice(0, 24);
      const clientPhoneInfo =
        extractFilledCollectedValue(enrichedData, "TELEFONE") ||
        extractFilledCollectedValue(enrichedData, "WHATSAPP") ||
        "";
      await tx
        .insert(messages)
        .values({
          id: `sys-site-wa-fb-${fallbackNoteHash}`,
          tenantId: key.tenantId,
          conversationId: key.conversationId,
          senderType: "system",
          senderName: "Sistema",
          content: `⚠️ Ponte Site → WhatsApp não enviada (${effectiveWhatsappFallbackReason}). O número informado${clientPhoneInfo ? ` (${clientPhoneInfo})` : ""} não foi aceito pela Meta API — responda ao cliente diretamente pelo chat do Site ou ligue/confirme outro número de WhatsApp.`,
          isInternalNote: true,
          direction: "outbound",
          provider: "system",
          status: "accepted",
          metaDetails: {
            attendanceSkip: true,
            siteWhatsappFallbackReason: effectiveWhatsappFallbackReason,
          },
          sentAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }

    return { prepared: true, suggestion };
  });
}

/**
 * Emite alerta em tempo real (SSE + Web Push) para a equipe do setor SDR
 * avisando que o Fagner concluiu uma triagem e aguarda aprovação humana.
 */
export async function notifySdrTeamApprovalPending(
  database: IndustrialDatabase,
  params: {
    tenantId: string;
    conversationId: string;
    suggestion: PendingApprovalSuggestion;
  },
): Promise<void> {
  const { tenantId, conversationId, suggestion } = params;
  const persona = getAiPersona(tenantId);

  try {
    SessionManager.getInstance().notifyPublic(tenantId, {
      type: "sdr_approval_pending",
      conversationId,
      clientName: suggestion.clientName,
      companyName: suggestion.companyName,
      targetFunnel: suggestion.targetFunnel,
      suggestedOperatorName: suggestion.suggestedOperatorName,
      suggestedSectorName: suggestion.suggestedSectorName,
      preparedAt: suggestion.preparedAt,
    });
    SessionManager.getInstance().notifyPublic(tenantId, {
      type: "sdr_flow_updated",
      conversationId,
      funnelStage: suggestion.subflow || "triagem",
      targetFunnel: suggestion.targetFunnel,
      outcome: "in_progress",
      handoffStatus: "awaiting_approval",
    });
  } catch (err: any) {
    console.warn("[IndustrialApproval] Falha ao emitir SSE de aprovação pendente:", err?.message);
  }

  // Enviar Web Push para os operadores do setor SDR / pasta "SDR / Análise"
  try {
    const [tenantSectors, rodizioRow] = await Promise.all([
      database
        .select({ id: sectors.id, name: sectors.name, operatorIds: sectors.operatorIds })
        .from(sectors)
        .where(eq(sectors.tenantId, tenantId)),
      database
        .select({ config: agentConfigs.config })
        .from(agentConfigs)
        .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.agentType, "rodizio")))
        .limit(1)
        .then((rows) => rows[0] || null),
    ]);

    const recipientIds = new Set<string>();
    for (const sec of tenantSectors) {
      const norm = normalizeTriageText(sec.name || "");
      if (norm === "sdr" || norm.includes("sdr") || norm.includes("triagem")) {
        for (const opId of Array.isArray(sec.operatorIds) ? sec.operatorIds : []) {
          recipientIds.add(opId);
        }
      }
    }

    const flowOps = Array.isArray((rodizioRow?.config as RodizioConfig | undefined)?.flowOperators)
      ? (rodizioRow!.config as RodizioConfig).flowOperators!
      : [];
    const todayBrt = getBrtTodayYmd();
    for (const op of flowOps) {
      if (op?.id && isSdrAnalysisFlowOperator(op, todayBrt)) {
        recipientIds.add(op.id);
      }
    }

    const summaryDest = [suggestion.targetFunnel, suggestion.suggestedOperatorName]
      .filter(Boolean)
      .join(" → ");

    await Promise.allSettled(
      [...recipientIds].map((opId) =>
        sendPushToOperator(tenantId, opId, {
          title: `Triagem pronta para aprovação (${persona.name})`,
          body: `${suggestion.clientName}${summaryDest ? ` • Sugestão: ${summaryDest}` : ""}`,
          conversationId,
          tenantId,
          url: `/?view=valentina&sdrChatId=${conversationId}`,
        }),
      ),
    );
  } catch (pushErr: any) {
    console.warn("[IndustrialApproval] Falha ao enviar push ao setor SDR:", pushErr?.message);
  }
}

/**
 * Carrega todas as opções válidas (Setores, Operadores com info de rodízio, Pipelines, Etapas
 * e Destinos configurados em Fluxos) para o painel de aprovação da UI.
 */
export async function loadIndustrialApprovalOptions(
  database: IndustrialDatabase,
  tenantId: string,
) {
  const [
    settingsState,
    rodizioRow,
    tenantSectors,
    tenantOperators,
    tenantPipelines,
    tenantStages,
    activeChatsRows,
    dedicatedConnectionsByOp,
  ] = await Promise.all([
    readIndustrialSettings(database, tenantId).catch(() => ({
      row: undefined,
      revision: 0,
      settings: { version: 1 as const, catalog: [], blockedFamilies: [], destinations: {} },
      catalogFingerprint: "",
    })),
    database
      .select({ config: agentConfigs.config })
      .from(agentConfigs)
      .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.agentType, "rodizio")))
      .limit(1)
      .then((rows) => rows[0] || null),
    database
      .select({ id: sectors.id, name: sectors.name, operatorIds: sectors.operatorIds })
      .from(sectors)
      .where(eq(sectors.tenantId, tenantId))
      .orderBy(asc(sectors.name)),
    database
      .select({
        id: operators.id,
        name: operators.name,
        email: operators.email,
        role: operators.role,
        status: operators.status,
        avatar: operators.avatar,
      })
      .from(operators)
      .where(eq(operators.tenantId, tenantId))
      .orderBy(asc(operators.name)),
    database
      .select({ id: crmPipelines.id, name: crmPipelines.name, color: crmPipelines.color })
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId))
      .orderBy(asc(crmPipelines.orderIndex)),
    database
      .select({
        id: crmStages.id,
        name: crmStages.name,
        pipelineId: crmStages.pipelineId,
        orderIndex: crmStages.orderIndex,
        isWinStage: crmStages.isWinStage,
        isLossStage: crmStages.isLossStage,
      })
      .from(crmStages)
      .where(eq(crmStages.tenantId, tenantId))
      .orderBy(asc(crmStages.orderIndex)),
    database
      .select({
        operatorId: conversations.operatorId,
        count: sql<number>`count(*)::int`,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.tenantId, tenantId),
          eq(conversations.queueState, "meus"),
          isNull(conversations.whatsappConnectionId),
        ),
      )
      .groupBy(conversations.operatorId),
    listDedicatedConnectionsByOperator(database as any, tenantId).catch(
      () => new Map<string, DedicatedConnectionInfo>(),
    ),
  ]);

  const activeChatsByOp = new Map<string, number>();
  for (const r of activeChatsRows) {
    if (r.operatorId) activeChatsByOp.set(r.operatorId, Number(r.count || 0));
  }

  const flowOps = Array.isArray((rodizioRow?.config as RodizioConfig | undefined)?.flowOperators)
    ? (rodizioRow!.config as RodizioConfig).flowOperators!
    : [];
  const flowById = new Map(flowOps.map((op) => [op.id, op]));
  const todayBrt = getBrtTodayYmd();

  const destinations: Record<
    string,
    {
      key: IndustrialDestinationKey;
      label: string;
      sectorId: string | null;
      pipelineId: string | null;
      stageId: string | null;
    }
  > = {};

  for (const key of DESTINATION_KEYS) {
    const resolved = resolveIndustrialDestination(settingsState.settings, key).destination;
    destinations[key] = {
      key,
      label: INDUSTRIAL_DESTINATIONS[key].label,
      sectorId: resolved?.sectorId || null,
      pipelineId: resolved?.pipelineId || null,
      stageId: resolved?.stageId || null,
    };
  }

  const sectorDestinations: Record<string, { pipelineId: string; stageId: string }> = {};
  for (const [secId, secDest] of Object.entries(settingsState.settings.sectorDestinations || {})) {
    if (secDest?.pipelineId && secDest?.stageId) {
      sectorDestinations[secId] = {
        pipelineId: secDest.pipelineId,
        stageId: secDest.stageId,
      };
    }
  }

  return {
    sectors: tenantSectors.map((s) => ({
      id: s.id,
      name: s.name,
      operatorIds: Array.isArray(s.operatorIds) ? s.operatorIds : [],
    })),
    operators: tenantOperators.map((op) => {
      const fOp = flowById.get(op.id);
      const dedicatedConn = dedicatedConnectionsByOp.get(op.id) || null;
      return {
        id: op.id,
        name: op.name,
        email: op.email,
        role: op.role,
        status: op.status,
        avatar: op.avatar || null,
        area: typeof fOp?.area === "string" && fOp.area.trim() ? fOp.area : null,
        funnels: Array.isArray(fOp?.funnels) ? fOp!.funnels : [],
        isParticipating: fOp ? (fOp.isParticipating ?? true) : false,
        isOnLeave: fOp ? isOperatorOnLeaveToday(fOp, todayBrt) : false,
        leadsReceivedCount: Number(fOp?.leadsReceivedCount || 0),
        compensation: Number(fOp?.compensation || 0),
        activeChatsNow: activeChatsByOp.get(op.id) || 0,
        dedicatedConnection: dedicatedConn
          ? {
              id: dedicatedConn.id,
              name: dedicatedConn.name,
              phone: dedicatedConn.pairedPhone,
              status: dedicatedConn.status,
              isConnectedLive: dedicatedConn.isConnectedLive,
            }
          : null,
      };
    }),
    pipelines: tenantPipelines,
    stages: tenantStages.filter((st) => !st.isWinStage && !st.isLossStage),
    destinations,
    sectorDestinations,
  };
}

export interface UpdatePendingApprovalClassificationInput {
  conversationId: string;
  semiPersonnalite?: CwrMachineLineLabel | string | null;
  machineOfInterest?: string | null;
}

/**
 * Permite ao SDR humano editar livremente `SEMI - PERSONNALITÉ` e `MÁQUINA DE INTERESSE`
 * antes de aprovar a triagem (Human-in-the-Loop), sincronizando o `agent_flow_states`
 * e o card CWR caso já exista.
 */
export async function updatePendingApprovalClassification(
  database: IndustrialDatabase,
  tenantId: string,
  actor: ApprovalActor,
  input: UpdatePendingApprovalClassificationInput,
) {
  assertApprovalPermission(actor);
  if (getAiPersona(tenantId).triagePolicy !== "industrial") {
    throw new IndustrialApprovalError(
      404,
      "Classificação CWR indisponível para este perfil de empresa.",
    );
  }
  const conversationId = input.conversationId?.trim();
  if (!conversationId) {
    throw new IndustrialApprovalError(400, "conversationId é obrigatório.");
  }

  let validatedLine: CwrMachineLineLabel | null | undefined = undefined;
  if (input.semiPersonnalite !== undefined) {
    if (input.semiPersonnalite === null || String(input.semiPersonnalite).trim() === "") {
      validatedLine = null;
    } else {
      const normalized = normalizeCwrLineLabel(input.semiPersonnalite);
      if (!normalized) {
        throw new IndustrialApprovalError(
          400,
          "Valor inválido para SEMI - PERSONNALITÉ. Use 'Semi', 'Personnalité', 'Ambos' ou 'Não se aplica / Indefinido'.",
        );
      }
      validatedLine = normalized;
    }
  }

  const validatedMachine: string | null | undefined =
    input.machineOfInterest !== undefined
      ? input.machineOfInterest === null
        ? null
        : String(input.machineOfInterest).trim() || null
      : undefined;

  const updatedResult = await database.transaction(async (tx) => {
    const [flow] = await tx
      .select()
      .from(agentFlowStates)
      .where(
        and(
          eq(agentFlowStates.tenantId, tenantId),
          eq(agentFlowStates.conversationId, conversationId),
          eq(agentFlowStates.agentType, "sdr"),
        ),
      )
      .orderBy(desc(agentFlowStates.startedAt), desc(agentFlowStates.id))
      .for("update")
      .limit(1);

    if (!flow) {
      throw new IndustrialApprovalError(404, "Triagem não encontrada para esta conversa.");
    }

    const now = new Date();
    const flowMeta = ((flow.metadata as Record<string, any>) || {}) as Record<string, any>;
    const pending = (flowMeta.pendingApproval as PendingApprovalSuggestion | null) || null;
    const collectedData: CollectedFields = {
      ...(((flow.collectedData as CollectedFields) || {}) as CollectedFields),
    };

    const currentLine =
      normalizeCwrLineLabel(
        extractFilledCollectedValue(
          collectedData,
          "SEMI - PERSONNALITÉ",
          "SEMI - PERSONALITÉ",
          "SEMI - PERSONNALITE",
          "SEMI_PERSONNALITE",
        ),
      ) ??
      normalizeCwrLineLabel(pending?.suggestedSemiPersonnalite ?? null);

    const currentMachine =
      extractFilledCollectedValue(
        collectedData,
        "MÁQUINA DE INTERESSE",
        "MAQUINA DE INTERESSE",
        "MÁQUINA / PEÇA / INTERESSE",
      ) ??
      pending?.suggestedMachineOfInterest ??
      null;

    const nextLine = validatedLine !== undefined ? validatedLine : currentLine;
    const nextMachine = validatedMachine !== undefined ? validatedMachine : currentMachine;

    if (nextLine) {
      collectedData["SEMI - PERSONNALITÉ"] = { value: nextLine, status: "filled" };
    } else if (validatedLine === null) {
      delete collectedData["SEMI - PERSONNALITÉ"];
    }

    if (nextMachine) {
      collectedData["MÁQUINA DE INTERESSE"] = { value: nextMachine, status: "filled" };
      collectedData["MÁQUINA / PEÇA / INTERESSE"] = { value: nextMachine, status: "filled" };
    } else if (validatedMachine === null) {
      delete collectedData["MÁQUINA DE INTERESSE"];
    }

    const nextPending: PendingApprovalSuggestion | null = pending
      ? {
          ...pending,
          originalSuggestedSemiPersonnalite:
            pending.originalSuggestedSemiPersonnalite ?? pending.suggestedSemiPersonnalite ?? null,
          suggestedSemiPersonnalite: nextLine,
          suggestedMachineOfInterest: nextMachine,
        }
      : null;

    const nextMeta: Record<string, unknown> = {
      ...flowMeta,
      ...(nextPending ? { pendingApproval: nextPending } : {}),
      sdrEditedClassification: {
        editedByOperatorId: actor.id,
        editedByOperatorName: actor.name,
        editedAt: now.toISOString(),
        semiPersonnalite: nextLine,
        machineOfInterest: nextMachine,
      },
    };

    const [updatedFlow] = await tx
      .update(agentFlowStates)
      .set({
        collectedData,
        lastInteractionAt: now,
        metadata: nextMeta,
      })
      .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flow.id)))
      .returning();

    if (updatedFlow) {
      await appendIndustrialJournal(
        tx,
        flow,
        updatedFlow,
        "collection",
        `sdr_edit_classification:${actor.id || "sdr"}:${now.getTime()}`,
      );
    }

    // Se já houver card vinculado no CWR, sincroniza imediatamente sem disparar loop de reavaliação
    let linkedDealId: string | null =
      (pending?.dealId && String(pending.dealId)) ||
      (typeof flowMeta.localCrmDealId === "string" ? flowMeta.localCrmDealId : null);

    if (!linkedDealId) {
      const [activeLink] = await tx
        .select({ dealId: crmConversationDeals.dealId })
        .from(crmConversationDeals)
        .where(
          and(
            eq(crmConversationDeals.tenantId, tenantId),
            eq(crmConversationDeals.conversationId, conversationId),
            eq(crmConversationDeals.isActive, true),
          ),
        )
        .orderBy(desc(crmConversationDeals.createdAt))
        .limit(1);
      linkedDealId = activeLink?.dealId || null;
    }

    if (linkedDealId) {
      try {
        const [mktSettings, existingRefs, [linkedDealRow]] = await Promise.all([
          getMarketingAuditSettings(tenantId, tx),
          resolveCwrCustomFieldRefs(tenantId, { executor: tx }),
          tx
            .select({ pipelineId: crmDeals.pipelineId })
            .from(crmDeals)
            .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, linkedDealId)))
            .limit(1),
        ]);
        const isCommercialDeal = isCommercialClassificationPipeline(
          linkedDealRow?.pipelineId,
          existingRefs,
        );
        const shouldPersist =
          isCommercialDeal &&
          (Boolean(mktSettings.enabled && mktSettings.cwrClassificationEnabled) ||
            Boolean(existingRefs?.semiPersonnaliteField || existingRefs?.machineInterestField));
        if (shouldPersist) {
          await writeDealCwrClassification(
            tenantId,
            linkedDealId,
            {
              ...(validatedLine !== undefined ? { semiPersonnalite: nextLine } : {}),
              ...(validatedMachine !== undefined ? { machineOfInterest: nextMachine } : {}),
            },
            {
              tx,
              ensureFields: Boolean(mktSettings.enabled && mktSettings.cwrClassificationEnabled),
              operatorId: actor.id,
              actorName: actor.name,
              origin: "sdr_hitl_approval",
            },
          );
        }
      } catch (cwrErr) {
        console.warn(
          "[IndustrialApproval] Falha não-bloqueante ao sincronizar edição SDR nos campos CWR:",
          cwrErr,
        );
      }
    }

    return {
      flowId: flow.id,
      dealId: linkedDealId,
      semiPersonnalite: nextLine,
      machineOfInterest: nextMachine,
      targetFunnel:
        nextPending?.targetFunnel ||
        (typeof flowMeta.targetFunnel === "string" ? flowMeta.targetFunnel : null),
    };
  });

  try {
    SessionManager.getInstance().notifyPublic(tenantId, {
      type: "sdr_flow_updated",
      conversationId,
      targetFunnel: updatedResult.targetFunnel || undefined,
    });
  } catch {
    // Não bloqueia resposta
  }

  return {
    success: true,
    conversationId,
    flowId: updatedResult.flowId,
    dealId: updatedResult.dealId,
    semiPersonnalite: updatedResult.semiPersonnalite,
    machineOfInterest: updatedResult.machineOfInterest,
  };
}

export interface ApproveIndustrialTriageInput {
  conversationId: string;
  sectorId?: string | null;
  operatorId: string;
  pipelineId?: string | null;
  stageId?: string | null;
  targetFunnel?: string | null;
  sendClientConfirmation?: boolean;
  divergenceReasonCode?: string | null;
  note?: string | null;
  semiPersonnalite?: CwrMachineLineLabel | string | null;
  machineOfInterest?: string | null;
}

/**
 * Aprovação oficial pelo SDR Humano (Human-in-the-Loop):
 * - Consome o slot do rodízio no operador final aprovado.
 * - Move o card do FUNIL CWR para o Funil + Etapa escolhidos com o responsável alocado + tarefa "Responder o contato".
 * - Transfere a conversa para `meus` do operador e atualiza carteira (`walletOperatorId`).
 * - Conclui o ciclo do Fagner (`outcome = "transferred"`) para ocultar imediatamente do Kanban ativo.
 * - Pós-commit: envia confirmação oficial ao cliente (com aviso de fora do expediente se aplicável) e notifica o operador.
 */
export async function approveIndustrialTriage(
  database: IndustrialDatabase,
  tenantId: string,
  actor: ApprovalActor,
  input: ApproveIndustrialTriageInput,
) {
  assertApprovalPermission(actor);
  const { conversationId, operatorId } = input;
  if (!conversationId || !operatorId) {
    throw new IndustrialApprovalError(400, "Informe a conversa e o operador responsável.");
  }

  const persona = getAiPersona(tenantId);
  const preCommitNow = new Date();
  const loadedBusinessHours = await loadIndustrialBusinessHoursForTenant(
    database,
    tenantId,
    preCommitNow,
  );
  const businessHoursEval: IndustrialBusinessHoursEvaluation = loadedBusinessHours.evaluation;

  const committed = await database.transaction(async (tx) => {
    const rodizioRow = await lockIndustrialRodizio(tx, tenantId);

    const [conv] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
      .for("update");
    if (!conv) {
      throw new IndustrialApprovalError(404, "Atendimento não encontrado nesta empresa.");
    }

    const [targetOp] = await tx
      .select({ id: operators.id, name: operators.name, status: operators.status })
      .from(operators)
      .where(and(eq(operators.tenantId, tenantId), eq(operators.id, operatorId)))
      .limit(1);
    if (!targetOp) {
      throw new IndustrialApprovalError(400, "Operador de destino não encontrado nesta empresa.");
    }

    let resolvedSectorId: string | null = null;
    let resolvedSectorName: string | null = null;
    if (input.sectorId) {
      const [sec] = await tx
        .select({ id: sectors.id, name: sectors.name })
        .from(sectors)
        .where(and(eq(sectors.tenantId, tenantId), eq(sectors.id, input.sectorId)))
        .limit(1);
      if (!sec) {
        throw new IndustrialApprovalError(400, "Setor de destino inválido para esta empresa.");
      }
      resolvedSectorId = sec.id;
      resolvedSectorName = sec.name;
    } else {
      const tenantSectors = await tx
        .select({ id: sectors.id, name: sectors.name, operatorIds: sectors.operatorIds })
        .from(sectors)
        .where(eq(sectors.tenantId, tenantId));
      const matched = tenantSectors.find(
        (s) => Array.isArray(s.operatorIds) && s.operatorIds.includes(targetOp.id),
      );
      resolvedSectorId = matched?.id || conv.sectorId || null;
      resolvedSectorName = matched?.name || null;
    }

    let targetPipelineId: string | null = input.pipelineId || null;
    let targetStageId: string | null = input.stageId || null;
    if (targetPipelineId || targetStageId) {
      if (!targetPipelineId || !targetStageId) {
        throw new IndustrialApprovalError(400, "Selecione o Funil CRM e a Etapa juntos.");
      }
      const [pipe] = await tx
        .select({ id: crmPipelines.id, name: crmPipelines.name })
        .from(crmPipelines)
        .where(and(eq(crmPipelines.tenantId, tenantId), eq(crmPipelines.id, targetPipelineId)))
        .limit(1);
      const [stage] = await tx
        .select({
          id: crmStages.id,
          name: crmStages.name,
          isWinStage: crmStages.isWinStage,
          isLossStage: crmStages.isLossStage,
        })
        .from(crmStages)
        .where(
          and(
            eq(crmStages.tenantId, tenantId),
            eq(crmStages.id, targetStageId),
            eq(crmStages.pipelineId, targetPipelineId),
          ),
        )
        .limit(1);
      if (!pipe || !stage || stage.isWinStage || stage.isLossStage) {
        throw new IndustrialApprovalError(400, "Funil ou etapa CRM inválidos para esta empresa.");
      }
    }

    const [contact] = conv.contactId
      ? await tx
          .select()
          .from(contacts)
          .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, conv.contactId)))
          .limit(1)
      : [];

    const [flow] = await tx
      .select()
      .from(agentFlowStates)
      .where(
        and(
          eq(agentFlowStates.tenantId, tenantId),
          eq(agentFlowStates.conversationId, conversationId),
          eq(agentFlowStates.agentType, "sdr"),
        ),
      )
      .orderBy(desc(agentFlowStates.startedAt), desc(agentFlowStates.id))
      .for("update")
      .limit(1);

    const flowMeta = ((flow?.metadata as Record<string, any>) || {}) as Record<string, any>;
    const pending = (flowMeta.pendingApproval as Partial<PendingApprovalSuggestion> | null) || null;
    const collectedData = {
      ...(((flow?.collectedData as Record<string, any>) || {}) as Record<
        string,
        { value?: string; status?: string }
      >),
    };

    // Resolver classificação SEMI - PERSONNALITÉ + MÁQUINA DE INTERESSE (input explícito > editado > sugestão Fagner)
    const originalSuggestionMeta =
      (flowMeta.cwrClassificationSuggestion as
        | {
            line?: string | null;
            machineOfInterest?: string | null;
            catalogMachineId?: string | null;
            confidence?: number | null;
          }
        | undefined) || null;
    const originalSuggestedLine = normalizeCwrLineLabel(
      originalSuggestionMeta?.line ?? pending?.suggestedSemiPersonnalite ?? null,
    );
    const originalSuggestedMachine =
      (typeof originalSuggestionMeta?.machineOfInterest === "string"
        ? originalSuggestionMeta.machineOfInterest.trim() || null
        : null) ??
      (typeof pending?.suggestedMachineOfInterest === "string"
        ? pending.suggestedMachineOfInterest.trim() || null
        : null);
    const originalCatalogMachineId =
      (typeof originalSuggestionMeta?.catalogMachineId === "string"
        ? originalSuggestionMeta.catalogMachineId
        : null) ??
      (typeof pending?.suggestedCatalogMachineId === "string"
        ? pending.suggestedCatalogMachineId
        : null);
    const originalConfidence =
      typeof originalSuggestionMeta?.confidence === "number"
        ? originalSuggestionMeta.confidence
        : typeof pending?.classificationConfidence === "number"
          ? pending.classificationConfidence
          : null;

    let explicitSemiLine: CwrMachineLineLabel | null | undefined = undefined;
    if (input.semiPersonnalite !== undefined) {
      if (input.semiPersonnalite === null || String(input.semiPersonnalite).trim() === "") {
        explicitSemiLine = null;
      } else {
        const parsedLine = normalizeCwrLineLabel(input.semiPersonnalite);
        if (!parsedLine) {
          throw new IndustrialApprovalError(
            400,
            "Valor inválido para SEMI - PERSONNALITÉ. Use 'Semi', 'Personnalité', 'Ambos' ou 'Não se aplica / Indefinido'.",
          );
        }
        explicitSemiLine = parsedLine;
      }
    }
    const explicitMachine: string | null | undefined =
      input.machineOfInterest !== undefined
        ? input.machineOfInterest === null
          ? null
          : String(input.machineOfInterest).trim() || null
        : undefined;

    const finalSemiPersonnalite: CwrMachineLineLabel | null =
      explicitSemiLine !== undefined
        ? explicitSemiLine
        : normalizeCwrLineLabel(
            extractFilledCollectedValue(
              collectedData,
              "SEMI - PERSONNALITÉ",
              "SEMI - PERSONALITÉ",
              "SEMI - PERSONNALITE",
              "SEMI_PERSONNALITE",
            ),
          ) ??
          normalizeCwrLineLabel(pending?.suggestedSemiPersonnalite ?? null);

    const finalMachineOfInterest: string | null =
      explicitMachine !== undefined
        ? explicitMachine
        : extractFilledCollectedValue(
            collectedData,
            "MÁQUINA DE INTERESSE",
            "MAQUINA DE INTERESSE",
            "MÁQUINA / PEÇA / INTERESSE",
          ) ??
          (typeof pending?.suggestedMachineOfInterest === "string"
            ? pending.suggestedMachineOfInterest.trim() || null
            : null);

    const cwrRefsForTarget =
      persona.triagePolicy === "industrial"
        ? await resolveCwrCustomFieldRefs(tenantId, { executor: tx }).catch(() => null)
        : null;
    const isCommercialTargetPipeline = Boolean(
      targetPipelineId &&
        cwrRefsForTarget &&
        isCommercialClassificationPipeline(targetPipelineId, cwrRefsForTarget),
    );

    const effectiveSemiPersonnalite: CwrMachineLineLabel | null = isCommercialTargetPipeline
      ? finalSemiPersonnalite
      : null;
    const effectiveMachineOfInterest: string | null = isCommercialTargetPipeline
      ? finalMachineOfInterest
      : null;

    if (effectiveSemiPersonnalite) {
      collectedData["SEMI - PERSONNALITÉ"] = {
        value: effectiveSemiPersonnalite,
        status: "filled",
      };
    } else if (!isCommercialTargetPipeline || explicitSemiLine === null) {
      delete collectedData["SEMI - PERSONNALITÉ"];
    }

    if (effectiveMachineOfInterest) {
      collectedData["MÁQUINA DE INTERESSE"] = {
        value: effectiveMachineOfInterest,
        status: "filled",
      };
      if (
        explicitMachine !== undefined ||
        !extractFilledCollectedValue(collectedData, "MÁQUINA / PEÇA / INTERESSE")
      ) {
        collectedData["MÁQUINA / PEÇA / INTERESSE"] = {
          value: effectiveMachineOfInterest,
          status: "filled",
        };
      }
    } else if (!isCommercialTargetPipeline || explicitMachine === null) {
      delete collectedData["MÁQUINA DE INTERESSE"];
    }

    const sdrEditedClassification = Boolean(
      isCommercialTargetPipeline &&
        (flowMeta.sdrEditedClassification ||
          (explicitSemiLine !== undefined && effectiveSemiPersonnalite !== originalSuggestedLine) ||
          (explicitMachine !== undefined &&
            (effectiveMachineOfInterest || null) !== (originalSuggestedMachine || null))),
    );

    const rawTargetFunnel =
      input.targetFunnel?.trim() ||
      pending?.targetFunnel ||
      resolvedSectorName ||
      flowMeta.targetFunnel ||
      INDUSTRIAL_REVIEW_FUNNEL;
    const targetFunnel = normalizeIndustrialFunnel(rawTargetFunnel);

    // 0. Governança obrigatória R1 + R2 + R4b (tenants industriais)
    let governanceDiverged = false;
    let governanceDivergedFields: string[] = [];
    let validatedDivergenceReasonCode: string | null = null;
    let validatedDivergenceReasonLabel: string | null = null;
    let validatedDivergenceNote: string | null = input.note?.trim() || null;
    let formattedDivergenceReason: string | null = null;

    if (persona.triagePolicy === "industrial") {
      const [settingsStateForGov, allTenantSectorsForGov] = await Promise.all([
        readIndustrialSettings(tx, tenantId).catch(() => ({
          row: undefined,
          revision: 0,
          settings: { version: 1 as const, catalog: [], blockedFamilies: [], destinations: {} },
          catalogFingerprint: "",
        })),
        tx
          .select({ id: sectors.id, name: sectors.name, operatorIds: sectors.operatorIds })
          .from(sectors)
          .where(eq(sectors.tenantId, tenantId)),
      ]);

      const govDestinations: Record<
        string,
        { key: IndustrialDestinationKey; sectorId: string | null }
      > = {};
      for (const key of DESTINATION_KEYS) {
        const resolved = resolveIndustrialDestination(settingsStateForGov.settings, key).destination;
        govDestinations[key] = {
          key,
          sectorId: resolved?.sectorId || null,
        };
      }

      const govRodizioConfig = ((rodizioRow?.config as RodizioConfig | undefined) ||
        {}) as RodizioConfig;
      const govFlowOps = Array.isArray(govRodizioConfig.flowOperators)
        ? govRodizioConfig.flowOperators
        : [];
      const targetFlowOp = govFlowOps.find((op) => op.id === targetOp.id);

      const governance = evaluateIndustrialApprovalGovernance({
        suggestedSectorId: pending?.suggestedSectorId ?? null,
        suggestedSectorName: pending?.suggestedSectorName ?? null,
        suggestedTargetFunnel:
          pending?.targetFunnel ??
          (typeof flowMeta.targetFunnel === "string" ? flowMeta.targetFunnel : null),
        suggestedDestinationKey: pending?.destinationKey ?? null,
        suggestedOperatorId: pending?.suggestedOperatorId ?? null,
        suggestedSemiPersonnalite: originalSuggestedLine,
        suggestedReason:
          pending?.reason ?? (typeof flowMeta.routeReason === "string" ? flowMeta.routeReason : null),
        suggestedNeedsReview: Boolean(pending?.needsReview ?? flowMeta.needsReview),
        approvedSectorId: resolvedSectorId,
        approvedSectorName: resolvedSectorName,
        approvedTargetFunnel: targetFunnel,
        approvedOperator: {
          id: targetOp.id,
          name: targetOp.name,
          area: typeof targetFlowOp?.area === "string" ? targetFlowOp.area : null,
          funnels: Array.isArray(targetFlowOp?.funnels) ? targetFlowOp.funnels : [],
        },
        approvedSemiPersonnalite: isCommercialTargetPipeline
          ? effectiveSemiPersonnalite
          : finalSemiPersonnalite,
        isCommercialTargetPipeline: targetPipelineId ? isCommercialTargetPipeline : true,
        sectors: allTenantSectorsForGov.map((s) => ({
          id: s.id,
          name: s.name,
          operatorIds: Array.isArray(s.operatorIds) ? s.operatorIds : [],
        })),
        destinations: govDestinations,
      });

      if (governance.blocked) {
        throw new IndustrialApprovalError(
          400,
          governance.blockMessage || "Aprovação bloqueada pelas regras de linha e destino.",
          governance.blockCode || "LINE_DESTINATION_BLOCKED",
        );
      }

      governanceDiverged = governance.diverged;
      governanceDivergedFields = governance.divergedFields;

      if (governance.requiresDivergenceJustification) {
        const reasonCheck = validateApprovalDivergenceReason({
          reasonCode: input.divergenceReasonCode,
          note: input.note,
        });
        if (!reasonCheck.ok) {
          throw new IndustrialApprovalError(400, reasonCheck.error, reasonCheck.code);
        }
        validatedDivergenceReasonCode = reasonCheck.reasonCode;
        validatedDivergenceReasonLabel = reasonCheck.reasonLabel;
        validatedDivergenceNote = reasonCheck.note;
        formattedDivergenceReason = reasonCheck.formattedReason;
      } else if (input.divergenceReasonCode || input.note?.trim()) {
        const optionalCheck = validateApprovalDivergenceReason({
          reasonCode: input.divergenceReasonCode,
          note: input.note,
        });
        if (optionalCheck.ok) {
          validatedDivergenceReasonCode = optionalCheck.reasonCode;
          validatedDivergenceReasonLabel = optionalCheck.reasonLabel;
          validatedDivergenceNote = optionalCheck.note;
          formattedDivergenceReason = optionalCheck.formattedReason;
        }
      }
    }

    const clientName =
      collectedData["NOME COMPLETO"]?.value?.trim() ||
      pending?.clientName ||
      contact?.name ||
      "Cliente WhatsApp";
    const companyName =
      collectedData["EMPRESA"]?.value?.trim() || pending?.companyName || "";

    // 1. Mover card CWR (ou criar) para o Funil/Etapa aprovados + alocar operador + tarefa "Responder o contato"
    let dealResult: Awaited<ReturnType<typeof moveDealOnSdrApproval>> | null = null;
    if (targetPipelineId && targetStageId) {
      dealResult = await moveDealOnSdrApproval(tx, {
        tenantId,
        conversationId,
        contactId: contact?.id || conv.contactId || null,
        contactPhone: contact?.phone || conv.contactPhone || "",
        dealIdHint: pending?.dealId || flowMeta.localCrmDealId || null,
        targetPipelineId,
        targetStageId,
        targetOperatorId: targetOp.id,
        targetOperatorName: targetOp.name,
        targetFunnel,
        funnelStage: typeof flowMeta.funnelStage === "string" ? flowMeta.funnelStage : "Qualificação",
        clientName,
        companyName,
        collectedData,
        semiPersonnalite: isCommercialTargetPipeline
          ? explicitSemiLine !== undefined
            ? effectiveSemiPersonnalite
            : effectiveSemiPersonnalite ?? undefined
          : null,
        machineOfInterest: isCommercialTargetPipeline
          ? explicitMachine !== undefined
            ? effectiveMachineOfInterest
            : effectiveMachineOfInterest ?? undefined
          : null,
        approvedByOperatorId: actor.id,
        approvedByOperatorName: actor.name,
        divergenceReasonCode: validatedDivergenceReasonCode,
        divergenceReasonLabel: validatedDivergenceReasonLabel,
        divergenceNote: validatedDivergenceNote,
        formattedDivergenceReason,
        divergedFields: governanceDivergedFields,
      });
    }

    // 2. Transferir conversa para o operador aprovado em "meus"
    // Se o operador aprovado possuir WhatsApp Baileys dedicado, direciona diretamente para a thread dele
    // e encerra a conversa corporativa Meta preservando o histórico unificado e o vínculo CRM.
    const now = new Date();
    await setAttendanceActor(tx, tenantId, `${actor.name} (Aprovação ${persona.name})`, actor.id);

    const targetDedicatedConn = !isSiteConversationId(conversationId)
      ? await resolveOperatorDedicatedConnection(tx as any, tenantId, targetOp.id)
      : null;
    const willRedirectDedicated = Boolean(
      targetDedicatedConn && (conv.whatsappConnectionId ?? null) !== targetDedicatedConn.id,
    );

    let updatedConv: typeof conversations.$inferSelect;
    let closedSourceConv: typeof conversations.$inferSelect | null = null;
    let redirectedDedicated = false;
    const sysText = `Triagem do ${persona.name} aprovada por ${actor.name} e encaminhada para ${targetOp.name}${targetFunnel ? ` (${targetFunnel})` : ""}.${
      formattedDivergenceReason ? ` Motivo da divergência: ${formattedDivergenceReason}.` : ""
    }`;

    if (willRedirectDedicated && targetDedicatedConn) {
      const handoff = await handoffConversationAcrossChannels(tx as any, {
        tenantId,
        sourceConversation: conv,
        targetConnectionId: targetDedicatedConn.id,
        targetConnectionInfo: targetDedicatedConn,
        targetQueueState: "meus",
        targetOperatorId: targetOp.id,
        targetOperatorName: targetOp.name,
        targetSectorId: resolvedSectorId,
        targetSectorName: resolvedSectorName,
        actorOperatorId: actor.id,
        actorName: `${actor.name} (Aprovação ${persona.name})`,
        preferredDealId: dealResult?.dealId || pending?.dealId || flowMeta.localCrmDealId || null,
        sourceSystemMessageText: `${sysText} Atendimento direcionado automaticamente para o WhatsApp dedicado (${targetDedicatedConn.name}).`,
        targetSystemMessageText: `${sysText} Atendimento aberto diretamente no seu WhatsApp dedicado (${targetDedicatedConn.name}).${
          !targetDedicatedConn.isConnectedLive
            ? " Atenção: seu WhatsApp dedicado está desconectado — reconecte o QR Code para enviar mensagens."
            : ""
        }`,
        sourceMetaDetails: {
          sdrHumanApproval: true,
          approvedByOperatorId: actor.id,
          approvedByOperatorName: actor.name,
          allocatedOperatorId: targetOp.id,
          allocatedOperatorName: targetOp.name,
          targetFunnel,
        },
        targetMetaDetails: {
          sdrHumanApproval: true,
          approvedByOperatorId: actor.id,
          approvedByOperatorName: actor.name,
          allocatedOperatorId: targetOp.id,
          allocatedOperatorName: targetOp.name,
          targetFunnel,
        },
        preserveSourceOperatorId: targetOp.id,
        updateContactWallet: true,
        now,
      });
      updatedConv = handoff.targetConversation;
      closedSourceConv = handoff.sourceConversation;
      redirectedDedicated = handoff.redirected;
    } else {
      const [directUpdated] = await tx
        .update(conversations)
        .set({
          operatorId: targetOp.id,
          sectorId: resolvedSectorId,
          queueState: "meus",
          lastMessageTime: now,
          unreadCount: sql`GREATEST(COALESCE(${conversations.unreadCount}, 0), 1)`,
          version: sql`${conversations.version} + 1`,
          updatedAt: now,
        })
        .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
        .returning();
      updatedConv = directUpdated;

      if (contact) {
        await tx
          .update(contacts)
          .set({
            walletOperatorId: targetOp.id,
            responsibleName: targetOp.name,
          })
          .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contact.id)));
      }
    }

    // 3. Consumir o slot do rodízio APENAS AGORA (na aprovação humana!)
    const rodizioConfig = ((rodizioRow?.config as RodizioConfig | undefined) || {}) as RodizioConfig;
    const allFlowOps = Array.isArray(rodizioConfig.flowOperators) ? rodizioConfig.flowOperators : [];
    const todayBrt = getBrtTodayYmd();
    const matchedFlowOp = allFlowOps.find((op) => op.id === targetOp.id);
    const isOperatorAbsent = Boolean(
      (matchedFlowOp && isOperatorOnLeaveToday(matchedFlowOp, todayBrt)) ||
        normalizeTriageText(targetOp.status || "") === "ausente",
    );

    if (rodizioRow && matchedFlowOp) {
      const skippedSuggestedOpId = resolveSkippedRodizioOperatorId({
        suggestedOperatorId: pending?.suggestedOperatorId,
        approvedOperatorId: targetOp.id,
        suggestedFunnel: pending?.targetFunnel,
        approvedFunnel: targetFunnel,
      });
      const nowMs = now.getTime();
      const nextOps = allFlowOps.map((op) => {
        if (op.id === targetOp.id) {
          return {
            ...op,
            compensation: Math.max(0, Number(op.compensation || 0) - 1),
            leadsReceivedCount: Number(op.leadsReceivedCount || 0) + 1,
            recentLeads: [
              {
                chatId: updatedConv.id,
                clientName,
                receivedAt: now.toISOString(),
              },
              ...(Array.isArray(op.recentLeads) ? op.recentLeads : []).slice(0, 19),
            ],
          };
        }
        if (skippedSuggestedOpId && op.id === skippedSuggestedOpId) {
          const pruned = (Array.isArray(op.recentSkippedAt) ? op.recentSkippedAt : []).filter((ts) => {
            const ms = new Date(ts).getTime();
            return Number.isFinite(ms) && nowMs - ms <= RODIZIO_SKIP_RETENTION_MS;
          });
          return {
            ...op,
            recentSkippedAt: [now.toISOString(), ...pruned].slice(0, 20),
          };
        }
        return op;
      });
      await writeIndustrialRodizio(tx, tenantId, rodizioRow.id, {
        ...rodizioConfig,
        flowOperators: nextOps,
      });
    }

    // 4. Montar confirmação fallback para o outbox transacional (a redação natural 100% via
    //    Gemini com expediente real + feriados ocorre pós-commit para nunca segurar lock no banco).
    const confirmationText =
      input.sendClientConfirmation === false
        ? null
        : businessHoursEval.enabled && businessHoursEval.status !== "open"
          ? buildFallbackIndustrialBusinessHoursClosing(businessHoursEval, {
              operatorName: targetOp.name,
              isOperatorAbsent,
              mode: "transferred",
            })
          : industrialHandoffMessage("transferred", targetOp.name, {
              isOperatorAbsent,
            });

    // 5. Concluir ciclo da triagem (`outcome = "transferred"`) e limpar `pendingApproval`
    //    Preserva `triageAccuracy` IMUTÁVEL comparando a sugestão original do Fagner com o destino aprovado.
    const cycleIso = flow ? flow.startedAt.toISOString() : now.toISOString();
    if (flow) {
      const originalTargetFunnel =
        pending?.targetFunnel ??
        (typeof flowMeta.targetFunnel === "string" ? flowMeta.targetFunnel : null);
      const originalSectorId = pending?.suggestedSectorId ?? null;
      const originalSectorName = pending?.suggestedSectorName ?? null;
      const originalOperatorId = pending?.suggestedOperatorId ?? null;
      const originalOperatorName = pending?.suggestedOperatorName ?? null;
      const normalizeFunnelForAccuracy = (raw: string | null): string | null => {
        if (!raw) return null;
        const norm = normalizeTriageText(normalizeIndustrialFunnel(raw));
        if (!norm) return null;
        if (norm === "sdr" || norm === normalizeTriageText(INDUSTRIAL_REVIEW_FUNNEL)) {
          return normalizeTriageText(INDUSTRIAL_REVIEW_FUNNEL);
        }
        return norm;
      };
      const normOrigFunnel = normalizeFunnelForAccuracy(originalTargetFunnel);
      const normApprovedFunnel = normalizeFunnelForAccuracy(targetFunnel);
      const normOrigSector = originalSectorName ? normalizeTriageText(originalSectorName) : null;
      const normApprovedSector = resolvedSectorName ? normalizeTriageText(resolvedSectorName) : null;
      const approvalPreparedAt =
        pending?.preparedAt ??
        (typeof flowMeta.approvalPreparedAt === "string" ? flowMeta.approvalPreparedAt : null);
      const triageAccuracy = {
        version: 1 as const,
        recordedAt: now.toISOString(),
        approvalPreparedAt,
        originalSuggestion: {
          subflow: pending?.subflow ?? (typeof flowMeta.subflow === "string" ? flowMeta.subflow : null),
          targetFunnel: originalTargetFunnel,
          sectorId: originalSectorId,
          sectorName: originalSectorName,
          operatorId: originalOperatorId,
          operatorName: originalOperatorName,
          machineId:
            typeof (flowMeta.machineDecision as Record<string, unknown> | undefined)?.machineId === "string"
              ? ((flowMeta.machineDecision as Record<string, unknown>).machineId as string)
              : null,
          machineLine:
            typeof (flowMeta.machineDecision as Record<string, unknown> | undefined)?.line === "string"
              ? ((flowMeta.machineDecision as Record<string, unknown>).line as string)
              : null,
          needsReview: Boolean(pending?.needsReview ?? flowMeta.needsReview),
          highCapitalSocialAlert: Boolean(pending?.highCapitalSocialAlert),
          modelSelectionPending: Boolean(pending?.modelSelectionPending),
          semiPersonnalite: originalSuggestedLine,
          machineOfInterest: originalSuggestedMachine,
        },
        approvedOutcome: {
          targetFunnel,
          sectorId: resolvedSectorId,
          sectorName: resolvedSectorName,
          operatorId: targetOp.id,
          operatorName: targetOp.name,
          approvedByOperatorId: actor.id,
          approvedByOperatorName: actor.name,
          semiPersonnalite: effectiveSemiPersonnalite,
          machineOfInterest: effectiveMachineOfInterest,
        },
        funnelMatched: Boolean(normOrigFunnel && normApprovedFunnel && normOrigFunnel === normApprovedFunnel),
        sectorMatched: Boolean(
          (originalSectorId && resolvedSectorId && originalSectorId === resolvedSectorId) ||
            (normOrigSector && normApprovedSector && normOrigSector === normApprovedSector),
        ),
        operatorMatched: Boolean(originalOperatorId && originalOperatorId === targetOp.id),
        diverged: governanceDiverged,
        divergedFields: governanceDivergedFields,
        divergenceReasonCode: validatedDivergenceReasonCode,
        divergenceReasonLabel: validatedDivergenceReasonLabel,
        divergenceNote: validatedDivergenceNote,
        formattedDivergenceReason,
      };

      const nextMeta: Record<string, unknown> = {
        ...flowMeta,
        targetFunnel,
        handoffStatus: "transferred",
        readyForHandoff: false,
        approvalPreparedAt,
        pendingApproval: null,
        triageAccuracy,
        allocatedOperatorId: targetOp.id,
        allocatedOperatorName: targetOp.name,
        approvedBy: {
          operatorId: actor.id,
          operatorName: actor.name,
          approvedAt: now.toISOString(),
          reasonCode: validatedDivergenceReasonCode,
          reasonLabel: validatedDivergenceReasonLabel,
          note: validatedDivergenceNote,
          formattedReason: formattedDivergenceReason,
        },
        ...(dealResult
          ? {
              localCrmDealId: dealResult.dealId,
              localCrmDealTitle: dealResult.dealTitle,
              localCrmDealAction: dealResult.action,
            }
          : {}),
        handoffReceipt: {
          cycle: cycleIso,
          committedAt: now.toISOString(),
          result: {
            status: "transferred",
            operator: { id: targetOp.id, name: targetOp.name, isAbsent: isOperatorAbsent },
            deal: dealResult
              ? {
                  dealId: dealResult.dealId,
                  dealTitle: dealResult.dealTitle,
                  action: dealResult.action === "reused_within_3h" ? "reused_within_3h" : "created_new",
                  funnelId: dealResult.pipelineId,
                  stageId: dealResult.stageId,
                }
              : null,
            conversationVersion: updatedConv.version,
            sectorId: resolvedSectorId || undefined,
            ...(redirectedDedicated
              ? {
                  targetConversationId: updatedConv.id,
                  targetWhatsappConnectionId: updatedConv.whatsappConnectionId ?? null,
                }
              : {}),
          },
        },
        handoffOutbox: {
          cycle: cycleIso,
          operatorNotificationRequired: true,
          operatorNotifiedAt: null,
          clientConfirmationRequired: Boolean(confirmationText),
          clientConfirmationText: confirmationText,
          clientNotifiedAt: null,
          attempts: 0,
          nextAttemptAt: new Date(now.getTime() + 25_000).toISOString(),
        },
      };

      const [updatedFlow] = await tx
        .update(agentFlowStates)
        .set({
          collectedData: collectedData as CollectedFields,
          currentStep: "Concluído",
          outcome: "transferred",
          completedAt: now,
          lastInteractionAt: now,
          metadata: nextMeta,
        })
        .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flow.id)))
        .returning();

      if (updatedFlow) {
        await appendIndustrialJournal(tx, flow, updatedFlow, "handoff", `approved:${actor.id || "mcp"}:${now.getTime()}`);
      }
      await archiveDuplicateInProgressWhatsappFlowsForContact(tx, {
        tenantId,
        contactId: contact?.id || conv.contactId,
        winningConversationId: updatedConv.id,
        excludeConversationIds: [conv.id, updatedConv.id],
        now,
      });
    }

    // 5.1. Registrar auditoria de classificação MKT (HITL auto vs edição SDR) SOMENTE para funis comerciais
    let classificationAuditId: string | null = null;
    let classificationAuditTrigger: "hitl_auto" | "sdr_edit" | null = null;
    if (
      persona.triagePolicy === "industrial" &&
      isCommercialTargetPipeline &&
      dealResult?.dealId &&
      (effectiveSemiPersonnalite || effectiveMachineOfInterest)
    ) {
      try {
        const mktSettings = await getMarketingAuditSettings(tenantId, tx);
        if (mktSettings.enabled && mktSettings.cwrClassificationEnabled) {
          const triggerType: "hitl_auto" | "sdr_edit" = sdrEditedClassification
            ? "sdr_edit"
            : "hitl_auto";
          const auditId = `cwr-aud-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
          const confidence = sdrEditedClassification ? 1 : originalConfidence ?? 0.9;

          await tx.insert(marketingCwrClassificationAudits).values({
            id: auditId,
            tenantId,
            dealId: dealResult.dealId,
            conversationId,
            triggerType,
            status: "applied",
            previousLine: sdrEditedClassification ? originalSuggestedLine : null,
            newLine: effectiveSemiPersonnalite,
            previousMachine: sdrEditedClassification ? originalSuggestedMachine : null,
            newMachine: effectiveMachineOfInterest,
            catalogMachineId: originalCatalogMachineId,
            confidence,
            evidence: {
              source: "industrial_hitl_approval",
              targetFunnel,
              approvedByOperatorId: actor.id,
              approvedByOperatorName: actor.name,
              allocatedOperatorId: targetOp.id,
              allocatedOperatorName: targetOp.name,
              diverged: governanceDiverged,
              divergedFields: governanceDivergedFields,
              divergenceReasonCode: validatedDivergenceReasonCode,
              divergenceReasonLabel: validatedDivergenceReasonLabel,
              originalSuggestion: {
                line: originalSuggestedLine,
                machineOfInterest: originalSuggestedMachine,
                catalogMachineId: originalCatalogMachineId,
                confidence: originalConfidence,
                targetFunnel: pending?.targetFunnel ?? null,
                sectorName: pending?.suggestedSectorName ?? null,
                operatorName: pending?.suggestedOperatorName ?? null,
              },
            },
            rationale: formattedDivergenceReason
              ? `Aprovação com divergência registrada pelo SDR (${actor.name}): ${formattedDivergenceReason}`
              : sdrEditedClassification
                ? `Classificação revisada e aprovada pelo SDR (${actor.name}) no Human-in-the-Loop.`
                : `Classificação e destino do ${persona.name} confirmados integralmente pelo SDR (${actor.name}).`,
            reviewedBy: actor.id,
            reviewedAt: now,
            reviewNote: formattedDivergenceReason || validatedDivergenceNote || null,
            createdAt: now,
            updatedAt: now,
          });

          await tx
            .insert(marketingDealClassificationState)
            .values({
              tenantId,
              dealId: dealResult.dealId,
              manualLocked: false,
              lastClassifiedAt: now,
              lastTrigger: triggerType,
              lastConfidence: confidence,
              lastCatalogMachineId: originalCatalogMachineId,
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
                lastTrigger: triggerType,
                lastConfidence: confidence,
                lastCatalogMachineId: originalCatalogMachineId,
                updatedAt: now,
              },
            });

          classificationAuditId = auditId;
          classificationAuditTrigger = triggerType;
        }
      } catch (auditErr) {
        console.warn(
          "[IndustrialApproval] Falha não-bloqueante ao registrar auditoria MKT na aprovação:",
          auditErr,
        );
      }
    }

    // 6. Registrar nota de sistema na conversa (quando não redirecionada — o handoff já grava nas duas threads)
    if (!redirectedDedicated) {
      await tx.insert(messages).values({
        id: `sys-appr-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
        tenantId,
        conversationId,
        whatsappConnectionId: updatedConv.whatsappConnectionId ?? null,
        senderType: "system",
        senderName: "Sistema",
        content: sysText,
        isInternalNote: true,
        direction: "outbound",
        provider: "system",
        status: "accepted",
        metaDetails: {
          attendanceSkip: true,
          sdrHumanApproval: true,
          approvedByOperatorId: actor.id,
          approvedByOperatorName: actor.name,
          allocatedOperatorId: targetOp.id,
          allocatedOperatorName: targetOp.name,
          targetFunnel,
        },
        sentAt: now,
        updatedAt: now,
      });
    }

    return {
      conversation: updatedConv,
      closedSourceConversation: closedSourceConv,
      redirectedDedicated,
      targetDedicatedConn,
      operator: targetOp,
      sectorId: resolvedSectorId,
      targetFunnel,
      dealResult,
      clientName,
      companyName,
      contactId: contact?.id || conv.contactId || null,
      contactPhone: contact?.phone || conv.contactPhone || "",
      collectedData,
      finalSemiPersonnalite,
      finalMachineOfInterest,
      originalSuggestedLine,
      originalSuggestedMachine,
      originalCatalogMachineId,
      originalConfidence,
      classificationAuditId,
      classificationAuditTrigger,
      isOperatorAbsent,
      confirmationText,
      flowId: flow?.id || null,
      cycleIso,
      governanceDiverged,
      governanceDivergedFields,
      divergenceReasonCode: validatedDivergenceReasonCode,
      divergenceReasonLabel: validatedDivergenceReasonLabel,
      divergenceNote: validatedDivergenceNote,
      formattedDivergenceReason,
      originalSuggestedSectorName:
        pending?.suggestedSectorName || pending?.targetFunnel || null,
      originalSuggestedOperatorName: pending?.suggestedOperatorName || null,
      resolvedSectorName,
    };
  });

  // ── PÓS-COMMIT ──────────────────────────────────────────────────────────────
  const deliveredConversationId = committed.conversation.id;
  SdrDebouncer.getInstance().clearSession(conversationId);
  if (deliveredConversationId !== conversationId) {
    SdrDebouncer.getInstance().clearSession(deliveredConversationId);
  }

  try {
    const sm = SessionManager.getInstance();
    if (committed.redirectedDedicated && committed.closedSourceConversation) {
      sm.notifyPublic(tenantId, {
        type: "queue_update",
        conversationId: committed.closedSourceConversation.id,
        contactId: committed.contactId || undefined,
        contactName: committed.clientName,
        queueState: "finalizados",
        operatorId: committed.closedSourceConversation.operatorId,
        walletOperatorId: committed.operator.id,
        sectorId: committed.closedSourceConversation.sectorId,
        responsibleName: committed.operator.name,
        version: committed.closedSourceConversation.version,
      });
    }
    sm.notifyPublic(tenantId, {
      type: "chat_updated",
      chat: {
        id: deliveredConversationId,
        contactId: committed.contactId,
        queue: "meus",
        operatorId: committed.operator.id,
        walletOperatorId: committed.operator.id,
        responsibleName: committed.operator.name,
        version: committed.conversation.version,
        sectorId: committed.sectorId,
        whatsappConnectionId: committed.conversation.whatsappConnectionId ?? null,
      },
    });
    sm.notifyPublic(tenantId, {
      type: "queue_update",
      conversationId: deliveredConversationId,
      contactId: committed.contactId || undefined,
      contactName: committed.clientName,
      queueState: "meus",
      operatorId: committed.operator.id,
      walletOperatorId: committed.operator.id,
      sectorId: committed.sectorId,
      responsibleName: committed.operator.name,
      version: committed.conversation.version,
    });
    sm.notifyPublic(tenantId, {
      type: "sdr_flow_updated",
      conversationId,
      targetFunnel: committed.targetFunnel,
      outcome: "transferred",
      handoffStatus: "transferred",
    });

    // N7 — Alerta em tempo real a cada aprovação que divergir da sugestão da IA
    if (committed.governanceDiverged) {
      sm.notifyPublic(tenantId, {
        type: "triage_approval_diverged_alert",
        conversationId,
        dealId: committed.dealResult?.dealId ?? null,
        clientName: committed.clientName,
        companyName: committed.companyName,
        approvedByName: actor.name,
        divergedFields: committed.governanceDivergedFields,
        aiSuggestedSector: committed.originalSuggestedSectorName,
        sdrApprovedSector: committed.resolvedSectorName || committed.targetFunnel,
        aiSuggestedLine: committed.originalSuggestedLine,
        sdrApprovedLine: committed.finalSemiPersonnalite,
        aiSuggestedOperatorName: committed.originalSuggestedOperatorName,
        sdrApprovedOperatorName: committed.operator.name,
        formattedReason: committed.formattedDivergenceReason,
        timestamp: new Date().toISOString(),
      });
    }
  } catch (sseErr: any) {
    console.warn("[IndustrialApproval] Erro ao emitir SSE pós-aprovação:", sseErr?.message);
  }

  if (committed.governanceDiverged) {
    void import("../webhooks/dispatcher")
      .then(({ dispatchTriageApprovalDivergedWebhook }) =>
        dispatchTriageApprovalDivergedWebhook(tenantId, {
          conversationId,
          flowId: committed.flowId,
          dealId: committed.dealResult?.dealId ?? null,
          clientName: committed.clientName,
          companyName: committed.companyName || null,
          approvedByOperatorId: actor.id,
          approvedByOperatorName: actor.name,
          divergedFields: committed.governanceDivergedFields,
          aiSuggestedSector: committed.originalSuggestedSectorName,
          sdrApprovedSector: committed.resolvedSectorName || committed.targetFunnel,
          aiSuggestedLine: committed.originalSuggestedLine,
          sdrApprovedLine: committed.finalSemiPersonnalite,
          aiSuggestedOperatorName: committed.originalSuggestedOperatorName,
          sdrApprovedOperatorName: committed.operator.name,
          divergenceReasonCode: committed.divergenceReasonCode,
          divergenceReasonLabel: committed.divergenceReasonLabel,
          divergenceNote: committed.divergenceNote,
          formattedReason: committed.formattedDivergenceReason,
        }),
      )
      .catch(() => {});

    void import("../crm/action-history")
      .then(({ recordCrmAction }) =>
        recordCrmAction({
          tenantId,
          operatorId: actor.id,
          operatorName: actor.name,
          action: "sdr_approval_divergence_alert",
          entityType: "conversation",
          entityId: conversationId,
          itemCount: 1,
          details: {
            dealId: committed.dealResult?.dealId ?? null,
            clientName: committed.clientName,
            divergedFields: committed.governanceDivergedFields,
            aiSuggestedSector: committed.originalSuggestedSectorName,
            sdrApprovedSector: committed.resolvedSectorName || committed.targetFunnel,
            aiSuggestedLine: committed.originalSuggestedLine,
            sdrApprovedLine: committed.finalSemiPersonnalite,
            aiSuggestedOperatorName: committed.originalSuggestedOperatorName,
            sdrApprovedOperatorName: committed.operator.name,
            divergenceReasonCode: committed.divergenceReasonCode,
            divergenceReasonLabel: committed.divergenceReasonLabel,
            divergenceNote: committed.divergenceNote,
            formattedReason: committed.formattedDivergenceReason,
          },
        }),
      )
      .catch(() => {});
  }

  if (committed.dealResult?.dealId && committed.dealResult.pipelineId && committed.dealResult.stageId) {
    const dealEvent =
      committed.dealResult.action === "created_new" ? "deal.created" : "deal.updated";
    void import("../webhooks/dispatcher")
      .then(async ({ dispatchDealWebhook, dispatchMarketingClassificationWebhook }) => {
        await dispatchDealWebhook(tenantId, dealEvent, {
          dealId: committed.dealResult!.dealId,
          title: committed.dealResult!.dealTitle || committed.clientName,
          pipelineId: committed.dealResult!.pipelineId,
          stageId: committed.dealResult!.stageId,
          status: "open",
          operatorId: committed.operator.id,
          contactId: committed.contactId,
          actorOperatorId: actor.id,
          origin: "sdr_human_approval",
          changedFields: dealEvent === "deal.updated" ? ["pipelineId", "stageId", "operatorId"] : undefined,
          machineLine: committed.finalSemiPersonnalite,
          machineOfInterest: committed.finalMachineOfInterest,
        });
        if (committed.classificationAuditId && committed.classificationAuditTrigger) {
          await dispatchMarketingClassificationWebhook(tenantId, {
            auditId: committed.classificationAuditId,
            dealId: committed.dealResult!.dealId,
            conversationId,
            triggerType: committed.classificationAuditTrigger,
            status: "applied",
            previousLine:
              committed.classificationAuditTrigger === "sdr_edit"
                ? committed.originalSuggestedLine
                : null,
            newLine: committed.finalSemiPersonnalite,
            previousMachine:
              committed.classificationAuditTrigger === "sdr_edit"
                ? committed.originalSuggestedMachine
                : null,
            newMachine: committed.finalMachineOfInterest,
            catalogMachineId: committed.originalCatalogMachineId,
            confidence:
              committed.classificationAuditTrigger === "sdr_edit"
                ? 1
                : committed.originalConfidence ?? 0.9,
            reviewedBy: actor.id,
            timestamp: new Date().toISOString(),
          });
        }
      })
      .catch(() => {});
  }

  let clientNotified = false;
  if (committed.confirmationText) {
    try {
      const isSiteConv = isSiteConversationId(conversationId);
      const activeProvider = isSiteConv
        ? "livechat"
        : await resolveConfiguredWhatsappProvider(tenantId).catch(() => null);
      const metaWindow =
        !isSiteConv && activeProvider === "meta"
          ? await getMetaServiceWindow(tenantId, conversationId)
          : { open: true, expiresAt: null };
      if (
        shouldSkipApprovalConfirmationForMetaWindow({
          isSiteConversation: isSiteConv,
          activeProvider,
          metaWindowOpen: metaWindow.open,
        })
      ) {
        console.info(
          `[IndustrialApproval][${tenantId}] ⏸️ Janela Meta 24h encerrada para ${conversationId} (exp=${metaWindow.expiresAt || "n/a"}); omitindo confirmação hconf-* em texto livre e registrando nota interna para ${committed.operator.name}.`,
        );
        const noteId = `note-hconf-24h-${crypto
          .createHash("sha256")
          .update(`${tenantId}:${conversationId}:${committed.flowId || "manual"}:${committed.cycleIso}`)
          .digest("hex")
          .slice(0, 28)}`;
        await database
          .insert(messages)
          .values({
            id: noteId,
            tenantId,
            conversationId,
            senderType: "system",
            senderName: `${persona.name} (Aprovação SDR)`,
            content: `⚠️ Janela de 24h da Meta encerrada — a confirmação automática de transferência para ${committed.operator.name} foi omitida para evitar falha de entrega. Inicie o contato enviando um Template Meta oficial aprovado.`,
            isInternalNote: true,
            provider: "internal",
            direction: "outbound",
            status: "delivered",
            sentAt: new Date(),
            updatedAt: new Date(),
          })
          .onConflictDoNothing();
      } else {
        const finalConfirmationText =
          businessHoursEval.enabled && businessHoursEval.status !== "open"
            ? await composeIndustrialTransferNoticeWithGemini({
                tenantId,
                conversationId,
                aiPersona: persona,
                operatorName: committed.operator.name,
                isOperatorAbsent: committed.isOperatorAbsent,
                clientName: committed.clientName,
                targetFunnel: committed.targetFunnel,
                businessHours: businessHoursEval,
              })
            : committed.confirmationText;
        const idempotencyMessageId = committed.flowId
          ? deterministicIndustrialHandoffConfirmMessageId(tenantId, committed.flowId, committed.cycleIso)
          : `hconf-appr-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
        const sendRes = await sendSdrChannelText({
          tenantId,
          conversationId,
          phone: committed.contactPhone,
          text: finalConfirmationText,
          idempotencyMessageId,
          expectedOperatorId: committed.operator.id,
        });
        clientNotified = Boolean(sendRes.sent);
      }
    } catch (sendErr: any) {
      console.warn("[IndustrialApproval] Falha ao enviar confirmação ao cliente:", sendErr?.message);
    }
  }

  let operatorNotified = false;
  try {
    const { recordCommercialTransfer } = await import("../commercial/tma");
    await recordCommercialTransfer(
      tenantId,
      deliveredConversationId,
      committed.operator.id,
      committed.conversation.version ?? 1,
      new Date(),
    );
  } catch (tmaErr: any) {
    console.warn("[IndustrialApproval] Falha não-crítica ao registrar TMA de transferência:", tmaErr?.message);
  }
  try {
    operatorNotified = await notifyOperatorLeadTransferred({
      tenantId,
      operatorId: committed.operator.id,
      operatorName: committed.operator.name,
      conversationId: deliveredConversationId,
      clientName: committed.clientName,
      company: committed.companyName,
      machine:
        committed.collectedData?.["MÁQUINA / PEÇA / INTERESSE"]?.value ||
        committed.collectedData?.["MODELO DA MÁQUINA"]?.value ||
        null,
      interest:
        committed.collectedData?.["MÁQUINA / PEÇA / INTERESSE"]?.value ||
        committed.targetFunnel ||
        "",
      targetFunnel: committed.targetFunnel,
      dealId: committed.dealResult?.dealId || null,
      dealTitle: committed.dealResult?.dealTitle || null,
      taskId: committed.dealResult?.taskId || null,
      taskTitle: committed.dealResult?.taskTitle || null,
      temperature: "quente",
      transferSource: "sdr_auto",
      transferredBy: actor.name,
      cycle: committed.cycleIso,
      collectedData: committed.collectedData,
    });
  } catch (notifErr: any) {
    console.warn("[IndustrialApproval] Falha ao notificar operador:", notifErr?.message);
  }

  // Marcar outbox pós-commit como entregue
  if (committed.flowId && (clientNotified || operatorNotified)) {
    try {
      const nowIso = new Date().toISOString();
      const patch: Record<string, string> = {};
      if (clientNotified) patch.clientNotifiedAt = nowIso;
      if (operatorNotified) patch.operatorNotifiedAt = nowIso;
      await database
        .update(agentFlowStates)
        .set({
          metadata: sql`jsonb_set(${agentFlowStates.metadata}, '{handoffOutbox}', COALESCE(${agentFlowStates.metadata}->'handoffOutbox', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)`,
        })
        .where(
          and(
            eq(agentFlowStates.tenantId, tenantId),
            eq(agentFlowStates.id, committed.flowId),
          ),
        );
    } catch {
      // Não bloqueia resposta
    }
  }

  return {
    success: true,
    conversationId: deliveredConversationId,
    sourceConversationId: conversationId,
    redirected: committed.redirectedDedicated,
    whatsappConnectionId: committed.conversation.whatsappConnectionId ?? null,
    targetConnectionName: committed.targetDedicatedConn?.name ?? null,
    targetConnectionDisconnected: Boolean(
      committed.targetDedicatedConn && !committed.targetDedicatedConn.isConnectedLive,
    ),
    operator: committed.operator,
    sectorId: committed.sectorId,
    deal: committed.dealResult,
    clientNotified,
    operatorNotified,
  };
}

export interface DismissIndustrialTriageInput {
  conversationId: string;
  reason?: string | null;
  finishConversation?: boolean;
  dealAction?: "keep" | "mark_lost" | "move_stage";
  targetPipelineId?: string | null;
  targetStageId?: string | null;
}

/**
 * Ação "Concluir sem Transferir" (currículos, fornecedores, spam ou leads desqualificados):
 * encerra a triagem, oculta imediatamente do Kanban ativo do Fagner e opcionalmente
 * finaliza a conversa e marca/move o card CRM.
 */
export async function completeIndustrialTriageWithoutTransfer(
  database: IndustrialDatabase,
  tenantId: string,
  actor: ApprovalActor,
  input: DismissIndustrialTriageInput,
) {
  assertApprovalPermission(actor);
  const { conversationId } = input;
  if (!conversationId) {
    throw new IndustrialApprovalError(400, "conversationId é obrigatório.");
  }

  const persona = getAiPersona(tenantId);
  const finishConv = input.finishConversation !== false;
  const reasonText = input.reason?.trim() || "Concluído sem transferência pelo SDR";

  const result = await database.transaction(async (tx) => {
    const [conv] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
      .for("update");
    if (!conv) {
      throw new IndustrialApprovalError(404, "Atendimento não encontrado.");
    }

    const now = new Date();
    const [flow] = await tx
      .select()
      .from(agentFlowStates)
      .where(
        and(
          eq(agentFlowStates.tenantId, tenantId),
          eq(agentFlowStates.conversationId, conversationId),
          eq(agentFlowStates.agentType, "sdr"),
        ),
      )
      .orderBy(desc(agentFlowStates.startedAt), desc(agentFlowStates.id))
      .for("update")
      .limit(1);

    if (flow) {
      const meta = (flow.metadata as Record<string, unknown>) || {};
      const [updatedFlow] = await tx
        .update(agentFlowStates)
        .set({
          outcome: "completed",
          currentStep: "Concluído (Sem Transferência)",
          completedAt: now,
          lastInteractionAt: now,
          metadata: {
            ...meta,
            handoffStatus: "resolved",
            readyForHandoff: false,
            pendingApproval: null,
            dismissedBy: {
              operatorId: actor.id,
              operatorName: actor.name,
              reason: reasonText,
              at: now.toISOString(),
            },
          },
        })
        .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flow.id)))
        .returning();

      if (updatedFlow) {
        await appendIndustrialJournal(tx, flow, updatedFlow, "handoff", `dismiss:${actor.id || "mcp"}:${now.getTime()}`);
      }
    }

    let updatedConv = conv;
    if (finishConv && conv.queueState !== "finalizados") {
      await setAttendanceActor(tx, tenantId, `${actor.name} (Concluiu triagem ${persona.name})`, actor.id);
      const [row] = await tx
        .update(conversations)
        .set({
          queueState: "finalizados",
          operatorId: null,
          version: sql`${conversations.version} + 1`,
          updatedAt: now,
        })
        .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
        .returning();
      if (row) updatedConv = row;
    }

    // Ação opcional no card CRM vinculado
    let dismissedDealSnapshot: {
      dealId: string;
      title: string;
      pipelineId: string;
      stageId: string;
      previousPipelineId: string;
      previousStageId: string;
      previousStatus: string;
      status: string;
      operatorId: string | null;
      accountId: string | null;
      lossReason: string | null;
      markedLost: boolean;
    } | null = null;

    if (input.dealAction === "mark_lost" || input.dealAction === "move_stage") {
      const [linked] = await tx
        .select({ deal: crmDeals })
        .from(crmConversationDeals)
        .innerJoin(
          crmDeals,
          and(eq(crmDeals.id, crmConversationDeals.dealId), eq(crmDeals.tenantId, tenantId)),
        )
        .where(
          and(
            eq(crmConversationDeals.tenantId, tenantId),
            eq(crmConversationDeals.conversationId, conversationId),
            eq(crmConversationDeals.isActive, true),
            eq(crmDeals.status, "open"),
          ),
        )
        .orderBy(desc(crmDeals.updatedAt))
        .limit(1);

      if (linked?.deal) {
        if (input.dealAction === "mark_lost") {
          await tx
            .update(crmDeals)
            .set({
              status: "lost",
              lossReason: reasonText,
              lostAt: now,
              closedAt: now,
              version: sql`${crmDeals.version} + 1`,
              updatedAt: now,
            })
            .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, linked.deal.id)));

          dismissedDealSnapshot = {
            dealId: linked.deal.id,
            title: linked.deal.title,
            pipelineId: linked.deal.pipelineId,
            stageId: linked.deal.stageId,
            previousPipelineId: linked.deal.pipelineId,
            previousStageId: linked.deal.stageId,
            previousStatus: linked.deal.status,
            status: "lost",
            operatorId: linked.deal.operatorId ?? null,
            accountId: linked.deal.accountId ?? null,
            lossReason: reasonText || null,
            markedLost: true,
          };

          await tx.insert(crmDealEvents).values({
            id: `ev-dismiss-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
            tenantId,
            dealId: linked.deal.id,
            eventType: "status_changed",
            fromStatus: linked.deal.status,
            toStatus: "lost",
            operatorId: actor.id,
            metadata: {
              origin: "sdr_human_dismiss",
              reason: reasonText,
              actorName: actor.name,
              conversationId,
            },
            createdAt: now,
          });
        } else if (input.targetPipelineId && input.targetStageId) {
          const dismissServiceInit = await resolveServiceDealInitializationInTx(tx, {
            tenantId,
            pipelineId: input.targetPipelineId,
            stageId: input.targetStageId,
            now,
            existingProtocolNumber: linked.deal.protocolNumber,
            existingServicePriority: linked.deal.servicePriority,
            existingSlaDueAt: linked.deal.slaDueAt,
            dealStatus: linked.deal.status,
          });
          await tx
            .update(crmDeals)
            .set({
              pipelineId: input.targetPipelineId,
              stageId: input.targetStageId,
              ...dismissServiceInit.patch,
              version: sql`${crmDeals.version} + 1`,
              updatedAt: now,
            })
            .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, linked.deal.id)));

          dismissedDealSnapshot = {
            dealId: linked.deal.id,
            title: linked.deal.title,
            pipelineId: input.targetPipelineId,
            stageId: input.targetStageId,
            previousPipelineId: linked.deal.pipelineId,
            previousStageId: linked.deal.stageId,
            previousStatus: linked.deal.status,
            status: linked.deal.status,
            operatorId: linked.deal.operatorId ?? null,
            accountId: linked.deal.accountId ?? null,
            lossReason: null,
            markedLost: false,
          };

          await tx.insert(crmDealEvents).values({
            id: `ev-dismiss-mv-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
            tenantId,
            dealId: linked.deal.id,
            eventType: "stage_changed",
            fromStageId: linked.deal.stageId,
            toStageId: input.targetStageId,
            operatorId: actor.id,
            metadata: {
              origin: "sdr_human_dismiss",
              reason: reasonText,
              actorName: actor.name,
              conversationId,
            },
            createdAt: now,
          });
        }
      }
    }

    await tx.insert(messages).values({
      id: `sys-dismiss-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      tenantId,
      conversationId,
      senderType: "system",
      senderName: "Sistema",
      content: `Triagem concluída sem transferência por ${actor.name}${reasonText ? ` — ${reasonText}` : ""}.`,
      isInternalNote: true,
      direction: "outbound",
      provider: "system",
      status: "accepted",
      metaDetails: { attendanceSkip: true, sdrHumanDismiss: true, reason: reasonText },
      sentAt: now,
      updatedAt: now,
    });

    return { conversation: updatedConv, dismissedDealSnapshot };
  });

  SdrDebouncer.getInstance().clearSession(conversationId);

  try {
    const sm = SessionManager.getInstance();
    sm.notifyPublic(tenantId, {
      type: "queue_update",
      conversationId,
      queueState: result.conversation.queueState,
      operatorId: result.conversation.operatorId,
      version: result.conversation.version,
    });
    sm.notifyPublic(tenantId, {
      type: "sdr_flow_updated",
      conversationId,
      outcome: "completed",
      handoffStatus: "resolved",
    });
  } catch {
    // Não bloqueia resposta
  }

  if (result.dismissedDealSnapshot) {
    const snap = result.dismissedDealSnapshot;
    const payload = {
      dealId: snap.dealId,
      title: snap.title,
      pipelineId: snap.pipelineId,
      stageId: snap.stageId,
      status: snap.status,
      operatorId: snap.operatorId,
      accountId: snap.accountId,
      previousPipelineId: snap.previousPipelineId,
      previousStageId: snap.previousStageId,
      previousStatus: snap.previousStatus,
      lossReason: snap.lossReason,
      actorOperatorId: actor.id,
      origin: "sdr_human_dismiss",
      changedFields: snap.markedLost ? ["status", "lossReason"] : ["pipelineId", "stageId"],
    };
    void import("../webhooks/dispatcher")
      .then(({ dispatchDealWebhook }) => {
        void dispatchDealWebhook(tenantId, "deal.updated", payload).catch(() => {});
        if (snap.markedLost) {
          void dispatchDealWebhook(tenantId, "deal.lost", payload).catch(() => {});
        }
      })
      .catch(() => {});
  }

  return { success: true, conversationId, queueState: result.conversation.queueState };
}

/**
 * Ação "Assumir Manualmente": o próprio SDR assume o atendimento em `meus`,
 * encerra o ciclo de automação do Fagner e oculta do Kanban ativo.
 */
export async function assumeIndustrialTriageManually(
  database: IndustrialDatabase,
  tenantId: string,
  actor: ApprovalActor,
  conversationId: string,
) {
  assertApprovalPermission(actor);
  if (!conversationId) {
    throw new IndustrialApprovalError(400, "conversationId é obrigatório.");
  }
  if (!actor.id) {
    throw new IndustrialApprovalError(400, "Um operador válido é obrigatório para assumir a triagem manualmente.");
  }
  const actorId = actor.id;

  const persona = getAiPersona(tenantId);

  const result = await database.transaction(async (tx) => {
    const [conv] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
      .for("update");
    if (!conv) {
      throw new IndustrialApprovalError(404, "Atendimento não encontrado.");
    }

    const now = new Date();
    await ensureCwrDealOnContacting(tx, {
      tenantId,
      conversationId,
      contactId: conv.contactId,
      actorName: actor.name,
    });

    await setAttendanceActor(tx, tenantId, actor.name, actorId);
    const [updatedConv] = await tx
      .update(conversations)
      .set({
        operatorId: actorId,
        queueState: "meus",
        lastMessageTime: now,
        version: sql`${conversations.version} + 1`,
        updatedAt: now,
      })
      .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
      .returning();

    if (conv.contactId) {
      await tx
        .update(contacts)
        .set({
          walletOperatorId: actorId,
          responsibleName: actor.name,
        })
        .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, conv.contactId)));
    }

    const [flow] = await tx
      .select()
      .from(agentFlowStates)
      .where(
        and(
          eq(agentFlowStates.tenantId, tenantId),
          eq(agentFlowStates.conversationId, conversationId),
          eq(agentFlowStates.agentType, "sdr"),
        ),
      )
      .orderBy(desc(agentFlowStates.startedAt), desc(agentFlowStates.id))
      .for("update")
      .limit(1);

    if (flow) {
      const meta = (flow.metadata as Record<string, unknown>) || {};
      const [updatedFlow] = await tx
        .update(agentFlowStates)
        .set({
          outcome: "transferred",
          currentStep: "Assumido Manualmente",
          completedAt: now,
          lastInteractionAt: now,
          metadata: {
            ...meta,
            handoffStatus: "superseded",
            readyForHandoff: false,
            pendingApproval: null,
            allocatedOperatorId: actorId,
            allocatedOperatorName: actor.name,
          },
        })
        .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flow.id)))
        .returning();

      if (updatedFlow) {
        await appendIndustrialJournal(tx, flow, updatedFlow, "handoff", `assume:${actorId}:${now.getTime()}`);
      }
    }

    await tx.insert(messages).values({
      id: `sys-assume-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      tenantId,
      conversationId,
      senderType: "system",
      senderName: "Sistema",
      content: `Atendimento assumido manualmente por ${actor.name} (triagem ${persona.name} encerrada).`,
      isInternalNote: true,
      direction: "outbound",
      provider: "system",
      status: "accepted",
      metaDetails: { attendanceSkip: true, sdrManualAssume: true, operatorId: actorId },
      sentAt: now,
      updatedAt: now,
    });

    return { conversation: updatedConv };
  });

  SdrDebouncer.getInstance().clearSession(conversationId);

  try {
    const sm = SessionManager.getInstance();
    sm.notifyPublic(tenantId, {
      type: "chat_updated",
      chat: {
        id: conversationId,
        contactId: result.conversation.contactId,
        queue: "meus",
        operatorId: actorId,
        walletOperatorId: actorId,
        responsibleName: actor.name,
        version: result.conversation.version,
        sectorId: result.conversation.sectorId,
      },
    });
    sm.notifyPublic(tenantId, {
      type: "queue_update",
      conversationId,
      queueState: "meus",
      operatorId: actorId,
      walletOperatorId: actorId,
      responsibleName: actor.name,
      version: result.conversation.version,
    });
    sm.notifyPublic(tenantId, {
      type: "sdr_flow_updated",
      conversationId,
      outcome: "transferred",
      handoffStatus: "superseded",
    });
  } catch {
    // Não bloqueia resposta
  }

  return { success: true, conversationId, operatorId: actorId };
}

/**
 * Ação rápida "Ocultar" no Painel SDR para atendimentos informativos não-lead
 * (Currículos → Sólides / Fornecedores e Parcerias → adm@tecfag.com.br):
 * o SDR apenas bate o olho e oculta em 1 clique, sem fluxo de aprovação ou transferência.
 * Garante também que a conversa permaneça finalizada e encerrada caso ainda esteja em automação.
 */
export async function hideIndustrialInformativeTriage(
  database: IndustrialDatabase,
  tenantId: string,
  actor: ApprovalActor,
  conversationId: string,
) {
  assertApprovalPermission(actor);
  if (!conversationId) {
    throw new IndustrialApprovalError(400, "conversationId é obrigatório.");
  }

  const persona = getAiPersona(tenantId);

  const result = await database.transaction(async (tx) => {
    const [conv] = await tx
      .select()
      .from(conversations)
      .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
      .for("update");
    if (!conv) {
      throw new IndustrialApprovalError(404, "Atendimento não encontrado.");
    }

    const now = new Date();
    const [flow] = await tx
      .select()
      .from(agentFlowStates)
      .where(
        and(
          eq(agentFlowStates.tenantId, tenantId),
          eq(agentFlowStates.conversationId, conversationId),
          eq(agentFlowStates.agentType, "sdr"),
        ),
      )
      .orderBy(desc(agentFlowStates.startedAt), desc(agentFlowStates.id))
      .for("update")
      .limit(1);

    let subflow: string | null = null;
    if (flow) {
      const meta = (flow.metadata as Record<string, unknown>) || {};
      subflow = typeof meta.subflow === "string" ? meta.subflow : null;
      const [updatedFlow] = await tx
        .update(agentFlowStates)
        .set({
          outcome: "completed",
          currentStep: flow.currentStep || "Concluído (Informativo)",
          completedAt: flow.completedAt || now,
          lastInteractionAt: now,
          metadata: {
            ...meta,
            funnelStage: "outros",
            handoffStatus: "resolved",
            readyForHandoff: false,
            pendingApproval: null,
            informativeAutoClosed: true,
            sdrHidden: true,
            sdrHiddenBy: {
              operatorId: actor.id,
              operatorName: actor.name,
              at: now.toISOString(),
            },
          },
        })
        .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flow.id)))
        .returning();

      if (updatedFlow) {
        await appendIndustrialJournal(
          tx,
          flow,
          updatedFlow,
          "handoff",
          `hide:${actor.id || "sdr"}:${now.getTime()}`,
        );
      }
    }

    let updatedConv = conv;
    let queueChanged = false;
    if (!conv.operatorId && conv.queueState === "automacao") {
      await setAttendanceActor(tx, tenantId, `${actor.name} (Ocultou informativo ${persona.name})`, actor.id);
      const [row] = await tx
        .update(conversations)
        .set({
          queueState: "finalizados",
          operatorId: null,
          unreadCount: 0,
          version: sql`${conversations.version} + 1`,
          updatedAt: now,
        })
        .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
        .returning();
      if (row) {
        updatedConv = row;
        queueChanged = true;
      }
    }

    return { conversation: updatedConv, queueChanged, subflow };
  });

  SdrDebouncer.getInstance().clearSession(conversationId);

  try {
    const sm = SessionManager.getInstance();
    if (result.queueChanged) {
      sm.notifyPublic(tenantId, {
        type: "queue_update",
        conversationId,
        queueState: result.conversation.queueState,
        operatorId: result.conversation.operatorId,
        unreadCount: 0,
        version: result.conversation.version,
      });
    }
    sm.notifyPublic(tenantId, {
      type: "sdr_flow_updated",
      conversationId,
      funnelStage: "outros",
      subflow: result.subflow,
      outcome: "completed",
      handoffStatus: "resolved",
      sdrHidden: true,
    });
  } catch {
    // Não bloqueia resposta
  }

  return {
    success: true,
    conversationId,
    hidden: true,
    queueState: result.conversation.queueState,
  };
}
