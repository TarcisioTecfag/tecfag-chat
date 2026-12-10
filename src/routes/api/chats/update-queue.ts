import { syncConversationDeals, DEAL_REQUIRED_MESSAGE } from "../../../lib/crm/deal-associations";
import { createFileRoute } from "@tanstack/react-router";
import { db } from "../../../db";
import { conversations, contacts, messages, operators, sectors, agentFlowStates } from "../../../db/schema";
import { eq, and, sql, isNull } from "drizzle-orm";
import { SessionManager } from "../../../lib/baileys/session-manager";
import { auditService } from "../../../lib/audit-service";
import { recordCrmAction } from "../../../lib/crm/action-history";
import { requireSession } from "../../../lib/auth-session";
import { getAiPersona } from "../../../lib/ai-persona";
import { recordCommercialTransfer } from "../../../lib/commercial/tma";
import { SlaEngine } from "../../../lib/sla-engine";
import { SdrDebouncer } from "../../../lib/valentina/sdr-debouncer";
import { requireConversationAccess, requireConversationSendAccess, hasWhatsappConnectionAccess } from "../../../lib/access-control/conversation-access";
import { loadOperatorAccess } from "../../../lib/access-control/operator-context";
import { getDealContext, isCurrentDealEligible, recordConversationAction, endDealContext, selectDealContext, assertDealContextVersion, DealContextError, findActiveGraceDeal } from "../../../lib/crm/conversation-deal-context";
import { requireCrmDealAccess } from "../../../lib/access-control/crm-record-access";
import { setAttendanceActor } from "../../../lib/attendance-events";
import {
  handoffConversationAcrossChannels,
  isDedicatedBaileysRoutingEnabled,
  resolveTargetConnectionForTransfer,
  type DedicatedConnectionInfo,
} from "../../../lib/whatsapp/dedicated-routing";
import {
  isManualTransferReasonRequired,
  validateManualTransferReason,
  type ValidatedManualTransferReason,
} from "../../../lib/crm/manual-transfer-reason";

export const Route = createFileRoute("/api/chats/update-queue")({
  server: {
    handlers: {
      OPTIONS: async () => {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
          },
        });
      },
      POST: async ({ request }) => {
        const corsHeaders = {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        };

        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const session = auth.session;

          const body = await request.json();
          const { conversationId, queueState, operatorId, sectorId, expectedVersion } = body;

          if (!conversationId || !queueState) {
            return new Response(
              JSON.stringify({ error: "conversationId e queueState são obrigatórios" }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          if (!["meus", "fila", "finalizados", "automacao"].includes(queueState) ||
              (operatorId !== undefined && operatorId !== null && typeof operatorId !== "string") ||
              (sectorId !== undefined && sectorId !== null && typeof sectorId !== "string")) {
            return Response.json({ error: "Estado ou operador inválido." }, { status: 400 });
          }

          if (expectedVersion === undefined || expectedVersion === null || isNaN(Number(expectedVersion))) {
            return new Response(
              JSON.stringify({ error: "expectedVersion é obrigatório para controle de concorrência otimista" }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          // 1. Verificar conversa existente dentro do tenant da sessão
          const denied = await requireConversationAccess(session, conversationId);
          if (denied) return denied;
          if (body.nextDealId !== undefined) {
            if (typeof body.nextDealId !== "string" || !body.nextDealId || queueState === "finalizados") return Response.json({ error: "Negociação de destino inválida." }, { status: 400 });
            const deniedDeal = await requireCrmDealAccess(session, body.nextDealId);
            if (deniedDeal) return deniedDeal;
          }
          const [conv] = await db
            .select()
            .from(conversations)
            .where(
              and(
                eq(conversations.id, conversationId),
                eq(conversations.tenantId, session.tenantId)
              )
            );

          if (!conv) {
            return new Response(
              JSON.stringify({ error: "Conversa não encontrada para este tenant" }),
              { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          const permissions = session.permissions.chat;
          const dedicatedRoutingActive =
            typeof isDedicatedBaileysRoutingEnabled === "function"
              ? await isDedicatedBaileysRoutingEnabled(db, session.tenantId)
              : false;
          if (conv.whatsappConnectionId) {
            const deniedSend = await requireConversationSendAccess(session, conversationId);
            if (deniedSend) return deniedSend;
            if (!dedicatedRoutingActive && queueState === "meus" && operatorId !== session.operator.id) {
              const targetAccess = await loadOperatorAccess(session.tenantId, operatorId);
              if (!targetAccess || !await hasWhatsappConnectionAccess(targetAccess, conv.whatsappConnectionId, "send"))
                return Response.json({ error: "O responsável de destino não tem permissão para enviar por este número." }, { status: 403 });
            }
          }
          const isOwner = conv.operatorId === session.operator.id;
          const isActiveOtherOwner =
            conv.queueState !== "finalizados" && Boolean(conv.operatorId) && !isOwner;
          const isOverride = permissions.canOverrideChat === true;
          const can = (permission: boolean) => permission === true;
          const forbidden = () => Response.json({ error: "Permissão insuficiente para alterar este atendimento.", code: "FORBIDDEN" }, { status: 403 });

          // Captura, tomada de controle e transferência são ações distintas. O operador
          // de destino só pode ser escolhido quando há permissão de transferência.
          // Atendimentos já finalizados não têm dono ativo: podem ser reativados por quem tem
          // canCaptureChat ou transferidos por quem tem canTransferChat (canOverrideChat vale para ativos).
          if (queueState === "meus") {
            if (!operatorId) return Response.json({ error: "Informe o responsável pelo atendimento." }, { status: 400 });
            if (operatorId === session.operator.id) {
              if (isActiveOtherOwner) {
                if (!can(isOverride)) return forbidden();
              } else if (!isOwner && !can(permissions.canCaptureChat === true)) {
                return forbidden();
              }
            } else if (!can(permissions.canTransferChat === true) ||
                       (isActiveOtherOwner && !can(isOverride))) {
              return forbidden();
            }
          } else if (queueState === "finalizados") {
            const canFinishUnassigned =
              !conv.operatorId &&
              conv.queueState !== "finalizados" &&
              can(permissions.canCaptureChat === true);
            if (!can(permissions.canFinishChat === true) || (!isOwner && !canFinishUnassigned)) return forbidden();
          } else if (!can(permissions.canTransferChat === true) ||
                     (isActiveOtherOwner && !can(isOverride))) {
            return forbidden();
          }

          if (queueState === "fila") {
            const isExplicitTransfer = body.isTransfer === true;
            const isAdmin = session.operator.role === "admin";
            if (isExplicitTransfer || !isAdmin) {
              return Response.json(
                {
                  error:
                    "Selecione um operador responsável para transferir o atendimento. Não é permitido transferir para uma fila sem operador.",
                  code: "OPERATOR_REQUIRED_FOR_TRANSFER",
                },
                { status: 400 },
              );
            }
          }

          if (queueState === "meus") {
            const [target] = await db.select({ id: operators.id }).from(operators).where(and(
              eq(operators.id, operatorId), eq(operators.tenantId, session.tenantId)
            ));
            if (!target) return Response.json({ error: "Operador não encontrado neste tenant." }, { status: 400 });
          }
          let targetSectorName: string | null = null;
          if (sectorId) {
            const [sector] = await db.select({ id: sectors.id, name: sectors.name }).from(sectors).where(and(
              eq(sectors.id, sectorId), eq(sectors.tenantId, session.tenantId)
            ));
            if (!sector) return Response.json({ error: "Setor não encontrado neste tenant." }, { status: 400 });
            targetSectorName = sector.name;
          }
          if (sectorId !== undefined && sectorId !== conv.sectorId && !can(permissions.canTransferChat === true)) {
            return forbidden();
          }

          if (queueState === "meus") {
            const hasDeal = await db.transaction((tx) => syncConversationDeals(tx, session.tenantId, conv.id, conv.contactId, session.operator.id));
            if (!hasDeal) return Response.json({ error: DEAL_REQUIRED_MESSAGE, code: "DEAL_REQUIRED", conversationId: conv.id }, { status: 409 });
          }

          // R5 — Motivo obrigatório em transferências manuais para outro operador
          const isManualTransferToOtherOperator =
            queueState === "meus" &&
            Boolean(operatorId) &&
            operatorId !== session.operator.id &&
            (conv.operatorId !== operatorId ||
              conv.queueState !== "meus" ||
              body.isTransfer === true);
          let validatedTransferReason: ValidatedManualTransferReason | null = null;
          if (isManualTransferToOtherOperator) {
            const hasTransferReasonInput = Boolean(
              (typeof body.transferReasonCode === "string" && body.transferReasonCode.trim()) ||
                (typeof body.transferReasonText === "string" && body.transferReasonText.trim()),
            );
            if (isManualTransferReasonRequired(session.tenantId) || hasTransferReasonInput) {
              const reasonCheck = validateManualTransferReason({
                reasonCode: body.transferReasonCode,
                reasonText: body.transferReasonText,
              });
              if (reasonCheck.ok) {
                validatedTransferReason = reasonCheck.value;
              } else if (isManualTransferReasonRequired(session.tenantId)) {
                return new Response(
                  JSON.stringify({ error: reasonCheck.error, code: reasonCheck.code }),
                  { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
                );
              }
            }
          }

          // 2. Determinar responsável e persona dinamicamente
          const aiPersona = getAiPersona(session.tenantId);
          const aiName = `${aiPersona.name} IA`;
          const targetOpId = queueState === "meus" ? operatorId : null;

          let respName = "Na Fila";
          let systemMessageText = "";

          if (queueState === "meus" && targetOpId) {
            const [op] = await db
              .select({ name: operators.name })
              .from(operators)
              .where(
                and(
                  eq(operators.id, targetOpId),
                  eq(operators.tenantId, session.tenantId)
                )
              );
            const opName = op?.name || "Operador";
            respName = opName;
            const isTransferMessage =
              isManualTransferToOtherOperator ||
              (conv.operatorId !== targetOpId && conv.queueState === "meus");
            systemMessageText = isTransferMessage
              ? `Atendimento transferido para ${opName} por ${session.operator.name}.`
              : `Atendimento assumido por ${opName}.`;
            if (targetSectorName) systemMessageText += ` Setor: ${targetSectorName}.`;
            if (validatedTransferReason) {
              systemMessageText += ` Motivo: ${validatedTransferReason.formattedReason}.`;
            }
          } else if (queueState === "fila") {
            respName = "Na Fila";
            systemMessageText = targetSectorName ? `Atendimento transferido para a fila de ${targetSectorName} por ${session.operator.name}.` : `Atendimento devolvido para a Fila de Espera.`;
          } else if (queueState === "finalizados") {
            respName = "Finalizado";
            systemMessageText = `Atendimento encerrado e encaminhado para os Finalizados.`;
          } else if (queueState === "automacao") {
            respName = aiName;
            systemMessageText = `Atendimento direcionado para a Automação (${aiName}).`;
          }

          // 2.5. Resolver canal WhatsApp de destino (somente quando o modo exclusivo Baileys está ativado)
          const isSiteConv = typeof conv.id === "string" && conv.id.startsWith("conv-lc-");
          const resolvedChannelTarget =
            dedicatedRoutingActive &&
            queueState !== "finalizados" &&
            !isSiteConv &&
            typeof resolveTargetConnectionForTransfer === "function"
              ? await resolveTargetConnectionForTransfer(db, session.tenantId, queueState, targetOpId)
              : {
                  featureEnabled: false,
                  connectionId: conv.whatsappConnectionId ?? null,
                  connectionInfo: null as DedicatedConnectionInfo | null,
                };
          const willRedirectChannel =
            dedicatedRoutingActive &&
            resolvedChannelTarget.featureEnabled &&
            queueState !== "finalizados" &&
            !isSiteConv &&
            typeof handoffConversationAcrossChannels === "function" &&
            (conv.whatsappConnectionId ?? null) !== (resolvedChannelTarget.connectionId ?? null);

          // 3. Concorrência Atômica com incremento de version dentro de db.transaction
          const transitionNow = new Date();
          const isEnteringOperatorInbox =
            queueState === "meus" &&
            Boolean(targetOpId) &&
            (conv.operatorId !== targetOpId || conv.queueState !== "meus");
          const isTransferredToOtherOperator =
            isEnteringOperatorInbox && targetOpId !== session.operator.id;
          const updateData: Record<string, any> = {
            queueState,
            version: sql`${conversations.version} + 1`,
            updatedAt: transitionNow,
            ...(isEnteringOperatorInbox ? { lastMessageTime: transitionNow } : {}),
            ...(isTransferredToOtherOperator
              ? { unreadCount: sql`GREATEST(COALESCE(${conversations.unreadCount}, 0), 1)` }
              : {}),
          };

          if (queueState !== "finalizados") {
            updateData.operatorId = targetOpId;
          } else {
            updateData.supervisorAttentionAt = null;
            updateData.supervisorAttentionOperatorId = null;
            updateData.supervisorAttentionMessage = null;
            updateData.supervisorAttentionBy = null;
            updateData.supervisorAttentionMessageId = null;
          }
          if (sectorId !== undefined) {
            updateData.sectorId = sectorId || null;
          }

          class ConcurrencyConflictError extends Error {
            currentConv: any;
            constructor(currentConv: any) {
              super("Conflito de concorrência detectado");
              this.name = "ConcurrencyConflictError";
              this.currentConv = currentConv;
            }
          }

          let updatedConv: any;
          let closedSourceConv: typeof conversations.$inferSelect | null = null;
          let redirectedChannel = false;
          let targetConnectionInfo: DedicatedConnectionInfo | null = resolvedChannelTarget.connectionInfo;
          try {
            updatedConv = await db.transaction(async (tx) => {
              await setAttendanceActor(tx, session.tenantId, session.operator.name, session.operator.id);
              const state = await getDealContext(tx, session.tenantId, conversationId, session.operator.id);
              const isClose = queueState === "finalizados";
              // Captura inicial e encerramento (finalizados) não exigem negociação vinculada/selecionada.
              if (!isClose && body.expectedContextVersion !== undefined) assertDealContextVersion(state.context, body.expectedContextVersion);
              const isCapture = queueState === "meus" && operatorId === session.operator.id &&
                (state.conversation.operatorId !== session.operator.id || state.conversation.queueState !== "meus");
              if (!isCapture && !isClose) assertDealContextVersion(state.context, body.expectedContextVersion);
              if (body.nextDealId && !state.deals.some(d => d.id === body.nextDealId && isCurrentDealEligible(d))) throw new DealContextError("A negociação de destino deve estar vinculada (em andamento ou pausada).", "INVALID_DEAL_CONTEXT", 400);
              const graceDeal = !state.context.currentDealId ? findActiveGraceDeal(state.deals, [state.context.currentDealId, state.context.previousDealId], Date.now(), session.operator.id) : null;
              if (!isCapture && !isClose && !state.context.currentDealId && !graceDeal && !body.nextDealId && state.deals.some(isCurrentDealEligible)) {
                throw new DealContextError("Selecione a negociação deste atendimento antes de transferir.", "DEAL_CONTEXT_REQUIRED");
              }

              if (willRedirectChannel) {
                if (state.conversation.version !== Number(expectedVersion)) {
                  throw new ConcurrencyConflictError(state.conversation);
                }
                const handoff = await handoffConversationAcrossChannels(tx, {
                  tenantId: session.tenantId,
                  sourceConversation: state.conversation,
                  targetConnectionId: resolvedChannelTarget.connectionId,
                  targetConnectionInfo: resolvedChannelTarget.connectionInfo,
                  targetQueueState: queueState as "meus" | "fila" | "automacao",
                  targetOperatorId: targetOpId,
                  targetOperatorName: respName,
                  targetSectorId: sectorId !== undefined ? (sectorId || null) : undefined,
                  targetSectorName,
                  actorOperatorId: session.operator.id,
                  actorName: session.operator.name,
                  preferredDealId: body.nextDealId || state.context.currentDealId || graceDeal?.id || null,
                  transferReason: validatedTransferReason,
                  updateContactWallet: true,
                });
                redirectedChannel = handoff.redirected;
                closedSourceConv = handoff.sourceConversation;
                targetConnectionInfo = handoff.targetConnection;

                const convResult: any = { ...handoff.targetConversation };
                if (convResult.contactId) {
                  const [cRow] = await tx
                    .select({ name: contacts.name })
                    .from(contacts)
                    .where(and(eq(contacts.id, convResult.contactId), eq(contacts.tenantId, session.tenantId)))
                    .limit(1);
                  if (cRow?.name) convResult.contactName = cRow.name;
                }

                // Se saiu da automação em tenant industrial, encerrar/cancelar ciclo de silêncio da IA na origem
                if (aiPersona.triagePolicy === "industrial" && queueState !== "automacao") {
                  const now = new Date();
                  await tx
                    .update(agentFlowStates)
                    .set({
                      metadata: sql`${agentFlowStates.metadata} || '{"followUpStage":0}'::jsonb`,
                      ...(queueState === "meus"
                        ? { outcome: "transferred", completedAt: now }
                        : {}),
                      lastInteractionAt: now,
                    })
                    .where(
                      and(
                        eq(agentFlowStates.tenantId, session.tenantId),
                        eq(agentFlowStates.conversationId, conversationId),
                        isNull(agentFlowStates.completedAt),
                      ),
                    );
                }

                return convResult;
              }

              const updatedRows = await tx
                .update(conversations)
                .set(updateData)
                .where(
                  and(
                    eq(conversations.id, conversationId),
                    eq(conversations.tenantId, session.tenantId),
                    eq(conversations.version, Number(expectedVersion))
                  )
                )
                .returning();

              if (updatedRows.length === 0) {
                const [current] = await tx
                  .select()
                  .from(conversations)
                  .where(
                    and(
                      eq(conversations.id, conversationId),
                      eq(conversations.tenantId, session.tenantId)
                    )
                  );
                throw new ConcurrencyConflictError(current);
              }

              const convResult = updatedRows[0];

              // Atualizar responsável e carteira no contato atomicamente
              if (convResult.contactId) {
                const [updatedContact] = await tx
                  .update(contacts)
                  .set({
                    responsibleName: respName,
                    ...(queueState === "meus" && targetOpId ? { walletOperatorId: targetOpId } : {}),
                  })
                  .where(
                    and(
                      eq(contacts.id, convResult.contactId),
                      eq(contacts.tenantId, session.tenantId)
                    )
                  )
                  .returning({ name: contacts.name });
                if (updatedContact?.name) {
                  (convResult as any).contactName = updatedContact.name;
                }
              }

              // Gravar mensagem de sistema atômica no histórico
              if (systemMessageText) {
                const messageId = `sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                await tx.insert(messages).values({
                  id: messageId,
                  tenantId: session.tenantId,
                  conversationId,
                  whatsappConnectionId: convResult.whatsappConnectionId ?? null,
                  senderType: "system",
                  senderName: "Sistema",
                  metaDetails: {
                    attendanceActor: { name: session.operator.name, operatorId: session.operator.id },
                    attendanceSkip: true,
                    ...(validatedTransferReason
                      ? {
                          transferReasonCode: validatedTransferReason.reasonCode,
                          transferReasonLabel: validatedTransferReason.reasonLabel,
                          transferReasonText: validatedTransferReason.reasonText,
                          transferReason: validatedTransferReason.formattedReason,
                        }
                      : {}),
                  },
                  content: systemMessageText,
                  isInternalNote: true,
                  direction: "outbound",
                  provider: "system",
                  status: "accepted",
                  sentAt: new Date(),
                  updatedAt: new Date(),
                });
                await recordConversationAction(tx, {
                  tenantId: session.tenantId, conversationId, dealId: state.context.currentDealId || body.nextDealId || graceDeal?.id || null,
                  operatorId: session.operator.id, messageId, content: systemMessageText, type: "system_event",
                  metadata: {
                    fromQueueState: state.conversation.queueState,
                    toQueueState: queueState,
                    fromOperatorId: state.conversation.operatorId,
                    toOperatorId: convResult.operatorId,
                    fromSectorId: state.conversation.sectorId,
                    toSectorId: convResult.sectorId,
                    ...(validatedTransferReason
                      ? {
                          transferReasonCode: validatedTransferReason.reasonCode,
                          transferReasonLabel: validatedTransferReason.reasonLabel,
                          transferReasonText: validatedTransferReason.reasonText,
                          transferReason: validatedTransferReason.formattedReason,
                          reason: validatedTransferReason.formattedReason,
                        }
                      : {}),
                  },
                });
              }
              if (body.nextDealId) await selectDealContext(tx, session.tenantId, conversationId, body.nextDealId, session.operator.id, state.context.version);
              if (queueState === "finalizados") await endDealContext(tx, session.tenantId, conversationId);

              // Se saiu da automação em tenant industrial, encerrar/cancelar ciclo de silêncio da IA
              if (aiPersona.triagePolicy === "industrial" && queueState !== "automacao") {
                const now = new Date();
                await tx
                  .update(agentFlowStates)
                  .set({
                    metadata: sql`${agentFlowStates.metadata} || '{"followUpStage":0}'::jsonb`,
                    ...(queueState === "meus" || queueState === "finalizados"
                      ? {
                          outcome: queueState === "meus" ? "transferred" : "abandoned",
                          completedAt: now,
                        }
                      : {}),
                    lastInteractionAt: now,
                  })
                  .where(
                    and(
                      eq(agentFlowStates.tenantId, session.tenantId),
                      eq(agentFlowStates.conversationId, conversationId),
                      isNull(agentFlowStates.completedAt),
                    ),
                  );
              }

              return convResult;
            });
          } catch (err: any) {
            if (err instanceof ConcurrencyConflictError || err?.name === "ConcurrencyConflictError") {
              console.warn(
                `[update-queue] Conflito de concorrência detectado na conversa ${conversationId}. Versão esperada: ${expectedVersion}, atual: ${err.currentConv?.version}`
              );

              return new Response(
                JSON.stringify({
                  error: "Conflito de concorrência: a conversa foi modificada ou capturada por outro atendente.",
                  code: "CONCURRENCY_CONFLICT",
                  current: err.currentConv,
                }),
                { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
              );
            }
            throw err;
          }

          const effectiveConversationId = updatedConv.id as string;

          if (queueState !== "automacao") {
            SdrDebouncer.getInstance().clearSession(conversationId);
            if (effectiveConversationId !== conversationId) {
              SdrDebouncer.getInstance().clearSession(effectiveConversationId);
            }
          }

          if (conv.operatorId !== targetOpId || conv.queueState !== queueState || redirectedChannel) {
            void recordCrmAction({
              tenantId: session.tenantId,
              operatorId: session.operator.id,
              operatorName: session.operator.name,
              action:
                queueState === "finalizados"
                  ? "close_conversation"
                  : targetOpId && targetOpId !== conv.operatorId
                    ? "transfer_conversation"
                    : "update_conversation",
              entityType: "conversation",
              entityId: effectiveConversationId,
              itemCount: 1,
              details: {
                conversationId: effectiveConversationId,
                previousQueueState: conv.queueState,
                queueState,
                previousOperatorId: conv.operatorId,
                toOperatorId: targetOpId ?? null,
                sectorId: sectorId ?? updatedConv.sectorId ?? null,
                ...(validatedTransferReason
                  ? {
                      transferReasonCode: validatedTransferReason.reasonCode,
                      transferReasonLabel: validatedTransferReason.reasonLabel,
                      transferReasonText: validatedTransferReason.reasonText,
                      transferReason: validatedTransferReason.formattedReason,
                    }
                  : {}),
              },
            }).catch(() => {});
            try {
              await recordCommercialTransfer(session.tenantId, effectiveConversationId, queueState === "meus" ? targetOpId : null, updatedConv.version, updatedConv.updatedAt);
            } catch (tmaError) {
              console.error("[update-queue] Falha ao registrar transferência comercial:", tmaError);
            }
          }

          // 7. Notificar SSE em tempo real para os atendentes conectados deste tenant
          const finalOperatorId = operatorId !== undefined ? operatorId : updatedConv.operatorId ?? null;
          const finalSectorId = sectorId !== undefined ? sectorId : updatedConv.sectorId ?? null;
          const finalWalletOperatorId = queueState === "meus" && finalOperatorId ? finalOperatorId : undefined;

          if (redirectedChannel && closedSourceConv) {
            void SlaEngine.getInstance().syncConversationQueueChange({
              tenantId: session.tenantId,
              conversationId: closedSourceConv.id,
              queueState: "finalizados",
              operatorId: closedSourceConv.operatorId ?? null,
            });
            SessionManager.getInstance().notifyPublic(session.tenantId, {
              type: "queue_update",
              conversationId: closedSourceConv.id,
              contactId: closedSourceConv.contactId,
              contactName: updatedConv.contactName || undefined,
              queueState: "finalizados",
              operatorId: closedSourceConv.operatorId ?? null,
              walletOperatorId: finalWalletOperatorId,
              sectorId: closedSourceConv.sectorId ?? null,
              responsibleName: respName,
              version: closedSourceConv.version,
            });
          }

          void SlaEngine.getInstance().syncConversationQueueChange({
            tenantId: session.tenantId,
            conversationId: effectiveConversationId,
            queueState,
            operatorId: finalOperatorId,
          });

          SessionManager.getInstance().notifyPublic(session.tenantId, {
            type: "queue_update",
            conversationId: effectiveConversationId,
            contactId: updatedConv.contactId,
            contactName: updatedConv.contactName || undefined,
            queueState,
            operatorId: finalOperatorId,
            walletOperatorId: finalWalletOperatorId,
            sectorId: finalSectorId,
            responsibleName: respName,
            version: updatedConv.version,
          });

          if (typeof effectiveConversationId === "string" && effectiveConversationId.startsWith("conv-lc-")) {
            import("../../../lib/livechat/site-delivery")
              .then(({ pushSiteAgentJoined, pushSiteChatClosed }) => {
                if (queueState === "meus") {
                  pushSiteAgentJoined(session.tenantId, effectiveConversationId, respName, systemMessageText);
                } else if (queueState === "finalizados") {
                  pushSiteChatClosed(session.tenantId, effectiveConversationId, systemMessageText);
                }
              })
              .catch(() => {});
          }

          // 7b. Se foi uma transferência para outro operador em "Meus Atendimentos", avisa no chat do Fagner/Valentina do operador!
          if (
            queueState === "meus" &&
            finalOperatorId &&
            (conv.operatorId !== finalOperatorId || redirectedChannel) &&
            session.operator.id !== finalOperatorId
          ) {
            import("../../../lib/valentina/operator-notifications")
              .then(({ notifyOperatorLeadTransferred }) =>
                notifyOperatorLeadTransferred({
                  tenantId: session.tenantId,
                  operatorId: finalOperatorId,
                  operatorName: respName,
                  conversationId: effectiveConversationId,
                  temperature: "quente",
                  transferSource: "manual_transfer",
                  transferredBy: session.operator.name || "Colega",
                }),
              )
              .catch((err) => console.warn("[update-queue] Falha ao enviar aviso IA de transferência:", err));
          }

          // 8. Se a conversa foi finalizada, enfileira auditoria de IA (suporta valem e tecfag)
          if (queueState === "finalizados") {
            auditService.enqueueAudit({
              tenantId: session.tenantId,
              conversationId: effectiveConversationId,
              operatorId: finalOperatorId || conv.operatorId || session.operator.id,
              contactName: null,
              force: true,
            }).catch((err) =>
              console.error("[update-queue] Erro ao enfileirar auditoria:", err)
            );
          }

          return new Response(
            JSON.stringify({
              success: true,
              conversationId: effectiveConversationId,
              sourceConversationId: conv.id,
              redirected: redirectedChannel,
              whatsappConnectionId: updatedConv.whatsappConnectionId ?? null,
              targetConnectionName: targetConnectionInfo?.name ?? null,
              targetConnectionDisconnected: Boolean(
                targetConnectionInfo && !targetConnectionInfo.isConnectedLive,
              ),
              contactId: updatedConv.contactId,
              queueState,
              operatorId: finalOperatorId,
              walletOperatorId: finalWalletOperatorId,
              sectorId: finalSectorId,
              responsibleName: respName,
              version: updatedConv.version,
            }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );

        } catch (e: any) {
          if (e instanceof DealContextError) return Response.json({ error: e.message, code: e.code }, { status: e.statusCode });
          console.error("[api/chats/update-queue] Erro ao atualizar fila da conversa:", e);
          return new Response(JSON.stringify({ error: e.message }), {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      },
    },
  },
});
