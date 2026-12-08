import crypto from "node:crypto";
import { and, desc, eq, gte, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { db } from "../../db";
import {
  contacts,
  conversations,
  crmConversationDeals,
  crmDealActivities,
  crmDealContacts,
  crmDealEvents,
  crmDeals,
  crmPipelines,
} from "../../db/schema";
import { getAiPersona } from "../ai-persona";
import { resolveConversationConnection } from "../whatsapp/connections";
import { getMetaServiceWindow } from "../whatsapp/meta-policy";
import { outboundQueue } from "../whatsapp/outbound";
import {
  isServicePipeline,
  normalizeServiceConfig,
} from "./service-pipeline-policy";

export const CSAT_REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const HISTORICAL_SERVICE_OUTCOME = "Finalizado (histórico)";

const OPT_OUT_TAG_TOKENS = new Set([
  "opt_out",
  "opt-out",
  "optout",
  "nao_perturbe",
  "nao perturbe",
  "nao-perturbe",
  "sem_csat",
  "sem csat",
  "sem-csat",
  "sem_pesquisa",
  "sem pesquisa",
  "bloqueado",
  "descadastrado",
]);

export interface ServiceCsatEligibilityInput {
  pipelineMode?: string | null;
  csatEnabled: boolean;
  dealStatus: string;
  resolutionOutcome?: string | null;
  csatSentAt?: Date | string | null;
  hasActiveWhatsappConversation: boolean;
  isLiveChatConversation?: boolean;
  provider?: "meta" | "baileys" | null;
  withinMeta24hWindow: boolean;
  contactOptedOut: boolean;
  withinCooldown: boolean;
}

export interface ServiceCsatEligibilityResult {
  eligible: boolean;
  reason: string;
}

export interface ParsedCsatReply {
  score: 1 | 2 | 3 | 4 | 5;
  comment: string | null;
}

function normalizeTagToken(tag: string): string {
  return tag
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

export function isContactOptedOutForCsat(
  contact?: {
    tags?: string[] | null;
    customFields?: Record<string, unknown> | null;
  } | null,
): boolean {
  if (!contact) return false;
  const tags = Array.isArray(contact.tags) ? contact.tags : [];
  for (const rawTag of tags) {
    if (typeof rawTag !== "string") continue;
    if (OPT_OUT_TAG_TOKENS.has(normalizeTagToken(rawTag))) {
      return true;
    }
  }
  const cf =
    contact.customFields && typeof contact.customFields === "object"
      ? contact.customFields
      : null;
  if (cf) {
    if (
      cf.csatOptOut === true ||
      cf.optOut === true ||
      cf.marketingOptOut === true ||
      cf.doNotDisturb === true
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Avalia de forma pura e determinística todos os guardrails da pesquisa CSAT
 * antes de qualquer envio via WhatsApp.
 */
export function isEligibleForServiceCsat(
  input: ServiceCsatEligibilityInput,
): ServiceCsatEligibilityResult {
  if (!isServicePipeline({ mode: input.pipelineMode })) {
    return { eligible: false, reason: "pipeline_not_service" };
  }
  if (!input.csatEnabled) {
    return { eligible: false, reason: "csat_disabled" };
  }
  if (input.dealStatus !== "won") {
    return { eligible: false, reason: "deal_not_finalized" };
  }
  if (
    typeof input.resolutionOutcome === "string" &&
    input.resolutionOutcome.trim().toLowerCase() ===
      HISTORICAL_SERVICE_OUTCOME.toLowerCase()
  ) {
    return { eligible: false, reason: "historical_backfill_blocked" };
  }
  if (input.csatSentAt) {
    return { eligible: false, reason: "csat_already_sent" };
  }
  if (!input.hasActiveWhatsappConversation) {
    return { eligible: false, reason: "no_active_whatsapp_conversation" };
  }
  if (input.isLiveChatConversation) {
    return { eligible: false, reason: "livechat_conversation_not_whatsapp" };
  }
  if (input.contactOptedOut) {
    return { eligible: false, reason: "contact_opted_out" };
  }
  if (input.withinCooldown) {
    return { eligible: false, reason: "contact_in_cooldown" };
  }
  if (input.provider !== "baileys" && !input.withinMeta24hWindow) {
    return { eligible: false, reason: "meta_24h_window_closed" };
  }
  return { eligible: true, reason: "eligible" };
}

function cleanCsatComment(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^[\s\-–—:,.;!|]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 500);
}

/**
 * Parser estrito para respostas de avaliação CSAT (1 a 5) recebidas no WhatsApp.
 * Aceita respostas diretas ("5", "nota 4", "4/5 ótimo", "5 - muito bom", "2: demorou")
 * e rejeita frases comuns contendo números ("quero 3 peças", "tenho 2 máquinas", "CEP 30110").
 */
export function parseCsatReply(rawText: string): ParsedCsatReply | null {
  if (typeof rawText !== "string") return null;
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 500) return null;

  // Remove emojis de estrela nas pontas, mantendo quebras de linha internas
  const normalized = trimmed
    .replace(/^[⭐🌟★\s]+/u, "")
    .replace(/[⭐🌟★\s]+$/u, "")
    .trim();
  if (!normalized) return null;

  // 1) Formato explícito: "nota 5", "minha nota é 4 - ótimo", "avaliação 3: demorou", "dou nota 5"
  const explicitMatch = normalized.match(
    /^(?:(?:minha\s+)?nota(?:\s+(?:é|e))?|avalia[çc][ãa]o|dou(?:\s+nota)?)\s*(?:[:=\-–—]\s*)?([1-5])(?![0-9.,]\d)(?![0-9])(?:\s*(?:\/\s*5|de\s+5|estrelas?))?(?:(?:\s*[:,\-–—.!;\n]\s*|\s+)(.+))?$/is,
  );
  if (explicitMatch) {
    const score = Number(explicitMatch[1]) as 1 | 2 | 3 | 4 | 5;
    return {
      score,
      comment: cleanCsatComment(explicitMatch[2]),
    };
  }

  // 2) Nota isolada: "5", "5!", "4.", "5/5", "4 de 5", "5 estrelas"
  const standaloneMatch = normalized.match(
    /^([1-5])(?:\s*(?:\/\s*5|de\s+5|estrelas?|⭐+|★+))?[!.]*$/i,
  );
  if (standaloneMatch) {
    const score = Number(standaloneMatch[1]) as 1 | 2 | 3 | 4 | 5;
    return { score, comment: null };
  }

  // 3) Nota com escala explícita seguida de comentário: "4/5 ótimo atendimento", "5 estrelas resolveu rápido"
  const scaleWithCommentMatch = normalized.match(
    /^([1-5])\s*(?:\/\s*5|de\s+5|estrelas?)(?:\s*[:,\-–—.!;\n]\s*|\s+)(.+)$/is,
  );
  if (scaleWithCommentMatch) {
    const score = Number(scaleWithCommentMatch[1]) as 1 | 2 | 3 | 4 | 5;
    return {
      score,
      comment: cleanCsatComment(scaleWithCommentMatch[2]),
    };
  }

  // 4) Nota inicial com separador explícito (-, –, :, ,, !, quebra de linha) e comentário textual.
  // Rejeita decimais ("1,5 metros", "2.5 kg") e quantidades sem separador ("3 peças", "2 máquinas").
  const separatedMatch = normalized.match(
    /^([1-5])(?![0-9.,]\d)(?![0-9])\s*([:\-–—,\n!])\s*(.+)$/s,
  );
  if (separatedMatch) {
    const separator = separatedMatch[2];
    const trailing = separatedMatch[3].trim();
    if (separator === "," && /^\d/.test(trailing)) {
      return null;
    }
    const score = Number(separatedMatch[1]) as 1 | 2 | 3 | 4 | 5;
    return {
      score,
      comment: cleanCsatComment(trailing),
    };
  }

  return null;
}

export function buildServiceCsatMessage(params: {
  tenantId: string;
  protocolNumber?: string | null;
  dealTitle?: string | null;
  contactName?: string | null;
  customTemplate?: string | null;
}): string {
  const persona = getAiPersona(params.tenantId);
  const firstName = (params.contactName || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)[0] || "";
  const protocolLabel = params.protocolNumber?.trim()
    ? `#${params.protocolNumber.trim()}`
    : "";

  if (params.customTemplate && params.customTemplate.trim()) {
    return params.customTemplate
      .trim()
      .replace(/\{\{\s*protocolo\s*\}\}/gi, protocolLabel || "seu chamado")
      .replace(/\{\{\s*cliente\s*\}\}/gi, firstName || "cliente")
      .replace(/\{\{\s*titulo\s*\}\}/gi, params.dealTitle?.trim() || "seu atendimento")
      .replace(/\{\{\s*empresa\s*\}\}/gi, persona.company)
      .slice(0, 1000);
  }

  const greeting = firstName ? `Olá, ${firstName}!` : "Olá!";
  const ref = protocolLabel
    ? `Seu atendimento ${protocolLabel} foi finalizado pela equipe da ${persona.company}.`
    : `Seu atendimento foi finalizado pela equipe da ${persona.company}.`;

  return [
    `${greeting} ${ref}`,
    "",
    "De *1 a 5*, como você avalia o suporte recebido? (sendo 1 muito insatisfeito e 5 muito satisfeito)",
    "Se quiser, pode enviar também um breve comentário junto com a nota.",
  ].join("\n");
}

export function buildServiceCsatThankYouMessage(params: {
  tenantId: string;
  score: 1 | 2 | 3 | 4 | 5;
  protocolNumber?: string | null;
}): string {
  const persona = getAiPersona(params.tenantId);
  const protocolRef = params.protocolNumber?.trim()
    ? ` do protocolo #${params.protocolNumber.trim()}`
    : "";

  if (params.score <= 2) {
    return `Obrigado pela sua sinceridade na avaliação${protocolRef} (nota ${params.score}/5). Já sinalizamos seu retorno para a supervisão de Pós-Venda da ${persona.company} acompanhar de perto.`;
  }
  if (params.score === 3) {
    return `Obrigado pela sua avaliação${protocolRef} (nota 3/5)! Seu retorno nos ajuda a melhorar continuamente o atendimento da ${persona.company}.`;
  }
  return `Muito obrigado pela avaliação${protocolRef} (nota ${params.score}/5)! Ficamos felizes em ajudar. Sempre que precisar, a equipe da ${persona.company} está à disposição.`;
}

type DbExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Verifica de forma leve (dentro ou fora de transação) se a conversa possui um chamado
 * de Pós-Venda aguardando resposta CSAT dentro da janela de 24h.
 */
export async function hasPendingServiceCsatForConversation(
  executor: DbExecutor,
  tenantId: string,
  conversationId: string,
  now = new Date(),
): Promise<boolean> {
  const cutoff = new Date(now.getTime() - CSAT_REPLY_WINDOW_MS);
  const [row] = await executor
    .select({ dealId: crmDeals.id })
    .from(crmConversationDeals)
    .innerJoin(
      crmDeals,
      and(
        eq(crmDeals.id, crmConversationDeals.dealId),
        eq(crmDeals.tenantId, tenantId),
      ),
    )
    .innerJoin(
      crmPipelines,
      and(
        eq(crmPipelines.id, crmDeals.pipelineId),
        eq(crmPipelines.tenantId, tenantId),
      ),
    )
    .where(
      and(
        eq(crmConversationDeals.tenantId, tenantId),
        eq(crmConversationDeals.conversationId, conversationId),
        eq(crmConversationDeals.isActive, true),
        eq(crmPipelines.mode, "service"),
        eq(crmDeals.status, "won"),
        isNotNull(crmDeals.csatSentAt),
        isNull(crmDeals.csatRespondedAt),
        gte(crmDeals.csatSentAt, cutoff),
      ),
    )
    .orderBy(desc(crmDeals.csatSentAt))
    .limit(1);

  return Boolean(row?.dealId);
}

/**
 * Dispara pesquisa CSAT (1–5) via WhatsApp ao finalizar um chamado de Pós-Venda,
 * respeitando opt-in por funil, janela 24h Meta, opt-out do contato e cooldown configurável.
 * Nunca propaga exceção para não impactar a finalização do chamado.
 */
export async function maybeDispatchServiceCsatOnClose(params: {
  tenantId: string;
  dealId: string;
  operatorId?: string | null;
  now?: Date;
}): Promise<{ sent: boolean; reason: string; messageId?: string }> {
  const { tenantId, dealId, operatorId = null } = params;
  const now = params.now ?? new Date();

  try {
    const [dealRow] = await db
      .select({
        id: crmDeals.id,
        title: crmDeals.title,
        status: crmDeals.status,
        protocolNumber: crmDeals.protocolNumber,
        resolutionOutcome: crmDeals.resolutionOutcome,
        csatSentAt: crmDeals.csatSentAt,
        pipelineMode: crmPipelines.mode,
        serviceConfig: crmPipelines.serviceConfig,
      })
      .from(crmDeals)
      .innerJoin(
        crmPipelines,
        and(
          eq(crmPipelines.id, crmDeals.pipelineId),
          eq(crmPipelines.tenantId, tenantId),
        ),
      )
      .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, dealId)))
      .limit(1);

    if (!dealRow) {
      return { sent: false, reason: "deal_not_found" };
    }

    const serviceConfig = normalizeServiceConfig(dealRow.serviceConfig);
    if (!isServicePipeline({ mode: dealRow.pipelineMode }) || !serviceConfig.csatEnabled) {
      return {
        sent: false,
        reason: isServicePipeline({ mode: dealRow.pipelineMode })
          ? "csat_disabled"
          : "pipeline_not_service",
      };
    }

    // Busca conversas WhatsApp ativas vinculadas ao chamado
    const linkedConvs = await db
      .select({
        conversationId: conversations.id,
        contactId: conversations.contactId,
        contactPhone: conversations.contactPhone,
        queueState: conversations.queueState,
        lastMessageTime: conversations.lastMessageTime,
      })
      .from(crmConversationDeals)
      .innerJoin(
        conversations,
        and(
          eq(conversations.id, crmConversationDeals.conversationId),
          eq(conversations.tenantId, tenantId),
        ),
      )
      .where(
        and(
          eq(crmConversationDeals.tenantId, tenantId),
          eq(crmConversationDeals.dealId, dealId),
          eq(crmConversationDeals.isActive, true),
        ),
      )
      .orderBy(desc(conversations.lastMessageTime))
      .limit(10);

    const activeWhatsappConv =
      linkedConvs.find(
        (c) => c.queueState !== "finalizados" && !c.conversationId.startsWith("conv-lc-"),
      ) ?? null;

    const candidateConv = activeWhatsappConv ?? linkedConvs[0] ?? null;

    let contactRow: {
      id: string;
      name: string;
      phone: string | null;
      whatsappUserId: string | null;
      tags: string[];
      customFields: Record<string, unknown>;
    } | null = null;

    if (candidateConv?.contactId) {
      const [found] = await db
        .select({
          id: contacts.id,
          name: contacts.name,
          phone: contacts.phone,
          whatsappUserId: contacts.whatsappUserId,
          tags: contacts.tags,
          customFields: contacts.customFields,
        })
        .from(contacts)
        .where(
          and(
            eq(contacts.tenantId, tenantId),
            eq(contacts.id, candidateConv.contactId),
          ),
        )
        .limit(1);
      contactRow = found ?? null;
    }

    let withinCooldown = false;
    if (contactRow) {
      const cooldownCutoff = new Date(
        now.getTime() - serviceConfig.csatCooldownHours * 3600 * 1000,
      );
      const contactDealRows = await db
        .select({ dealId: crmDealContacts.dealId })
        .from(crmDealContacts)
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(crmDealContacts.contactId, contactRow.id),
          ),
        );
      const contactDealIds = contactDealRows
        .map((r) => r.dealId)
        .filter((id) => id !== dealId);
      if (contactDealIds.length > 0) {
        const [recentCsat] = await db
          .select({ id: crmDeals.id })
          .from(crmDeals)
          .where(
            and(
              eq(crmDeals.tenantId, tenantId),
              inArray(crmDeals.id, contactDealIds),
              ne(crmDeals.id, dealId),
              isNotNull(crmDeals.csatSentAt),
              gte(crmDeals.csatSentAt, cooldownCutoff),
            ),
          )
          .limit(1);
        withinCooldown = Boolean(recentCsat);
      }
    }

    let provider: "meta" | "baileys" | null = null;
    let withinMeta24hWindow = false;
    if (activeWhatsappConv) {
      const target = await resolveConversationConnection(
        tenantId,
        activeWhatsappConv.conversationId,
      );
      provider = target.provider;
      if (provider === "meta") {
        const win = await getMetaServiceWindow(
          tenantId,
          activeWhatsappConv.conversationId,
          now,
        );
        withinMeta24hWindow = win.open;
      } else {
        withinMeta24hWindow = true;
      }
    }

    const eligibility = isEligibleForServiceCsat({
      pipelineMode: dealRow.pipelineMode,
      csatEnabled: serviceConfig.csatEnabled,
      dealStatus: dealRow.status,
      resolutionOutcome: dealRow.resolutionOutcome,
      csatSentAt: dealRow.csatSentAt,
      hasActiveWhatsappConversation: Boolean(activeWhatsappConv),
      isLiveChatConversation: Boolean(
        candidateConv && candidateConv.conversationId.startsWith("conv-lc-"),
      ),
      provider,
      withinMeta24hWindow,
      contactOptedOut: isContactOptedOutForCsat(contactRow),
      withinCooldown,
    });

    if (!eligibility.eligible || !activeWhatsappConv) {
      return { sent: false, reason: eligibility.reason };
    }

    const persona = getAiPersona(tenantId);
    const surveyText = buildServiceCsatMessage({
      tenantId,
      protocolNumber: dealRow.protocolNumber,
      dealTitle: dealRow.title,
      contactName: contactRow?.name,
      customTemplate: serviceConfig.csatMessageTemplate,
    });

    const sendRes = await outboundQueue.enqueueAndSend({
      tenantId,
      conversationId: activeWhatsappConv.conversationId,
      recipientPhone: activeWhatsappConv.contactPhone || contactRow?.phone || "",
      recipientUserId: contactRow?.whatsappUserId || undefined,
      text: surveyText,
      senderType: "bot",
      senderName: persona.name,
      idempotencyKey: `csat-survey:${tenantId}:${dealId}`,
    });

    if (!sendRes.success) {
      return {
        sent: false,
        reason: sendRes.code || sendRes.error || "dispatch_failed",
      };
    }

    const [marked] = await db
      .update(crmDeals)
      .set({
        csatSentAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(crmDeals.tenantId, tenantId),
          eq(crmDeals.id, dealId),
          isNull(crmDeals.csatSentAt),
        ),
      )
      .returning({ id: crmDeals.id });

    if (marked) {
      await db.insert(crmDealEvents).values({
        id: `ev-csat-sent-${crypto.randomUUID()}`,
        tenantId,
        dealId,
        eventType: "csat_sent",
        operatorId,
        actorType: "system",
        sourceChannel: "api",
        actorName: persona.name,
        metadata: {
          conversationId: activeWhatsappConv.conversationId,
          messageId: sendRes.messageId,
          protocolNumber: dealRow.protocolNumber ?? null,
          provider,
        },
        createdAt: now,
      });
    }

    return {
      sent: true,
      reason: "dispatched",
      messageId: sendRes.messageId,
    };
  } catch (err) {
    console.warn("[ServiceCSAT] Falha não-bloqueante ao disparar pesquisa CSAT:", err);
    return { sent: false, reason: "unexpected_error" };
  }
}

/**
 * Intercepta respostas recebidas no WhatsApp para gravar nota CSAT (1–5) + comentário
 * em chamados de Pós-Venda que dispararam pesquisa nas últimas 24h.
 */
export async function tryHandleIncomingServiceCsatReply(params: {
  tenantId: string;
  conversationId: string;
  contactId?: string | null;
  messageId?: string | null;
  text?: string | null;
  hasMedia?: boolean;
  now?: Date;
}): Promise<{
  handled: boolean;
  dealId?: string;
  score?: 1 | 2 | 3 | 4 | 5;
  comment?: string | null;
}> {
  const {
    tenantId,
    conversationId,
    messageId = null,
    text,
    hasMedia = false,
  } = params;
  const now = params.now ?? new Date();

  if (hasMedia || !text || !text.trim()) {
    return { handled: false };
  }

  const parsed = parseCsatReply(text);
  if (!parsed) {
    return { handled: false };
  }

  try {
    const cutoff = new Date(now.getTime() - CSAT_REPLY_WINDOW_MS);
    const [pendingDeal] = await db
      .select({
        dealId: crmDeals.id,
        protocolNumber: crmDeals.protocolNumber,
        operatorId: crmDeals.operatorId,
        title: crmDeals.title,
      })
      .from(crmConversationDeals)
      .innerJoin(
        crmDeals,
        and(
          eq(crmDeals.id, crmConversationDeals.dealId),
          eq(crmDeals.tenantId, tenantId),
        ),
      )
      .innerJoin(
        crmPipelines,
        and(
          eq(crmPipelines.id, crmDeals.pipelineId),
          eq(crmPipelines.tenantId, tenantId),
        ),
      )
      .where(
        and(
          eq(crmConversationDeals.tenantId, tenantId),
          eq(crmConversationDeals.conversationId, conversationId),
          eq(crmConversationDeals.isActive, true),
          eq(crmPipelines.mode, "service"),
          eq(crmDeals.status, "won"),
          isNotNull(crmDeals.csatSentAt),
          isNull(crmDeals.csatRespondedAt),
          gte(crmDeals.csatSentAt, cutoff),
        ),
      )
      .orderBy(desc(crmDeals.csatSentAt))
      .limit(1);

    if (!pendingDeal) {
      return { handled: false };
    }

    const [updated] = await db
      .update(crmDeals)
      .set({
        csatScore: parsed.score,
        csatComment: parsed.comment,
        csatRespondedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(crmDeals.tenantId, tenantId),
          eq(crmDeals.id, pendingDeal.dealId),
          isNull(crmDeals.csatRespondedAt),
        ),
      )
      .returning({ id: crmDeals.id });

    if (!updated) {
      return { handled: false };
    }

    await db.insert(crmDealEvents).values({
      id: `ev-csat-resp-${crypto.randomUUID()}`,
      tenantId,
      dealId: pendingDeal.dealId,
      eventType: "csat_responded",
      actorType: "system",
      sourceChannel: "webhook",
      actorName: "Cliente (WhatsApp CSAT)",
      metadata: {
        score: parsed.score,
        comment: parsed.comment,
        conversationId,
        messageId,
        protocolNumber: pendingDeal.protocolNumber ?? null,
      },
      createdAt: now,
    });

    // Sinaliza automaticamente notas baixas (1 ou 2) com nota fixada no chamado para supervisão
    if (parsed.score <= 2) {
      await db.insert(crmDealActivities).values({
        id: `act-csat-low-${crypto.randomUUID()}`,
        tenantId,
        dealId: pendingDeal.dealId,
        conversationId,
        type: "note",
        title: `⚠️ Alerta CSAT baixo (${parsed.score}/5)`,
        description: parsed.comment
          ? `Cliente avaliou o atendimento com nota ${parsed.score}/5. Comentário: "${parsed.comment}"`
          : `Cliente avaliou o atendimento com nota ${parsed.score}/5 via WhatsApp. Recomenda-se contato de acompanhamento pela supervisão de Pós-Venda.`,
        status: "completed",
        completedAt: now,
        operatorId: pendingDeal.operatorId ?? null,
        isPinned: true,
        pinnedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }

    // Envia 1 agradecimento breve somente se a conversa WhatsApp ainda estiver aberta
    try {
      const [conv] = await db
        .select({
          id: conversations.id,
          contactId: conversations.contactId,
          contactPhone: conversations.contactPhone,
          queueState: conversations.queueState,
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.tenantId, tenantId),
            eq(conversations.id, conversationId),
          ),
        )
        .limit(1);

      if (
        conv &&
        conv.queueState !== "finalizados" &&
        !conv.id.startsWith("conv-lc-")
      ) {
        const [contact] = await db
          .select({
            phone: contacts.phone,
            whatsappUserId: contacts.whatsappUserId,
          })
          .from(contacts)
          .where(
            and(
              eq(contacts.tenantId, tenantId),
              eq(contacts.id, conv.contactId),
            ),
          )
          .limit(1);

        const persona = getAiPersona(tenantId);
        const thankYouText = buildServiceCsatThankYouMessage({
          tenantId,
          score: parsed.score,
          protocolNumber: pendingDeal.protocolNumber,
        });

        await outboundQueue.enqueueAndSend({
          tenantId,
          conversationId: conv.id,
          recipientPhone: conv.contactPhone || contact?.phone || "",
          recipientUserId: contact?.whatsappUserId || undefined,
          text: thankYouText,
          senderType: "bot",
          senderName: persona.name,
          idempotencyKey: `csat-thanks:${tenantId}:${pendingDeal.dealId}`,
        });
      }
    } catch (thanksErr) {
      console.warn("[ServiceCSAT] Nota salva, falha não-bloqueante ao agradecer cliente:", thanksErr);
    }

    return {
      handled: true,
      dealId: pendingDeal.dealId,
      score: parsed.score,
      comment: parsed.comment,
    };
  } catch (err) {
    console.warn("[ServiceCSAT] Falha ao processar resposta CSAT recebida:", err);
    return { handled: false };
  }
}
