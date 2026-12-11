import crypto from "node:crypto";
import { and, desc, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import {
  agentConfigs,
  agentFlowStates,
  contacts,
  conversations,
  crmConversationDeals,
  crmDeals,
  messages,
  operators,
  sectors,
} from "../../db/schema";
import { getBrtTodayYmd, isOperatorOnLeaveToday } from "../valentina/rodizio-types";
import {
  assessIndustrialReadiness,
  INDUSTRIAL_POLICY_VERSION,
  INDUSTRIAL_REVIEW_FUNNEL,
  normalizeIndustrialFunnel,
  isEligibleIndustrialOperator,
  type CollectedFields,
  type IndustrialRoute,
} from "./industrial-policy";
import {
  industrialHandoffMessage,
  industrialHandoffOutcome,
  type IndustrialHandoffResult,
} from "./industrial-handoff";
import {
  lockIndustrialRodizio,
  writeIndustrialRodizio,
  type IndustrialDatabase,
  type IndustrialTransaction,
  type RodizioConfig,
} from "./industrial-rodizio-store";
import type {
  EnsureLocalCrmDealParams,
  EnsureLocalCrmDealResult,
} from "../valentina/sdr-crm-local";
import { industrialDestinationKey, resolveIndustrialDestination } from "./industrial-settings";
import {
  IndustrialSettingsError,
  readIndustrialSettings,
  validateIndustrialDestination,
} from "./industrial-settings-store";
import {
  HandoffOperationalError,
  createHandoffIssue,
  recordHandoffIssue,
  type HandoffIssue,
  type HandoffIssueCode,
} from "./industrial-handoff-issues";
import type { MachineDecision } from "./industrial-decisor";
import { appendIndustrialJournal } from "./industrial-triage-journal-store";
import { setAttendanceActor } from "../attendance-events";
import { getAiPersona } from "../ai-persona";
import { readSiteContext, type SiteContext } from "../livechat/site-context";
import { isSiteConversationId } from "../livechat/site-channel-policy";
import {
  buildFallbackIndustrialBusinessHoursClosing,
  type IndustrialBusinessHoursEvaluation,
} from "./industrial-business-hours";
import { loadIndustrialBusinessHoursForTenant } from "./industrial-business-hours-store";
import {
  handoffConversationAcrossChannels,
  resolveOperatorDedicatedConnection,
} from "../whatsapp/dedicated-routing";
import {
  evaluateAutomaticAllocationCoherence,
  resolveDestinationKeyFromCommercialLine,
} from "./industrial-approval-governance";

export interface HandoffRequest {
  version: 1;
  cycle: string;
  route: IndustrialRoute;
  data: CollectedFields;
  clientName: string;
  companyName: string;
  preparedAt: string;
  machineDecision?: MachineDecision;
  siteContext?: SiteContext | null;
}
export interface HandoffReceipt {
  cycle: string;
  committedAt: string;
  result: IndustrialStoredResult;
}
export interface HandoffOutbox {
  cycle: string;
  operatorNotificationRequired: boolean;
  operatorNotifiedAt: string | null;
  clientConfirmationRequired: boolean;
  clientConfirmationText: string | null;
  clientNotifiedAt: string | null;
  attempts: number;
  nextAttemptAt: string;
  operatorCancelledAt?: string | null;
  clientCancelledAt?: string | null;
  cancellationReason?: "owner_changed" | "conversation_closed";
  operatorIssue?: HandoffIssue | null;
  clientIssue?: HandoffIssue | null;
}
type HandoffMetadata = Record<string, unknown> & {
  handoffRequest?: HandoffRequest;
  handoffReceipt?: HandoffReceipt;
  handoffOutbox?: HandoffOutbox;
  handoffAttempts?: number;
  handoffNextAttemptAt?: string;
};
export interface IndustrialStoredResult extends IndustrialHandoffResult {
  conversationVersion?: number;
  sectorId?: string;
  destinationRevision?: number;
  targetConversationId?: string;
  targetWhatsappConnectionId?: string | null;
  replayed?: boolean;
  superseded?: boolean;
}
export interface IndustrialFlowKey {
  tenantId: string;
  conversationId: string;
  flowId: string;
  cycle: string;
}
const empty = { operator: null, deal: null };
const finished = new Set(["transferred", "completed", "stopped", "abandoned", "escalated"]);

/**
 * W11.2 (casos José Luiz / Geovane-BEEF):
 * Ao transferir diretamente por solicitação nominal (`direct_operator_requested`),
 * atribui `operatorId` a todos os negócios (deals) abertos órfãos (`operatorId IS NULL`)
 * vinculados às conversas de origem/destino, evitando deals abertos sem responsável no FUNIL CWR.
 */
export async function syncOrphanOpenDealsOperatorForConversations(
  tx: IndustrialTransaction,
  params: {
    tenantId: string;
    conversationIds: readonly (string | null | undefined)[];
    operatorId: string;
    now?: Date;
  },
): Promise<string[]> {
  const uniqueConvIds = Array.from(
    new Set(
      params.conversationIds
        .map((id) => String(id || "").trim())
        .filter(Boolean),
    ),
  );
  if (!uniqueConvIds.length || !params.operatorId) return [];

  const linked = await tx
    .select({ dealId: crmConversationDeals.dealId })
    .from(crmConversationDeals)
    .where(
      and(
        eq(crmConversationDeals.tenantId, params.tenantId),
        inArray(crmConversationDeals.conversationId, uniqueConvIds),
        eq(crmConversationDeals.isActive, true),
      ),
    );
  const uniqueDealIds = Array.from(
    new Set(linked.map((row) => String(row.dealId || "").trim()).filter(Boolean)),
  );
  if (!uniqueDealIds.length) return [];

  const updated = await tx
    .update(crmDeals)
    .set({
      operatorId: params.operatorId,
      updatedAt: params.now ?? new Date(),
    })
    .where(
      and(
        eq(crmDeals.tenantId, params.tenantId),
        inArray(crmDeals.id, uniqueDealIds),
        eq(crmDeals.status, "open"),
        isNull(crmDeals.operatorId),
      ),
    )
    .returning({ id: crmDeals.id });

  return updated.map((row) => row.id);
}

/**
 * W11.8 (caso CLEIDE — conversas `kxmk` + `0mx6`):
 * Quando uma conversa de WhatsApp do contato conclui transferência (`transferred`),
 * arquiva sessões de triagem irmãs duplicadas em `collecting` (`outcome = "in_progress"`,
 * sem `pendingApproval` e sem operador atribuído) de outras conversas de WhatsApp do mesmo
 * contato/tenant, evitando sessões órfãs presas em `collecting` por horas.
 */
export async function archiveDuplicateInProgressWhatsappFlowsForContact(
  tx: IndustrialTransaction,
  params: {
    tenantId: string;
    contactId: string | null | undefined;
    winningConversationId: string;
    excludeConversationIds?: readonly (string | null | undefined)[];
    now?: Date;
  },
): Promise<string[]> {
  const contactId = String(params.contactId || "").trim();
  const winningConvId = String(params.winningConversationId || "").trim();
  if (!contactId || !winningConvId || isSiteConversationId(winningConvId)) return [];

  const excludeIds = Array.from(
    new Set(
      [winningConvId, ...(params.excludeConversationIds || [])]
        .map((id) => String(id || "").trim())
        .filter(Boolean),
    ),
  );

  const siblingConvs = await tx
    .select({
      id: conversations.id,
      operatorId: conversations.operatorId,
      queueState: conversations.queueState,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.tenantId, params.tenantId),
        eq(conversations.contactId, contactId),
        notInArray(conversations.id, excludeIds),
      ),
    );

  const candidateConvIds = siblingConvs
    .filter(
      (c) =>
        !isSiteConversationId(c.id) &&
        !c.operatorId &&
        c.queueState !== "meus",
    )
    .map((c) => c.id);
  if (!candidateConvIds.length) return [];

  const openSiblingFlows = await tx
    .select({
      id: agentFlowStates.id,
      conversationId: agentFlowStates.conversationId,
      metadata: agentFlowStates.metadata,
    })
    .from(agentFlowStates)
    .where(
      and(
        eq(agentFlowStates.tenantId, params.tenantId),
        inArray(agentFlowStates.conversationId, candidateConvIds),
        eq(agentFlowStates.agentType, "sdr"),
        eq(agentFlowStates.outcome, "in_progress"),
      ),
    );

  const now = params.now ?? new Date();
  const archivedFlowIds: string[] = [];
  for (const siblingFlow of openSiblingFlows) {
    const siblingMeta = (siblingFlow.metadata as Record<string, unknown> | null) || {};
    // Preserva sessões irmãs que já estejam em awaiting_approval (revisão SDR explícita)
    if (siblingMeta.pendingApproval) continue;
    await tx
      .update(agentFlowStates)
      .set({
        outcome: "completed",
        currentStep: "Concluído (Substituído por outro atendimento)",
        completedAt: now,
        lastInteractionAt: now,
        metadata: {
          ...siblingMeta,
          readyForHandoff: false,
          handoffStatus: "superseded",
          supersededByConversationId: winningConvId,
          supersededAt: now.toISOString(),
        },
      })
      .where(
        and(
          eq(agentFlowStates.tenantId, params.tenantId),
          eq(agentFlowStates.id, siblingFlow.id),
        ),
      );
    archivedFlowIds.push(siblingFlow.id);
  }
  return archivedFlowIds;
}

export function createIndustrialHandoffStore(
  database: IndustrialDatabase,
  ensureDeal: (
    params: EnsureLocalCrmDealParams,
    tx: IndustrialTransaction,
  ) => Promise<EnsureLocalCrmDealResult>,
) {
  // Conversation -> flow: mesmo ordenamento em preparação e efetivação.
  async function lockFlow(tx: IndustrialTransaction, key: IndustrialFlowKey) {
    const [conv] = await tx
      .select()
      .from(conversations)
      .where(
        and(eq(conversations.tenantId, key.tenantId), eq(conversations.id, key.conversationId)),
      )
      .for("update");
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
    const [latest] = await tx
      .select({ id: agentFlowStates.id })
      .from(agentFlowStates)
      .where(
        and(
          eq(agentFlowStates.tenantId, key.tenantId),
          eq(agentFlowStates.conversationId, key.conversationId),
          eq(agentFlowStates.agentType, "sdr"),
        ),
      )
      .orderBy(desc(agentFlowStates.startedAt), desc(agentFlowStates.id))
      .limit(1);
    if (!conv || !flow || flow.startedAt.toISOString() !== key.cycle || latest?.id !== key.flowId)
      return null;
    return { conv, flow, meta: flow.metadata as HandoffMetadata };
  }
  function ownsAutomation(conv: typeof conversations.$inferSelect) {
    return !conv.operatorId && conv.queueState !== "meus" && conv.queueState !== "finalizados";
  }
  async function deferPolicy(
    tx: IndustrialTransaction,
    key: IndustrialFlowKey,
    state: NonNullable<Awaited<ReturnType<typeof lockFlow>>>,
    code: HandoffIssueCode,
  ) {
    await tx
      .update(agentFlowStates)
      .set({
        metadata: {
          ...state.meta,
          ...recordHandoffIssue(state.meta, key.cycle, code),
          handoffNextAttemptAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        },
      })
      .where(and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, key.flowId)));
  }
  async function persist(
    tx: IndustrialTransaction,
    key: IndustrialFlowKey,
    state: NonNullable<Awaited<ReturnType<typeof lockFlow>>>,
    result: IndustrialHandoffResult,
    metadata: HandoffMetadata,
  ) {
    const outcome = industrialHandoffOutcome(result.status);
    const [updated] = await tx
      .update(agentFlowStates)
      .set({
        collectedData: metadata.handoffRequest?.data || state.flow.collectedData,
        metadata: { ...metadata, handoffStatus: result.status },
        outcome,
        completedAt: outcome === "in_progress" ? null : new Date(),
        lastInteractionAt: new Date(),
        currentStep:
          result.status === "transferred" || result.status === "resolved"
            ? "Concluído"
            : result.status === "waiting_for_team"
              ? "Aguardando equipe"
              : "Encaminhamento pendente",
      })
      .where(and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, key.flowId)))
      .returning();
    if (updated)
      await appendIndustrialJournal(
        tx,
        state.flow,
        updated,
        "handoff",
        state.flow.lastInteractionAt.toISOString(),
      );
  }
  return {
    /** Checkpoint durável separado: se o processo cair antes do commit, o worker retoma sem IA. */
    async prepare(
      key: IndustrialFlowKey,
      input: {
        route: IndustrialRoute;
        data: CollectedFields;
        clientName: string;
        companyName: string;
        machineDecision?: MachineDecision;
        siteContext?: SiteContext | null;
      },
    ): Promise<boolean> {
      return database.transaction(async (tx) => {
        const state = await lockFlow(tx, key);
        if (!state || !ownsAutomation(state.conv) || finished.has(state.flow.outcome || ""))
          return false;
        if (!assessIndustrialReadiness(input.route, input.data).ready) return false;
        if (state.meta.handoffReceipt?.cycle === key.cycle) return false;
        // A primeira conclusão do ciclo é imutável até transferir/cancelar; retries não trocam o destino.
        if (state.meta.handoffRequest?.cycle === key.cycle) return true;
        const request: HandoffRequest = {
          version: 1,
          ...input,
          cycle: key.cycle,
          preparedAt: new Date().toISOString(),
        };
        const [prepared] = await tx
          .update(agentFlowStates)
          .set({
            collectedData: input.data,
            currentStep: "Encaminhamento pendente",
            outcome: "in_progress",
            lastInteractionAt: new Date(),
            completedAt: null,
            metadata: {
              ...state.meta,
              ...(readSiteContext(input.siteContext)
                ? { siteContext: readSiteContext(input.siteContext) }
                : {}),
              triagePolicyVersion: INDUSTRIAL_POLICY_VERSION,
              subflow: input.route.subflow,
              targetFunnel: input.route.targetFunnel,
              funnelStage: input.route.funnelStage,
              needsReview: input.route.needsReview,
              routeReason: input.route.reason,
              missingFields: [],
              readyForHandoff: true,
              handoffStatus: "handoff_failed",
              handoffRequest: request,
              handoffIssue: null,
              ...(input.machineDecision ? { machineDecision: input.machineDecision } : {}),
              handoffAttempts: 0,
              handoffNextAttemptAt: new Date().toISOString(),
            },
          })
          .where(
            and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, key.flowId)),
          )
          .returning();
        if (prepared)
          await appendIndustrialJournal(
            tx,
            state.flow,
            prepared,
            "collection",
            state.flow.lastInteractionAt.toISOString(),
          );
        return true;
      });
    },
    async execute(
      key: IndustrialFlowKey,
      options: { signal?: AbortSignal; recovery?: boolean } = {},
    ): Promise<IndustrialStoredResult> {
      try {
        const commitResult = await database.transaction(async (tx): Promise<IndustrialStoredResult> => {
          await setAttendanceActor(tx, key.tenantId, getAiPersona(key.tenantId).name, null);
          // Reserva por tenant, não por processo. Abrange seleção, CRM, carteira, contador e recibo.
          const rodizio = await lockIndustrialRodizio(tx, key.tenantId);
          const state = await lockFlow(tx, key);
          if (!state) return { status: "handoff_failed", ...empty, superseded: true };
          const receipt = state.meta.handoffReceipt;
          if (receipt?.cycle === key.cycle) return { ...receipt.result, replayed: true };
          if (!ownsAutomation(state.conv) && !finished.has(state.flow.outcome || "")) {
            await tx
              .update(agentFlowStates)
              .set({
                outcome: "escalated",
                currentStep: "Atendimento assumido",
                completedAt: new Date(),
                metadata: { ...state.meta, handoffStatus: "superseded", readyForHandoff: false },
              })
              .where(
                and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, key.flowId)),
              );
          }
          if (!ownsAutomation(state.conv) || finished.has(state.flow.outcome || ""))
            return { status: "handoff_failed", ...empty, superseded: true };
          const request = state.meta.handoffRequest;
          if (!request || request.version !== 1 || request.cycle !== key.cycle)
            return { status: "collecting", ...empty, superseded: true };
          if (options.recovery && Date.parse(state.meta.handoffNextAttemptAt || "") > Date.now())
            return { status: "handoff_failed", ...empty, superseded: true };
          const [cfg] = await tx
            .select()
            .from(agentConfigs)
            .where(and(eq(agentConfigs.tenantId, key.tenantId), eq(agentConfigs.agentType, "sdr")))
            .for("share");
          if (options.signal?.aborted) throw new HandoffOperationalError("processing_cancelled");
          if (cfg?.enabled !== 1) {
            await deferPolicy(tx, key, state, "sdr_disabled");
            return { status: "handoff_failed", ...empty, superseded: true };
          }
          const [contact] = await tx
            .select()
            .from(contacts)
            .where(and(eq(contacts.tenantId, key.tenantId), eq(contacts.id, state.conv.contactId)));
          if (!contact) throw new HandoffOperationalError("contact_missing");
          const settings = cfg.config as Record<string, unknown>;
          const siteContact = isSiteConversationId(state.conv.id) || contact.mainChannel === "livechat";
          if (siteContact && settings.siteChannelEnabled !== true) {
            await tx
              .update(agentFlowStates)
              .set({
                metadata: {
                  ...state.meta,
                  ...recordHandoffIssue(state.meta, key.cycle, "site_channel_disabled"),
                  handoffNextAttemptAt: new Date(Date.now() + 15 * 60_000).toISOString(),
                },
              })
              .where(
                and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, key.flowId)),
              );
            return { status: "handoff_failed", ...empty, superseded: true };
          }
          // Trava residual de whitelist removida: quando o SDR industrial está ativo, todos os leads elegíveis podem ser encaminhados.
          let readiness = assessIndustrialReadiness(request.route, request.data);
          if (!readiness.ready) return { status: "collecting", ...empty, superseded: true };
          let result: IndustrialStoredResult;
          let pendingIssue: HandoffIssueCode | null = null;
          if (readiness.action === "inform") result = { status: "resolved", ...empty };
          else if (
            request.route.reason === "direct_operator_requested" &&
            request.route.targetOperator?.id
          ) {
            const registered = await tx
              .select({ id: operators.id, name: operators.name, status: operators.status })
              .from(operators)
              .where(eq(operators.tenantId, key.tenantId))
              .for("share");
            const targetOp = registered.find((op) => op.id === request.route.targetOperator?.id);
            const config = (rodizio?.config || {}) as RodizioConfig;
            const all = Array.isArray(config.flowOperators) ? config.flowOperators : [];
            if (new Set(all.map((op) => op.id)).size !== all.length)
              throw new HandoffOperationalError("rodizio_invalid");

            if (!targetOp) {
              result = { status: "waiting_for_team", ...empty };
              pendingIssue = "no_eligible_operator";
            } else {
              const flowOp = all.find((op) => op.id === targetOp.id);
              const todayBrt = getBrtTodayYmd();
              const isAbsent = Boolean(
                request.route.targetOperator.isAbsent ||
                  (flowOp && isOperatorOnLeaveToday(flowOp, todayBrt)) ||
                  targetOp.status === "ausente",
              );
              const operator = {
                id: targetOp.id,
                name: targetOp.name,
                isAbsent,
              };
              const tenantSectors = await tx
                .select({ id: sectors.id, operatorIds: sectors.operatorIds })
                .from(sectors)
                .where(eq(sectors.tenantId, key.tenantId));
              const matchedSector =
                tenantSectors.find(
                  (s) => Array.isArray(s.operatorIds) && s.operatorIds.includes(operator.id),
                ) || tenantSectors[0];
              const resolvedSectorId = matchedSector?.id || state.conv.sectorId || undefined;

              if (options.signal?.aborted)
                throw new HandoffOperationalError("processing_cancelled");

              const dedicatedConn = !isSiteConversationId(state.conv.id)
                ? await resolveOperatorDedicatedConnection(tx as any, key.tenantId, operator.id)
                : null;
              let assignedVersion: number;
              let targetConversationId: string | undefined;
              let targetWhatsappConnectionId: string | null | undefined;

              if (dedicatedConn && (state.conv.whatsappConnectionId ?? null) !== dedicatedConn.id) {
                const handoff = await handoffConversationAcrossChannels(tx as any, {
                  tenantId: key.tenantId,
                  sourceConversation: state.conv,
                  targetConnectionId: dedicatedConn.id,
                  targetConnectionInfo: dedicatedConn,
                  targetQueueState: "meus",
                  targetOperatorId: operator.id,
                  targetOperatorName: operator.name,
                  targetSectorId: resolvedSectorId,
                  actorName: getAiPersona(key.tenantId).name,
                  preserveSourceOperatorId: operator.id,
                  updateContactWallet: true,
                });
                assignedVersion = handoff.targetConversation.version;
                targetConversationId = handoff.targetConversation.id;
                targetWhatsappConnectionId = handoff.targetConversation.whatsappConnectionId ?? null;
              } else {
                const now = new Date();
                const [assigned] = await tx
                  .update(conversations)
                  .set({
                    operatorId: operator.id,
                    ...(resolvedSectorId ? { sectorId: resolvedSectorId } : {}),
                    queueState: "meus",
                    lastMessageTime: now,
                    unreadCount: sql`GREATEST(COALESCE(${conversations.unreadCount}, 0), 1)`,
                    version: sql`${conversations.version} + 1`,
                    updatedAt: now,
                  })
                  .where(
                    and(
                      eq(conversations.tenantId, key.tenantId),
                      eq(conversations.id, key.conversationId),
                      isNull(conversations.operatorId),
                      ne(conversations.queueState, "meus"),
                      ne(conversations.queueState, "finalizados"),
                    ),
                  )
                  .returning({ id: conversations.id, version: conversations.version });
                if (!assigned) throw new HandoffOperationalError("assignment_failed");
                assignedVersion = assigned.version;

                await tx
                  .update(contacts)
                  .set({ walletOperatorId: operator.id, responsibleName: operator.name })
                  .where(and(eq(contacts.tenantId, key.tenantId), eq(contacts.id, contact.id)));
              }

              await syncOrphanOpenDealsOperatorForConversations(tx, {
                tenantId: key.tenantId,
                conversationIds: [key.conversationId, targetConversationId],
                operatorId: operator.id,
              });

              const personaName = getAiPersona(key.tenantId).name;
              await tx.insert(messages).values({
                id: `sys-dir-${crypto.randomUUID()}`,
                tenantId: key.tenantId,
                conversationId: targetConversationId || key.conversationId,
                senderType: "system",
                senderName: personaName,
                content: `${personaName} transferiu o atendimento diretamente para ${operator.name} (solicitação nominal do cliente).`,
                type: "text",
                provider: "system",
                direction: "outbound",
                status: "delivered",
                isInternalNote: false,
                sentAt: new Date(),
              });

              if (rodizio) {
                const inFlow = all.some((op) => op.id === operator.id);
                if (inFlow) {
                  const next = all.map((op) =>
                    op.id !== operator.id
                      ? op
                      : {
                          ...op,
                          compensation: Math.max(0, (op.compensation || 0) - 1),
                          leadsReceivedCount: (op.leadsReceivedCount || 0) + 1,
                          recentLeads: [
                            {
                              chatId: targetConversationId || key.conversationId,
                              clientName: request.clientName,
                              receivedAt: new Date().toISOString(),
                            },
                            ...(op.recentLeads || []).slice(0, 9),
                          ],
                        },
                  );
                  await writeIndustrialRodizio(tx, key.tenantId, rodizio.id, {
                    ...config,
                    flowOperators: next,
                  });
                }
              }

              result = {
                status: "transferred",
                operator,
                deal: null,
                conversationVersion: assignedVersion,
                sectorId: resolvedSectorId,
                ...(targetConversationId
                  ? { targetConversationId, targetWhatsappConnectionId }
                  : {}),
              };
            }
          } else {
            const configuration = await readIndustrialSettings(tx, key.tenantId, true);
            const machine = request.machineDecision;
            let effectiveHandoffRoute = request.route;
            const isCommercial = ["MAQUINAS", "PERSONNALITE"].includes(
              effectiveHandoffRoute.subflow || "",
            );
            const validCatalogDecision =
              machine?.status === "confirmed" &&
              (machine.line === "SEMI-INDUSTRIAL" || machine.line === "PERSONNALITE") &&
              Number.isFinite(machine.confidence) &&
              machine.confidence >= 0.95 &&
              machine.confidence <= 1 &&
              machine.catalogFingerprint === configuration.catalogFingerprint &&
              configuration.settings.catalog.some(
                (entry) =>
                  entry.active && entry.id === machine.machineId && entry.line === machine.line,
              );
            if (isCommercial && !validCatalogDecision)
              readiness = { ...readiness, action: "review", createsDeal: false };

            // N2 + R3: garantir coerência linha × destino na alocação automática direta
            const handoffCommercialLine =
              machine?.line === "SEMI-INDUSTRIAL"
                ? "Semi"
                : machine?.line === "PERSONNALITE"
                  ? "Personnalité"
                  : null;
            if (isCommercial && readiness.action !== "review") {
              const derivedKey = resolveDestinationKeyFromCommercialLine({
                line: handoffCommercialLine,
                preferPersonnaliteForAmbos: effectiveHandoffRoute.subflow === "PERSONNALITE",
              });
              if (derivedKey === "MAQUINAS" && effectiveHandoffRoute.subflow !== "MAQUINAS") {
                effectiveHandoffRoute = {
                  ...effectiveHandoffRoute,
                  subflow: "MAQUINAS",
                  funnelStage: "maquinas",
                  targetFunnel: "Máquinas",
                  funnel: "Máquinas",
                };
              } else if (
                derivedKey === "PERSONNALITE" &&
                effectiveHandoffRoute.subflow !== "PERSONNALITE"
              ) {
                effectiveHandoffRoute = {
                  ...effectiveHandoffRoute,
                  subflow: "PERSONNALITE",
                  funnelStage: "personnalite",
                  targetFunnel: "Personnalité",
                  funnel: "Personnalité",
                };
              } else if (!derivedKey && effectiveHandoffRoute.subflow === "PERSONNALITE") {
                readiness = { ...readiness, action: "review", createsDeal: false };
              }
            }

            const destinationKey =
              readiness.action === "review"
                ? "REVIEW"
                : industrialDestinationKey(effectiveHandoffRoute);
            const resolvedDestination = destinationKey
              ? resolveIndustrialDestination(configuration.settings, destinationKey)
              : null;
            if (resolvedDestination?.conflict)
              throw new HandoffOperationalError("destination_conflict");
            const destination = resolvedDestination?.destination;
            if (!destination) throw new HandoffOperationalError("destination_unconfigured");
            const reviewCreatesDeal =
              readiness.action === "review" &&
              Boolean(destination.pipelineId && destination.stageId);
            const shouldCreateDeal = readiness.createsDeal || reviewCreatesDeal;
            if (shouldCreateDeal && (!destination.pipelineId || !destination.stageId))
              throw new HandoffOperationalError("destination_pipeline_invalid");
            const sector = await validateIndustrialDestination(tx, key.tenantId, destination);
            const funnel =
              readiness.action === "review"
                ? INDUSTRIAL_REVIEW_FUNNEL
                : effectiveHandoffRoute.targetFunnel &&
                  normalizeIndustrialFunnel(effectiveHandoffRoute.targetFunnel);
            const [registered, tenantSectors] = await Promise.all([
              tx
                .select({ id: operators.id, name: operators.name })
                .from(operators)
                .where(eq(operators.tenantId, key.tenantId))
                .for("share"),
              tx
                .select({ id: sectors.id, name: sectors.name, operatorIds: sectors.operatorIds })
                .from(sectors)
                .where(eq(sectors.tenantId, key.tenantId)),
            ]);
            const ids = new Set(registered.map((op) => op.id));
            const opNameById = new Map(registered.map((op) => [op.id, op.name]));
            const normalizedSectorsForN2 = tenantSectors.map((s) => ({
              id: s.id,
              name: s.name,
              operatorIds: Array.isArray(s.operatorIds) ? s.operatorIds : [],
            }));
            const config = (rodizio?.config || {}) as RodizioConfig;
            const all = Array.isArray(config.flowOperators) ? config.flowOperators : [];
            if (new Set(all.map((op) => op.id)).size !== all.length)
              throw new HandoffOperationalError("rodizio_invalid");
            const eligible = all.filter((op) => {
              if (
                !funnel ||
                !sector.operatorIds.includes(op.id) ||
                !isEligibleIndustrialOperator(op, funnel, ids)
              ) {
                return false;
              }
              const coherence = evaluateAutomaticAllocationCoherence({
                destinationKey,
                targetFunnel: funnel,
                targetSectorId: sector.id,
                targetSectorName: sector.name,
                commercialLine: handoffCommercialLine,
                operator: {
                  id: op.id,
                  name: opNameById.get(op.id) || op.name || op.id,
                  area: typeof op.area === "string" ? op.area : null,
                  funnels: Array.isArray(op.funnels) ? op.funnels : [],
                },
                sectors: normalizedSectorsForN2,
              });
              return coherence.coherent;
            });
            eligible.sort(
              (a, b) =>
                (a.leadsReceivedCount || 0) -
                  (a.compensation || 0) -
                  ((b.leadsReceivedCount || 0) - (b.compensation || 0)) ||
                (a.leadsReceivedCount || 0) - (b.leadsReceivedCount || 0) ||
                a.id.localeCompare(b.id),
            );
            const chosen = eligible[0];
            if (!chosen || !rodizio) {
              result = { status: "waiting_for_team", ...empty };
              pendingIssue = rodizio ? "no_eligible_operator" : "rodizio_unconfigured";
            } else {
              const operator = {
                id: chosen.id,
                name: registered.find((op) => op.id === chosen.id)!.name,
              };
              const deal = shouldCreateDeal
                ? await ensureDeal(
                    {
                      tenantId: key.tenantId,
                      conversationId: key.conversationId,
                      contactId: contact.id,
                      contactPhone: contact.phone || "",
                      clientName: request.clientName,
                      companyName: request.companyName,
                      targetOperatorId: operator.id,
                      targetOperatorName: operator.name,
                      targetFunnel: funnel!,
                      funnelStage:
                        readiness.action === "review" ? "outros" : request.route.funnelStage,
                      collectedData: Object.fromEntries(
                        Object.entries(request.data).map(([name, field]) => [
                          name,
                          {
                            value: field.value || "",
                            status:
                              field.status === "filled"
                                ? ("filled" as const)
                                : ("pending" as const),
                          },
                        ]),
                      ),
                      requireConfiguredPipeline: true,
                      reuseScope: "person_and_funnel",
                      destination: shouldCreateDeal
                        ? { pipelineId: destination.pipelineId!, stageId: destination.stageId! }
                        : undefined,
                    },
                    tx,
                  ).catch(() => {
                    throw new HandoffOperationalError("crm_failed");
                  })
                : null;
              if (shouldCreateDeal && (!deal?.success || !deal.dealId))
                throw new HandoffOperationalError("crm_failed");
              if (options.signal?.aborted)
                throw new HandoffOperationalError("processing_cancelled");

              const dedicatedConn = !isSiteConversationId(state.conv.id)
                ? await resolveOperatorDedicatedConnection(tx as any, key.tenantId, operator.id)
                : null;
              let assignedVersion: number;
              let targetConversationId: string | undefined;
              let targetWhatsappConnectionId: string | null | undefined;

              if (dedicatedConn && (state.conv.whatsappConnectionId ?? null) !== dedicatedConn.id) {
                const handoff = await handoffConversationAcrossChannels(tx as any, {
                  tenantId: key.tenantId,
                  sourceConversation: state.conv,
                  targetConnectionId: dedicatedConn.id,
                  targetConnectionInfo: dedicatedConn,
                  targetQueueState: "meus",
                  targetOperatorId: operator.id,
                  targetOperatorName: operator.name,
                  targetSectorId: sector.id,
                  actorName: getAiPersona(key.tenantId).name,
                  preferredDealId: deal?.dealId || null,
                  preserveSourceOperatorId: operator.id,
                  updateContactWallet: true,
                });
                assignedVersion = handoff.targetConversation.version;
                targetConversationId = handoff.targetConversation.id;
                targetWhatsappConnectionId = handoff.targetConversation.whatsappConnectionId ?? null;
              } else {
                const now = new Date();
                const [assigned] = await tx
                  .update(conversations)
                  .set({
                    operatorId: operator.id,
                    sectorId: sector.id,
                    queueState: "meus",
                    lastMessageTime: now,
                    unreadCount: sql`GREATEST(COALESCE(${conversations.unreadCount}, 0), 1)`,
                    version: sql`${conversations.version} + 1`,
                    updatedAt: now,
                  })
                  .where(
                    and(
                      eq(conversations.tenantId, key.tenantId),
                      eq(conversations.id, key.conversationId),
                      isNull(conversations.operatorId),
                      ne(conversations.queueState, "meus"),
                      ne(conversations.queueState, "finalizados"),
                    ),
                  )
                  .returning({ id: conversations.id, version: conversations.version });
                if (!assigned) throw new HandoffOperationalError("assignment_failed");
                assignedVersion = assigned.version;
                await tx
                  .update(contacts)
                  .set({ walletOperatorId: operator.id, responsibleName: operator.name })
                  .where(and(eq(contacts.tenantId, key.tenantId), eq(contacts.id, contact.id)));
              }

              const next = all.map((op) =>
                op.id !== operator.id
                  ? op
                  : {
                      ...op,
                      compensation: Math.max(0, (op.compensation || 0) - 1),
                      leadsReceivedCount: (op.leadsReceivedCount || 0) + 1,
                      recentLeads: [
                        {
                          chatId: targetConversationId || key.conversationId,
                          clientName: request.clientName,
                          receivedAt: new Date().toISOString(),
                        },
                        ...(op.recentLeads || []).slice(0, 9),
                      ],
                    },
              );
              await writeIndustrialRodizio(tx, key.tenantId, rodizio.id, {
                ...config,
                flowOperators: next,
              });
              result = {
                status: "transferred",
                operator,
                deal,
                conversationVersion: assignedVersion,
                sectorId: sector.id,
                destinationRevision: configuration.revision,
                ...(targetConversationId
                  ? { targetConversationId, targetWhatsappConnectionId }
                  : {}),
              };
            }
          }
          const attempts = (state.meta.handoffAttempts || 0) + 1;
          const meta: HandoffMetadata = {
            ...state.meta,
            ...(pendingIssue
              ? recordHandoffIssue(state.meta, key.cycle, pendingIssue)
              : { handoffIssue: null }),
            needsReview: readiness.action === "review",
            handoffAttempts: attempts,
            handoffNextAttemptAt: new Date(
              Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** Math.min(attempts - 1, 5)),
            ).toISOString(),
            ...(result.operator
              ? {
                  allocatedOperatorId: result.operator.id,
                  allocatedOperatorName: result.operator.name,
                }
              : {}),
            ...(result.deal
              ? {
                  localCrmDealId: result.deal.dealId,
                  localCrmDealTitle: result.deal.dealTitle,
                  localCrmDealAction: result.deal.action,
                }
              : {}),
          };
          if (result.status === "transferred" || result.status === "resolved") {
            const committedDate = new Date();
            const committedIso = committedDate.toISOString();
            const isOpAbsent = Boolean(
              result.operator?.isAbsent || request.route.targetOperator?.isAbsent,
            );
            const isDirectTransfer = request.route.reason === "direct_operator_requested";
            let confirmationText: string | null = null;
            if (result.status === "transferred" && result.operator?.name) {
              const loadedBh = await loadIndustrialBusinessHoursForTenant(
                tx,
                key.tenantId,
                committedDate,
                settings as unknown as Record<string, unknown>,
              );
              const bhEval: IndustrialBusinessHoursEvaluation = loadedBh.evaluation;
              confirmationText =
                bhEval.enabled && bhEval.status !== "open"
                  ? buildFallbackIndustrialBusinessHoursClosing(bhEval, {
                      operatorName: result.operator.name,
                      isOperatorAbsent: isOpAbsent,
                      mode: "transferred",
                    })
                  : industrialHandoffMessage(result.status, result.operator.name, {
                      isOperatorAbsent: isOpAbsent,
                      isDirectOperatorTransfer: isDirectTransfer,
                    });
            } else {
              confirmationText = industrialHandoffMessage(
                result.status,
                result.operator?.name,
                {
                  isOperatorAbsent: isOpAbsent,
                  isDirectOperatorTransfer: isDirectTransfer,
                },
              );
            }
            meta.handoffReceipt = {
              cycle: key.cycle,
              committedAt: committedIso,
              result,
            };
            meta.handoffOutbox = {
              cycle: key.cycle,
              operatorNotificationRequired: Boolean(
                result.status === "transferred" && result.operator?.id,
              ),
              operatorNotifiedAt: null,
              clientConfirmationRequired: Boolean(
                result.status === "transferred" && confirmationText,
              ),
              clientConfirmationText: confirmationText,
              clientNotifiedAt: null,
              attempts: 0,
              nextAttemptAt: new Date(Date.now() + (options.recovery ? 0 : 25_000)).toISOString(),
            };
          }
          await persist(tx, key, state, result, meta);
          if (result.status === "transferred") {
            await archiveDuplicateInProgressWhatsappFlowsForContact(tx, {
              tenantId: key.tenantId,
              contactId: contact.id,
              winningConversationId: result.targetConversationId || key.conversationId,
              excludeConversationIds: [key.conversationId, result.targetConversationId],
            });
          }
          return result;
        });
        if (commitResult.status === "transferred" && commitResult.operator?.id) {
          const targetConvId = commitResult.targetConversationId || key.conversationId;
          void import("../commercial/tma")
            .then(({ recordCommercialTransfer }) =>
              recordCommercialTransfer(
                key.tenantId,
                targetConvId,
                commitResult.operator!.id,
                commitResult.conversationVersion ?? 1,
                new Date(),
              ),
            )
            .catch(() => {});
        }
        return commitResult;
      } catch (error) {
        // A transação anterior já reverteu TODOS os efeitos. Só a pendência é registrada agora.
        await database.transaction(async (tx) => {
          const state = await lockFlow(tx, key);
          if (
            !state ||
            state.meta.handoffReceipt?.cycle === key.cycle ||
            !ownsAutomation(state.conv) ||
            finished.has(state.flow.outcome || "")
          )
            return;
          const attempts = (state.meta.handoffAttempts || 0) + 1;
          await persist(
            tx,
            key,
            state,
            { status: "handoff_failed", ...empty },
            {
              ...state.meta,
              ...recordHandoffIssue(
                state.meta,
                key.cycle,
                error instanceof HandoffOperationalError
                  ? error.issueCode
                  : error instanceof IndustrialSettingsError
                    ? error.diagnosticCode
                    : "transaction_failed",
              ),
              handoffAttempts: attempts,
              handoffNextAttemptAt: new Date(
                Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** Math.min(attempts - 1, 5)),
              ).toISOString(),
            },
          );
        });
        return { status: "handoff_failed", ...empty };
      }
    },
    /** Reserva tentativa de entrega pós-commit (aviso ao operador e confirmação ao cliente). */
    async claimPostCommitOutbox(
      key: IndustrialFlowKey,
      options: { immediate?: boolean } = {},
    ): Promise<{
      receipt: HandoffReceipt;
      outbox: HandoffOutbox;
      request?: HandoffRequest;
      needOperatorNotification: boolean;
      needClientConfirmation: boolean;
    } | null> {
      return database.transaction(async (tx) => {
        const state = await lockFlow(tx, key);
        if (!state) return null;
        const receipt = state.meta.handoffReceipt;
        const outbox = state.meta.handoffOutbox;
        if (!receipt || receipt.cycle !== key.cycle || !outbox || outbox.cycle !== key.cycle) {
          return null;
        }
        const assignedOpId = receipt.result.operator?.id || null;
        let effectiveConv = state.conv;
        if (receipt.result.targetConversationId && receipt.result.targetConversationId !== state.conv.id) {
          const [redirectedConv] = await tx
            .select()
            .from(conversations)
            .where(
              and(
                eq(conversations.tenantId, key.tenantId),
                eq(conversations.id, receipt.result.targetConversationId),
              ),
            )
            .limit(1);
          if (redirectedConv) {
            effectiveConv = redirectedConv;
          }
        }
        const humanChanged =
          effectiveConv.queueState === "finalizados" ||
          Boolean(
            assignedOpId &&
            (effectiveConv.operatorId !== assignedOpId || effectiveConv.queueState !== "meus"),
          );
        const nowIso = new Date().toISOString();
        if (humanChanged) {
          await tx
            .update(agentFlowStates)
            .set({
              metadata: {
                ...state.meta,
                handoffOutbox: {
                  ...outbox,
                  clientCancelledAt:
                    outbox.clientCancelledAt ||
                    (!outbox.clientNotifiedAt && outbox.clientConfirmationRequired ? nowIso : null),
                  operatorCancelledAt:
                    outbox.operatorCancelledAt ||
                    (!outbox.operatorNotifiedAt && outbox.operatorNotificationRequired
                      ? nowIso
                      : null),
                  cancellationReason:
                    state.conv.queueState === "finalizados"
                      ? "conversation_closed"
                      : "owner_changed",
                },
              },
            })
            .where(
              and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, key.flowId)),
            );
          return null;
        }
        const attemptCount =
          Number.isSafeInteger(outbox.attempts) && outbox.attempts >= 0 ? outbox.attempts : 0;
        if (
          attemptCount >= 6 ||
          (!(options.immediate && !attemptCount) &&
            Date.parse(outbox.nextAttemptAt || "") > Date.now())
        )
          return null;

        const needOperatorNotification = Boolean(
          outbox.operatorNotificationRequired === true &&
          !outbox.operatorNotifiedAt &&
          !outbox.operatorCancelledAt &&
          assignedOpId,
        );
        const needClientConfirmation = Boolean(
          outbox.clientConfirmationRequired === true &&
          !outbox.clientNotifiedAt &&
          !outbox.clientCancelledAt &&
          outbox.clientConfirmationText &&
          !humanChanged,
        );

        if (!needOperatorNotification && !needClientConfirmation) {
          return null;
        }

        const attempts = attemptCount + 1;
        const updatedOutbox: HandoffOutbox = {
          ...outbox,
          attempts,
          nextAttemptAt: new Date(
            Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** Math.min(attempts - 1, 5)),
          ).toISOString(),
        };
        await tx
          .update(agentFlowStates)
          .set({
            metadata: {
              ...state.meta,
              handoffOutbox: updatedOutbox,
            },
          })
          .where(
            and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, key.flowId)),
          );

        return {
          receipt,
          outbox: updatedOutbox,
          request: state.meta.handoffRequest,
          needOperatorNotification,
          needClientConfirmation,
        };
      });
    },
    /** Confirma a entrega dos avisos pós-commit para não reexecutar no worker. */
    async ackPostCommit(
      key: IndustrialFlowKey,
      ack: { operatorNotified?: boolean; clientNotified?: boolean },
    ): Promise<boolean> {
      if (!ack.operatorNotified && !ack.clientNotified) return false;
      return database.transaction(async (tx) => {
        const state = await lockFlow(tx, key);
        if (!state) return false;
        const outbox = state.meta.handoffOutbox;
        if (!outbox || outbox.cycle !== key.cycle) return false;
        const nowIso = new Date().toISOString();
        const updatedOutbox: HandoffOutbox = {
          ...outbox,
          operatorNotifiedAt: ack.operatorNotified
            ? outbox.operatorNotifiedAt || nowIso
            : outbox.operatorNotifiedAt,
          clientNotifiedAt: ack.clientNotified
            ? outbox.clientNotifiedAt || nowIso
            : outbox.clientNotifiedAt,
          operatorIssue: ack.operatorNotified ? null : outbox.operatorIssue,
          clientIssue: ack.clientNotified ? null : outbox.clientIssue,
        };
        await tx
          .update(agentFlowStates)
          .set({
            metadata: {
              ...state.meta,
              handoffOutbox: updatedOutbox,
            },
          })
          .where(
            and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, key.flowId)),
          );
        return true;
      });
    },
    async recordPostCommitFailure(
      key: IndustrialFlowKey,
      failure: { operatorFailed?: boolean; clientFailed?: boolean },
    ): Promise<boolean> {
      if (!failure.operatorFailed && !failure.clientFailed) return false;
      return database.transaction(async (tx) => {
        const state = await lockFlow(tx, key);
        const outbox = state?.meta.handoffOutbox;
        if (
          !state ||
          !outbox ||
          outbox.cycle !== key.cycle ||
          state.meta.handoffReceipt?.cycle !== key.cycle
        )
          return false;
        const updated = { ...outbox };
        if (
          failure.operatorFailed &&
          outbox.operatorNotificationRequired &&
          !outbox.operatorNotifiedAt &&
          !outbox.operatorCancelledAt
        )
          updated.operatorIssue = createHandoffIssue(
            "operator_notification_failed",
            key.cycle,
            outbox.operatorIssue,
          );
        if (
          failure.clientFailed &&
          outbox.clientConfirmationRequired &&
          !outbox.clientNotifiedAt &&
          !outbox.clientCancelledAt
        )
          updated.clientIssue = createHandoffIssue(
            "client_confirmation_failed",
            key.cycle,
            outbox.clientIssue,
          );
        await tx
          .update(agentFlowStates)
          .set({ metadata: { ...state.meta, handoffOutbox: updated } })
          .where(
            and(eq(agentFlowStates.tenantId, key.tenantId), eq(agentFlowStates.id, key.flowId)),
          );
        return true;
      });
    },
  };
}
