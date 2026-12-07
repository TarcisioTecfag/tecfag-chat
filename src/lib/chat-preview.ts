import type { Conversation, Message } from "./mockData";

export type PreviewSenderRole = "client" | "operator" | "bot" | "none";

type PreviewMessageLike = Message & {
  sender?: string;
  sentAt?: string | Date | null;
};

const HHMM_REGEX = /^\d{2}:\d{2}$/;
const DDMMYYYY_REGEX = /^\d{2}\/\d{2}\/\d{4}$/;

export function isAutoDealContextNote(msg?: PreviewMessageLike | string | null): boolean {
  if (!msg) return false;
  if (
    typeof msg === "object" &&
    !msg.isInternalNote &&
    msg.sender !== "system" &&
    msg.author !== "Sistema" &&
    !/^\[(?:Nota|Sistema)\]/i.test((msg.text || "").trim())
  ) {
    return false;
  }
  const text = (typeof msg === "string" ? msg : msg.text || "").trim();
  return /^(?:\[(?:Sistema|Nota)\]\s*)?Negociaç(?:ão|ões) (?:atual|deste atendimento|criada neste atendimento|vinculada)/i.test(
    text,
  );
}

export function isConversationSystemLog(msg?: PreviewMessageLike | null): boolean {
  if (!msg) return false;
  return msg.senderType === "system" || msg.sender === "system" || msg.author === "Sistema";
}

export function getConversationPreviewMessage(messages?: Message[] | null): Message | undefined {
  if (!Array.isArray(messages) || messages.length === 0) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const candidate = messages[i];
    if (!isAutoDealContextNote(candidate) && !isConversationSystemLog(candidate)) {
      return candidate;
    }
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const candidate = messages[i];
    if (!isAutoDealContextNote(candidate)) {
      return candidate;
    }
  }
  return messages[messages.length - 1];
}

export function formatBrtTimeHHMM(value?: string | Date | null): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
}

export function formatBrtDateDDMMYYYY(value?: string | Date | null): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "America/Sao_Paulo",
  });
}

export function formatBrtTimeAndDate(value?: string | Date | null): string | null {
  const time = formatBrtTimeHHMM(value);
  const date = formatBrtDateDDMMYYYY(value);
  if (!time || !date) return null;
  return `${time} - ${date}`;
}

export function getConversationPreviewTime(
  conversation: Pick<Conversation, "lastMessageTime" | "lastMessageAtISO" | "messages"> & {
    time?: string;
  },
  previewMsg?: PreviewMessageLike,
): string {
  const targetMsg: PreviewMessageLike | undefined =
    previewMsg ?? getConversationPreviewMessage(conversation.messages);
  if (targetMsg) {
    const fromIso = formatBrtTimeAndDate(targetMsg.sentAtISO || targetMsg.sentAt);
    if (fromIso) return fromIso;
    if (targetMsg.time && HHMM_REGEX.test(targetMsg.time)) {
      if (targetMsg.date && DDMMYYYY_REGEX.test(targetMsg.date)) {
        return `${targetMsg.time} - ${targetMsg.date}`;
      }
      const convDate = formatBrtDateDDMMYYYY(conversation.lastMessageAtISO);
      if (convDate) return `${targetMsg.time} - ${convDate}`;
      return targetMsg.time;
    }
  }
  const fromConvIso = formatBrtTimeAndDate(conversation.lastMessageAtISO);
  if (fromConvIso) return fromConvIso;
  return conversation.time || conversation.lastMessageTime || "";
}

/**
 * Retorna a última mensagem real trocada com o cliente (ignorando notas internas,
 * avisos e logs de sistema), usada para determinar se a última interação foi do
 * operador ou do cliente.
 */
export function getConversationLastRealMessage(messages?: Message[] | null): Message | undefined {
  if (!Array.isArray(messages) || messages.length === 0) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const candidate = messages[i];
    if (!candidate) continue;
    if (
      candidate.isInternalNote ||
      candidate.isWarning ||
      isConversationSystemLog(candidate) ||
      isAutoDealContextNote(candidate)
    ) {
      continue;
    }
    return candidate;
  }
  return undefined;
}

/**
 * Identifica mensagens automáticas de bot (`senderType === "bot"`) que NÃO representam
 * atendimento/disparo outbound aguardando retorno do cliente, e sim pendência real de
 * atenção humana:
 * - Espelhamento Site→WhatsApp (`id` começando com `lcx-`, `provider === "livechat"` ou `metaDetails.copiedFrom`)
 * - Aviso de encaminhamento pós-triagem (`id` começando com `hconf-` ou "Seu atendimento foi encaminhado para ...")
 *
 * Follow-ups e disparos outbound comuns do bot no WhatsApp (`fu-ind-*`, templates de resgate, etc.)
 * sem resposta posterior do cliente retornam `false`, evitando ressuscitar `unreadCount`/alertas
 * antigos na aba `Meus` dos operadores.
 */
export function isPendingHumanAttentionBotMessage(
  msg?: (UnreadMessageLike & { provider?: string | null }) | null,
): boolean {
  if (!msg || msg.senderType !== "bot") return false;
  const id = typeof msg.id === "string" ? msg.id : "";
  if (id.startsWith("lcx-") || id.startsWith("hconf-")) return true;
  const provider = typeof msg.provider === "string" ? msg.provider.trim().toLowerCase() : "";
  if (provider === "livechat") return true;
  const meta = (msg.metaDetails as Record<string, unknown> | null) || null;
  if (meta?.copiedFrom && typeof meta.copiedFrom === "object") return true;
  const text = (msg.content ?? msg.text ?? "").trim();
  if (/^Seu atendimento foi encaminhado para\s+/i.test(text)) return true;
  return false;
}

/**
 * Classifica o remetente de uma mensagem de preview como "client", "operator",
 * "bot" (espelhamento Site→WA ou encaminhamento aguardando resposta humana) ou "none".
 * Notas internas, logs de sistema e avisos retornam "none".
 *
 * - Mensagens `bot` de espelhamento Site→WhatsApp ou aviso de encaminhamento retornam `"bot"`,
 *   impedindo que pintem o avatar de preto como "já respondido pelo consultor".
 * - Mensagens `bot` outbound comuns (follow-ups/templates de resgate sem resposta do cliente)
 *   retornam `"operator"` para o status visual, preservando o prefixo `"IA"` na preview.
 */
export function classifyConversationMessageSender(msg?: Message | null): PreviewSenderRole {
  if (!msg) return "none";
  if (
    msg.isInternalNote ||
    msg.isWarning ||
    isConversationSystemLog(msg) ||
    isAutoDealContextNote(msg)
  ) {
    return "none";
  }
  if (msg.senderType === "client") return "client";
  if (msg.senderType === "bot") {
    return isPendingHumanAttentionBotMessage(msg) ? "bot" : "operator";
  }
  if (msg.senderType === "agent") return "operator";
  if (msg.side === "in") return "client";
  if (msg.side === "out") return "operator";
  return "none";
}

/**
 * Retorna o prefixo exibido antes da última mensagem na preview do atendimento:
 * - "Você" quando a mensagem foi enviada pelo operador humano
 * - "Ele" quando foi enviada pelo cliente
 * - "IA" quando foi enviada pelo assistente/bot (triagem, encaminhamento, follow-up ou espelhamento)
 * - null para notas internas, mensagens de sistema ou conversa vazia
 */
export function getConversationPreviewPrefix(msg?: Message | null): "Você" | "Ele" | "IA" | null {
  const role = classifyConversationMessageSender(msg);
  if (role === "none") return null;
  if (msg?.senderType === "bot" || role === "bot") return "IA";
  if (role === "operator") return "Você";
  if (role === "client") return "Ele";
  return null;
}

export interface UnreadMessageLike {
  id?: string | null;
  senderType?: string | null;
  senderName?: string | null;
  author?: string | null;
  provider?: string | null;
  content?: string | null;
  text?: string | null;
  isInternalNote?: boolean | null;
  isWarning?: boolean | null;
  isSupervisorWhisper?: boolean | null;
  metaDetails?: unknown;
}

const TRANSFER_ATTENTION_PATTERN =
  /(?:triagem\s+do\s+.+?\s+aprovada\b|atendimento\s+(?:transferido|encaminhado|atribu[ií]do)\s+para\b|transferiu\s+o\s+atendimento\s+(?:diretamente\s+)?para\b|encaminhado\s+para\s+o\s+(?:consultor|especialista|setor|operador))/i;

function isAttentionNoteMessage(msg?: UnreadMessageLike | null): boolean {
  if (!msg) return false;
  const meta = (msg.metaDetails as Record<string, unknown> | null) || null;
  if (msg.isSupervisorWhisper || Boolean(meta?.supervisorWhisper)) return true;
  if (meta?.sdrHumanApproval) return true;
  const id = typeof msg.id === "string" ? msg.id : "";
  if (
    id.startsWith("note-sxch-") ||
    id.startsWith("sys-appr-") ||
    id.startsWith("sys-dir-") ||
    id.startsWith("note-hconf-24h-")
  ) {
    return true;
  }
  if (meta?.copiedFrom && typeof meta.copiedFrom === "object") return true;
  const isSys =
    msg.senderType === "system" || msg.senderName === "Sistema" || msg.author === "Sistema";
  if (isSys) {
    const text = (msg.content ?? msg.text ?? "").trim();
    if (text && TRANSFER_ATTENTION_PATTERN.test(text)) return true;
  }
  return false;
}

/**
 * Resolve o timestamp ISO canônico usado para ordenação na lista de conversas (`lastMessageAtISO`),
 * garantindo paridade entre a ordenação SQL (`ORDER BY conversations.lastMessageTime DESC`) e o
 * comparador do frontend (`getConversationSortTimestamp`).
 *
 * - Quando `dbLastMessageTime` é mais recente que a última mensagem pública visível
 *   (ex.: aprovação SDR fora da janela 24h da Meta em que `hconf-*` foi omitido/falhou,
 *   transferência manual/MCP ou cobrança da supervisão), preserva `dbLastMessageTime` para
 *   que o atendimento suba imediatamente ao 1º lugar da lista do operador.
 * - O relógio exibido no preview do card continua vindo de `getConversationPreviewTime`
 *   (data real da mensagem do cliente/operador).
 */
export function resolveConversationListSortIso(params: {
  dbLastMessageTime: Date;
  previewSentAt?: Date | null;
  previewIsInternalNote?: boolean | null;
  pendingTransferAtISO?: string | null;
}): string {
  const dbMs = params.dbLastMessageTime.getTime();
  let bestMs = Number.isFinite(dbMs) ? dbMs : 0;

  if (!params.previewIsInternalNote && params.previewSentAt) {
    const previewMs = params.previewSentAt.getTime();
    if (Number.isFinite(previewMs) && previewMs > bestMs) {
      bestMs = previewMs;
    }
  }

  if (params.pendingTransferAtISO) {
    const transferMs = Date.parse(params.pendingTransferAtISO);
    if (Number.isFinite(transferMs) && transferMs > bestMs) {
      bestMs = transferMs;
    }
  }

  return bestMs > 0 ? new Date(bestMs).toISOString() : params.dbLastMessageTime.toISOString();
}

/**
 * Resolve o `unreadCount` efetivo exibido na lista de conversas com base no contador
 * persistido no banco e nas mensagens recentes (ordem cronológica crescente).
 *
 * Regras:
 * - Preserva `unreadCount` quando a última mensagem real for do cliente, quando for
 *   espelhamento Site→WhatsApp (`lcx-*` / `livechat` / `copiedFrom`) ou aviso de encaminhamento
 *   (`hconf-*`), ou quando houver apenas notas/logs de sistema na janela recente.
 * - Quando a última mensagem real for de um operador humano (`agent`) OU de um disparo/follow-up
 *   outbound comum do bot (`fu-ind-*`, templates de resgate sem resposta do cliente), zera para `0`
 *   — preservando o contador apenas se houver sussurro da supervisão ou recado espelhado posterior.
 */
export function resolveEffectiveConversationUnreadCount(
  dbUnreadCount: number | null | undefined,
  recentMessages?: readonly UnreadMessageLike[] | null,
): number {
  const safeDbUnread = Math.max(0, Math.floor(Number(dbUnreadCount) || 0));
  if (safeDbUnread === 0) return 0;
  if (!Array.isArray(recentMessages) || recentMessages.length === 0) {
    return safeDbUnread;
  }

  let lastRealIdx = -1;
  let lastRealMsg: UnreadMessageLike | null = null;

  for (let i = recentMessages.length - 1; i >= 0; i--) {
    const m = recentMessages[i];
    if (!m) continue;
    const text = (m.content ?? m.text ?? "").trim();
    const isSys = m.senderType === "system" || m.senderName === "Sistema" || m.author === "Sistema";
    if (m.isInternalNote || m.isWarning || isSys || isAutoDealContextNote(text)) {
      continue;
    }
    lastRealIdx = i;
    lastRealMsg = m;
    break;
  }

  if (lastRealIdx === -1 || !lastRealMsg) {
    return safeDbUnread;
  }

  const lastRealSenderType = lastRealMsg.senderType ?? null;
  if (
    lastRealSenderType !== "agent" &&
    (lastRealSenderType !== "bot" || isPendingHumanAttentionBotMessage(lastRealMsg))
  ) {
    return safeDbUnread;
  }

  for (let i = lastRealIdx + 1; i < recentMessages.length; i++) {
    if (isAttentionNoteMessage(recentMessages[i])) {
      return safeDbUnread;
    }
  }

  return 0;
}
