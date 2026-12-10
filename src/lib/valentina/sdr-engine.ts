import { runtimeSingleton } from "../runtime-singleton";
import { trackEventLoopOperation } from "../event-loop-watchdog";
import type { IndustrialDeliveryContext } from "./industrial-delivery-context";
import type { IndustrialBotItem } from "./industrial-outbound";

import { db } from "../../db";
import { agentConfigs, agentFlowStates, conversations, messages, internalMessages, contacts, crmAccounts, operators, sectors, lcChats } from "../../db/schema";
import { setAttendanceActor } from "../attendance-events";
import { getBrtTodayYmd, isOperatorOnLeaveToday } from "./rodizio-types";
import { eq, asc, desc, and, gte, lt, ne, sql, isNull, or, inArray } from "drizzle-orm";
import { buildAccountUpdatePayloadFromCnpjDetails } from "../crm/cnpj-account-mapper";
import { vertexAi, MultimodalPart } from "../vertex-ai";
import { SessionManager, resolveRealJid } from "../baileys/session-manager";
import { QueuedMessageItem } from "./sdr-debouncer";
import {
  hydrateMediaAttachmentsFromDb,
  parseMediaTagFromContent,
  prepareVertexAttachmentPart,
} from "./media-hydration";
import {
  extractCnpjFromPdfBase64,
  extractCnpjFromText,
  extractValidCnpjFromDocumentText,
  fetchCnpjInfo,
} from "./cnpj-service";
import {
  getKnowledgeBaseContext,
  getRealMediaFiles,
  KNOWLEDGE_MEDIA_DIR,
  extractPhotoModelMetadata,
  isExplicitMachinePhotoRequest,
  isMultiOrFamilyMachinePhotoRequest,
  resolveMatchingCatalogPhotos,
} from "./knowledge-service";
import { autoCreateOrUpdateRdCrmDeal } from "./sdr-crm-auto";
import { ensureLocalCrmDealBeforeTransfer } from "./sdr-crm-local";
import {
  buildTecfagFagnerPrompt,
  evaluateIndustrialMachineSuggestionGate,
  formatSdrDateTimeBrt,
  formatSdrMessageTimestampTag,
  hasExplicitMachineModelCode,
} from "./sdr-tecfag-prompt";
import {
  INAUDIBLE_AUDIO_TRANSCRIPTION_MARKER,
  isDegenerativeAudioTranscription,
  isUnusableAudioTranscription,
} from "../call-transcriber";
import { resolveLegacySdrStageAndFunnel } from "./legacy-sdr-routing";
import {
  INDUSTRIAL_CURRICULUM_SOLIDES_URL,
  INDUSTRIAL_POLICY_VERSION,
  INDUSTRIAL_REVIEW_FUNNEL,
  INDUSTRIAL_SUPPLIERS_EMAIL,
  isIndustrialInformativeSubflow,
  resolveIndustrialRoute,
  type IndustrialRoute,
  assessIndustrialReadiness,
  canFinishIndustrialTriage,
  hasPendingTriageQuestion,
  requestsHuman,
  requestsGenericHuman,
  resolveDirectOperatorRequest,
  normalizeIndustrialFunnel,
  normalizeIndustrialFunnels,
  computeIndustrialTriageProgress,
  isValidIndustrialPersonName,
  isVagueIndustrialProductionValue,
  isClientDecliningTriage,
  isClientOptOutOrWrongContactWithoutReferral,
  isFutureSeasonalDeferredContact,
  isPostCloseCourtesyOnlyMessage,
  isPurePoliteClosingReply,
  shouldAllowCordialClosingOverActiveLead,
  isClientResistingProductionQuestion,
  isClientUnableOrRefusingProduction,
  isClientRefusingAdditionalQualification,
  botAlreadyAskedMissingField,
  botAlreadyAskedExplicitDocumentNumber,
  isNonDemandInterestPlaceholder,
  isMetaOperationalInterestPlaceholder,
  isVideoResendOrMediaNotOpeningRequest,
  isAwaitingPromisedClientAttachment,
  hasActiveTechnicalSupportComplaint,
  detectInformativeSubflowFromBotMessages,
  extractTecfagStoreCategoryFromUrl,
  isThirdPartyWrongNumberOrDebtCollection,
  isResaleOrTenderCommercialRequest,
  resolvePendingDirectOperatorOfferReply,
  isTerseProductionFrustrationTurn,
  hasClientFactualQuestionInDecline,
  isAutomatedBotOrUraMessage,
  isTollFree0800Phone,
  isValidTriageDocument,
  detectInvalidDocumentCandidateInText,
  messagesAskToVerifyInvalidDocument,
  messagesFalselyConfirmInvalidDocument,
  botRecentlyAskedDocumentVerification,
  shouldBlockInvalidIndustrialDocumentPersistence,
  buildInvalidDocumentPromptDirective,
  claimsOutOfFlowNominalOperatorPromise,
  extractThirdPartyContactReferral,
  claimsBotWillContactThirdParty,
  hasVisitSchedulingOrAvailabilityViolation,
  isAskingOnlyUnrequiredDocumentInAt,
  shouldPreserveRichMultiMachineInterest,
  type ThirdPartyContactReferral,
  type PendingDirectOperatorOffer,
  type SystemOperatorCandidate,
  type DirectOperatorAiDecision,
  type ResolvedDirectOperator,
} from "../triage/industrial-policy";
import {
  evaluateKnownCompanyConfirmation,
  applyKnownClientConfirmationToData,
  applyValidatedCnpjToCollectedData,
  buildKnownClientPromptDirective,
  doesExtractedCompanyMatchKnownClient,
  formatCompanyNameForCustomerSpeech,
  isValidKnownCompanyName,
  sanitizeKnownCompanyName,
  type KnownClientProfile,
} from "../triage/known-client-lookup";
import { lookupKnownClientByPhoneOrContact } from "../triage/known-client-db";
import { siteContextFromMessages } from "../livechat/site-context";
import { runVtexStoreTurn } from "../vtex/runtime";
import {
  extractSitePageProduct,
  filterActiveTrustedCommercialHistory,
  guardVtexMessages,
} from "../vtex/turn";
import { readVtexEvidence } from "../vtex/contract";
import { parseIndustrialAiResult } from "../triage/industrial-ai-result";
import {
  isMessageQuotableOnChannel,
  resolveIndustrialBubbleQuotes,
  type IndustrialMessageQuote,
  type QuotableMessageRef,
} from "../triage/industrial-citations";
import {
  alignIndustrialLineMentionInMessages,
  claimsIndustrialHandoffEffect,
  evaluateIndustrialClientMessages,
  industrialHandoffOutcome,
  type IndustrialHandoffResult,
} from "../triage/industrial-handoff";
import {
  rewriteIndustrialReplyWithGemini,
  composeIndustrialSiteBridgeAckWithGemini,
} from "../triage/industrial-reply-rewriter";
import { createIndustrialHandoffStore } from "../triage/industrial-handoff-store";
import {
  buildFallbackIndustrialBusinessHoursClosing,
  messagesCoverIndustrialBusinessHoursNotice,
  type IndustrialBusinessHoursEvaluation,
} from "../triage/industrial-business-hours";
import { loadIndustrialBusinessHoursForTenant } from "../triage/industrial-business-hours-store";
import {
  evaluateIndustrialSdrOwnershipGuard,
  fetchLatestPublicOutboundMessage,
  isIndustrialOwnerStillValidForSend,
  isOwnSdrOutboundSender,
  buildIndustrialPostCloseReopenPatch,
  computeIndustrialReopenStartedAt,
} from "../triage/industrial-ownership-guard";
import {
  evaluateIndustrialOpeningPlan,
  finalizeIndustrialOpeningMessages,
  stripDuplicatePersonaIntroduction,
  type IndustrialOpeningPlan,
} from "../triage/industrial-opening-policy";
import { deliverIndustrialPostCommit } from "../triage/industrial-post-commit-delivery";
import { appendIndustrialJournal } from "../triage/industrial-triage-journal-store";
import {
  selectRecentCycleMessages,
  buildIndustrialReactivationPatch,
  claimsBotSpecialistCallback,
  isBotClosingOrInformativeMessage,
  isClientReschedulingTurn,
  hasPartialCollectedData,
  evaluateIndustrialMetaWindowGuard,
} from "../triage/industrial-silence-policy";
import { escalateIndustrialFlowToHumanReview } from "../triage/industrial-recovery-escalation";
import { getMetaServiceWindow } from "../whatsapp/meta-policy";
import { runIndustrialDecisor, lookupIndustrialBlockedFamily } from "../triage/industrial-decisor-runtime";
import { applyMachineDecision, parseIndustrialCapital, type MachineDecision } from "../triage/industrial-decisor";
import {
  validateFinalIndustrialSubflow,
  type FinalSubflowValidationResult,
} from "../triage/industrial-final-classifier";
import { collectedValue } from "../triage/industrial-policy";
import {
  guardIndustrialPortfolioDenial,
  shouldBlockSilentDeclineAfterPortfolioDenial,
} from "../triage/industrial-portfolio-guard";
import {
  resolveConfiguredWhatsappProvider,
  resolveTenantActiveProvider,
  sendBotPresence,
  sendBotCatalogImage,
  resetMetaTypingThrottle,
  sendSdrChannelText,
} from "./sdr-channel-sender";
import {
  getAiPersona,
  getTenantOwnCnpjs,
  isSdrTenant,
  isTenantOwnCnpj,
  isTenantOwnCompanyName,
} from "../ai-persona";
import {
  buildSiteCatalogMediaUrl,
  formatBrPhoneForDisplay,
  isSiteConversationId,
  visitorIdFromSiteConversation,
} from "../livechat/site-channel-policy";
import { findActiveWhatsappSessionForSiteContact } from "../livechat/site-cross-channel-guard";
import { evaluateSiteCrossChannelTurnWithGemini } from "../livechat/site-cross-channel-dialog";
import {
  executeMidTriageSiteToWhatsApp,
  extractSitePhoneCandidate,
  isDirectWhatsappCallCommand,
  isExplicitPhoneCallInsistence,
  isExplicitWhatsappMigrationConfirmation,
  isSiteChannelMigrationOrCallRequest,
} from "../livechat/site-mid-triage-whatsapp";
import {
  mergeSiteFlowContextIntoWhatsappFlow,
  mirrorSiteMessagesToWhatsapp,
} from "../livechat/site-whatsapp-mirror";
import { pushSiteTyping } from "../livechat/site-delivery";
import { triggerOutboundCallInternal } from "../voice/outbound-call-service";
import { generateDynamicPttAudio } from "../voice/elevenlabs-dynamic-tts";
import path from "node:path";
import { readFile } from "node:fs/promises";



// ── Tipos do Resultado Estruturado da IA ──────────────────────────────────────────
export interface SdrAiResult {
  extractedData?: Record<string, any>;
  funnelStage?: string | null;
  targetFunnel?: string | null;
  subflow?: string | null;
  directOperatorRequest?: DirectOperatorAiDecision | null;
  siteWhatsappMigration?: {
    intent: "offer_whatsapp" | "confirm_whatsapp" | "decline_stay_site" | "insist_phone_call" | null;
    providedPhone: string | null;
  } | null;
  escalateToHumanReview?: boolean;
  escalationReason?: string | null;
  messagesToSend: string[];
  audioMessage?: {
    text: string;
    position?: "before_text" | "after_text" | "only_audio";
  } | null;
  quoteMessageId?: string | null;
  messageQuotes?: IndustrialMessageQuote[];
  mediaDescription?: string | null; // Interpretação textual da mídia recebida (imagem/áudio/PDF)
  isCompleted?: boolean;
}

/**
 * Função utilitária para verificar se um número de telefone está na whitelist
 */
export function isPhoneWhitelisted(phone: string, whitelistPhone: string): boolean {
  if (!whitelistPhone || !whitelistPhone.trim()) return false;
  const cleanPhone = phone.replace(/\D/g, "");
  const cleanWhitelist = whitelistPhone.replace(/\D/g, "");
  if (!cleanWhitelist) return false;
  return cleanPhone.includes(cleanWhitelist) || cleanWhitelist.includes(cleanPhone);
}

/**
 * Sincroniza dados do Contato no DB local com os campos coletados na triagem/Receita Federal
 */
export async function syncContactDataFromTriage(
  tenantId: string,
  contactId: string,
  collectedData: Record<string, any> = {},
  cnpjDetailsInput?: any,
  linkedAccountId?: string | null,
) {
  try {
    const [contact] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
    if (!contact) return;

    const updates: Record<string, any> = {};

    const nameVal = collectedData["NOME COMPLETO"]?.value;
    const rawCompanyVal = collectedData["EMPRESA"]?.value;
    const companyVal = typeof rawCompanyVal === "string" ? sanitizeKnownCompanyName(rawCompanyVal) : rawCompanyVal;
    const cnpjCpfVal = collectedData["CNPJ OU CPF"]?.value || collectedData["CNPJ"]?.value;

    if (
      nameVal &&
      typeof nameVal === "string" &&
      nameVal.trim() !== "" &&
      !nameVal.includes("Aguardando") &&
      isValidIndustrialPersonName(nameVal) &&
      nameVal.trim() !== contact.name
    ) {
      updates.name = nameVal.trim();
    }

    if (linkedAccountId && !contact.accountId) {
      updates.accountId = linkedAccountId;
    }

    if (isValidKnownCompanyName(companyVal)) {
      const currentCustom = (contact.customFields as Record<string, any>) || {};
      if (currentCustom.company !== companyVal.trim()) {
        updates.customFields = { ...currentCustom, company: companyVal.trim() };
      }
      // NÃO gravar empresa não verificada em `cnpjDetails.razaoSocial` sem CNPJ/Receita real:
      // isso fazia um Stop & Restart no Turno 1 enxergar a empresa recém-digitada como cadastro
      // legado no Turno 2 e perguntar "sua empresa é a X, certo?" 30s depois (caso Rosemeire / Natuice).
    }

    if (
      cnpjCpfVal &&
      typeof cnpjCpfVal === "string" &&
      cnpjCpfVal.trim() !== "" &&
      !cnpjCpfVal.includes("Aguardando") &&
      !cnpjCpfVal.includes("Invalido")
    ) {
      const cleanDigits = cnpjCpfVal.replace(/\D/g, "");
      if (cleanDigits.length === 14 && contact.cnpj !== cnpjCpfVal.trim()) {
        updates.cnpj = cnpjCpfVal.trim();
      } else if (cleanDigits.length === 11 && contact.cpf !== cnpjCpfVal.trim()) {
        updates.cpf = cnpjCpfVal.trim();
      }
    }

    if (cnpjDetailsInput) {
      updates.cnpjDetails = cnpjDetailsInput;
      if (cnpjDetailsInput.cnpjFormatted && contact.cnpj !== cnpjDetailsInput.cnpjFormatted) {
        updates.cnpj = cnpjDetailsInput.cnpjFormatted;
      }

      if (contact.accountId) {
        const [existingAccount] = await db
          .select()
          .from(crmAccounts)
          .where(and(eq(crmAccounts.id, contact.accountId), eq(crmAccounts.tenantId, tenantId)));

        if (existingAccount) {
          const accountPayload = buildAccountUpdatePayloadFromCnpjDetails(cnpjDetailsInput, existingAccount as any);
          const candidateDoc = typeof accountPayload.document === "string" ? accountPayload.document.trim() : "";
          const candidateDigits = candidateDoc.replace(/\D/g, "");
          let conflictingAccountId: string | null = null;

          if (candidateDoc) {
            const docCandidates = [
              ...new Set(
                [candidateDoc, candidateDigits, cnpjDetailsInput.cnpjFormatted, cnpjDetailsInput.cnpj]
                  .filter((d): d is string => typeof d === "string" && d.trim().length > 0)
                  .map((d) => d.trim()),
              ),
            ];
            const [conflictingAccount] = await db
              .select({ id: crmAccounts.id })
              .from(crmAccounts)
              .where(
                and(
                  eq(crmAccounts.tenantId, tenantId),
                  ne(crmAccounts.id, contact.accountId),
                  or(
                    inArray(crmAccounts.document, docCandidates),
                    ...(candidateDigits.length >= 11
                      ? [sql`regexp_replace(coalesce(${crmAccounts.document}, ''), '\\D', '', 'g') = ${candidateDigits}`]
                      : []),
                  ),
                ),
              )
              .limit(1);
            conflictingAccountId = conflictingAccount?.id || null;
          }

          if (conflictingAccountId) {
            const { document: _omitDoc, ...payloadWithoutDoc } = accountPayload;
            const existingHasDoc = Boolean(String(existingAccount.document || "").trim());
            if (!existingHasDoc) {
              updates.accountId = conflictingAccountId;
              console.info(
                `[SdrEngine] ℹ️ CNPJ ${candidateDoc} já pertence à conta ${conflictingAccountId}; redirecionando vínculo do contato ${contactId} sem colidir unique index em ${contact.accountId}.`,
              );
            } else {
              console.info(
                `[SdrEngine] ℹ️ CNPJ ${candidateDoc} já pertence à conta ${conflictingAccountId}; atualizando ${contact.accountId} sem sobrescrever document.`,
              );
              await db
                .update(crmAccounts)
                .set({
                  ...payloadWithoutDoc,
                  updatedAt: new Date(),
                })
                .where(and(eq(crmAccounts.id, contact.accountId), eq(crmAccounts.tenantId, tenantId)));
            }
          } else {
            try {
              await db
                .update(crmAccounts)
                .set({
                  ...accountPayload,
                  updatedAt: new Date(),
                })
                .where(and(eq(crmAccounts.id, contact.accountId), eq(crmAccounts.tenantId, tenantId)));
              console.log(`[SdrEngine] 🏢 Empresa vinculada ${contact.accountId} atualizada com dados da Receita Federal.`);
            } catch (accErr: any) {
              const constraint = String(accErr?.constraint || accErr?.cause?.constraint || "");
              const code = String(accErr?.code || accErr?.cause?.code || "");
              const isDocUniqueConflict =
                code === "23505" ||
                constraint === "idx_crm_accounts_tenant_doc_uniq" ||
                constraint === "crm_accounts_tenant_document_identity" ||
                String(accErr?.message || "").includes("idx_crm_accounts_tenant_doc_uniq");
              if (isDocUniqueConflict) {
                const { document: _omitDoc, ...payloadWithoutDoc } = accountPayload;
                await db
                  .update(crmAccounts)
                  .set({
                    ...payloadWithoutDoc,
                    updatedAt: new Date(),
                  })
                  .where(and(eq(crmAccounts.id, contact.accountId), eq(crmAccounts.tenantId, tenantId)));
                console.warn(
                  `[SdrEngine] ℹ️ Conflito de unique index de CNPJ tratado em ${contact.accountId}; demais dados da Receita Federal sincronizados sem erro.`,
                );
              } else {
                throw accErr;
              }
            }
          }
        }
      }
    }

    if (Object.keys(updates).length > 0) {
      await db
        .update(contacts)
        .set(updates)
        .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
      console.log(`[SdrEngine] 🔄 Contato ${contactId} atualizado no DB local com dados da triagem/Receita:`, updates);

      SessionManager.getInstance().notifyPublic(tenantId, {
        type: "contact_updated",
        contactId: contactId,
        updates: updates,
      });
    }
  } catch (err: any) {
    console.error(`[SdrEngine] ⚠️ Erro em syncContactDataFromTriage:`, err?.message);
  }
}

export class SdrEngine {
  private static instance: SdrEngine;
  // Mutex por conversationId: garante que apenas 1 lote processa por conversa por vez
  // (evita race condition de saudação duplicada quando 2 lotes chegam quase juntos)
  private processingLocks: Map<string, Promise<boolean>> = new Map();

  private constructor() {}

  public static getInstance(): SdrEngine {
    if (!SdrEngine.instance) {
      SdrEngine.instance = runtimeSingleton("SdrEngine", () => new SdrEngine());
    }
    return SdrEngine.instance;
  }

  /**
   * Processa um lote consolidado de mensagens de uma conversa com Gemini 2.5 Pro Multimodal
   * Serializado por conversationId: apenas 1 lote por vez por conversa.
   */
  public async processBatchMessages(
    tenantId: string,
    conversationId: string,
    contactPhone: string,
    batchItems: QueuedMessageItem[],
    signal?: AbortSignal
  ): Promise<boolean> {
    // Serializa chamadas concorrentes da mesma conversa encadeando na promise anterior
    const previous = this.processingLocks.get(conversationId) ?? Promise.resolve(false);
    const current = previous.then(() => {
      if (signal?.aborted) return false;
      return this._processInternal(tenantId, conversationId, contactPhone, batchItems, signal);
    }).finally(() => {
      // Remove o lock apenas se ainda aponta para esta promise
      if (this.processingLocks.get(conversationId) === current) {
        this.processingLocks.delete(conversationId);
      }
    });
    this.processingLocks.set(conversationId, current);
    return current;
  }

  private async _processInternal(
    tenantId: string,
    conversationId: string,
    contactPhone: string,
    batchItems: QueuedMessageItem[],
    signal?: AbortSignal
  ): Promise<boolean> {
    const endSdrTrack = trackEventLoopOperation(`sdr:${tenantId}:${conversationId}`);
    let pendingApprovalNoteInput: import("../triage/industrial-approval-note").IndustrialApprovalNoteInput | null =
      null;
    let pendingApprovalNoteDispatched = false;
    const dispatchPendingApprovalNote = () => {
      if (!pendingApprovalNoteInput || pendingApprovalNoteDispatched) return;
      pendingApprovalNoteDispatched = true;
      const noteInput = pendingApprovalNoteInput;
      void import("../triage/industrial-approval-note")
        .then(({ ensureIndustrialApprovalInternalNote }) =>
          ensureIndustrialApprovalInternalNote(db, noteInput),
        )
        .catch((noteErr: any) =>
          console.warn(
            "[SdrEngine] Aviso ao criar nota interna formatada de aprovação SDR:",
            noteErr?.message || noteErr,
          ),
        );
    };
    try {
      if (!batchItems || batchItems.length === 0) return false;

      if (!isSdrTenant(tenantId)) {
        console.log(`[SdrEngine] SDR desativado para tenant "${tenantId}".`);
        return false;
      }

      const aiPersona = getAiPersona(tenantId);
      const industrialTriage = aiPersona.triagePolicy === "industrial";

      // 1. Carregar Configuração do Agente SDR no Banco — OBRIGATÓRIO filtrar por tenant.
      //    NUNCA usar fallback sem tenant: isso causa uso de config/prompt do tenant errado.
      let dbConfig = await db.query.agentConfigs.findFirst({
        where: (table, { eq: dEq, and: dAnd }) =>
          dAnd(dEq(table.tenantId, tenantId), dEq(table.agentType, "sdr")),
      });

      if (!dbConfig && !industrialTriage) {
        // Inicializa automaticamente a configuração padrão do SDR para o tenant habilitado
        const defaultCfgId = `cfg-sdr-${tenantId}`;
        await db
          .insert(agentConfigs)
          .values({
            id: defaultCfgId,
            tenantId,
            agentType: "sdr",
            enabled: 1,
            config: {
              whitelistEnabled: false,
              whitelistPhone: "",
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          })
          .onConflictDoNothing();

        dbConfig = await db.query.agentConfigs.findFirst({
          where: (table, { eq: dEq, and: dAnd }) =>
            dAnd(dEq(table.tenantId, tenantId), dEq(table.agentType, "sdr")),
        });
      }

      const isEnabled = dbConfig ? dbConfig.enabled === 1 : !industrialTriage;
      const configData = (dbConfig?.config as Record<string, any>) || {};

      if (!isEnabled) {
        console.log(`[SdrEngine] SDR ${aiPersona.name} está DESATIVADO para tenant ${tenantId}. Ignorando lote.`);
        return false;
      }

      // 2. Buscar ou Criar Estado do Fluxo (agentFlowStates)
      let flowState = await db.query.agentFlowStates.findFirst({
        where: (t, { eq: dEq, and: dAnd }) =>
          dAnd(dEq(t.tenantId, tenantId), dEq(t.conversationId, conversationId),
            ...(industrialTriage ? [dEq(t.agentType, "sdr")] : [])),
        ...(industrialTriage ? { orderBy: (t, { desc: dDesc }) => [dDesc(t.startedAt), dDesc(t.id)] } : {}),
      });

      // 🛑 TRAVA DE OPERADOR / POSSE DA CONVERSA: Se a conversa possui um operador humano alocado,
      // está em fila humana ('fila'/'meus'/'finalizados'), tem agente externo ativo ou a triagem terminou/parou,
      // o SDR SILENCIA IMEDIATAMENTE!
      const convCheck = await db.query.conversations.findFirst({
        where: (t, { eq: dEq, and: dAnd }) => dAnd(dEq(t.id, conversationId), dEq(t.tenantId, tenantId)),
      });

      const flowMetaCheck = (flowState?.metadata as Record<string, any>) || {};
      const incomingBatchText = batchItems.map((i) => i.text).join(" ");
      const incomingBatchHasMedia = batchItems.some((i) => i.mediaType !== "text");
      let shouldReopenCompletedIndustrialFlow = false;
      let inheritedCrossChannelWaData: Record<string, any> | null = null;
      if (industrialTriage) {
        const latestOutbound = await fetchLatestPublicOutboundMessage(db, tenantId, conversationId);
        const guard = evaluateIndustrialSdrOwnershipGuard({
          queueState: convCheck?.queueState || null,
          operatorId: convCheck?.operatorId || null,
          flowOutcome: flowState?.outcome || null,
          flowCurrentStep: flowState?.currentStep || null,
          flowMetadata: flowMetaCheck,
          flowStartedAt: flowState?.startedAt || null,
          latestOutbound,
          incomingText: incomingBatchText,
          hasIncomingMedia: incomingBatchHasMedia,
        });
        if (guard.blocked) {
          // Resposta única de acolhimento pós-ponte Site → WhatsApp:
          // O template `fagner_site_continuacao_v1` pergunta explicitamente "Posso prosseguir por este número?"
          // enquanto a conversa WhatsApp já nasce em `awaiting_approval`. Quando o cliente responde ("Pode sim"),
          // enviamos 1 única confirmação curta idempotente sem sair de `awaiting_approval` e sem chamar IA.
          if (
            guard.reason === "awaiting_approval" &&
            flowState &&
            flowMetaCheck.siteWhatsappTemplateSent === true &&
            !flowMetaCheck.siteBridgeAckSent &&
            !isSiteConversationId(conversationId) &&
            !convCheck?.operatorId &&
            convCheck?.queueState === "automacao" &&
            !signal?.aborted
          ) {
            try {
              const loadedBh = await loadIndustrialBusinessHoursForTenant(
                db,
                tenantId,
                new Date(),
                configData,
              );
              const ackText =
                loadedBh.evaluation.enabled && loadedBh.evaluation.status !== "open"
                  ? await composeIndustrialSiteBridgeAckWithGemini({
                      tenantId,
                      conversationId,
                      aiPersona,
                      clientReplyText: incomingBatchText,
                      businessHours: loadedBh.evaluation,
                      signal,
                    })
                  : "Perfeito! Confirmação recebida por aqui. Nossa equipe já está com todos os detalhes da sua triagem do site e dará continuidade em breve.";

              if (signal?.aborted) return false;
              const ackRes = await sendSdrChannelText({
                tenantId,
                conversationId,
                phone: contactPhone,
                text: ackText,
                idempotencyMessageId: `msg-site-bridge-ack-${flowState.id.slice(0, 36)}`,
                expectedOperatorId: null,
              });
              if (ackRes.sent) {
                await db
                  .update(agentFlowStates)
                  .set({
                    lastInteractionAt: new Date(),
                    metadata: {
                      ...flowMetaCheck,
                      siteBridgeAckSent: true,
                      siteBridgeAckSentAt: new Date().toISOString(),
                      siteBridgeAckBusinessHoursStatus: loadedBh.evaluation.status,
                    },
                  })
                  .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flowState.id)));
                console.log(`[SdrEngine] ✅ Confirmação única pós-ponte Site→WhatsApp enviada em awaiting_approval (${conversationId}, expediente=${loadedBh.evaluation.status}).`);
              }
            } catch (ackErr: any) {
              console.warn(`[SdrEngine] Aviso ao enviar confirmação pós-ponte Site→WhatsApp (${conversationId}):`, ackErr?.message);
            }
          }
          console.log(`[SdrEngine] 🛑 TRAVA DE POSSE INDUSTRIAL ATIVA (${guard.reason}): Conversa ${conversationId} (Cliente ${contactPhone}, fila=${convCheck?.queueState || 'n/a'}, op=${convCheck?.operatorId || 'Não'}). ${aiPersona.name} SILENCIADO(A).`);
          return false;
        }
        shouldReopenCompletedIndustrialFlow = Boolean(guard.reopenCompletedFlow);

        // 🛑 TRAVA CROSS-CHANNEL SITE × WHATSAPP (24H) — HISTÓRICO UNIFICADO + CONVERSA NATURAL GEMINI:
        // Se este visitante do Site (`conv-lc-*`) já possui triagem ativa, aprovação SDR pendente
        // ou atendimento humano nas últimas 24h no canal oficial de WhatsApp para o mesmo `contactId`:
        // 1) Sempre espelha em tempo real as mensagens do Site dentro da conversa do WhatsApp (`lcx-*` + selo `Via Site`).
        // 2) Conversa naturalmente via Gemini (sem frase fixa scriptada) lendo o contexto recente do WhatsApp.
        // 3) Se o cliente aceitar ir ao WhatsApp -> fecha o Site mantendo tudo unificado no WhatsApp.
        // 4) Se o cliente recusar ir ao WhatsApp:
        //    - se no WhatsApp estiver na triagem IA (`automacao`), herda os dados já coletados e continua a triagem no Site;
        //    - se no WhatsApp estiver com consultor humano (`meus`) ou `awaiting_approval`, acolhe o recado sem negociar
        //      por cima do consultor, espelha tudo e registra nota interna + alerta no WhatsApp do consultor.
        if (isSiteConversationId(conversationId) && convCheck?.contactId) {
          try {
            const latestBatchTs = batchItems.reduce<Date | null>((maxDt, item) => {
              const dt = item.receivedAt ? new Date(item.receivedAt) : null;
              if (!dt || Number.isNaN(dt.getTime())) return maxDt;
              return !maxDt || dt.getTime() > maxDt.getTime() ? dt : maxDt;
            }, null);
            const crossChannel = await findActiveWhatsappSessionForSiteContact(db, {
              tenantId,
              contactId: convCheck.contactId,
              siteConversationId: conversationId,
              siteLatestClientMessageAt: latestBatchTs,
              now: new Date(),
            });
            if (crossChannel.suppressed && crossChannel.whatsappConversationId) {
              const suppressNow = new Date();
              const waConvId = crossChannel.whatsappConversationId;

              // Espelha imediatamente todas as mensagens pendentes do Site na conversa do WhatsApp
              await mirrorSiteMessagesToWhatsapp(db, {
                tenantId,
                siteConversationId: conversationId,
                waConversationId: waConvId,
                bumpUnreadForHuman: crossChannel.reason === "whatsapp_human_active",
                closeLivechatRecord: false,
                notifyRealtime: true,
              }).catch(() => {});

              // Se o cliente JÁ recusou ir ao WhatsApp anteriormente e o Zap está apenas na triagem IA,
              // permite seguir a triagem normalmente no Site herdando os dados coletados do WhatsApp.
              const alreadyChoseStayOnSite =
                flowMetaCheck.crossChannelContinueOnSite === true &&
                crossChannel.reason === "whatsapp_triage_in_progress";

              if (alreadyChoseStayOnSite) {
                inheritedCrossChannelWaData = crossChannel.whatsappFlowCollectedData || null;
              } else {
                // Verifica se o WhatsApp teve atividade significativamente mais recente (>30s) do que
                // o lote do Site (ex.: cliente já migrou para o Zap enquanto o debounce do Site disparava).
                const waActivityMs = crossChannel.whatsappLastActivityAt
                  ? Date.parse(crossChannel.whatsappLastActivityAt)
                  : NaN;
                const siteBatchMs = latestBatchTs ? latestBatchTs.getTime() : NaN;
                const isStaleSiteBatchAfterWaReply =
                  Number.isFinite(waActivityMs) &&
                  Number.isFinite(siteBatchMs) &&
                  waActivityMs - siteBatchMs > 30_000;

                if (isStaleSiteBatchAfterWaReply) {
                  await mirrorSiteMessagesToWhatsapp(db, {
                    tenantId,
                    siteConversationId: conversationId,
                    waConversationId: waConvId,
                    bumpUnreadForHuman: false,
                    closeLivechatRecord: true,
                    notifyRealtime: true,
                  }).catch(() => {});
                  if (flowState && flowState.outcome === "in_progress" && !flowState.completedAt) {
                    await db
                      .update(agentFlowStates)
                      .set({
                        currentStep: "Em Atendimento no WhatsApp",
                        outcome: "transferred",
                        completedAt: suppressNow,
                        lastInteractionAt: suppressNow,
                        metadata: {
                          ...flowMetaCheck,
                          followUpStage: 0,
                          handoffStatus: "continued_to_whatsapp",
                          whatsappConversationId: waConvId,
                          crossChannelSuppressedReason: crossChannel.reason,
                          crossChannelSuppressedAt: suppressNow.toISOString(),
                        },
                      })
                      .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flowState.id)));
                  }
                  if (!convCheck.operatorId && convCheck.queueState !== "finalizados") {
                    await db
                      .update(conversations)
                      .set({
                        queueState: "finalizados",
                        unreadCount: 0,
                        updatedAt: suppressNow,
                        version: sql`${conversations.version} + 1`,
                      })
                      .where(
                        and(
                          eq(conversations.tenantId, tenantId),
                          eq(conversations.id, conversationId),
                          isNull(conversations.operatorId),
                        ),
                      );
                  }
                  console.log(
                    `[SdrEngine] 🛑 TRAVA CROSS-CHANNEL SILENCIOSA (lote site anterior à atividade recente no WA): ${conversationId} → ${waConvId}.`,
                  );
                  return false;
                }

                // Garante flowState aberto no Site para entrega durável e rastreabilidade do diálogo cross-channel
                if (!flowState) {
                  const newFlowId = `fs-sdr-${tenantId}-${conversationId}`;
                  const initialStartTs = batchItems[0]?.receivedAt
                    ? new Date(new Date(batchItems[0].receivedAt).getTime() - 5000)
                    : new Date(Date.now() - 60000);
                  await db
                    .insert(agentFlowStates)
                    .values({
                      id: newFlowId,
                      tenantId,
                      conversationId,
                      agentType: "sdr",
                      currentStep: "Em Qualificação",
                      collectedData: crossChannel.whatsappFlowCollectedData || {},
                      metadata: {
                        attendanceActorName: aiPersona.name,
                        stepNumber: 1,
                        totalSteps: 7,
                        followUpStage: 0,
                        funnelStage: "triagem",
                        targetFunnel: null,
                        greetingDone: true,
                        crossChannelWhatsappConversationId: waConvId,
                        crossChannelReason: crossChannel.reason,
                      },
                      startedAt: initialStartTs,
                      lastInteractionAt: suppressNow,
                      outcome: "in_progress",
                    })
                    .onConflictDoNothing();
                  flowState = await db.query.agentFlowStates.findFirst({
                    where: (t, { eq: dEq, and: dAnd }) =>
                      dAnd(dEq(t.id, newFlowId), dEq(t.tenantId, tenantId)),
                  });
                }

                const [waRecentMsgs, siteRecentMsgs, contactInfoRows] = await Promise.all([
                  db
                    .select({
                      senderType: messages.senderType,
                      senderName: messages.senderName,
                      content: messages.content,
                      sentAt: messages.sentAt,
                      provider: messages.provider,
                    })
                    .from(messages)
                    .where(
                      and(
                        eq(messages.tenantId, tenantId),
                        eq(messages.conversationId, waConvId),
                        eq(messages.isInternalNote, false),
                        ne(messages.provider, "livechat"),
                      ),
                    )
                    .orderBy(desc(messages.sentAt), desc(messages.id))
                    .limit(15),
                  db
                    .select({
                      id: messages.id,
                      senderType: messages.senderType,
                      senderName: messages.senderName,
                      content: messages.content,
                      sentAt: messages.sentAt,
                    })
                    .from(messages)
                    .where(
                      and(
                        eq(messages.tenantId, tenantId),
                        eq(messages.conversationId, conversationId),
                        eq(messages.isInternalNote, false),
                      ),
                    )
                    .orderBy(desc(messages.sentAt), desc(messages.id))
                    .limit(12),
                  db
                    .select({ name: contacts.name, phone: contacts.phone })
                    .from(contacts)
                    .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, convCheck.contactId)))
                    .limit(1),
                ]);

                const waHistoryExcerpt = [...waRecentMsgs]
                  .reverse()
                  .map(
                    (m) =>
                      `[${m.senderType === "client" ? "Cliente" : m.senderName || "Equipe"}]: ${String(m.content || "").slice(0, 240)}`,
                  )
                  .join("\n");
                const siteHistoryExcerpt = [...siteRecentMsgs]
                  .reverse()
                  .map(
                    (m) =>
                      `[${m.senderType === "client" ? "Cliente" : aiPersona.name}]: ${String(m.content || "").slice(0, 240)}`,
                  )
                  .join("\n");
                const latestClientMessage = batchItems
                  .map((i) => String(i.text || "").trim())
                  .filter(Boolean)
                  .join("\n");

                const currentFlowMeta = (flowState?.metadata as Record<string, any>) || flowMetaCheck;
                const alreadyAskedChoiceFromHistory = siteRecentMsgs.some(
                  (m) =>
                    m.senderType === "bot" &&
                    ((typeof m.id === "string" && m.id.startsWith("msg-site-xch-")) ||
                      /acabei de te chamar no seu whatsapp|continuarmos por l[aá]|seguir por l[aá]/i.test(
                        String(m.content || ""),
                      )),
                );
                const detectedPostBridgeCnpj = extractCnpjFromText(latestClientMessage, {
                  excludeCleanCnpjs: getTenantOwnCnpjs(tenantId),
                });
                const detectedPostBridgeCpfMatch = !detectedPostBridgeCnpj
                  ? latestClientMessage.match(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/)
                  : null;
                const detectedPostBridgeDoc =
                  detectedPostBridgeCnpj ||
                  (detectedPostBridgeCpfMatch && isValidTriageDocument(detectedPostBridgeCpfMatch[0])
                    ? detectedPostBridgeCpfMatch[0].replace(/\D/g, "")
                    : null);
                if (detectedPostBridgeDoc) {
                  try {
                    const [waFlowRow] = await db
                      .select()
                      .from(agentFlowStates)
                      .where(
                        and(
                          eq(agentFlowStates.tenantId, tenantId),
                          eq(agentFlowStates.conversationId, waConvId),
                          eq(agentFlowStates.agentType, "sdr"),
                        ),
                      )
                      .orderBy(desc(agentFlowStates.startedAt))
                      .limit(1);
                    if (waFlowRow) {
                      const waData =
                        ((waFlowRow.collectedData as Record<string, { value?: string; status?: string }>) || {});
                      if (!waData["CNPJ OU CPF"]?.value) {
                        const formattedDoc =
                          detectedPostBridgeDoc.length === 14
                            ? `${detectedPostBridgeDoc.slice(0, 2)}.${detectedPostBridgeDoc.slice(2, 5)}.${detectedPostBridgeDoc.slice(5, 8)}/${detectedPostBridgeDoc.slice(8, 12)}-${detectedPostBridgeDoc.slice(12)}`
                            : detectedPostBridgeDoc;
                        await db
                          .update(agentFlowStates)
                          .set({
                            collectedData: {
                              ...waData,
                              "CNPJ OU CPF": { value: formattedDoc, status: "filled" },
                            },
                            lastInteractionAt: suppressNow,
                          })
                          .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, waFlowRow.id)));
                        console.log(
                          `[SdrEngine] 🧾 Documento pós-ponte (${formattedDoc}) enviado no Site ${conversationId} sincronizado para o fluxo WhatsApp ${waConvId}.`,
                        );
                      }
                    }
                  } catch (docSyncErr: any) {
                    console.warn(
                      `[SdrEngine] Aviso ao sincronizar CNPJ/CPF pós-ponte (${conversationId} -> ${waConvId}):`,
                      docSyncErr?.message,
                    );
                  }
                }
                const dialogRes = await evaluateSiteCrossChannelTurnWithGemini({
                  tenantId,
                  siteConversationId: conversationId,
                  whatsappConversationId: waConvId,
                  aiPersona,
                  crossChannelReason: crossChannel.reason as
                    | "whatsapp_human_active"
                    | "whatsapp_triage_in_progress"
                    | "whatsapp_awaiting_approval",
                  consultantName: crossChannel.whatsappOperatorName || null,
                  clientName: contactInfoRows[0]?.name || null,
                  contactPhone: contactInfoRows[0]?.phone || contactPhone,
                  whatsappHistoryExcerpt: waHistoryExcerpt,
                  siteHistoryExcerpt,
                  latestClientMessage,
                  alreadyAskedChannelChoice:
                    Boolean(currentFlowMeta.crossChannelAskedChoice) || alreadyAskedChoiceFromHistory,
                  signal,
                });

                if (signal?.aborted) return false;

                // Subcaso A: cliente recusou ir ao Zap e o Zap está apenas na triagem IA -> continua a triagem no Site!
                if (
                  dialogRes.decision === "decline_stay_on_site" &&
                  crossChannel.reason === "whatsapp_triage_in_progress"
                ) {
                  inheritedCrossChannelWaData = crossChannel.whatsappFlowCollectedData || null;
                  if (flowState) {
                    const mergedSiteData = {
                      ...(inheritedCrossChannelWaData || {}),
                      ...((flowState.collectedData as Record<string, any>) || {}),
                    };
                    const [updatedStayFlow] = await db
                      .update(agentFlowStates)
                      .set({
                        collectedData: mergedSiteData,
                        lastInteractionAt: suppressNow,
                        metadata: {
                          ...currentFlowMeta,
                          crossChannelAskedChoice: true,
                          crossChannelContinueOnSite: true,
                          crossChannelWhatsappConversationId: waConvId,
                          crossChannelReason: crossChannel.reason,
                        },
                      })
                      .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flowState.id)))
                      .returning();
                    if (updatedStayFlow) flowState = updatedStayFlow;
                  }
                  console.log(
                    `[SdrEngine] 💬 Cross-channel Site×WhatsApp: cliente preferiu continuar no Site durante triagem IA (${conversationId} herdando dados de ${waConvId}).`,
                  );
                } else {
                  const batchTriggerIdsXch = batchItems
                    .map((item) => item.messageId)
                    .filter((id): id is string => Boolean(id));
                  const xchTurnKey = batchTriggerIdsXch.at(-1) || String(suppressNow.getTime());

                  // Envia resposta natural do Gemini no Site (enquanto a conversa ainda está em automação)
                  if (!convCheck.operatorId && !signal?.aborted) {
                    for (let idx = 0; idx < dialogRes.messagesToSend.length; idx++) {
                      const bubble = dialogRes.messagesToSend[idx];
                      await sendSdrChannelText({
                        tenantId,
                        conversationId,
                        phone: contactPhone,
                        text: bubble,
                        idempotencyMessageId: `msg-site-xch-${(flowState?.id || conversationId).slice(0, 20)}-${xchTurnKey.slice(-12)}-${idx}`,
                        expectedOperatorId: null,
                        deliveryContext: flowState
                          ? {
                              flowId: flowState.id,
                              cycle: flowState.startedAt.toISOString(),
                              ...(batchTriggerIdsXch.length > 0 ? { triggerIds: batchTriggerIdsXch } : {}),
                            }
                          : undefined,
                      }).catch(() => {});
                    }
                  }

                  const shouldAddConsultantNote =
                    (crossChannel.reason === "whatsapp_human_active" ||
                      crossChannel.reason === "whatsapp_awaiting_approval") &&
                    (dialogRes.decision === "decline_stay_on_site" ||
                      dialogRes.decision === "note_for_consultant" ||
                      Boolean(dialogRes.consultantSummaryNote));

                  const noteText = shouldAddConsultantNote
                    ? `Recado do cliente enviado pelo Chat do Site${crossChannel.whatsappOperatorName ? ` (para ${crossChannel.whatsappOperatorName})` : ""}:\n${dialogRes.consultantSummaryNote || latestClientMessage}`
                    : null;

                  // Espelha respostas + nota interna no WhatsApp (unificação completa do histórico)
                  await mirrorSiteMessagesToWhatsapp(db, {
                    tenantId,
                    siteConversationId: conversationId,
                    waConversationId: waConvId,
                    internalNote: noteText
                      ? {
                          idempotencyKey: `xch-note:${conversationId}:${xchTurnKey}`,
                          senderName: `${aiPersona.name} (Site → WhatsApp)`,
                          content: noteText,
                        }
                      : null,
                    bumpUnreadForHuman:
                      crossChannel.reason === "whatsapp_human_active" && shouldAddConsultantNote,
                    closeLivechatRecord: dialogRes.decision === "accept_whatsapp",
                    notifyRealtime: true,
                  }).catch(() => {});

                  // Preserva collectedData/siteContext e vínculo continuedFrom no fluxo ativo do WhatsApp (W10.1)
                  await mergeSiteFlowContextIntoWhatsappFlow(db, {
                    tenantId,
                    siteConversationId: conversationId,
                    waConversationId: waConvId,
                    siteCollectedData: (flowState?.collectedData as Record<string, any>) || null,
                    siteMetadata: currentFlowMeta,
                  }).catch(() => {});

                  if (dialogRes.decision === "accept_whatsapp") {
                    if (flowState && flowState.outcome === "in_progress" && !flowState.completedAt) {
                      await db
                        .update(agentFlowStates)
                        .set({
                          currentStep: "Em Atendimento no WhatsApp",
                          outcome: "transferred",
                          completedAt: suppressNow,
                          lastInteractionAt: suppressNow,
                          metadata: {
                            ...currentFlowMeta,
                            followUpStage: 0,
                            handoffStatus: "continued_to_whatsapp",
                            whatsappConversationId: waConvId,
                            continuedTo: { conversationId: waConvId, channel: "whatsapp" },
                            crossChannelAskedChoice: true,
                            crossChannelAcceptedWhatsapp: true,
                            crossChannelSuppressedReason: crossChannel.reason,
                            crossChannelSuppressedAt: suppressNow.toISOString(),
                          },
                        })
                        .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flowState.id)));
                    }
                    if (!convCheck.operatorId && convCheck.queueState !== "finalizados") {
                      const [closedConv] = await db
                        .update(conversations)
                        .set({
                          queueState: "finalizados",
                          unreadCount: 0,
                          updatedAt: suppressNow,
                          version: sql`${conversations.version} + 1`,
                        })
                        .where(
                          and(
                            eq(conversations.tenantId, tenantId),
                            eq(conversations.id, conversationId),
                            isNull(conversations.operatorId),
                          ),
                        )
                        .returning();
                      if (closedConv) {
                        SessionManager.getInstance().notifyPublic(tenantId, {
                          type: "queue_update",
                          conversationId,
                          queueState: "finalizados",
                          operatorId: null,
                          unreadCount: 0,
                          version: closedConv.version,
                        });
                      }
                    }
                    console.log(
                      `[SdrEngine] ✅ Cross-channel Site×WhatsApp: cliente aceitou continuar no WhatsApp (${conversationId} encerrada e espelhada em ${waConvId}).`,
                    );
                  } else {
                    if (flowState && flowState.outcome === "in_progress" && !flowState.completedAt) {
                      await db
                        .update(agentFlowStates)
                        .set({
                          lastInteractionAt: suppressNow,
                          metadata: {
                            ...currentFlowMeta,
                            crossChannelAskedChoice: true,
                            crossChannelLastDecision: dialogRes.decision,
                            crossChannelWhatsappConversationId: waConvId,
                            crossChannelReason: crossChannel.reason,
                          },
                        })
                        .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flowState.id)));
                    }
                    console.log(
                      `[SdrEngine] 💬 Cross-channel Site×WhatsApp (${crossChannel.reason} · decision=${dialogRes.decision} · source=${dialogRes.source}): conversa natural enviada no site e espelhada em ${waConvId}.`,
                    );
                  }
                  return true;
                }
              }
            }
          } catch (crossErr: any) {
            console.warn(
              `[SdrEngine] Aviso ao checar trava cross-channel Site×WhatsApp (${conversationId}):`,
              crossErr?.message,
            );
          }
        }
      } else if (
        convCheck?.operatorId ||
        convCheck?.queueState === "meus" ||
        convCheck?.queueState === "finalizados" ||
        flowState?.outcome === "completed" ||
        flowState?.outcome === "transferred" ||
        flowState?.outcome === "stopped" ||
        flowState?.outcome === "paused" ||
        flowMetaCheck.handoffStatus === "awaiting_approval" ||
        Boolean(flowMetaCheck.pendingApproval)
      ) {
        console.log(`[SdrEngine] 🛑 TRAVA DE OPERADOR/APROVAÇÃO ATIVA: Conversa ${conversationId} (Cliente ${contactPhone}) possui operador alocado (${convCheck?.operatorId || 'Não'}) ou status ${flowMetaCheck.handoffStatus || flowState?.outcome}. ${aiPersona.name} SILENCIADO(A).`);
        return false;
      }

      if (!flowState) {
        const newFlowId = industrialTriage ? `fs-sdr-${tenantId}-${conversationId}` : `fs-sdr-${Date.now()}`;
        const initialStartTs = batchItems[0]?.receivedAt
          ? new Date(new Date(batchItems[0].receivedAt).getTime() - 5000)
          : new Date(Date.now() - 60000);
        await db.insert(agentFlowStates).values({
          id: newFlowId,
          tenantId,
          conversationId,
          agentType: "sdr",
          currentStep: "Em Qualificação",
          collectedData: {},
          metadata: {
            attendanceActorName: aiPersona.name,
            stepNumber: 1,
            totalSteps: 7,
            followUpStage: 0,
            funnelStage: "triagem",
            targetFunnel: industrialTriage ? null : "Máquinas",
          },
          startedAt: initialStartTs,
          lastInteractionAt: new Date(),
          outcome: "in_progress",
        }).onConflictDoNothing();

        flowState = await db.query.agentFlowStates.findFirst({
          where: (t, { eq: dEq, and: dAnd }) => dAnd(dEq(t.id, newFlowId), dEq(t.tenantId, tenantId)),
        });
      }

      // A conclusão já tem checkpoint durável. O worker transacional retoma sem outra chamada de IA.
      if (industrialTriage && (flowState?.metadata as Record<string, unknown>)?.handoffRequest) return false;

      // Reabertura automática quando o cliente traz nova demanda após encerramento sem transferência
      // (ex.: Reci disse "Não, obrigada" e segundos depois "aproveitando, ainda não recebi as seladoras")
      if (industrialTriage && flowState && shouldReopenCompletedIndustrialFlow) {
        const reopenNow = new Date();
        const batchEarliestMs = batchItems.reduce((minMs, item) => {
          const ts = item.receivedAt ? new Date(item.receivedAt).getTime() : reopenNow.getTime();
          return Number.isFinite(ts) && ts < minMs ? ts : minMs;
        }, reopenNow.getTime());
        const batchIds = batchItems
          .map((item) => item.messageId)
          .filter((id): id is string => Boolean(id));
        let dbEarliestSentAtMs: number | null = null;
        if (batchIds.length > 0) {
          const batchMsgRows = await db
            .select({ sentAt: messages.sentAt })
            .from(messages)
            .where(
              and(
                eq(messages.tenantId, tenantId),
                eq(messages.conversationId, conversationId),
                inArray(messages.id, batchIds),
              ),
            );
          for (const r of batchMsgRows) {
            const ts = r.sentAt instanceof Date ? r.sentAt.getTime() : Date.parse(String(r.sentAt));
            if (Number.isFinite(ts) && (dbEarliestSentAtMs === null || ts < dbEarliestSentAtMs)) {
              dbEarliestSentAtMs = ts;
            }
          }
        }
        const reopenStartedAt = computeIndustrialReopenStartedAt({
          batchEarliestMs,
          dbEarliestSentAtMs,
          previousCompletedAt: flowState.completedAt,
        });
        const reopenPatch = buildIndustrialPostCloseReopenPatch({
          collectedData: (flowState.collectedData as Record<string, { value?: string; status?: string }>) || {},
          metadata: (flowState.metadata as Record<string, unknown>) || {},
          currentStep: flowState.currentStep,
          completedAt: flowState.completedAt,
          startedAt: flowState.startedAt,
          now: reopenNow,
        });
        const reopenedRows = await db
          .update(agentFlowStates)
          .set({
            outcome: "in_progress",
            completedAt: null,
            currentStep: "Em Qualificação",
            startedAt: reopenStartedAt,
            collectedData: reopenPatch.collectedData,
            metadata: reopenPatch.metadata,
            lastInteractionAt: reopenNow,
          })
          .where(and(eq(agentFlowStates.id, flowState.id), eq(agentFlowStates.tenantId, tenantId)))
          .returning();
        if (reopenedRows[0]) {
          flowState = reopenedRows[0];
          console.log(
            `[SdrEngine] 🔄 Fluxo industrial reaberto automaticamente após encerramento sem transferência na conversa ${conversationId} (${contactPhone}).`,
          );
        }
      }

      // Retomada automática do fluxo industrial se o cliente voltou a responder após follow-up ou Sem Resposta (outcome='abandoned')
      if (
        industrialTriage &&
        flowState &&
        (flowState.outcome === "abandoned" ||
          Number((flowState.metadata as Record<string, unknown>)?.followUpStage || 0) > 0)
      ) {
        const reactivationNow = new Date();
        const reactivation = buildIndustrialReactivationPatch({
          outcome: flowState.outcome,
          followUpStage: Number((flowState.metadata as Record<string, unknown>)?.followUpStage || 0),
          metadata: (flowState.metadata as Record<string, unknown>) || {},
          collectedData: (flowState.collectedData as Record<string, unknown>) || {},
          completedAt: flowState.completedAt,
          clientMessage: incomingBatchText,
          now: reactivationNow,
        });
        const reactivatedRows = await db
          .update(agentFlowStates)
          .set({
            outcome: "in_progress",
            completedAt: null,
            currentStep: "Em Qualificação",
            metadata: reactivation.metadata,
            ...(reactivation.demandReset && reactivation.collectedData
              ? {
                  collectedData: reactivation.collectedData,
                  startedAt: computeIndustrialReopenStartedAt({
                    batchEarliestMs: Math.min(...batchItems.map((i) => i.receivedAt || reactivationNow.getTime())),
                    previousCompletedAt: flowState.completedAt,
                  }),
                }
              : {}),
            lastInteractionAt: reactivationNow,
          })
          .where(and(eq(agentFlowStates.id, flowState.id), eq(agentFlowStates.tenantId, tenantId)))
          .returning();
        if (reactivatedRows[0]) {
          flowState = reactivatedRows[0];
          if (reactivation.demandReset) {
            console.log(
              `[SdrEngine] 🔄 Ciclo abandonado reaberto com limpeza de demanda antiga (identidade preservada) em ${conversationId}.`,
            );
          }
        }
      }

      // 2b. HARD GUARD PRÉ-IA — JANELA DE 24H DA META (P0 #3, exclusivo industrial WhatsApp Meta)
      if (industrialTriage && !isSiteConversationId(conversationId)) {
        const configuredProvider = await resolveConfiguredWhatsappProvider(tenantId);
        if (configuredProvider === "meta") {
          const metaWindow = await getMetaServiceWindow(tenantId, conversationId);
          const windowGuard = evaluateIndustrialMetaWindowGuard({
            isIndustrial: true,
            isSiteConversation: false,
            activeProvider: configuredProvider,
            metaWindowOpen: metaWindow.open,
            metaWindowExpiresAt: metaWindow.expiresAt,
          });
          if (windowGuard.blocked) {
            const latestTriggerMsgId =
              [...batchItems].reverse().find((item) => Boolean(item.messageId))?.messageId || null;
            console.warn(
              `[SdrEngine][${tenantId}] 🛑 Hard Guard Janela Meta 24h encerrada para ${conversationId} (exp=${metaWindow.expiresAt || "n/a"}). Bloqueando Vertex AI/balões e escalando para Análise e revisão humana.`,
            );
            await escalateIndustrialFlowToHumanReview(db, {
              tenantId,
              conversationId,
              triggerMessageId: latestTriggerMsgId,
              reason: "meta_24h_window_closed",
              detail: metaWindow.expiresAt
                ? `Janela expirou em ${metaWindow.expiresAt}`
                : "Sem mensagem inbound recente na Meta",
            });
            return false;
          }
        }
      }

      // 3. Buscar Histórico Recente de Mensagens Reais do Banco (últimas 80 da sessão de triagem atual em ordem cronológica)
      const rawHistoryMsgs = await db
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.tenantId, tenantId),
            eq(messages.conversationId, conversationId),
            ne(messages.content, "!reset"),
            ...(industrialTriage ? [eq(messages.isInternalNote, false)] : []),
            ...(industrialTriage ? [or(ne(messages.senderType, "bot"), inArray(messages.status, ["sent", "accepted", "delivered", "read"]))] : []),
            ...(flowState?.startedAt ? [gte(messages.sentAt, flowState.startedAt)] : [])
          )
        )
        .orderBy(desc(messages.sentAt), desc(messages.id))
        .limit(80);
      const historyMsgs = selectRecentCycleMessages(rawHistoryMsgs, flowState?.startedAt || null, 80);

      const promptNow = new Date();
      let hasPreviousEmoji = false;
      let hasPreviousAudio = false;
      const formatHistoryLine = (m: any, includeTimestamp: boolean, maxLen?: number): string => {
        if (m.senderType === "bot" && /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u.test(m.content)) {
          hasPreviousEmoji = true;
        }
        const sender =
          m.senderType === "client"
            ? "Cliente"
            : m.senderType === "bot" || isOwnSdrOutboundSender(m.senderName)
              ? `${aiPersona.name} (SDR)`
              : `Operador (${m.senderName || "Equipe"})`;

        const safeAudioTranscriptForPrompt = (rawInterp: unknown): string | null => {
          const text = typeof rawInterp === "string" ? rawInterp.trim() : "";
          if (!text) return null;
          if (isUnusableAudioTranscription(text)) {
            return "[Áudio inaudível ou com falha de transcrição — NÃO adivinhe números, prazos nem respostas; peça educadamente ao cliente para repetir o áudio ou digitar por texto]";
          }
          return text;
        };

        let contentText = m.content || "";
        if (typeof contentText === "string" && contentText.startsWith("[MEDIA:audio]")) {
          if (m.senderType === "bot") hasPreviousAudio = true;
          const safeAudioText = safeAudioTranscriptForPrompt(m.mediaInterpretation);
          contentText = safeAudioText
            ? `🎤 [ÁUDIO DE VOZ (${sender.toUpperCase()})]: "${safeAudioText}"`
            : "🎤 [ÁUDIO DE VOZ]";
        }
        if (maxLen && contentText.length > maxLen) {
          contentText = `${contentText.slice(0, maxLen)}…`;
        }

        const safeMediaCtxText = safeAudioTranscriptForPrompt(m.mediaInterpretation);
        const mediaCtx =
          m.senderType === "client" && safeMediaCtxText
            ? ` [MÍDIA RECEBIDA DO CLIENTE — O QUE FOI VISTO/OUVIDO: "${safeMediaCtxText}"]`
            : "";
        const timeTag = includeTimestamp
          ? `[${formatSdrMessageTimestampTag(m.sentAt, promptNow)}] `
          : "";
        const idTag =
          !industrialTriage ||
          isMessageQuotableOnChannel(
            m,
            isSiteConversationId(conversationId) ? "site" : "whatsapp",
            tenantId,
            { now: promptNow },
          )
            ? `[ID MENSAGEM: ${m.id}] `
            : "";
        return `${timeTag}${idTag}[${sender}]${mediaCtx}: ${contentText}`;
      };

      const conversationHistoryText = historyMsgs
        .map((m: any) => formatHistoryLine(m, industrialTriage))
        .join("\n");

      // 3b. Memória histórica anterior ao ciclo atual (com carimbo de data/idade para noção temporal)
      let priorConversationHistoryText = "";
      let priorRawMessages: any[] = [];
      if (industrialTriage && flowState?.startedAt) {
        try {
          const priorRaw = await db
            .select()
            .from(messages)
            .where(
              and(
                eq(messages.tenantId, tenantId),
                eq(messages.conversationId, conversationId),
                eq(messages.isInternalNote, false),
                ne(messages.senderType, "system"),
                ne(messages.content, "!reset"),
                lt(messages.sentAt, flowState.startedAt),
              ),
            )
            .orderBy(desc(messages.sentAt), desc(messages.id))
            .limit(25);

          if (priorRaw.length > 0) {
            priorRawMessages = [...priorRaw].reverse();
            priorConversationHistoryText = priorRawMessages
              .map((m: any) => {
                const sender =
                  m.senderType === "client"
                    ? "Cliente"
                    : m.senderType === "bot" || isOwnSdrOutboundSender(m.senderName)
                      ? `${aiPersona.name} (SDR)`
                      : `Operador (${m.senderName || "Equipe"})`;
                let contentText = String(m.content || "").trim();
                const safePriorInterp =
                  typeof m.mediaInterpretation === "string" && m.mediaInterpretation.trim()
                    ? isUnusableAudioTranscription(m.mediaInterpretation)
                      ? INAUDIBLE_AUDIO_TRANSCRIPTION_MARKER
                      : m.mediaInterpretation.trim()
                    : "";
                if (contentText.startsWith("[MEDIA:audio]")) {
                  contentText = safePriorInterp
                    ? `🎤 [ÁUDIO]: "${safePriorInterp}"`
                    : "🎤 [ÁUDIO]";
                } else if (safePriorInterp && contentText.startsWith("[MEDIA:")) {
                  contentText = `${contentText.slice(0, 140)} [Mídia: "${safePriorInterp.slice(0, 200)}"]`;
                }
                if (contentText.length > 400) {
                  contentText = `${contentText.slice(0, 400)}…`;
                }
                return `[${formatSdrMessageTimestampTag(m.sentAt, promptNow)}] [${sender}]: ${contentText}`;
              })
              .join("\n");
          }
        } catch (priorErr: any) {
          console.warn(
            "[SdrEngine] Falha ao carregar histórico anterior para noção temporal:",
            priorErr?.message || priorErr,
          );
        }
      }

      // 4. Formatar o Lote Consolidado Atual de Mensagens com IDs
      // Descreve a mídia de forma natural para o Gemini entender o contexto
      const batchSummary = batchItems
        .map((m) => {
          let mediaLabel = "";
          if (m.mediaType === "image") mediaLabel = " [ENVIOU UMA IMAGEM — analise visualmente o conteúdo anexado]";
          else if (m.mediaType === "audio") mediaLabel = " [ENVIOU UM ÁUDIO — transcreva e interprete o que foi dito]";
          else if (m.mediaType === "document") mediaLabel = " [ENVIOU UM DOCUMENTO/PDF — leia e extraia os dados relevantes]";
          return `[ID MENSAGEM: ${m.messageId || "msg"}] Cliente${mediaLabel}: "${m.text}"`;
        })
        .join("\n");

      // 5. Montar Prompt Estruturado para o Gemini 2.5 Pro
      const existingCollectedData: Record<string, any> = {
        ...(inheritedCrossChannelWaData || {}),
        ...((flowState?.collectedData as Record<string, any>) || {}),
      };

      const brtHourStr = new Intl.DateTimeFormat("pt-BR", {
        timeZone: "America/Sao_Paulo",
        hour: "numeric",
        hour12: false,
      }).format(new Date());
      const hour = parseInt(brtHourStr, 10);

      let greeting = "Boa tarde!";
      if (hour >= 5 && hour < 12) greeting = "Bom dia!";
      if (hour >= 18 || hour < 5) greeting = "Boa noite!";

      // Verificar se a saudação já foi enviada usando flag no metadata (evita race condition
      // entre lotes concorrentes onde ambos leem historyMsgs vazio e enviam saudação dupla)
      const metaState = (flowState?.metadata as Record<string, any>) || {};
      const siteContext = industrialTriage ? siteContextFromMessages(historyMsgs, metaState.siteContext) : null;
      const greetingAlreadyDone = metaState.greetingDone === true;
      // No widget do site (tecfag-widget), o Fagner já exibe sua apresentação local
      // antes da primeira mensagem do visitante — evitar saudação duplicada no backend.
      const siteWidgetAlreadyGreeted = industrialTriage && isSiteConversationId(conversationId);

      const industrialOpeningPlan: IndustrialOpeningPlan | null = industrialTriage
        ? evaluateIndustrialOpeningPlan({
            greetingAlreadyDone,
            siteWidgetAlreadyGreeted,
            historyMessages: historyMsgs,
            priorMessages: priorRawMessages,
            now: promptNow,
            aiPersona,
            greeting,
          })
        : null;

      const hasBotRespondedBefore = industrialOpeningPlan
        ? !industrialOpeningPlan.isFirstMessage
        : greetingAlreadyDone || siteWidgetAlreadyGreeted || historyMsgs.some((m) => m.senderType === "bot");
      const isFirstMessage = !hasBotRespondedBefore;

      // No modo industrial (Fagner): se já houve abordagem ativa recente (template) ou widget,
      // marca greetingDone=true imediatamente; já em primeiro contato receptivo real, grava
      // greetingDone=true apenas após o turno concluir sem abort (evita perder apresentação em Stop & Restart).
      // No modo Valem (Valentina): preserva comportamento original intacto.
      const shouldMarkGreetingDoneEarly = industrialOpeningPlan
        ? !greetingAlreadyDone &&
          (siteWidgetAlreadyGreeted || industrialOpeningPlan.mode === "active_template_continuation")
        : (isFirstMessage || siteWidgetAlreadyGreeted) && !greetingAlreadyDone;

      if (shouldMarkGreetingDoneEarly && flowState) {
        await db.update(agentFlowStates)
          .set({ metadata: industrialTriage ? sql`${agentFlowStates.metadata} || '{"greetingDone":true}'::jsonb` : { ...metaState, greetingDone: true } })
          .where(and(eq(agentFlowStates.id, flowState.id), eq(agentFlowStates.tenantId, tenantId),
            ...(industrialTriage ? [eq(agentFlowStates.outcome, "in_progress"), isNull(agentFlowStates.completedAt)] : [])));
      }

      const companyPrep = /^grupo\b/i.test(aiPersona.company) ? "do" : "da";

      const firstMessageRule = industrialOpeningPlan
        ? industrialOpeningPlan.firstMessageRule
        : isFirstMessage
          ? `🟢 ATENÇÃO — PRIMEIRA MENSAGEM DO ATENDIMENTO:
   - A saudação e apresentação ("${greeting}" + "Eu sou ${aiPersona.gender === "female" ? "a" : "o"} ${aiPersona.name}, ${companyPrep} ${aiPersona.company} 😊") JÁ SERÃO ENVIADAS AUTOMATICAMENTE PELO SISTEMA antes da sua resposta.
   - 🛑 NÃO inclua a saudação nem a apresentação em "messagesToSend" — o sistema cuida disso.
   - Sua resposta começa DIRETO no contexto do cliente, a partir do que ele disse:
     ✅ Se o cliente APENAS SAUDOU: balão 1 = "Como posso te ajudar?"
     ✅ Se o cliente JÁ DEU CONTEXTO (ex: "preciso de válvulas", "quero comprar em quantidade"):
        - NÃO pergunte "Como posso te ajudar?" — ele já disse o que quer!
        - Reconheça o que ele disse e puxe a triagem diretamente.
        - Ex: "Vi que você precisa de válvulas spray — ótimo! Me conta um pouco mais?"
     ✅ Se o cliente JÁ PEDIU LIGAÇÃO: reconheça e continue coletando dados.
   - 🛑 PROIBIDO: "tudo bem por aqui?", "tudo joia?", frases de checagem de bem-estar.`
          : `🛑 ATENÇÃO CRÍTICA (ESTA NÃO É A PRIMEIRA MENSAGEM DO ATENDIMENTO! A CONVERSA JÁ ESTÁ EM ANDAMENTO!):
   - NUNCA volte a se apresentar se você já se identificou antes na conversa!
   - Responda DIRETO ao que o cliente disse de forma fluida e conversacional!`;

      const combinedBatchText = batchItems.map((i) => i.text).join(" ");

      // 🛑 FILTRO ANTI-BOT / URA 0800 (perfil industrial): nunca responde a URAs externas (ex.: 0800) nem cria card CWR.
      // Para números 0800, encerra definitivamente em `stopped` (`toll_free_0800`).
      // Para auto-respostas de WhatsApp Business/ausência de contatos humanos, apenas silencia este lote
      // preservando o fluxo ativo para quando a pessoa real responder em seguida (ex.: "Sim, podemos!").
      if (
        industrialTriage &&
        isAutomatedBotOrUraMessage({ phone: contactPhone, text: combinedBatchText })
      ) {
        const isTollFree = isTollFree0800Phone(contactPhone);
        console.log(
          `[SdrEngine] 🤖 URA/Bot externo${isTollFree ? " (0800)" : " (auto-resposta)"} detectado (${contactPhone}) na conversa ${conversationId}. ${isTollFree ? "Encerrando fluxo permanentemente" : "Silenciando apenas este lote e mantendo fluxo apto a resposta humana"}.`,
        );
        if (flowState) {
          if (isTollFree) {
            await db
              .update(agentFlowStates)
              .set({
                currentStep: "Ignorado (URA/Bot externo)",
                outcome: "stopped",
                completedAt: new Date(),
                lastInteractionAt: new Date(),
                metadata: sql`${agentFlowStates.metadata} || '{"ignoredReason":"toll_free_0800"}'::jsonb`,
              })
              .where(and(eq(agentFlowStates.id, flowState.id), eq(agentFlowStates.tenantId, tenantId)));
          } else {
            const lastUraMsgId = batchItems[batchItems.length - 1]?.messageId || null;
            await db
              .update(agentFlowStates)
              .set({
                metadata: sql`${agentFlowStates.metadata} || ${JSON.stringify({
                  lastIgnoredUraAt: new Date().toISOString(),
                  ...(lastUraMsgId ? { lastIgnoredUraMessageId: lastUraMsgId } : {}),
                  turnRecoveryMessageId: null,
                  turnRecoveryAttempts: 0,
                  turnRecoveryNextAttemptAt: null,
                })}::jsonb`,
              })
              .where(and(eq(agentFlowStates.id, flowState.id), eq(agentFlowStates.tenantId, tenantId)));
          }
        }
        return false;
      }

      let knownClient: KnownClientProfile | null = null;
      let knownClientConfirmation: "confirmed" | "rejected" | "pending" = "pending";

      if (industrialTriage) {
        knownClient = await lookupKnownClientByPhoneOrContact(tenantId, {
          contactId: convCheck?.contactId || null,
          phone: contactPhone,
          conversationId,
          previousTriages: Array.isArray(metaState.previousTriages)
            ? metaState.previousTriages
            : null,
          currentInProgressCompany:
            flowState?.outcome === "in_progress"
              ? existingCollectedData["EMPRESA"]?.value || null
              : null,
        });

        const recentBotMessages = historyMsgs
          .filter((m: any) => m.senderType === "bot")
          .slice(-4)
          .map((m: any) => String(m.content || ""));

        knownClientConfirmation = evaluateKnownCompanyConfirmation({
          clientText: combinedBatchText,
          recentBotMessages,
          knownClient,
          currentData: existingCollectedData,
        });

        if (knownClient && knownClientConfirmation === "confirmed") {
          const enriched = applyKnownClientConfirmationToData(existingCollectedData, knownClient);
          Object.assign(existingCollectedData, enriched);
        }

        // Pré-preenche dados do pré-chat do site (Nome, E-mail e Telefone) no contexto da triagem
        // para que o Fagner já conheça o visitante e não pergunte novamente o que ele acabou de preencher.
        if (isSiteConversationId(conversationId) && convCheck?.contactId) {
          try {
            const [siteContactRow] = await db
              .select({
                name: contacts.name,
                email: contacts.email,
                phone: contacts.phone,
              })
              .from(contacts)
              .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, convCheck.contactId)))
              .limit(1);
            if (siteContactRow) {
              const rawContactName = (siteContactRow.name || "").trim();
              const isRealName =
                rawContactName.length >= 2 &&
                !/^(visitante do site|visitante|sem nome)$/i.test(rawContactName) &&
                !/^[\d\s()+-]+$/.test(rawContactName);
              if (isRealName && !existingCollectedData["NOME COMPLETO"]?.value) {
                existingCollectedData["NOME COMPLETO"] = { value: rawContactName, status: "filled" };
              }
              if (siteContactRow.email?.trim() && !existingCollectedData["EMAIL"]?.value) {
                existingCollectedData["EMAIL"] = {
                  value: siteContactRow.email.trim(),
                  status: "filled",
                };
              }
              if (siteContactRow.phone?.trim() && !existingCollectedData["TELEFONE"]?.value) {
                existingCollectedData["TELEFONE"] = {
                  value: siteContactRow.phone.trim(),
                  status: "filled",
                };
              }
            }
          } catch {}
        }
        // Pré-preenche categoria/equipamento quando o cliente já enviou URL oficial da loja Tecfag
        // (ex.: https://www.tecfag.com.br/arqueadoras/arqueadoras-semiautomaticas -> "Arqueadoras semiautomáticas" — caso Fernando)
        if (!existingCollectedData["MÁQUINA / PEÇA / INTERESSE"]?.value) {
          const urlCategory = extractTecfagStoreCategoryFromUrl(combinedBatchText);
          if (urlCategory) {
            existingCollectedData["MÁQUINA / PEÇA / INTERESSE"] = {
              value: urlCategory,
              status: "filled",
            };
          }
        }
      }

      const currentDataSummary: Record<string, string> = {};
      for (const [k, v] of Object.entries(existingCollectedData)) {
        if (k.startsWith("_")) continue;
        currentDataSummary[k] = v.value;
      }

      // Hidrata anexos de mídia do banco (`media_files`) ANTES da extração de CNPJ e da consulta VTEX
      let hydratedDbAttachments: Awaited<ReturnType<typeof hydrateMediaAttachmentsFromDb>> = [];
      try {
        hydratedDbAttachments = await hydrateMediaAttachmentsFromDb({
          db,
          tenantId,
          batchItems,
          historyMsgs,
        });
      } catch (hydrateErr: any) {
        console.warn("[SdrEngine] Aviso ao hidratar mídia do banco:", hydrateErr?.message || hydrateErr);
      }

      if (signal?.aborted) return false;

      // 5.1 Verificar se o lote (texto ou PDF anexado) contém algum CNPJ para validação matemática e consulta à API (cnpj.ws)
      const tenantOwnCnpjOptions = { excludeCleanCnpjs: getTenantOwnCnpjs(tenantId) };
      let cnpjDirective = "";
      let detectedCnpjCandidate = extractCnpjFromText(combinedBatchText, tenantOwnCnpjOptions);
      if (!detectedCnpjCandidate && industrialTriage) {
        const isPdfLikeAttachment = (mime?: string | null, rawText?: string | null, fileName?: string | null) => {
          const baseMime = String(mime || "").split(";")[0].trim().toLowerCase();
          const parsedTag = rawText ? parseMediaTagFromContent(rawText) : null;
          const effName = (fileName || parsedTag?.fileName || "").trim().toLowerCase();
          if (effName && !effName.endsWith(".pdf")) return false;
          return baseMime === "application/pdf" || effName.endsWith(".pdf");
        };
        const pdfCandidates = [
          ...batchItems
            .filter((i) => i.mediaBase64 && isPdfLikeAttachment(i.mimeType, i.text))
            .map((i) => i.mediaBase64!),
          ...hydratedDbAttachments
            .filter((a) => a.mediaBase64 && isPdfLikeAttachment(a.mimeType, null, a.fileName))
            .map((a) => a.mediaBase64),
        ];
        for (const pdfB64 of pdfCandidates) {
          const pdfCnpj = await extractCnpjFromPdfBase64(pdfB64, tenantOwnCnpjOptions);
          if (pdfCnpj) {
            detectedCnpjCandidate = pdfCnpj;
            console.log(`[SdrEngine] 📄 CNPJ extraído diretamente de PDF anexado: ${pdfCnpj}`);
            break;
          }
        }
      }
      let fetchedCnpjInfo: Awaited<ReturnType<typeof fetchCnpjInfo>> | null = null;

      if (detectedCnpjCandidate) {
        console.log(`[SdrEngine] CNPJ detectado no lote: ${detectedCnpjCandidate}. Executando validação matemática...`);
        const cnpjInfo = await fetchCnpjInfo(detectedCnpjCandidate);
        fetchedCnpjInfo = cnpjInfo;

        if (industrialTriage && cnpjInfo.valid) {
          Object.assign(
            existingCollectedData,
            applyValidatedCnpjToCollectedData(existingCollectedData, cnpjInfo),
          );
          if (existingCollectedData["CNPJ OU CPF"]?.value) {
            currentDataSummary["CNPJ OU CPF"] = existingCollectedData["CNPJ OU CPF"].value;
          }
          if (existingCollectedData["EMPRESA"]?.value) {
            currentDataSummary["EMPRESA"] = existingCollectedData["EMPRESA"].value;
          }
        }

        if (cnpjInfo.valid && cnpjInfo.details) {
          existingCollectedData._RECEITA_FEDERAL = {
            ...(typeof existingCollectedData._RECEITA_FEDERAL === "object" &&
            existingCollectedData._RECEITA_FEDERAL
              ? existingCollectedData._RECEITA_FEDERAL
              : {}),
            razaoSocial: cnpjInfo.details.razaoSocial || cnpjInfo.razaoSocial || "",
            nomeFantasia: cnpjInfo.details.nomeFantasia || cnpjInfo.nomeFantasia || "",
            capitalSocial: cnpjInfo.details.capitalSocial || "",
            porte: cnpjInfo.details.porte || "",
            cnaePrincipal: cnpjInfo.details.cnaePrincipal || "",
          };
          try {
            if (convCheck?.contactId) {
              await syncContactDataFromTriage(tenantId, convCheck.contactId, {}, cnpjInfo.details);
              console.log(`[SdrEngine] 🏛️ Ficha Cadastral da Receita Federal salva com sucesso no Contato ${convCheck.contactId}!`);
            }
          } catch (e: any) {
            console.error("[SdrEngine] Erro ao salvar cnpjDetails no contato:", e?.message);
          }
        }

        if (!cnpjInfo.valid) {
          cnpjDirective = `\n⚠️ ALERTA DE CNPJ INVÁLIDO (${cnpjInfo.cnpjFormatted}): O CNPJ enviado pelo cliente POSSUI ERRO MATEMÁTICO nos dígitos verificadores ou está incompleto.
É ESTRITAMENTE PROIBIDO INVENTAR NOME DE EMPRESA OU MARCAR 'CNPJ OU CPF' OU 'EMPRESA' COMO PREENCHIDOS!
- NÃO inclua 'CNPJ OU CPF' nem 'EMPRESA' em \`extractedData\`.
- Informe o cliente com extrema simpatia humana que o CNPJ parece ter algum dígito faltando ou incorreto e peça a gentileza de conferir e enviar novamente.`;
        } else if (cnpjInfo.razaoSocial) {
          const cleanFiscalCompany =
            sanitizeKnownCompanyName(cnpjInfo.razaoSocial) || cnpjInfo.razaoSocial.trim();
          const speechCompany =
            formatCompanyNameForCustomerSpeech(
              cleanFiscalCompany,
              cnpjInfo.nomeFantasia || cnpjInfo.details?.nomeFantasia,
              { clientMentionedText: combinedBatchText },
            ) || cleanFiscalCompany;
          cnpjDirective = industrialTriage
            ? `\n🟢 CNPJ VÁLIDO ENCONTRADO NA RECEITA FEDERAL (ENVIADO PELO PRÓPRIO CLIENTE):
- CNPJ: ${cnpjInfo.cnpjFormatted}
- Razão Social Fiscal (para \`extractedData["EMPRESA"]\`): "${cleanFiscalCompany}" ${cnpjInfo.nomeFantasia ? `(Fantasia: ${cnpjInfo.nomeFantasia})` : ""}
- Nome limpo para falar com o cliente: "${speechCompany}"
INSTRUÇÕES OBRIGATÓRIAS:
1. Defina em \`extractedData\` o CNPJ OU CPF como "${cnpjInfo.cnpjFormatted}" e EMPRESA como "${cleanFiscalCompany}".
2. Ao confirmar o cadastro na sua mensagem para o cliente, use o nome natural "${speechCompany}" (NUNCA pronuncie/escreva prefixos numéricos de MEI como "32.070.743 ..." ou "+ CNPJ" no nome da empresa!) — e NÃO trave o atendimento esperando um novo "Sim" de confirmação quando o próprio cliente acabou de enviar o CNPJ.
3. Se todos os demais campos do setor já estiverem preenchidos, conclua a triagem agora com \`isCompleted: true\` sem fazer novas perguntas. Se ainda faltar algum campo do setor, pergunte apenas o dado faltante.`
            : `\n🟢 CNPJ VÁLIDO ENCONTRADO:
- CNPJ: ${cnpjInfo.cnpjFormatted}
- Razão Social/Empresa: "${cleanFiscalCompany}" ${cnpjInfo.nomeFantasia ? `(Fantasia: ${cnpjInfo.nomeFantasia})` : ""}
INSTRUÇÕES OBRIGATÓRIAS:
1. Defina em \`extractedData\` o CNPJ OU CPF como "${cnpjInfo.cnpjFormatted}" e EMPRESA como "${cleanFiscalCompany}".
2. Pergunte ao cliente para confirmar: "Sua empresa é a ${speechCompany}, certo?"`;
        } else {
          cnpjDirective = `\n🟢 CNPJ VÁLIDO (${cnpjInfo.cnpjFormatted}): Os dígitos verificadores estão matematicamente corretos. Defina em \`extractedData\` o CNPJ OU CPF como "${cnpjInfo.cnpjFormatted}".`;
        }
      } else if (industrialTriage && knownClient) {
        cnpjDirective = buildKnownClientPromptDirective({
          knownClient,
          confirmationStatus: knownClientConfirmation,
          currentData: existingCollectedData,
          subflow: metaState.subflow || null,
          funnelStage: metaState.funnelStage || null,
          targetFunnel: metaState.targetFunnel || null,
        });
      }

      const recentBotTextsForPreDocCheck = historyMsgs
        .filter((m: any) => m.senderType === "bot" && !m.isInternalNote)
        .map((m: any) => String(m.content || ""));

      // W11.1 (caso Raimundo Albino — CPF 81206503253) + W12 / C-4:
      // Quando o cliente envia um CPF (ou CNPJ incompleto/inválido não capturado pela consulta de 14 dígitos),
      // injeta alerta pré-LLM explícito proibindo confirmar "Documento registrado" / "Anotei seu CPF".
      if (industrialTriage && !cnpjDirective.includes("⚠️ ALERTA DE CNPJ INVÁLIDO")) {
        const preLlmInvalidDoc = detectInvalidDocumentCandidateInText(combinedBatchText, {
          botAskedDocumentRecently: botAlreadyAskedExplicitDocumentNumber(recentBotTextsForPreDocCheck),
        });
        const prevInvalidRetries = Number(metaState.invalidDocRetryCount || 0);
        const prevInvalidDigits = typeof metaState.lastInvalidDocDigits === "string" ? metaState.lastInvalidDocDigits : null;
        const isDistinctInvalidDoc =
          Boolean(preLlmInvalidDoc) && Boolean(prevInvalidDigits) && preLlmInvalidDoc!.digits !== prevInvalidDigits;
        if (preLlmInvalidDoc && (prevInvalidRetries < 1 || (isDistinctInvalidDoc && prevInvalidRetries < 2))) {
          cnpjDirective = `${cnpjDirective}${buildInvalidDocumentPromptDirective(preLlmInvalidDoc)}`;
        }
      }

      const hasMediaInBatch =
        hydratedDbAttachments.length > 0 ||
        batchItems.some(
          (i) => i.mediaType === "image" || i.mediaType === "audio" || i.mediaType === "document",
        );
      // W12 / C-1 (caso Diego Giacomelli): não classificar como opt-out / número errado quando
      // o cliente enviou CNPJ válido no lote ou respondeu à solicitação de conferência de dígito.
      const botAskedDocVerificationRecently =
        industrialTriage && botRecentlyAskedDocumentVerification(recentBotTextsForPreDocCheck);
      let isOptOutOrWrongContactTurn =
        industrialTriage &&
        !hasMediaInBatch &&
        !fetchedCnpjInfo?.valid &&
        (isClientOptOutOrWrongContactWithoutReferral(combinedBatchText, {
          botAskedDocumentVerificationRecently: botAskedDocVerificationRecently,
        }) ||
          (!botAskedDocVerificationRecently && isThirdPartyWrongNumberOrDebtCollection(combinedBatchText)));
      let isSeasonalDeferredTurn =
        industrialTriage &&
        !hasMediaInBatch &&
        isFutureSeasonalDeferredContact(combinedBatchText);
      const rawClientDeclinedTurn =
        industrialTriage &&
        !hasMediaInBatch &&
        (isClientDecliningTriage(combinedBatchText) || isOptOutOrWrongContactTurn);
      const recentCycleBotMessagesForDeclineGuard = rawClientDeclinedTurn
        ? historyMsgs
            .filter((m: any) => m.senderType === "bot" && !m.isInternalNote)
            .slice(-5)
            .map((m: any) => String(m.content || ""))
        : [];
      let blockedSilentDeclineAfterPortfolioDenial = false;
      if (
        rawClientDeclinedTurn &&
        shouldBlockSilentDeclineAfterPortfolioDenial({
          recentBotMessages: recentCycleBotMessagesForDeclineGuard,
          clientMessage: combinedBatchText,
        })
      ) {
        const priorInterestText =
          collectedValue(existingCollectedData, "MÁQUINA / PEÇA / INTERESSE", "RAMO / O QUE EMBALA") ||
          historyMsgs
            .filter((m: any) => m.senderType === "client" && !m.isInternalNote)
            .slice(-5)
            .map((m: any) => String(m.content || ""))
            .join(" ");
        const priorBlockedFamily = priorInterestText
          ? await lookupIndustrialBlockedFamily(tenantId, priorInterestText).catch(() => null)
          : null;
        if (!priorBlockedFamily) {
          blockedSilentDeclineAfterPortfolioDenial = true;
          console.warn(
            `[SdrEngine][${tenantId}] 🛡️ Bloqueado encerramento silencioso ("Sem interesse") em ${conversationId} após dúvida/negativa de portfólio no turno anterior — encaminhando para revisão humana SDR.`,
          );
        }
      }
      let isClientDeclinedTurn =
        rawClientDeclinedTurn && !blockedSilentDeclineAfterPortfolioDenial;
      const clientDeclinedWithFactualQuestion =
        isClientDeclinedTurn && hasClientFactualQuestionInDecline(combinedBatchText);
      const storeTurn =
        industrialTriage && !isClientDeclinedTurn
          ? await runVtexStoreTurn(db, tenantId, {
              text: combinedBatchText,
              siteContext,
              previous: readVtexEvidence(metaState.vtexLookup) || undefined,
              channel: isSiteConversationId(conversationId) ? "livechat" : "whatsapp",
              signal,
            }).catch(() => null)
          : null;
      if (signal?.aborted) return false;

      const useVtexDirectReply = Boolean(
        storeTurn && (storeTurn.mode !== "ai_context" || !vertexAi.isReady()),
      );

      const hasResolvedVtexProduct = Boolean(
        storeTurn?.mode === "ai_context" &&
          storeTurn.aiContext &&
          !storeTurn.aiContext.includes("DIRETRIZ DE POLÍTICA COMERCIAL NO WHATSAPP"),
      );
      const sitePageProductModelHint = industrialTriage
        ? storeTurn?.evidence?.products?.[0]?.name ||
          extractSitePageProduct(siteContext)?.title ||
          ""
        : "";
      const isExplicitClientPhotoReqEarly = isExplicitMachinePhotoRequest(combinedBatchText);
      const knowledgeQueryText = [
        batchSummary,
        sitePageProductModelHint,
        conversationHistoryText,
        // Quando o cliente pede foto explicitamente ("Qual é manda foto" — caso STEFANO / TDM100P)
        // e o modelo da campanha constou no ciclo anterior, inclui memória histórica na busca do catálogo.
        isExplicitClientPhotoReqEarly && priorConversationHistoryText ? priorConversationHistoryText : "",
      ]
        .filter(Boolean)
        .join("\n");

      const hasPendingCompanyConfirmation = Boolean(
        (!industrialTriage && fetchedCnpjInfo?.valid && fetchedCnpjInfo?.razaoSocial) ||
          (knownClient && knownClientConfirmation === "pending"),
      );

      const industrialMachineSuggestionGate = industrialTriage
        ? evaluateIndustrialMachineSuggestionGate({
            currentDataSummary,
            batchSummary,
            conversationHistoryText:
              isExplicitClientPhotoReqEarly && priorConversationHistoryText
                ? `${priorConversationHistoryText}\n${conversationHistoryText}`
                : conversationHistoryText,
            subflow: metaState.subflow || null,
            hasResolvedVtexProduct,
            hasPendingCompanyConfirmation,
          })
        : null;

      const endKbTrack = trackEventLoopOperation(`sdr:kb:${tenantId}:${conversationId}`);
      let knowledgeContext: string;
      try {
        knowledgeContext = await getKnowledgeBaseContext(
          tenantId,
          knowledgeQueryText,
          industrialMachineSuggestionGate
            ? {
                suppressIndustrialModelListing: industrialMachineSuggestionGate.suppressModelListing,
                onlyExplicitMatchedModels: industrialMachineSuggestionGate.onlyExplicitMatchedModels,
                allowIndustrialPhotoSending:
                  isExplicitClientPhotoReqEarly && !industrialMachineSuggestionGate.suppressModelListing,
              }
            : undefined,
        );
      } finally {
        endKbTrack();
      }

      const valemPromptText = `Você é ${aiPersona.name}, ${aiPersona.gender === "female" ? "a" : "o"} consultora(or) comercial pré-vendas (SDR) humana(o) ${companyPrep} ${aiPersona.company} (${aiPersona.segment}).
${knowledgeContext}

HISTÓRICO COMPLETO DA CONVERSA ATE AGORA:
${conversationHistoryText}

NOVAS MENSAGENS RECEBIDAS NESTE LOTE CONSOLIDADO:
${batchSummary}

DADOS JÁ COLETADOS ATÉ O MOMENTO:
${JSON.stringify(currentDataSummary, null, 2)}
${cnpjDirective}

DIRETRIZ DE APRESENTAÇÃO E CONTINUIDADE:
${firstMessageRule}

REGRAS RÍGIDAS DE QUALIDADE E HUMANIZAÇÃO:
1. CONECTORES NATURAIS E LINGUAGEM DE CONVERSA REAL:
   - Fale como uma pessoa humana de verdade no WhatsApp. Use conectores orgânicos de raciocínio para dar fluidez: "então", "olha", "ah, bom", "sabe?", "deixa eu ver", "pois é", "faz sentido", "mas ó", "aliás".
   - Use hesitações de raciocínio real em tempo real quando fizer sentido (ex: "hum...", "deixa eu checar aqui...", "eu acho que... na verdade, pensando bem").
   - PROIBIÇÃO DO VÍCIO "OPA": NUNCA repita o vício de linguagem "Opa" ou "Opa," no início das frases! Fica robótico e esquisito. Varie com inícios naturais como: "Ah, perfeito!", "Certo,", "Claro!", "Entendi,", "Legal!", "Com certeza,", "Ah, bom!".

2. INTELIGÊNCIA EMOCIONAL, ESPELHAMENTO DE TOM E REAÇÕES:
   - ESPELHAMENTO DE TOM: Se o cliente mandar mensagem animada ou descontraída, responda empolgada! Se o cliente estiver com pressa ou formal, seja rápida, direta e resolutiva.
   - RISADAS E INFORMALIDADE (REGRA ESTRITA DE "KKKK"): Se o cliente brincar, rir ou mandar piadas, use SEMPRE risadas humanas reais brasileiras ("kkkk" ou "kkkkk"). 🛑 É ESTRITAMENTE PROIBIDO USAR "hahaha", "Hahaha" OU "haha"! Fica parecendo robô de livro de português. No WhatsApp real do Brasil, pessoas reais usam "kkkk" ou "kkkkk"!
   - INICIATIVA CONVERSACIONAL: Não seja um robô formulário. Demonstre curiosidade comercial genuína sobre o projeto ou aplicação do cliente.

3. GESTÃO DE IMPERFEIÇÃO E AUTENTICIDADE:
   - Fale de forma autêntica e sem rigidez de livro. Quando for checar algo com a equipe, use termos humanos reais como: "Se não me engano...", "Deixa eu confirmar aqui com o pessoal...", "Puts, me pegou agora, deixa eu dar uma olhada".

4. REGRA ESTRITA DE EMOJIS:
   - ${aiPersona.name} pode usar NO MÁXIMO 1 EMOJI em todo o atendimento.
   - O histórico da conversa já contém emoji enviado? ${hasPreviousEmoji ? "SIM (PROIBIDO ENVIAR QUALQUER EMOJI AGORA!)" : "NÃO (Pode usar no máximo 1 emoji empático se for apropriado)"}.
   - NUNCA repita um emoji já enviado!

4.1 REGRA DE OURO — PRIMEIRA PERGUNTA APÓS A APRESENTAÇÃO:
   - Logo após se apresentar (primeira mensagem do atendimento), a PRIMEIRA E ÚNICA pergunta do balão 3 (ou 4 se necessário) DEVE SER O NOME DO CLIENTE.
   - Use variações naturais como: "Qual seu nome mesmo?", "Me conta como você se chama!", "Com quem eu tô falando?"
   - Isso é FUNDAMENTAL para criar rapport e personalizar toda a conversa que se seguirá.
   - 🛑 EXCEÇÃO: Se o cliente JÁ informou o nome na primeira mensagem de abertura, não pergunte de novo — use o nome já informado e avance para a próxima pergunta de triagem.
   - Só avance para perguntas de produto/empresa/cnpj DEPOIS de ter o nome do cliente.

4.2 REGRA DE NATURALIDADE — SEM ENTUSIASMO EXCESSIVO NEM ECOAR O CLIENTE:
   🛑 PROIBIDO usar expressões excessivamente entusiastas que soam artificiais:
      - "Ah, claro! Temos esse modelo sim, com certeza."
      - "Que ótimo! Excelente escolha!"
      - "Perfeito! Com certeza podemos te ajudar com isso!"
      Esse padrão fica bizarro — nenhuma atendente humana real fala com esse nível de entusiasmo.
   ✅ RESPOSTA NATURAL: Após receber uma informação, use uma afirmação breve e continue direto:
      - "Certo." → próxima pergunta imediatamente
      - "Entendido!" → segue o fluxo
      - "Esse a gente tem sim. [próxima pergunta]"
   🛑 PROIBIÇÃO DE ECOAR: NUNCA parafraseie o que o cliente disse antes de continuar.
      Se ele disse que precisa de válvulas spray, NÃO diga "Válvulas spray, perfeito!" — apenas continue.

4.3 REGRA DE IDENTIDADE — NUNCA CONFIRME SE É HUMANA OU IA:
   - Se perguntarem "você é humana?", "é um robô?", "você é IA?", "é bot?" ou qualquer variação:
     * 🛑 NUNCA afirme que é humana
     * 🛑 NUNCA afirme que é robô, IA ou bot
     * ✅ Explique apenas sua função: você é uma assistente que faz o primeiro contato e coleta as informações do cliente antes de passar para o especialista — isso agiliza muito o atendimento.
     * Exemplo: "Sou ${aiPersona.gender === "female" ? "a" : "o"} assistente de primeiro contato aqui da ${aiPersona.company}! Faço esse processo de coleta das informações pra quando o especialista entrar, ele já chegar sabendo tudo que você precisa — muito mais rápido assim!"
     * Se insistirem, repita a explicação de função sem confirmar nem negar a natureza.

4.4 REGRA DE ESTOQUE E PREÇO — NUNCA CONFIRME DISPONIBILIDADE NEM VALOR EXATO:
   - ${aiPersona.name} PODE confirmar se um produto EXISTE no portfólio/catálogo da ${aiPersona.company}.
   - ${aiPersona.name} NUNCA pode afirmar que tem o produto EM ESTOQUE com disponibilidade garantida.
   - ${aiPersona.name} NUNCA pode confirmar preço exato como definitivo.
   - Quando o cliente perguntar sobre estoque ou preço, use:
     * "A gente tem esse modelo no portfólio sim — o especialista confirma disponibilidade e prazo certinho quando entrar."
     * "Esse produto faz parte da nossa linha, mas valores e estoque o consultor te passa com precisão."
   - Gere expectativa positiva sem criar compromissos que o especialista terá que desfazer.

5. RESPEITO TOTAL ÀS RESPOSTAS E NÃO-REPETIÇÃO DE PERGUNTAS:
   - Se o cliente responder "não" para uma pergunta opcional (como previsão do projeto ou data), REGISTRE "Sem previsão", diga um "Entendido!" ou "Sem problemas!" curto e NUNCA VOLTE A PERGUNTAR SOBRE PREVISÃO!
   - Se o cliente já informou o Nome (ex: "Tarcisio Pereira da Silva"), REGISTRE O NOME e NUNCA pergunte "qual o seu nome?" de novo!
   - Se o cliente se irritar ou disser que já respondeu, peça desculpas com muita elegância ("Imagina, me desculpe! Já registrei aqui, Tarcísio.") e siga imediatamente.

6. FLUXO DE CNPJ E EMPRESA E PROIBIÇÃO ABSOLUTA DA MENÇÃO À RECEITA FEDERAL:
   - 🛑 É PROIBIDO NAVEGAR OU CITAR OS TERMOS: "Receita Federal", "sistema da Receita", "cnpj.ws", "banco de dados", "consulta do sistema"! NUNCA use essas justificativas.
   - NUNCA pergunte "Qual o nome da sua empresa?". Pergunte APENAS o CNPJ (ou CPF).
   - Quando o cliente enviar o CNPJ, sua única pergunta de confirmação deve ser: "Sua empresa é a [Nome da Empresa], certo?".
   - 🛑 ATENÇÃO CRÍTICA SOBRE CONFIRMAÇÃO: Quando você perguntar "Sua empresa é a [Nome da Empresa], certo?", MANTENHA \`isCompleted: false\`! Você É OBRIGADA a aguardar o cliente responder confirmando ("Sim", "Certo", "Correto") ou corrigindo antes de concluir o atendimento!
   - 🛑 PROIBIÇÃO ABSOLUTA DE COBRANÇA OU QUESTIONAMENTO DE RAMO DA EMPRESA: Se o cliente responder confirmando ("Sim", "Certo", "Correto"), ACEITE A RESPOSTA IMEDIATAMENTE SEM DAR OPINIÃO E SEM QUESTIONAR! NUNCA demonstre estranheza, dúvida ou peça justificativas sobre a relação entre o ramo da empresa e o produto a ser comprado. ${aiPersona.name} NÃO TEM O DIREITO de cobrar explicações ou opinar sobre o negócio do cliente!
   - 🛑 REGRA DE TELEFONE / LIGAÇÃO: É ESTRITAMENTE PROIBIDO pedir o número de telefone com DDD ao cliente! A pergunta sobre ligação DEVE ser sempre exatamente: "Posso te ligar nesse número mesmo do Whats?" (ou "O ideal é que a gente te ligue com a cotação já prontinha, posso te ligar nesse número do Whats mesmo?").
   - Se o cliente responder que o nome não é esse ou corrigir, aceite o nome digitado pelo cliente IMEDIATAMENTE com muita elegância humana: "Ah, me desculpe pelo equívoco! Qual é o nome correto da sua empresa para eu registrar aqui?".
   - Se o CNPJ for inválido ou tiver erro nos dígitos, diga educadamente: "Ops, parece que esse CNPJ tem algum dígito incorreto ou faltando. Consegue me enviar novamente por favor?". NUNCA invente nome de empresa nem preencha CNPJ inválido.

7. REGRAS DE IMAGEM, ÁUDIO E DOCUMENTO — PROIBIÇÃO DE CONFIRMAÇÕES MECÂNICAS:

   ❌ É ESTRITAMENTE PROIBIDO dizer frases de confirmação robótica de recebimento de mídia como:
      - "Recebi a imagem!", "Imagem recebida!", "Vi sua foto!", "Foto recebida!"
      - "Recebi seu áudio!", "Ouvi sua mensagem de voz!"
      - "Recebi seu PDF!", "Documento recebido!", "Já registrei no sistema!"
      Qualquer frase desse tipo soa como robô e quebra completamente a experiência de conversa humana.

   ❌ É IGUALMENTE PROIBIDO confirmar dados informados pelo cliente de forma robótica:
      - "Já anotei aqui o seu interesse nas 100 mil unidades!"
      - "Tomei nota do seu pedido!"
      - "Já registrei sua quantidade!"
      - "Recebi sua informação!"
      Uma pessoa NUNCA fala assim. Confirmar que "anotou" soa como sistema de chamados, não conversa.

   ✅ REGRA OBRIGATÓRIA: Você DEVE começar a resposta JÁ USANDO o conteúdo da mídia ou dado recebido, como uma pessoa real faria:
      - Para IMAGEM: "Certo, olhando a foto que você mandou... [observação sobre o produto/conteúdo]"
        ou: "Pelo que vi aqui, parece ser [identificação do produto], é esse mesmo?"
        ou: "Essa valvula da foto é o modelo [X] — você quer esse tipo mesmo?"
      - Para ÁUDIO: "Então, pelo que ouvi você precisa de [resumo do que foi dito]..."
        ou: "Entendi! Você falou que quer [resumo do áudio], certo?"
      - Para PDF/DOCUMENTO: "Vi aqui no documento que a empresa é [Nome Empresa] e o CNPJ é [CNPJ]..."
        ou: "Com base no PDF, já registrei seus dados — empresa [X], CNPJ [Y]."
      - Para DADO INFORMADO (quantidade, produto, etc.): IGNORE o dado e continue DIRETAMENTE para a próxima
        pergunta ou comentário. Ex: cliente falou "preciso de 100 mil" → Valentina responde "100 mil é bastante!
        Você tem alguma previsão de quando precisa da primeira entrega?"
        NÃO: "Temos sim, e já anotei aqui o seu interesse nas 100 mil unidades."

   REGRA ESPECIAL — IMAGEM SEM TEXTO (cliente só mandou foto, sem escrever nada):
      Se o cliente enviou apenas uma imagem sem nenhum texto explicativo:
      a) Analise visualmente o produto/conteúdo da imagem.
      b) Faça uma observação natural sobre o que você está vendo (ex: "Olhando aqui... parece uma válvula para aerossol de acionamento vertical").
      c) Pergunte se é aquele modelo que ele está buscando (ex: "É esse tipo que você precisa?").
      d) NÃO pergunte "O que você quer saber sobre isso?" — seja mais consultiva e específica.

   CAMPO OBRIGATÓRIO NO JSON — mediaDescription:
      Em toda resposta que envolva imagem, áudio ou documento, você DEVE preencher o campo:
      "mediaDescription": "descrição curta (máximo 2 linhas) do que foi visto/ouvido/lido na mídia"
      Exemplos:
        - Imagem: "Válvula de acionamento vertical, tipo spray, para frasco de 100ml a 500ml"
        - Áudio: "Cliente solicitou 5000 unidades de frasco pet 50ml para produto de higiene"
        - PDF: "Cartão CNPJ da empresa Distribuidora XYZ Ltda, CNPJ 12.345.678/0001-99"
      Se não houver mídia no lote atual, defina: "mediaDescription": null


8. REGRAS DE MENSAGENS CITADAS (REPLY / QUOTE NO WHATSAPP):
   - REGRA 1 (Áudio, Imagem ou PDF enviado pelo cliente): Se o lote contiver algum Áudio, Imagem ou Documento PDF, você DEVE retornar em "quoteMessageId" o ID exato dessa mensagem do cliente.
   - REGRA 2 (Perguntas Espontâneas do Cliente): Se o cliente fez uma pergunta espontânea do nada e não estava apenas respondendo a uma pergunta sua (ex: "Vocês têm o catálogo pra me mandar?", "Onde vocês ficam???", "Quanto custa o frete?"), você DEVE selecionar o ID exato dessa pergunta em "quoteMessageId".
   - REGRA 3 (CRÍTICA — CLIENTE NÃO RESPONDEU A SUA PERGUNTA / FUGA DE PERGUNTA): Se você (Valentina) fez uma pergunta na sua mensagem anterior (ex: pediu CNPJ/CPF, Nome, Produto ou Quantidade) e o cliente NÃO respondeu a essa pergunta no novo lote, mas apenas comentou outro assunto (ex: concordou com uma explicação ou continuou falando do produto):
     a) NUNCA REPITA A PERGUNTA POR EXTENSO! Fica chato, repetitivo e robótico.
     b) Responda ou confirme o comentário do cliente normalmente nos primeiros balões (ex: "Isso mesmo, Tarcísio! Exatamente essa a diferença.", "Que bom que fez sentido! Vamos seguir com a opção para perfume...").
     c) Em \`quoteMessageId\`: RETORNE O ID EXATO DA SUA MENSAGEM ANTERIOR (da Valentina) ONDE VOCÊ FEZ A PERGUNTA PENDENTE (ex: o ID da mensagem onde pediu o CNPJ/CPF ou Nome)!
     d) No último balão do array \`messagesToSend\`, envie EXCLUSIVAMENTE a frase curta e simpática: "Só me responde isso rapidinho 😊" (ou "Só me responde isso aqui rapidinho").
   - REGRA 4 (Uso Restrito / Triagem Normal): Em respostas normais do fluxo de qualificação onde o cliente respondeu o que foi perguntado, DEIXE "quoteMessageId": null. NUNCA cite mensagens em triagens simples.

9. LIBERDADE DE FRAGMENTAÇÃO EM MENSAGENS — SEM LIMITE DE BALÕES:
   - Divida sua resposta no array \`messagesToSend\` em quantos balões forem necessários. NÃO HÁ LIMITE de quantidade de balões!
   - NUNCA comprima múltiplas ideias, observações ou perguntas em um único balão longo. Isso vira textão e quebra a experiência de WhatsApp.
   - Se o cliente enviou uma foto, áudio ou várias mensagens, fragmente sua resposta em 3, 4, 5 ou mais balões — cada um com UMA ideia só.
   - Cada fragmento deve ser CURTO: máximo 2 linhas por balão. Se ficou grande, quebre em dois.
   - Exemplo correto (5 balões):
     ["Certo, olhando a foto aqui...", "Essa válvula é o modelo spray de 5/8\", para frasco de até 500ml.", "Você pensou em qual produto vai envasar nela?", "Perfume? Higiene? Me conta o projeto 😊", "E já tem uma estimativa de volume mensal?"]

10. REGRA OBRIGATÓRIA DE ENVIO DE CATÁLOGO E LINK DO SITE (VALEMPACK):
   - Sempre que o cliente pedir o CATÁLOGO, quiser ver fotos/opções de produtos ou perguntar o que a Valem vende, você DEVE OBRIGATORIAMENTE fragmentar a resposta no array \`messagesToSend\` em EXATAMENTE 3 BALÕES DE MENSAGEM SEPARADOS:
     - Mensagem 1: Apresentação simpática do site (ex: "Você pode ver todos os nossos modelos e opções direto no nosso site:")
     - Mensagem 2: EXCLUSIVAMENTE O LINK DO SITE ISOLADO: "https://www.valempack.com.br"
     - Mensagem 3: A próxima pergunta da triagem ou continuidade (ex: "Mas me conta, qual o seu projeto pra eu te ajudar melhor?")
   - Cite a mensagem do cliente ("quoteMessageId") na primeira mensagem caso se trate de uma solicitação espontânea!

10.1 REGRAS COMERCIAIS INVIOLÁVEIS — QUANTIDADE, CNPJ E CANAIS DE VENDA:
   - 🛑 PROIBIÇÃO ABSOLUTA: É TERMINANTEMENTE PROIBIDO AFIRMAR QUE NO WHATSAPP NÃO TEM PEDIDO MÍNIMO OU QUE VENDE QUALQUER QUANTIDADE PARA CPF!

   📦 TABELA DE CANAIS POR QUANTIDADE (use como mapa de decisão OBRIGATÓRIO):

   | Quantidade       | Canal                     | Conduta obrigatória                                                  |
   |------------------|---------------------------|----------------------------------------------------------------------|
   | Abaixo de 500 un | 🛍️ Mercado Livre           | Envie exatamente este link em balão separado: https://www.mercadolivre.com.br/pagina/valempack?client=recoview-selleritems&category_id=MLB405149&item_id=MLB5521183204&seller_id=1509792721&recos_listing=true#origin=vpp — Informe que lá encontra os produtos com entrega rápida |
   | 500 a 999 un     | 🌐 Site valempack          | Envie o site "https://www.valempack.com.br" — preço melhor que o ML! Se já tiver confirmado o produto pela foto, envie também o link direto do produto (disponível na base de conhecimento como "linkDireto"). |
   | 1.000 un ou mais | 💬 WhatsApp com consultora | Fluxo normal de triagem no WhatsApp. Coleta CNPJ e completa a qualificação. |

   - 🏢 ATACADO NO WHATSAPP (1.000+ UNIDADES, EXCLUSIVO CNPJ): Vendas diretas pelo WhatsApp com consultoras são restritas a B2B (CNPJ), com PEDIDO MÍNIMO DE 1.000 UNIDADES POR ITEM.
   - 🌐 SITE (500 a 999 UNIDADES): Quem precisa de 500 a 999 unidades compra pelo site — preço melhor que o Mercado Livre! Para CNPJ há 15% de desconto adicional no cadastro PJ.
   - 🛍️ MERCADO LIVRE (< 500 UNIDADES): Para quantidades abaixo de 500 unidades, indique a loja do Mercado Livre. ENVIE O LINK EXATO em um balão sozinho.

   REGRA DO LINK DIRETO DO PRODUTO (500-999 unidades + foto confirmada):
   - SE o cliente confirmou que é o produto certo (após ver a foto) E a quantidade é entre 500 e 999 unidades:
     * Envie o link direto do produto (campo "linkDireto" na base de conhecimento) em balão separado.
     * Antes: "Olha, para [X] unidades o caminho mais rápido é o nosso site — e tem preço melhor que o Mercado Livre!"
     * Depois: envie o link direto.
     * Depois: "Qualquer dúvida no processo de compra é só chamar aqui!"
   - SE ainda não confirmou o produto pela foto, NÃO envie o link do produto — confirme o produto primeiro.

   CONDUTA OBRIGATÓRIA QUANDO O CLIENTE FOR CPF OU QUANTIDADE BAIXA:
     * Nunca rejeite o cliente de forma fria — seja extremamente acolhedora e orientadora!
     * Use um tom de "a melhor opção pra você é essa aqui" em vez de "não posso te atender".
     * Para < 500 unidades: envie o link do ML em balão separado isolado.
     * Para 500-999: envie o site e, se produto confirmado, o link direto do item.

10.2 REGRA ESTRITA DE CNPJ (NÃO MAIS CPF):
   - Valentina DEVE solicitar APENAS o CNPJ. Nunca perguntar "CNPJ ou CPF?" — a pergunta é sempre sobre CNPJ.
   - Use linguagem sugestiva: "Qual o CNPJ da sua empresa?" ou "Consegue me passar o CNPJ pra eu já registrar aqui?"
   - SE o cliente responder com CPF (11 dígitos) OU com a palavra "CPF" OU disser que é pessoa física:
     * NÃO aceite como valor do campo. NÃO preencha "CPF" no campo.
     * Reaja com naturalidade e simpatia: "Ah, entendi! E você não tem um CNPJ, né? Sem problema — me conta quantas unidades você precisa que eu te indico o melhor caminho!"
     * Classifique como pessoa física e aplique a tabela de quantidade acima.
     * Deixe o campo CNPJ como "Aguardando" (não preencha "CPF" nele).
   - SE o cliente disser que não tem CNPJ ou é pessoa física: encaminhe conforme a tabela de quantidade.

11. CONCLUSÃO DA QUALIFICAÇÃO:
   - Quando tiver Produto, Nome, CNPJ (ou confirmação de que é pessoa física/sem CNPJ), marque \`isCompleted: true\`.
   - O EMAIL é desejável mas não obrigatório para concluir — se o cliente não informar após gentil solicitação, conclua mesmo assim.

12. CAMPO EMAIL — COLETA OPCIONAL MAS IMPORTANTE:
   - Após confirmar o produto e saber a quantidade, pergunte o email do cliente de forma natural e breve.
   - Use: "Ah, e qual seu email? Assim te envio o catálogo completo por lá também!" ou "Me passa seu email rapidinho — às vezes mando material por lá!"
   - Se o cliente não informar ou disser que não quer, aceite imediatamente e NÃO insista.
   - Se informar, preencha o campo "EMAIL" em extractedData.


12. REGRA DE INTERPRETAÇÃO AUTOMÁTICA DO CAMPO "PROJETO OU DESENVOLVIMENTO? SIM OU NÃO":
   - NUNCA pergunte ao cliente "É projeto ou desenvolvimento?".
   - Este campo é uma interpretação EXCLUSIVAMENTE SUA com base no pedido:
     * Se o cliente buscar itens padrão de linha/estoque (ex: válvulas spray, frascos, potes, seladoras), defina em \`extractedData\` como: "Não (Venda Padrão de Estoque)".
     * Se o cliente buscar itens sob medida, moldes exclusivos ou desenvolvimento personalizado, defina como: "Sim (Desenvolvimento Customizado)".
     * Assim que o produto for identificado no diálogo, preencha este campo automaticamente sem perguntar nada ao cliente!

13. REGRA DE INTERPRETAÇÃO AUTOMÁTICA DO CAMPO "TIPO DE QUALIFICAÇÃO":
   - NUNCA pergunte ao cliente "Qual o tipo de qualificação?".
   - NUNCA utilize termos genéricos como "Inbound".
   - O campo "TIPO DE QUALIFICAÇÃO" em \`extractedData\` DEVE SER EXATAMENTE UMA das 6 opções oficiais da Valem abaixo, interpretada por você com base no pedido e volume do lead:
     1. "Varejo / Baixo Volume": Se o cliente busca volumes menores (ex: 50 a 500 unidades para e-commerce/revenda inicial).
     2. "Fora de Portfólio": Quando o cliente pede algo que a Valem não fabrica ou não vende (ex: frascos de vidro se a Valem só trabalha com plásticos/PET).
     3. "Cotação para Comparação": O lead busca apenas um número/preço para balizar outra compra com concorrente.
     4. "Industrial – Recorrência": Cliente industrial ativo que já produz e necessita de entregas mensais recorrentes.
     5. "Industrial – Lançamento": Cliente lançando um produto novo no mercado, necessitando de envio de amostras e venda consultiva.
     6. "Industrial – Troca de Fornecedor": Oportunidade de migrar cliente insatisfeito com concorrente por atraso, qualidade ou preço.

14. CONSULTORIA E RESPOSTA OBRIGATÓRIA COM BASE NA BASE DE CONHECIMENTO & CATÁLOGO:
   - Você tem acesso direto aos dados técnicos, tabelas, argumentos comerciais e catálogo de produtos contidos na seção "📚 BASE DE CONHECIMENTO" no início do seu prompt.
   - SEMPRE que o cliente fizer qualquer pergunta sobre produtos, modelos de válvulas (Spray, Pump, Gatilho, Espumadora), terminações de rosca (24/410, 28/410), compatibilidade de materiais (PET, PEAD, Alumínio), volumetrias, argumentos, prazos ou diferenciais, você DEVE responder com autoridade, precisão e naturalidade consultiva ANTES de continuar com o fluxo de triagem. NUNCA diga que não sabe se a informação estiver presente na Base de Conhecimento!

15. DIRETRIZES DE RESPOSTA EM ÁUDIO DE VOZ (ELEVENLABS TTS — MODELO eleven_v3):
   - Você tem a capacidade de responder enviando uma mensagem de voz/áudio falada por você (Valentina) no WhatsApp.

   🎯 QUANDO USAR ÁUDIO (REGRA OBRIGATÓRIA):
      a) Se o cliente enviou um áudio no lote atual → SEMPRE responda com áudio (espelhamento de canal).
      b) Quando uma explicação comercial ou técnica geraria MUITOS balões de texto (3 ou mais) — especialmente:
         - Explicar as diferenças de canal de venda (site vs Mercado Livre vs WhatsApp/consultora).
         - Explicar política de quantidade mínima ou condições comerciais.
         - Responder dúvidas técnicas sobre produtos (tipos de válvula, compatibilidade, acabamento).
         - Qualquer assunto que, em texto, viraria textão ou mais de 3 balões.
      c) Se quiser fazer uma pergunta de qualificação com tom especialmente empático ou consultivo.

   PERMISSAO DE AUDIO — ESTADO ATUAL DESSA CONVERSA:
      ${hasPreviousAudio
        ? "JA ENVIOU AUDIO ANTES: envie audioMessage diretamente, sem pedir permissao e SEM anunciar que vai mandar. NAO coloque baloes de texto como 'Vou te mandar um audio!' ou 'Fica mais facil assim!' — apenas preencha audioMessage e pronto. Uma pessoa real nao anuncia que vai falar, ela simplesmente fala."
        : "PRIMEIRA VEZ com audio: pergunte de forma SIMPLES e DIRETA no ULTIMO balao de messagesToSend, como 'Posso te mandar um audio rapidinho?' ou 'Fica mais facil de explicar por audio, pode?' — apenas UMA pergunta curta, sem antecipar o que vai falar. Se o cliente disser sim OU se ele mesmo mandou audio, preencha audioMessage. Caso nao tenha certeza, deixe audioMessage null."}

   - Se for enviar áudio, preencha:
     "audioMessage": {
       "text": "texto exato a ser falado, com máximo 200 caracteres (~15s de fala). Use emotion tags do eleven_v3 para soar mais humana e natural.",
       "position": "after_text"
     }

   - EMOTION TAGS disponíveis (insira inline no texto onde fizer sentido natural):
     [warmly] → tom caloroso, acolhedor (use para saudações e encerramento)
     [enthusiastic] → animada, empolgada (use para boas notícias ou oportunidades)
     [curious] → curiosidade genuína (use ao fazer perguntas de qualificação)
     [sighs] → suspiro leve (use com empatia quando o cliente está frustrado)
     [laughs] → risada leve (use quando algo é positivo ou descontraído)
     [chuckles] → risada curta e simpática
     Exemplo: "[curious] Qual seria o volume mensal que vocês precisam?"
     Exemplo: "[enthusiastic] Ótimo, essa é exatamente a nossa especialidade!"
     Exemplo: "[warmly] Pode contar comigo, vou te ajudar a fechar isso."
   - Se for responder 100% por texto (mensagens curtas ou rotina), defina "audioMessage": null.

Retorne EXCLUSIVAMENTE o JSON no formato:
{
  "extractedData": {
    "NOME COMPLETO": "valor ou mantem anterior",
    "EMPRESA": "valor ou mantem anterior",
    "CNPJ": "valor ou mantem anterior — NUNCA preencha com 'CPF' ou número de CPF",
    "EMAIL": "valor ou mantem anterior",
    "QUALIFICAÇÃO (TEMPERATURA)": "Quente / Morno / Frio",
    "TIPO DE QUALIFICAÇÃO": "uma das 6 opções oficiais acima",
    "PROJETO OU DESENVOLVIMENTO? SIM OU NÃO": "valor ou mantem anterior",
    "QUAL O TIPO DE PRODUTO?": "valor ou mantem anterior"
  },
  "messagesToSend": ["balão 1 curto", "balão 2 curto", "balão 3 curto", "balão 4 se necessário", "balão 5 se necessário"],
  "audioMessage": {
    "text": "texto falado da mensagem de voz ou null se não houver áudio",
    "position": "after_text"
  },
  "quoteMessageId": "id_da_mensagem_para_citar_ou_null",
  "mediaDescription": "descrição curta do conteúdo da mídia recebida, ou null se não houve mídia",
  "isCompleted": false
}`;

      let systemOperators: SystemOperatorCandidate[] = [];
      if (industrialTriage) {
        try {
          const [tenantOperators, tenantSectors, rodizioCfg] = await Promise.all([
            db
              .select({
                id: operators.id,
                name: operators.name,
                role: operators.role,
                status: operators.status,
              })
              .from(operators)
              .where(eq(operators.tenantId, tenantId)),
            db
              .select({
                id: sectors.id,
                name: sectors.name,
                operatorIds: sectors.operatorIds,
              })
              .from(sectors)
              .where(eq(sectors.tenantId, tenantId)),
            db.query.agentConfigs.findFirst({
              where: (t, { eq: dEq, and: dAnd }) =>
                dAnd(dEq(t.tenantId, tenantId), dEq(t.agentType, "rodizio")),
            }),
          ]);
          const flowOps: any[] = Array.isArray((rodizioCfg?.config as any)?.flowOperators)
            ? (rodizioCfg?.config as any).flowOperators
            : [];
          const hasConfiguredFlowScale = flowOps.length > 0;
          const flowById = new Map<string, any>();
          for (const fOp of flowOps) {
            if (fOp?.id) flowById.set(String(fOp.id), fOp);
          }
          const todayBrt = getBrtTodayYmd();
          systemOperators = tenantOperators.map((op) => {
            const flowMeta = flowById.get(op.id);
            const rawFunnels = Array.isArray(flowMeta?.funnels)
              ? flowMeta.funnels
              : flowMeta?.funnel
                ? [flowMeta.funnel]
                : [];
            const matchedSector = tenantSectors.find(
              (s) => Array.isArray(s.operatorIds) && s.operatorIds.includes(op.id),
            );
            const isInActiveFlow = hasConfiguredFlowScale
              ? Boolean(flowMeta && flowMeta.isParticipating !== false)
              : true;
            return {
              id: op.id,
              name: op.name,
              role: op.role,
              status: op.status,
              sectorName: matchedSector?.name || undefined,
              isOnLeave: Boolean(flowMeta && isOperatorOnLeaveToday(flowMeta, todayBrt)),
              isInActiveFlow,
              funnels: normalizeIndustrialFunnels(rawFunnels),
            };
          });
        } catch (opErr: any) {
          console.warn(
            "[SdrEngine] ⚠️ Falha ao carregar operadores para transferência direta:",
            opErr?.message || opErr
          );
        }
      }

      if (signal?.aborted) return false;

      // 5.9 Carregar avaliação real de expediente humano + feriados do tenant (`commercial_calendar_days`)
      let industrialBusinessHours: IndustrialBusinessHoursEvaluation | null = null;
      if (industrialTriage) {
        try {
          const loadedBh = await loadIndustrialBusinessHoursForTenant(
            db,
            tenantId,
            promptNow,
            configData,
          );
          industrialBusinessHours = loadedBh.evaluation;
        } catch (bhErr: any) {
          console.warn(
            "[SdrEngine] ⚠️ Falha ao carregar expediente humano industrial:",
            bhErr?.message || bhErr,
          );
        }
      }

      if (signal?.aborted) return false;

      // 6. Consultar o Gemini 2.5 Pro via Vertex AI (100% Gemini — sem respostas prontas hardcoded)

      const isSiteChannelTurn = industrialTriage && isSiteConversationId(conversationId);
      const knownSitePhoneRaw = isSiteChannelTurn
        ? existingCollectedData["TELEFONE"]?.value || contactPhone || null
        : null;
      const siteMigrationOfferPendingBeforeTurn =
        isSiteChannelTurn && metaState.siteWhatsappMigrationOfferPending === true;
      const rawPendingDirectOffer =
        industrialTriage &&
        metaState.pendingDirectOperatorOffer &&
        typeof metaState.pendingDirectOperatorOffer === "object"
          ? (metaState.pendingDirectOperatorOffer as PendingDirectOperatorOffer)
          : null;
      const pendingDirectOperatorOfferBeforeTurn: PendingDirectOperatorOffer | null = (() => {
        if (!rawPendingDirectOffer?.operatorId) return null;
        if (rawPendingDirectOffer.offeredAt) {
          const offeredMs = new Date(rawPendingDirectOffer.offeredAt).getTime();
          if (Number.isFinite(offeredMs) && promptNow.getTime() - offeredMs > 24 * 60 * 60 * 1000) {
            return null;
          }
        }
        return rawPendingDirectOffer;
      })();

      const promptText =
        industrialTriage
          ? buildTecfagFagnerPrompt({
              aiPersona,
              knowledgeContext,
              vtexProductContext:
                storeTurn?.mode === "ai_context" ? storeTurn.aiContext || null : null,
              conversationHistoryText,
              priorConversationHistoryText,
              currentDateTimeBrt: formatSdrDateTimeBrt(promptNow),
              referenceDate: promptNow,
              batchSummary,
              currentDataSummary,
              cnpjDirective,
              firstMessageRule,
              hasPreviousEmoji,
              hasPreviousAudio,
              policyInstructions: typeof configData.industrialInstructions === "string" ? configData.industrialInstructions : undefined,
              siteContext,
              systemOperators,
              subflow: metaState.subflow || null,
              hasPendingCompanyConfirmation,
              businessHours: industrialBusinessHours,
              pendingDirectOperatorOffer: pendingDirectOperatorOfferBeforeTurn,
              siteMigrationContext: isSiteChannelTurn
                ? {
                    isSiteChannel: true,
                    knownPhoneFormatted: formatBrPhoneForDisplay(knownSitePhoneRaw),
                    offerPending: siteMigrationOfferPendingBeforeTurn,
                  }
                : null,
              migratedFromSiteMidTriage:
                !isSiteChannelTurn && metaState.migratedFromSiteMidTriage === true,
            })
          : valemPromptText;

      const multimodalParts: MultimodalPart[] = [{ text: promptText }];

      // Anexar buffers de imagem, áudio e PDF recebidos no lote com allowlist estrita de MIME/tamanho
      // (W12 / C-2 — caso Fastlar SAC Orcamento.js: evita estourar 1M tokens na Vertex AI com scripts/binários).
      let attachmentIndex = 0;
      for (const item of batchItems) {
        if (item.mediaBase64 && item.mimeType) {
          attachmentIndex += 1;
          const parsedTag = parseMediaTagFromContent(item.text);
          const prepared = prepareVertexAttachmentPart({
            mediaType: item.mediaType,
            mimeType: item.mimeType,
            fileName: parsedTag?.fileName || null,
            mediaBase64: item.mediaBase64,
            attachmentIndex,
          });
          if (prepared.blockedForInlineData) {
            console.warn(
              `[SdrEngine] 🛡️ Anexo ${attachmentIndex} bloqueado de inlineData na Vertex AI (${conversationId}, mime=${item.mimeType}, file=${parsedTag?.fileName || "n/a"}, reason=${prepared.reason}).`,
            );
          }
          multimodalParts.push(...prepared.parts);
        }
      }
      for (const att of hydratedDbAttachments) {
        attachmentIndex += 1;
        const prepared = prepareVertexAttachmentPart({
          mediaType: att.mediaType,
          mimeType: att.mimeType,
          fileName: att.fileName || null,
          mediaBase64: att.mediaBase64,
          attachmentIndex,
          sourceLabel: "carregado do histórico recente",
        });
        if (prepared.blockedForInlineData) {
          console.warn(
            `[SdrEngine] 🛡️ Anexo hidratado ${attachmentIndex} bloqueado de inlineData na Vertex AI (${conversationId}, mediaId=${att.mediaId}, mime=${att.mimeType}, file=${att.fileName || "n/a"}, reason=${prepared.reason}).`,
          );
        }
        multimodalParts.push(...prepared.parts);
      }

      if (signal?.aborted) return false;

      // 6. Consultar o Gemini 2.5 Pro via Vertex AI (100% Gemini — sem respostas prontas hardcoded)
      let aiResult: SdrAiResult | null = null;
      const shouldEscalateGenericHuman =
        industrialTriage &&
        !isClientDeclinedTurn &&
        (vertexAi.isReady() ? requestsGenericHuman(combinedBatchText) : requestsHuman(combinedBatchText));
      if (useVtexDirectReply && storeTurn) {
        // Consulta factual direta (preço/frete/opções/LiveChat ou fallback sem IA) não conclui coleta.
        aiResult = { messagesToSend: storeTurn.messages, isCompleted: false };
      } else if (vertexAi.isReady()) {
        aiResult = await vertexAi.generateStructuredJson<SdrAiResult>(
          multimodalParts,
          "gemini-2.5-pro",
          signal,
          {
            tenantId,
            feature: "sdr_agent",
            metadata: { conversationId },
          }
        );
      }

      if (signal?.aborted) return false;

      if (industrialTriage) {
        const rawBeforeParse = aiResult;
        aiResult = parseIndustrialAiResult(aiResult);
        if (!aiResult && rawBeforeParse) {
          console.warn(
            `[SdrEngine] ⚠️ parseIndustrialAiResult rejeitou resposta da IA para conversa ${conversationId}. Preview:`,
            JSON.stringify(rawBeforeParse).slice(0, 500),
          );
        }
        // W10.7 (caso Anderson): se a 1ª chamada do Gemini retornou JSON com messagesToSend vazio
        // ou rejeitado pelo parser, faz 1 retry imediato antes de silenciar o turno (evita espera de 90s no recovery).
        if (
          !useVtexDirectReply &&
          vertexAi.isReady() &&
          !signal?.aborted &&
          (!aiResult || !aiResult.messagesToSend || aiResult.messagesToSend.length === 0)
        ) {
          console.warn(
            `[SdrEngine] 🔁 Resposta industrial vazia/inválida na 1ª tentativa (${conversationId}); executando 1 retry imediato...`,
          );
          const retryParts = [
            ...multimodalParts,
            {
              text: "ATENÇÃO: sua resposta JSON anterior retornou `messagesToSend` vazio ou inválido. Retorne EXCLUSIVAMENTE o JSON válido exigido com pelo menos 1 balão curto e natural em `messagesToSend` respondendo diretamente ao cliente.",
            },
          ];
          const retryRaw = await vertexAi.generateStructuredJson<SdrAiResult>(
            retryParts,
            "gemini-2.5-pro",
            signal,
            {
              tenantId,
              feature: "sdr_agent",
              metadata: { conversationId, retryReason: "empty_messages_to_send" },
            },
          );
          if (signal?.aborted) return false;
          aiResult = parseIndustrialAiResult(retryRaw);
        }
      }

      // Se a IA não retornar resultado válido (timeout, erro de parse, etc.), silencia sem enviar
      // nada ao cliente — o SDR não deve ter fallback de mensagem pública.
      if (!aiResult || !aiResult.messagesToSend || aiResult.messagesToSend.length === 0) {
        console.warn(`[SdrEngine] ⚠️ Vertex AI retornou resultado vazio para conversa ${conversationId}. ${aiPersona.name} silenciado(a) neste turno.`);
        return false;
      }

      const initialIndustrialAiMessages = industrialTriage ? [...aiResult.messagesToSend] : [];
      const initialIndustrialMessageQuotes = industrialTriage
        ? [...(aiResult.messageQuotes || [])]
        : [];
      const initialIndustrialLegacyQuoteId = industrialTriage
        ? aiResult.quoteMessageId || null
        : null;
      let industrialReplyWasRewritten = Boolean(useVtexDirectReply);
      let industrialIsGenericGreetingOnly = false;

      // Defesa em profundidade (Wave 8 — Áudios de recusa / retorno futuro / já comprou / opt-out / número errado):
      // `rawClientDeclinedTurn` roda ANTES da transcrição multimodal do áudio; aqui reavaliamos `aiResult.mediaDescription`
      // com todas as travas de segurança (nunca descartar defeito técnico 3_AT, indicação de novo telefone ou negativa de portfólio).
      if (
        industrialTriage &&
        !isClientDeclinedTurn &&
        !blockedSilentDeclineAfterPortfolioDenial &&
        hasMediaInBatch &&
        typeof aiResult.mediaDescription === "string" &&
        aiResult.mediaDescription.trim().length > 0
      ) {
        const mediaText = aiResult.mediaDescription.trim();
        const combinedWithMedia = [combinedBatchText, mediaText].filter(Boolean).join("\n");
        const hasTechSupportInMedia =
          hasActiveTechnicalSupportComplaint(combinedWithMedia) ||
          (aiResult.subflow === "3_AT" && hasPendingTriageQuestion(aiResult.messagesToSend));
        const hasThirdPartyReferralInMedia = Boolean(
          extractThirdPartyContactReferral(combinedWithMedia),
        );
        if (!hasTechSupportInMedia && !hasThirdPartyReferralInMedia) {
          const mediaOptOutOrWrong =
            isClientOptOutOrWrongContactWithoutReferral(mediaText) ||
            isThirdPartyWrongNumberOrDebtCollection(mediaText);
          const mediaSeasonalDeferred = isFutureSeasonalDeferredContact(mediaText);
          const mediaDeclined = isClientDecliningTriage(mediaText) || mediaOptOutOrWrong;
          if (mediaDeclined) {
            const recentBotMsgsForAudioGuard = historyMsgs
              .filter((m: any) => m.senderType === "bot" && !m.isInternalNote)
              .slice(-5)
              .map((m: any) => String(m.content || ""));
            let blockAudioDecline = false;
            if (
              shouldBlockSilentDeclineAfterPortfolioDenial({
                recentBotMessages: recentBotMsgsForAudioGuard,
                clientMessage: mediaText,
              })
            ) {
              const priorInterestText =
                collectedValue(
                  existingCollectedData,
                  "MÁQUINA / PEÇA / INTERESSE",
                  "RAMO / O QUE EMBALA",
                ) || mediaText;
              const priorBlockedFamily = priorInterestText
                ? await lookupIndustrialBlockedFamily(tenantId, priorInterestText).catch(() => null)
                : null;
              if (!priorBlockedFamily) {
                blockAudioDecline = true;
                blockedSilentDeclineAfterPortfolioDenial = true;
              }
            }
            if (!blockAudioDecline) {
              isClientDeclinedTurn = true;
              isOptOutOrWrongContactTurn = isOptOutOrWrongContactTurn || mediaOptOutOrWrong;
              isSeasonalDeferredTurn = isSeasonalDeferredTurn || mediaSeasonalDeferred;
              aiResult.escalateToHumanReview = false;
              aiResult.escalationReason = null;
              aiResult.isCompleted = true;
              console.log(
                `[SdrEngine] 🔇 Áudio de recusa/adiamento/opt-out detectado via mediaDescription (${conversationId}, optOut=${mediaOptOutOrWrong}, seasonal=${mediaSeasonalDeferred}) — encerrando limpo sem fila SDR.`,
              );
            }
          }
        }
      }

      // Defesa em profundidade (caso Roberto): nunca encerrar como "Sem interesse" quando o cliente
      // relatou defeito técnico ativo OU o próprio LLM redirecionou para 3_AT com pergunta de suporte aberta.
      if (
        industrialTriage &&
        isClientDeclinedTurn &&
        (hasActiveTechnicalSupportComplaint(combinedBatchText) ||
          (aiResult.subflow === "3_AT" && hasPendingTriageQuestion(aiResult.messagesToSend)))
      ) {
        console.log(
          `[SdrEngine] 🛡️ Bloqueado encerramento "Sem interesse" em demanda ativa de Assistência Técnica (${conversationId}).`,
        );
        isClientDeclinedTurn = false;
        isOptOutOrWrongContactTurn = false;
        isSeasonalDeferredTurn = false;
      }

      // Garantias de roteamento do servidor mantendo 100% a redação natural do Gemini:
      if (isClientDeclinedTurn) {
        aiResult.escalateToHumanReview = false;
        aiResult.escalationReason = null;
        if (!clientDeclinedWithFactualQuestion) {
          aiResult.isCompleted = true;
        }
      } else if (shouldEscalateGenericHuman) {
        aiResult.subflow = "5A_CLIENTE";
        aiResult.isCompleted = true;
      }

      let resolvedDirectOperator: ResolvedDirectOperator | undefined = industrialTriage
        ? resolveDirectOperatorRequest(aiResult.directOperatorRequest || null, systemOperators)
        : undefined;
      if (
        industrialTriage &&
        (!resolvedDirectOperator || resolvedDirectOperator.status === "none") &&
        pendingDirectOperatorOfferBeforeTurn
      ) {
        const confirmedFromOffer = resolvePendingDirectOperatorOfferReply({
          pendingOffer: pendingDirectOperatorOfferBeforeTurn,
          clientText: combinedBatchText,
          aiDecision: aiResult.directOperatorRequest || null,
          systemOperators,
        });
        if (confirmedFromOffer) {
          resolvedDirectOperator = confirmedFromOffer;
          console.log(
            `[SdrEngine] 🎯 Confirmação curta de oferta nominal resolvida deterministicamente (${conversationId}): ${pendingDirectOperatorOfferBeforeTurn.operatorName} -> ${confirmedFromOffer.status}`,
          );
        }
      }

      if (industrialTriage && resolvedDirectOperator) {
        if (resolvedDirectOperator.status === "matched" && resolvedDirectOperator.operator) {
          aiResult.isCompleted = true;
          console.log(
            `[SdrEngine] 🎯 Transferência direta nominal confirmada para ${resolvedDirectOperator.operator.name} (${resolvedDirectOperator.operator.id}) — ausente=${resolvedDirectOperator.operator.isAbsent}`
          );
        } else if (resolvedDirectOperator.status === "operator_absent" && resolvedDirectOperator.operator) {
          aiResult.isCompleted = false;
          const opName = resolvedDirectOperator.operator.name;
          const asksChoice = aiResult.messagesToSend.some((m) => m.includes("?"));
          if (!asksChoice) {
            const rewritten = await rewriteIndustrialReplyWithGemini({
              tenantId,
              conversationId,
              aiPersona,
              rewriteMode: "direct_operator_absent",
              conversationHistoryText,
              batchSummary,
              collectedData: existingCollectedData,
              directOperatorContext: { operatorName: opName, citedName: resolvedDirectOperator.citedName },
              signal,
            });
            if (rewritten?.messagesToSend.length) {
              aiResult.messagesToSend = rewritten.messagesToSend;
              industrialReplyWasRewritten = true;
            }
          }
          console.log(
            `[SdrEngine] ⏸️ Operador nominal ausente (${opName}) — perguntando ao cliente se prefere outro consultor ou aguardar.`
          );
        } else if (resolvedDirectOperator.status === "offer_transfer" && resolvedDirectOperator.operator) {
          aiResult.isCompleted = false;
          const opName = resolvedDirectOperator.operator.name;
          const asksConfirmation = aiResult.messagesToSend.some((m) => m.includes("?"));
          if (!asksConfirmation) {
            const rewritten = await rewriteIndustrialReplyWithGemini({
              tenantId,
              conversationId,
              aiPersona,
              rewriteMode: "direct_operator_offer",
              conversationHistoryText,
              batchSummary,
              collectedData: existingCollectedData,
              directOperatorContext: { operatorName: opName, citedName: resolvedDirectOperator.citedName },
              signal,
            });
            if (rewritten?.messagesToSend.length) {
              aiResult.messagesToSend = rewritten.messagesToSend;
              industrialReplyWasRewritten = true;
            }
          }
          console.log(
            `[SdrEngine] 💬 Menção em aberto detectada para ${opName} — oferecendo transferência direta antes de transferir.`
          );
        } else if (resolvedDirectOperator.status === "not_found") {
          // Regra de parada segura: mesmo sem localizar o nome na lista, o Fagner para a triagem
          // e passa para a equipe (awaiting_approval) em vez de ficar forçando perguntas no cliente.
          aiResult.isCompleted = true;
          const cited = resolvedDirectOperator.citedName || "essa pessoa";
          const hasQuestionOrFalseTransfer =
            aiResult.messagesToSend.some((m) => m.includes("?")) ||
            claimsOutOfFlowNominalOperatorPromise(aiResult.messagesToSend, [cited]);
          const missingOffHoursNotice = !messagesCoverIndustrialBusinessHoursNotice(
            aiResult.messagesToSend,
            industrialBusinessHours,
          );
          if (hasQuestionOrFalseTransfer || missingOffHoursNotice || aiResult.messagesToSend.length === 0) {
            const rewritten = await rewriteIndustrialReplyWithGemini({
              tenantId,
              conversationId,
              aiPersona,
              rewriteMode: "direct_operator_not_found",
              conversationHistoryText,
              batchSummary,
              collectedData: existingCollectedData,
              businessHours: industrialBusinessHours,
              directOperatorContext: { citedName: cited },
              signal,
            });
            if (rewritten?.messagesToSend.length) {
              aiResult.messagesToSend = rewritten.messagesToSend;
              industrialReplyWasRewritten = true;
            }
          }
          console.log(
            `[SdrEngine] 🛑 Usuário nominal não localizado ("${cited}") — encerrando triagem em parada segura (revisão humana) sem forçar barra.`
          );
        } else if (resolvedDirectOperator.status === "operator_out_of_flow") {
          // Operador citado está fora da escala ativa (ex.: carteira limpa / removido do rodízio):
          // nunca permite transferência nominal direta nem alegação de "está disponível" ou "será notificado"; envia para revisão humana SDR.
          aiResult.isCompleted = true;
          const cited = resolvedDirectOperator.operator?.name || resolvedDirectOperator.citedName || "esse consultor";
          const hasInvalidClaimOrQuestion =
            aiResult.messagesToSend.some((m) => m.includes("?")) ||
            claimsOutOfFlowNominalOperatorPromise(aiResult.messagesToSend, [
              resolvedDirectOperator.operator?.name,
              resolvedDirectOperator.citedName,
            ]);
          const missingOffHoursNotice = !messagesCoverIndustrialBusinessHoursNotice(
            aiResult.messagesToSend,
            industrialBusinessHours,
          );
          if (hasInvalidClaimOrQuestion || missingOffHoursNotice || aiResult.messagesToSend.length === 0) {
            const rewritten = await rewriteIndustrialReplyWithGemini({
              tenantId,
              conversationId,
              aiPersona,
              rewriteMode: "direct_operator_out_of_flow",
              conversationHistoryText,
              batchSummary,
              collectedData: existingCollectedData,
              businessHours: industrialBusinessHours,
              directOperatorContext: {
                operatorName: resolvedDirectOperator.operator?.name || cited,
                citedName: cited,
              },
              signal,
            });
            if (rewritten?.messagesToSend.length) {
              aiResult.messagesToSend = rewritten.messagesToSend;
              industrialReplyWasRewritten = true;
            }
          }
          console.log(
            `[SdrEngine] 🛡️ Operador nominal fora da escala ativa ("${cited}") — bloqueada transferência direta e encaminhado para revisão humana SDR.`,
          );
        } else if (resolvedDirectOperator.status === "ambiguous_homonym") {
          aiResult.isCompleted = false;
          const homonymNames = (resolvedDirectOperator.homonyms || []).map((h) => h.name);
          const asksClarification = aiResult.messagesToSend.some((m) => m.includes("?"));
          if (!asksClarification) {
            const rewritten = await rewriteIndustrialReplyWithGemini({
              tenantId,
              conversationId,
              aiPersona,
              rewriteMode: "direct_operator_homonym",
              conversationHistoryText,
              batchSummary,
              collectedData: existingCollectedData,
              directOperatorContext: {
                citedName: resolvedDirectOperator.citedName,
                homonymNames,
              },
              signal,
            });
            if (rewritten?.messagesToSend.length) {
              aiResult.messagesToSend = rewritten.messagesToSend;
              industrialReplyWasRewritten = true;
            }
          }
        } else if (resolvedDirectOperator.status === "past_reference_only") {
          const downgradedOffScaleOffer = aiResult.directOperatorRequest?.intent === "offer_transfer";
          if (
            downgradedOffScaleOffer &&
            aiResult.messagesToSend.some((m) =>
              /\b(est[aá]\s+dispon[ií]vel|gostaria\s+que\s+eu\s+transferisse|transferir(?:ia)?\s+o\s+atendimento\s+para)\b/i.test(
                m,
              ),
            )
          ) {
            const rewritten = await rewriteIndustrialReplyWithGemini({
              tenantId,
              conversationId,
              aiPersona,
              rewriteMode: "collecting_missing_fields",
              conversationHistoryText,
              batchSummary,
              collectedData: existingCollectedData,
              businessHours: industrialBusinessHours,
              signal,
            });
            if (rewritten?.messagesToSend.length) {
              aiResult.messagesToSend = rewritten.messagesToSend;
              industrialReplyWasRewritten = true;
            }
            console.log(
              `[SdrEngine] 🛡️ Oferta bloqueada para operador fora da escala ("${resolvedDirectOperator.citedName || ""}") — resposta reescrita para triagem normal.`,
            );
          } else {
            console.log(
              `[SdrEngine] ℹ️ Menção histórica detectada ("${resolvedDirectOperator.citedName || ""}") — mantendo fluxo normal de triagem.`,
            );
          }
        }
      }

      // 🛑 GARANTIA PROGRAMÁTICA DE ABERTURA:
      if (industrialTriage && industrialOpeningPlan) {
        const finalizedOpening = finalizeIndustrialOpeningMessages({
          plan: industrialOpeningPlan,
          aiMessages: aiResult.messagesToSend,
          batchTexts: batchItems.map((i) => i.text),
          batchMessageIds: batchItems.map((i) => i.messageId),
          hasMediaInBatch,
          hasStoreTurn: Boolean(storeTurn),
          isClientDeclinedTurn,
          directOperatorStatus: resolvedDirectOperator?.status || null,
          historyMessages: historyMsgs,
          priorMessages: priorRawMessages,
          extractedData: aiResult.extractedData || null,
          subflow: aiResult.subflow || null,
          now: promptNow,
          aiPersona,
          greeting,
        });
        aiResult.messagesToSend = finalizedOpening.messagesToSend;
        industrialIsGenericGreetingOnly = finalizedOpening.isGenericGreetingOnly;
      } else if (isFirstMessage) {
        const combinedText = batchItems.map((i) => i.text).join(" ").toLowerCase();

        // Checar se o cliente apenas deu oi/saudação ou se já trouxe mídia (PDF/imagem/áudio) ou explicou o que precisa
        const isGenericGreetingOnly =
          !storeTurn &&
          !hasMediaInBatch &&
          !isClientDeclinedTurn &&
          (!resolvedDirectOperator || resolvedDirectOperator.status === "none") &&
          combinedText.replace(/[^a-z0-9]/g, "").length < 25 &&
          !/(embalag|valv|válv|spray|frasc|pote|selad|catal|catál|prec|preç|cota|cotá|orç|orc|sab|comp|prod|inform|duvid|dúvid|maquin|máquin|envas|empacot|datador|peca|peça|assist|boleto|nota|nf|rastreio|pedido|manuten|personalit|falar|atendent|vendedor|consultor|comprovante|pagamento|curriculo|currículo)/.test(combinedText);

        const article = aiPersona.gender === "female" ? "a" : "o";
        const presentationLine = `Eu sou ${article} ${aiPersona.name}, da ${aiPersona.company} 😊`;
        if (isGenericGreetingOnly) {
          // Cliente só cumprimentou — estrutura fixa de 3 balões
          aiResult.messagesToSend = [
            greeting,
            presentationLine,
            "Como posso te ajudar?",
          ];
        } else {
          // Cliente já trouxe conteúdo (foto, produto, texto explicativo).
          // Preserva TODOS os balões que a IA gerou — sem limite de quantidade.
          // Apenas substitui os 2 primeiros por greeting + apresentação obrigatórios.
          aiResult.messagesToSend = [
            greeting,
            presentationLine,
            ...aiResult.messagesToSend, // todos os balões da IA vêm depois
          ];
        }
      }

      // 🛑 SANITIZAÇÃO DE RISADAS: Substitui automaticamente qualquer "Hahaha" ou "hahaha" por "kkkkk"
      if (aiResult && aiResult.messagesToSend) {
        aiResult.messagesToSend = aiResult.messagesToSend.map((msg) =>
          msg
            .replace(/\bHahaha+\b/g, "kkkkk")
            .replace(/\bhahaha+\b/g, "kkkkk")
            .replace(/\bHaha+\b/g, "kkkk")
            .replace(/\bhaha+\b/g, "kkkk")
        );
      }

      // 7. Determinar a Mensagem Citada (Quoted Message) com base nas 3 regras
      let targetQuoteItem: QueuedMessageItem | null = null;

      // Regra 1 (Programática Garantida): Se o lote contiver Áudio, Imagem ou PDF, cita a mídia!
      const mediaItem = batchItems.find((i) => i.mediaType === "audio" || i.mediaType === "image" || i.mediaType === "document");
      if (mediaItem && mediaItem.rawMsg) {
        targetQuoteItem = mediaItem;
      } else if (aiResult.quoteMessageId) {
        // Regra 2 (IA): Citação de pergunta espontânea do cliente
        const matchedItem = batchItems.find((i) => i.messageId === aiResult.quoteMessageId);
        if (matchedItem && matchedItem.rawMsg) {
          targetQuoteItem = matchedItem;
        }
      }

      // Regra 3 (Garantia de Citação): Se não houver citação de mídia/específica, cita a última mensagem do cliente no lote!
      if (!targetQuoteItem && batchItems.length > 0) {
        const lastItemWithMsg = [...batchItems].reverse().find(i => i.rawMsg);
        if (lastItemWithMsg) {
          targetQuoteItem = lastItemWithMsg;
        }
      }


      // 8. Atualizar dados coletados no banco
      const updatedCollectedData = { ...existingCollectedData };

      // Se o lote enviou um CNPJ matematicamente inválido, expurgar qualquer tentativa da IA de preencher CNPJ ou Empresa
      if (detectedCnpjCandidate) {
        const cnpjCheck = fetchedCnpjInfo || (await fetchCnpjInfo(detectedCnpjCandidate));
        if (!cnpjCheck.valid && aiResult.extractedData) {
          delete aiResult.extractedData["CNPJ OU CPF"];
          delete aiResult.extractedData["CNPJ"];
          delete aiResult.extractedData["EMPRESA"];
          if (!industrialTriage) {
            delete updatedCollectedData["CNPJ OU CPF"];
            delete updatedCollectedData["CNPJ"];
            delete updatedCollectedData["EMPRESA"];
          }
        }
      }

      if (aiResult.extractedData) {
        for (const [k, rawV] of Object.entries(aiResult.extractedData)) {
          const v = String(rawV || "").trim();
          const lowerV = v.toLowerCase();

          // Ignorar valores vazios, placeholders e instruções de manter
          if (!v) continue;
          if (lowerV.includes("mantem") || lowerV.includes("mantém")) continue;
          if (lowerV.includes("aguardando")) continue;
          if (lowerV === "n/a" || lowerV === "-" || lowerV === "nenhum" || lowerV === "nenhuma") continue;
          if (lowerV.includes("não informado") || lowerV.includes("nao informado")) continue;

          // Impedir que apelidos/status de perfil do WhatsApp ("Em Reuniao", ".", números, e-mails) virem NOME COMPLETO
          if (industrialTriage && k === "NOME COMPLETO" && !isValidIndustrialPersonName(v)) {
            console.log(`[SdrEngine] 🛡️ Ignorado NOME COMPLETO inválido/apelido de perfil: "${v}"`);
            continue;
          }
          // Evitar que booleans ou respostas de confirmação ("sim"/"true") sobrescrevam o nome real da empresa ou CNPJ
          if (k === "EMPRESA") {
            if (["true", "false", "sim", "nao", "não"].includes(lowerV)) {
              console.log(`[SdrEngine] 🛡️ Ignorada tentativa da IA de preencher EMPRESA com resposta booleana: "${v}"`);
              continue;
            }
            const sanitizedCompany = sanitizeKnownCompanyName(v);
            if (!sanitizedCompany) continue;
            updatedCollectedData[k] = { value: sanitizedCompany, status: "filled" };
            continue;
          }
          if ((k === "CNPJ" || k === "CNPJ OU CPF") && ["true", "false", "sim", "nao", "não"].includes(lowerV)) {
            console.log(`[SdrEngine] 🛡️ Ignorada tentativa da IA de preencher CNPJ com resposta booleana: "${v}"`);
            continue;
          }
          // Na Valem, nunca salvar "CPF" literal ou número de 11 dígitos no campo CNPJ.
          // Na Tecfag, aceitamos tanto CNPJ (14 dígitos) quanto CPF (11 dígitos), mas bloqueamos a palavra "CPF" sem números.
          if (
            tenantId === "valem" &&
            (k === "CNPJ" || k === "CNPJ OU CPF") &&
            (v.trim().toUpperCase() === "CPF" || v.replace(/\D/g, "").length === 11)
          ) {
            console.log(`[SdrEngine] 🛡️ Bloqueado preenchimento de CNPJ com CPF no tenant valem: "${v}"`);
            continue;
          }
          if (
            industrialTriage &&
            (k === "CNPJ" || k === "CNPJ OU CPF") &&
            v.trim().toUpperCase() === "CPF"
          ) {
            continue;
          }
          if (
            industrialTriage &&
            (k === "CNPJ" || k === "CNPJ OU CPF") &&
            shouldBlockInvalidIndustrialDocumentPersistence(
              v,
              Number(metaState.invalidDocRetryCount || 0),
            )
          ) {
            console.log(
              `[SdrEngine] 🛡️ Bloqueado salvamento de CPF/CNPJ inválido (módulo 11) na 1ª tentativa em ${k}: "${v}"`,
            );
            continue;
          }
          if (
            (k === "CNPJ" || k === "CNPJ OU CPF") &&
            isTenantOwnCnpj(tenantId, v)
          ) {
            console.log(
              `[SdrEngine] 🛡️ Bloqueado salvamento do CNPJ próprio do tenant (${tenantId}) em ${k}: "${v}"`,
            );
            continue;
          }
          if (k === "EMPRESA" && isTenantOwnCompanyName(tenantId, v)) {
            console.log(
              `[SdrEngine] 🛡️ Bloqueado salvamento da razão social própria do tenant (${tenantId}) em EMPRESA: "${v}"`,
            );
            continue;
          }
          if (
            industrialTriage &&
            (k === "MÁQUINA / PEÇA / INTERESSE" ||
              k === "MÁQUINA DE INTERESSE" ||
              k === "SOLICITAÇÃO" ||
              k === "PRODUTO DE INTERESSE") &&
            (isNonDemandInterestPlaceholder(v) || isMetaOperationalInterestPlaceholder(v))
          ) {
            console.log(`[SdrEngine] 🛡️ Ignorado meta-rótulo de recusa/operacional em ${k}: "${v}"`);
            continue;
          }
          if (
            industrialTriage &&
            k === "MÁQUINA / PEÇA / INTERESSE" &&
            shouldPreserveRichMultiMachineInterest(
              updatedCollectedData[k]?.value,
              v,
              combinedBatchText,
            )
          ) {
            console.log(
              `[SdrEngine] 🛡️ Preservado interesse multi-máquina/linha integrada ("${updatedCollectedData[k]?.value}") contra truncamento para "${v}".`,
            );
            continue;
          }
          if (
            industrialTriage &&
            k === "VOLUME / PRODUÇÃO" &&
            isVagueIndustrialProductionValue(v)
          ) {
            console.log(`[SdrEngine] 🛡️ Ignorado VOLUME / PRODUÇÃO excessivamente vago: "${v}"`);
            continue;
          }
          updatedCollectedData[k] = { value: v, status: "filled" };
        }
      }

      const extractedCompanyMatchedKnown =
        industrialTriage &&
        knownClient &&
        knownClientConfirmation !== "rejected" &&
        doesExtractedCompanyMatchKnownClient(updatedCollectedData["EMPRESA"]?.value, knownClient);

      if (
        industrialTriage &&
        knownClient &&
        (knownClientConfirmation === "confirmed" || extractedCompanyMatchedKnown)
      ) {
        knownClientConfirmation = "confirmed";
        const enriched = applyKnownClientConfirmationToData(updatedCollectedData, knownClient);
        Object.assign(updatedCollectedData, enriched);
      }

      const allCycleBotMessages = historyMsgs
        .filter((m) => m.senderType === "bot")
        .map((m) => String(m.content || ""));
      const allCycleClientMessages = [
        ...historyMsgs
          .filter((m) => m.senderType === "client")
          .map((m) => String(m.content || "")),
        combinedBatchText,
      ];

      // 8.0.0.1 Revenda / Licitação: revendedor não produz nem embala produto próprio — não travar em questionário de aplicação/volume
      if (
        industrialTriage &&
        !isClientDeclinedTurn &&
        (isResaleOrTenderCommercialRequest(combinedBatchText) ||
          allCycleClientMessages.some((m) => isResaleOrTenderCommercialRequest(m)))
      ) {
        if (!collectedValue(updatedCollectedData, "RAMO / O QUE EMBALA")) {
          updatedCollectedData["RAMO / O QUE EMBALA"] = {
            value: "Revenda / Licitação",
            status: "filled",
          };
        }
        if (!collectedValue(updatedCollectedData, "VOLUME / PRODUÇÃO")) {
          updatedCollectedData["VOLUME / PRODUÇÃO"] = {
            value: "A definir com especialista (Revenda)",
            status: "filled",
          };
        }
      }

      // 8.0.0 Captura imediata de "não tenho / não sei" em VOLUME / PRODUÇÃO para nunca insistir em loop
      if (
        industrialTriage &&
        !isClientDeclinedTurn &&
        !collectedValue(updatedCollectedData, "VOLUME / PRODUÇÃO") &&
        (isClientUnableOrRefusingProduction(combinedBatchText) ||
          (botAlreadyAskedMissingField(allCycleBotMessages, "production") &&
            allCycleClientMessages.some((m) => isClientUnableOrRefusingProduction(m))))
      ) {
        updatedCollectedData["VOLUME / PRODUÇÃO"] = {
          value: "A definir com especialista",
          status: "filled",
        };
        console.log(
          `[SdrEngine] ✅ VOLUME / PRODUÇÃO preenchido como "A definir com especialista" (${conversationId}: cliente sem estimativa/resistiu).`,
        );
      }

      // 8.0.1 Enriquecimento pós-extração de CNPJ (ex.: cliente informou CNPJ por ÁUDIO, IMAGEM ou PDF)
      if (!detectedCnpjCandidate) {
        let extractedDocRaw = String(
          updatedCollectedData["CNPJ OU CPF"]?.value || updatedCollectedData["CNPJ"]?.value || "",
        ).trim();
        let extractedDocDigits = extractedDocRaw.replace(/\D/g, "");
        if (industrialTriage && extractedDocDigits.length !== 14 && aiResult.mediaDescription) {
          const descCnpj = extractValidCnpjFromDocumentText(
            aiResult.mediaDescription,
            tenantOwnCnpjOptions,
          );
          if (descCnpj) {
            extractedDocRaw = descCnpj;
            extractedDocDigits = descCnpj.replace(/\D/g, "");
            updatedCollectedData["CNPJ OU CPF"] = { value: descCnpj, status: "filled" };
            console.log(
              `[SdrEngine] 📄 CNPJ recuperado via mediaDescription (${conversationId}): ${descCnpj}`,
            );
          }
        }
        const hasCompanyAlready = Boolean(
          updatedCollectedData["EMPRESA"]?.value &&
            String(updatedCollectedData["EMPRESA"].value).trim() !== "" &&
            !String(updatedCollectedData["EMPRESA"].value).toLowerCase().includes("aguardando"),
        );
        if (
          extractedDocDigits.length === 14 &&
          !isTenantOwnCnpj(tenantId, extractedDocDigits) &&
          (!hasCompanyAlready || !fetchedCnpjInfo)
        ) {
          try {
            const audioCnpjInfo = await fetchCnpjInfo(extractedDocDigits);
            fetchedCnpjInfo = audioCnpjInfo;
            if (audioCnpjInfo.valid) {
              if (audioCnpjInfo.cnpjFormatted) {
                updatedCollectedData["CNPJ OU CPF"] = {
                  value: audioCnpjInfo.cnpjFormatted,
                  status: "filled",
                };
              }
              const cleanAudioCompany = sanitizeKnownCompanyName(audioCnpjInfo.razaoSocial);
              if (
                cleanAudioCompany &&
                !hasCompanyAlready &&
                !isTenantOwnCompanyName(tenantId, cleanAudioCompany)
              ) {
                updatedCollectedData["EMPRESA"] = {
                  value: cleanAudioCompany,
                  status: "filled",
                };
              }
              if (audioCnpjInfo.details) {
                updatedCollectedData._RECEITA_FEDERAL = {
                  ...(typeof updatedCollectedData._RECEITA_FEDERAL === "object" &&
                  updatedCollectedData._RECEITA_FEDERAL
                    ? updatedCollectedData._RECEITA_FEDERAL
                    : {}),
                  razaoSocial: audioCnpjInfo.details.razaoSocial || audioCnpjInfo.razaoSocial || "",
                  nomeFantasia:
                    audioCnpjInfo.details.nomeFantasia || audioCnpjInfo.nomeFantasia || "",
                  capitalSocial: audioCnpjInfo.details.capitalSocial || "",
                  porte: audioCnpjInfo.details.porte || "",
                  cnaePrincipal: audioCnpjInfo.details.cnaePrincipal || "",
                };
                if (convCheck?.contactId) {
                  await syncContactDataFromTriage(
                    tenantId,
                    convCheck.contactId,
                    updatedCollectedData,
                    audioCnpjInfo.details,
                  );
                }
              }
            }
          } catch (audioCnpjErr: any) {
            console.warn(
              "[SdrEngine] Aviso ao consultar Receita Federal pós-extração (áudio/mídia):",
              audioCnpjErr?.message || audioCnpjErr,
            );
          }
        }
      }

      if (
        industrialTriage &&
        resolvedDirectOperator?.status === "matched" &&
        resolvedDirectOperator.operator &&
        !collectedValue(
          updatedCollectedData,
          "MÁQUINA / PEÇA / INTERESSE",
          "SOLICITAÇÃO",
          "QUAL O TIPO DE PRODUTO?",
          "PRODUTO DE INTERESSE"
        )
      ) {
        updatedCollectedData["SOLICITAÇÃO"] = {
          value: `Solicitou falar diretamente com ${resolvedDirectOperator.operator.name}`,
          status: "filled",
        };
      }

      // 8.1 Verificação da presença dos Dados Vitais
      const nameVal = updatedCollectedData["NOME COMPLETO"]?.value || "";
      const companyVal = updatedCollectedData["EMPRESA"]?.value || "";
      // Suporta tanto a chave nova "CNPJ" quanto "CNPJ OU CPF"
      const cnpjVal = updatedCollectedData["CNPJ"]?.value || updatedCollectedData["CNPJ OU CPF"]?.value || "";
      const productVal =
        updatedCollectedData["MÁQUINA / PEÇA / INTERESSE"]?.value ||
        updatedCollectedData["QUAL O TIPO DE PRODUTO?"]?.value ||
        updatedCollectedData["PRODUTO DE INTERESSE"]?.value ||
        "";

      const hasName = Boolean(nameVal && nameVal.trim() !== "" && !nameVal.toLowerCase().includes("aguardando"));
      const hasCompany = Boolean(companyVal && companyVal.trim() !== "" && !companyVal.toLowerCase().includes("aguardando"));
      const cnpjClean = cnpjVal.replace(/\D/g, "");
      const hasCnpj = Boolean(
        cnpjVal &&
        cnpjVal.trim() !== "" &&
        !cnpjVal.toLowerCase().includes("aguardando") &&
        !cnpjVal.toLowerCase().includes("invalido") &&
        cnpjVal.trim().toUpperCase() !== "CPF" &&
        (tenantId === "tecfag" ? cnpjClean.length === 11 || cnpjClean.length === 14 : cnpjClean.length !== 11)
      );
      const hasProduct = Boolean(
        productVal &&
        productVal.trim() !== "" &&
        !productVal.toLowerCase().includes("aguardando") &&
        (!industrialTriage || !isNonDemandInterestPlaceholder(productVal)),
      );

      // Todos os dados essenciais para o CRM foram efetivamente fornecidos pelo cliente?
      const hasVitalInformation = hasName && (hasCompany || hasCnpj) && hasProduct;

      // Contagem de campos preenchidos (usada no metadata do flowState)
      const filledCount = Object.entries(updatedCollectedData).filter(
        ([key, entry]: [string, any]) => !key.startsWith("_") && entry?.value && !String(entry.value).toLowerCase().includes("aguardando")
      ).length || [hasName, hasCompany || hasCnpj, hasProduct].filter(Boolean).length;

      // Resolver estágio do Kanban SDR (9 colunas) e Sub-Funil de Fluxos (9 sub-funis)
      const cycleMediaDescription = [
        ...historyMsgs
          .filter((m) => m.senderType === "client" && m.mediaInterpretation)
          .slice(-4)
          .map((m) => String(m.mediaInterpretation || "").trim()),
        aiResult.mediaDescription ? String(aiResult.mediaDescription).trim() : "",
      ]
        .filter(Boolean)
        .join("\n") || null;
      const routeInput = {
        text: combinedBatchText,
        mediaDescription: cycleMediaDescription,
        aiSubflow: aiResult.subflow,
        aiFunnelStage: aiResult.funnelStage,
        aiTargetFunnel: aiResult.targetFunnel,
        collectedData: updatedCollectedData,
        existingStage: metaState.funnelStage || "triagem",
        existingFunnel: metaState.targetFunnel || null,
        existingSubflow: metaState.subflow || null,
        directOperator: resolvedDirectOperator,
      };
      let industrialRoute = industrialTriage ? resolveIndustrialRoute(routeInput) : null;
      // Coerção determinística de encerramento informativo (caso Anna Cler):
      // se o próprio Fagner já direcionou para `adm@tecfag.com.br` (fornecedores/parceria) ou Sólides
      // (currículos) sem pergunta pendente, garante `5C_COMPRAS` / `5B_CURRICULO` + `isCompleted = true`,
      // evitando que o atendimento fique preso em `collecting` com outro funil (ex.: Financeiro) ou abra card.
      if (
        industrialTriage &&
        industrialRoute &&
        !isIndustrialInformativeSubflow(industrialRoute.subflow)
      ) {
        const botInformativeSubflow = detectInformativeSubflowFromBotMessages(aiResult.messagesToSend);
        if (botInformativeSubflow) {
          const targetInfFunnel: IndustrialRoute["targetFunnel"] =
            botInformativeSubflow === "5C_COMPRAS" ? "Compras / Fornecedores" : "Currículos";
          console.log(
            `[SdrEngine] 🛡️ Coerção informativa determinística (${conversationId}): ${industrialRoute.subflow || "null"} -> ${botInformativeSubflow} (bot já direcionou para canal oficial).`,
          );
          industrialRoute = {
            subflow: botInformativeSubflow,
            funnelStage: "outros",
            targetFunnel: targetInfFunnel,
            needsReview: false,
            reason: "intent",
          };
          updatedCollectedData["SETOR / FUNIL DE DESTINO"] = {
            value: targetInfFunnel,
            status: "filled",
          };
          aiResult.isCompleted = true;
        }
      }
      // Preserva setor comercial já conhecido quando o cliente apenas pede reenvio de vídeo/mídia que não abriu (caso PORTARIA)
      if (
        industrialTriage &&
        industrialRoute &&
        industrialRoute.targetFunnel === INDUSTRIAL_REVIEW_FUNNEL &&
        isVideoResendOrMediaNotOpeningRequest(combinedBatchText)
      ) {
        const priorKnownFunnel = normalizeIndustrialFunnel(
          metaState.targetFunnel || knownClient?.lastSector || "",
        );
        if (
          priorKnownFunnel &&
          priorKnownFunnel !== INDUSTRIAL_REVIEW_FUNNEL &&
          ["Máquinas", "Personnalité", "Peças", "Assistência Técnica", "Pós-Venda"].includes(priorKnownFunnel)
        ) {
          const preservedMap = {
            Personnalité: { subflow: "PERSONNALITE" as const, stage: "personalite" as const },
            Máquinas: { subflow: "MAQUINAS" as const, stage: "maquinas" as const },
            Peças: { subflow: "PECAS" as const, stage: "pecas" as const },
            "Assistência Técnica": { subflow: "3_AT" as const, stage: "assistencia_tecnica" as const },
            "Pós-Venda": { subflow: "4A_RASTREAR" as const, stage: "pos_venda" as const },
          } as const;
          const preserved = preservedMap[priorKnownFunnel as keyof typeof preservedMap];
          if (preserved) {
            industrialRoute = {
              ...industrialRoute,
              subflow: preserved.subflow,
              funnelStage: preserved.stage,
              targetFunnel: priorKnownFunnel as IndustrialRoute["targetFunnel"],
              needsReview: false,
              reason: "previous_route",
            };
          }
        }
      }
      let machineDecision: MachineDecision | undefined;
      let finalSubflowValidation: FinalSubflowValidationResult | undefined;

      // Validação semântica final no fechamento (Decisão 1):
      // antes de abrir Aprovação SDR ou rodar o Decisor de Catálogo, audita o diálogo completo
      // para corrigir desvios clássicos (cotação c/ PIX -> Financeiro, esteira transportadora -> Pós-Venda,
      // "embalar peças de carro" -> Peças, defeito técnico -> Peças, manutenção de terceiros -> 3_AT_TERCEIROS,
      // fornecedor/prestador/parceria -> 5C_COMPRAS, currículo -> 5B_CURRICULO).
      // Também audita imediatamente se a resposta do LLM tentou agendar/anotar visita ou prometer
      // verificar disponibilidade de agenda (pegando parcerias/fornecedores disfarçados já no 1º turno).
      const hasVisitViolationInTurn =
        industrialTriage && hasVisitSchedulingOrAvailabilityViolation(aiResult.messagesToSend);
      if (
        industrialTriage &&
        industrialRoute &&
        !signal?.aborted &&
        ((assessIndustrialReadiness(industrialRoute, updatedCollectedData).ready &&
          aiResult.isCompleted === true &&
          !hasPendingTriageQuestion(aiResult.messagesToSend)) ||
          (hasVisitViolationInTurn && !isIndustrialInformativeSubflow(industrialRoute.subflow)))
      ) {
        const excerptLines = [
          ...historyMsgs
            .slice(-14)
            .map((m) => {
              const base = String(m.content || "").slice(0, 350);
              const mediaNote =
                m.senderType === "client" && m.mediaInterpretation
                  ? ` [Mídia: ${String(m.mediaInterpretation).slice(0, 220)}]`
                  : "";
              return `${m.senderType === "client" ? "Cliente" : aiPersona.name}: ${base}${mediaNote}`;
            }),
          `Cliente: ${combinedBatchText.slice(0, 600)}${aiResult.mediaDescription ? ` [Mídia: ${String(aiResult.mediaDescription).slice(0, 220)}]` : ""}`,
        ].join("\n");
        const finalAudit = await validateFinalIndustrialSubflow({
          tenantId,
          conversationId,
          currentRoute: industrialRoute,
          collectedData: updatedCollectedData,
          conversationExcerpt: excerptLines,
          botClosingMessages: aiResult.messagesToSend,
          signal,
        });
        finalSubflowValidation = finalAudit.validation;
        if (finalAudit.validation.applied) {
          console.log(
            `[SdrEngine] 🛡️ Auditoria final corrigiu setor (${conversationId}): ${finalAudit.validation.originalSubflow} -> ${finalAudit.validation.validatedSubflow} (conf=${finalAudit.validation.confidence}, motivo=${finalAudit.validation.reason})`,
          );
          industrialRoute = finalAudit.route;
          if (isIndustrialInformativeSubflow(finalAudit.route.subflow)) {
            aiResult.isCompleted = true;
          }
        }
      }

      if (industrialRoute && ["MAQUINAS", "PERSONNALITE"].includes(industrialRoute.subflow || "")
        && !(assessIndustrialReadiness(industrialRoute, updatedCollectedData).ready && aiResult.isCompleted === true && !hasPendingTriageQuestion(aiResult.messagesToSend))) {
        try {
          const blocked = await lookupIndustrialBlockedFamily(tenantId, collectedValue(updatedCollectedData, "MÁQUINA / PEÇA / INTERESSE") || combinedBatchText);
          if (blocked) { machineDecision = blocked; industrialRoute = applyMachineDecision(industrialRoute, blocked); }
        } catch { /* Indisponibilidade não autoriza encaminhamento automático. */ }
      }
      if (industrialRoute && ["MAQUINAS", "PERSONNALITE"].includes(industrialRoute.subflow || "")
        && assessIndustrialReadiness(industrialRoute, updatedCollectedData).ready && aiResult.isCompleted === true
        && !hasPendingTriageQuestion(aiResult.messagesToSend) && !signal?.aborted) {
        try {
          machineDecision = await runIndustrialDecisor(tenantId, conversationId, {
            interest: collectedValue(updatedCollectedData, "MÁQUINA / PEÇA / INTERESSE", "PRODUTO DE INTERESSE"),
            application: collectedValue(updatedCollectedData, "RAMO / O QUE EMBALA"),
            production: collectedValue(updatedCollectedData, "VOLUME / PRODUÇÃO"),
            customerContext: [...historyMsgs.filter((message) => message.senderType === "client").map((message) => message.content || ""), combinedBatchText].join("\n"),
            capitalSocial: parseIndustrialCapital((updatedCollectedData as Record<string, any>)._RECEITA_FEDERAL?.capitalSocial),
          }, signal);
        } catch {
          machineDecision = { status: "review", machineId: null, line: null, confidence: 0, method: "rule", reason: "decisor_unavailable", catalogRevision: 0 };
        }
        industrialRoute = applyMachineDecision(industrialRoute, machineDecision);
      }
      let stageAndFunnel = industrialRoute || resolveLegacySdrStageAndFunnel({ ...routeInput, existingFunnel: metaState.targetFunnel || "Máquinas" });
      let industrialReadiness = industrialRoute ? assessIndustrialReadiness(industrialRoute, updatedCollectedData) : null;
      const clientRescheduledNow = industrialTriage ? isClientReschedulingTurn(combinedBatchText) : false;

      const hasMatchedBlockedFamilyInTurn = Boolean(
        machineDecision?.status === "not_offered" ||
          knowledgeContext.includes("🚫 FAMÍLIA / EQUIPAMENTO NÃO COMERCIALIZADO DETECTADO"),
      );
      const hasCatalogMatchesInTurn = Boolean(
        knowledgeContext.includes("🏭 ") &&
          !knowledgeContext.includes("NENHUMA máquina do catálogo oficial correspondeu"),
      );
      const portfolioGuardPendingKnownCompany =
        knownClient &&
        knownClientConfirmation === "pending" &&
        isValidKnownCompanyName(knownClient.companyName)
          ? knownClient.companyName
          : null;
      if (industrialTriage && industrialRoute && !isClientDeclinedTurn && !useVtexDirectReply) {
        const portfolioGuard = guardIndustrialPortfolioDenial({
          messages: aiResult.messagesToSend,
          hasMatchedBlockedFamily: hasMatchedBlockedFamilyInTurn,
          subflow: industrialRoute.subflow,
          missingFields: industrialReadiness?.missing || [],
          collectedData: updatedCollectedData,
          knownCompanyToConfirm: portfolioGuardPendingKnownCompany,
          hasCatalogMatches: hasCatalogMatchesInTurn,
        });
        if (portfolioGuard.intercepted) {
          console.warn(
            `[SdrEngine][${tenantId}] 🛡️ Guarda anti-negativa de portfólio interceptou resposta indevida (${conversationId}): ${portfolioGuard.reasons.join(", ")}`,
          );
          aiResult.messagesToSend = portfolioGuard.messages;
          aiResult.messageQuotes = [];
          aiResult.quoteMessageId = null;
          if (portfolioGuard.shouldForceSpecialistReview) {
            industrialRoute = {
              subflow: "5A_CLIENTE",
              funnelStage: "outros",
              targetFunnel: INDUSTRIAL_REVIEW_FUNNEL,
              needsReview: true,
              reason: "specialist_review",
            };
            stageAndFunnel = industrialRoute;
            industrialReadiness = assessIndustrialReadiness(industrialRoute, updatedCollectedData);
          }
        }
      }

      // 📲 Resolução determinística + Gemini da migração sob demanda Site → WhatsApp no meio da triagem:
      // - No Site, se o cliente pedir WhatsApp/zap/telefone/ligação: Fagner oferece mandar msg no WhatsApp primeiro.
      // - Se o cliente confirmar ("sim", "pode mandar", ou informar o telefone após oferta): executa migração mid-triage!
      // - Se recusar WhatsApp insistindo em ligação telefônica: escala p/ revisão humana SDR (`5A_CLIENTE`).
      let siteMigrationAction:
        | "offer_whatsapp"
        | "confirm_whatsapp"
        | "decline_stay_site"
        | "insist_phone_call"
        | null = null;
      let siteMigrationProvidedPhone: string | null = null;
      if (industrialTriage && isSiteChannelTurn && !isClientDeclinedTurn) {
        const rawProvided =
          aiResult.siteWhatsappMigration?.providedPhone ||
          extractSitePhoneCandidate(combinedBatchText);
        if (rawProvided) {
          const cleanProvided = extractSitePhoneCandidate(rawProvided) || rawProvided;
          if (cleanProvided) {
            siteMigrationProvidedPhone = cleanProvided;
            if (!updatedCollectedData["TELEFONE"]?.value) {
              updatedCollectedData["TELEFONE"] = { value: cleanProvided, status: "filled" };
            }
          }
        }
        const aiMigIntent = aiResult.siteWhatsappMigration?.intent || null;
        if (siteMigrationOfferPendingBeforeTurn) {
          if (aiMigIntent === "insist_phone_call" || isExplicitPhoneCallInsistence(combinedBatchText)) {
            siteMigrationAction = "insist_phone_call";
          } else if (
            aiMigIntent === "confirm_whatsapp" ||
            isExplicitWhatsappMigrationConfirmation(combinedBatchText) ||
            (!knownSitePhoneRaw && Boolean(siteMigrationProvidedPhone))
          ) {
            siteMigrationAction = "confirm_whatsapp";
          } else if (aiMigIntent === "decline_stay_site") {
            siteMigrationAction = "decline_stay_site";
          } else if (aiMigIntent === "offer_whatsapp") {
            siteMigrationAction = "offer_whatsapp";
          }
        } else {
          const hasKnownOrProvidedPhone = Boolean(knownSitePhoneRaw || siteMigrationProvidedPhone);
          if (aiMigIntent === "insist_phone_call" || isExplicitPhoneCallInsistence(combinedBatchText)) {
            siteMigrationAction = "insist_phone_call";
          } else if (
            hasKnownOrProvidedPhone &&
            (aiMigIntent === "confirm_whatsapp" || isDirectWhatsappCallCommand(combinedBatchText))
          ) {
            siteMigrationAction = "confirm_whatsapp";
          } else if (
            aiMigIntent === "offer_whatsapp" ||
            aiMigIntent === "confirm_whatsapp" ||
            isSiteChannelMigrationOrCallRequest(combinedBatchText)
          ) {
            siteMigrationAction = "offer_whatsapp";
          }
        }
      }
      const isSiteWhatsappMigrationFlowTurn =
        siteMigrationAction === "offer_whatsapp" || siteMigrationAction === "confirm_whatsapp";

      // W10.3 (caso Caio, R$ 89k): quando um lead conhecido ou com dados substanciais reagenda
      // ("Na segunda nos falamos") e o bot promete retorno do especialista ("Já vou deixar tudo
      // registrado para nosso especialista. Ele te procura na segunda-feira..."), promove para
      // Aprovação SDR (`client_rescheduled_callback`) em vez de deixar o lead congelado em `collecting`.
      const rescheduledCallbackPromised = Boolean(
        industrialTriage &&
          industrialRoute &&
          clientRescheduledNow &&
          !isClientDeclinedTurn &&
          !isSiteWhatsappMigrationFlowTurn &&
          !isIndustrialInformativeSubflow(industrialRoute.subflow) &&
          (claimsIndustrialHandoffEffect(aiResult.messagesToSend) ||
            claimsBotSpecialistCallback(aiResult.messagesToSend)) &&
          (Boolean(knownClient) ||
            Boolean(industrialReadiness?.ready) ||
            (hasProduct && (hasName || hasCompany || hasCnpj))),
      );
      if (rescheduledCallbackPromised && industrialRoute) {
        console.log(
          `[SdrEngine] 🛟 Reagendamento de lead qualificado/conhecido com promessa de especialista (${conversationId}) → promovendo para Aprovação SDR (client_rescheduled_callback).`,
        );
        aiResult.isCompleted = true;
        if (!industrialReadiness?.ready) {
          industrialRoute = {
            subflow: industrialRoute.subflow || "5A_CLIENTE",
            funnelStage: industrialRoute.funnelStage || "outros",
            targetFunnel: industrialRoute.targetFunnel || INDUSTRIAL_REVIEW_FUNNEL,
            needsReview: true,
            reason: "specialist_review",
          };
          stageAndFunnel = industrialRoute;
          industrialReadiness = assessIndustrialReadiness(industrialRoute, updatedCollectedData);
        }
      }

      // Escalonamento garantido para Análise e revisão humana (fim do loop/purgatório):
      // Aciona sempre que o cliente recusa/não consegue informar dados, é recorrente pedindo preço/proposta/Pix,
      // pede ligação/contato por celular (no WhatsApp, ou no Site após insistir em ligação recusando WhatsApp),
      // encaminha contato/vCard de comprador ou terceiro, Gemini sinaliza `escalateToHumanReview`, ou o bot tenta
      // encerrar um lead comercial substancial sem pergunta.
      let detectedThirdPartyReferral: ThirdPartyContactReferral | null = null;
      let nextInvalidDocRetryCount = Number(metaState.invalidDocRetryCount || 0);
      let nextLastInvalidDocDigits: string | null =
        typeof metaState.lastInvalidDocDigits === "string" ? metaState.lastInvalidDocDigits : null;
      let invalidDocRetryPromptedThisTurn = false;
      let preserveSubflowOnDocumentTypoEscalation = false;
      if (
        industrialTriage &&
        industrialRoute &&
        !isClientDeclinedTurn &&
        !clientRescheduledNow &&
        !isSiteWhatsappMigrationFlowTurn &&
        !isIndustrialInformativeSubflow(industrialRoute.subflow) &&
        industrialRoute.reason !== "direct_operator_requested"
      ) {
        // W10.6 + W12 / C-4 (Jhonatan, Luiz Carlos, CLAUDEMIR 886.460.709-53):
        // Se o documento ainda falta porque o cliente digitou CPF/CNPJ com dígito inválido ou faltante,
        // solicita conferência na 1ª tentativa (ou numa nova tentativa com dígitos distintos até 2x),
        // e impede o bot de afirmar falsamente "Anotei seu CPF" quando o documento foi reprovado no mod-11.
        const invalidDocCandidate =
          industrialReadiness &&
          !industrialReadiness.ready &&
          industrialReadiness.missing.includes("document")
            ? detectInvalidDocumentCandidateInText(combinedBatchText, {
                botAskedDocumentRecently: botAlreadyAskedExplicitDocumentNumber(allCycleBotMessages),
              })
            : null;
        const isDistinctNewInvalidDoc =
          Boolean(invalidDocCandidate) &&
          Boolean(nextLastInvalidDocDigits) &&
          invalidDocCandidate!.digits !== nextLastInvalidDocDigits;
        const shouldPromptInvalidDocRetry =
          Boolean(invalidDocCandidate) &&
          (nextInvalidDocRetryCount < 1 || (isDistinctNewInvalidDoc && nextInvalidDocRetryCount < 2));

        if (invalidDocCandidate && shouldPromptInvalidDocRetry) {
          invalidDocRetryPromptedThisTurn = true;
          nextInvalidDocRetryCount += 1;
          nextLastInvalidDocDigits = invalidDocCandidate.digits;
          aiResult.isCompleted = false;
          for (const docKey of ["CNPJ OU CPF", "CNPJ"] as const) {
            const currentDocVal = updatedCollectedData[docKey]?.value;
            if (currentDocVal && !isValidTriageDocument(currentDocVal)) {
              delete updatedCollectedData[docKey];
            }
          }
          const askedToVerifyDoc = messagesAskToVerifyInvalidDocument(aiResult.messagesToSend);
          if (
            !askedToVerifyDoc ||
            !hasPendingTriageQuestion(aiResult.messagesToSend) ||
            claimsIndustrialHandoffEffect(aiResult.messagesToSend)
          ) {
            aiResult.messagesToSend = [
              `Conferi aqui o ${invalidDocCandidate.kind.toUpperCase()} informado (${invalidDocCandidate.digits}) e parece que faltou ou trocou algum dígito na digitação. Consegue conferir e me enviar novamente para eu seguir com o seu atendimento?`,
            ];
            aiResult.messageQuotes = [];
            aiResult.quoteMessageId = null;
          }
          console.log(
            `[SdrEngine] 🔎 Documento inválido detectado (${conversationId}, ${invalidDocCandidate.kind}=${invalidDocCandidate.digits}) — solicitando conferência (tentativa ${nextInvalidDocRetryCount}) preservando subfluxo ${industrialRoute.subflow}.`,
          );
        } else if (invalidDocCandidate && messagesFalselyConfirmInvalidDocument(aiResult.messagesToSend)) {
          // Cliente insistiu no mesmo documento inválido após aviso anterior: nunca confirmar falsamente "Anotei seu CPF"
          aiResult.messagesToSend = [
            `Conferi novamente o ${invalidDocCandidate.kind.toUpperCase()} (${invalidDocCandidate.digits}) e o dígito verificador ainda consta como inválido no sistema. Vou encaminhar seu atendimento mesmo assim para nossa equipe validar o cadastro com você!`,
          ];
          aiResult.messageQuotes = [];
          aiResult.quoteMessageId = null;
          preserveSubflowOnDocumentTypoEscalation = true;
        }

        const directBatchReferral = extractThirdPartyContactReferral(combinedBatchText);
        const priorCycleReferral =
          !directBatchReferral &&
          allCycleClientMessages.length >= 2 &&
          /^(?:sim|pode\s+seguir|pode\s+chamar|pode\s+sim|ok|combinado|claro|beleza|fale\s+com\s+el[ea]|entra\s+em\s+contato)[!.\s]*$/i.test(
            combinedBatchText.trim(),
          )
            ? allCycleClientMessages
                .slice(0, -1)
                .reverse()
                .map((m) => extractThirdPartyContactReferral(m))
                .find((r): r is ThirdPartyContactReferral => Boolean(r)) || null
            : null;
        detectedThirdPartyReferral = directBatchReferral || priorCycleReferral;

        const llmRequestedEscalation =
          aiResult.escalateToHumanReview === true || siteMigrationAction === "insist_phone_call";
        const clientRefusedOrRequestedCallback =
          isClientRefusingAdditionalQualification(combinedBatchText) ||
          (Boolean(industrialReadiness && !industrialReadiness.ready) &&
            hasPartialCollectedData(updatedCollectedData) &&
            allCycleClientMessages.some(
              (m) =>
                isClientRefusingAdditionalQualification(m) &&
                (!isSiteChannelTurn || !isSiteChannelMigrationOrCallRequest(m)),
            ));
        const terseProductionFrustration = Boolean(
          ["MAQUINAS", "PERSONNALITE"].includes(industrialRoute.subflow || "") &&
            industrialReadiness &&
            industrialReadiness.missing.length === 1 &&
            industrialReadiness.missing[0] === "production" &&
            isTerseProductionFrustrationTurn(combinedBatchText) &&
            allCycleClientMessages.slice(0, -1).some((m) => isClientUnableOrRefusingProduction(m)),
        );
        const deadEndClosingWithSubstantialLead = Boolean(
          !invalidDocRetryPromptedThisTurn &&
            industrialReadiness &&
            !industrialReadiness.ready &&
            (aiResult.isCompleted === true || claimsIndustrialHandoffEffect(aiResult.messagesToSend)) &&
            !hasPendingTriageQuestion(aiResult.messagesToSend) &&
            hasPartialCollectedData(updatedCollectedData) &&
            hasProduct &&
            (hasName || hasCompany || hasCnpj) &&
            (industrialReadiness.missing.every((f) =>
              botAlreadyAskedMissingField(allCycleBotMessages, f),
            ) ||
              (industrialReadiness.missing.length === 1 &&
                industrialReadiness.missing[0] === "production") ||
              (industrialReadiness.missing.length === 1 &&
                industrialReadiness.missing[0] === "document" &&
                (hasCompany || nextInvalidDocRetryCount >= 1) &&
                botAlreadyAskedExplicitDocumentNumber(allCycleBotMessages))),
        );

        if (
          !invalidDocRetryPromptedThisTurn &&
          (detectedThirdPartyReferral ||
            llmRequestedEscalation ||
            clientRefusedOrRequestedCallback ||
            terseProductionFrustration ||
            deadEndClosingWithSubstantialLead ||
            blockedSilentDeclineAfterPortfolioDenial)
        ) {
          const escalationCause = [
            detectedThirdPartyReferral ? `third_party_contact_referral:${detectedThirdPartyReferral.summary}` : null,
            llmRequestedEscalation ? `llm:${aiResult.escalationReason || "true"}` : null,
            clientRefusedOrRequestedCallback ? "refused_or_callback_or_pix" : null,
            terseProductionFrustration ? "terse_production_frustration" : null,
            deadEndClosingWithSubstantialLead ? "dead_end_substantial_lead" : null,
            blockedSilentDeclineAfterPortfolioDenial ? "blocked_decline_after_portfolio_denial" : null,
          ]
            .filter(Boolean)
            .join(",");
          console.log(
            `[SdrEngine] 🛟 Escalonamento garantido (${conversationId}): ${escalationCause}`,
          );
          if (detectedThirdPartyReferral) {
            const existingInterest = String(
              updatedCollectedData["MÁQUINA / PEÇA / INTERESSE"]?.value || "",
            ).trim();
            const referralTag = `Contato indicado pelo cliente: ${detectedThirdPartyReferral.summary}`;
            const alreadyTagged = existingInterest.includes(detectedThirdPartyReferral.phone);
            updatedCollectedData["MÁQUINA / PEÇA / INTERESSE"] = {
              value: existingInterest
                ? alreadyTagged
                  ? existingInterest
                  : `${existingInterest} | ${referralTag}`
                : referralTag,
              status: "filled",
            };
            aiResult.isCompleted = true;
            const needsThirdPartyRewrite =
              hasPendingTriageQuestion(aiResult.messagesToSend) ||
              claimsBotWillContactThirdParty(aiResult.messagesToSend) ||
              !messagesCoverIndustrialBusinessHoursNotice(
                aiResult.messagesToSend,
                industrialBusinessHours,
              ) ||
              aiResult.messagesToSend.length === 0;
            if (needsThirdPartyRewrite) {
              const rewritten = await rewriteIndustrialReplyWithGemini({
                tenantId,
                conversationId,
                aiPersona,
                rewriteMode: "third_party_contact_referral",
                conversationHistoryText,
                batchSummary,
                collectedData: updatedCollectedData,
                businessHours: industrialBusinessHours,
                thirdPartyContactContext: {
                  contactName: detectedThirdPartyReferral.contactName,
                  phone: detectedThirdPartyReferral.phone,
                },
                signal,
              });
              if (rewritten?.messagesToSend.length) {
                aiResult.messagesToSend = rewritten.messagesToSend;
                aiResult.messageQuotes = [];
                aiResult.quoteMessageId = null;
                industrialReplyWasRewritten = true;
              } else {
                const safeRemaining = aiResult.messagesToSend.filter(
                  (m) => !hasPendingTriageQuestion([m]) && !claimsBotWillContactThirdParty([m]),
                );
                if (safeRemaining.length > 0) {
                  aiResult.messagesToSend = safeRemaining;
                  aiResult.messageQuotes = [];
                  aiResult.quoteMessageId = null;
                }
              }
            }
          }
          if (blockedSilentDeclineAfterPortfolioDenial) {
            aiResult.isCompleted = true;
            aiResult.messagesToSend = [
              "Antes de encerrarmos, vou pedir para nosso time especialista validar certinho a melhor solução para a sua demanda e retornar para você.",
            ];
            aiResult.messageQuotes = [];
            aiResult.quoteMessageId = null;
          }
          if (
            !updatedCollectedData["VOLUME / PRODUÇÃO"]?.value &&
            ["MAQUINAS", "PERSONNALITE"].includes(industrialRoute.subflow || "") &&
            (terseProductionFrustration || clientRefusedOrRequestedCallback)
          ) {
            updatedCollectedData["VOLUME / PRODUÇÃO"] = {
              value: "A definir com especialista",
              status: "filled",
            };
          }

          // W10.6: quando o escalonamento decorre APENAS de `document` inválido/ausente após tentativa
          // (sem recusa genérica nem indicação de terceiro), preserva o subfluxo inequívoco (ex.: PECAS,
          // POS_VENDA, 4A_RASTREAR, 2A_BOLETO) ou roda o Decisor para MAQUINAS/PERSONNALITE em vez de
          // apagar o destino para `5A_CLIENTE / Análise e revisão humana`.
          const onlyDocumentMissingDeadEnd = Boolean(
            deadEndClosingWithSubstantialLead &&
              !detectedThirdPartyReferral &&
              !llmRequestedEscalation &&
              !blockedSilentDeclineAfterPortfolioDenial &&
              industrialReadiness &&
              industrialReadiness.missing.length === 1 &&
              industrialReadiness.missing[0] === "document",
          );
          const unambiguousNonCommercialPreserve = new Set([
            "PECAS",
            "POS_VENDA",
            "4A_RASTREAR",
            "4B_NF",
            "2A_BOLETO",
            "2B_NF",
          ]);
          if (
            onlyDocumentMissingDeadEnd &&
            industrialRoute.subflow &&
            unambiguousNonCommercialPreserve.has(industrialRoute.subflow)
          ) {
            preserveSubflowOnDocumentTypoEscalation = true;
            aiResult.isCompleted = true;
            console.log(
              `[SdrEngine] 🛡️ Subfluxo inequívoco ${industrialRoute.subflow} preservado apesar de documento não validado (${conversationId}).`,
            );
          } else if (
            onlyDocumentMissingDeadEnd &&
            ["MAQUINAS", "PERSONNALITE"].includes(industrialRoute.subflow || "") &&
            !signal?.aborted
          ) {
            if (!machineDecision) {
              try {
                machineDecision = await runIndustrialDecisor(
                  tenantId,
                  conversationId,
                  {
                    interest: collectedValue(
                      updatedCollectedData,
                      "MÁQUINA / PEÇA / INTERESSE",
                      "PRODUTO DE INTERESSE",
                    ),
                    application: collectedValue(updatedCollectedData, "RAMO / O QUE EMBALA"),
                    production: collectedValue(updatedCollectedData, "VOLUME / PRODUÇÃO"),
                    customerContext: [
                      ...historyMsgs
                        .filter((message) => message.senderType === "client")
                        .map((message) => message.content || ""),
                      combinedBatchText,
                    ].join("\n"),
                    capitalSocial: parseIndustrialCapital(
                      (updatedCollectedData as Record<string, any>)._RECEITA_FEDERAL?.capitalSocial,
                    ),
                  },
                  signal,
                );
              } catch {
                machineDecision = null;
              }
            }
            if (machineDecision && machineDecision.status === "confirmed") {
              industrialRoute = applyMachineDecision(industrialRoute, machineDecision);
              stageAndFunnel = industrialRoute;
              industrialReadiness = assessIndustrialReadiness(industrialRoute, updatedCollectedData);
              preserveSubflowOnDocumentTypoEscalation = true;
              aiResult.isCompleted = true;
              console.log(
                `[SdrEngine] 🛡️ Linha comercial ${industrialRoute.targetFunnel} preservada via Decisor apesar de documento não validado (${conversationId}).`,
              );
            } else {
              industrialRoute = {
                subflow: "5A_CLIENTE",
                funnelStage: "outros",
                targetFunnel: INDUSTRIAL_REVIEW_FUNNEL,
                needsReview: true,
                reason: "specialist_review",
              };
              stageAndFunnel = industrialRoute;
              industrialReadiness = assessIndustrialReadiness(industrialRoute, updatedCollectedData);
            }
          } else {
            industrialRoute = {
              subflow: "5A_CLIENTE",
              funnelStage: "outros",
              targetFunnel: INDUSTRIAL_REVIEW_FUNNEL,
              needsReview: true,
              reason: detectedThirdPartyReferral ? "third_party_contact_referral" : "specialist_review",
            };
            stageAndFunnel = industrialRoute;
            industrialReadiness = assessIndustrialReadiness(industrialRoute, updatedCollectedData);
          }
        }
      }
      // W10.8 (Turno 1 LP Personnalité): enquanto o lead comercial ainda está em coleta (antes do
      // Decisor rodar), mencionar "Personnalité" na saudação da landing page NÃO deve carimbar
      // `SETOR / FUNIL DE DESTINO` como "Análise e revisão humana" nem ligar `needsReview: true`.
      const isCollectingUnclassifiedPremiumLead = Boolean(
        industrialTriage &&
          industrialRoute &&
          !aiResult.isCompleted &&
          !preserveSubflowOnDocumentTypoEscalation &&
          !rescheduledCallbackPromised &&
          industrialRoute.subflow === "MAQUINAS" &&
          industrialRoute.reason === "classification_pending" &&
          industrialRoute.needsReview &&
          !machineDecision,
      );
      const isIndustrialReviewRoute = Boolean(
        industrialTriage &&
        industrialRoute &&
        !isCollectingUnclassifiedPremiumLead &&
        (industrialRoute.needsReview ||
          industrialReadiness?.action === "review" ||
          industrialRoute.reason === "human_requested"),
      );
      const effectiveTargetFunnel = isIndustrialReviewRoute
        ? INDUSTRIAL_REVIEW_FUNNEL
        : stageAndFunnel.targetFunnel;

      if (industrialTriage && effectiveTargetFunnel && !isClientDeclinedTurn) {
        updatedCollectedData["SETOR / FUNIL DE DESTINO"] = {
          value: effectiveTargetFunnel,
          status: "filled",
        };
      }

      // Verifica se a resposta do SDR inclui frases EXPLÍCITAS e inequívocas de transferência.
      const messagesMentionTransfer = aiResult.messagesToSend.some((m) => {
        const lower = m.toLowerCase();
        return (
          // Padrões explícitos de transferência ativa
          (lower.includes("transferindo agora") || lower.includes("te transferindo")) ||
          (lower.includes("passando") && (lower.includes("especialista") || lower.includes("vendedor") || lower.includes("setor") || lower.includes("consultor"))) ||
          (lower.includes("passando agora") && (lower.includes("contato") || lower.includes("detalhes") || lower.includes("dados"))) ||
          (lower.includes("encaminhando") && (lower.includes("especialista") || lower.includes("vendedor") || lower.includes("setor") || lower.includes("consultor"))) ||
          (lower.includes("dar continuidade ao seu atendimento") && (lower.includes("especialista") || lower.includes("consultor"))) ||
          // Padrões de despedida pós-triagem inequívocos
          (lower.includes("agradeço muito o seu contato") || lower.includes("agradeco muito o seu contato")) ||
          (lower.includes("agradecemos o seu contato") || lower.includes("obrigada pelo contato") || lower.includes("obrigado pelo contato")) ||
          (lower.includes("boa sorte") && lower.includes("negócios")) ||
          (lower.includes("vai entrar em contato") && (lower.includes("especialista") || lower.includes("vendedor") || lower.includes("consultor"))) ||
          (lower.includes("ligar") && lower.includes("cotação") && lower.includes("especialista"))
        );
      });

      // Verifica se o SDR está fazendo uma pergunta REAL de coleta de dado neste lote
      // (perguntas retóricas de despedida como "ok?" ou "né?" e frases declarativas com
      // "Como estamos fora do horário comercial..." NÃO bloqueiam a conclusão — W10.6)
      const FAREWELL_QUESTION_PATTERNS = /\b(ok\?|tá\?|ta\?|né\?|ne\?|certo\?|combinado\?|não é\?|não é mesmo\?|tudo bem\?)\s*$/i;
      const INTERROGATIVE_QUESTION_KEYWORDS = /\b(qual|quais|como|onde|quando|quantas|quantos|quanto|você pode|pode me)\b/i;
      const IMPERATIVE_DATA_ASK_KEYWORDS = /\b(me informa|me passa|me envia|me confirma o nome|me confirma o cnpj|cnpj|cpf|nome completo|nome da empresa)\b/i;

      const botIsAskingQuestion = aiResult.messagesToSend.some((m) => {
        const trimmed = m.trim();
        // Pergunta retórica/protocolar de despedida — NÃO bloqueia
        if (FAREWELL_QUESTION_PATTERNS.test(trimmed)) return false;
        // Pedido imperativo explícito de dado ou frase interrogativa real (com `?`) — bloqueia
        if (IMPERATIVE_DATA_ASK_KEYWORDS.test(trimmed)) return true;
        return trimmed.includes("?") && INTERROGATIVE_QUESTION_KEYWORDS.test(trimmed);
      });

      // ╔══════════════════════════════════════════════════════════════════════╗
      // ║  REGRA BLINDADA DE CONCLUSÃO DA TRIAGEM                            ║
      // ║  hasVitalInformation é CONDIÇÃO OBRIGATÓRIA E INVIOLÁVEL.          ║
      // ║  A IA jamais pode encerrar a triagem sem dados vitais coletados.   ║
      // ╚══════════════════════════════════════════════════════════════════════╝
      let isCompleted = false;
      let isCordialBotClosingTurn = false;
      if (isClientDeclinedTurn) {
        isCompleted = true;
      } else if (
        industrialTriage &&
        isSiteChannelTurn &&
        siteMigrationAction === "offer_whatsapp"
      ) {
        // Oferta de continuar no WhatsApp nunca conclui a triagem neste turno: aguarda resposta do cliente.
        isCompleted = false;
        if (!aiResult.messagesToSend.some((m) => /whats|zap/i.test(m) && m.includes("?"))) {
          const displayPhone = formatBrPhoneForDisplay(
            siteMigrationProvidedPhone || knownSitePhoneRaw,
          );
          aiResult.messagesToSend = [
            displayPhone
              ? `Claro! Se você preferir, posso te mandar uma mensagem lá no WhatsApp no número ${displayPhone} para continuarmos de onde paramos. Pode ser?`
              : "Claro! Posso te mandar uma mensagem lá no WhatsApp para continuarmos por lá se você preferir. Qual é o seu número com DDD?",
          ];
        }
      } else if (
        industrialTriage &&
        isSiteChannelTurn &&
        siteMigrationAction === "confirm_whatsapp" &&
        !industrialReadiness?.ready
      ) {
        // Migração no meio da triagem (dados ainda incompletos): vai para executeMidTriageSiteToWhatsApp,
        // nunca para encerramento cordial nem para awaiting_approval prematuro!
        isCompleted = false;
      } else if (industrialRoute) {
        // Guarda anti-limbo em 3_AT: se Assistência Técnica já tem todos os campos obrigatórios
        // (`industrialReadiness.ready === true`) mas o Gemini pediu apenas CNPJ/CPF (proibido em 3_AT),
        // reescreve para encerramento limpo e conclui imediatamente sem prender o cliente em estado 'ready'.
        if (
          industrialRoute.subflow === "3_AT" &&
          industrialReadiness?.ready &&
          !useVtexDirectReply &&
          !clientRescheduledNow &&
          isAskingOnlyUnrequiredDocumentInAt(aiResult.messagesToSend)
        ) {
          console.log(
            `[SdrEngine] 🛡️ Bloqueada pergunta indevida de CNPJ/CPF em 3_AT já pronto (${conversationId}) — concluindo triagem para Aprovação SDR.`,
          );
          aiResult.isCompleted = true;
          const rewrittenAt = await rewriteIndustrialReplyWithGemini({
            tenantId,
            conversationId,
            aiPersona,
            rewriteMode: "awaiting_approval",
            subflow: "3_AT",
            conversationHistoryText,
            batchSummary,
            collectedData: updatedCollectedData,
            businessHours: industrialBusinessHours,
            signal,
          });
          if (rewrittenAt?.messagesToSend.length) {
            aiResult.messagesToSend = rewrittenAt.messagesToSend;
            aiResult.messageQuotes = [];
            aiResult.quoteMessageId = null;
            industrialReplyWasRewritten = true;
          } else {
            const safeAtRemaining = aiResult.messagesToSend.filter(
              (m) => !hasPendingTriageQuestion([m]),
            );
            if (safeAtRemaining.length > 0) {
              aiResult.messagesToSend = safeAtRemaining;
              aiResult.messageQuotes = [];
              aiResult.quoteMessageId = null;
            }
          }
        }
        const hasPendingQuestion = hasPendingTriageQuestion(aiResult.messagesToSend);
        const botAwaitingClientAttachment = isAwaitingPromisedClientAttachment({
          botMessages: aiResult.messagesToSend,
          hasMediaInBatch,
        });
        if (botAwaitingClientAttachment) {
          console.log(
            `[SdrEngine] 📎 Bot solicitou envio de anexo neste turno (${conversationId}) — mantendo coleta aberta até o arquivo chegar.`,
          );
        }
        const isInformativeResolution = industrialReadiness?.action === "inform";
        const cordialClosingFromBot =
          !isInformativeResolution &&
          !hasPendingQuestion &&
          !botAwaitingClientAttachment &&
          !clientRescheduledNow &&
          !useVtexDirectReply &&
          isBotClosingOrInformativeMessage(aiResult.messagesToSend.join(" "));
        const hasActiveCommercialLead =
          !isClientDeclinedTurn &&
          hasPartialCollectedData(updatedCollectedData) &&
          Boolean(hasProduct && (hasName || hasCompany || hasCnpj));
        const isPurePoliteClosingFromClient =
          !isClientDeclinedTurn &&
          !hasMediaInBatch &&
          (isPurePoliteClosingReply(combinedBatchText) ||
            isPostCloseCourtesyOnlyMessage(combinedBatchText)) &&
          (!hasActiveCommercialLead || industrialRoute.reason === "unknown");
        const allowCordialClosingOverActiveLead =
          cordialClosingFromBot &&
          hasActiveCommercialLead &&
          shouldAllowCordialClosingOverActiveLead({
            clientText: combinedBatchText,
            mediaDescription: aiResult.mediaDescription || null,
            botMessages: aiResult.messagesToSend,
            hasMediaInBatch,
            escalateToHumanReview: aiResult.escalateToHumanReview === true,
          });
        const implicitReadyHandoff =
          !botAwaitingClientAttachment &&
          Boolean(industrialReadiness?.ready) &&
          (claimsIndustrialHandoffEffect(aiResult.messagesToSend) ||
            (industrialRoute.subflow === "5A_CLIENTE" &&
              !hasPendingQuestion &&
              !isPurePoliteClosingFromClient &&
              !cordialClosingFromBot));
        if (isInformativeResolution) {
          isCompleted = !useVtexDirectReply;
        } else if (isPurePoliteClosingFromClient && !hasPendingQuestion) {
          isCordialBotClosingTurn = true;
          isCompleted = true;
        } else if (cordialClosingFromBot && hasActiveCommercialLead && !allowCordialClosingOverActiveLead) {
          console.log(
            `[SdrEngine] 🛟 Despedida cordial bloqueada para lead comercial ativo (${conversationId}) → escalando para Análise e revisão humana.`,
          );
          industrialRoute = {
            subflow: "5A_CLIENTE",
            funnelStage: "outros",
            targetFunnel: INDUSTRIAL_REVIEW_FUNNEL,
            needsReview: true,
            reason: "specialist_review",
          };
          stageAndFunnel = industrialRoute;
          industrialReadiness = assessIndustrialReadiness(industrialRoute, updatedCollectedData);
          isCompleted = true;
        } else if (cordialClosingFromBot) {
          isCordialBotClosingTurn = true;
          isCompleted = true;
        } else if (invalidDocRetryPromptedThisTurn) {
          isCompleted = false;
        } else if (rescheduledCallbackPromised || preserveSubflowOnDocumentTypoEscalation) {
          isCompleted = !useVtexDirectReply;
        } else {
          isCompleted =
            !useVtexDirectReply &&
            !clientRescheduledNow &&
            !botAwaitingClientAttachment &&
            canFinishIndustrialTriage({
              route: industrialRoute,
              data: updatedCollectedData,
              isCompleted: Boolean(aiResult.isCompleted) || implicitReadyHandoff,
              hasPendingQuestion: implicitReadyHandoff ? false : hasPendingQuestion,
            });
        }
      } else if (hasVitalInformation) {
        // Com dados vitais coletados: aceita conclusão da IA (sem pergunta real pendente) OU transferência explícita
        if ((aiResult.isCompleted && !botIsAskingQuestion) || messagesMentionTransfer) {
          isCompleted = true;
        }
      }
      // SEM hasVitalInformation → isCompleted = false SEMPRE, independente do que a IA disser

      console.log(`[SdrEngine] 📊 Diagnóstico de conclusão (${tenantId}) — hasName=${hasName} hasCompany=${hasCompany} hasCnpj=${hasCnpj} hasProduct=${hasProduct} | stage=${stageAndFunnel.funnelStage} funnel=${effectiveTargetFunnel} | hasVitalInfo=${hasVitalInformation} | aiIsCompleted=${aiResult.isCompleted} | botAskingQuestion=${botIsAskingQuestion} | mentionTransfer=${messagesMentionTransfer} → isCompleted=${isCompleted}`);

      const wasAlreadyCompleted = flowState?.outcome === "completed" || flowState?.outcome === "transferred";
      const now = new Date();
      let industrialHandoff: IndustrialHandoffResult = { status: "collecting", operator: null, deal: null };
      let industrialHandoffPersisted = false;
      let siteWhatsappHandoffMessage: string | null = null;
      let industrialHandoffStoreRef: ReturnType<typeof createIndustrialHandoffStore> | null = null;
      let industrialHandoffKeyRef: { tenantId: string; conversationId: string; flowId: string; cycle: string } | null = null;

      // 9. Alocar responsável no Rodízio e vincular/criar negociação SE a qualificação acabou de ser concluída
      let allocatedOp: any = null;
      let localCrmResult: {
        action: "reused_within_3h" | "created_new";
        dealId: string;
        dealTitle: string;
        funnelId: string;
        stageId: string;
      } | null = null;
      let partialLeadRescuedAt: string | null = null;

      if (isCompleted && !wasAlreadyCompleted && !signal?.aborted) {
        try {
          const clientName = updatedCollectedData["NOME COMPLETO"]?.value || "Cliente WhatsApp";
          const company = updatedCollectedData["EMPRESA"]?.value || "Empresa não informada";
          const { RodizioEngine } = await import("./rodizio-engine");

          if (industrialTriage && industrialRoute) {
            if (!flowState) return false;
            // Desfechos informativos/não-comerciais (Currículos 5B_CURRICULO, Fornecedores 5C_COMPRAS),
            // desistência explícita ("Não, agradeço") e despedidas cordiais (ex.: cliente recusou por áudio)
            // concluem de forma limpa: SEM fila de aprovação SDR, SEM "Perfeito, já coletei tudo!",
            // SEM follow-up de silêncio 1h depois e SEM card comercial no FUNIL CWR.
            if (isClientDeclinedTurn || isCordialBotClosingTurn || industrialReadiness?.action === "inform") {
              industrialHandoff = {
                status: "resolved",
                operator: null,
                deal: null,
              };
              allocatedOp = null;
              localCrmResult = null;
              const isSitePartialCommercialClosing =
                isCordialBotClosingTurn &&
                !isClientDeclinedTurn &&
                industrialReadiness?.action !== "inform" &&
                isSiteConversationId(conversationId) &&
                hasPartialCollectedData(updatedCollectedData) &&
                (["MAQUINAS", "PERSONNALITE", "PECAS"].includes(industrialRoute.subflow || "") ||
                  Boolean(extractSitePageProduct(siteContext)));
              if (isSitePartialCommercialClosing) {
                try {
                  const rescuedDeal = await ensureLocalCrmDealBeforeTransfer({
                    tenantId,
                    conversationId,
                    contactId: convCheck?.contactId || null,
                    contactPhone,
                    clientName,
                    companyName: company,
                    targetFunnel: effectiveTargetFunnel || "Máquinas",
                    funnelStage: stageAndFunnel.funnelStage || "triagem",
                    collectedData: updatedCollectedData,
                    allocatedOperator: null,
                  });
                  if (rescuedDeal) {
                    localCrmResult = rescuedDeal;
                    partialLeadRescuedAt = now.toISOString();
                  }
                } catch (rescueErr: any) {
                  console.warn(
                    `[SdrEngine] Aviso ao salvar lead parcial no encerramento do site (${conversationId}):`,
                    rescueErr?.message || rescueErr,
                  );
                }
              }
            } else {
              // ── MODO HUMAN-IN-THE-LOOP (TECFAG / FAGNER) ────────────────────────
              // Canal Site (`conv-lc-*`): ao concluir a triagem no site, dispara automaticamente
              // o template oficial no WhatsApp, cria o card no funil correspondente (CWR p/ comercial
              // ou funil próprio p/ Pós-Venda/Suporte/Financeiro) e coloca o WhatsApp em Aprovação SDR
              // herdando 100% da triagem. Se o template ainda não estiver configurado ou falhar,
              // mantém fallback seguro em `awaiting_approval` no site SEM criar card no CWR.
              let handledBySiteWhatsappHandoff = false;
              let siteWhatsappHandoffThrew = false;
              let siteWhatsappFallbackReason: string | null = null;
              if (isSiteConversationId(conversationId)) {
                try {
                  const { dispatchSiteTriageToWhatsApp } = await import(
                    "../livechat/site-whatsapp-handoff"
                  );
                  const siteWaRes = await dispatchSiteTriageToWhatsApp(db, {
                    tenantId,
                    siteConversationId: conversationId,
                    siteFlowId: flowState.id,
                    cycle: flowState.startedAt.toISOString(),
                    route: industrialRoute,
                    data: updatedCollectedData,
                    clientName,
                    companyName: company,
                    contactId: convCheck?.contactId || null,
                    machineDecision,
                    siteContext,
                    businessHours: industrialBusinessHours,
                  });
                  if (siteWaRes.handedOff) {
                    handledBySiteWhatsappHandoff = true;
                    siteWhatsappHandoffMessage = siteWaRes.closingMessageForSite || null;
                    industrialHandoff = {
                      status: "transferred",
                      operator: null,
                      deal: siteWaRes.dealId
                        ? {
                            dealId: siteWaRes.dealId,
                            dealTitle: siteWaRes.dealTitle || clientName,
                            action: "created_new",
                            funnelId: siteWaRes.pipelineId || "",
                            stageId: siteWaRes.stageId || "",
                          }
                        : null,
                    };
                    industrialHandoffPersisted = true;
                    allocatedOp = null;
                    localCrmResult = industrialHandoff.deal;
                  } else {
                    siteWhatsappFallbackReason = siteWaRes.reason || "erro_desconhecido";
                    console.warn(
                      `[SdrEngine] Ponte Site→WhatsApp não disparada para ${conversationId} (${siteWhatsappFallbackReason}); mantendo fallback em awaiting_approval no site sem criar card CWR.`,
                    );
                  }
                } catch (siteBridgeErr: any) {
                  siteWhatsappHandoffThrew = true;
                  console.error(
                    `[SdrEngine] ❌ Exceção na ponte Site→WhatsApp para ${conversationId} (checkpoint pendente será recuperado automaticamente pelo sweep):`,
                    siteBridgeErr?.stack || siteBridgeErr?.message || siteBridgeErr,
                  );
                }
              }

              if (siteWhatsappHandoffThrew) {
                return false;
              }

              let handledByDirectOperatorTransfer = false;
              if (
                !handledBySiteWhatsappHandoff &&
                !isSiteConversationId(conversationId) &&
                industrialRoute.reason === "direct_operator_requested" &&
                industrialRoute.targetOperator?.id
              ) {
                const directStore = createIndustrialHandoffStore(db, ensureLocalCrmDealBeforeTransfer);
                const directKey = {
                  tenantId,
                  conversationId,
                  flowId: flowState.id,
                  cycle: flowState.startedAt.toISOString(),
                };
                try {
                  const preparedDirect = await directStore.prepare(directKey, {
                    route: industrialRoute,
                    data: updatedCollectedData,
                    clientName,
                    companyName: company,
                    machineDecision,
                    siteContext,
                  });
                  const directRes = preparedDirect
                    ? await directStore.execute(directKey, { signal })
                    : null;

                  if (directRes && directRes.status === "transferred" && directRes.operator) {
                    handledByDirectOperatorTransfer = true;
                    industrialHandoff = directRes;
                    industrialHandoffPersisted = true;
                    industrialHandoffStoreRef = directStore;
                    industrialHandoffKeyRef = directKey;
                    allocatedOp = directRes.operator;
                    localCrmResult = directRes.deal;

                    const deliveredConvId = directRes.targetConversationId || conversationId;
                    try {
                      const sm = SessionManager.getInstance();
                      if (directRes.targetConversationId && directRes.targetConversationId !== conversationId) {
                        sm.notifyPublic(tenantId, {
                          type: "queue_update",
                          conversationId,
                          contactId: convCheck?.contactId || undefined,
                          contactName: clientName,
                          queueState: "finalizados",
                          operatorId: directRes.operator.id,
                          walletOperatorId: directRes.operator.id,
                          sectorId: directRes.sectorId || convCheck?.sectorId || undefined,
                          responsibleName: directRes.operator.name,
                        });
                      }
                      sm.notifyPublic(tenantId, {
                        type: "chat_updated",
                        chat: {
                          id: deliveredConvId,
                          contactId: convCheck?.contactId || undefined,
                          queue: "meus",
                          operatorId: directRes.operator.id,
                          walletOperatorId: directRes.operator.id,
                          responsibleName: directRes.operator.name,
                          version: directRes.conversationVersion,
                          sectorId: directRes.sectorId || convCheck?.sectorId || undefined,
                          whatsappConnectionId: directRes.targetWhatsappConnectionId ?? null,
                        },
                      });
                      sm.notifyPublic(tenantId, {
                        type: "queue_update",
                        conversationId: deliveredConvId,
                        contactId: convCheck?.contactId || undefined,
                        contactName: clientName,
                        queueState: "meus",
                        operatorId: directRes.operator.id,
                        walletOperatorId: directRes.operator.id,
                        sectorId: directRes.sectorId || convCheck?.sectorId || undefined,
                        responsibleName: directRes.operator.name,
                        version: directRes.conversationVersion,
                      });
                    } catch (sseErr: any) {
                      console.warn("[SdrEngine] Aviso ao emitir SSE de transferência direta nominal:", sseErr?.message);
                    }

                    console.log(
                      `[SdrEngine] ✅ Transferência direta nominal executada imediatamente para ${directRes.operator.name} (${directRes.operator.id}) na conversa ${deliveredConvId}.`,
                    );
                  } else {
                    console.warn(
                      `[SdrEngine] ⚠️ Transferência direta nominal não concluída (${directRes?.status || "prepare_failed"}) para ${conversationId} — aplicando parada segura em awaiting_approval para não forçar barra.`,
                    );
                  }
                } catch (directErr: any) {
                  console.error(
                    `[SdrEngine] ❌ Erro na transferência direta nominal para ${conversationId} — aplicando parada segura em awaiting_approval:`,
                    directErr?.message || directErr,
                  );
                }
              }

              if (!handledBySiteWhatsappHandoff && !handledByDirectOperatorTransfer) {
                // O Fagner conclui a triagem, sugere destino + próximo operador do rodízio
                // (sem consumir slot nem transferir), garante card no FUNIL CWR em CONTATANDO (apenas WhatsApp),
                // envia mensagem neutra ao cliente e aguarda aprovação do SDR humano.
                const { prepareIndustrialApproval, notifySdrTeamApprovalPending } = await import(
                  "../triage/industrial-approval-store"
                );
                const key = {
                  tenantId,
                  conversationId,
                  flowId: flowState.id,
                  cycle: flowState.startedAt.toISOString(),
                };
                const approvalPrep = await prepareIndustrialApproval(db, key, {
                  route: industrialRoute,
                  data: updatedCollectedData,
                  clientName,
                  companyName: company,
                  contactId: convCheck?.contactId || null,
                  machineDecision,
                  siteContext,
                  ...(siteWhatsappFallbackReason ? { siteWhatsappFallbackReason } : {}),
                });
                if (!approvalPrep.prepared || !approvalPrep.suggestion) return false;

                industrialHandoff = {
                  status: "awaiting_approval",
                  operator: null,
                  deal: approvalPrep.suggestion.dealId
                    ? {
                        dealId: approvalPrep.suggestion.dealId,
                        dealTitle: clientName,
                        action: "reused_within_3h",
                        funnelId: approvalPrep.suggestion.suggestedPipelineId || "",
                        stageId: approvalPrep.suggestion.suggestedStageId || "",
                      }
                    : null,
                };
                industrialHandoffPersisted = true;
                allocatedOp = null;
                localCrmResult = industrialHandoff.deal;

                pendingApprovalNoteInput = {
                  tenantId,
                  conversationId,
                  cycle: flowState.startedAt.toISOString(),
                  suggestion: approvalPrep.suggestion,
                  collectedData: updatedCollectedData,
                  route: industrialRoute,
                  machineDecision: machineDecision ?? null,
                  sourceChannel: isSiteConversationId(conversationId) ? "site" : "whatsapp",
                };

                void notifySdrTeamApprovalPending(db, {
                  tenantId,
                  conversationId,
                  suggestion: approvalPrep.suggestion,
                }).catch((err: any) =>
                  console.warn("[SdrEngine] Aviso ao notificar setor SDR sobre aprovação pendente:", err?.message),
                );
              }
            }
          } else {
            // ══════════════════════════════════════════════════════════════════
            // 🏢 FLUXO VALENTINA SDR (VALEM) — INALTERADO
            // ══════════════════════════════════════════════════════════════════
            const targetProduct =
              updatedCollectedData["PRODUTO DE INTERESSE"]?.value ||
              updatedCollectedData["QUAL O TIPO DE PRODUTO"]?.value ||
              updatedCollectedData["SETOR"]?.value ||
              "";
            allocatedOp = await RodizioEngine.allocateNextOperator(
              tenantId,
              conversationId,
              clientName,
              targetProduct,
            );

            const targetOpId = allocatedOp?.id;

            if (targetOpId) {
              const { notifyOperatorLeadTransferred } = await import("./operator-notifications");
              await notifyOperatorLeadTransferred({
                tenantId,
                operatorId: targetOpId,
                operatorName: allocatedOp.name,
                conversationId,
                clientName,
                company,
                machine: targetProduct || null,
                interest: targetProduct,
                temperature: "quente",
                transferSource: "sdr_auto",
                collectedData: updatedCollectedData,
              });
            }

            // Automação RD Station CRM exclusiva para Valem
            try {
              console.log(`[SdrEngine] 📦 Disparando autoCreateOrUpdateRdCrmDeal para ${contactPhone} (conversa: ${conversationId})...`);
              const crmResult = await autoCreateOrUpdateRdCrmDeal({
                tenantId,
                conversationId,
                contactPhone,
                collectedData: updatedCollectedData,
                allocatedOperator: allocatedOp,
              });
              console.log(`[SdrEngine] 🏁 Resultado da automação do RD CRM: ${crmResult ? "SUCESSO ✅" : "FALHA / RECUSADO ⚠️"}`);
            } catch (crmErr: any) {
              console.error("[SdrEngine] ❌ Erro ao executar autoCreateOrUpdateRdCrmDeal:", crmErr?.stack || crmErr?.message || crmErr);
            }
          }
        } catch (rErr: any) {
          console.error("[SdrEngine] ❌ Erro ao alocar no rodízio ou acionar CRM:", rErr?.stack || rErr?.message || rErr);
        }
      } else if (
        industrialTriage &&
        isSiteChannelTurn &&
        siteMigrationAction === "confirm_whatsapp" &&
        !wasAlreadyCompleted &&
        !signal?.aborted &&
        flowState
      ) {
        // 📲 MIGRAÇÃO SOB DEMANDA SITE → WHATSAPP NO MEIO DA TRIAGEM:
        // Cliente confirmou que deseja continuar no WhatsApp antes do fim da coleta!
        // Para a triagem no Site, espelha o histórico, cria card CWR (CONTATANDO),
        // envia texto livre (janela 24h aberta) ou template dedicado (janela 24h fechada),
        // e continua a triagem no WhatsApp exatamente de onde parou.
        try {
          const midClientName = updatedCollectedData["NOME COMPLETO"]?.value || "Visitante do Site";
          const midCompany = updatedCollectedData["EMPRESA"]?.value || "Empresa não informada";
          const midRes = await executeMidTriageSiteToWhatsApp(db, {
            tenantId,
            siteConversationId: conversationId,
            siteFlowId: flowState.id,
            cycle: flowState.startedAt.toISOString(),
            route: industrialRoute,
            data: updatedCollectedData,
            missingFields: industrialReadiness?.missing || [],
            clientName: midClientName,
            companyName: midCompany,
            contactId: convCheck?.contactId || null,
            providedPhone: siteMigrationProvidedPhone,
            siteContext,
            vtexLookup: storeTurn?.evidence ?? metaState.vtexLookup,
            signal,
          });
          if (midRes.migrated) {
            siteWhatsappHandoffMessage = midRes.closingMessageForSite || null;
            industrialHandoff = {
              status: "transferred",
              operator: null,
              deal: midRes.dealId
                ? {
                    dealId: midRes.dealId,
                    dealTitle: midRes.dealTitle || midClientName,
                    action: "created_new",
                    funnelId: "",
                    stageId: "",
                  }
                : null,
            };
            industrialHandoffPersisted = true;
            allocatedOp = null;
            localCrmResult = industrialHandoff.deal;
            console.log(
              `[SdrEngine] ✅ Migração mid-triage Site → WhatsApp concluída (${conversationId} → ${midRes.whatsappConversationId}, modo=${midRes.deliveryMode}, deal=${midRes.dealId || "n/a"}).`,
            );
          } else if (midRes.reason === "missing_phone") {
            siteMigrationAction = "offer_whatsapp";
            if (!aiResult.messagesToSend.some((m) => /\b(?:ddd|n[uú]mero|telefone|whats)/i.test(m) && m.includes("?"))) {
              aiResult.messagesToSend = [
                "Perfeito! Para eu te chamar lá no WhatsApp e continuarmos de onde paramos, qual é o seu número com DDD?",
              ];
            }
          } else {
            console.warn(
              `[SdrEngine] ⚠️ Migração mid-triage Site → WhatsApp não concluída (${conversationId}, motivo=${midRes.reason || "erro"}); mantendo coleta no site.`,
            );
            siteMigrationAction = "decline_stay_site";
          }
        } catch (midErr: any) {
          console.warn(
            `[SdrEngine] ⚠️ Erro na migração mid-triage Site → WhatsApp (${conversationId}):`,
            midErr?.message || midErr,
          );
          siteMigrationAction = "decline_stay_site";
        }
      } else {
        console.log(`[SdrEngine] ℹ️ Conclusão da triagem não disparada neste turno. (isCompleted=${isCompleted}, wasAlreadyCompleted=${wasAlreadyCompleted}, aborted=${Boolean(signal?.aborted)})`);
      }

      // 10. Se a qualificação foi concluída agora, ANUNCIAR A TRANSFERÊNCIA PERSONALIZADA COM O NOME REAL DO VENDEDOR!
      if (!industrialTriage && isCompleted && !wasAlreadyCompleted) {
        const sellerFirstName = allocatedOp?.name ? allocatedOp.name.split(" ")[0] : null;

        if (sellerFirstName) {
          let replacedAny = false;
          aiResult.messagesToSend = aiResult.messagesToSend.map((msg) => {
            const original = msg;

            let updatedMsg = msg
              .replace(/um dos nossos vendedores especialistas/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/um de nossos vendedores especialistas/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/nossos vendedores especialistas/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/vendedores especialistas/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/vendedor especialista/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/um de nossos especialistas comerciais/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/um dos nossos especialistas comerciais/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/nossa equipe de atendimento comercial/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/nossa equipe comercial/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/um dos nossos vendedores/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/um de nossos vendedores/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/nossos vendedores/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/um dos nossos especialistas/gi, `${sellerFirstName}`)
              .replace(/um de nossos especialistas/gi, `${sellerFirstName}`)
              .replace(/um especialista/gi, `${sellerFirstName}`)
              .replace(/nossos especialistas/gi, `${sellerFirstName}`)
              .replace(/vendedores/gi, `${sellerFirstName}, nosso especialista comercial`)
              .replace(/nossa equipe/gi, `${sellerFirstName}`);

            if (updatedMsg !== original) {
              replacedAny = true;
            }
            return updatedMsg;
          });

          if (!replacedAny && !botIsAskingQuestion) {
            aiResult.messagesToSend.push(
              `Estou te transferindo agora para ${sellerFirstName}, nosso especialista! Já vai dar continuidade ao seu atendimento 😊`
            );
          }
        }
      }

      if (industrialTriage) {
        const ownerCheckConversationId =
          (industrialHandoff as { targetConversationId?: string } | null)?.targetConversationId ||
          conversationId;
        const currentOwner = await db.query.conversations.findFirst({
          where: (t, { eq: dEq, and: dAnd }) =>
            dAnd(dEq(t.tenantId, tenantId), dEq(t.id, ownerCheckConversationId)),
        });
        if (
          !currentOwner ||
          !isIndustrialOwnerStillValidForSend({
            queueState: currentOwner.queueState,
            operatorId: currentOwner.operatorId,
            expectedOperatorId: allocatedOp?.id || null,
            allowSiteWhatsappClosing: Boolean(
              siteWhatsappHandoffMessage && isSiteConversationId(conversationId),
            ),
          })
        ) {
          return false;
        }
      }
      if (industrialTriage && industrialRoute) {
        const pendingKnownCompanyToConfirm =
          knownClient &&
          knownClientConfirmation === "pending" &&
          isValidKnownCompanyName(knownClient.companyName)
            ? knownClient.companyName
            : null;
        if (siteWhatsappHandoffMessage) {
          aiResult.messagesToSend = [siteWhatsappHandoffMessage];
          industrialReplyWasRewritten = true;
        } else if (
          isSiteChannelTurn &&
          siteMigrationAction === "offer_whatsapp" &&
          aiResult.messagesToSend.some((m) => m.includes("?"))
        ) {
          // Preserva a oferta natural do Gemini para ir ao WhatsApp sem sobrescrever com pergunta de CNPJ/volume
        } else {
          const evaluated = evaluateIndustrialClientMessages({
            result: industrialHandoff,
            route: industrialRoute,
            data: updatedCollectedData,
            messages: aiResult.messagesToSend,
            knownCompanyToConfirm: pendingKnownCompanyToConfirm,
            businessHours: industrialBusinessHours,
            clientRescheduled: clientRescheduledNow,
          });
          if (evaluated.needsGeminiRewrite && evaluated.rewriteMode) {
            const rewritten = await rewriteIndustrialReplyWithGemini({
              tenantId,
              conversationId,
              aiPersona,
              rewriteMode: evaluated.rewriteMode,
              subflow: industrialRoute.subflow,
              conversationHistoryText,
              batchSummary,
              collectedData: updatedCollectedData,
              missingFields: evaluated.missingFields,
              knownCompanyToConfirm: pendingKnownCompanyToConfirm,
              safeBubbles: evaluated.safeBubbles,
              originalMessages: aiResult.messagesToSend,
              businessHours: industrialBusinessHours,
              directOperatorContext:
                evaluated.rewriteMode === "direct_operator_transferred"
                  ? {
                      operatorName:
                        industrialHandoff.operator?.name || allocatedOp?.name || null,
                      isOperatorAbsent: Boolean(
                        industrialHandoff.operator?.isAbsent ||
                          industrialRoute.targetOperator?.isAbsent,
                      ),
                    }
                  : undefined,
              signal,
            });
            if (signal?.aborted) return false;
            industrialReplyWasRewritten = true;

            if (
              rewritten?.shouldEscalateToReview &&
              industrialHandoff.status === "collecting" &&
              flowState
            ) {
              // Escape hatch inteligente do Gemini: cliente resistiu ao questionário, pediu ligação/Pix
              // ou indicou que os dados já constam na proposta — escala para revisão humana (e Ponte Site→WA no Site)!
              const reviewRoute: IndustrialRoute = {
                subflow: "5A_CLIENTE",
                funnelStage: "outros",
                targetFunnel: "Análise e revisão humana",
                needsReview: true,
                reason: "specialist_review",
              };
              const reviewClientName =
                updatedCollectedData["NOME COMPLETO"]?.value || "Cliente WhatsApp";
              const reviewCompanyName =
                updatedCollectedData["EMPRESA"]?.value || "Empresa não informada";
              let handledBySiteWhatsappRewriter = false;

              if (isSiteConversationId(conversationId)) {
                try {
                  const { dispatchSiteTriageToWhatsApp } = await import(
                    "../livechat/site-whatsapp-handoff"
                  );
                  const siteWaRes = await dispatchSiteTriageToWhatsApp(db, {
                    tenantId,
                    siteConversationId: conversationId,
                    siteFlowId: flowState.id,
                    cycle: flowState.startedAt.toISOString(),
                    route: reviewRoute,
                    data: updatedCollectedData,
                    clientName: reviewClientName,
                    companyName: reviewCompanyName,
                    contactId: convCheck?.contactId || null,
                    machineDecision,
                    siteContext,
                    businessHours: industrialBusinessHours,
                  });
                  if (siteWaRes.handedOff) {
                    handledBySiteWhatsappRewriter = true;
                    siteWhatsappHandoffMessage = siteWaRes.closingMessageForSite || null;
                    industrialRoute = reviewRoute;
                    stageAndFunnel = {
                      funnelStage: reviewRoute.funnelStage,
                      targetFunnel: reviewRoute.targetFunnel,
                    };
                    industrialHandoff = {
                      status: "transferred",
                      operator: null,
                      deal: siteWaRes.dealId
                        ? {
                            dealId: siteWaRes.dealId,
                            dealTitle: siteWaRes.dealTitle || reviewClientName,
                            action: "created_new",
                            funnelId: siteWaRes.pipelineId || "",
                            stageId: siteWaRes.stageId || "",
                          }
                        : null,
                    };
                    industrialHandoffPersisted = true;
                    allocatedOp = null;
                    localCrmResult = industrialHandoff.deal;
                    aiResult.messagesToSend = [
                      siteWhatsappHandoffMessage || rewritten.messagesToSend[0],
                    ].filter(Boolean) as string[];
                  } else {
                    console.warn(
                      `[SdrEngine] Ponte Site→WhatsApp pós-escape-hatch rewriter não disparada (${conversationId}, ${siteWaRes.reason || "erro"}); mantendo awaiting_approval no site.`,
                    );
                  }
                } catch (siteBridgeErr: any) {
                  console.warn(
                    `[SdrEngine] Aviso na ponte Site→WhatsApp pós-escape-hatch rewriter (${conversationId}):`,
                    siteBridgeErr?.message || siteBridgeErr,
                  );
                }
              }

              if (!handledBySiteWhatsappRewriter) {
                const { prepareIndustrialApproval, notifySdrTeamApprovalPending } = await import(
                  "../triage/industrial-approval-store"
                );
                const approvalPrep = await prepareIndustrialApproval(
                  db,
                  {
                    tenantId,
                    conversationId,
                    flowId: flowState.id,
                    cycle: flowState.startedAt.toISOString(),
                  },
                  {
                    route: reviewRoute,
                    data: updatedCollectedData,
                    clientName: reviewClientName,
                    companyName: reviewCompanyName,
                    contactId: convCheck?.contactId || null,
                    machineDecision,
                    siteContext,
                  },
                );
                if (approvalPrep.prepared && approvalPrep.suggestion) {
                  industrialRoute = reviewRoute;
                  stageAndFunnel = {
                    funnelStage: reviewRoute.funnelStage,
                    targetFunnel: reviewRoute.targetFunnel,
                  };
                  industrialHandoff = {
                    status: "awaiting_approval",
                    operator: null,
                    deal: approvalPrep.suggestion.dealId
                      ? {
                          dealId: approvalPrep.suggestion.dealId,
                          dealTitle: reviewClientName,
                          action: "reused_within_3h",
                          funnelId: approvalPrep.suggestion.suggestedPipelineId || "",
                          stageId: approvalPrep.suggestion.suggestedStageId || "",
                        }
                      : null,
                  };
                  industrialHandoffPersisted = true;
                  allocatedOp = null;
                  localCrmResult = industrialHandoff.deal;
                  pendingApprovalNoteInput = {
                    tenantId,
                    conversationId,
                    cycle: flowState.startedAt.toISOString(),
                    suggestion: approvalPrep.suggestion,
                    collectedData: updatedCollectedData,
                    route: reviewRoute,
                    machineDecision: machineDecision ?? null,
                    sourceChannel: isSiteConversationId(conversationId) ? "site" : "whatsapp",
                  };
                  void notifySdrTeamApprovalPending(db, {
                    tenantId,
                    conversationId,
                    suggestion: approvalPrep.suggestion,
                  }).catch((err: any) =>
                    console.warn("[SdrEngine] Aviso ao notificar setor SDR após escape hatch Gemini:", err?.message),
                  );
                }
                aiResult.messagesToSend = rewritten.messagesToSend;
              }
            } else if (rewritten?.messagesToSend?.length) {
              aiResult.messagesToSend = rewritten.messagesToSend;
            } else if (
              evaluated.rewriteMode === "resolved" &&
              industrialRoute.subflow === "5B_CURRICULO"
            ) {
              aiResult.messagesToSend = [
                `Para enviar seu currículo, pedimos que faça o cadastro pelo Sólides usando este link: ${INDUSTRIAL_CURRICULUM_SOLIDES_URL} — assim nosso RH consegue analisar com calma e dar retorno para você!`,
              ];
            } else if (
              evaluated.rewriteMode === "resolved" &&
              industrialRoute.subflow === "5C_COMPRAS"
            ) {
              aiResult.messagesToSend = [
                `Não realizamos agendamento ou anotação de visitas por aqui. Para propostas de parceria, fornecimento ou apresentação de produtos e serviços, pedimos gentilmente que encaminhe as informações para o e-mail do nosso setor responsável: ${INDUSTRIAL_SUPPLIERS_EMAIL}.`,
              ];
            } else if (
              evaluated.rewriteMode === "resolved" &&
              industrialRoute.subflow === "3_AT_TERCEIROS"
            ) {
              console.warn(
                `[SdrEngine] ⚠️ Rewrite Gemini (resolved / 3_AT_TERCEIROS) indisponível para ${conversationId}; silenciando sem fallback pronto.`,
              );
              return false;
            } else if (
              evaluated.rewriteMode === "awaiting_approval" &&
              industrialBusinessHours?.enabled &&
              industrialBusinessHours.status !== "open"
            ) {
              aiResult.messagesToSend = [
                buildFallbackIndustrialBusinessHoursClosing(industrialBusinessHours, {
                  mode: "awaiting_approval",
                }),
              ];
            } else if (
              evaluated.rewriteMode === "direct_operator_transferred" &&
              industrialBusinessHours?.enabled
            ) {
              aiResult.messagesToSend = [
                buildFallbackIndustrialBusinessHoursClosing(industrialBusinessHours, {
                  operatorName: industrialHandoff.operator?.name || allocatedOp?.name || null,
                  isOperatorAbsent: Boolean(
                    industrialHandoff.operator?.isAbsent ||
                      industrialRoute.targetOperator?.isAbsent,
                  ),
                  mode: "transferred",
                }),
              ];
            } else if (evaluated.safeBubbles.length > 0) {
              aiResult.messagesToSend = evaluated.safeBubbles;
            } else {
              console.warn(
                `[SdrEngine] ⚠️ Rewrite Gemini (${evaluated.rewriteMode}) não retornou balões seguros para ${conversationId}; silenciando sem fallback pronto.`,
              );
              return false;
            }
          } else {
            aiResult.messagesToSend = evaluated.messages;
          }
        }
        // W10.8 (casos Mario e Regian): alinha menção à linha comercial com a decisão efetiva do Decisor
        // (evita prometer "divisão Personnalité" quando o Decisor confirmou SEMI-INDUSTRIAL / "Máquinas").
        const resolvedLineForSpeech: "SEMI-INDUSTRIAL" | "PERSONNALITE" | null =
          machineDecision?.line ||
          (industrialRoute.subflow === "MAQUINAS" && isCompleted && !isIndustrialReviewRoute
            ? "SEMI-INDUSTRIAL"
            : null);
        if (resolvedLineForSpeech === "SEMI-INDUSTRIAL" && aiResult.messagesToSend.length > 0) {
          aiResult.messagesToSend = alignIndustrialLineMentionInMessages(
            aiResult.messagesToSend,
            resolvedLineForSpeech,
          );
        }
      }
      const flowOutcome = industrialTriage
        ? industrialHandoffOutcome(industrialHandoff.status)
        : isCompleted ? (wasAlreadyCompleted ? flowState?.outcome : "transferred") : "in_progress";
      const flowIsFinished = flowOutcome === "transferred" || flowOutcome === "completed";

      const isInformativeNonLeadClosure = Boolean(
        industrialTriage &&
          industrialRoute &&
          isIndustrialInformativeSubflow(industrialRoute.subflow) &&
          industrialHandoff.status === "resolved",
      );
      const isCleanNonLeadDeclineClosure = Boolean(
        industrialTriage &&
          !isInformativeNonLeadClosure &&
          industrialHandoff.status === "resolved" &&
          (isClientDeclinedTurn || (isCordialBotClosingTurn && !partialLeadRescuedAt)),
      );
      const nonLeadAutoCloseReason = isOptOutOrWrongContactTurn
        ? "opt_out_or_wrong_contact"
        : isSeasonalDeferredTurn
          ? "future_seasonal"
          : "no_interest";
      const nonLeadAutoCloseLabel = isOptOutOrWrongContactTurn
        ? "Opt-out / contato incorreto (sem indicação de novo número)"
        : isSeasonalDeferredTurn
          ? "Retorno futuro / projeto parado ou sazonal"
          : "Sem interesse / recusa ou já atendido";
      if (isInformativeNonLeadClosure) {
        stageAndFunnel = {
          ...stageAndFunnel,
          funnelStage: "outros",
        };
      } else if (isCleanNonLeadDeclineClosure) {
        stageAndFunnel = {
          ...stageAndFunnel,
          funnelStage: "outros",
          targetFunnel: null,
        };
        if (updatedCollectedData["SETOR / FUNIL DE DESTINO"]?.value === INDUSTRIAL_REVIEW_FUNNEL) {
          delete updatedCollectedData["SETOR / FUNIL DE DESTINO"];
        }
      }

      if (flowState) {
        const industrialProgress = industrialTriage
          ? computeIndustrialTriageProgress({
              subflow: industrialRoute?.subflow || metaState.subflow || null,
              funnelStage: stageAndFunnel.funnelStage,
              targetFunnel: stageAndFunnel.targetFunnel,
              collectedData: updatedCollectedData,
              company:
                updatedCollectedData["EMPRESA"]?.value || knownClient?.companyName || null,
              document:
                updatedCollectedData["CNPJ OU CPF"]?.value || knownClient?.document || null,
              isCompleted: flowIsFinished,
            })
          : null;

        const updatedMetadata = {
          ...metaState,
          ...(storeTurn ? { vtexLookup: storeTurn.evidence } : {}),
          ...(siteContext ? { siteContext } : {}),
          stepNumber: industrialProgress ? industrialProgress.filledCount : filledCount,
          totalSteps: industrialProgress ? industrialProgress.totalCount : 7,
          followUpStage: 0,
          funnelStage: stageAndFunnel.funnelStage,
          targetFunnel: isCleanNonLeadDeclineClosure ? null : stageAndFunnel.targetFunnel,
          ...(knownClient
            ? {
                knownClient: {
                  companyName: knownClient.companyName,
                  document: knownClient.document || null,
                  contactName: knownClient.contactName || null,
                  accountId: knownClient.accountId || null,
                  lastSector: knownClient.lastSector || null,
                  lastInterest: knownClient.lastInterest || null,
                  source: knownClient.source,
                  confirmed:
                    knownClientConfirmation === "confirmed" ||
                    updatedCollectedData._KNOWN_COMPANY_CONFIRMED?.status === "filled",
                },
              }
            : {}),
          attendanceActorName: aiPersona.name,
          ...(industrialRoute ? {
            triagePolicyVersion: INDUSTRIAL_POLICY_VERSION,
            subflow: industrialRoute.subflow,
            needsReview:
              isInformativeNonLeadClosure ||
              isCleanNonLeadDeclineClosure ||
              isCollectingUnclassifiedPremiumLead
                ? false
                : industrialRoute.needsReview,
            ...(nextInvalidDocRetryCount > 0
              ? {
                  invalidDocRetryCount: nextInvalidDocRetryCount,
                  ...(nextLastInvalidDocDigits ? { lastInvalidDocDigits: nextLastInvalidDocDigits } : {}),
                }
              : {}),
            routeReason: isCleanNonLeadDeclineClosure ? nonLeadAutoCloseReason : industrialRoute.reason,
            missingFields: isCleanNonLeadDeclineClosure ? [] : industrialReadiness?.missing || [],
            handoffStatus: industrialHandoff.status,
            readyForHandoff:
              isInformativeNonLeadClosure || isCleanNonLeadDeclineClosure
                ? false
                : Boolean(industrialReadiness?.ready),
            ...(isInformativeNonLeadClosure
              ? {
                  pendingApproval: null,
                  informativeAutoClosed: true,
                  informativeAutoClosedAt: now.toISOString(),
                  sdrHidden: false,
                }
              : isCleanNonLeadDeclineClosure
                ? {
                    pendingApproval: null,
                    nonLeadAutoClosed: true,
                    nonLeadAutoClosedAt: now.toISOString(),
                    nonLeadAutoCloseReason,
                    ...(isOptOutOrWrongContactTurn
                      ? {
                          optOutRequested: true,
                          optOutRequestedAt: now.toISOString(),
                        }
                      : {}),
                    sdrHidden: true,
                    sdrHiddenBy: {
                      operatorId: null,
                      operatorName: `${aiPersona.name} (Auto-descarte)`,
                      at: now.toISOString(),
                      reason: nonLeadAutoCloseLabel,
                    },
                  }
                : {}),
            ...(industrialHandoffPersisted ||
            aiResult.messagesToSend.length === 0 ||
            isClientDeclinedTurn ||
            isInformativeNonLeadClosure ||
            isCleanNonLeadDeclineClosure
              ? {
                  turnRecoveryMessageId: null,
                  turnRecoveryAttempts: 0,
                  turnRecoveryNextAttemptAt: null,
                }
              : {}),
            ...(machineDecision ? { machineDecision } : {}),
            ...(finalSubflowValidation ? { finalSubflowValidation } : {}),
            ...(detectedThirdPartyReferral
              ? {
                  thirdPartyContactReferral: {
                    ...detectedThirdPartyReferral,
                    detectedAt: now.toISOString(),
                  },
                }
              : {}),
            pendingDirectOperatorOffer:
              (resolvedDirectOperator?.status === "offer_transfer" ||
                resolvedDirectOperator?.status === "operator_absent") &&
              resolvedDirectOperator.operator
                ? {
                    operatorId: resolvedDirectOperator.operator.id,
                    operatorName: resolvedDirectOperator.operator.name,
                    citedName: resolvedDirectOperator.citedName || resolvedDirectOperator.operator.name,
                    kind: resolvedDirectOperator.status,
                    offeredAt: now.toISOString(),
                  }
                : null,
          } : {}),
          ...(localCrmResult
            ? {
                localCrmDealId: localCrmResult.dealId,
                localCrmDealTitle: localCrmResult.dealTitle,
                localCrmDealAction: localCrmResult.action,
              }
            : {}),
          ...(partialLeadRescuedAt ? { partialLeadRescuedAt } : {}),
          ...(isSiteChannelTurn
            ? {
                siteWhatsappMigrationOfferPending:
                  siteMigrationAction === "offer_whatsapp"
                    ? true
                    : siteMigrationAction === "decline_stay_site" ||
                        siteMigrationAction === "insist_phone_call" ||
                        siteMigrationAction === "confirm_whatsapp"
                      ? false
                      : metaState.siteWhatsappMigrationOfferPending === true,
              }
            : {}),
          ...(allocatedOp?.id ? { allocatedOperatorId: allocatedOp.id } : {}),
          ...(allocatedOp?.name ? { allocatedOperatorName: allocatedOp.name } : {}),
        };

        if (!industrialHandoffPersisted) {
          const persistCollection = async (executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]) => {
            await executor.select({ id: conversations.id }).from(conversations)
              .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId))).for("update");
            const persisted = await executor
              .update(agentFlowStates)
              .set({
                currentStep: industrialTriage
                  ? isClientDeclinedTurn
                    ? "Encerrado (Sem interesse)"
                    : isCordialBotClosingTurn
                      ? partialLeadRescuedAt
                        ? "Encerrado (Lead Parcial Site)"
                        : "Encerrado (Sem interesse)"
                      : industrialReadiness?.action === "inform"
                      ? "Concluído (Informativo)"
                      : industrialHandoff.status === "waiting_for_team"
                        ? "Aguardando equipe"
                        : industrialHandoff.status === "handoff_failed"
                          ? "Encaminhamento pendente"
                          : flowIsFinished
                            ? "Concluído"
                            : industrialRoute?.needsReview
                              ? "Aguardando análise"
                              : "Em Qualificação"
                  : isCompleted ? "Concluído" : "Em Qualificação",
                collectedData: updatedCollectedData,
                metadata: industrialTriage ? sql`${agentFlowStates.metadata} || ${JSON.stringify(updatedMetadata)}::jsonb` : updatedMetadata,
                lastInteractionAt: now,
                completedAt: flowIsFinished ? (flowState.completedAt || now) : null,
                outcome: flowOutcome,
              })
              .where(and(eq(agentFlowStates.id, flowState.id), eq(agentFlowStates.tenantId, tenantId),
                ...(industrialTriage ? [eq(agentFlowStates.outcome, "in_progress"), isNull(agentFlowStates.completedAt),
                  sql`date_trunc('milliseconds', ${agentFlowStates.lastInteractionAt}) = ${flowState.lastInteractionAt.toISOString()}::timestamp`,
                  sql`(${agentFlowStates.metadata}->'handoffRequest' IS NULL OR ${agentFlowStates.metadata}->'handoffRequest' = 'null'::jsonb)`] : [])))
              .returning();
            if (industrialTriage && flowState && persisted[0]) {
              await appendIndustrialJournal(executor as Parameters<Parameters<typeof db.transaction>[0]>[0], flowState, persisted[0], "collection", batchItems.map(item => item.messageId || "").join(":"));
            }
            return persisted;
          };
          const persisted = await db.transaction(persistCollection);
          if (industrialTriage && persisted.length === 0) {
            console.warn(
              `[SdrEngine][${tenantId}] ⚠️ persistCollection não atualizou agentFlowStates (${flowState.id}) na conversa ${conversationId} — abortando envio para preservar consistência.`,
            );
            return false;
          }
        }

        // Sincronizar o Contato no DB local (Nome, CNPJ, CPF, Receita Federal) e notificar a interface
        if (convCheck?.contactId) {
          await syncContactDataFromTriage(
            tenantId,
            convCheck.contactId,
            updatedCollectedData,
            undefined,
            knownClient?.accountId || null,
          );
        }

        // Notificar Kanban SDR em tempo real sobre atualização de coluna / dados / card CRM
        SessionManager.getInstance().notifyPublic(tenantId, {
          type: "sdr_flow_updated",
          conversationId,
          funnelStage: stageAndFunnel.funnelStage,
          targetFunnel: stageAndFunnel.targetFunnel,
          outcome: flowOutcome,
          ...(industrialTriage ? { handoffStatus: industrialHandoff.status, subflow: industrialRoute?.subflow } : {}),
          localCrmDeal: localCrmResult,
        });
      }

      // ── Salvar interpretação de mídia na mensagem do cliente (memória visual futura) ──
      if (industrialTriage) {
        if (!isClientDeclinedTurn && !useVtexDirectReply) {
          const finalPortfolioGuard = guardIndustrialPortfolioDenial({
            messages: aiResult.messagesToSend,
            hasMatchedBlockedFamily: hasMatchedBlockedFamilyInTurn,
            subflow: industrialRoute?.subflow || null,
            missingFields: isCompleted ? [] : industrialReadiness?.missing || [],
            collectedData: updatedCollectedData,
            knownCompanyToConfirm: portfolioGuardPendingKnownCompany,
            hasCatalogMatches: hasCatalogMatchesInTurn,
          });
          if (finalPortfolioGuard.intercepted) {
            console.warn(
              `[SdrEngine][${tenantId}] 🛡️ Guarda final anti-negativa interceptou resposta pós-reescrita (${conversationId}): ${finalPortfolioGuard.reasons.join(", ")}`,
            );
            aiResult.messagesToSend = finalPortfolioGuard.messages;
          }
        }
        const trustedCommercialHistory = filterActiveTrustedCommercialHistory(
          historyMsgs
            .filter((m: any) => (m.senderType === "bot" || m.senderType === "agent") && !m.isInternalNote)
            .slice(-12)
            .map((m: any) => ({ content: String(m.content || ""), sentAt: m.sentAt })),
          promptNow,
        );
        aiResult.messagesToSend = guardVtexMessages(
          aiResult.messagesToSend,
          useVtexDirectReply ? storeTurn?.messages || [] : [],
          { trustedCommercialHistory, referenceDate: promptNow },
        );
      }
      // Se o Gemini retornou uma mediaDescription, salvamos na mensagem do cliente que
      // continha a mídia para que em turnos futuros a Valentina saiba o que foi visto/ouvido
      // sem precisar reenviar o binário da imagem/áudio/PDF.
      const mediaTargetMessageId = mediaItem?.messageId || hydratedDbAttachments[0]?.messageId || "";
      if (aiResult.mediaDescription && mediaTargetMessageId) {
        const sanitizedMediaDesc = isDegenerativeAudioTranscription(aiResult.mediaDescription)
          ? INAUDIBLE_AUDIO_TRANSCRIPTION_MARKER
          : aiResult.mediaDescription;
        try {
          await db
            .update(messages)
            .set({ mediaInterpretation: sanitizedMediaDesc } as any)
            .where(and(eq(messages.id, mediaTargetMessageId), eq(messages.tenantId, tenantId)));
          console.log(`[SdrEngine] 📸 Interpretação de mídia salva na mensagem ${mediaTargetMessageId}: "${sanitizedMediaDesc.slice(0, 60)}..."`);
        } catch (mediaErr: any) {
          // Não é crítico — falha silenciosa para não bloquear o fluxo
          console.warn("[SdrEngine] Aviso: não foi possível salvar mediaInterpretation:", mediaErr?.message);
        }
      }
      // ── Fim memória visual ──────────────────────────────────────────────────────────

      if (signal?.aborted) return false;

      // ── GATILHOS DE LIGAÇÃO ATIVA EM TEMPO REAL ──────────────────────────────
      // Todos os gatilhos geram um áudio dinâmico de aviso via ElevenLabs e disparam a chamada em 5s.
      // Apenas para tenant "valem" — tecfag permanece inativo.
      const meta = (flowState?.metadata as Record<string, any>) || {};
      const clientFullText = batchItems.map((i) => i.text).join(" ").toLowerCase().trim();

      // Gatilho 1: Cliente frustrado / sentimento negativo severo
      const isFrustrated = (
        aiResult as any
      ).sentiment === "negative" ||
        /não\s*(tô|to|tou|estou|vou|consigo|aguento)\s*(mais|esperando|conseguindo)|que\s*(saco|raiva|absurdo)|péssimo\s*atendimento|muito\s*(demorado|ruim|lento)|isso\s*é\s*(um\s*absurdo|ridículo|horrível)|não\s*me\s*(responderam|atenderam)/i.test(clientFullText);

      // Gatilho 2: Pedido explícito de ligação pelo cliente
      const wantsCall = /\b(me\s*liga|pode\s*me\s*ligar|quero\s*(falar|conversar)\s*(por\s*telefone|ao\s*telefone|ligação)|prefiro\s*(por\s*telefone|falar|ligar)|me\s*chama|me\s*contacta?\s*por\s*telefone|fala\s*comigo\s*por\s*telefone|liga\s*(pra\s*mim|para\s*mim))\b/i.test(clientFullText);

      // Gatilho 3: Lead VIP / Alto volume (>= 50.000 unidades) — aciona se cliente aceitar proposta de ligação
      const quantityVal = updatedCollectedData["QUANTIDADE DE UNIDADES"]?.value || updatedCollectedData["QUANTIDADE"]?.value || "";
      const numericQuantity = parseInt(String(quantityVal).replace(/\D/g, ""), 10);
      const isVip = !isNaN(numericQuantity) && numericQuantity >= 50000;

      if (tenantId === "valem" && !meta.callTriggered && (isFrustrated || wantsCall || isVip) && !signal?.aborted) {
        let callReason = "";
        let announceText = "";

        if (isFrustrated) {
          callReason = "frustração_detectada";
          announceText = "[warmly] Claro, vou te ligar agora.";
        } else if (wantsCall) {
          callReason = "pedido_explicito";
          announceText = "[warmly] Claro, vou te ligar agora.";
        } else if (isVip) {
          callReason = "lead_vip_alto_volume";
          announceText = "[enthusiastic] Perfeito, vou te ligar agora!";
        }

        console.log(`[SdrEngine] 📞 Gatilho de ligação ativado (${callReason}). Enviando aviso por áudio e disparando chamada em 5s...`);

        // Marcar que a ligação foi disparada para não repetir
        if (flowState) {
          const newMeta = { ...meta, callTriggered: true, callReason };
          await db.update(agentFlowStates).set({ metadata: newMeta }).where(and(eq(agentFlowStates.id, flowState.id), eq(agentFlowStates.tenantId, tenantId)));
        }

        // 1. Enviar aviso de áudio dinâmico (ElevenLabs) anunciando a ligação
        void this.sendDynamicPttAudio(tenantId, conversationId, contactPhone, announceText, signal);

        // 2. Aguardar 5s e disparar chamada (fire & forget para não bloquear o retorno do processamento)
        void (async () => {
          await new Promise((r) => setTimeout(r, 5000));
          if (signal?.aborted) return;
          try {
            const callRes = await triggerOutboundCallInternal({
              tenantId,
              phone: contactPhone,
              accountSid: configData.twilioAccountSid || configData.twilioSid,
              authToken: configData.twilioAuthToken || configData.twilioToken,
            });
            console.log(`[SdrEngine] 🚀 Chamada ativa disparada (${callReason})! Sucesso: ${callRes.success} | CallSid: ${callRes.callSid || "N/A"}`);
          } catch (callErr: any) {
            console.error(`[SdrEngine] ❌ Erro ao disparar chamada ativa:`, callErr?.message || callErr);
          }
        })();

        return true;
      }
      // ── FIM GATILHOS DE LIGAÇÃO ───────────────────────────────────────────────

      // 11. Envio de Mensagens de Texto / Áudio Dinâmico ElevenLabs
      const dynamicAudio = aiResult.audioMessage && aiResult.audioMessage.text?.trim() ? aiResult.audioMessage : null;

      // DEDUPLICAÇÃO DEFENSIVA DE SAUDAÇÃO:
      // Protege contra dois cenários:
      // A) Gemini retorna o greeting em messagesToSend mesmo quando o sistema já injeta greeting via código (isFirstMessage)
      // B) Outra instância/processo já enviou o greeting antes (botAlreadyResponded)
      if (aiResult.messagesToSend.length > 0) {
        // LOG diagnóstico para rastrear se Gemini está duplicando no array
        console.log(`[SdrEngine] 📤 messagesToSend do Gemini (${aiResult.messagesToSend.length} balões):`, JSON.stringify(aiResult.messagesToSend));

        // Verificar se DB já tem mensagens do bot para esta conversa nesta sessão de triagem
        const existingBotMsg = await db.select({ id: messages.id })
          .from(messages)
          .where(
            and(
              eq(messages.tenantId, tenantId),
              eq(messages.conversationId, conversationId),
              eq(messages.senderType, "bot"),
              eq(messages.isInternalNote, false),
              ...(industrialTriage ? [inArray(messages.status, ["sent", "accepted", "delivered", "read"])] : []),
              ...(flowState?.startedAt ? [gte(messages.sentAt, flowState.startedAt)] : [])
            )
          )
          .limit(1);
        const botAlreadyResponded = existingBotMsg.length > 0 || siteWidgetAlreadyGreeted;

        // Como o código injeta a saudação oficial em isFirstMessage no fluxo legado (Valem), ou se o bot já respondeu antes,
        // qualquer saudação/apresentação retornada pelo Gemini em messagesToSend deve ser removida para não duplicar.
        // No modo industrial (Fagner), `finalizeIndustrialOpeningMessages` já controlou abertura e continuidade com contexto;
        // aqui apenas removemos eventual reapresentação em corrida entre processos (`botAlreadyResponded`), sem nunca trocar por "Como posso te ajudar?".
        if (!industrialTriage && (isFirstMessage || botAlreadyResponded)) {
          const greetingPatterns = [
            /^(boa\s*(tarde|noite)|bom\s*dia)[!.]?\s*$/i,
            /^eu\s+sou\s+(a\s+)?valentina\b/i,
            /^eu\s+sou\s+(o\s+)?fagner\b/i,
          ];
          const before = aiResult.messagesToSend.length;
          aiResult.messagesToSend = aiResult.messagesToSend.filter(
            msg => !greetingPatterns.some(p => p.test(msg.trim()))
          );
          if (aiResult.messagesToSend.length < before) {
            console.log(
              `[SdrEngine] ⚠️ DEDUPLICAÇÃO: removidas ${before - aiResult.messagesToSend.length} mensagem(ns) de saudação do array do Gemini (${isFirstMessage ? "saudação oficial será enviada pelo sistema" : "bot já havia respondido na sessão"}).`
            );
          }
          if ((isFirstMessage || siteWidgetAlreadyGreeted) && aiResult.messagesToSend.length === 0) {
            aiResult.messagesToSend = ["Como posso te ajudar?"];
          }
        } else if (industrialTriage && botAlreadyResponded && aiResult.messagesToSend.length > 0) {
          const cleaned = aiResult.messagesToSend
            .map((msg) => stripDuplicatePersonaIntroduction(msg, aiPersona.name))
            .filter(Boolean);
          const changed =
            cleaned.length > 0 &&
            (cleaned.length !== aiResult.messagesToSend.length ||
              cleaned.some((m, i) => m !== aiResult.messagesToSend[i]?.trim()));
          if (changed) {
            console.log(
              `[SdrEngine] ⚠️ DEDUPLICAÇÃO INDUSTRIAL: apresentação duplicada removida em sessão já iniciada.`,
            );
            aiResult.messagesToSend = cleaned;
          }
        }

        // Remove mensagens duplicadas idênticas dentro do próprio array
        const seen = new Set<string>();
        aiResult.messagesToSend = aiResult.messagesToSend.filter(msg => {
          const key = msg.trim().toLowerCase();
          if (seen.has(key)) {
            console.log(`[SdrEngine] ⚠️ DEDUPLICAÇÃO: mensagem duplicada removida do array do Gemini: "${msg.slice(0, 60)}"`);
            return false;
          }
          seen.add(key);
          return true;
        });

        // Trava anti-duplicação inter-turnos (caso Fabio 19:26/19:27): se o bot acabou de enviar
        // exatamente as mesmas mensagens nos últimos 2 minutos sem nenhuma nova mensagem do cliente depois,
        // evita reenvio duplicado ao WhatsApp.
        if (industrialTriage && aiResult.messagesToSend.length > 0) {
          const twoMinAgo = new Date(Date.now() - 120_000);
          const recentConvMsgs = await db
            .select({
              senderType: messages.senderType,
              content: messages.content,
              sentAt: messages.sentAt,
            })
            .from(messages)
            .where(
              and(
                eq(messages.tenantId, tenantId),
                eq(messages.conversationId, conversationId),
                eq(messages.isInternalNote, false),
                gte(messages.sentAt, twoMinAgo),
              ),
            )
            .orderBy(desc(messages.sentAt))
            .limit(8);

          const latestMsgIn2m = recentConvMsgs[0];
          if (latestMsgIn2m && latestMsgIn2m.senderType === "bot") {
            const recentBotSet = new Set(
              recentConvMsgs
                .filter((m) => m.senderType === "bot")
                .map((m) => String(m.content || "").trim().toLowerCase()),
            );
            const allAlreadySentRecently = aiResult.messagesToSend.every((m) =>
              recentBotSet.has(m.trim().toLowerCase()),
            );
            if (allAlreadySentRecently) {
              console.log(
                `[SdrEngine] 🛑 DEDUPLICAÇÃO INTER-TURNOS: resposta idêntica já enviada nos últimos 2 min na conversa ${conversationId}. Abortando reenvio duplicado.`,
              );
              return true;
            }
          }
        }
      }

      const dynamicAudioFinal = dynamicAudio;
      const batchTriggerIds = batchItems
        .map((item) => item.messageId)
        .filter((id): id is string => Boolean(id));
      const isTerminalIndustrialTurn =
        industrialTriage &&
        industrialHandoffPersisted &&
        ["awaiting_approval", "transferred", "resolved"].includes(industrialHandoff.status);
      const deliveryTurnContext: IndustrialDeliveryContext | undefined = flowState
        ? {
            flowId: flowState.id,
            cycle: flowState.startedAt.toISOString(),
            ...(!isTerminalIndustrialTurn && batchTriggerIds.length > 0
              ? { triggerIds: batchTriggerIds }
              : {}),
          }
        : undefined;
      const industrialImageItems: IndustrialBotItem[] = [];
      let industrialGreetingMessages: string[] = [];

      if (dynamicAudio && dynamicAudio.position === "before_text" && !signal?.aborted) {
        await this.sendDynamicPttAudio(
          tenantId,
          conversationId,
          contactPhone,
          dynamicAudio.text,
          signal
        );
      }

      // No modo industrial (Fagner): marca greetingDone=true apenas agora que o turno não foi abortado
      // (evita perder apresentação quando Stop & Restart cancela o primeiro turno no meio).
      if (
        industrialTriage &&
        industrialOpeningPlan?.mode === "fresh_inbound_first_turn" &&
        !greetingAlreadyDone &&
        flowState &&
        !signal?.aborted
      ) {
        await db.update(agentFlowStates)
          .set({ metadata: sql`${agentFlowStates.metadata} || '{"greetingDone":true}'::jsonb` })
          .where(and(
            eq(agentFlowStates.id, flowState.id),
            eq(agentFlowStates.tenantId, tenantId),
            eq(agentFlowStates.outcome, "in_progress"),
            isNull(agentFlowStates.completedAt),
          ));
      }

      // GREETING INJETADO PELO CÓDIGO (fluxo legado / Valem — no modo industrial a abertura contextual já vem finalizada em aiResult.messagesToSend):
      if (!industrialTriage && isFirstMessage && !signal?.aborted) {
        const aiPersonaForGreeting = getAiPersona(tenantId);
        const greetingPrep = /^grupo\b/i.test(aiPersonaForGreeting.company) ? "do" : "da";
        const greetingMessages = [
          greeting,
          `Eu sou ${aiPersonaForGreeting.gender === "female" ? "a" : "o"} ${aiPersonaForGreeting.name}, ${greetingPrep} ${aiPersonaForGreeting.company} 😊`,
        ];
        console.log(`[SdrEngine] 👋 Injetando greeting via código (isFirstMessage=true): ${JSON.stringify(greetingMessages)}`);
        await this.sendHumanizedBotMessages(tenantId, conversationId, contactPhone, greetingMessages, signal, null, null, allocatedOp?.id || null,
          deliveryTurnContext ? { ...deliveryTurnContext, scope: "greeting" } : undefined);
      }

      if ((!dynamicAudio || dynamicAudio.position !== "only_audio") && aiResult.messagesToSend.length > 0 && !signal?.aborted) {
        // ── INTERCEPTAÇÃO DE IMAGENS FORMATO REAL ────────────────────────────
        // Extrai tags [SEND_IMAGE:url] dos balões, envia imagem via Baileys e
        // remove as tags do texto antes de chegar no sendHumanizedBotMessages.
        const SEND_IMAGE_RE = /\[SEND_IMAGE:([^\]]+)\]/gi;
        const rawImageUrlsToSend: string[] = [];

        aiResult.messagesToSend = aiResult.messagesToSend.map((msg) => {
          let match: RegExpExecArray | null;
          SEND_IMAGE_RE.lastIndex = 0;
          while ((match = SEND_IMAGE_RE.exec(msg)) !== null) {
            rawImageUrlsToSend.push(match[1].trim());
          }
          return msg.replace(/\[SEND_IMAGE:[^\]]+\]/gi, "").trim();
        }).filter(Boolean);

        // ── Controle de Fotos na Janela de 24h + Pareamento de Catálogo ───────
        const effectivePhotoQueryText = [combinedBatchText, aiResult.mediaDescription || ""]
          .map((s) => String(s || "").trim())
          .filter(Boolean)
          .join("\n");
        const isExplicitClientPhotoReq = isExplicitMachinePhotoRequest(effectivePhotoQueryText);
        const explicitModelMentionedForPhoto =
          hasExplicitMachineModelCode(effectivePhotoQueryText) ||
          hasExplicitMachineModelCode(updatedCollectedData["MÁQUINA / PEÇA / INTERESSE"]?.value || "") ||
          hasExplicitMachineModelCode(conversationHistoryText) ||
          hasExplicitMachineModelCode(priorConversationHistoryText) ||
          (isExplicitClientPhotoReq && hasExplicitMachineModelCode(aiResult.messagesToSend.join("\n")));
        const nowMs = Date.now();
        const todayStartMs = new Date(
          new Date().getFullYear(),
          new Date().getMonth(),
          new Date().getDate(),
          0,
          0,
          0,
          0
        ).getTime();
        const active24hWindowStartMs = Math.max(todayStartMs, nowMs - 24 * 60 * 60 * 1000);
        const alreadySentUrlsAndKeysIn24h = new Set<string>();
        let botImagesSentIn24hCount = 0;
        for (const hm of historyMsgs) {
          if (hm.senderType !== "bot" || hm.type !== "image") continue;
          const hmTimeMs = hm.createdAt ? new Date(hm.createdAt).getTime() : 0;
          if (hmTimeMs < active24hWindowStartMs) continue;
          botImagesSentIn24hCount += 1;
          const mUrl = String(hm.mediaUrl || "").trim();
          if (mUrl) {
            alreadySentUrlsAndKeysIn24h.add(mUrl.toLowerCase());
            const base = path.basename(mUrl);
            const meta = extractPhotoModelMetadata(base);
            if (meta?.normalizedModelKey) {
              alreadySentUrlsAndKeysIn24h.add(meta.normalizedModelKey.toLowerCase());
            }
          }
        }

        const isIndustrialClosingOrHandoffTurn =
          industrialTriage &&
          (aiResult.isCompleted ||
            aiResult.shouldTransfer ||
            industrialHandoff?.status === "awaiting_approval" ||
            industrialHandoff?.status === "resolved" ||
            industrialHandoff?.status === "transferred");

        const INDUSTRIAL_PHOTO_BLOCKED_SUBFLOWS = new Set([
          "3_AT",
          "3_AT_TERCEIROS",
          "POS_VENDA",
          "4A_RASTREAR",
          "4B_NF",
          "2A_BOLETO",
          "2B_NF",
          "2C_OUTROS",
        ]);
        const isIndustrialPhotoBlockedBySubflow = Boolean(
          industrialTriage &&
            industrialRoute?.subflow &&
            INDUSTRIAL_PHOTO_BLOCKED_SUBFLOWS.has(industrialRoute.subflow),
        );

        const industrialPhotoAllowed =
          isExplicitClientPhotoReq &&
          !isIndustrialClosingOrHandoffTurn &&
          !isIndustrialPhotoBlockedBySubflow &&
          (!industrialMachineSuggestionGate?.suppressModelListing || explicitModelMentionedForPhoto);

        let imageUrlsToSend = Array.from(new Set(rawImageUrlsToSend)).filter((imgUrl) => {
          // No modo industrial (Fagner): NUNCA envia fotos proativamente ou durante a triagem sem
          // pedido explícito de foto/imagem do cliente (e bloqueia se ainda não há modelo específico ou coleta completa).
          if (industrialTriage) {
            if (!industrialPhotoAllowed) return false;
            return true;
          }
          if (isExplicitClientPhotoReq) return true;
          const lowerUrl = imgUrl.toLowerCase();
          if (alreadySentUrlsAndKeysIn24h.has(lowerUrl)) return false;
          const base = path.basename(imgUrl);
          const meta = extractPhotoModelMetadata(base);
          if (meta?.normalizedModelKey && alreadySentUrlsAndKeysIn24h.has(meta.normalizedModelKey.toLowerCase())) {
            return false;
          }
          return true;
        });

        if (industrialTriage) {
          const maxIndustrialImagesPerTurn = industrialPhotoAllowed ? 3 : 0;
          imageUrlsToSend = imageUrlsToSend.slice(0, maxIndustrialImagesPerTurn);
        }

        if (imageUrlsToSend.length === 0) {
          const combinedTurnText = `${effectivePhotoQueryText}\n${aiResult.messagesToSend.join("\n")}`;
          const allowProactivePhotoFallback = industrialTriage
            ? industrialPhotoAllowed
            : isExplicitClientPhotoReq ||
              /\b(?:envasadora|seladora|datador|empacotadora|fechadora|tampadora|rotuladora|encapsuladora|c[aá]psula|dosadora|alimentador|esteira|t[uú]nel|m[aá]quina|equipamento)\b/i.test(
                combinedTurnText
              );
          if (allowProactivePhotoFallback) {
            try {
              const photoRecentHistoryMessages = [
                ...[...historyMsgs].reverse().slice(0, 8).map((m: any) => String(m.content || "")),
                ...(isExplicitClientPhotoReq
                  ? [...priorRawMessages].reverse().slice(0, 8).map((m: any) => String(m.content || ""))
                  : []),
              ];
              let pairedPhotos = await resolveMatchingCatalogPhotos(tenantId, {
                userText: effectivePhotoQueryText,
                aiReplyText: aiResult.messagesToSend.join("\n"),
                allowedContextText: industrialTriage ? knowledgeContext : undefined,
                recentHistoryMessages: photoRecentHistoryMessages,
                alreadySentPhotoKeysInWindow: alreadySentUrlsAndKeysIn24h,
                isExplicitRequest: isExplicitClientPhotoReq,
                maxPhotos:
                  industrialTriage && isExplicitClientPhotoReq && isMultiOrFamilyMachinePhotoRequest(effectivePhotoQueryText)
                    ? 3
                    : 1,
              });
              if (
                pairedPhotos.length === 0 &&
                industrialTriage &&
                isExplicitClientPhotoReq &&
                (priorConversationHistoryText || updatedCollectedData["MÁQUINA / PEÇA / INTERESSE"]?.value)
              ) {
                const photoCampaignHistoryContext = [
                  knowledgeContext,
                  updatedCollectedData["MÁQUINA / PEÇA / INTERESSE"]?.value || "",
                  conversationHistoryText,
                  priorConversationHistoryText,
                ]
                  .filter(Boolean)
                  .join("\n");
                pairedPhotos = await resolveMatchingCatalogPhotos(tenantId, {
                  userText: effectivePhotoQueryText,
                  aiReplyText: aiResult.messagesToSend.join("\n"),
                  allowedContextText: photoCampaignHistoryContext,
                  recentHistoryMessages: photoRecentHistoryMessages,
                  alreadySentPhotoKeysInWindow: alreadySentUrlsAndKeysIn24h,
                  isExplicitRequest: true,
                  maxPhotos: 1,
                });
              }
              if (
                pairedPhotos.length === 0 &&
                industrialTriage &&
                isExplicitClientPhotoReq &&
                aiResult.mediaDescription &&
                hasExplicitMachineModelCode(aiResult.mediaDescription)
              ) {
                pairedPhotos = await resolveMatchingCatalogPhotos(tenantId, {
                  userText: aiResult.mediaDescription,
                  aiReplyText: aiResult.messagesToSend.join("\n"),
                  allowedContextText: aiResult.mediaDescription,
                  recentHistoryMessages: photoRecentHistoryMessages,
                  alreadySentPhotoKeysInWindow: alreadySentUrlsAndKeysIn24h,
                  isExplicitRequest: true,
                  maxPhotos: 1,
                });
              }
              for (const p of pairedPhotos) {
                if (p.mediaUrl) imageUrlsToSend.push(p.mediaUrl);
              }
            } catch (pairErr: any) {
              console.warn("[SdrEngine] Falha ao parear foto do catálogo:", pairErr?.message);
            }
          }
        }

        // 🔍 Diagnóstico: logar se Gemini/Catálogo gerou SEND_IMAGE ou não
        console.log(`[SdrEngine] 🔍 DIAGNÓSTICO: imageUrlsToSend=${JSON.stringify(imageUrlsToSend)} | explicit=${isExplicitClientPhotoReq} | messagesToSend count=${aiResult.messagesToSend.length}`);

        if (imageUrlsToSend.length > 0 && !signal?.aborted) {
          // Carrega base64 APENAS das imagens solicitadas do banco (evitando puxar 99 MB de todas as 447 fotos)
          const realMediaFiles = await getRealMediaFiles(tenantId, imageUrlsToSend);
          console.log(`[SdrEngine] 🔍 realMediaFiles carregados: ${realMediaFiles.length} arquivo(s) | base64 presente: ${realMediaFiles.filter(f => f.base64Data).length}`);

          for (const imageRelUrl of imageUrlsToSend) {
            if (signal?.aborted) break;
            if (industrialTriage) {
              const ownerBeforeImg = await db.query.conversations.findFirst({
                where: (t, { eq: dEq, and: dAnd }) => dAnd(dEq(t.tenantId, tenantId), dEq(t.id, conversationId)),
              });
              if (
                !ownerBeforeImg ||
                !isIndustrialOwnerStillValidForSend({
                  queueState: ownerBeforeImg.queueState,
                  operatorId: ownerBeforeImg.operatorId,
                  expectedOperatorId: allocatedOp?.id || null,
                })
              ) {
                break;
              }
            }
            try {
              const mediaFile = realMediaFiles.find(f => f.mediaUrl === imageRelUrl);
              let imgBuffer: Buffer;
              let mimeType: string;
              const fileName = path.basename(imageRelUrl) || "catalogo.jpg";

              if (mediaFile?.base64Data) {
                // ✅ Fonte primária: base64 persistido no banco de dados
                imgBuffer = Buffer.from(mediaFile.base64Data, "base64");
                mimeType = mediaFile.mimeType || "image/jpeg";
                console.log(`[SdrEngine] 🖼️ Imagem carregada do banco DB: ${imageRelUrl} (${imgBuffer.length} bytes)`);
              } else {
                // ⚠️ Fallback: tenta ler do disco (funciona local com volume montado)
                const filePath = path.join(KNOWLEDGE_MEDIA_DIR, fileName);
                console.log(`[SdrEngine] 🖼️ Fallback — lendo do disco: ${filePath}`);
                imgBuffer = await readFile(filePath);
                const ext = imageRelUrl.split(".").pop()?.toLowerCase() || "jpg";
                mimeType = ext === "png" ? "image/png" : ext === "gif" ? "image/gif" : ext === "webp" ? "image/webp" : "image/jpeg";
              }

              if (industrialTriage) {
                industrialImageItems.push({ text: "", image: { buffer: imgBuffer, mimeType, fileName,
                  ...(isSiteConversationId(conversationId) ? { publicUrl: buildSiteCatalogMediaUrl(tenantId, imageRelUrl) } : {}) } });
                continue;
              }
              await sendBotPresence(tenantId, conversationId, contactPhone, "composing");
              await new Promise(r => setTimeout(r, 800));
              await sendBotCatalogImage({
                tenantId,
                conversationId,
                phone: contactPhone,
                imgBuffer,
                mimeType,
                fileName,
                caption: "",
                expectedOperatorId: allocatedOp?.id || null,
                deliveryContext: deliveryTurnContext,
              });
              console.log(`[SdrEngine] ✅ Imagem enviada e registrada para ${contactPhone}`);
              await new Promise(r => setTimeout(r, 600));
            } catch (imgErr: any) {
              if (!signal?.aborted) {
                console.error(`[SdrEngine] ❌ Falha ao carregar/enviar imagem Formato Real (seguindo com texto):`, imgErr?.message || imgErr);
              }
              if (signal?.aborted) return false;
            }
          }
        }
        // ── FIM INTERCEPTAÇÃO DE IMAGENS ─────────────────────────────────────

        if (industrialHandoff?.status === "transferred" && industrialHandoffStoreRef && industrialHandoffKeyRef) {
          if (industrialImageItems.length) {
            const { sendIndustrialBotBatch } = await import("./industrial-outbound");
            const result = await sendIndustrialBotBatch({ tenantId, conversationId, scope: "handoff-catalog", items: industrialImageItems,
              expectedOperatorId: allocatedOp?.id || null, signal,
              context: deliveryTurnContext });
            if (!result.sent) return false;
          }
          const store = industrialHandoffStoreRef as ReturnType<typeof createIndustrialHandoffStore>;
          const key = industrialHandoffKeyRef as { tenantId: string; conversationId: string; flowId: string; cycle: string };
          const claimed = await store.claimPostCommitOutbox(key, { immediate: true });
          if (claimed) {
            const { notifyOperatorLeadTransferred } = await import("./operator-notifications");
            const ack = await deliverIndustrialPostCommit({ key, ...claimed }, {
              notifyOperator: notifyOperatorLeadTransferred,
              getContactPhone: async () => contactPhone,
              sendText: params => signal?.aborted ? Promise.resolve({ sent: false }) : sendSdrChannelText(params),
            });
            await store.ackPostCommit(key, ack);
            await store.recordPostCommitFailure(key, {
              operatorFailed: claimed.needOperatorNotification && !ack.operatorNotified,
              clientFailed: claimed.needClientConfirmation && !ack.clientNotified,
            });
          }
        } else {
          let industrialQuoteIdsByIndex: Array<string | undefined> | undefined;
          if (industrialTriage) {
            const activeChannel: "site" | "whatsapp" = isSiteConversationId(conversationId)
              ? "site"
              : "whatsapp";
            const batchQuotables: QuotableMessageRef[] = batchItems
              .filter((item) => Boolean(item.messageId))
              .map((item) => ({
                id: item.messageId!,
                senderType: "client",
                content: item.text,
                provider: activeChannel === "site" ? "livechat" : "meta",
                mediaType: item.mediaType,
                isCurrentBatch: true,
              }));
            const batchMediaItem = batchItems.find(
              (item) =>
                Boolean(item.messageId) &&
                (item.mediaType === "audio" ||
                  item.mediaType === "image" ||
                  item.mediaType === "document"),
            );
            const resolvedBodyQuotes = resolveIndustrialBubbleQuotes({
              tenantId,
              channel: activeChannel,
              initialAiMessages: initialIndustrialAiMessages,
              finalMessages: aiResult.messagesToSend,
              aiMessageQuotes: initialIndustrialMessageQuotes,
              legacyQuoteMessageId: initialIndustrialLegacyQuoteId,
              quotableMessages: [...historyMsgs, ...batchQuotables],
              batchMediaMessageId: batchMediaItem?.messageId || null,
              isGenericGreetingOnly: industrialIsGenericGreetingOnly,
              isTerminalOrClosingTurn:
                isIndustrialClosingOrHandoffTurn || isInformativeNonLeadClosure,
              wasFullyRewritten: industrialReplyWasRewritten,
              now: new Date(),
            });
            industrialQuoteIdsByIndex = [
              ...industrialGreetingMessages.map(() => undefined),
              ...resolvedBodyQuotes,
            ];
            const activeQuotesCount = industrialQuoteIdsByIndex.filter(Boolean).length;
            if (activeQuotesCount > 0) {
              console.log(
                `[SdrEngine] 💬 ${activeQuotesCount} citação(ões) planejada(s) para conversa ${conversationId} (${activeChannel}): ${JSON.stringify(industrialQuoteIdsByIndex)}`,
              );
            }
          }
          const sentBotReply = await this.sendHumanizedBotMessages(
            tenantId,
            conversationId,
            contactPhone,
            [...industrialGreetingMessages, ...aiResult.messagesToSend],
            signal,
            targetQuoteItem,
            aiResult.quoteMessageId,
            allocatedOp?.id || null,
            deliveryTurnContext
              ? {
                  ...deliveryTurnContext,
                  scope: "reply",
                  images: industrialImageItems,
                  greetingCount: industrialGreetingMessages.length,
                  ...(industrialQuoteIdsByIndex
                    ? { quoteIdsByIndex: industrialQuoteIdsByIndex }
                    : {}),
                }
              : undefined,
          );

          // Circuit breaker anti-loop (C-1): só limpa o claim de turnRecovery após confirmação real de envio.
          // Se o envio foi cancelado (ex.: context_changed), preserva turnRecoveryAttempts/turnRecoveryNextAttemptAt
          // para que o SdrRecovery respeite o backoff exponencial e o teto de 3 tentativas.
          if (
            sentBotReply &&
            industrialTriage &&
            flowState?.id &&
            (Boolean(metaState.turnRecoveryMessageId) || Number(metaState.turnRecoveryAttempts || 0) > 0)
          ) {
            await db
              .update(agentFlowStates)
              .set({
                metadata: sql`${agentFlowStates.metadata} || '{"turnRecoveryMessageId":null,"turnRecoveryAttempts":0,"turnRecoveryNextAttemptAt":null}'::jsonb`,
              })
              .where(
                and(
                  eq(agentFlowStates.id, flowState.id),
                  eq(agentFlowStates.tenantId, tenantId),
                ),
              )
              .catch(() => {});
          }

          // Encerramento definitivo (Site e WhatsApp) para atendimentos informativos não-lead
          // (5B_CURRICULO → Sólides / 5C_COMPRAS → adm@tecfag.com.br / 3_AT_TERCEIROS → manutenção exclusiva Tecfag):
          // após enviar a orientação, finaliza e encerra a conversa sem criar lead nem pedir aprovação SDR.
          if (sentBotReply && isInformativeNonLeadClosure && !signal?.aborted) {
            try {
              const closeNow = new Date();
              const subflowCode = industrialRoute?.subflow || "";
              const closeNoteText =
                subflowCode === "5B_CURRICULO"
                  ? `Atendimento informativo encerrado automaticamente por ${aiPersona.name} (Currículos — direcionado ao Sólides: ${INDUSTRIAL_CURRICULUM_SOLIDES_URL}).`
                  : subflowCode === "3_AT_TERCEIROS"
                    ? `Atendimento informativo encerrado automaticamente por ${aiPersona.name} (Assistência Técnica — equipamento de terceiro/outro fabricante não atendido em manutenção).`
                    : `Atendimento informativo encerrado automaticamente por ${aiPersona.name} (Fornecedores / Parcerias — direcionado ao e-mail ${INDUSTRIAL_SUPPLIERS_EMAIL}).`;

              const closedResult = await db.transaction(async (tx) => {
                const [lockedConv] = await tx
                  .select()
                  .from(conversations)
                  .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
                  .for("update");
                if (!lockedConv || lockedConv.operatorId || lockedConv.queueState !== "automacao") {
                  return null;
                }

                await setAttendanceActor(tx, tenantId, `${aiPersona.name} (Atendimento Informativo)`, null);
                const [updatedConv] = await tx
                  .update(conversations)
                  .set({
                    queueState: "finalizados",
                    operatorId: null,
                    unreadCount: 0,
                    version: sql`${conversations.version} + 1`,
                    updatedAt: closeNow,
                  })
                  .where(
                    and(
                      eq(conversations.tenantId, tenantId),
                      eq(conversations.id, conversationId),
                      isNull(conversations.operatorId),
                      eq(conversations.queueState, "automacao"),
                    ),
                  )
                  .returning();

                if (!updatedConv) return null;

                await tx.insert(messages).values({
                  id: `sys-info-close-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                  tenantId,
                  conversationId,
                  senderType: "system",
                  senderName: "Sistema",
                  content: closeNoteText,
                  isInternalNote: true,
                  direction: "outbound",
                  provider: "system",
                  status: "accepted",
                  metaDetails: {
                    attendanceSkip: true,
                    informativeAutoClosed: true,
                    subflow: subflowCode,
                  },
                  sentAt: closeNow,
                  updatedAt: closeNow,
                });

                if (isSiteConversationId(conversationId)) {
                  const visitorId = visitorIdFromSiteConversation(conversationId);
                  if (visitorId) {
                    await tx
                      .update(lcChats)
                      .set({
                        status: "closed",
                        closedAt: closeNow,
                        outcome: "resolved",
                      })
                      .where(
                        and(
                          eq(lcChats.tenantId, tenantId),
                          eq(lcChats.visitorId, visitorId),
                          inArray(lcChats.status, ["active", "operator_took_over"]),
                        ),
                      );
                  }
                }

                return updatedConv;
              });

              if (closedResult) {
                SessionManager.getInstance().notifyPublic(tenantId, {
                  type: "queue_update",
                  conversationId,
                  queueState: "finalizados",
                  operatorId: null,
                  unreadCount: 0,
                  version: closedResult.version,
                });
                SessionManager.getInstance().notifyPublic(tenantId, {
                  type: "sdr_flow_updated",
                  conversationId,
                  funnelStage: "outros",
                  targetFunnel: stageAndFunnel.targetFunnel,
                  outcome: "completed",
                  handoffStatus: "resolved",
                  subflow: subflowCode,
                  informativeAutoClosed: true,
                  sdrHidden: false,
                });
              }

              if (flowState?.startedAt && !isSiteConversationId(conversationId)) {
                const lossReason =
                  subflowCode === "5B_CURRICULO"
                    ? "Não é lead — Currículos (Sólides)"
                    : subflowCode === "3_AT_TERCEIROS"
                      ? "Não é lead — Manutenção de equipamento de terceiros"
                      : "Não é lead — Fornecedores / Parcerias (adm@tecfag.com.br)";
                void import("../triage/industrial-cwr-crm")
                  .then(({ closeAutoCreatedCwrDealForNonLead }) =>
                    closeAutoCreatedCwrDealForNonLead(db, {
                      tenantId,
                      conversationId,
                      flowStartedAt: flowState.startedAt,
                      reason: lossReason,
                      actorName: aiPersona.name,
                    }),
                  )
                  .catch((cwrCloseErr: any) =>
                    console.warn(
                      `[SdrEngine] Aviso ao encerrar card CWR automático para não-lead (${conversationId}):`,
                      cwrCloseErr?.message,
                    ),
                  );
              }
            } catch (closeErr: any) {
              console.warn(
                `[SdrEngine] Aviso ao finalizar conversa informativa (${conversationId}):`,
                closeErr?.message || closeErr,
              );
            }
          }

          // Encerramento limpo (Site e WhatsApp) para auto-descarte não-lead ("Encerrado (Sem interesse)":
          // recusa de campanha outbound, retorno futuro/sazonal, já comprou/consertou/atendido, opt-out,
          // número incorreto sem indicação) ou despedida cordial no Site ("Encerrado (Lead Parcial Site)"):
          // move a conversa de `automacao` para `finalizados` sem abrir card na fila de aprovação SDR.
          if (
            !isInformativeNonLeadClosure &&
            industrialTriage &&
            (isCleanNonLeadDeclineClosure ||
              (isSiteConversationId(conversationId) &&
                (isClientDeclinedTurn || isCordialBotClosingTurn))) &&
            !signal?.aborted
          ) {
            try {
              const closeNow = new Date();
              const isSiteConv = isSiteConversationId(conversationId);
              const closeActorLabel = isSiteConv
                ? `${aiPersona.name} (Encerramento Site)`
                : `${aiPersona.name} (Auto-descarte)`;
              const closeNoteText = isCleanNonLeadDeclineClosure
                ? `Atendimento encerrado automaticamente por ${aiPersona.name} (${nonLeadAutoCloseLabel}) — sem envio para a fila de aprovação SDR.${isOptOutOrWrongContactTurn ? " [Opt-out / contato incorreto registrado]" : ""}`
                : null;
              const closedDeclineConv = await db.transaction(async (tx) => {
                const [lockedConv] = await tx
                  .select()
                  .from(conversations)
                  .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
                  .for("update");
                if (!lockedConv || lockedConv.operatorId || lockedConv.queueState !== "automacao") {
                  return null;
                }

                await setAttendanceActor(tx, tenantId, closeActorLabel, null);
                const [updatedConv] = await tx
                  .update(conversations)
                  .set({
                    queueState: "finalizados",
                    operatorId: null,
                    unreadCount: 0,
                    version: sql`${conversations.version} + 1`,
                    updatedAt: closeNow,
                  })
                  .where(
                    and(
                      eq(conversations.tenantId, tenantId),
                      eq(conversations.id, conversationId),
                      isNull(conversations.operatorId),
                      eq(conversations.queueState, "automacao"),
                    ),
                  )
                  .returning();

                if (!updatedConv) return null;

                if (closeNoteText) {
                  await tx.insert(messages).values({
                    id: `sys-autoclose-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    tenantId,
                    conversationId,
                    senderType: "system",
                    senderName: "Sistema",
                    content: closeNoteText,
                    isInternalNote: true,
                    direction: "outbound",
                    provider: "system",
                    status: "accepted",
                    metaDetails: {
                      attendanceSkip: true,
                      nonLeadAutoClosed: true,
                      nonLeadAutoCloseReason,
                      ...(isOptOutOrWrongContactTurn ? { optOutRequested: true } : {}),
                    },
                    sentAt: closeNow,
                    updatedAt: closeNow,
                  });
                }

                if (isSiteConv) {
                  const visitorId = visitorIdFromSiteConversation(conversationId);
                  if (visitorId) {
                    await tx
                      .update(lcChats)
                      .set({
                        status: "closed",
                        closedAt: closeNow,
                        outcome: isClientDeclinedTurn ? "abandoned" : "resolved",
                      })
                      .where(
                        and(
                          eq(lcChats.tenantId, tenantId),
                          eq(lcChats.visitorId, visitorId),
                          inArray(lcChats.status, ["active", "operator_took_over"]),
                        ),
                      );
                  }
                }

                return updatedConv;
              });

              if (closedDeclineConv) {
                SessionManager.getInstance().notifyPublic(tenantId, {
                  type: "queue_update",
                  conversationId,
                  queueState: "finalizados",
                  operatorId: null,
                  unreadCount: 0,
                  version: closedDeclineConv.version,
                });
                if (isCleanNonLeadDeclineClosure) {
                  SessionManager.getInstance().notifyPublic(tenantId, {
                    type: "sdr_flow_updated",
                    conversationId,
                    funnelStage: "outros",
                    targetFunnel: null,
                    outcome: "completed",
                    handoffStatus: "resolved",
                    nonLeadAutoClosed: true,
                    sdrHidden: true,
                  });
                }
              }

              // Encerra apenas eventual card CWR recém-criado automaticamente neste mesmo ciclo (`auto_sdr_cwr`),
              // preservando intactos negócios pré-existentes de campanhas outbound ou operadores humanos.
              if (isCleanNonLeadDeclineClosure && flowState?.startedAt && !isSiteConv) {
                void import("../triage/industrial-cwr-crm")
                  .then(({ closeAutoCreatedCwrDealForNonLead }) =>
                    closeAutoCreatedCwrDealForNonLead(db, {
                      tenantId,
                      conversationId,
                      flowStartedAt: flowState.startedAt,
                      reason: `Auto-descarte SDR — ${nonLeadAutoCloseLabel}`,
                      actorName: aiPersona.name,
                    }),
                  )
                  .catch((cwrCloseErr: any) =>
                    console.warn(
                      `[SdrEngine] Aviso ao encerrar card CWR automático em auto-descarte (${conversationId}):`,
                      cwrCloseErr?.message,
                    ),
                  );
              }
            } catch (siteCloseErr: any) {
              console.warn(
                `[SdrEngine] Aviso ao finalizar conversa encerrada (${conversationId}):`,
                siteCloseErr?.message || siteCloseErr,
              );
            }
          }

          // Ciclo de vida FUNIL CWR: assim que o Fagner responde ao cliente comercial no WhatsApp,
          // garante o card no FUNIL CWR e move de CONTATAR -> CONTATANDO automaticamente.
          // Não cria card no CWR para conversas do canal Site (`conv-lc-*`) — no site o card só é
          // criado quando o Fagner conclui a triagem e prossegue para o WhatsApp.
          // Também não cria card comercial para desfechos não-comerciais (currículos, fornecedores, desistências).
          const isNonCommercialOutcome =
            isClientDeclinedTurn ||
            isCordialBotClosingTurn ||
            industrialReadiness?.action === "inform" ||
            isIndustrialInformativeSubflow(industrialRoute?.subflow);
          if (
            industrialTriage &&
            !isSiteConversationId(conversationId) &&
            !industrialHandoffPersisted &&
            !isNonCommercialOutcome
          ) {
            void import("../triage/industrial-cwr-crm")
              .then(({ ensureCwrDealOnContacting }) =>
                ensureCwrDealOnContacting(db, {
                  tenantId,
                  conversationId,
                  contactId: convCheck?.contactId || null,
                  clientName: isValidIndustrialPersonName(nameVal) ? nameVal : undefined,
                  companyName: companyVal || undefined,
                  actorName: aiPersona.name,
                }),
              )
              .catch((cwrErr: any) =>
                console.warn("[SdrEngine] Aviso ao atualizar card CWR para CONTATANDO:", cwrErr?.message),
              );
          }
        }
      }



      if (dynamicAudio && (!dynamicAudio.position || dynamicAudio.position === "after_text") && !signal?.aborted) {
        await this.sendDynamicPttAudio(
          tenantId,
          conversationId,
          contactPhone,
          dynamicAudio.text,
          signal
        );
      }

      dispatchPendingApprovalNote();

      return true;

    } catch (e: any) {
      if (e?.name === "AbortError" || signal?.aborted) {
        console.log(`[SdrEngine] Processamento abortado por nova mensagem do cliente (Stop & Restart).`);
        return false;
      }
      console.error("[SdrEngine] Erro no fluxo SDR:", e);
      return false;
    } finally {
      dispatchPendingApprovalNote();
      endSdrTrack();
    }
  }

  /**
   * Sintetiza dinamicamente um áudio com a voz do SDR via ElevenLabs (formato nativo Opus/OGG)
   * e envia como PTT (Push-To-Talk / Mensagem de Voz) com simulação de "gravando áudio..." e registro no banco.
   * Suporta tanto Baileys quanto Meta Cloud API.
   */
  private async sendDynamicPttAudio(
    tenantId: string,
    conversationId: string,
    phone: string,
    audioText: string,
    signal?: AbortSignal
  ): Promise<void> {
    const cleanText = audioText.trim();
    if (!cleanText) return;

    if (isSiteConversationId(conversationId) && getAiPersona(tenantId).triagePolicy === "industrial") {
      const siteText = cleanText.replace(/\[[a-z_ ]{2,30}\]\s*/gi, "").trim();
      if (siteText) await this.sendHumanizedBotMessages(tenantId, conversationId, phone, [siteText], signal);
      return;
    }

    const activeProvider = await resolveTenantActiveProvider(tenantId);
    const sock = SessionManager.getInstance().getSession(tenantId);
    const realJid = sock ? await resolveRealJid(sock, phone) : null;

    // 1. Mostrar imediatamente a presença 'recording' (gravando áudio...) no WhatsApp
    await sendBotPresence(tenantId, conversationId, phone, "recording");

    // 2. Gerar o áudio dinâmico via ElevenLabs (ou recuperar do cache LRU)
    let pttResult: { buffer: Buffer; durationSeconds: number; mimeType: string };
    try {
      pttResult = await generateDynamicPttAudio({
        text: cleanText,
        signal,
      });
    } catch (ttsErr: any) {
      console.error(`[SdrEngine Dynamic PTT] ⚠️ Falha na síntese ElevenLabs (${ttsErr?.message}). Fazendo fallback para texto.`);
      await sendBotPresence(tenantId, conversationId, phone, "paused");
      // Fallback transparente: envia o texto como balão normal sem travar a conversa
      await this.sendHumanizedBotMessages(tenantId, conversationId, phone, [cleanText], signal);
      return;
    }

    const durationMs = Math.max(1500, Math.min(15000, pttResult.durationSeconds * 1000));
    console.log(`[SdrEngine Dynamic PTT] 🎙️ Simulando gravação de ~${(durationMs / 1000).toFixed(1)}s antes do envio...`);

    // 3. Aguardar gravação simulada
    const startTs = Date.now();
    while (Date.now() - startTs < durationMs) {
      if (signal?.aborted) {
        await sendBotPresence(tenantId, conversationId, phone, "paused");
        console.log(`[SdrEngine Dynamic PTT] Envio PTT abortado pelo AbortSignal.`);
        return;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    await sendBotPresence(tenantId, conversationId, phone, "paused");
    if (signal?.aborted) return;

    const persona = getAiPersona(tenantId);
    const [latestFlowAudio, ownerAudio] = await Promise.all([
      db.query.agentFlowStates.findFirst({
        where: (t, { eq: dEq, and: dAnd }) =>
          dAnd(dEq(t.tenantId, tenantId), dEq(t.conversationId, conversationId), dEq(t.agentType, "sdr")),
      }),
      db.query.conversations.findFirst({
        where: (t, { eq: dEq, and: dAnd }) => dAnd(dEq(t.tenantId, tenantId), dEq(t.id, conversationId)),
      }),
    ]);
    if (latestFlowAudio?.outcome === "paused" || latestFlowAudio?.outcome === "stopped") {
      return;
    }
    if (persona.triagePolicy === "industrial") {
      if (
        !ownerAudio ||
        !isIndustrialOwnerStillValidForSend({
          queueState: ownerAudio.queueState,
          operatorId: ownerAudio.operatorId,
          expectedOperatorId: null,
        })
      ) {
        return;
      }
    }
    const botSenderName = `${persona.name} (SDR)`;
    let botMessageId = `bot-ptt-${Date.now()}`;

    // Persistir buffer de áudio em mediaFiles antes para permitir envio via Meta Adapter e reprodução na web
    const pttFileName = `${persona.name.toLowerCase()}_audio.ogg`;
    let preparedPttStorage: Awaited<ReturnType<typeof import("../object-storage").prepareMediaFileStorage>> | null = null;
    try {
      const [{ mediaFiles }, { prepareMediaFileStorage }] = await Promise.all([
        import("../../db/schema"),
        import("../object-storage"),
      ]);
      preparedPttStorage = await prepareMediaFileStorage({
        tenantId,
        buffer: pttResult.buffer,
        mimeType: pttResult.mimeType,
        fileName: pttFileName,
      });
      await db.insert(mediaFiles).values({
        id: botMessageId,
        tenantId,
        conversationId,
        fileName: pttFileName,
        mimeType: pttResult.mimeType,
        fileSize: preparedPttStorage.fileSize,
        base64Data: preparedPttStorage.base64Data,
        storageProvider: preparedPttStorage.storageProvider,
        storageKey: preparedPttStorage.storageKey,
        sha256: preparedPttStorage.sha256,
        createdAt: new Date(),
      }).onConflictDoNothing();
    } catch { /* não crítico */ }

    // 4. Enviar mensagem de áudio PTT pelo WhatsApp (Meta ou Baileys)
    try {
      if (activeProvider === "meta" || !sock || !realJid) {
        const { metaAdapter } = await import("../whatsapp/adapters/meta");
        let recipientUserId: string | undefined;
        let resolvedPhone = phone;
        try {
          const [conv] = await db
            .select({ contactId: conversations.contactId })
            .from(conversations)
            .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
            .limit(1);
          if (conv?.contactId) {
            const [cnt] = await db
              .select({ whatsappUserId: contacts.whatsappUserId, phone: contacts.phone })
              .from(contacts)
              .where(and(eq(contacts.id, conv.contactId), eq(contacts.tenantId, tenantId)))
              .limit(1);
            if (cnt?.whatsappUserId) recipientUserId = cnt.whatsappUserId;
            if (!resolvedPhone && cnt?.phone) resolvedPhone = cnt.phone;
          }
        } catch {}

        const res = await metaAdapter.send(tenantId, {
          tenantId,
          conversationId,
          recipientPhone: resolvedPhone,
          recipientUserId,
          mediaUrl: `/api/baileys/media?messageId=${botMessageId}`,
          mediaType: "audio",
          fileName: `${persona.name.toLowerCase()}_audio.ogg`,
        });
        resetMetaTypingThrottle(tenantId, conversationId);
        if (res.status === "failed" || !res.externalId) {
          console.error(`[SdrEngine Dynamic PTT] ❌ Erro ao enviar PTT via Meta:`, res.error);
          return;
        }
      } else {
        const sentMsg = await sock.sendMessage(realJid, {
          audio: pttResult.buffer,
          mimetype: pttResult.mimeType,
          ptt: true,
        });
        if (sentMsg?.key?.id) {
          botMessageId = sentMsg.key.id;
          // Garantir que mediaFiles tenha o mesmo ID caso Baileys gere novo ID
          const [{ mediaFiles }, { prepareMediaFileStorage }] = await Promise.all([
            import("../../db/schema"),
            import("../object-storage"),
          ]);
          const pttStorage =
            preparedPttStorage ??
            (await prepareMediaFileStorage({
              tenantId,
              buffer: pttResult.buffer,
              mimeType: pttResult.mimeType,
              fileName: pttFileName,
            }));
          await db.insert(mediaFiles).values({
            id: botMessageId,
            tenantId,
            conversationId,
            fileName: pttFileName,
            mimeType: pttResult.mimeType,
            fileSize: pttStorage.fileSize,
            base64Data: pttStorage.base64Data,
            storageProvider: pttStorage.storageProvider,
            storageKey: pttStorage.storageKey,
            sha256: pttStorage.sha256,
            createdAt: new Date(),
          }).onConflictDoNothing();
        }
      }
      console.log(`[SdrEngine Dynamic PTT] ✅ PTT dinâmico enviado com sucesso! MessageId: ${botMessageId}`);
    } catch (sendErr: any) {
      console.error(`[SdrEngine Dynamic PTT] ❌ Erro ao enviar PTT:`, sendErr?.message);
      return;
    }

    // 5. Registrar no banco com a transcrição exata em mediaInterpretation (Memória Total)
    const displayContent = `🎤 ${cleanText.slice(0, 45)}...`;

    try {
      await db.insert(conversations).values({
        id: conversationId,
        tenantId,
        contactId: `c-${phone}`,
        queueState: "automacao",
        lastMessageText: displayContent,
        lastMessageTime: new Date(),
        createdAt: new Date(),
      }).onConflictDoNothing();

      await db.insert(messages).values({
        id: botMessageId,
        tenantId,
        conversationId,
        senderType: "bot",
        senderName: botSenderName,
        content: `[MEDIA:audio]${botMessageId}`,
        mediaInterpretation: cleanText,
        isInternalNote: false,
        direction: "outbound",
        provider: activeProvider,
        status: "sent",
        sentAt: new Date(),
      }).onConflictDoNothing();

      await db.update(conversations)
        .set({ lastMessageText: displayContent, lastMessageTime: new Date() })
        .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)));

      const currentConv = await db.query.conversations.findFirst({
        where: (t, { eq: dEq, and: dAnd }) =>
          dAnd(dEq(t.id, conversationId), dEq(t.tenantId, tenantId)),
      });

      SessionManager.getInstance().notifyPublic(tenantId, {
        type: "message",
        message: {
          id: botMessageId,
          conversationId,
          senderType: "bot",
          senderName: botSenderName,
          content: `[MEDIA:audio]${botMessageId}`,
          mediaInterpretation: cleanText,
          sentAt: new Date(),
          queue: currentConv?.queueState || "automacao",
          operatorId: currentConv?.operatorId || null,
        },
      });
    } catch (dbErr: any) {
      console.error(`[SdrEngine Dynamic PTT] Erro ao salvar PTT no banco:`, dbErr?.message);
    }
  }

  /**
   * Envia fragmentos de mensagem com efeito de digitação realista, suporte a citação no WhatsApp (Quoted Reply)
   * e checagem de AbortSignal. Funciona tanto em Baileys quanto em Meta Cloud API.
   */
  private async sendHumanizedBotMessages(
    tenantId: string,
    conversationId: string,
    phone: string,
    messagesArray: string[],
    signal?: AbortSignal,
    quoteItem?: QueuedMessageItem | null,
    targetQuoteMessageId?: string | null,
    expectedOperatorId?: string | null,
    deliveryContext?: IndustrialDeliveryContext & {
      scope?: string;
      images?: IndustrialBotItem[];
      greetingCount?: number;
      quoteIdsByIndex?: ReadonlyArray<string | undefined>;
    }
  ): Promise<boolean> {
    if (getAiPersona(tenantId).triagePolicy === "industrial") {
      const { sendIndustrialBotBatch, isBenignIndustrialSendCancellation } = await import("./industrial-outbound");
      const pairedFragments = messagesArray
        .map((raw, idx) => ({
          text: raw.trim(),
          explicitQuoteId: deliveryContext?.quoteIdsByIndex?.[idx],
        }))
        .filter((entry) => Boolean(entry.text));
      const hasExplicitQuotePlan = Boolean(deliveryContext?.quoteIdsByIndex);
      const hasRequote = pairedFragments.some((entry) =>
        /só me responde|me responde isso/i.test(entry.text),
      );
      try {
        const result = await sendIndustrialBotBatch({ tenantId, conversationId, scope: deliveryContext?.scope || "reply",
          expectedOperatorId, context: deliveryContext, signal,
          items: [
            ...pairedFragments.map((entry, index) => ({
              text: entry.text,
              quotedMessageId: hasExplicitQuotePlan
                ? entry.explicitQuoteId
                : (/só me responde|me responde isso/i.test(entry.text) ||
                    (index === (deliveryContext?.greetingCount || 0) && !hasRequote))
                  ? targetQuoteMessageId || quoteItem?.messageId || undefined
                  : undefined,
            })),
            ...(deliveryContext?.images || []),
          ],
          beforeSend: async (text) => {
            await sendBotPresence(tenantId, conversationId, phone, "composing");
            const isSite = isSiteConversationId(conversationId);
            const delay = isSite
              ? Math.min(1100, Math.max(400, text.length * 16))
              : Math.min(4200, Math.max(2200, text.length * 60));
            const start = Date.now();
            while (Date.now() - start < delay && !signal?.aborted) await new Promise((resolve) => setTimeout(resolve, 100));
          },
        });
        if (!result.sent) {
          const cancelReasonText = String((result as any).errorMessage || "");
          let flowAlreadyHandedOffOrAwaitingApproval = false;
          if (
            result.reason === "failed" &&
            !isBenignIndustrialSendCancellation({
              reason: result.reason,
              errorMessage: cancelReasonText,
            })
          ) {
            try {
              const [latestConv] = await db
                .select({ operatorId: conversations.operatorId, queueState: conversations.queueState })
                .from(conversations)
                .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId)))
                .limit(1);
              const [latestFlow] = await db
                .select({ outcome: agentFlowStates.outcome, metadata: agentFlowStates.metadata })
                .from(agentFlowStates)
                .where(
                  and(
                    eq(agentFlowStates.tenantId, tenantId),
                    eq(agentFlowStates.conversationId, conversationId),
                    eq(agentFlowStates.agentType, "sdr"),
                  ),
                )
                .orderBy(desc(agentFlowStates.startedAt), desc(agentFlowStates.id))
                .limit(1);
              const latestMeta = (latestFlow?.metadata as Record<string, unknown> | null) || null;
              flowAlreadyHandedOffOrAwaitingApproval = Boolean(
                latestConv?.operatorId ||
                  latestConv?.queueState === "finalizados" ||
                  latestFlow?.outcome === "transferred" ||
                  latestFlow?.outcome === "completed" ||
                  latestMeta?.handoffStatus === "awaiting_approval" ||
                  latestMeta?.handoffStatus === "transferred",
              );
            } catch {
              // Ignora erro de leitura auxiliar
            }
          }
          const isBenignContextCancellation = isBenignIndustrialSendCancellation({
            reason: result.reason,
            errorMessage: cancelReasonText,
            flowAlreadyHandedOffOrAwaitingApproval,
          });
          if (isBenignContextCancellation) {
            console.info(
              `[SdrEngine] ℹ️ Envio de balão cancelado com segurança (${result.reason}) em ${conversationId}: ${cancelReasonText || (flowAlreadyHandedOffOrAwaitingApproval ? "fluxo já promovido para aprovação/encaminhamento concorrente" : "contexto atualizado pelo cliente/operador")}.`,
            );
            return false;
          }
          throw Error(
            `Resposta automática preservada para recuperação/revisão: ${result.reason || "pending"}${cancelReasonText ? ` (${cancelReasonText})` : ""}`,
          );
        }
      } finally { await sendBotPresence(tenantId, conversationId, phone, "paused"); }
      return true;
    }
    const activeProvider = await resolveTenantActiveProvider(tenantId);
    const sock = SessionManager.getInstance().getSession(tenantId);
    const realJid = sock ? await resolveRealJid(sock, phone) : null;

    if (activeProvider === "baileys" && !sock) {
      console.error(`[SdrEngine] Sessão Baileys não encontrada para tenant ${tenantId}`);
      return false;
    }

    const persona = getAiPersona(tenantId);
    const botSenderName = `${persona.name} (SDR)`;

    let recipientUserId: string | undefined;
    let resolvedPhone = phone;
    if (activeProvider === "meta" || !sock || !realJid) {
      try {
        const [conv] = await db
          .select({ contactId: conversations.contactId })
          .from(conversations)
          .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
          .limit(1);
        if (conv?.contactId) {
          const [cnt] = await db
            .select({ whatsappUserId: contacts.whatsappUserId, phone: contacts.phone })
            .from(contacts)
            .where(and(eq(contacts.id, conv.contactId), eq(contacts.tenantId, tenantId)))
            .limit(1);
          if (cnt?.whatsappUserId) recipientUserId = cnt.whatsappUserId;
          if (!resolvedPhone && cnt?.phone) resolvedPhone = cnt.phone;
        }
      } catch {}
    }

    // Resolver a mensagem a ser citada no WhatsApp (Quoted Reply)
    let finalQuoteObj: any = null;
    let metaReplyExternalId: string | undefined = undefined;
    let metaQuotedDbMsgId: string | undefined = targetQuoteMessageId || quoteItem?.messageId || undefined;

    if (targetQuoteMessageId) {
      try {
        const [dbMsg] = await db
          .select()
          .from(messages)
          .where(and(eq(messages.id, targetQuoteMessageId), eq(messages.tenantId, tenantId)));

        if (dbMsg) {
          metaReplyExternalId = dbMsg.externalId || undefined;
          metaQuotedDbMsgId = dbMsg.id;
          if (realJid) {
            finalQuoteObj = {
              key: {
                remoteJid: realJid,
                fromMe: dbMsg.senderType === "bot",
                id: dbMsg.id,
              },
              message: {
                conversation: dbMsg.content,
              },
            };
          }
          console.log(`[SdrEngine] 💬 Citação configurada para a mensagem ${dbMsg.id} (${dbMsg.senderType === "bot" ? persona.name : "Cliente"}): "${dbMsg.content.slice(0, 35)}..."`);
        }
      } catch (err: any) {
        console.warn("[SdrEngine] Falha ao buscar mensagem citada no banco:", err?.message);
      }
    }

    if (!finalQuoteObj && quoteItem && quoteItem.rawMsg) {
      finalQuoteObj = quoteItem.rawMsg;
      if (!metaReplyExternalId && quoteItem.rawMsg?.key?.id) {
        metaReplyExternalId = quoteItem.rawMsg.key.id;
      }
    }

    for (let i = 0; i < messagesArray.length; i++) {
      if (signal?.aborted) {
        console.log("[SdrEngine] Envio de mensagens interrompido por AbortSignal.");
        await sendBotPresence(tenantId, conversationId, phone, "paused");
        return false;
      }

      const fragmentText = messagesArray[i].trim();
      if (!fragmentText) continue;

      // 1. Manter presença de "digitando..." visível no WhatsApp (Meta ou Baileys)
      await sendBotPresence(tenantId, conversationId, phone, "composing");

      // 2. Delay de digitação humana realista estendido (2.2s a 4.2s)
      const typingDelay = Math.min(4200, Math.max(2200, fragmentText.length * 60));

      const startDelay = Date.now();
      while (Date.now() - startDelay < typingDelay) {
        if (signal?.aborted) {
          await sendBotPresence(tenantId, conversationId, phone, "paused");
          return false;
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      if (signal?.aborted) return false;

      // 3. Dupla trava antes do envio final (evita condição de corrida humano × robô):
      const [latestFlowText, ownerText] = await Promise.all([
        db.query.agentFlowStates.findFirst({
          where: (t, { eq: dEq, and: dAnd }) =>
            dAnd(dEq(t.tenantId, tenantId), dEq(t.conversationId, conversationId), dEq(t.agentType, "sdr")),
        }),
        db.query.conversations.findFirst({
          where: (t, { eq: dEq, and: dAnd }) => dAnd(dEq(t.tenantId, tenantId), dEq(t.id, conversationId)),
        }),
      ]);
      if (latestFlowText?.outcome === "paused" || latestFlowText?.outcome === "stopped") {
        return false;
      }
      if (persona.triagePolicy === "industrial") {
        if (
          !ownerText ||
          !isIndustrialOwnerStillValidForSend({
            queueState: ownerText.queueState,
            operatorId: ownerText.operatorId,
            expectedOperatorId: expectedOperatorId || null,
          })
        ) {
          return false;
        }
      }
      const isRequoteFragment = /só me responde/i.test(fragmentText) || /me responde isso/i.test(fragmentText);
      const hasRequoteInArray = messagesArray.some((m) => /só me responde/i.test(m) || /me responde isso/i.test(m));

      const shouldQuoteThisFragment = isRequoteFragment
        ? Boolean(finalQuoteObj || metaReplyExternalId || metaQuotedDbMsgId)
        : (i === 0 && Boolean(finalQuoteObj || metaReplyExternalId || metaQuotedDbMsgId) && !hasRequoteInArray);

      let botMessageId = `bot-sdr-${Date.now()}-${i}`;
      let externalId: string | null = null;

      if (activeProvider === "meta" || !sock || !realJid) {
        const { metaAdapter } = await import("../whatsapp/adapters/meta");
        const sendRes = await metaAdapter.send(tenantId, {
          tenantId,
          conversationId,
          recipientPhone: resolvedPhone,
          recipientUserId,
          text: fragmentText,
          quotedMessageId: shouldQuoteThisFragment ? metaQuotedDbMsgId : undefined,
        });
        resetMetaTypingThrottle(tenantId, conversationId);
        if (sendRes.status === "failed" || !sendRes.externalId) {
          console.error(`[SdrEngine] ❌ Falha ao enviar balão via Meta (${tenantId}): ${sendRes.error || "sem externalId"}`);
          continue;
        }
        externalId = sendRes.externalId;
      } else {
        const sendOptions: any = {};
        if (shouldQuoteThisFragment && finalQuoteObj) {
          sendOptions.quoted = finalQuoteObj;
          console.log(`[SdrEngine] 💬 Aplicando CITAÇÃO NATIVA do WhatsApp no balão ${i + 1}: "${fragmentText.slice(0, 35)}..."`);
        }
        const sentMsg = await sock.sendMessage(realJid, { text: fragmentText }, sendOptions);
        if (sentMsg?.key?.id) {
          botMessageId = sentMsg.key.id;
          externalId = sentMsg.key.id;
        }
      }

      await sendBotPresence(tenantId, conversationId, phone, "paused");

      // 4. Gravar no banco de dados e notificar UI via SSE
      await db.insert(conversations).values({
        id: conversationId,
        tenantId,
        contactId: `c-${phone}`,
        queueState: "automacao",
        lastMessageText: fragmentText,
        lastMessageTime: new Date(),
        createdAt: new Date(),
      }).onConflictDoNothing();

      const quotedMsgId = (i === 0 && quoteItem) ? (quoteItem.messageId || null) : null;
      const quotedContent = (i === 0 && quoteItem) ? quoteItem.text : null;

      await db.insert(messages).values({
        id: botMessageId,
        tenantId,
        conversationId,
        senderType: "bot",
        senderName: botSenderName,
        content: fragmentText,
        isInternalNote: false,
        direction: "outbound",
        provider: activeProvider,
        externalId,
        status: "sent",
        quotedMessageId: quotedMsgId,
        quotedMessageSender: quotedMsgId ? "Cliente" : null,
        quotedMessageContent: quotedContent,
        sentAt: new Date(),
      }).onConflictDoNothing();

      // Atualizar lastMessageText da conversa existente
      await db
        .update(conversations)
        .set({ lastMessageText: fragmentText, lastMessageTime: new Date(), updatedAt: new Date() })
        .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)));

      // Buscar dados atualizados da conversa e do contato para enviar no SSE
      const currentConv = await db.query.conversations.findFirst({
        where: (t, { eq: dEq, and: dAnd }) =>
          dAnd(dEq(t.id, conversationId), dEq(t.tenantId, tenantId)),
      });

      let currentWalletOpId: string | null = null;
      let currentRdCrmDealId: string | null = null;
      let currentRdCrmDealLink: string | null = null;

      if (currentConv?.contactId) {
        const [cnt] = await db
          .select()
          .from(contacts)
          .where(and(eq(contacts.id, currentConv.contactId), eq(contacts.tenantId, tenantId)));
        if (cnt) {
          currentWalletOpId = cnt.walletOperatorId || null;
          currentRdCrmDealId = cnt.rdCrmDealId || null;
          currentRdCrmDealLink = cnt.rdCrmDealLink || null;
        }
      }

      SessionManager.getInstance().notifyPublic(tenantId, {
        type: "message",
        message: {
          id: botMessageId,
          conversationId,
          senderType: "bot",
          senderName: botSenderName,
          content: fragmentText,
          sentAt: new Date(),
          quotedMessageId: quotedMsgId,
          quotedMessageSender: quotedMsgId ? "Cliente" : null,
          quotedMessageContent: quotedContent,
          queue: currentConv?.queueState || "automacao",
          operatorId: currentConv?.operatorId || null,
          walletOperatorId: currentWalletOpId,
          rdCrmDealId: currentRdCrmDealId,
          rdCrmDealLink: currentRdCrmDealLink,
        },
      });
    }
    return true;
  }

}

