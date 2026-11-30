import { normalizeIndustrialFunnel, normalizeTriageText } from "./industrial-policy.ts";
import type {
  IndustrialDestinationKey,
  IndustrialSectorDestination,
  IndustrialSettings,
} from "./industrial-settings.ts";

export const INDUSTRIAL_SETTINGS_UPDATED_EVENT = "industrial-settings-updated";
export const INDUSTRIAL_RODIZIO_UPDATED_EVENT = "industrial-rodizio-updated";

export interface IndustrialSettingsUpdatedDetail {
  tenantId: string;
  revision: number;
  settings: IndustrialSettings;
}

export function emitIndustrialSettingsUpdated(detail: IndustrialSettingsUpdatedDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<IndustrialSettingsUpdatedDetail>(INDUSTRIAL_SETTINGS_UPDATED_EVENT, { detail }),
  );
}

export function emitIndustrialRodizioUpdated(tenantId: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ tenantId: string }>(INDUSTRIAL_RODIZIO_UPDATED_EVENT, {
      detail: { tenantId },
    }),
  );
}

export const FLOW_AREA_TO_DESTINATION_KEY: Record<string, IndustrialDestinationKey> = {
  maquinas: "MAQUINAS",
  personalite: "PERSONNALITE",
  pecas: "PECAS",
  financeiro: "FINANCEIRO",
  tecnica: "3_AT",
  pos_venda: "POS_VENDA",
  outros: "REVIEW",
  sdr: "REVIEW",
};

export const DESTINATION_KEY_TO_FLOW_AREAS: Record<IndustrialDestinationKey, readonly string[]> = {
  MAQUINAS: ["maquinas"],
  PERSONNALITE: ["personalite"],
  PECAS: ["pecas"],
  FINANCEIRO: ["financeiro"],
  "3_AT": ["tecnica", "assistencia_tecnica"],
  POS_VENDA: ["pos_venda"],
  REVIEW: ["outros", "sdr"],
};

export const DESTINATION_KEY_TO_FUNNEL_ALIASES: Record<
  IndustrialDestinationKey,
  readonly string[]
> = {
  MAQUINAS: ["Máquinas"],
  PERSONNALITE: ["Personnalité"],
  PECAS: ["Peças"],
  FINANCEIRO: ["Financeiro", "Fin. Boleto", "Fin. Nota Fiscal"],
  "3_AT": ["Assistência Técnica"],
  POS_VENDA: ["Pós-Venda", "Pós-Venda Geral", "Pós-Venda Rastreio", "Pós-Venda - NF do Pedido"],
  REVIEW: ["Análise e revisão humana"],
};

export function mapFlowAreaIdToDestinationKey(areaId: string): IndustrialDestinationKey | null {
  const key = String(areaId || "")
    .trim()
    .toLowerCase();
  return FLOW_AREA_TO_DESTINATION_KEY[key] || null;
}

export interface ApprovalSectorOption {
  id: string;
  name: string;
  operatorIds: string[];
}

export interface ApprovalOperatorOption {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  avatar: string | null;
  area?: string | null;
  funnels: string[];
  isParticipating: boolean;
  isOnLeave: boolean;
  leadsReceivedCount: number;
  compensation: number;
  activeChatsNow: number;
  dedicatedConnection?: {
    id: string;
    name: string;
    phone: string | null;
    status: string;
    isConnectedLive: boolean;
  } | null;
}

export interface ApprovalDestinationOption {
  key: string;
  label: string;
  sectorId: string | null;
  pipelineId: string | null;
  stageId: string | null;
}

export interface ApprovalPipelineOption {
  id: string;
  name: string;
  color?: string | null;
}

export interface ApprovalStageOption {
  id: string;
  name: string;
  pipelineId: string;
  orderIndex?: number;
}

function norm(value: string | null | undefined): string {
  return normalizeTriageText(String(value || ""));
}

function inferDestinationKeysFromSectorName(sectorName: string): IndustrialDestinationKey[] {
  const n = norm(sectorName);
  if (!n) return [];
  const keys: IndustrialDestinationKey[] = [];
  if (n.includes("maquina")) keys.push("MAQUINAS");
  if (n.includes("personnalite") || n.includes("personalite")) keys.push("PERSONNALITE");
  if (n.includes("peca")) keys.push("PECAS");
  if (n.includes("financeiro") || n.includes("cobranca")) keys.push("FINANCEIRO");
  if (n.includes("suporte") || n.includes("assistencia") || n.includes("tecnic")) keys.push("3_AT");
  if (n.includes("pos venda") || n.includes("pos-venda")) keys.push("POS_VENDA");
  if (n === "sdr" || n.includes("analise") || n.includes("revisao")) keys.push("REVIEW");
  return keys;
}

export function isOperatorActiveInFlow(
  op: Pick<ApprovalOperatorOption, "isParticipating" | "isOnLeave" | "status">,
): boolean {
  if (!op.isParticipating) return false;
  if (op.isOnLeave) return false;
  if (norm(op.status) === "ausente") return false;
  return true;
}

function operatorLoadScore(
  op: Pick<ApprovalOperatorOption, "leadsReceivedCount" | "compensation">,
): number {
  return Number(op.leadsReceivedCount || 0) - Number(op.compensation || 0);
}

export interface FilteredApprovalOperatorItem {
  operator: ApprovalOperatorOption;
  inSector: boolean;
  matchesFlowArea: boolean;
  isActiveInFlow: boolean;
  isEligibleForSectorFlow: boolean;
  isDirectRequestMatch: boolean;
}

export interface FilterApprovalOperatorsResult {
  visibleItems: FilteredApprovalOperatorItem[];
  eligibleItems: FilteredApprovalOperatorItem[];
  eligibleCount: number;
  totalOperatorsCount: number;
  hiddenCount: number;
  hasMappedFlowArea: boolean;
  isEmptyDueToNoFlow: boolean;
  recommendedOperatorId: string;
}

/**
 * Filtra e ordena os operadores elegíveis para o setor selecionado na Aprovação SDR.
 *
 * Regras (alinhadas ao /grill-me):
 * - Modo padrão (`showAll = false`): exibe apenas operadores ATIVOS no Fluxo (`isParticipating && !isOnLeave && status !== "ausente"`)
 *   que pertençam ao setor selecionado OU estejam configurados no fluxo/pasta correspondente àquela área
 *   (ex.: Raiane Aguiar está no setor Suporte Técnico mas participa do fluxo Pós-Venda).
 * - Se o operador foi explicitamente pedido por nome (`isDirectOperatorRequest`), ele é preservado visível
 *   mesmo fora do fluxo/ausente para não sumir da tela de aprovação.
 * - Modo expandido (`showAll = true`): exibe todos os operadores do tenant priorizando elegíveis do fluxo,
 *   depois demais membros do setor, depois demais operadores.
 */
export function filterApprovalOperatorsForSector(params: {
  sectorId: string;
  destinationKey?: string | null;
  sectors: ApprovalSectorOption[];
  operators: ApprovalOperatorOption[];
  destinations: Record<string, ApprovalDestinationOption>;
  showAll: boolean;
  suggestedOperatorId?: string | null;
  isDirectOperatorRequest?: boolean;
}): FilterApprovalOperatorsResult {
  const {
    sectorId,
    destinationKey,
    sectors,
    operators,
    destinations,
    showAll,
    suggestedOperatorId,
    isDirectOperatorRequest = false,
  } = params;

  const selectedSector = sectors.find((s) => s.id === sectorId) || null;
  const sectorMemberIds = new Set(selectedSector?.operatorIds || []);

  // Identifica quais destinos/áreas oficiais de Fluxos correspondem ao setor escolhido
  const matchedDestKeys = new Set<IndustrialDestinationKey>();
  if (sectorId) {
    for (const dest of Object.values(destinations || {})) {
      if (dest.sectorId === sectorId && dest.key in DESTINATION_KEY_TO_FLOW_AREAS) {
        matchedDestKeys.add(dest.key as IndustrialDestinationKey);
      }
    }
    if (matchedDestKeys.size === 0 && selectedSector) {
      for (const inferred of inferDestinationKeysFromSectorName(selectedSector.name)) {
        matchedDestKeys.add(inferred);
      }
    }
  } else if (destinationKey && destinationKey in DESTINATION_KEY_TO_FLOW_AREAS) {
    matchedDestKeys.add(destinationKey as IndustrialDestinationKey);
  }

  const targetAreaIds = new Set<string>();
  const targetFunnelsNorm = new Set<string>();
  for (const key of matchedDestKeys) {
    for (const areaId of DESTINATION_KEY_TO_FLOW_AREAS[key]) {
      targetAreaIds.add(areaId.toLowerCase());
    }
    for (const funnelName of DESTINATION_KEY_TO_FUNNEL_ALIASES[key]) {
      targetFunnelsNorm.add(norm(normalizeIndustrialFunnel(funnelName)));
      targetFunnelsNorm.add(norm(funnelName));
    }
    const configuredDest = destinations?.[key];
    if (configuredDest?.label) {
      targetFunnelsNorm.add(norm(normalizeIndustrialFunnel(configuredDest.label)));
      targetFunnelsNorm.add(norm(configuredDest.label));
    }
  }

  const hasMappedFlowArea = matchedDestKeys.size > 0;

  const enriched: FilteredApprovalOperatorItem[] = operators.map((op) => {
    const inSector = sectorMemberIds.has(op.id);
    const activeInFlow = isOperatorActiveInFlow(op);
    const opFunnels = Array.isArray(op.funnels) ? op.funnels : [];
    const opArea = String(op.area || "")
      .trim()
      .toLowerCase();

    const matchesFunnel = opFunnels.some((fn) => {
      const fNorm = norm(fn);
      const fCanonical = norm(normalizeIndustrialFunnel(fn));
      return targetFunnelsNorm.has(fNorm) || targetFunnelsNorm.has(fCanonical);
    });
    const matchesArea = Boolean(opArea && targetAreaIds.has(opArea));
    const matchesFlowArea = hasMappedFlowArea ? matchesFunnel || matchesArea : false;

    let isEligibleForSectorFlow = false;
    if (activeInFlow) {
      if (!sectorId && !hasMappedFlowArea) {
        // Sem setor selecionado ainda: qualquer operador ativo em fluxo é elegível
        isEligibleForSectorFlow = true;
      } else if (hasMappedFlowArea) {
        // Para setores mapeados a áreas do Fluxo: exige vínculo ao funil/área daquela pasta,
        // OU estar no setor sem funis específicos restritos a outra área.
        isEligibleForSectorFlow =
          matchesFlowArea || (inSector && opFunnels.length === 0 && !opArea);
      } else {
        // Setor extra sem pasta oficial em Fluxos (ex.: Projetos, Recepção):
        // só entra se estiver no setor E ativo no fluxo.
        isEligibleForSectorFlow = inSector;
      }
    }

    const isDirectRequestMatch = Boolean(
      isDirectOperatorRequest && suggestedOperatorId && op.id === suggestedOperatorId,
    );

    return {
      operator: op,
      inSector,
      matchesFlowArea,
      isActiveInFlow: activeInFlow,
      isEligibleForSectorFlow,
      isDirectRequestMatch,
    };
  });

  const sortEligible = (a: FilteredApprovalOperatorItem, b: FilteredApprovalOperatorItem) => {
    if (a.isDirectRequestMatch !== b.isDirectRequestMatch) return a.isDirectRequestMatch ? -1 : 1;
    const aSuggested = Boolean(
      suggestedOperatorId && a.operator.id === suggestedOperatorId && a.isEligibleForSectorFlow,
    );
    const bSuggested = Boolean(
      suggestedOperatorId && b.operator.id === suggestedOperatorId && b.isEligibleForSectorFlow,
    );
    if (aSuggested !== bSuggested) return aSuggested ? -1 : 1;
    const loadDiff = operatorLoadScore(a.operator) - operatorLoadScore(b.operator);
    if (loadDiff !== 0) return loadDiff;
    return a.operator.name.localeCompare(b.operator.name);
  };

  const eligibleItems = enriched.filter((item) => item.isEligibleForSectorFlow).sort(sortEligible);

  const visibleItems = showAll
    ? [...enriched].sort((a, b) => {
        if (a.isDirectRequestMatch !== b.isDirectRequestMatch)
          return a.isDirectRequestMatch ? -1 : 1;
        if (a.isEligibleForSectorFlow !== b.isEligibleForSectorFlow) {
          return a.isEligibleForSectorFlow ? -1 : 1;
        }
        if (a.isEligibleForSectorFlow && b.isEligibleForSectorFlow) {
          return sortEligible(a, b);
        }
        if (a.inSector !== b.inSector) return a.inSector ? -1 : 1;
        if (a.isActiveInFlow !== b.isActiveInFlow) return a.isActiveInFlow ? -1 : 1;
        return a.operator.name.localeCompare(b.operator.name);
      })
    : enriched
        .filter((item) => item.isEligibleForSectorFlow || item.isDirectRequestMatch)
        .sort(sortEligible);

  // Operador recomendado automaticamente para o setor atual:
  // 1. Pedido nominal direto -> preserva o solicitado
  // 2. Sugestão do Fagner se ela continua elegível no fluxo daquele setor
  // 3. Próximo elegível ativo do rodízio do setor (menor saldo)
  // 4. Vazio se não houver ninguém ativo no fluxo do setor (evita pré-selecionar ausente ou fora do fluxo)
  let recommendedOperatorId = "";
  if (
    isDirectOperatorRequest &&
    suggestedOperatorId &&
    operators.some((o) => o.id === suggestedOperatorId)
  ) {
    recommendedOperatorId = suggestedOperatorId;
  } else if (
    suggestedOperatorId &&
    eligibleItems.some((item) => item.operator.id === suggestedOperatorId)
  ) {
    recommendedOperatorId = suggestedOperatorId;
  } else if (eligibleItems[0]) {
    recommendedOperatorId = eligibleItems[0].operator.id;
  }

  return {
    visibleItems,
    eligibleItems,
    eligibleCount: eligibleItems.length,
    totalOperatorsCount: operators.length,
    hiddenCount: Math.max(0, operators.length - visibleItems.length),
    hasMappedFlowArea,
    isEmptyDueToNoFlow:
      eligibleItems.length === 0 && !visibleItems.some((i) => i.isDirectRequestMatch),
    recommendedOperatorId,
  };
}

export interface ResolvedLiveCrmDestination {
  pipelineId: string;
  stageId: string;
  source: "live_destination" | "live_sector_destination" | "fallback" | "none";
  matchedDestinationKey: string | null;
}

/**
 * Resolve o Funil + Etapa de Entrada ao vivo configurado em Fluxos para o setor/destino atual.
 * Garante que alterações em Fluxos (ex.: Máquinas -> FUNIL CWR / ATENDER) reflitam
 * imediatamente inclusive em aprovações que já estavam pendentes (`awaiting_approval`).
 */
export function resolveLiveApprovalCrmDestination(params: {
  sectorId?: string | null;
  destinationKey?: string | null;
  destinations: Record<string, ApprovalDestinationOption>;
  sectorDestinations?: Record<string, IndustrialSectorDestination>;
  pipelines: ApprovalPipelineOption[];
  stages: ApprovalStageOption[];
  fallbackPipelineId?: string | null;
  fallbackStageId?: string | null;
}): ResolvedLiveCrmDestination {
  const {
    sectorId,
    destinationKey,
    destinations,
    sectorDestinations,
    pipelines,
    stages,
    fallbackPipelineId,
    fallbackStageId,
  } = params;

  const pipelineIds = new Set(pipelines.map((p) => p.id));

  const resolveValidPair = (
    pId: string | null | undefined,
    sId: string | null | undefined,
  ): { pipelineId: string; stageId: string } | null => {
    if (!pId || !pipelineIds.has(pId)) return null;
    const stagesForPipeline = stages.filter((st) => st.pipelineId === pId);
    if (sId && stagesForPipeline.some((st) => st.id === sId)) {
      return { pipelineId: pId, stageId: sId };
    }
    return {
      pipelineId: pId,
      stageId: stagesForPipeline[0]?.id || "",
    };
  };

  // 1. Destino oficial vinculado ao setor escolhido (priorizando destinationKey quando apontam para o mesmo setor)
  if (sectorId) {
    if (destinationKey && destinations?.[destinationKey]?.sectorId === sectorId) {
      const exactDest = destinations[destinationKey];
      const pair = resolveValidPair(exactDest.pipelineId, exactDest.stageId);
      if (pair) {
        return {
          ...pair,
          source: "live_destination",
          matchedDestinationKey: exactDest.key,
        };
      }
    }

    const bySectorDest = Object.values(destinations || {}).find(
      (d) => d.sectorId === sectorId && Boolean(d.pipelineId),
    );
    if (bySectorDest) {
      const pair = resolveValidPair(bySectorDest.pipelineId, bySectorDest.stageId);
      if (pair) {
        return {
          ...pair,
          source: "live_destination",
          matchedDestinationKey: bySectorDest.key,
        };
      }
    }

    // 2. Destino configurado especificamente para setor extra (ex.: Projetos -> FUNIL PROJETOS / ABORDAGEM)
    const extraDest = sectorDestinations?.[sectorId];
    if (extraDest) {
      const pair = resolveValidPair(extraDest.pipelineId, extraDest.stageId);
      if (pair) {
        return {
          ...pair,
          source: "live_sector_destination",
          matchedDestinationKey: null,
        };
      }
    }
  } else if (destinationKey && destinations?.[destinationKey]) {
    const exactDest = destinations[destinationKey];
    const pair = resolveValidPair(exactDest.pipelineId, exactDest.stageId);
    if (pair) {
      return {
        ...pair,
        source: "live_destination",
        matchedDestinationKey: exactDest.key,
      };
    }
  }

  // 3. Fallback apenas quando não houver destino ao vivo configurado para o setor
  const fallbackPair = resolveValidPair(fallbackPipelineId, fallbackStageId);
  if (fallbackPair) {
    return {
      ...fallbackPair,
      source: "fallback",
      matchedDestinationKey: null,
    };
  }

  return {
    pipelineId: "",
    stageId: "",
    source: "none",
    matchedDestinationKey: null,
  };
}
