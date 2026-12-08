import { syncConversationDeals, lockContactDeals } from "../crm/deal-associations";
import {
  hasPendingServiceCsatForConversation,
  parseCsatReply,
  tryHandleIncomingServiceCsatReply,
} from "../crm/service-csat-engine";
import {
  findContactByAnyPhone,
  findConversationForContactPhone,
  resolveOrEnsureContactPhoneRow,
  type ContactPhoneItem,
} from "../crm/contact-phones";
import { runtimeSingleton } from "../runtime-singleton";
import { trackEventLoopOperation } from "../event-loop-watchdog";
import { db } from "../../db";
import {
  pendingInbounds,
  contacts,
  contactPhones,
  conversations,
  messages,
  mediaFiles,
  operators,
  agentFlowStates,
  agentConfigs,
} from "../../db/schema";
import { isNull, eq, and, desc, sql, or, like, notLike } from "drizzle-orm";
import { UniversalInboundMessage } from "./types";
import { getAiPersona, isSdrTenant } from "../ai-persona";
import { SessionManager } from "../baileys/session-manager";
import { SdrDebouncer } from "../valentina/sdr-debouncer";
import { restartIndustrialCycle } from "../triage/industrial-cycle-restart";
import {
  evaluateIndustrialSdrOwnershipGuard,
  fetchLatestPublicOutboundMessage,
} from "../triage/industrial-ownership-guard";
import {
  isAutomatedBotOrUraMessage,
  isClientDecliningTriage,
  isClientOptOutOrWrongContactWithoutReferral,
  isIndustrialInformativeSubflow,
  isPostCloseCourtesyOnlyMessage,
} from "../triage/industrial-policy";
import { normalizeCanonicalPhone, buildPhoneSearchTerms } from "../utils";
import { sendPushToOperator } from "../push-notifications";
import { checkAndSendOperatorStatusAutoReply } from "./status-auto-reply";
import { setAttendanceActor } from "../attendance-events";
import { SlaEngine } from "../sla-engine";
import { extractContinuityCode } from "../livechat/site-channel-policy";
import { extractMetaReferralAttribution, isTestEntityTitle } from "../marketing/crm-attribution";
import { processInboundWhatsAppAttribution } from "../marketing/rd-wa-attribution-engine";
import { analyzeMetaUnsupportedMessage, extractMetaUnsupportedDetails } from "./meta-message-text";
import { prepareMediaFileStorage, type PreparedMediaFileStorage } from "../object-storage";
import {
  deliverSdrDisabledRoutingEffects,
  isSdrEnabledForTenant,
  routeWhenSdrDisabled,
  routeWhenSdrDisabledInTx,
  type SdrDisabledRoutingResult,
} from "../triage/sdr-disabled-routing";
import {
  routeMetaInboundToDedicatedBaileys,
  type RouteMetaInboundToDedicatedResult,
} from "./dedicated-routing";
import {
  deliverTemplateReplyRoutingEffects,
  findActiveTemplateReplyMatchInTx,
  routeTemplateReplyInTx,
  type TemplateReplyRoutingResult,
} from "./template-reply-routing";
import crypto from "node:crypto";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class InboundProcessor {
  private static instance: InboundProcessor;

  private constructor() {}

  static getInstance(): InboundProcessor {
    if (!InboundProcessor.instance) {
      InboundProcessor.instance = runtimeSingleton("InboundProcessor", () => new InboundProcessor());
    }
    return InboundProcessor.instance;
  }

  /**
   * Processa evento de entrada de mensagem (Baileys ou Meta) de forma resiliente,
   * garantindo deduplicação, criação de contato/conversa, persistência e notificação.
   */
  async process(inbound: UniversalInboundMessage) {
    const { tenantId, externalEventId } = inbound;
    const id =
      "inb_" +
      crypto
        .createHash("sha256")
        .update(tenantId + ":" + externalEventId)
        .digest("hex");
    await db
      .insert(pendingInbounds)
      .values({
        id,
        tenantId,
        provider: inbound.provider,
        externalEventId,
        status: "pending",
        attempts: 0,
        nextRetryAt: new Date(),
        payload: {
          ...(inbound.rawPayload || {}),
          fromPhone: inbound.fromPhone,
          fromUserId: inbound.fromUserId,
          senderName: inbound.senderName,
          whatsappUsername: inbound.whatsappUsername,
          text: inbound.rawPayload?.text || inbound.text,
          timestamp: inbound.rawPayload?.timestamp || String(inbound.timestamp.getTime() / 1000),
        },
      })
      .onConflictDoNothing();
    let result;
    const endInboundTrack = trackEventLoopOperation(`inbound:${inbound.provider}:${tenantId}`);
    try {
      let preparedMediaStorage: PreparedMediaFileStorage | null = null;
      if (inbound.media?.dataBuffer) {
        const [alreadyProcessed] = await db
          .select({ status: pendingInbounds.status })
          .from(pendingInbounds)
          .where(
            and(
              eq(pendingInbounds.tenantId, tenantId),
              eq(pendingInbounds.externalEventId, externalEventId),
              eq(pendingInbounds.status, "processed"),
            ),
          )
          .limit(1);
        if (!alreadyProcessed) {
          preparedMediaStorage = await prepareMediaFileStorage({
            tenantId,
            buffer: inbound.media.dataBuffer,
            mimeType: inbound.media.mimeType,
            fileName: inbound.media.fileName,
          });
        }
      }
      result = await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${externalEventId}))`,
        );
        return this.processInTransaction(inbound, tx, preparedMediaStorage);
      });
    } catch (error: any) {
      console.error(
        `[InboundProcessor] Falha na transação de entrada (tenant=${tenantId}, provider=${inbound.provider}, event=${externalEventId}, from=${inbound.fromPhone || inbound.fromUserId || "unknown"}):`,
        error,
      );
      await db
        .update(pendingInbounds)
        .set({
          status: "failed",
          attempts: sql`${pendingInbounds.attempts} + 1`,
          errorMessage: "Falha no processamento; evento preservado.",
          nextRetryAt: new Date(Date.now() + 60_000),
        })
        .where(
          and(
            eq(pendingInbounds.tenantId, tenantId),
            eq(pendingInbounds.externalEventId, externalEventId),
            sql`${pendingInbounds.status} != 'processed'`,
          ),
        );
      return { success: false, error: "Falha no processamento; evento preservado." };
    } finally {
      endInboundTrack();
    }
    if (result.success && !result.duplicate && result.messageId && result.conversationId) {
      try {
        const [msg] = await db
          .select()
          .from(messages)
          .where(and(eq(messages.tenantId, tenantId), eq(messages.id, result.messageId)));
        const [conv] = await db
          .select()
          .from(conversations)
          .where(
            and(eq(conversations.tenantId, tenantId), isNull(conversations.whatsappConnectionId), eq(conversations.id, result.conversationId)),
          );
        let [contactRow] = conv?.contactId
          ? await db
              .select({
                name: contacts.name,
                walletOperatorId: contacts.walletOperatorId,
                avatar: contacts.avatar,
                responsibleName: contacts.responsibleName,
              })
              .from(contacts)
              .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, conv.contactId)))
          : [];
        // ── Auditoria MKT: De-Para de frase + Deduplicação RD × WhatsApp (Direção A) ──
        // Executa pós-commit ANTES de `deliverSdrDisabledRoutingEffects`, cancelamento de templates
        // e debounce do SDR (15s), garantindo que o contato/card RD seja unificado antes da criação de card duplicado.
        if (
          msg &&
          conv &&
          conv.contactId &&
          msg.senderType === "client" &&
          (msg.metaDetails as any)?.metaMessageType !== "system" &&
          Boolean(inbound.text?.trim())
        ) {
          try {
            const attrResult = await processInboundWhatsAppAttribution({
              tenantId,
              conversationId: conv.id,
              contactId: conv.contactId,
              messageId: msg.id,
              phone: inbound.fromPhone || conv.contactPhone || null,
              pushName: inbound.senderName || contactRow?.name || null,
              rawText: inbound.text,
              messageOccurredAt: msg.sentAt ? new Date(msg.sentAt) : inbound.timestamp,
              isOfficialWhatsappChannel:
                inbound.provider === "meta" &&
                !conv.whatsappConnectionId &&
                !conv.id.startsWith("conv-lc-"),
            });
            if (attrResult.status === "auto_merged") {
              const [refreshedContact] = await db
                .select({
                  name: contacts.name,
                  walletOperatorId: contacts.walletOperatorId,
                  avatar: contacts.avatar,
                  responsibleName: contacts.responsibleName,
                })
                .from(contacts)
                .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, conv.contactId)))
                .limit(1);
              if (refreshedContact) {
                contactRow = refreshedContact;
              }
            }
          } catch (attrErr) {
            console.warn(
              "[Inbound/AuditoriaMKT] Aviso ao processar atribuição/deduplicação RD×WA:",
              attrErr,
            );
          }
        }
        let serviceCsatHandled = false;
        if (
          msg &&
          conv &&
          msg.senderType === "client" &&
          (msg.metaDetails as any)?.metaMessageType !== "system" &&
          !inbound.media &&
          Boolean(inbound.text?.trim())
        ) {
          try {
            const csatRes = await tryHandleIncomingServiceCsatReply({
              tenantId,
              conversationId: conv.id,
              contactId: conv.contactId,
              messageId: msg.id,
              text: inbound.text,
              hasMedia: Boolean(inbound.media),
              now: msg.sentAt ? new Date(msg.sentAt) : inbound.timestamp,
            });
            serviceCsatHandled = csatRes.handled;
          } catch (csatErr) {
            console.warn("[Inbound/ServiceCSAT] Aviso ao processar resposta CSAT:", csatErr);
          }
        }
        const dedicatedRedirect = (result as any).dedicatedRedirect as
          | RouteMetaInboundToDedicatedResult
          | undefined;
        const redirectedDedicatedConv =
          dedicatedRedirect?.redirected && dedicatedRedirect.dedicatedConversation
            ? dedicatedRedirect.dedicatedConversation
            : null;
        if (result.templateReplyRouting?.routed) {
          await deliverTemplateReplyRoutingEffects({
            tenantId,
            routing: result.templateReplyRouting,
            contactId: conv.contactId,
            clientName: contactRow?.name || msg.senderName,
            interestText: msg.content,
          });
        }
        if (result.sdrDisabledRouting?.routed) {
          await deliverSdrDisabledRoutingEffects({
            tenantId,
            routing: result.sdrDisabledRouting,
            contactId: conv.contactId,
            clientName: contactRow?.name || msg.senderName,
            interestText: msg.content,
          });
        }
        SessionManager.getInstance().notifyPublic(tenantId, {
          type: "message",
          message: {
            ...msg,
            contactId: conv.contactId,
            contactName: contactRow?.name || msg.senderName,
            phone: inbound.fromPhone,
            avatar: contactRow?.avatar || null,
            queue: conv.queueState,
            operatorId: conv.operatorId,
            walletOperatorId: contactRow?.walletOperatorId ?? null,
          },
        });
        if (redirectedDedicatedConv) {
          SessionManager.getInstance().notifyPublic(tenantId, {
            type: "queue_update",
            conversationId: conv.id,
            contactId: conv.contactId,
            contactName: contactRow?.name || undefined,
            queueState: "finalizados",
            operatorId: conv.operatorId,
            walletOperatorId: contactRow?.walletOperatorId ?? null,
            sectorId: conv.sectorId,
            version: conv.version,
            responsibleName: contactRow?.responsibleName || undefined,
          });
          SessionManager.getInstance().notifyPublic(tenantId, {
            type: "queue_update",
            conversationId: redirectedDedicatedConv.id,
            contactId: redirectedDedicatedConv.contactId,
            contactName: contactRow?.name || undefined,
            queueState: redirectedDedicatedConv.queueState,
            operatorId: redirectedDedicatedConv.operatorId,
            walletOperatorId: contactRow?.walletOperatorId ?? null,
            sectorId: redirectedDedicatedConv.sectorId,
            version: redirectedDedicatedConv.version,
            responsibleName: contactRow?.responsibleName || undefined,
          });
        } else if ((result as any).reopened) {
          SessionManager.getInstance().notifyPublic(tenantId, {
            type: "queue_update",
            conversationId: conv.id,
            contactId: conv.contactId,
            contactName: contactRow?.name || undefined,
            queueState: conv.queueState,
            operatorId: conv.operatorId,
            walletOperatorId: contactRow?.walletOperatorId ?? null,
            sectorId: conv.sectorId,
            version: conv.version,
            responsibleName: contactRow?.responsibleName || undefined,
          });
        }
        const pushOperatorId = redirectedDedicatedConv?.operatorId || conv.operatorId;
        const pushConversationId = redirectedDedicatedConv?.id || conv.id;
        if (pushOperatorId)
          void sendPushToOperator(tenantId, pushOperatorId, {
            title: msg.senderName,
            body:
              analyzeMetaUnsupportedMessage(
                msg.content,
                msg.metaDetails as Record<string, any> | null,
              )?.previewLabel || msg.content,
            conversationId: pushConversationId,
            tenantId,
            url: "/?chatId=" + pushConversationId,
          }).catch(() => {});
        if (!redirectedDedicatedConv && !serviceCsatHandled) {
          void checkAndSendOperatorStatusAutoReply({
            tenantId,
            conversationId: conv.id,
            contactId: conv.contactId,
            incomingMessageTime: inbound.timestamp,
          }).catch(() => {});
        }

        // ── Abre ou atualiza ciclo de SLA unificado (Meta / Universal) ──
        if (redirectedDedicatedConv) {
          void SlaEngine.getInstance().openClientSlaCycle({
            tenantId,
            conversationId: redirectedDedicatedConv.id,
            clientMessageId: result.messageId,
            clientMessageAt: msg?.sentAt ? new Date(msg.sentAt) : inbound.timestamp,
            operatorId: redirectedDedicatedConv.operatorId ?? null,
          });
        } else if (conv.queueState !== "finalizados" && !serviceCsatHandled) {
          void SlaEngine.getInstance().openClientSlaCycle({
            tenantId,
            conversationId: conv.id,
            clientMessageId: result.messageId,
            clientMessageAt: msg?.sentAt ? new Date(msg.sentAt) : inbound.timestamp,
            operatorId: conv.operatorId ?? null,
          });
        }

        // ── Transcrição automática de áudios recebidos do cliente (Meta / Universal) ──
        if (inbound.media?.mediaType === "audio" && inbound.media?.dataBuffer) {
          const audioMsgId = result.messageId;
          const audioConvId = conv.id;
          const audioBuf = inbound.media.dataBuffer;
          const audioMime = inbound.media.mimeType;
          const audioName = inbound.media.fileName;
          void import("../call-transcriber")
            .then(({ transcribeAndPersistMessageAudio }) =>
              transcribeAndPersistMessageAudio({
                tenantId,
                messageId: audioMsgId,
                conversationId: audioConvId,
                audioBuffer: audioBuf,
                mimeType: audioMime,
                fileName: audioName,
              }),
            )
            .catch((err) => console.warn("[Inbound] Falha ao transcrever áudio recebido:", err));
        }

        // ── Disparo de Webhooks de saída (conversation.created / message.received) ──
        // Apenas mensagens reais de cliente (ignora eventos de sistema da Meta e ecos de saída).
        if (msg && conv && msg.senderType === "client" && (msg.metaDetails as any)?.metaMessageType !== "system") {
          const sentAtIso = msg.sentAt ? new Date(msg.sentAt).toISOString() : inbound.timestamp.toISOString();
          const baseWebhookData = {
            conversationId: conv.id,
            contactId: conv.contactId,
            contactName: contactRow?.name || msg.senderName,
            phone: inbound.fromPhone || conv.contactPhone || null,
            queueState: conv.queueState,
            operatorId: conv.operatorId ?? null,
            provider: inbound.provider,
            whatsappConnectionId: conv.whatsappConnectionId ?? null,
            timestamp: sentAtIso,
          };
          void import("../webhooks/dispatcher")
            .then(({ dispatchWebhook }) => {
              if ((result as any).createdConversation) {
                void dispatchWebhook(tenantId, "conversation.created", baseWebhookData, {
                  eventId: `conv-created:${conv.id}`,
                }).catch(() => {});
              }
              void dispatchWebhook(
                tenantId,
                "message.received",
                {
                  ...baseWebhookData,
                  messageId: msg.id,
                  messageType: inbound.media?.mediaType || "text",
                  content: msg.content,
                  externalId: msg.externalId ?? null,
                },
                { eventId: `msg-received:${msg.id}` },
              ).catch(() => {});
            })
            .catch(() => {});
        }

        // ── Cancelamento imediato de templates RD Marketing agendados com atraso ──
        if (msg && conv && msg.senderType === "client" && (msg.metaDetails as any)?.metaMessageType !== "system") {
          void import("../rd-marketing/scheduled-template-dispatch")
            .then(({ cancelPendingRdScheduledTemplatesOnClientMessage }) =>
              cancelPendingRdScheduledTemplatesOnClientMessage({
                tenantId,
                contactId: conv.contactId,
                conversationId: redirectedDedicatedConv?.id || conv.id,
                messageAt: msg.sentAt ? new Date(msg.sentAt) : inbound.timestamp,
              }),
            )
            .catch((err) =>
              console.warn("[Inbound/RD Scheduled Template] Aviso ao cancelar agendamento:", err),
            );
        }

        // ── Acionamento do SDR (Fagner / Valentina) para mensagens da Meta Cloud API ──
        if (
          inbound.provider === "meta" &&
          isSdrTenant(tenantId) &&
          conv &&
          !redirectedDedicatedConv &&
          !serviceCsatHandled &&
          !result.templateReplyRouting?.suppressSdr
        ) {
          void this.handleMetaSdrIntegration(inbound, conv, result.messageId, Boolean((result as any).reopened)).catch(
            (sdrErr) => console.error("[Inbound/SDR] Erro ao acionar SDR via Meta:", sdrErr)
          );
        }
      } catch {
        console.error("[Inbound] Mensagem persistida; notificação indisponível.");
      }
    }
    return result;
  }

  private async handleMetaSdrIntegration(
    inbound: UniversalInboundMessage,
    conv: typeof conversations.$inferSelect,
    messageId: string,
    reopened: boolean
  ): Promise<void> {
    const { tenantId, fromPhone, text, media } = inbound;
    const convId = conv.id;
    const cleanText = (text || "").trim();

    // Helper para arquivar o ciclo de triagem anterior sem perder o histórico compilado
    const archivePreviousFlowState = async (reason: string) => {
      const existingFlows = await db
        .select()
        .from(agentFlowStates)
        .where(and(eq(agentFlowStates.conversationId, convId), eq(agentFlowStates.tenantId, tenantId)));

      const prevList: any[] = [];
      for (const ef of existingFlows) {
        const efMeta = (ef.metadata as Record<string, any>) || {};
        if (Array.isArray(efMeta.previousTriages)) {
          for (const pt of efMeta.previousTriages) {
            prevList.push(pt);
          }
        }
        prevList.push({
          id: ef.id,
          startedAt: ef.startedAt ? new Date(ef.startedAt).toISOString() : null,
          completedAt: (ef.completedAt || ef.lastInteractionAt || new Date()).toISOString(),
          outcome: ef.outcome && ef.outcome !== "in_progress" ? ef.outcome : reason,
          targetFunnel: efMeta.targetFunnel || null,
          responsibleName: efMeta.allocatedOperatorName || null,
        });
      }

      await db
        .delete(agentFlowStates)
        .where(and(eq(agentFlowStates.conversationId, convId), eq(agentFlowStates.tenantId, tenantId)));

      return prevList.slice(-20);
    };

    // 0. Continuidade site → WhatsApp (perfil industrial): código de uso único enviado pelo cliente.
    if (getAiPersona(tenantId).triagePolicy === "industrial") {
      const { linkSiteContinuity } = await import("../livechat/site-continuity");
      const link = await linkSiteContinuity(tenantId, convId, cleanText).catch((err: any) => {
        console.error("[Meta/Continuidade] Falha ao vincular atendimento do site:", err?.message);
        return null;
      });
      if (link?.linked && link.mode === "operator") return;
    }

    // 0b. Verificar se o SDR está habilitado no tenant antes de comandos !reset ou reinício de ciclo
    const sdrEnabled = await isSdrEnabledForTenant(db, tenantId);
    if (!sdrEnabled) {
      if (
        getAiPersona(tenantId).triagePolicy === "industrial" &&
        !conv.operatorId &&
        conv.queueState !== "meus" &&
        conv.queueState !== "finalizados"
      ) {
        const fallbackRouting = await routeWhenSdrDisabled(db, {
          tenantId,
          conversationId: convId,
          contactId: conv.contactId,
        });
        if (fallbackRouting.routed) {
          await deliverSdrDisabledRoutingEffects({
            tenantId,
            routing: fallbackRouting,
            contactId: conv.contactId,
            interestText: cleanText,
          });
        }
      }
      return;
    }

    // 1. Comando !reset: Reinicia a triagem da IA sem apagar mensagens
    if (cleanText.toLowerCase() === "!reset") {
      console.log(`[Meta/Reset] Comando !reset acionado para a conversa ${convId} (${fromPhone}) no tenant ${tenantId}.`);
      SdrDebouncer.getInstance().clearSession(convId);

      if (getAiPersona(tenantId).triagePolicy === "industrial") {
        const restarted = await restartIndustrialCycle(db, tenantId, convId, { reason: "reset", sourceKey: messageId, receivedAt: inbound.timestamp });
        if (!restarted || restarted.replayed) return;
      } else {
      const previousTriages = await archivePreviousFlowState("reset");

      await db
        .update(conversations)
        .set({
          queueState: "automacao",
          operatorId: null,
          unreadCount: 0,
          lastMessageText: "Fluxo de triagem reiniciado via !reset",
          lastMessageTime: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(conversations.id, convId), eq(conversations.tenantId, tenantId), isNull(conversations.whatsappConnectionId)));

      await db.insert(agentFlowStates).values({
        id: `fs-sdr-${Date.now()}`,
        tenantId,
        conversationId: convId,
        agentType: "sdr",
        currentStep: "Em Qualificação",
        collectedData: {},
        metadata: { stepNumber: 1, totalSteps: 7, funnelStage: "triagem", previousTriages },
        startedAt: new Date(),
        lastInteractionAt: new Date(),
        outcome: "in_progress",
      });

      // Registrar marcador de sistema no histórico para separar a triagem anterior da nova
      await db
        .insert(messages)
        .values({
          id: `sys-reset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          tenantId,
          conversationId: convId,
          senderType: "system",
          senderName: "Sistema",
          content: "Triagem anterior encerrada — Novo ciclo de triagem iniciado",
          isInternalNote: true,
          direction: "outbound",
          provider: "system",
          status: "accepted",
          sentAt: new Date(),
          updatedAt: new Date(),
        })
        .onConflictDoNothing();

      }
      SessionManager.getInstance().notifyPublic(tenantId, {
        type: "queue_update",
        conversationId: convId,
        queueState: "automacao",
        operatorId: null,
        sectorId: null,
        responsibleName: `${getAiPersona(tenantId).name} IA`,
      });

      // Enviar confirmação visual no WhatsApp do cliente (igual ao Baileys)
      try {
        const { metaAdapter } = await import("./adapters/meta");
        const { sendMetaConversationPresence, resetMetaTypingThrottle } = await import("./meta-presence");
        await sendMetaConversationPresence(tenantId, convId, "read").catch(() => {});
        await metaAdapter.send(tenantId, {
          tenantId,
          conversationId: convId,
          recipientPhone: fromPhone || "",
          recipientUserId: inbound.fromUserId,
          text: `🔄 Fluxo de triagem reiniciado com sucesso! A persona ${getAiPersona(tenantId).name} está pronta para um novo atendimento.`,
        });
        resetMetaTypingThrottle(tenantId, convId);
      } catch (err: any) {
        console.error("[Meta/Reset] Erro ao enviar confirmação de !reset no WhatsApp:", err?.message);
      }
      return;
    }

    // 2. Se a conversa estava finalizada e foi reaberta sem operador de carteira, arquiva a triagem anterior e inicia novo ciclo
    if (reopened && !conv.operatorId && conv.queueState !== "meus") {
      if (getAiPersona(tenantId).triagePolicy === "industrial") {
        if (conv.queueState !== "automacao") {
          console.log(`[Meta/SDR] 🛑 Reabertura industrial em fila '${conv.queueState}' (${convId}). ${getAiPersona(tenantId).name} silenciado.`);
          return;
        }
        const restarted = await restartIndustrialCycle(db, tenantId, convId, { reason: "reopened", sourceKey: messageId, receivedAt: inbound.timestamp });
        if (!restarted) return;
      } else {
      const previousTriages = await archivePreviousFlowState("completed");
      await db.insert(agentFlowStates).values({
        id: `fs-sdr-${Date.now()}`,
        tenantId,
        conversationId: convId,
        agentType: "sdr",
        currentStep: "Em Qualificação",
        collectedData: {},
        metadata: {
          stepNumber: 1,
          totalSteps: 7,
          followUpStage: 0,
          funnelStage: "triagem",
          targetFunnel: "Máquinas",
          previousTriages,
        },
        startedAt: new Date(Date.now() - 2000),
        lastInteractionAt: new Date(),
        outcome: "in_progress",
      });
      }
    }

    // 4. Trava de Operador / Posse da Conversa: só aciona o SDR se a conversa não estiver com vendedor humano ou agente externo
    const currentFlow = await db.query.agentFlowStates.findFirst({
      where: (t, { eq: dEq, and: dAnd }) =>
        dAnd(dEq(t.conversationId, convId), dEq(t.tenantId, tenantId)),
    });

    const currentFlowMeta = (currentFlow?.metadata as Record<string, any>) || {};
    const isIndustrial = getAiPersona(tenantId).triagePolicy === "industrial";
    if (isIndustrial) {
      if (isAutomatedBotOrUraMessage({ phone: fromPhone, text: cleanText })) {
        console.log(`[Meta/SDR] 🤖 URA/Bot externo ou número 0800 detectado (${fromPhone}) na conversa ${convId}. ${getAiPersona(tenantId).name} silenciado.`);
        if (currentFlow && currentFlow.outcome === "in_progress" && !currentFlow.completedAt) {
          try {
            await db
              .update(agentFlowStates)
              .set({
                metadata: {
                  ...currentFlowMeta,
                  lastIgnoredUraMessageId: messageId,
                  lastIgnoredUraAt: new Date().toISOString(),
                },
              })
              .where(
                and(
                  eq(agentFlowStates.id, currentFlow.id),
                  eq(agentFlowStates.tenantId, tenantId),
                ),
              );
          } catch (uraMetaErr: any) {
            console.warn(
              `[Meta/SDR] Aviso ao gravar lastIgnoredUraMessageId em ${convId}:`,
              uraMetaErr?.message || uraMetaErr,
            );
          }
        }
        return;
      }
      const latestOutbound = await fetchLatestPublicOutboundMessage(db, tenantId, convId);
      const guard = evaluateIndustrialSdrOwnershipGuard({
        queueState: conv.queueState,
        operatorId: conv.operatorId,
        flowOutcome: currentFlow?.outcome || null,
        flowCurrentStep: currentFlow?.currentStep || null,
        flowMetadata: currentFlowMeta,
        flowStartedAt: currentFlow?.startedAt || null,
        latestOutbound,
        incomingText: cleanText,
        hasIncomingMedia: Boolean(media),
      });
      if (guard.blocked) {
        console.log(`[Meta/SDR] 🛑 Trava de Posse Industrial ativa (${guard.reason}) para conversa ${convId} (${fromPhone}). ${getAiPersona(tenantId).name} silenciado.`);
        return;
      }
      if (guard.reopenCompletedFlow) {
        console.log(`[Meta/SDR] 🔄 Nova demanda detectada após encerramento sem transferência na conversa ${convId} (${fromPhone}). Encaminhando para reabertura automática do ${getAiPersona(tenantId).name}.`);
      }
    } else {
      const isHandledByOperator = Boolean(
        conv.operatorId !== null ||
        conv.queueState === "meus" ||
        conv.queueState === "finalizados" ||
        currentFlow?.outcome === "completed" ||
        currentFlow?.outcome === "transferred" ||
        currentFlow?.outcome === "stopped" ||
        currentFlow?.outcome === "paused" ||
        currentFlowMeta.handoffStatus === "awaiting_approval" ||
        Boolean(currentFlowMeta.pendingApproval)
      );

      if (isHandledByOperator) {
        console.log(`[Meta/SDR] 🛑 Trava de Operador ativa para conversa ${convId} (${fromPhone}). ${getAiPersona(tenantId).name} silenciado.`);
        return;
      }
    }

    // 5. Dar sinal imediato de leitura (✓✓ azul) no WhatsApp do cliente assim que entra na fila do SDR
    try {
      const { sendMetaConversationPresence } = await import("./meta-presence");
      void sendMetaConversationPresence(tenantId, convId, "read").catch(() => {});
    } catch {}

    // 6. Preparar item multimodal (texto, foto, áudio ou PDF) para o SdrDebouncer
    // Limite inline de 6 MB (~8M chars base64) alinhado à hidratação IA para não inflar RAM com arquivos grandes.
    const MAX_SDR_INLINE_MEDIA_BYTES = 6 * 1024 * 1024;
    let mediaType: "text" | "image" | "audio" | "document" = "text";
    let mediaBase64: string | undefined;
    let mimeType: string | undefined;

    if (media && media.dataBuffer) {
      const fitsInlineLimit = media.dataBuffer.length <= MAX_SDR_INLINE_MEDIA_BYTES;
      if (media.mediaType === "image" || media.mediaType === "sticker") {
        mediaType = "image";
        mimeType = media.mimeType || "image/jpeg";
        if (fitsInlineLimit) mediaBase64 = media.dataBuffer.toString("base64");
      } else if (media.mediaType === "audio") {
        mediaType = "audio";
        mimeType = media.mimeType || "audio/ogg";
        if (fitsInlineLimit) mediaBase64 = media.dataBuffer.toString("base64");
      } else if (media.mediaType === "document") {
        mediaType = "document";
        mimeType = media.mimeType || "application/pdf";
        if (fitsInlineLimit) mediaBase64 = media.dataBuffer.toString("base64");
      }
    }

    SdrDebouncer.getInstance().pushIncomingMessage(tenantId, convId, fromPhone || "", {
      messageId,
      text: cleanText,
      mediaType,
      mimeType,
      mediaBase64,
      receivedAt: new Date(),
    });
  }

  private async processInTransaction(
    inbound: UniversalInboundMessage,
    db: Transaction,
    preparedMediaStorage?: PreparedMediaFileStorage | null,
  ): Promise<{
    success: boolean;
    duplicate?: boolean;
    messageId?: string;
    conversationId?: string;
    reopened?: boolean;
    templateReplyRouting?: TemplateReplyRoutingResult;
    sdrDisabledRouting?: SdrDisabledRoutingResult;
    dedicatedRedirect?: RouteMetaInboundToDedicatedResult;
    error?: string;
  }> {
    const {
      externalEventId,
      tenantId,
      provider,
      fromPhone,
      fromUserId,
      whatsappUsername,
      senderName,
      text,
      media,
      quotedExternalId,
      timestamp,
      rawPayload,
    } = inbound;

    const cleanPhone = fromPhone.replace(/\D/g, "");
    const userId = provider === "meta" ? fromUserId?.trim() : undefined;
    if (!cleanPhone && !userId) {
      console.warn(`[InboundProcessor] Identidade de origem vazia no tenant '${tenantId}'`);
      return { success: false, error: "Identidade de origem inválida" };
    }

    const [event] = await db
      .select()
      .from(pendingInbounds)
      .where(
        and(
          eq(pendingInbounds.tenantId, tenantId),
          eq(pendingInbounds.externalEventId, externalEventId),
        ),
      );
    if (!event) throw new Error("Evento durável ausente.");
    const targetInboundId = event.id;
    if (event.status === "processed") return { success: true, duplicate: true };
    const [persisted] = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, tenantId),
          eq(messages.direction, "inbound"),
          eq(messages.externalId, externalEventId),
        ),
      )
      .limit(1);
    if (persisted) {
      await db
        .update(pendingInbounds)
        .set({ status: "processed", processedAt: new Date() })
        .where(
          and(eq(pendingInbounds.tenantId, tenantId), eq(pendingInbounds.id, targetInboundId)),
        );
      return {
        success: true,
        duplicate: true,
        messageId: persisted.id,
        conversationId: persisted.conversationId,
      };
    }
    await db
      .update(pendingInbounds)
      .set({ status: "processing", attempts: sql`${pendingInbounds.attempts} + 1` })
      .where(and(eq(pendingInbounds.tenantId, tenantId), eq(pendingInbounds.id, targetInboundId)));

    try {
      // 2. Resolução do Contato (contacts + contact_phones)
      let contact = userId
        ? (
            await db
              .select()
              .from(contacts)
              .where(and(eq(contacts.tenantId, tenantId), eq(contacts.whatsappUserId, userId)))
              .limit(1)
          )[0]
        : undefined;
      let matchedPhone: ContactPhoneItem | null = null;

      const canonicalPhone = normalizeCanonicalPhone(cleanPhone);
      const phoneTerms = buildPhoneSearchTerms(canonicalPhone || cleanPhone);

      if (!contact && (canonicalPhone || cleanPhone)) {
        const foundByAny = await findContactByAnyPhone(db, tenantId, canonicalPhone || cleanPhone);
        if (foundByAny?.contact) {
          contact = foundByAny.contact;
          matchedPhone = foundByAny.matchedPhone;
        }
      }

      if (!contact && phoneTerms.length > 0) {
        const matching = await db
          .select()
          .from(contacts)
          .where(
            and(
              eq(contacts.tenantId, tenantId),
              or(
                ...phoneTerms.map(
                  (term) => sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${term}`,
                ),
              ),
            ),
          )
          .limit(1);
        if (matching.length > 0) {
          contact = matching[0];
        }
      }

      const isSecondaryMatchedPhone = Boolean(matchedPhone && !matchedPhone.isPrimary);

      if (
        contact &&
        userId &&
        !isSecondaryMatchedPhone &&
        contact.whatsappUserId &&
        contact.whatsappUserId !== userId
      ) {
        throw new Error("Telefone já vinculado a outro BSUID; associação manual necessária");
      }

      const metaReferralAttr = extractMetaReferralAttribution(rawPayload);

      if (!contact) {
        const contactId = `cont-${crypto.randomUUID()}`;
        const newContactName =
          senderName?.trim() ||
          (whatsappUsername
            ? `@${whatsappUsername}`
            : canonicalPhone || cleanPhone || "Contato WhatsApp");

        try {
          const [createdContact] = await db
            .insert(contacts)
            .values({
              id: contactId,
              tenantId,
              name: newContactName,
              phone: canonicalPhone || cleanPhone || null,
              whatsappUserId: userId || null,
              whatsappUsername: whatsappUsername || null,
              mainChannel: "whatsapp",
              entryChannel: "whatsapp",
              firstSource: metaReferralAttr?.source || null,
              firstCampaign: metaReferralAttr?.campaign || null,
              utmSource: metaReferralAttr?.utmSource || null,
              utmMedium: metaReferralAttr?.utmMedium || null,
              utmCampaign: metaReferralAttr?.utmCampaign || null,
              utmContent: metaReferralAttr?.utmContent || null,
              utmTerm: metaReferralAttr?.utmTerm || null,
              clickId: metaReferralAttr?.clickId || null,
              landingPage: metaReferralAttr?.landingPage || null,
              isTest: isTestEntityTitle(newContactName),
              responsibleName: "Na Fila",
              createdAt: timestamp,
            })
            .returning();

          contact = createdContact;
        } catch (insertErr: any) {
          const pgCode = insertErr?.code || insertErr?.cause?.code;
          const pgConstraint = String(insertErr?.constraint || insertErr?.cause?.constraint || "");
          const isUniqueIdentityRace =
            pgCode === "23505" ||
            pgConstraint.includes("contacts_tenant_phone_identity") ||
            String(insertErr?.message || "").includes("contacts_tenant_phone_identity");
          if (!isUniqueIdentityRace) {
            throw insertErr;
          }
          // Corrida concorrente de primeiro contato (2 webhooks simultâneos): re-seleciona o contato recém-criado
          console.warn(
            `[WhatsAppInbound] Corrida de criação de contato (23505) absorvida para tenant=${tenantId} phone=${canonicalPhone || cleanPhone}`,
          );
          if (userId) {
            const [byUser] = await db
              .select()
              .from(contacts)
              .where(and(eq(contacts.tenantId, tenantId), eq(contacts.whatsappUserId, userId)))
              .limit(1);
            if (byUser) contact = byUser;
          }
          if (!contact && (canonicalPhone || cleanPhone)) {
            const foundRetry = await findContactByAnyPhone(db, tenantId, canonicalPhone || cleanPhone);
            if (foundRetry?.contact) {
              contact = foundRetry.contact;
              matchedPhone = foundRetry.matchedPhone;
            }
          }
          if (!contact && phoneTerms.length > 0) {
            const [byPhone] = await db
              .select()
              .from(contacts)
              .where(
                and(
                  eq(contacts.tenantId, tenantId),
                  or(
                    ...phoneTerms.map(
                      (term) => sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${term}`,
                    ),
                  ),
                ),
              )
              .limit(1);
            if (byPhone) contact = byPhone;
          }
          if (!contact) {
            throw insertErr;
          }
        }
      } else {
        const identityUpdates: Partial<typeof contacts.$inferInsert> = {};
        if (!contact.entryChannel) {
          identityUpdates.entryChannel = "whatsapp";
        }
        if (metaReferralAttr) {
          if (!contact.firstSource && metaReferralAttr.source) {
            identityUpdates.firstSource = metaReferralAttr.source;
          }
          if (!contact.firstCampaign && metaReferralAttr.campaign) {
            identityUpdates.firstCampaign = metaReferralAttr.campaign;
          }
          if (!contact.utmSource && metaReferralAttr.utmSource) {
            identityUpdates.utmSource = metaReferralAttr.utmSource;
          }
          if (!contact.utmMedium && metaReferralAttr.utmMedium) {
            identityUpdates.utmMedium = metaReferralAttr.utmMedium;
          }
          if (!contact.utmCampaign && metaReferralAttr.utmCampaign) {
            identityUpdates.utmCampaign = metaReferralAttr.utmCampaign;
          }
          if (!contact.utmContent && metaReferralAttr.utmContent) {
            identityUpdates.utmContent = metaReferralAttr.utmContent;
          }
          if (!contact.utmTerm && metaReferralAttr.utmTerm) {
            identityUpdates.utmTerm = metaReferralAttr.utmTerm;
          }
          if (!contact.clickId && metaReferralAttr.clickId) {
            identityUpdates.clickId = metaReferralAttr.clickId;
          }
          if (!contact.landingPage && metaReferralAttr.landingPage) {
            identityUpdates.landingPage = metaReferralAttr.landingPage;
          }
        }
        if (userId && !contact.whatsappUserId && !isSecondaryMatchedPhone) {
          identityUpdates.whatsappUserId = userId;
        }
        // Auto-cura do telefone principal apenas se não for um número secundário do contato
        if (
          !isSecondaryMatchedPhone &&
          canonicalPhone &&
          (!contact.phone || contact.phone !== canonicalPhone)
        ) {
          const [phoneOwner] = await db
            .select({ id: contacts.id })
            .from(contacts)
            .where(and(eq(contacts.tenantId, tenantId), eq(contacts.phone, canonicalPhone)))
            .limit(1);
          if (!phoneOwner || phoneOwner.id === contact.id) identityUpdates.phone = canonicalPhone;
        }
        if (
          userId &&
          whatsappUsername !== undefined &&
          contact.whatsappUsername !== whatsappUsername
        ) {
          identityUpdates.whatsappUsername = whatsappUsername;
        }
        const cleanInboundSenderName = senderName?.trim() || "";
        const isSenderNameReal =
          cleanInboundSenderName.length > 0 &&
          !/^(?:cliente|contato|lead|whatsapp)\s*\([^)]*\)$/i.test(cleanInboundSenderName) &&
          !/^\d{6,20}$/.test(cleanInboundSenderName.replace(/[\s()+.\-/]/g, ""));
        const isExistingNamePlaceholderOrPhone =
          !contact.name ||
          contact.name === contact.phone ||
          contact.name === "Contato WhatsApp" ||
          contact.name === "Contato" ||
          contact.name === "Cliente" ||
          (contact.phone && contact.name === `+${contact.phone}`) ||
          /^(?:cliente|contato|lead|whatsapp)\s*\([^)]*\)$/i.test(contact.name) ||
          /^\d{6,20}$/.test(contact.name.replace(/[\s()+.\-/]/g, ""));
        if (isSenderNameReal && isExistingNamePlaceholderOrPhone) {
          identityUpdates.name = cleanInboundSenderName;
        } else if (
          whatsappUsername !== undefined &&
          contact.whatsappUsername &&
          contact.name === `@${contact.whatsappUsername}`
        ) {
          identityUpdates.name = whatsappUsername
            ? `@${whatsappUsername}`
            : contact.phone || "Contato WhatsApp";
        }
        if (Object.keys(identityUpdates).length) {
          await db
            .update(contacts)
            .set(identityUpdates)
            .where(and(eq(contacts.id, contact.id), eq(contacts.tenantId, tenantId)));
          contact = { ...contact, ...identityUpdates };
        }
      }

      if (!matchedPhone) {
        matchedPhone = await resolveOrEnsureContactPhoneRow(db, tenantId, contact.id, {
          phone: canonicalPhone || cleanPhone || contact.phone,
        });
      }
      if (matchedPhone && userId && matchedPhone.whatsappUserId !== userId) {
        try {
          await db
            .update(contactPhones)
            .set({ whatsappUserId: userId, updatedAt: new Date() })
            .where(and(eq(contactPhones.tenantId, tenantId), eq(contactPhones.id, matchedPhone.id)));
          matchedPhone.whatsappUserId = userId;
        } catch {}
      }

      await lockContactDeals(db, tenantId, contact.id);
      // 3. Resolução da Conversa Ativa (conversations) — isolada por número de telefone (matchedPhone)
      let activeConv = await findConversationForContactPhone(
        db,
        tenantId,
        contact.id,
        matchedPhone,
        null,
      );

      if (activeConv) {
        const [locked] = await db
          .select()
          .from(conversations)
          .where(
            and(
              eq(conversations.tenantId, tenantId),
              isNull(conversations.whatsappConnectionId),
              eq(conversations.id, activeConv.id),
            ),
          )
          .for("update");
        activeConv = locked || null;
      }
      const aiPersona = getAiPersona(tenantId);
      const lastTextPreview = text || (media ? `[Mídia: ${media.fileName || media.mimeType}]` : "");
      const normalizedContactPhone = normalizeCanonicalPhone(
        matchedPhone?.phone || cleanPhone || contact.phone || "",
      );
      let createdConversation = false;
      let reopened = false;

      if (!activeConv) {
        // 3a. Criação da conversa para este número específico do contato
        const convId = `conv-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
        const contactId = contact.id;
        let initialOperatorId: string | null = null;
        let initialQueueState = "fila";
        let initialResponsibleName: string | null = null;

        // Se o cliente tem carteira fixa, roteia diretamente para o operador da carteira ("Meus")
        if (contact.walletOperatorId) {
          const [walletOp] = await db
            .select({ id: operators.id, name: operators.name })
            .from(operators)
            .where(
              and(eq(operators.id, contact.walletOperatorId), eq(operators.tenantId, tenantId)),
            );

          if (walletOp) {
            initialOperatorId = walletOp.id;
            initialQueueState = "meus";
            initialResponsibleName = walletOp.name;
          }
        }

        // Se não tem carteira e a empresa usa IA SDR
        if (!initialOperatorId) {
          if (isSdrTenant(tenantId)) {
            initialQueueState = "automacao";
          } else {
            initialQueueState = "fila";
          }
        }

        activeConv = await db.transaction(async (tx) => {
          // A mesma chave é usada na criação manual. Evita dois históricos quando
          // mensagens simultâneas chegam antes de qualquer conversa existir.
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${contactId}))`,
          );
          if (normalizedContactPhone.length >= 8 && (!matchedPhone || matchedPhone.isPrimary)) {
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${normalizedContactPhone}))`,
            );
            const convPhoneTerms = buildPhoneSearchTerms(normalizedContactPhone);
            const matchingHistories = await tx
              .select({ conversation: conversations })
              .from(conversations)
              .innerJoin(
                contacts,
                and(eq(conversations.contactId, contacts.id), eq(contacts.tenantId, tenantId)),
              )
              .where(
                and(
                  eq(conversations.tenantId, tenantId),
                  isNull(conversations.whatsappConnectionId),
                  notLike(conversations.id, "conv-lc-%"),
                  or(
                    ...convPhoneTerms.map(
                      (term) => sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${term}`,
                    ),
                  ),
                ),
              )
              .orderBy(desc(conversations.lastMessageTime))
              .limit(1);
            if (matchingHistories.length) return matchingHistories[0].conversation;
          }
          const existing = await findConversationForContactPhone(
            tx,
            tenantId,
            contactId,
            matchedPhone,
            null,
          );
          if (existing) return existing;
          await setAttendanceActor(
            tx,
            tenantId,
            initialOperatorId
              ? `Automação WhatsApp (${initialResponsibleName || "Carteira"})`
              : "Automação WhatsApp",
            initialOperatorId,
          );
          if (initialResponsibleName && contact.responsibleName !== initialResponsibleName) {
            await tx
              .update(contacts)
              .set({ responsibleName: initialResponsibleName })
              .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
          }
          const [created] = await tx
            .insert(conversations)
            .values({
              id: convId,
              tenantId,
              contactId,
              contactPhoneId: matchedPhone?.id || null,
              contactPhone: matchedPhone?.phone || normalizedContactPhone || null,
              operatorId: initialOperatorId,
              queueState: initialQueueState,
              unreadCount: 1,
              lastMessageText: lastTextPreview,
              version: 1,
              lastMessageTime: timestamp,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .returning();
          createdConversation = true;
          return created;
        });
        if (activeConv.contactId !== contact.id) {
          const [canonicalContact] = await db
            .select()
            .from(contacts)
            .where(and(eq(contacts.id, activeConv.contactId), eq(contacts.tenantId, tenantId)))
            .limit(1);
          if (
            !canonicalContact ||
            (userId &&
              canonicalContact.whatsappUserId &&
              canonicalContact.whatsappUserId !== userId)
          ) {
            throw new Error("Identidade WhatsApp conflitante para o histórico deste telefone");
          }
          if (userId && !canonicalContact.whatsappUserId) {
            await db
              .update(contacts)
              .set({ whatsappUserId: userId })
              .where(and(eq(contacts.id, canonicalContact.id), eq(contacts.tenantId, tenantId)));
            canonicalContact.whatsappUserId = userId;
          }
          contact = canonicalContact;
        }
      }

      await syncConversationDeals(db, tenantId, activeConv.id, contact.id);

      if (!createdConversation && activeConv.queueState === "finalizados") {
        // Verifica se a última saída pública da conversa foi um template com regra ativa de roteamento
        // pós-resposta (ex.: Campanha ABM com rodízio dedicado sem IA). Quando houver match, nunca
        // suprime a reabertura por cortesia e respeita a política de carteira da regra.
        const pendingTemplateReplyMatch = await findActiveTemplateReplyMatchInTx(
          db,
          tenantId,
          activeConv.id,
          timestamp,
        );

        // 3b. Proteção pós-encerramento automático (Informativo: Currículos/Fornecedores/Terceiros OU
        // Auto-descarte não-lead: Sem interesse / Retorno futuro / Opt-out):
        // se a pessoa mandar apenas cortesia ("Obrigado 🙂", "Deus abençoe", "Igual para você", "Ok", "👍")
        // ou reforçar a mesma recusa/opt-out após o Fagner encerrar, NÃO reabre a conversa nem reinicia nova triagem.
        let skipReopenForPostCloseCourtesy = false;
        const incomingRawText = text || "";
        const isPostCloseNonReopeningReply =
          isPostCloseCourtesyOnlyMessage(incomingRawText) ||
          isClientDecliningTriage(incomingRawText) ||
          isClientOptOutOrWrongContactWithoutReferral(incomingRawText);
        if (
          !pendingTemplateReplyMatch &&
          !contact.walletOperatorId &&
          !media &&
          getAiPersona(tenantId).triagePolicy === "industrial" &&
          isPostCloseNonReopeningReply
        ) {
          const [lastFlow] = await db
            .select({
              outcome: agentFlowStates.outcome,
              currentStep: agentFlowStates.currentStep,
              metadata: agentFlowStates.metadata,
            })
            .from(agentFlowStates)
            .where(
              and(
                eq(agentFlowStates.tenantId, tenantId),
                eq(agentFlowStates.conversationId, activeConv.id),
                eq(agentFlowStates.agentType, "sdr"),
              ),
            )
            .orderBy(desc(agentFlowStates.startedAt), desc(agentFlowStates.id))
            .limit(1);
          const lastMeta = (lastFlow?.metadata as Record<string, any>) || {};
          const lastStepNorm = String(lastFlow?.currentStep || "").trim().toLowerCase();
          const wasAutoClosedWithoutTransfer =
            lastFlow?.outcome === "completed" &&
            (lastMeta.informativeAutoClosed === true ||
              isIndustrialInformativeSubflow(lastMeta.subflow) ||
              lastMeta.nonLeadAutoClosed === true ||
              lastMeta.handoffStatus === "resolved" ||
              lastStepNorm === "encerrado (sem interesse)" ||
              lastStepNorm === "concluído (informativo)" ||
              lastStepNorm === "concluido (informativo)");
          if (wasAutoClosedWithoutTransfer) {
            skipReopenForPostCloseCourtesy = true;
          }
        }

        if (
          !skipReopenForPostCloseCourtesy &&
          !pendingTemplateReplyMatch &&
          !media &&
          incomingRawText.trim() &&
          parseCsatReply(incomingRawText)
        ) {
          const hasPendingCsat = await hasPendingServiceCsatForConversation(
            db,
            tenantId,
            activeConv.id,
            timestamp,
          );
          if (hasPendingCsat) {
            skipReopenForPostCloseCourtesy = true;
          }
        }

        if (skipReopenForPostCloseCourtesy) {
          await db
            .update(conversations)
            .set({
              lastMessageText:
                activeConv.lastMessageTime > timestamp ? activeConv.lastMessageText : lastTextPreview,
              lastMessageTime:
                activeConv.lastMessageTime > timestamp ? activeConv.lastMessageTime : timestamp,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(conversations.id, activeConv.id),
                eq(conversations.tenantId, tenantId),
                isNull(conversations.whatsappConnectionId),
              ),
            );
        } else {
        // 3b. Reabertura consistente: reutiliza a mesma conversa preservando histórico.
        // Se o cliente possui dono de carteira (walletOperatorId), pula a triagem da IA e a fila geral,
        // entrando diretamente em "Meus" do operador responsável.
        reopened = true;
        let reOpenOperatorId: string | null = null;
        let reOpenQueueState = "fila";
        let reOpenResponsibleName: string | null = null;

        if (
          contact.walletOperatorId &&
          (!pendingTemplateReplyMatch || pendingTemplateReplyMatch.rule.respectExistingWallet)
        ) {
          const [walletOp] = await db
            .select({ id: operators.id, name: operators.name })
            .from(operators)
            .where(
              and(eq(operators.id, contact.walletOperatorId), eq(operators.tenantId, tenantId)),
            );

          if (walletOp) {
            reOpenOperatorId = walletOp.id;
            reOpenQueueState = "meus";
            reOpenResponsibleName = walletOp.name;
          }
        }

        if (!reOpenOperatorId) {
          if (isSdrTenant(tenantId)) {
            reOpenQueueState = "automacao";
          } else {
            reOpenQueueState = "fila";
          }
        }

        if (reOpenResponsibleName && contact.responsibleName !== reOpenResponsibleName) {
          await db
            .update(contacts)
            .set({ responsibleName: reOpenResponsibleName })
            .where(and(eq(contacts.id, contact.id), eq(contacts.tenantId, tenantId)));
          contact = { ...contact, responsibleName: reOpenResponsibleName };
        }

        await setAttendanceActor(
          db,
          tenantId,
          reOpenOperatorId
            ? `Automação WhatsApp (${reOpenResponsibleName || "Carteira"})`
            : "Automação WhatsApp",
          reOpenOperatorId,
        );

        const [reopenedConv] = await db
          .update(conversations)
          .set({
            operatorId: reOpenOperatorId,
            queueState: reOpenQueueState,
            unreadCount: sql`${conversations.unreadCount} + 1`,
            lastMessageText:
              activeConv.lastMessageTime > timestamp ? activeConv.lastMessageText : lastTextPreview,
            lastMessageTime:
              activeConv.lastMessageTime > timestamp ? activeConv.lastMessageTime : timestamp,
            updatedAt: new Date(),
            version: (activeConv.version || 1) + 1,
          })
          .where(and(eq(conversations.id, activeConv.id), eq(conversations.tenantId, tenantId), isNull(conversations.whatsappConnectionId)))
          .returning();

        activeConv = reopenedConv || {
          ...activeConv,
          operatorId: reOpenOperatorId,
          queueState: reOpenQueueState,
          unreadCount: (activeConv.unreadCount || 0) + 1,
          lastMessageText: lastTextPreview,
          lastMessageTime: timestamp,
        };
        }
      } else if (!createdConversation) {
        // 3c. Conversa já ativa: incrementa contador de não lidas e atualiza preview
        await db
          .update(conversations)
          .set({
            unreadCount: sql`${conversations.unreadCount} + 1`,
            lastMessageText:
              activeConv.lastMessageTime > timestamp ? activeConv.lastMessageText : lastTextPreview,
            lastMessageTime:
              activeConv.lastMessageTime > timestamp ? activeConv.lastMessageTime : timestamp,
            updatedAt: new Date(),
          })
          .where(and(eq(conversations.id, activeConv.id), eq(conversations.tenantId, tenantId), isNull(conversations.whatsappConnectionId)));
      }

      // 4. Persistir bytes da mídia recebida antes de confirmar o webhook.
      let mediaFileId: string | null = null;
      if (media?.dataBuffer) {
        mediaFileId = `med_${crypto.createHash("sha256").update(`${tenantId}:${externalEventId}`).digest("hex").slice(0, 32)}`;
        const storage =
          preparedMediaStorage ??
          (await prepareMediaFileStorage({
            tenantId,
            buffer: media.dataBuffer,
            mimeType: media.mimeType,
            fileName: media.fileName,
          }));
        await db
          .insert(mediaFiles)
          .values({
            id: mediaFileId,
            tenantId,
            conversationId: activeConv.id,
            fileName: media.fileName || "arquivo",
            mimeType: media.mimeType,
            fileSize: storage.fileSize,
            base64Data: storage.base64Data,
            storageProvider: storage.storageProvider,
            storageKey: storage.storageKey,
            sha256: storage.sha256,
            createdAt: timestamp,
          })
          .onConflictDoNothing();
      }

      // 5. Inserção da Mensagem Recebida (messages) — garante monotonicidade contra truncamento de segundos da Meta
      const [latestConvMsg] = await db
        .select({ sentAt: messages.sentAt })
        .from(messages)
        .where(and(eq(messages.tenantId, tenantId), eq(messages.conversationId, activeConv.id)))
        .orderBy(desc(messages.sentAt))
        .limit(1);
      const latestConvMsgMs = Math.max(
        latestConvMsg?.sentAt ? new Date(latestConvMsg.sentAt).getTime() : 0,
        activeConv.lastMessageTime ? new Date(activeConv.lastMessageTime).getTime() : 0,
      );
      const rawTimestampMs = timestamp.getTime();
      const effectiveTimestamp =
        latestConvMsgMs > 0 && rawTimestampMs <= latestConvMsgMs && latestConvMsgMs - rawTimestampMs <= 120_000
          ? new Date(latestConvMsgMs + 1)
          : timestamp;
      const messageId =
        "msg_in_" +
        crypto
          .createHash("sha256")
          .update(tenantId + ":" + externalEventId)
          .digest("hex");
      const safeFileName = (media?.fileName || "arquivo").replace(/:/g, "_");
      const messageContent =
        mediaFileId && media?.mediaType
          ? `[MEDIA:${media.mediaType}]${mediaFileId}${media.mediaType === "document" ? `:${safeFileName}` : ""}${text ? `\n${text}` : ""}`
          : text || (media ? `[Mídia: ${safeFileName}]` : "");

      // Resolução da mensagem citada (Reply / Quote do WhatsApp)
      let resolvedQuotedId: string | null = quotedExternalId || null;
      let quotedMessageSender: string | null = null;
      let quotedMessageContent: string | null = null;

      if (quotedExternalId) {
        try {
          const [foundQuoted] = await db
            .select({
              id: messages.id,
              senderType: messages.senderType,
              senderName: messages.senderName,
              content: messages.content,
            })
            .from(messages)
            .where(
              and(
                eq(messages.tenantId, tenantId),
                or(
                  eq(messages.externalId, quotedExternalId),
                  eq(messages.id, quotedExternalId),
                  like(messages.externalId, `%${quotedExternalId}%`),
                ),
              ),
            )
            .limit(1);

          if (foundQuoted) {
            resolvedQuotedId = foundQuoted.id;
            quotedMessageSender =
              foundQuoted.senderType === "agent"
                ? "Você"
                : foundQuoted.senderName || contact.name || "Cliente";
            quotedMessageContent = foundQuoted.content;
          } else {
            quotedMessageSender = "Mensagem";
            quotedMessageContent = "Mensagem citada";
          }
        } catch (qErr) {
          console.error("[InboundProcessor] Erro ao buscar mensagem citada:", qErr);
        }
      }

      const metaUnsupported = extractMetaUnsupportedDetails(rawPayload);
      const messageMetaDetails: Record<string, any> = {};
      if (metaReferralAttr) {
        messageMetaDetails.marketingAttribution = metaReferralAttr;
        messageMetaDetails.metaReferral = rawPayload?.referral || null;
      }
      if (metaUnsupported) {
        messageMetaDetails.metaUnsupported = metaUnsupported;
      }

      await db.insert(messages).values({
        id: messageId,
        tenantId,
        conversationId: activeConv.id,
        senderType: "client",
        senderName: contact.name,
        content: messageContent,
        quotedMessageId: resolvedQuotedId,
        quotedMessageSender,
        quotedMessageContent,
        isInternalNote: false,
        direction: "inbound",
        provider,
        externalId: externalEventId || null,
        status: "accepted",
        metaDetails: messageMetaDetails,
        sentAt: effectiveTimestamp,
        updatedAt: timestamp,
      });

      // 6. Roteamento dedicado pós-resposta de template de campanha (ex.: Campanha ABM com rodízio isolado sem IA).
      // Roda antes do SDR e da fila padrão: quando a última saída pública da conversa for um template configurado,
      // direciona imediatamente ao operador da vez no rodízio exclusivo sem acionar o Fagner/Valentina.
      let templateReplyRouting: TemplateReplyRoutingResult | undefined;
      let dedicatedRedirect: RouteMetaInboundToDedicatedResult | undefined;
      if (
        provider === "meta" &&
        !activeConv.whatsappConnectionId &&
        !activeConv.operatorId &&
        activeConv.queueState !== "meus" &&
        activeConv.queueState !== "finalizados"
      ) {
        templateReplyRouting = await routeTemplateReplyInTx(db, {
          tenantId,
          conversationId: activeConv.id,
          contactId: contact.id,
          clientName: contact.name,
          fromPhone: fromPhone || contact.phone || null,
          incomingText: text || "",
          hasIncomingMedia: Boolean(media),
          now: effectiveTimestamp,
          noteSentAt: new Date(effectiveTimestamp.getTime() + 1),
        });
        if (templateReplyRouting.routed && templateReplyRouting.conversation) {
          activeConv = templateReplyRouting.conversation;
          if (templateReplyRouting.dedicatedRedirect?.redirected) {
            dedicatedRedirect = templateReplyRouting.dedicatedRedirect;
          }
        }
      }

      // 6a. Se o cliente pertence à carteira de um operador com WhatsApp Baileys dedicado (não-admin),
      // mantém a thread oficial fechada (preservada para o histórico unificado) e reabre/notifica
      // a thread Baileys dedicada do operador para que responda exclusivamente pelo número dele.
      if (!templateReplyRouting?.routed && contact.walletOperatorId && !activeConv.whatsappConnectionId) {
        const [walletOpRow] = await db
          .select({ id: operators.id, name: operators.name, role: operators.role })
          .from(operators)
          .where(and(eq(operators.id, contact.walletOperatorId), eq(operators.tenantId, tenantId)))
          .limit(1);
        if (walletOpRow) {
          const redirectRes = await routeMetaInboundToDedicatedBaileys(db, {
            tenantId,
            corporateConversation: activeConv,
            walletOperator: walletOpRow,
            messagePreview: lastTextPreview,
            timestamp: effectiveTimestamp,
          });
          if (redirectRes.redirected) {
            dedicatedRedirect = redirectRes;
            activeConv = redirectRes.corporateConversation;
          }
        }
      }

      // 6b. Se o SDR IA estiver desativado em tenant de política industrial, direciona automaticamente
      // para quem estiver configurado em Fluxos -> SDR / Análise (ou Fila Humana se ninguém elegível).
      let sdrDisabledRouting: SdrDisabledRoutingResult | undefined;
      if (
        !templateReplyRouting?.routed &&
        !templateReplyRouting?.suppressSdr &&
        !dedicatedRedirect?.redirected &&
        getAiPersona(tenantId).triagePolicy === "industrial" &&
        !activeConv.operatorId &&
        activeConv.queueState !== "meus" &&
        activeConv.queueState !== "finalizados" &&
        !extractContinuityCode(text || "")
      ) {
        sdrDisabledRouting = await routeWhenSdrDisabledInTx(db, {
          tenantId,
          conversationId: activeConv.id,
          contactId: contact.id,
          clientName: contact.name,
          noteSentAt: new Date(effectiveTimestamp.getTime() + 1),
        });
        if (sdrDisabledRouting.routed && sdrDisabledRouting.conversation) {
          activeConv = sdrDisabledRouting.conversation;
        }
      }

      // 7. Conclusão do registro em pending_inbounds
      await db
        .update(pendingInbounds)
        .set({ status: "processed", processedAt: new Date() })
        .where(
          and(eq(pendingInbounds.id, targetInboundId), eq(pendingInbounds.tenantId, tenantId)),
        );

      return {
        success: true,
        messageId,
        conversationId: activeConv.id,
        createdConversation,
        reopened,
        templateReplyRouting,
        sdrDisabledRouting,
        dedicatedRedirect,
      };
    } catch (err) {
      throw err; // rollback de contato, conversa, mídia, mensagem e conclusão do evento
    }
  }
}

export const inboundProcessor = InboundProcessor.getInstance();
