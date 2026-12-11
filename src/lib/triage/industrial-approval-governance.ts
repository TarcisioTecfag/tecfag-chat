import {
  normalizeIndustrialFunnel,
  normalizeTriageText,
} from "./industrial-policy";
import {
  DESTINATION_KEY_TO_FLOW_AREAS,
  type ApprovalDestinationOption,
  type ApprovalOperatorOption,
  type ApprovalSectorOption,
} from "./industrial-approval-selection";

export const APPROVAL_DIVERGENCE_REASONS = [
  {
    code: "porte_ou_projeto_sob_medida",
    label: "Porte do cliente / potencial de projeto sob medida (Personnalité)",
  },
  {
    code: "maquina_catalogo_pronta_entrega",
    label: "Demanda atendida por máquina de catálogo / linha Semi",
  },
  {
    code: "classificacao_ia_incorreta",
    label: "Classificação ou setor sugerido pela IA incorreto",
  },
  {
    code: "requalificacao_manual_sdr",
    label: "Lead precisa de qualificação adicional pelo SDR",
  },
  {
    code: "carteira_ou_vendedor_especifico",
    label: "Cliente já atendido / direcionamento para vendedor específico",
  },
  {
    code: "outro",
    label: "Outro motivo (especificar abaixo)",
  },
] as const;

export type ApprovalDivergenceReasonCode =
  (typeof APPROVAL_DIVERGENCE_REASONS)[number]["code"];

export const MIN_DIVERGENCE_NOTE_LENGTH = 5;

export type ApprovalCommercialDestinationKind =
  | "MAQUINAS"
  | "PERSONNALITE"
  | "SDR_REVIEW"
  | "NON_COMMERCIAL"
  | "OTHER";

export type OperatorCommercialScope =
  | "MAQUINAS_ONLY"
  | "PERSONNALITE_ONLY"
  | "BOTH_COMMERCIAL"
  | "OTHER";

export type NormalizedCommercialLine =
  | "Semi"
  | "Personnalité"
  | "Ambos"
  | "Não se aplica / Indefinido"
  | null;

export function normalizeGovernanceLine(
  raw: string | null | undefined,
): NormalizedCommercialLine {
  if (!raw) return null;
  const cleaned = String(raw).trim();
  if (!cleaned || /^aguardando/i.test(cleaned)) return null;
  const norm = normalizeTriageText(cleaned);
  if (!norm) return null;
  if (
    norm === "ambos" ||
    norm === "both" ||
    norm === "misto" ||
    (norm.includes("semi") &&
      (norm.includes("personnalite") || norm.includes("personalite")))
  ) {
    return "Ambos";
  }
  if (
    norm.includes("nao se aplica") ||
    norm.includes("indefinido") ||
    norm === "n a" ||
    norm === "na"
  ) {
    return "Não se aplica / Indefinido";
  }
  if (
    norm === "semi" ||
    norm === "semi industrial" ||
    norm === "semi-industrial" ||
    norm === "semi_industrial" ||
    norm === "maquinas"
  ) {
    return "Semi";
  }
  if (
    norm === "personnalite" ||
    norm === "personalite" ||
    norm.includes("personnalite") ||
    norm.includes("personalite")
  ) {
    return "Personnalité";
  }
  return null;
}

export function getApprovalDivergenceReasonLabel(
  code: string | null | undefined,
): string | null {
  if (!code) return null;
  const clean = code.trim();
  const found = APPROVAL_DIVERGENCE_REASONS.find((item) => item.code === clean);
  return found?.label ?? null;
}

export function validateApprovalDivergenceReason(input: {
  reasonCode?: string | null;
  note?: string | null;
}):
  | {
      ok: true;
      reasonCode: ApprovalDivergenceReasonCode;
      reasonLabel: string;
      note: string;
      formattedReason: string;
    }
  | {
      ok: false;
      code: "DIVERGENCE_REASON_REQUIRED";
      error: string;
    } {
  const cleanCode = typeof input.reasonCode === "string" ? input.reasonCode.trim() : "";
  const cleanNote = typeof input.note === "string" ? input.note.trim() : "";
  const matched = APPROVAL_DIVERGENCE_REASONS.find((item) => item.code === cleanCode);

  if (!matched) {
    return {
      ok: false,
      code: "DIVERGENCE_REASON_REQUIRED",
      error:
        "Selecione um motivo da lista e complemente por escrito para justificar a divergência em relação à sugestão da IA.",
    };
  }

  if (cleanNote.length < MIN_DIVERGENCE_NOTE_LENGTH) {
    return {
      ok: false,
      code: "DIVERGENCE_REASON_REQUIRED",
      error: `Complemente o motivo da divergência por escrito (mínimo de ${MIN_DIVERGENCE_NOTE_LENGTH} caracteres).`,
    };
  }

  return {
    ok: true,
    reasonCode: matched.code,
    reasonLabel: matched.label,
    note: cleanNote,
    formattedReason: `${matched.label} — ${cleanNote}`,
  };
}

export function classifyApprovalDestinationKind(params: {
  sectorId?: string | null;
  sectorName?: string | null;
  targetFunnel?: string | null;
  destinationKey?: string | null;
  destinations?: Record<string, Pick<ApprovalDestinationOption, "key" | "sectorId">> | null;
}): ApprovalCommercialDestinationKind {
  const { sectorId, sectorName, targetFunnel, destinationKey, destinations } = params;

  if (sectorId && destinations) {
    if (destinations.PERSONNALITE?.sectorId === sectorId) return "PERSONNALITE";
    if (destinations.MAQUINAS?.sectorId === sectorId) return "MAQUINAS";
    if (destinations.REVIEW?.sectorId === sectorId) return "SDR_REVIEW";
    for (const nonCommercialKey of ["PECAS", "FINANCEIRO", "3_AT", "POS_VENDA"] as const) {
      if (destinations[nonCommercialKey]?.sectorId === sectorId) return "NON_COMMERCIAL";
    }
  }

  const checkText = (raw?: string | null): ApprovalCommercialDestinationKind | null => {
    if (!raw) return null;
    const norm = normalizeTriageText(normalizeIndustrialFunnel(raw));
    if (!norm) return null;
    if (norm.includes("personnalite") || norm.includes("personalite")) return "PERSONNALITE";
    if (norm === "maquinas" || norm === "maquina" || norm.includes("semi industrial")) {
      return "MAQUINAS";
    }
    if (
      norm === "sdr" ||
      norm.includes("analise e revisao") ||
      norm.includes("revisao humana") ||
      norm === "outros"
    ) {
      return "SDR_REVIEW";
    }
    if (
      norm.includes("peca") ||
      norm.includes("financeiro") ||
      norm.includes("assistencia") ||
      norm.includes("suporte") ||
      norm.includes("pos venda") ||
      norm.includes("pos-venda")
    ) {
      return "NON_COMMERCIAL";
    }
    return null;
  };

  const bySectorName = checkText(sectorName);
  if (bySectorName) return bySectorName;

  const byFunnel = checkText(targetFunnel);
  if (byFunnel) return byFunnel;

  if (destinationKey === "PERSONNALITE") return "PERSONNALITE";
  if (destinationKey === "MAQUINAS") return "MAQUINAS";
  if (destinationKey === "REVIEW") return "SDR_REVIEW";
  if (
    destinationKey === "PECAS" ||
    destinationKey === "FINANCEIRO" ||
    destinationKey === "3_AT" ||
    destinationKey === "POS_VENDA"
  ) {
    return "NON_COMMERCIAL";
  }

  return "OTHER";
}

export function classifyOperatorCommercialScope(params: {
  operator: Pick<ApprovalOperatorOption, "id" | "area" | "funnels"> | null | undefined;
  sectors?: ReadonlyArray<Pick<ApprovalSectorOption, "id" | "name" | "operatorIds">> | null;
  destinations?: Record<string, Pick<ApprovalDestinationOption, "key" | "sectorId">> | null;
}): OperatorCommercialScope {
  const { operator, sectors = [], destinations = null } = params;
  if (!operator) return "OTHER";

  let hasMaquinas = false;
  let hasPersonnalite = false;

  const area = String(operator.area || "")
    .trim()
    .toLowerCase();
  if ((DESTINATION_KEY_TO_FLOW_AREAS.MAQUINAS as readonly string[]).includes(area)) {
    hasMaquinas = true;
  }
  if ((DESTINATION_KEY_TO_FLOW_AREAS.PERSONNALITE as readonly string[]).includes(area)) {
    hasPersonnalite = true;
  }

  for (const fn of Array.isArray(operator.funnels) ? operator.funnels : []) {
    const kind = classifyApprovalDestinationKind({ targetFunnel: fn });
    if (kind === "MAQUINAS") hasMaquinas = true;
    if (kind === "PERSONNALITE") hasPersonnalite = true;
  }

  // Se o operador não tiver área/funil explícito no rodízio, deriva pelos setores aos quais pertence
  if (!hasMaquinas && !hasPersonnalite && Array.isArray(sectors)) {
    for (const sec of sectors) {
      if (!Array.isArray(sec.operatorIds) || !sec.operatorIds.includes(operator.id)) continue;
      const kind = classifyApprovalDestinationKind({
        sectorId: sec.id,
        sectorName: sec.name,
        destinations,
      });
      if (kind === "MAQUINAS") hasMaquinas = true;
      if (kind === "PERSONNALITE") hasPersonnalite = true;
    }
  }

  if (hasMaquinas && hasPersonnalite) return "BOTH_COMMERCIAL";
  if (hasPersonnalite) return "PERSONNALITE_ONLY";
  if (hasMaquinas) return "MAQUINAS_ONLY";
  return "OTHER";
}

/**
 * R3 — O destino comercial sugerido nasce da linha (`SEMI - PERSONNALITÉ`), nunca o contrário.
 * - `Semi` → `MAQUINAS`
 * - `Personnalité` → `PERSONNALITE`
 * - `Ambos` → `PERSONNALITE` quando a prioridade/ênfase da conversa for Personnalité; senão `MAQUINAS`
 * - `Indefinido` / vazio → `null`
 */
export function resolveDestinationKeyFromCommercialLine(params: {
  line: string | null | undefined;
  preferPersonnaliteForAmbos?: boolean;
}): "MAQUINAS" | "PERSONNALITE" | null {
  const normalized = normalizeGovernanceLine(params.line);
  if (normalized === "Semi") return "MAQUINAS";
  if (normalized === "Personnalité") return "PERSONNALITE";
  if (normalized === "Ambos") {
    return params.preferPersonnaliteForAmbos ? "PERSONNALITE" : "MAQUINAS";
  }
  return null;
}

export type ApprovalDivergedField = "sector" | "operator" | "line";

export interface EvaluateIndustrialApprovalGovernanceInput {
  /** Sugestão original do Fagner (pendingApproval) */
  suggestedSectorId?: string | null;
  suggestedSectorName?: string | null;
  suggestedTargetFunnel?: string | null;
  suggestedDestinationKey?: string | null;
  suggestedOperatorId?: string | null;
  suggestedSemiPersonnalite?: string | null;
  suggestedReason?: string | null;
  suggestedNeedsReview?: boolean;
  /** Escolha atual / submetida pelo SDR */
  approvedSectorId?: string | null;
  approvedSectorName?: string | null;
  approvedTargetFunnel?: string | null;
  approvedOperator: Pick<ApprovalOperatorOption, "id" | "name" | "area" | "funnels"> | null;
  approvedSemiPersonnalite?: string | null;
  /** Quando false (ex.: destino não-comercial como Peças/Suporte), não aplica trava comercial de linha */
  isCommercialTargetPipeline?: boolean;
  /** Metadados do tenant */
  sectors: ReadonlyArray<Pick<ApprovalSectorOption, "id" | "name" | "operatorIds">>;
  destinations: Record<string, Pick<ApprovalDestinationOption, "key" | "sectorId">>;
}

export interface IndustrialApprovalGovernanceResult {
  destinationKind: ApprovalCommercialDestinationKind;
  operatorScope: OperatorCommercialScope;
  effectiveLine: NormalizedCommercialLine;
  originalLine: NormalizedCommercialLine;
  isNominalDirectBypass: boolean;
  blocked: boolean;
  blockCode: "INCOMPATIBLE_SECTOR_OPERATOR" | "LINE_DESTINATION_BLOCKED" | null;
  blockMessage: string | null;
  diverged: boolean;
  divergedFields: ApprovalDivergedField[];
  requiresDivergenceJustification: boolean;
}

export function evaluateIndustrialApprovalGovernance(
  input: EvaluateIndustrialApprovalGovernanceInput,
): IndustrialApprovalGovernanceResult {
  const destinationKind = classifyApprovalDestinationKind({
    sectorId: input.approvedSectorId,
    sectorName: input.approvedSectorName,
    targetFunnel: input.approvedTargetFunnel,
    destinations: input.destinations,
  });

  const suggestedKind = classifyApprovalDestinationKind({
    sectorId: input.suggestedSectorId,
    sectorName: input.suggestedSectorName,
    targetFunnel: input.suggestedTargetFunnel,
    destinationKey: input.suggestedDestinationKey,
    destinations: input.destinations,
  });

  const operatorScope = classifyOperatorCommercialScope({
    operator: input.approvedOperator,
    sectors: input.sectors,
    destinations: input.destinations,
  });

  const effectiveLine = normalizeGovernanceLine(input.approvedSemiPersonnalite);
  const originalLine = normalizeGovernanceLine(input.suggestedSemiPersonnalite);

  // Decisão do Vini (R1): quando o cliente pede uma vendedora pelo nome, esse pedido pode furar a trava.
  const isNominalDirectBypass = Boolean(
    input.suggestedReason === "direct_operator_requested" &&
      input.suggestedOperatorId &&
      input.approvedOperator?.id &&
      input.suggestedOperatorId === input.approvedOperator.id,
  );

  // ── 1. Trava Setor × Operador (R4b) e Trava Bidirecional Linha × Destino (R1) ──
  let blocked = false;
  let blockCode: IndustrialApprovalGovernanceResult["blockCode"] = null;
  let blockMessage: string | null = null;

  if (!isNominalDirectBypass) {
    // R4b: Máquinas nunca pode alocar operadora exclusiva de Personnalité, nem vice-versa
    if (destinationKind === "MAQUINAS" && operatorScope === "PERSONNALITE_ONLY") {
      blocked = true;
      blockCode = "INCOMPATIBLE_SECTOR_OPERATOR";
      blockMessage = `${input.approvedOperator?.name || "Este operador"} participa apenas do rodízio Personnalité e não pode ser alocado em uma aprovação do setor Máquinas.`;
    } else if (destinationKind === "PERSONNALITE" && operatorScope === "MAQUINAS_ONLY") {
      blocked = true;
      blockCode = "INCOMPATIBLE_SECTOR_OPERATOR";
      blockMessage = `${input.approvedOperator?.name || "Este operador"} participa apenas do rodízio Máquinas e não pode ser alocado em uma aprovação do setor Personnalité.`;
    }

    // R1 (Sentido 1): Linha Semi, Indefinido ou vazia bloqueia destino Personnalité / operadora Personnalité
    const targetingPersonnalite =
      destinationKind === "PERSONNALITE" ||
      (operatorScope === "PERSONNALITE_ONLY" &&
        destinationKind !== "NON_COMMERCIAL" &&
        destinationKind !== "SDR_REVIEW");

    // R1 (Sentido 2): Linha Personnalité bloqueia destino Máquinas / operadora Máquinas
    const targetingMaquinas =
      destinationKind === "MAQUINAS" ||
      (operatorScope === "MAQUINAS_ONLY" &&
        destinationKind !== "NON_COMMERCIAL" &&
        destinationKind !== "SDR_REVIEW");

    if (!blocked && input.isCommercialTargetPipeline !== false) {
      if (targetingPersonnalite) {
        if (
          effectiveLine === null ||
          effectiveLine === "Semi" ||
          effectiveLine === "Não se aplica / Indefinido"
        ) {
          blocked = true;
          blockCode = "LINE_DESTINATION_BLOCKED";
          const currentLabel = effectiveLine || "sem classificação definida";
          blockMessage = `Bloqueado pela regra R1: leads com linha "${currentLabel}" não podem ser encaminhados para Personnalité. Reclassifique SEMI - PERSONNALITÉ para "Personnalité" (ou "Ambos") e informe a justificativa, ou encaminhe para Máquinas / SDR.`;
        }
      } else if (targetingMaquinas) {
        if (effectiveLine === "Personnalité") {
          blocked = true;
          blockCode = "LINE_DESTINATION_BLOCKED";
          blockMessage = `Bloqueado pela regra R1: leads com linha "Personnalité" não podem ser encaminhados para Máquinas. Reclassifique SEMI - PERSONNALITÉ para "Semi" (ou "Ambos") e informe a justificativa, ou encaminhe para Personnalité.`;
        }
      }
    }
  }

  // ── 2. Detecção de Divergência da Sugestão do Fagner (R2) ──
  const divergedFields: ApprovalDivergedField[] = [];
  const hasAnyOriginalSuggestion = Boolean(
    input.suggestedSectorId ||
      input.suggestedSectorName ||
      input.suggestedTargetFunnel ||
      input.suggestedOperatorId ||
      originalLine,
  );

  if (hasAnyOriginalSuggestion) {
    // Divergência de setor / destino
    const sectorChangedById = Boolean(
      input.suggestedSectorId &&
        input.approvedSectorId &&
        input.suggestedSectorId !== input.approvedSectorId,
    );
    const sectorChangedByKind = Boolean(
      suggestedKind !== "OTHER" &&
        destinationKind !== "OTHER" &&
        suggestedKind !== destinationKind,
    );
    if (sectorChangedById || sectorChangedByKind) {
      divergedFields.push("sector");
    }

    // Divergência de operador (furar rodízio ou trocar vendedor sugerido)
    if (
      input.suggestedOperatorId &&
      input.approvedOperator?.id &&
      input.suggestedOperatorId !== input.approvedOperator.id
    ) {
      divergedFields.push("operator");
    }

    // Divergência de linha comercial (quando destino final é comercial)
    if (
      input.isCommercialTargetPipeline !== false &&
      destinationKind !== "NON_COMMERCIAL" &&
      originalLine !== null &&
      effectiveLine !== originalLine
    ) {
      divergedFields.push("line");
    }
  }

  const diverged = divergedFields.length > 0;

  return {
    destinationKind,
    operatorScope,
    effectiveLine,
    originalLine,
    isNominalDirectBypass,
    blocked,
    blockCode,
    blockMessage,
    diverged,
    divergedFields,
    requiresDivergenceJustification: diverged,
  };
}

export interface GovernanceQuickReclassifyAction {
  targetLine: "Semi" | "Personnalité";
  label: string;
  allowAmbos: boolean;
}

/**
 * Calcula a ação rápida de reclassificação exibida no alerta vermelho da regra R1
 * quando o SDR altera o Setor de Destino antes de alterar `SEMI - PERSONNALITÉ`.
 * Mantém intacta a exigência posterior da justificativa R2.
 */
export function resolveGovernanceQuickReclassifyAction(
  governance: Pick<
    IndustrialApprovalGovernanceResult,
    "blocked" | "blockCode" | "destinationKind" | "operatorScope"
  >,
): GovernanceQuickReclassifyAction | null {
  if (!governance.blocked || governance.blockCode !== "LINE_DESTINATION_BLOCKED") {
    return null;
  }

  const targetingPersonnalite =
    governance.destinationKind === "PERSONNALITE" ||
    (governance.operatorScope === "PERSONNALITE_ONLY" &&
      governance.destinationKind !== "NON_COMMERCIAL" &&
      governance.destinationKind !== "SDR_REVIEW");
  if (targetingPersonnalite) {
    return {
      targetLine: "Personnalité",
      label: 'Reclassificar para "Personnalité"',
      allowAmbos: true,
    };
  }

  const targetingMaquinas =
    governance.destinationKind === "MAQUINAS" ||
    (governance.operatorScope === "MAQUINAS_ONLY" &&
      governance.destinationKind !== "NON_COMMERCIAL" &&
      governance.destinationKind !== "SDR_REVIEW");
  if (targetingMaquinas) {
    return {
      targetLine: "Semi",
      label: 'Reclassificar para "Semi"',
      allowAmbos: true,
    };
  }

  return null;
}

export interface AutomaticAllocationCoherenceInput {
  destinationKey?: string | null;
  targetFunnel?: string | null;
  targetSectorId?: string | null;
  targetSectorName?: string | null;
  commercialLine?: string | null;
  operator?: Pick<ApprovalOperatorOption, "id" | "name" | "area" | "funnels"> | null;
  sectors: ReadonlyArray<Pick<ApprovalSectorOption, "id" | "name" | "operatorIds">>;
  destinations?: Record<string, Pick<ApprovalDestinationOption, "key" | "sectorId">> | null;
  isDirectNominalRequest?: boolean;
}

export interface AutomaticAllocationCoherenceResult {
  coherent: boolean;
  destinationKind: ApprovalCommercialDestinationKind;
  operatorScope: OperatorCommercialScope;
  effectiveLine: NormalizedCommercialLine;
  code:
    | "AUTO_LINE_DESTINATION_MISMATCH"
    | "AUTO_OPERATOR_SECTOR_MISMATCH"
    | "AUTO_NON_COMMERCIAL_LEAK"
    | null;
  reason: string | null;
}

/**
 * N2 — Trava de coerência já na alocação automática da triagem (antes da aprovação SDR),
 * nos dois sentidos e para todos os setores (Máquinas, Personnalité, Peças, Suporte, Pós-Venda,
 * Financeiro e SDR).
 */
export function evaluateAutomaticAllocationCoherence(
  input: AutomaticAllocationCoherenceInput,
): AutomaticAllocationCoherenceResult {
  const destinationKind = classifyApprovalDestinationKind({
    sectorId: input.targetSectorId,
    sectorName: input.targetSectorName,
    targetFunnel: input.targetFunnel,
    destinationKey: input.destinationKey,
    destinations: input.destinations,
  });
  const effectiveLine = normalizeGovernanceLine(input.commercialLine);
  const operatorScope = classifyOperatorCommercialScope({
    operator: input.operator,
    sectors: input.sectors,
    destinations: input.destinations,
  });

  // Pedido nominal explícito do cliente tem exceção aprovada (R1/N2)
  if (input.isDirectNominalRequest) {
    return {
      coherent: true,
      destinationKind,
      operatorScope,
      effectiveLine,
      code: null,
      reason: null,
    };
  }

  // 1. Coerência Linha do Lead × Destino Comercial (nos 2 sentidos)
  if (destinationKind === "PERSONNALITE") {
    if (
      effectiveLine === null ||
      effectiveLine === "Semi" ||
      effectiveLine === "Não se aplica / Indefinido"
    ) {
      return {
        coherent: false,
        destinationKind,
        operatorScope,
        effectiveLine,
        code: "AUTO_LINE_DESTINATION_MISMATCH",
        reason: `Alocação automática bloqueada (N2): linha "${effectiveLine || "sem classificação"}" não pode ser alocada em Personnalité.`,
      };
    }
  } else if (destinationKind === "MAQUINAS") {
    if (effectiveLine === "Personnalité") {
      return {
        coherent: false,
        destinationKind,
        operatorScope,
        effectiveLine,
        code: "AUTO_LINE_DESTINATION_MISMATCH",
        reason: `Alocação automática bloqueada (N2): linha "Personnalité" não pode ser alocada em Máquinas.`,
      };
    }
  }

  // 2. Coerência Operador × Setor/Destino (se um operador candidato foi informado)
  if (input.operator) {
    const targetSector = input.targetSectorId
      ? input.sectors.find((s) => s.id === input.targetSectorId) || null
      : null;
    const targetSectorHasMembers = Boolean(
      targetSector && Array.isArray(targetSector.operatorIds) && targetSector.operatorIds.length > 0,
    );

    if (destinationKind === "MAQUINAS") {
      if (operatorScope === "PERSONNALITE_ONLY" || operatorScope === "OTHER") {
        return {
          coherent: false,
          destinationKind,
          operatorScope,
          effectiveLine,
          code: "AUTO_OPERATOR_SECTOR_MISMATCH",
          reason: `Operador "${input.operator.name}" (${operatorScope}) é incoerente com o setor Máquinas.`,
        };
      }
      if (targetSectorHasMembers && !targetSector!.operatorIds.includes(input.operator.id)) {
        return {
          coherent: false,
          destinationKind,
          operatorScope,
          effectiveLine,
          code: "AUTO_OPERATOR_SECTOR_MISMATCH",
          reason: `Operador "${input.operator.name}" não pertence ao setor configurado (${targetSector!.name}).`,
        };
      }
    } else if (destinationKind === "PERSONNALITE") {
      if (operatorScope === "MAQUINAS_ONLY" || operatorScope === "OTHER") {
        return {
          coherent: false,
          destinationKind,
          operatorScope,
          effectiveLine,
          code: "AUTO_OPERATOR_SECTOR_MISMATCH",
          reason: `Operador "${input.operator.name}" (${operatorScope}) é incoerente com o setor Personnalité.`,
        };
      }
      if (targetSectorHasMembers && !targetSector!.operatorIds.includes(input.operator.id)) {
        return {
          coherent: false,
          destinationKind,
          operatorScope,
          effectiveLine,
          code: "AUTO_OPERATOR_SECTOR_MISMATCH",
          reason: `Operador "${input.operator.name}" não pertence ao setor configurado (${targetSector!.name}).`,
        };
      }
    } else if (destinationKind === "NON_COMMERCIAL" || destinationKind === "SDR_REVIEW") {
      // Setores não-comerciais (Peças, Financeiro, 3_AT/Suporte, Pós-Venda, SDR):
      // nunca podem vazar para vendedor comercial de fora do setor.
      if (targetSectorHasMembers && !targetSector!.operatorIds.includes(input.operator.id)) {
        return {
          coherent: false,
          destinationKind,
          operatorScope,
          effectiveLine,
          code: "AUTO_NON_COMMERCIAL_LEAK",
          reason: `Operador "${input.operator.name}" não pertence ao setor ${targetSector!.name} (bloqueio N2).`,
        };
      }
      if (
        !targetSectorHasMembers &&
        (operatorScope === "MAQUINAS_ONLY" || operatorScope === "PERSONNALITE_ONLY")
      ) {
        return {
          coherent: false,
          destinationKind,
          operatorScope,
          effectiveLine,
          code: "AUTO_NON_COMMERCIAL_LEAK",
          reason: `Operador comercial exclusivo "${input.operator.name}" não pode receber alocação automática de ${input.targetFunnel || input.destinationKey || "setor não-comercial"}.`,
        };
      }
    }
  }

  return {
    coherent: true,
    destinationKind,
    operatorScope,
    effectiveLine,
    code: null,
    reason: null,
  };
}
