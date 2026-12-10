import { and, asc, eq, isNull } from "drizzle-orm";
import { agentConfigs, crmPipelines, crmStages } from "../../db/schema";
import { isTrashedDeal } from "../crm/conversation-deal-policy";
import { getBrtTodayYmd, isOperatorOnLeaveToday } from "../valentina/rodizio-types";

export const RD_RETURNING_CLIENT_ORIGIN = "rd_webhook_returning_client";
export const RD_RETURNING_CLIENT_TRANSFER_SOURCE = "rd_client_returned";
export const RD_RETURNING_CLIENT_TASK_DUE_HOURS = 2;

export function normalizeReturningPolicyText(raw: string | null | undefined): string {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface ReturningClientOperatorRow {
  id: string;
  name: string;
  status?: string | null;
}

export interface ReturningClientRodizioLeaveEntry {
  id?: string | null;
  name?: string | null;
  isOnLeave?: boolean;
  leaveDate?: string | null;
}

export interface ReturningClientOperatorAvailability {
  available: boolean;
  reason: "available" | "operator_not_found" | "operator_ausente" | "operator_on_leave";
}

/**
 * Avalia se o responsável da conversa em `Meus` está ativo e disponível para
 * receber o retorno do cliente (ou se está inativo/ausente/em folga/férias,
 * caso em que a conversão deve seguir para o fluxo normal da SDR).
 */
export function isOperatorAvailableForReturningClient(params: {
  operator: ReturningClientOperatorRow | null | undefined;
  rodizioEntries?: ReadonlyArray<ReturningClientRodizioLeaveEntry> | null;
  todayBrt?: string;
}): ReturningClientOperatorAvailability {
  const { operator, rodizioEntries = [], todayBrt = getBrtTodayYmd() } = params;
  if (!operator || !operator.id) {
    return { available: false, reason: "operator_not_found" };
  }

  if (normalizeReturningPolicyText(operator.status) === "ausente") {
    return { available: false, reason: "operator_ausente" };
  }

  const normOpName = normalizeReturningPolicyText(operator.name);
  const matchingEntries = (rodizioEntries || []).filter((entry) => {
    if (!entry) return false;
    if (entry.id && entry.id === operator.id) return true;
    if (normOpName && entry.name && normalizeReturningPolicyText(entry.name) === normOpName) {
      return true;
    }
    return false;
  });

  if (matchingEntries.some((entry) => isOperatorOnLeaveToday(entry, todayBrt))) {
    return { available: false, reason: "operator_on_leave" };
  }

  return { available: true, reason: "available" };
}

/**
 * Extrai a lista de operadores/entradas com `isOnLeave` da configuração `rodizio` do tenant.
 */
export function extractRodizioLeaveEntriesFromConfig(
  rawConfig: unknown,
): ReturningClientRodizioLeaveEntry[] {
  if (!rawConfig || typeof rawConfig !== "object") return [];
  const cfg = rawConfig as Record<string, unknown>;
  const entries: ReturningClientRodizioLeaveEntry[] = [];

  if (Array.isArray(cfg.flowOperators)) {
    for (const item of cfg.flowOperators) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      entries.push({
        id: typeof obj.id === "string" ? obj.id : null,
        name: typeof obj.name === "string" ? obj.name : null,
        isOnLeave: Boolean(obj.isOnLeave),
        leaveDate: typeof obj.leaveDate === "string" ? obj.leaveDate : null,
      });
    }
  }

  if (
    cfg.operatorsMap &&
    typeof cfg.operatorsMap === "object" &&
    !Array.isArray(cfg.operatorsMap)
  ) {
    for (const [opId, rawVal] of Object.entries(cfg.operatorsMap as Record<string, unknown>)) {
      if (!rawVal || typeof rawVal !== "object") continue;
      const obj = rawVal as Record<string, unknown>;
      entries.push({
        id: typeof obj.operatorId === "string" ? obj.operatorId : opId,
        name: typeof obj.name === "string" ? obj.name : null,
        isOnLeave: Boolean(obj.isOnLeave),
        leaveDate: typeof obj.leaveDate === "string" ? obj.leaveDate : null,
      });
    }
  }

  return entries;
}

export interface ReturningClientDbExecutor {
  select: (...args: unknown[]) => unknown;
}

/**
 * Carrega as entradas de folga/férias da escala `rodizio` do tenant (estritamente isolado por tenantId).
 */
export async function loadTenantRodizioLeaveEntries(
  executor: ReturningClientDbExecutor,
  tenantId: string,
): Promise<ReturningClientRodizioLeaveEntry[]> {
  try {
    const query = executor.select({ config: agentConfigs.config }) as {
      from: (table: unknown) => {
        where: (cond: unknown) => {
          limit: (n: number) => Promise<Array<{ config: unknown }>>;
        };
      };
    };
    const [cfgRow] = await query
      .from(agentConfigs)
      .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.agentType, "rodizio")))
      .limit(1);
    return extractRodizioLeaveEntriesFromConfig(cfgRow?.config);
  } catch {
    return [];
  }
}

export interface ReturningClientDealCandidate {
  id: string;
  title: string;
  status: string; // 'open' | 'won' | 'lost' | 'paused'
  pausedReason?: string | null;
  pipelineId: string;
  stageId: string;
  operatorId: string | null;
  accountId: string | null;
  entryChannel: string | null;
  source: string | null;
  campaign: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  clickId: string | null;
  landingPage: string | null;
  value?: string | null;
  lastActivityAt?: Date | string | null;
  updatedAt?: Date | string | null;
  createdAt?: Date | string | null;
  isLinkedToConversation?: boolean;
}

export type ReturningClientDealDecision =
  | {
      mode: "existing_open_deal";
      targetDeal: ReturningClientDealCandidate;
    }
  | {
      mode: "create_new_deal";
      referenceDeal: ReturningClientDealCandidate | null;
    };

function toTimestampMs(val: Date | string | null | undefined): number {
  if (!val) return 0;
  const ms = val instanceof Date ? val.getTime() : Date.parse(String(val));
  return Number.isFinite(ms) ? ms : 0;
}

function compareRecencyDesc(
  a: ReturningClientDealCandidate,
  b: ReturningClientDealCandidate,
): number {
  const linkDiff = (b.isLinkedToConversation ? 1 : 0) - (a.isLinkedToConversation ? 1 : 0);
  if (linkDiff !== 0) return linkDiff;
  const actDiff =
    Math.max(
      toTimestampMs(b.lastActivityAt),
      toTimestampMs(b.updatedAt),
      toTimestampMs(b.createdAt),
    ) -
    Math.max(
      toTimestampMs(a.lastActivityAt),
      toTimestampMs(a.updatedAt),
      toTimestampMs(a.createdAt),
    );
  if (actDiff !== 0) return actDiff;
  return b.id.localeCompare(a.id);
}

/**
 * Decide qual ação tomar para um cliente que já está em atendimento ativo (`Meus`):
 * 1. Se o card ativo da conversa (`currentDealId`) está `open` e pertence ao responsável do chat
 *    (ou sem dono) -> reaproveita (`existing_open_deal`).
 * 2. Se existe algum card `open` do contato pertencente ao mesmo responsável do chat
 *    -> reaproveita o mais recente (`existing_open_deal`).
 * 3. Caso contrário (card `lost`, `won`, `paused` ou inexistente para esse responsável)
 *    -> cria novo card (`create_new_deal`), elegendo `referenceDeal` para herdar fonte/campanha/UTMs
 *    e vincular `originDealId`.
 */
export function selectReturningClientTargetDeal(params: {
  ownerOperatorId: string;
  currentDealId?: string | null;
  deals: ReadonlyArray<ReturningClientDealCandidate>;
}): ReturningClientDealDecision {
  const { ownerOperatorId, currentDealId, deals } = params;
  const nonTrashed = deals.filter((d) => !isTrashedDeal(d));

  const currentDeal = currentDealId ? nonTrashed.find((d) => d.id === currentDealId) || null : null;

  // 1. Card ativo da conversa em andamento pertencente ao dono do chat (ou sem dono)
  if (
    currentDeal &&
    currentDeal.status === "open" &&
    (!currentDeal.operatorId || currentDeal.operatorId === ownerOperatorId)
  ) {
    return {
      mode: "existing_open_deal",
      targetDeal: currentDeal,
    };
  }

  // 2. Qualquer card em andamento (`open`) do mesmo responsável do chat
  const ownerOpenDeals = nonTrashed
    .filter((d) => d.status === "open" && d.operatorId === ownerOperatorId)
    .sort(compareRecencyDesc);
  if (ownerOpenDeals.length > 0) {
    return {
      mode: "existing_open_deal",
      targetDeal: ownerOpenDeals[0],
    };
  }

  // 3. Sem card `open` do responsável -> cria novo card herdando referência do card anterior
  if (currentDeal) {
    return {
      mode: "create_new_deal",
      referenceDeal: currentDeal,
    };
  }

  const ownerClosedOrPaused = nonTrashed
    .filter((d) => d.operatorId === ownerOperatorId)
    .sort(compareRecencyDesc);
  if (ownerClosedOrPaused.length > 0) {
    return {
      mode: "create_new_deal",
      referenceDeal: ownerClosedOrPaused[0],
    };
  }

  const anyPriorDeal = [...nonTrashed].sort(compareRecencyDesc);
  return {
    mode: "create_new_deal",
    referenceDeal: anyPriorDeal[0] || null,
  };
}

export interface ReturningClientAttributionSnapshot {
  entryChannel: string | null;
  source: string | null;
  campaign: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  clickId: string | null;
  landingPage: string | null;
}

/**
 * Preserva estritamente a fonte e campanha antigas do cliente/card anterior
 * (caindo para o cadastro do contato e só em último caso para o payload RD se nunca houve origem).
 */
export function resolvePreservedReturningClientAttribution(params: {
  referenceDeal: ReturningClientDealCandidate | null;
  contact: {
    entryChannel?: string | null;
    firstSource?: string | null;
    firstCampaign?: string | null;
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
    utmTerm?: string | null;
    clickId?: string | null;
    landingPage?: string | null;
  };
  incoming: {
    source?: string | null;
    campaign?: string | null;
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
    utmTerm?: string | null;
    clickId?: string | null;
    landingPage?: string | null;
  };
}): ReturningClientAttributionSnapshot {
  const { referenceDeal: ref, contact, incoming } = params;
  const clean = (v: string | null | undefined): string | null => {
    const s = String(v ?? "").trim();
    return s.length > 0 ? s : null;
  };

  return {
    entryChannel: clean(ref?.entryChannel) || clean(contact.entryChannel) || "rd_webhook",
    source: clean(ref?.source) || clean(contact.firstSource) || clean(incoming.source),
    campaign: clean(ref?.campaign) || clean(contact.firstCampaign) || clean(incoming.campaign),
    utmSource: clean(ref?.utmSource) || clean(contact.utmSource) || clean(incoming.utmSource),
    utmMedium: clean(ref?.utmMedium) || clean(contact.utmMedium) || clean(incoming.utmMedium),
    utmCampaign:
      clean(ref?.utmCampaign) || clean(contact.utmCampaign) || clean(incoming.utmCampaign),
    utmContent: clean(ref?.utmContent) || clean(contact.utmContent) || clean(incoming.utmContent),
    utmTerm: clean(ref?.utmTerm) || clean(contact.utmTerm) || clean(incoming.utmTerm),
    clickId: clean(ref?.clickId) || clean(contact.clickId) || clean(incoming.clickId),
    landingPage:
      clean(ref?.landingPage) || clean(contact.landingPage) || clean(incoming.landingPage),
  };
}

export interface ReturningClientStageDestination {
  pipelineId: string;
  pipelineName: string | null;
  stageId: string;
  stageName: string | null;
}

/**
 * Resolve o destino de criação do novo card de cliente retornando:
 * Busca dinamicamente a etapa "ATENDER" no funil configurado do fluxo (ex.: FUNIL CWR)
 * ou em um funil CWR ativo do tenant; se o tenant não possuir etapa "ATENDER" (ex.: Valem),
 * mantém com segurança o funil e etapa originais do fluxo RD.
 */
export async function resolveReturningClientNewDealDestination(
  executor: ReturningClientDbExecutor,
  tenantId: string,
  fallback: { pipelineId: string; stageId: string },
): Promise<ReturningClientStageDestination> {
  type StageQuery = {
    from: (t: unknown) => {
      where: (c: unknown) => {
        orderBy: (o: unknown) => Promise<Array<{ id: string; name: string; orderIndex: number }>>;
      };
    };
  };
  type PipeLimitQuery = {
    from: (t: unknown) => {
      where: (c: unknown) => {
        limit: (n: number) => Promise<Array<{ id: string; name: string }>>;
      };
    };
  };
  type PipeOrderQuery = {
    from: (t: unknown) => {
      where: (c: unknown) => {
        orderBy: (o: unknown) => Promise<Array<{ id: string; name: string }>>;
      };
    };
  };

  const findAtenderStageInPipeline = async (pipelineId: string) => {
    const stages = await (
      executor.select({
        id: crmStages.id,
        name: crmStages.name,
        orderIndex: crmStages.orderIndex,
      }) as StageQuery
    )
      .from(crmStages)
      .where(
        and(
          eq(crmStages.tenantId, tenantId),
          eq(crmStages.pipelineId, pipelineId),
          isNull(crmStages.archivedAt),
        ),
      )
      .orderBy(asc(crmStages.orderIndex));

    const exact = stages.find((s) => normalizeReturningPolicyText(s.name) === "atender");
    if (exact) return exact;
    const partial = stages.find((s) => /\batender\b/.test(normalizeReturningPolicyText(s.name)));
    return partial || null;
  };

  // 1. Tenta localizar "ATENDER" diretamente no funil configurado do fluxo RD (em Tecfag = FUNIL CWR)
  const [flowPipe] = await (
    executor.select({ id: crmPipelines.id, name: crmPipelines.name }) as PipeLimitQuery
  )
    .from(crmPipelines)
    .where(and(eq(crmPipelines.tenantId, tenantId), eq(crmPipelines.id, fallback.pipelineId)))
    .limit(1);

  const stageInFlowPipe = await findAtenderStageInPipeline(fallback.pipelineId);
  if (stageInFlowPipe) {
    return {
      pipelineId: fallback.pipelineId,
      pipelineName: flowPipe?.name || null,
      stageId: stageInFlowPipe.id,
      stageName: stageInFlowPipe.name,
    };
  }

  // 2. Se o fluxo apontava para outro funil, busca um funil CWR ativo do tenant com etapa "ATENDER"
  const activePipelines = await (
    executor.select({ id: crmPipelines.id, name: crmPipelines.name }) as PipeOrderQuery
  )
    .from(crmPipelines)
    .where(and(eq(crmPipelines.tenantId, tenantId), isNull(crmPipelines.archivedAt)))
    .orderBy(asc(crmPipelines.orderIndex));

  const cwrPipe = activePipelines.find((p) => normalizeReturningPolicyText(p.name).includes("cwr"));
  if (cwrPipe) {
    const stageInCwr = await findAtenderStageInPipeline(cwrPipe.id);
    if (stageInCwr) {
      return {
        pipelineId: cwrPipe.id,
        pipelineName: cwrPipe.name,
        stageId: stageInCwr.id,
        stageName: stageInCwr.name,
      };
    }
  }

  // 3. Fallback seguro (preserva 100% outros tenants como Valem sem etapa "ATENDER")
  const [fallbackStage] = await (
    executor.select({ id: crmStages.id, name: crmStages.name }) as PipeLimitQuery
  )
    .from(crmStages)
    .where(and(eq(crmStages.tenantId, tenantId), eq(crmStages.id, fallback.stageId)))
    .limit(1);

  return {
    pipelineId: fallback.pipelineId,
    pipelineName: flowPipe?.name || null,
    stageId: fallback.stageId,
    stageName: fallbackStage?.name || null,
  };
}

function formatDealStatusPt(status: string | null | undefined): string {
  switch (normalizeReturningPolicyText(status)) {
    case "lost":
      return "Perdido";
    case "won":
      return "Ganho";
    case "paused":
      return "Pausado";
    case "open":
      return "Em andamento";
    default:
      return status || "anterior";
  }
}

function formatBrtDateTime(date: Date): string {
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export interface ReturningClientActivityContent {
  taskTitle: string;
  taskDescription: string;
  taskDueDate: Date;
  noteTitle: string;
  noteDescription: string;
  conversionLabel: string;
}

/**
 * Monta o texto estruturado da Tarefa (+2h) e da Anotação/Observação fixada no card
 * quando um cliente que já está em atendimento ativo retorna via RD Station Marketing.
 */
export function buildReturningClientTaskAndNoteContent(params: {
  mode: "existing_open_deal" | "new_deal_created";
  clientName: string;
  ownerOperatorName: string;
  flowName?: string | null;
  conversionLabel?: string | null;
  incomingSource?: string | null;
  incomingCampaign?: string | null;
  incomingLandingPage?: string | null;
  incomingInitialNote?: string | null;
  preservedSource?: string | null;
  preservedCampaign?: string | null;
  previousDeal?: { title: string; status: string } | null;
  destinationLabel?: string | null;
  now?: Date;
}): ReturningClientActivityContent {
  const now = params.now || new Date();
  const dateBrt = formatBrtDateTime(now);
  const conversionLabel = String(
    params.conversionLabel || params.incomingCampaign || params.flowName || "RD Marketing",
  ).trim();
  const shortConversion =
    conversionLabel.length > 90 ? `${conversionLabel.slice(0, 87)}...` : conversionLabel;

  const taskTitle = `Cliente retornou via RD: ${shortConversion}`;
  const taskDueDate = new Date(now.getTime() + RD_RETURNING_CLIENT_TASK_DUE_HOURS * 60 * 60 * 1000);

  const taskLines: string[] = [
    `O cliente ${params.clientName} já estava em atendimento ativo com ${params.ownerOperatorName} e realizou uma nova conversão no RD Station Marketing em ${dateBrt}.`,
    `• Conversão / LP: ${conversionLabel}`,
  ];
  if (params.incomingSource) {
    taskLines.push(`• Fonte da nova conversão (histórico): ${params.incomingSource}`);
  }
  if (params.incomingCampaign && params.incomingCampaign !== conversionLabel) {
    taskLines.push(`• Campanha da nova conversão (histórico): ${params.incomingCampaign}`);
  }
  if (params.mode === "new_deal_created" && params.previousDeal) {
    taskLines.push(
      `• Card anterior (${formatDealStatusPt(params.previousDeal.status)}): ${params.previousDeal.title}`,
    );
  }
  taskLines.push(
    `• Ação recomendada: retomar o contato imediatamente no chat ativo (Fonte e Campanha originais do card foram preservadas; não contabilizado no rodízio).`,
  );

  const noteTitle = "Cliente retornou via RD Marketing";
  const noteLines: string[] = [
    `🔄 **Cliente retornou via RD Station Marketing (${dateBrt})**`,
    params.mode === "new_deal_created"
      ? `Cliente já possuía atendimento ativo em **Meus** com **${params.ownerOperatorName}**${
          params.previousDeal
            ? ` e o card anterior ("${params.previousDeal.title}") estava com status **${formatDealStatusPt(params.previousDeal.status)}**`
            : ""
        }. Novo card criado automaticamente${params.destinationLabel ? ` em **${params.destinationLabel}**` : ""} para o mesmo responsável.`
      : `Cliente já possuía atendimento ativo em **Meus** com **${params.ownerOperatorName}** e card **em andamento**. A duplicação na SDR foi evitada e este retorno foi registrado no card atual.`,
    "",
    `- **Ponto de conversão / LP:** ${conversionLabel}`,
  ];
  if (params.flowName && params.flowName !== conversionLabel) {
    noteLines.push(`- **Fluxo RD:** ${params.flowName}`);
  }
  if (params.incomingSource) {
    noteLines.push(`- **Fonte da nova conversão (informativo):** ${params.incomingSource}`);
  }
  if (params.incomingCampaign) {
    noteLines.push(`- **Campanha da nova conversão (informativo):** ${params.incomingCampaign}`);
  }
  if (params.incomingLandingPage) {
    noteLines.push(`- **Landing Page:** ${params.incomingLandingPage}`);
  }
  noteLines.push(
    `- **Atribuição oficial preservada no card:** Fonte = ${params.preservedSource || "Não informada"} | Campanha = ${params.preservedCampaign || "Não informada"}`,
    `- **Rodízio:** Não contabilizado (+0 no fluxo de rodízio).`,
  );
  if (params.incomingInitialNote && params.incomingInitialNote.trim()) {
    noteLines.push(
      "",
      `**Detalhes enviados na nova conversão:**`,
      params.incomingInitialNote.trim(),
    );
  }

  return {
    taskTitle,
    taskDescription: taskLines.join("\n"),
    taskDueDate,
    noteTitle,
    noteDescription: noteLines.join("\n"),
    conversionLabel,
  };
}
