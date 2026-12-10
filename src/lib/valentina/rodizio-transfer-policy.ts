// ══════════════════════════════════════════════════════════════════════════════
// 🛡️ POLÍTICA DE ORIGEM — PAINEL "LEADS POR OPERADOR" (RODÍZIO)
// ══════════════════════════════════════════════════════════════════════════════
//
// No modo industrial (ex.: Fagner / Painel de Aprovação SDR), o painel
// "Leads por Operador" contabiliza ESTRITAMENTE:
//   1. Transferências feitas por um operador SDR (setor/escala/grupo SDR);
//   2. Transferências efetivadas por aprovação no Painel SDR.
//
// Qualquer outra origem (transferências entre vendedores/outros setores,
// trocas manuais de dono no CRM por não-SDRs, criações automáticas RD/Baileys,
// capturas manuais da automação, reatribuições externas ou bypass nominal sem
// aprovação SDR) é descartada como poluição.
//
// Tenants não-industriais (ex.: Valem / Valentina) mantêm integralmente o
// comportamento anterior sem interrupção.

export function normalizeRodizioPolicyText(raw: string | null | undefined): string {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isSdrSectorName(rawName: string | null | undefined): boolean {
  const norm = normalizeRodizioPolicyText(rawName);
  if (!norm) return false;
  return norm === "sdr" || /\bsdr\b/.test(norm) || norm.includes("triagem");
}

export function isSdrAccessGroupName(rawName: string | null | undefined): boolean {
  const norm = normalizeRodizioPolicyText(rawName);
  if (!norm) return false;
  return norm === "sdr" || /\bsdr\b/.test(norm) || norm.includes("triagem");
}

export function isSdrFlowMembership(flowOp: {
  area?: string | null;
  funnels?: ReadonlyArray<string> | null;
}): boolean {
  const normArea = normalizeRodizioPolicyText(flowOp.area);
  if (
    normArea === "sdr" ||
    normArea === "outros" ||
    /\bsdr\b/.test(normArea) ||
    normArea.includes("triagem") ||
    normArea.includes("analise")
  ) {
    return true;
  }

  const funnels = Array.isArray(flowOp.funnels) ? flowOp.funnels : [];
  return funnels.some((rawFunnel) => {
    const norm = normalizeRodizioPolicyText(rawFunnel);
    return (
      norm === "sdr" ||
      norm === "sdr analise" ||
      norm === "analise e revisao humana" ||
      /\bsdr\b/.test(norm)
    );
  });
}

/**
 * Monta o conjunto canônico de IDs de operadores pertencentes ao time SDR do tenant
 * (setor SDR, grupo de acesso SDR, pasta SDR/Análise na escala ou classificação "sdr").
 * Inclui SDRs mesmo que estejam temporariamente em folga/pausa, pois suas transferências
 * dentro da janela de datas continuam válidas.
 */
export function buildSdrOperatorIdSet(params: {
  dbOps: ReadonlyArray<{ id: string; groupId?: string | null }>;
  dbSectors: ReadonlyArray<{ name?: string | null; operatorIds?: unknown }>;
  dbAccessGroups?: ReadonlyArray<{ id: string; name?: string | null }>;
  flowOps: ReadonlyArray<{
    id: string;
    area?: string | null;
    funnels?: ReadonlyArray<string> | null;
  }>;
  opSectorById: ReadonlyMap<string, string>;
  resolveOpId: (rawId: string | null | undefined) => string;
}): Set<string> {
  const sdrIds = new Set<string>();
  const { dbOps, dbSectors, dbAccessGroups = [], flowOps, opSectorById, resolveOpId } = params;

  const sdrGroupIds = new Set<string>();
  for (const grp of dbAccessGroups) {
    if (grp?.id && isSdrAccessGroupName(grp.name)) {
      sdrGroupIds.add(grp.id);
    }
  }

  for (const op of dbOps) {
    if (op.groupId && sdrGroupIds.has(op.groupId)) {
      const resolved = resolveOpId(op.id);
      if (resolved) sdrIds.add(resolved);
    }
  }

  for (const sec of dbSectors) {
    if (!isSdrSectorName(sec.name)) continue;
    const ids = Array.isArray(sec.operatorIds) ? sec.operatorIds : [];
    for (const rawId of ids) {
      if (typeof rawId !== "string" || !rawId.trim()) continue;
      const resolved = resolveOpId(rawId);
      if (resolved) sdrIds.add(resolved);
    }
  }

  for (const fOp of flowOps) {
    if (!fOp?.id) continue;
    if (isSdrFlowMembership(fOp)) {
      const resolved = resolveOpId(fOp.id);
      if (resolved) sdrIds.add(resolved);
    }
  }

  for (const [opId, sectorKey] of opSectorById.entries()) {
    if (sectorKey === "sdr") {
      const resolved = resolveOpId(opId);
      if (resolved) sdrIds.add(resolved);
    }
  }

  return sdrIds;
}

/**
 * Identifica o marcador de ator gravado em `attendance_events.actor_name`
 * durante `approveIndustrialTriage` (`"${actor.name} (Aprovação ${persona.name})"`).
 */
export function isSdrPanelApprovalActorName(actorName: string | null | undefined): boolean {
  const norm = normalizeRodizioPolicyText(actorName);
  if (!norm) return false;
  return norm.includes("(aprovacao ");
}

export interface DealTransferEligibilityResult {
  eligible: boolean;
  viaSdrPanelApproval: boolean;
}

/**
 * Avalia se um evento `crm_deal_events` (`owner_changed` / `operator_changed`)
 * pode contabilizar um lead no painel "Leads por Operador".
 */
export function isEligibleDealTransferForRodizio(params: {
  strictSdrOnly: boolean;
  dealId: string;
  toOperatorId: string;
  actorOperatorId: string;
  fromOperatorId?: string | null;
  eventOrigin?: string | null;
  sdrOperatorIds: ReadonlySet<string>;
}): DealTransferEligibilityResult {
  const {
    strictSdrOnly,
    dealId,
    toOperatorId,
    actorOperatorId,
    fromOperatorId,
    eventOrigin,
    sdrOperatorIds,
  } = params;

  if (!dealId || dealId.startsWith("deal-rd-") || !toOperatorId) {
    return { eligible: false, viaSdrPanelApproval: false };
  }

  const normOrigin = normalizeRodizioPolicyText(eventOrigin);
  if (normOrigin === "rd_webhook_returning_client") {
    return { eligible: false, viaSdrPanelApproval: false };
  }
  const viaSdrPanelApproval = normOrigin === "sdr_human_approval";

  if (!strictSdrOnly) {
    const legacyActor = actorOperatorId || fromOperatorId || "";
    return {
      eligible: legacyActor !== toOperatorId,
      viaSdrPanelApproval,
    };
  }

  // Item 2: Aprovação explícita no Painel SDR (mesmo se aprovada por admin ou para o próprio SDR)
  if (viaSdrPanelApproval) {
    return { eligible: true, viaSdrPanelApproval: true };
  }

  // Item 1: Transferência feita estritamente por um operador SDR (ator real != destinatário)
  if (actorOperatorId && actorOperatorId !== toOperatorId && sdrOperatorIds.has(actorOperatorId)) {
    return { eligible: true, viaSdrPanelApproval: false };
  }

  return { eligible: false, viaSdrPanelApproval: false };
}

/**
 * Avalia se uma negociação recém-criada em `crm_deals` pode entrar diretamente
 * no painel "Leads por Operador".
 */
export function isEligibleCreatedDealForRodizio(params: {
  strictSdrOnly: boolean;
  dealId: string;
  creatorOperatorId: string;
  initialOwnerOperatorId: string;
  isAutomatedInbound: boolean;
  sdrOperatorIds: ReadonlySet<string>;
  excludeFromRodizio?: boolean;
  createdOrigin?: string | null;
}): boolean {
  const {
    strictSdrOnly,
    dealId,
    creatorOperatorId,
    initialOwnerOperatorId,
    isAutomatedInbound,
    sdrOperatorIds,
    excludeFromRodizio = false,
    createdOrigin = null,
  } = params;

  if (
    excludeFromRodizio ||
    normalizeRodizioPolicyText(createdOrigin) === "rd_webhook_returning_client"
  ) {
    return false;
  }

  if (!dealId || dealId.startsWith("deal-rd-") || !initialOwnerOperatorId) {
    return false;
  }

  if (!strictSdrOnly) {
    const isThirdPartyAssignedAtCreation = Boolean(
      creatorOperatorId && creatorOperatorId !== initialOwnerOperatorId,
    );
    return isAutomatedInbound || isThirdPartyAssignedAtCreation;
  }

  // No modo estrito: apenas quando um SDR cria manualmente o card já atribuído a outro operador.
  // Exclui criações automáticas RD Marketing, Baileys vinculado, pré-triagem CWR e terceiros não-SDR.
  return Boolean(
    creatorOperatorId &&
    creatorOperatorId !== initialOwnerOperatorId &&
    sdrOperatorIds.has(creatorOperatorId),
  );
}

const STRICT_ATTENDANCE_TRANSFER_EVENT_TYPES = new Set([
  "attendance.transferred",
  "attendance.started",
  "attendance.reopened",
  "attendance.created",
]);

export interface AttendanceTransferEligibilityResult {
  eligible: boolean;
  viaSdrPanelApproval: boolean;
}

/**
 * Avalia se um evento de `attendance_events` pode contabilizar um lead no painel
 * "Leads por Operador".
 */
export function isEligibleAttendanceTransferForRodizio(params: {
  strictSdrOnly: boolean;
  eventType?: string | null;
  queueState?: string | null;
  toOperatorId: string;
  actorOperatorId: string;
  actorName?: string | null;
  sdrOperatorIds: ReadonlySet<string>;
}): AttendanceTransferEligibilityResult {
  const {
    strictSdrOnly,
    eventType,
    queueState,
    toOperatorId,
    actorOperatorId,
    actorName,
    sdrOperatorIds,
  } = params;

  if (!toOperatorId) {
    return { eligible: false, viaSdrPanelApproval: false };
  }

  const normEventType = String(eventType || "").trim();
  const viaSdrPanelApproval = isSdrPanelApprovalActorName(actorName);

  if (!strictSdrOnly) {
    return {
      eligible:
        (!normEventType || normEventType === "attendance.transferred") &&
        actorOperatorId !== toOperatorId,
      viaSdrPanelApproval,
    };
  }

  const normQueue = normalizeRodizioPolicyText(queueState);
  if (normQueue && normQueue !== "meus") {
    return { eligible: false, viaSdrPanelApproval: false };
  }

  if (!STRICT_ATTENDANCE_TRANSFER_EVENT_TYPES.has(normEventType)) {
    return { eligible: false, viaSdrPanelApproval: false };
  }

  // Item 2: Aprovação explícita no Painel SDR
  if (viaSdrPanelApproval) {
    return { eligible: true, viaSdrPanelApproval: true };
  }

  // Item 1: Transferência no chat feita estritamente por um operador SDR para outro operador
  if (actorOperatorId && actorOperatorId !== toOperatorId && sdrOperatorIds.has(actorOperatorId)) {
    return { eligible: true, viaSdrPanelApproval: false };
  }

  return { eligible: false, viaSdrPanelApproval: false };
}

export interface FlowStateHandoffResolution {
  eligible: boolean;
  operatorId: string;
  approvedAtIso: string | null;
  targetConversationId: string | null;
}

/**
 * Avalia se um registro de `agent_flow_states` representa uma transferência válida
 * para contabilização em um operador do painel "Leads por Operador".
 */
export function resolveFlowStateHandoffForRodizio(params: {
  strictSdrOnly: boolean;
  outcome?: string | null;
  convOperatorId?: string | null;
  metadata?: Record<string, unknown> | null;
}): FlowStateHandoffResolution {
  const { strictSdrOnly, outcome, convOperatorId, metadata } = params;
  const meta = (metadata && typeof metadata === "object" ? metadata : {}) as Record<
    string,
    unknown
  >;
  const asObj = (val: unknown): Record<string, unknown> | null =>
    val && typeof val === "object" ? (val as Record<string, unknown>) : null;
  const asStr = (val: unknown): string => (typeof val === "string" ? val.trim() : "");

  const handoffReceipt = asObj(meta.handoffReceipt);
  const receiptResult = asObj(handoffReceipt?.result);
  const receiptOperator = asObj(receiptResult?.operator);
  const triageAccuracy = asObj(meta.triageAccuracy);
  const approvedOutcome = asObj(triageAccuracy?.approvedOutcome);
  const approvedBy = asObj(meta.approvedBy);

  const receiptOpId = asStr(receiptOperator?.id);
  const approvedOutcomeOpId = asStr(approvedOutcome?.operatorId);
  const allocatedOpId = asStr(meta.allocatedOperatorId);

  const targetConversationId = asStr(receiptResult?.targetConversationId) || null;

  const approvedAtIso =
    asStr(approvedBy?.approvedAt) ||
    asStr(handoffReceipt?.committedAt) ||
    asStr(handoffReceipt?.completedAt) ||
    null;

  if (!strictSdrOnly) {
    const legacyOpId =
      receiptOpId ||
      allocatedOpId ||
      (outcome === "transferred" && convOperatorId ? String(convOperatorId).trim() : "") ||
      "";
    return {
      eligible: Boolean(legacyOpId),
      operatorId: legacyOpId,
      approvedAtIso,
      targetConversationId,
    };
  }

  // No modo estrito (industrial): exige aprovação explícita no Painel SDR.
  // Descarta capturas manuais (`update-queue.ts` com outcome="transferred" sem aprovação),
  // "Assumir Manualmente" (`handoffStatus="superseded"`), roteamento com Fagner desligado
  // e transferências nominais diretas sem aprovação no Painel SDR.
  if (meta.handoffStatus === "superseded") {
    return { eligible: false, operatorId: "", approvedAtIso: null, targetConversationId: null };
  }

  const hasApprovedBy = Boolean(
    approvedBy && (approvedBy.operatorId || approvedBy.operatorName || approvedBy.approvedAt),
  );
  const hasTriageAccuracyApproved = Boolean(approvedOutcomeOpId);

  if (!hasApprovedBy && !hasTriageAccuracyApproved) {
    return { eligible: false, operatorId: "", approvedAtIso: null, targetConversationId: null };
  }

  const operatorId = receiptOpId || approvedOutcomeOpId || allocatedOpId;
  return {
    eligible: Boolean(operatorId),
    operatorId,
    approvedAtIso,
    targetConversationId,
  };
}
