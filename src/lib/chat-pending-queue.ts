import { getAiPersona } from "./ai-persona";
import {
  classifyConversationMessageSender,
  getConversationLastRealMessage,
  isConversationSystemLog,
  type PreviewSenderRole,
} from "./chat-preview";
import type { Message } from "./mockData";

export const PENDING_QUEUE_ANNOUNCEMENT_KEY = "chat_fila_pending_filter_v1" as const;

export type PendingQueueReason = "transferred_no_first_reply" | "unanswered";

/**
 * Ativa o modo "Fila = filtro pessoal de pendentes" exclusivamente para tenants
 * com política industrial (ex.: Tecfag), preservando a Fila tradicional em Valem.
 */
export function isPersonalPendingQueueEnabled(tenantId?: string | null): boolean {
  if (!tenantId) return false;
  return getAiPersona(tenantId).triagePolicy === "industrial";
}

export interface PendingQueueClassificationInput {
  queueState?: string | null;
  operatorId?: string | null;
  currentOperatorId?: string | null;
  hasPendingTransfer?: boolean;
  lastRealSenderRole?: PreviewSenderRole;
  /** True quando a última mensagem pública é do bot em espelhamento Site→WA (`lcx-*`) ou aviso de encaminhamento (`hconf-*`). */
  lastRealBotIsActionable?: boolean;
  /** Último timestamp (ms) de mensagem pública humana (`senderType === "agent"`) */
  lastAgentMessageAtMs?: number | null;
  /** Último timestamp (ms) de evento de transferência/encaminhamento (tabela TMA ou log de sistema) */
  lastTransferEventAtMs?: number | null;
}

const SYSTEM_TRANSFER_PATTERN =
  /(?:atendimento\s+(?:transferido|encaminhado|atribu[ií]do)\s+para|encaminhado\s+para\s+o\s+(?:consultor|especialista|setor|operador)|transferido\s+para\s+atendimento\s+humano)/i;

export function isSystemTransferMessage(
  msg?: {
    senderType?: string | null;
    author?: string | null;
    content?: string | null;
    text?: string | null;
  } | null,
): boolean {
  if (!msg) return false;
  if (msg.senderType !== "system" && msg.senderType !== "bot" && msg.author !== "Sistema") {
    return false;
  }
  const body = String(msg.content ?? msg.text ?? "").trim();
  if (!body) return false;
  return SYSTEM_TRANSFER_PATTERN.test(body);
}

/**
 * Identifica mensagens `senderType === "bot"` que realmente demandam ação humana
 * (espelhamento Site→WhatsApp `lcx-*` / `livechat` / `copiedFrom` ou confirmação de
 * encaminhamento pós-triagem `hconf-*`), evitando poluir a Fila com disparos/follow-ups
 * outbound antigos (`fu-ind-*`, campanhas) sem resposta do cliente.
 */
export function isPendingActionableBotMessage(
  msg?: {
    id?: string | null;
    senderType?: string | null;
    provider?: string | null;
    author?: string | null;
    content?: string | null;
    text?: string | null;
    metaDetails?: Record<string, unknown> | null;
  } | null,
): boolean {
  if (!msg || msg.senderType !== "bot") return false;
  const id = String(msg.id ?? "");
  if (id.startsWith("lcx-") || id.startsWith("hconf-")) return true;
  if (msg.provider === "livechat") return true;
  if (msg.metaDetails && Boolean(msg.metaDetails.copiedFrom)) return true;
  return isSystemTransferMessage(msg);
}

/**
 * Classifica de forma determinística se uma conversa ativa em `Meus` pertence
 * ao filtro pessoal `Fila` do operador e qual é o motivo exibido na pílula.
 *
 * Regras (alinhadas no /grill-me):
 * - Nunca altera `queueState` (a conversa permanece em `Meus`).
 * - Só considera conversas com `queueState === "meus"` atribuídas ao `currentOperatorId`.
 * - Entra se:
 *   1. `transferred_no_first_reply`: há transferência pendente para o operador sem
 *      mensagem pública humana posterior; OU
 *   2. `unanswered`: a última mensagem pública real foi do cliente ou do bot
 *      sem resposta humana posterior (abrir para ler / enviar nota interna NÃO remove).
 * - Sai somente quando o operador envia mensagem pública ao cliente (ou transfere/finaliza).
 */
export function classifyPendingQueueConversation(
  input: PendingQueueClassificationInput,
): PendingQueueReason | null {
  if (!input.currentOperatorId) return null;
  if (input.queueState !== "meus") return null;
  if (!input.operatorId || input.operatorId !== input.currentOperatorId) return null;

  const transferAfterLastAgent =
    typeof input.lastTransferEventAtMs === "number" &&
    Number.isFinite(input.lastTransferEventAtMs) &&
    (input.lastAgentMessageAtMs == null ||
      input.lastTransferEventAtMs >= input.lastAgentMessageAtMs);

  if (input.hasPendingTransfer || transferAfterLastAgent) {
    return "transferred_no_first_reply";
  }

  const role = input.lastRealSenderRole ?? "none";
  if (role === "client") {
    return "unanswered";
  }
  if (role === "bot") {
    // Apenas bot acionável (espelhamento Site→WA ou encaminhamento) mantém na Fila;
    // disparos/follow-ups outbound antigos (fu-ind-*) sem resposta do cliente não poluem.
    if (input.lastRealBotIsActionable === false) return null;
    return input.lastAgentMessageAtMs == null ? "transferred_no_first_reply" : "unanswered";
  }
  return null;
}

/**
 * Avalia em memória (frontend / SSE) o estado de pendência de uma conversa carregada.
 * Quando `persistedReason` já veio do backend e não houve mudança mais recente nas mensagens
 * carregadas, preserva a classificação autoritativa do servidor.
 */
export function resolveConversationPendingQueueReason(
  conv: {
    queue: string;
    operatorId?: string | null;
    messages?: Message[] | null;
    pendingQueueReason?: PendingQueueReason | null;
    pendingTransferAtISO?: string | null;
  },
  currentOperatorId?: string | null,
): PendingQueueReason | null {
  if (!currentOperatorId) return null;
  if (conv.queue !== "meus" || conv.operatorId !== currentOperatorId) return null;

  const msgs = Array.isArray(conv.messages) ? conv.messages : [];
  if (msgs.length === 0) {
    return conv.pendingQueueReason ?? null;
  }

  let lastAgentAtMs: number | null = null;
  let lastTransferAtMs: number | null = conv.pendingTransferAtISO
    ? Date.parse(conv.pendingTransferAtISO)
    : null;
  if (lastTransferAtMs !== null && Number.isNaN(lastTransferAtMs)) {
    lastTransferAtMs = null;
  }

  for (const m of msgs) {
    const rawTs = m.sentAtISO ? Date.parse(m.sentAtISO) : NaN;
    const role = classifyConversationMessageSender(m);
    if (role === "operator") {
      if (Number.isFinite(rawTs)) {
        if (lastAgentAtMs === null || rawTs >= lastAgentAtMs) lastAgentAtMs = rawTs;
      } else {
        // Mensagem otimista sem sentAtISO ainda: considerar mais recente que qualquer evento anterior
        lastAgentAtMs = Date.now();
      }
    } else if (isConversationSystemLog(m) || m.senderType === "bot") {
      if (isSystemTransferMessage(m) && Number.isFinite(rawTs)) {
        if (lastTransferAtMs === null || rawTs >= lastTransferAtMs) lastTransferAtMs = rawTs;
      }
    }
  }

  const lastRealMsg = getConversationLastRealMessage(msgs);
  const lastRealSenderRole = classifyConversationMessageSender(lastRealMsg);
  const lastRealBotIsActionable =
    lastRealSenderRole === "bot"
      ? isPendingActionableBotMessage({
          id: lastRealMsg?.id,
          senderType: lastRealMsg?.senderType,
          provider: lastRealMsg?.provider,
          author: lastRealMsg?.author,
          text: lastRealMsg?.text,
          metaDetails: (lastRealMsg?.metaDetails as Record<string, unknown> | undefined) ?? null,
        })
      : undefined;

  // Se o último item real é uma mensagem pública humana enviada após a transferência, saiu da Fila
  if (lastRealSenderRole === "operator") {
    const hasPendingAfterAgent =
      lastTransferAtMs !== null && (lastAgentAtMs === null || lastTransferAtMs > lastAgentAtMs);
    if (!hasPendingAfterAgent) return null;
  }

  const hasPendingTransfer =
    Boolean(conv.pendingTransferAtISO) &&
    (lastTransferAtMs === null || lastAgentAtMs === null || lastTransferAtMs > lastAgentAtMs);

  const computed = classifyPendingQueueConversation({
    queueState: conv.queue,
    operatorId: conv.operatorId,
    currentOperatorId,
    hasPendingTransfer,
    lastRealSenderRole,
    lastRealBotIsActionable,
    lastAgentMessageAtMs: lastAgentAtMs,
    lastTransferEventAtMs: lastTransferAtMs,
  });

  if (computed) return computed;
  // Se o servidor já sinalizou pendência e ainda não há mensagem pública humana posterior
  // (exceto quando a última msg é bot outbound não acionável sem transferência pendente)
  if (
    conv.pendingQueueReason &&
    lastRealSenderRole !== "operator" &&
    !(lastRealSenderRole === "bot" && lastRealBotIsActionable === false && !hasPendingTransfer)
  ) {
    return conv.pendingQueueReason;
  }
  return null;
}

export function getPendingQueueReasonLabel(reason: PendingQueueReason): string {
  return reason === "transferred_no_first_reply" ? "Transferido · sem 1ª msg" : "Sem resposta";
}

export function formatPendingQueueBadge(count: number): string | null {
  const safe = Math.max(0, Math.floor(Number(count) || 0));
  if (safe <= 0) return null;
  return safe > 99 ? "99+" : String(safe);
}
