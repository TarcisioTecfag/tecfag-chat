import type { LiveActivityCategory } from "../monitor-mock-data";
import { getBrtDateKey } from "../operator-presence";
import {
  isAssessmentSuppressingAlert,
  type AlertAssessmentRecord,
} from "../alert-intent-classifier";

/**
 * Mensagens automáticas de abertura/cadastro sem interação real de cliente ou consultor.
 * Cobre todas as variações gravadas por `/api/contacts`, `/api/contacts/:id/conversations`,
 * `/api/crm/deals/:id/conversations` e histórico migrado.
 */
export const BOILERPLATE_SYSTEM_RE =
  /^(Contato criado\.?|Contato criado e atendimento iniciado\.?|Contato criado\.\s*Aguardando captura do atendimento\.?|Atendimento iniciado\.?|Atendimento iniciado pelo CRM\.?|Conversa iniciada\.?|Aguardando captura do atendimento\.?|Aguardando atendente[.…]*)$/i;

/**
 * Frases típicas de mensagens do bot indicando encaminhamento/transferência para atendimento humano.
 * Quando uma conversa atribuída a um consultor humano termina com este aviso do bot (e o cliente
 * já falou no ciclo atual sem resposta humana posterior), o cliente continua aguardando o consultor.
 */
const BOT_HANDOFF_SIGNAL_RE =
  /\b(encaminhad[oa]|encaminhando|transferid[oa]|transferindo|dar[aá]\s+continuidade|continuar[aá]\s+o\s+atendimento|especialista\s+(j[aá]\s+)?(vai|entrar[aá]|fala)|respons[aá]vel\s+(vai|entrar[aá]|dar[aá])|assumir\s+(o|seu)\s+atendimento)\b/i;

export const LIVE_DELIVERY_FAILURE_WINDOW_MS = 48 * 60 * 60 * 1000;
export const LIVE_META_WINDOW_MS = 24 * 60 * 60 * 1000;
export const LIVE_RECENT_ACTIVE_WINDOW_MS = 48 * 60 * 60 * 1000;

export function isBotHandoffTransferMessage(
  content: string | null | undefined,
  provider: string | null | undefined,
): boolean {
  if ((provider || "").toLowerCase() === "rd_conversas") return false;
  const text = (content || "").trim();
  if (!text) return false;
  return BOT_HANDOFF_SIGNAL_RE.test(text);
}

export interface LiveConvSqlSummary {
  hasCycleRealMsg: boolean;
  hasAnyRealMsg: boolean;
  lastValidMsgId: string | null;
  lastValidSenderType: string | null;
  lastValidContent: string | null;
  lastValidSentAt: string | null;
  lastValidProvider: string | null;
  lastAnyContent: string | null;
  lastClientMsgId: string | null;
  lastClientContent: string | null;
  lastClientSentAt: string | null;
  lastClientProvider: string | null;
  firstUnansweredClientSentAt: string | null;
  hasHumanReplyAfterLastClient: boolean;
  unresolvedFailedCount48h: number;
  lastFailedContent48h: string | null;
}

export interface EvaluateLiveConversationInput {
  now: Date;
  todayBrt: string;
  conversation: {
    queueState: string;
    operatorId: string | null;
    lastMessageText: string | null;
    lastMessageTime: Date | string;
  };
  summary: LiveConvSqlSummary | null | undefined;
  assessment?: Pick<
    AlertAssessmentRecord,
    "lastClientMessageId" | "classification" | "confidence" | "manualOverride"
  > | null;
}

export interface EvaluatedLiveConversationState {
  waitingMinutes: number;
  isUnanswered: boolean;
  hasRealInteraction: boolean;
  isActiveToday: boolean;
  activityCategory: LiveActivityCategory;
  lastClientMessageAt: string | null;
  metaWindowOpen: boolean;
  metaWindowRemainingMinutes: number | null;
  failedMessagesCount: number;
  lastMessage: string;
  suppressedByAssessment: boolean;
}

function parseMs(val: string | Date | null | undefined): number {
  if (!val) return NaN;
  const ms = val instanceof Date ? val.getTime() : Date.parse(val);
  return Number.isNaN(ms) ? NaN : ms;
}

/**
 * Motor puro de classificação de conversas no Monitoramento Ao Vivo (`/api/gestao/live`).
 *
 * Regras alinhadas à Central de Alertas (`gestao-alerts-engine.ts`):
 * 1. Isolamento de ciclo: respeita o último encerramento (`hasCycleRealMsg`).
 * 2. Sem falso atraso para cadastros vazios: conversas sem mensagem real nunca viram `isUnanswered`.
 * 3. Sem falso atraso para fila já respondida: conversa em `queueState="fila"` só aguarda resposta
 *    se houver mensagem real do cliente no ciclo atual SEM resposta humana (`agent`) válida posterior.
 * 4. Mensagens `status="failed"` nunca contam como resposta válida e falhas só aparecem se `< 48h`
 *    e ainda não resolvidas por atividade válida posterior.
 * 5. Transferências do `bot` em fila humana ou carteira de consultor (`meus`) mantêm o cliente em
 *    espera até o primeiro envio humano válido.
 * 6. Respeita supressão contextual auditável (`conversation_alert_assessments`) vinculada ao
 *    `lastClientMsgId` (cortesias finais / adiamento / override manual).
 */
export function evaluateLiveConversationState(
  input: EvaluateLiveConversationInput,
): EvaluatedLiveConversationState {
  const { now, todayBrt, conversation: c, summary: ms, assessment = null } = input;
  const nowMs = now.getTime();

  const rawLastText = (c.lastMessageText || ms?.lastAnyContent || "").trim();
  const hasCycleRealMsg = Boolean(ms?.hasCycleRealMsg);
  const hasAnyRealMsg = Boolean(ms?.hasAnyRealMsg);
  const failedMessagesCount = Math.max(0, Number(ms?.unresolvedFailedCount48h ?? 0));

  // Interação real existe no ciclo atual quando há mensagem real pós-encerramento
  // (ou fallback estritamente para conversas legadas sem linhas em `messages` cujo preview não é boilerplate).
  const hasRealInteraction =
    hasCycleRealMsg ||
    (!hasAnyRealMsg && Boolean(rawLastText) && !BOILERPLATE_SYSTEM_RE.test(rawLastText));

  const isUnassignedQueue = c.queueState === "fila" && !c.operatorId;
  const isAssignedHuman = c.queueState === "meus" && Boolean(c.operatorId);
  const lastValidSenderType = ms?.lastValidSenderType ?? null;
  const lastClientSentAt = ms?.lastClientSentAt ?? null;
  const lastClientMsgId = ms?.lastClientMsgId ?? null;
  const hasHumanReplyAfterLastClient = Boolean(ms?.hasHumanReplyAfterLastClient);

  let waitingMinutes = 0;
  let isUnanswered = false;
  let waitingSinceIso: string | null = null;

  if (hasCycleRealMsg) {
    if (lastValidSenderType === "client") {
      // Última mensagem real válida do ciclo atual é do CLIENTE
      isUnanswered = true;
      waitingSinceIso = ms?.firstUnansweredClientSentAt || ms?.lastValidSentAt || lastClientSentAt;
    } else if (
      lastValidSenderType === "bot" &&
      lastClientSentAt &&
      !hasHumanReplyAfterLastClient &&
      (isUnassignedQueue ||
        (isAssignedHuman &&
          isBotHandoffTransferMessage(ms?.lastValidContent, ms?.lastValidProvider)))
    ) {
      // Bot encaminhou o atendimento para fila humana ou consultor, e nenhum humano respondeu após o cliente.
      // Ignora bots legados de pesquisa/encerramento do RD Conversas para não inflar espera antiga.
      const isLegacyRdBot = (ms?.lastValidProvider || "").toLowerCase() === "rd_conversas";
      if (!isLegacyRdBot) {
        isUnanswered = true;
        const clientMs = parseMs(lastClientSentAt);
        const handoffMs = parseMs(ms?.lastValidSentAt);
        if (!Number.isNaN(handoffMs) && !Number.isNaN(clientMs)) {
          waitingSinceIso = new Date(Math.max(clientMs, handoffMs)).toISOString();
        } else {
          waitingSinceIso = lastClientSentAt;
        }
      }
    }
  }

  // Supressão contextual (Vertex AI >= 0.80 ou override manual), exatamente como em `gestao-alerts-engine.ts`
  let suppressedByAssessment = false;
  if (isUnanswered && lastClientMsgId) {
    suppressedByAssessment = isAssessmentSuppressingAlert(assessment, lastClientMsgId, {
      hasUnresolvedDeliveryFailure: failedMessagesCount > 0,
    });
    if (suppressedByAssessment) {
      isUnanswered = false;
      waitingSinceIso = null;
      waitingMinutes = 0;
    }
  }

  if (isUnanswered && waitingSinceIso) {
    const startMs = parseMs(waitingSinceIso);
    if (!Number.isNaN(startMs)) {
      waitingMinutes = Math.max(0, Math.floor((nowMs - startMs) / 60000));
    }
  }

  // Janela de 24h da Meta baseada na última mensagem do cliente no ciclo atual
  const lastClientMessageAt = hasCycleRealMsg ? lastClientSentAt : null;
  let metaWindowOpen = false;
  let metaWindowRemainingMinutes: number | null = null;
  if (lastClientMessageAt) {
    const clientMs = parseMs(lastClientMessageAt);
    const elapsedMs = nowMs - clientMs;
    if (!Number.isNaN(clientMs) && elapsedMs >= 0 && elapsedMs < LIVE_META_WINDOW_MS) {
      metaWindowOpen = true;
      metaWindowRemainingMinutes = Math.max(
        1,
        Math.floor((LIVE_META_WINDOW_MS - elapsedMs) / 60000),
      );
    }
  }

  // Interação real HOJE (estritamente quando houve mensagem real válida hoje em BRT)
  const effectiveLastMs = hasCycleRealMsg ? parseMs(ms?.lastValidSentAt || lastClientSentAt) : NaN;
  const isActiveToday =
    hasCycleRealMsg &&
    !Number.isNaN(effectiveLastMs) &&
    getBrtDateKey(new Date(effectiveLastMs)) === todayBrt;

  let activityCategory: LiveActivityCategory = "dormant";
  if (!hasRealInteraction) {
    // Distingue contato recém-cadastrado que nunca trocou mensagem (`awaiting_first_contact`)
    // de conversa antiga encerrada que voltou a ficar aberta sem nova mensagem (`dormant`).
    activityCategory = hasAnyRealMsg ? "dormant" : "awaiting_first_contact";
  } else if (isUnanswered) {
    activityCategory = "waiting_reply";
  } else if (isActiveToday) {
    activityCategory = "active_today";
  } else if (
    !Number.isNaN(effectiveLastMs) &&
    nowMs - effectiveLastMs <= LIVE_RECENT_ACTIVE_WINDOW_MS
  ) {
    activityCategory = "recent_active";
  } else {
    activityCategory = "dormant";
  }

  // Preview de mensagem coerente com o estado da conversa
  const lastMessage =
    (isUnanswered && lastValidSenderType === "bot" && ms?.lastClientContent) ||
    ms?.lastValidContent ||
    ms?.lastFailedContent48h ||
    c.lastMessageText ||
    ms?.lastAnyContent ||
    "Nenhuma mensagem recente";

  return {
    waitingMinutes,
    isUnanswered,
    hasRealInteraction,
    isActiveToday,
    activityCategory,
    lastClientMessageAt,
    metaWindowOpen,
    metaWindowRemainingMinutes,
    failedMessagesCount,
    lastMessage,
    suppressedByAssessment,
  };
}
