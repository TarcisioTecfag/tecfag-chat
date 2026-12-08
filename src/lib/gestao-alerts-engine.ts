/**
 * Motor puro de avaliação da Central de Alertas (`/api/gestao/alerts`).
 *
 * Regras centrais garantidas:
 * 1. Isolamento de ciclo: respeita `lastFinalizedAt` (último encerramento em `finalizados`),
 *    nunca somando espera nem auditorias de ciclos anteriores.
 * 2. Sem alertas desatualizados: se o operador já respondeu validamente por último,
 *    a ÚNICA exceção que gera alerta é uma Falha de Entrega ainda não resolvida
 *    (nenhuma mensagem bem-sucedida posterior).
 * 3. Apontamento estrito do cliente: em todos os alertas de espera/SLA/fila/atrito,
 *    `displayMsg` é SEMPRE uma mensagem `senderType === "client"` (nunca do operador/bot).
 * 4. Supressão inteligente auditável: integra `conversation_alert_assessments`
 *    (Vertex AI + override manual) com invalidação automática por `lastClientMessageId`.
 */

import type {
  AlertCategoryTag,
  AlertDismissalInfo,
  AlertPrimaryType,
  LiveDealSummary,
  LiveMessage,
} from "./monitor-mock-data";
import {
  isAssessmentSuppressingAlert,
  shouldEvaluateConversationAlertIntent,
  type AlertAssessmentRecord,
} from "./alert-intent-classifier";

export const CONFLICT_KEYWORDS = [
  "horrivel",
  "horrível",
  "pessimo",
  "péssimo",
  "atendimento ruim",
  "atendimento horrivel",
  "atendimento horrível",
  "descaso",
  "absurdo",
  "palhaçada",
  "palhacada",
  "cancelar",
  "cancelamento",
  "devolver",
  "devolução",
  "devolucao",
  "estorno",
  "reembolso",
  "procon",
  "reclame aqui",
  "advogado",
  "processo judicial",
  "vou processar",
  "atraso",
  "atrasado",
  "não entregou",
  "nao entregou",
  "máquina parada",
  "maquina parada",
  "produção parada",
  "producao parada",
  "veio com defeito",
  "veio errado",
  "ninguém responde",
  "ninguem responde",
  "ninguém atende",
  "ninguem atende",
  "falta de respeito",
  "insatisfeito",
  "insatisfeita",
  "desistir da compra",
];

const DELIVERY_FAILURE_WINDOW_MS = 48 * 60 * 60 * 1000;
const AUDIT_SENTIMENT_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const META_WINDOW_MS = 24 * 60 * 60 * 1000;

export function detectConflictKeyword(text: string | null | undefined): string | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  for (const kw of CONFLICT_KEYWORDS) {
    if (lower.includes(kw)) {
      return kw;
    }
  }
  return null;
}

export function parseAlertMediaContent(
  content: string | null | undefined,
  transcription?: string | null,
): {
  preview: string;
  mediaType: string | null;
  mediaId: string | null;
} {
  const raw = (content || "").trim();
  if (!raw) {
    return { preview: "Aguardando retorno do atendimento...", mediaType: null, mediaId: null };
  }

  const match = raw.match(
    /^\[MEDIA:(image|video|audio|document|sticker|contact|location)\]([^\n]*)(?:\n([\s\S]*))?$/i,
  );
  if (!match) {
    return { preview: raw, mediaType: null, mediaId: null };
  }

  const mediaType = match[1].toLowerCase();
  const mediaId = (match[2] || "").trim() || null;
  const caption = (match[3] || "").trim();

  if (mediaType === "audio") {
    const cleanTranscript = (transcription || "").trim();
    if (cleanTranscript) {
      return {
        preview: `🎤 Áudio: "${cleanTranscript}"`,
        mediaType: "audio",
        mediaId,
      };
    }
    return {
      preview: caption ? `🎤 Áudio · ${caption}` : "🎤 Mensagem de áudio enviada pelo cliente",
      mediaType: "audio",
      mediaId,
    };
  }

  const labelMap: Record<string, string> = {
    image: "📷 Imagem",
    video: "🎥 Vídeo",
    document: "📄 Documento",
    sticker: "🏷️ Figurinha",
    contact: "👤 Contato compartilhado",
    location: "📍 Localização compartilhada",
  };
  const baseLabel = labelMap[mediaType] || "📎 Anexo";
  return {
    preview: caption ? `${baseLabel}: ${caption}` : `${baseLabel} enviado na conversa`,
    mediaType,
    mediaId,
  };
}

function parseSentAtMs(sentAt: string | Date | null | undefined): number {
  if (!sentAt) return NaN;
  const ms = sentAt instanceof Date ? sentAt.getTime() : Date.parse(sentAt);
  return Number.isNaN(ms) ? NaN : ms;
}

export interface EvaluateConversationAlertInput {
  nowMs: number;
  conversation: {
    id: string;
    queueState: string;
    operatorId: string | null;
    lastMessageTime: Date | string;
    createdAt: Date | string;
  };
  /** Mensagens reais (isInternalNote=false, senderType!='system'), ordenadas cronologicamente (sentAt ASC, id ASC). */
  realMessages: LiveMessage[];
  /** Timestamp do último evento de finalização ("Atendimento encerrado / Finalizados") desta conversa. */
  lastFinalizedAt?: Date | null;
  openLog?: {
    id: string;
    clientMessageAt: Date;
    overdueThresholdSeconds: number;
  } | null;
  latestAudit?: {
    clientSentiment: string | null;
    hadRudeLanguage: boolean;
    auditedAt: Date | null;
  } | null;
  tasksInfo: {
    openCount: number;
    overdueCount: number;
    nextTitle: string | null;
  };
  activeDeal: LiveDealSummary | null;
  assessment?: AlertAssessmentRecord | null;
}

export interface ConversationAlertEvaluation {
  status: "active" | "dismissed" | "none";
  shouldAutoCloseStaleSlaLog: boolean;
  staleLogAgentMsg?: { id: string; sentAt: Date } | null;
  needsAiClassification: boolean;
  cycleRealMessages: LiveMessage[];
  isUnanswered: boolean;
  waitingSeconds: number;
  waitingMinutes: number;
  clientWaitStartIso: string | null;
  isOverdue: boolean;
  isCritical: boolean;
  alertType: AlertPrimaryType;
  alertTags: AlertCategoryTag[];
  conflictTriggerText: string | null;
  clientSentiment: string | null;
  referenceClientMsg: LiveMessage | null;
  displayMsg: LiveMessage | null;
  lastFailedMsg: LiveMessage | null;
  failedMessagesCount: number;
  metaWindowOpen: boolean;
  metaWindowRemainingMinutes: number | null;
  dismissal: AlertDismissalInfo | null;
}

export function evaluateConversationAlert(
  input: EvaluateConversationAlertInput,
): ConversationAlertEvaluation {
  const {
    nowMs,
    conversation: conv,
    realMessages,
    lastFinalizedAt = null,
    openLog = null,
    latestAudit = null,
    tasksInfo,
    activeDeal,
    assessment = null,
  } = input;

  const finalizedMs =
    lastFinalizedAt && !Number.isNaN(lastFinalizedAt.getTime()) ? lastFinalizedAt.getTime() : null;

  // 1. Isola exclusivamente as mensagens reais do ciclo atual (pós-última finalização)
  const cycleRealMessages =
    finalizedMs !== null
      ? realMessages.filter((m) => {
          const ms = parseSentAtMs(m.sentAt);
          return !Number.isNaN(ms) && ms > finalizedMs;
        })
      : realMessages;

  const validCycleMsgs = cycleRealMessages.filter((m) => m.status !== "failed");
  const lastValidMsg = validCycleMsgs[validCycleMsgs.length - 1] ?? null;

  // Auto-cura de log SLA órfão: se existe log aberto, mas o operador/bot já respondeu validamente por último
  const shouldAutoCloseStaleSlaLog = Boolean(
    openLog &&
    lastValidMsg &&
    (lastValidMsg.senderType === "agent" || lastValidMsg.senderType === "bot") &&
    lastValidMsg.sentAt,
  );
  const staleLogAgentMsg =
    shouldAutoCloseStaleSlaLog && lastValidMsg?.sentAt
      ? { id: lastValidMsg.id, sentAt: new Date(lastValidMsg.sentAt) }
      : null;

  const emptyResult = (
    override?: Partial<ConversationAlertEvaluation>,
  ): ConversationAlertEvaluation => ({
    status: "none",
    shouldAutoCloseStaleSlaLog,
    staleLogAgentMsg,
    needsAiClassification: false,
    cycleRealMessages,
    isUnanswered: false,
    waitingSeconds: 0,
    waitingMinutes: 0,
    clientWaitStartIso: null,
    isOverdue: false,
    isCritical: false,
    alertType: "sla",
    alertTags: [],
    conflictTriggerText: null,
    clientSentiment: null,
    referenceClientMsg: null,
    displayMsg: null,
    lastFailedMsg: null,
    failedMessagesCount: 0,
    metaWindowOpen: false,
    metaWindowRemainingMinutes: null,
    dismissal: null,
    ...override,
  });

  if (cycleRealMessages.length === 0) {
    return emptyResult();
  }

  // 2. Falhas de entrega NÃO RESOLVIDAS nas últimas 48h dentro do ciclo atual:
  // Só conta se NÃO houver nenhuma mensagem válida posterior (nem reenvio bem-sucedido do atendimento
  // nem nova interação do cliente após a falha).
  let lastFailedIdx = -1;
  let recentFailedCount = 0;
  for (let i = 0; i < cycleRealMessages.length; i++) {
    const m = cycleRealMessages[i];
    if (m.status !== "failed") continue;
    if (m.senderType !== "agent" && m.senderType !== "bot") continue;
    const mMs = parseSentAtMs(m.sentAt);
    if (Number.isNaN(mMs) || nowMs - mMs > DELIVERY_FAILURE_WINDOW_MS) continue;
    recentFailedCount += 1;
    lastFailedIdx = i;
  }

  let hasUnresolvedDeliveryFailure = false;
  let lastFailedMsg: LiveMessage | null = null;
  if (lastFailedIdx >= 0) {
    const hasSubsequentResolvedActivity = cycleRealMessages
      .slice(lastFailedIdx + 1)
      .some((m) => m.status !== "failed");
    if (!hasSubsequentResolvedActivity) {
      hasUnresolvedDeliveryFailure = true;
      lastFailedMsg = cycleRealMessages[lastFailedIdx];
    }
  }
  const failedMessagesCount = hasUnresolvedDeliveryFailure ? recentFailedCount : 0;

  // 3. Determina se o cliente está efetivamente aguardando resposta e qual mensagem do CLIENTE apontar
  const lastClientMsg =
    [...cycleRealMessages].reverse().find((m) => m.senderType === "client") ?? null;

  let isUnanswered = false;
  let referenceClientMsg: LiveMessage | null = null;
  let unansweredClientMsgs: LiveMessage[] = [];
  let waitingSeconds = 0;
  let waitingMinutes = 0;
  let clientWaitStartIso: string | null = null;

  const isInAutomation = conv.queueState === "automacao";
  const isUnassignedQueue = !conv.operatorId && conv.queueState === "fila";

  if (lastValidMsg && lastValidMsg.senderType === "client") {
    // Última mensagem real válida do ciclo atual é do CLIENTE
    isUnanswered = true;
    referenceClientMsg = lastValidMsg;
    let firstIdx = validCycleMsgs.length - 1;
    for (let i = validCycleMsgs.length - 2; i >= 0; i--) {
      if (validCycleMsgs[i].senderType === "client") {
        firstIdx = i;
      } else {
        break;
      }
    }
    unansweredClientMsgs = validCycleMsgs.slice(firstIdx);
    const firstUnanswered = validCycleMsgs[firstIdx];
    const startMs = parseSentAtMs(firstUnanswered.sentAt);
    if (!Number.isNaN(startMs)) {
      waitingSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));
      waitingMinutes = Math.floor(waitingSeconds / 60);
      clientWaitStartIso = new Date(startMs).toISOString();
    }
  } else if (isUnassignedQueue && lastClientMsg) {
    // Conversa na fila humana sem consultor (ex.: bot transferiu para fila após última fala do cliente):
    // só conta como aguardando se NENHUM operador humano ("agent") respondeu validamente após o cliente.
    const lastClientIdx = validCycleMsgs.lastIndexOf(lastClientMsg);
    const hasHumanReplyAfterClient =
      lastClientIdx >= 0 &&
      validCycleMsgs.slice(lastClientIdx + 1).some((m) => m.senderType === "agent");

    if (!hasHumanReplyAfterClient) {
      isUnanswered = true;
      referenceClientMsg = lastClientMsg;
      unansweredClientMsgs = [lastClientMsg];
      // Espera humana começa a partir da transferência do bot (se posterior) ou da fala do cliente
      const clientMs = parseSentAtMs(lastClientMsg.sentAt);
      const handoffMs = lastValidMsg ? parseSentAtMs(lastValidMsg.sentAt) : NaN;
      const refMs =
        !Number.isNaN(handoffMs) && !Number.isNaN(clientMs)
          ? Math.max(clientMs, handoffMs)
          : clientMs;
      if (!Number.isNaN(refMs)) {
        waitingSeconds = Math.max(0, Math.floor((nowMs - refMs) / 1000));
        waitingMinutes = Math.floor(waitingSeconds / 60);
        clientWaitStartIso = new Date(refMs).toISOString();
      }
    }
  }

  // 4. Janela de 24h da Meta (calculada sobre a última mensagem do cliente no ciclo)
  const lastClientAtMs = lastClientMsg ? parseSentAtMs(lastClientMsg.sentAt) : NaN;
  const elapsedSinceLastClientMs = !Number.isNaN(lastClientAtMs) ? nowMs - lastClientAtMs : null;
  const metaWindowOpen =
    elapsedSinceLastClientMs !== null &&
    elapsedSinceLastClientMs >= 0 &&
    elapsedSinceLastClientMs < META_WINDOW_MS;
  const metaWindowRemainingMinutes = metaWindowOpen
    ? Math.max(1, Math.floor((META_WINDOW_MS - (elapsedSinceLastClientMs as number)) / 60000))
    : null;

  // 5. REGRA ESTRITA (aprovada pelo usuário):
  // Se o operador JÁ respondeu por último (`!isUnanswered`), a ÚNICA exceção permitida é
  // Falha de Entrega ainda não resolvida (`hasUnresolvedDeliveryFailure`).
  if (!isUnanswered && !hasUnresolvedDeliveryFailure) {
    return emptyResult({
      metaWindowOpen,
      metaWindowRemainingMinutes,
    });
  }

  // 6. Detecção de Conflito / Atrito — SOMENTE enquanto o cliente aguarda resposta e NO CICLO ATUAL
  let conflictTriggerText: string | null = null;
  let effectiveAuditSentiment: string | null = null;
  let isConflictRisk = false;

  if (isUnanswered) {
    for (const cMsg of unansweredClientMsgs.slice(-4)) {
      const matchedKw =
        detectConflictKeyword(cMsg.content) || detectConflictKeyword(cMsg.mediaInterpretation);
      if (matchedKw) {
        conflictTriggerText = matchedKw;
        break;
      }
    }

    if (latestAudit) {
      const auditMs =
        latestAudit.auditedAt && !Number.isNaN(latestAudit.auditedAt.getTime())
          ? latestAudit.auditedAt.getTime()
          : null;
      const isAuditInCurrentCycle =
        auditMs !== null &&
        (finalizedMs === null || auditMs > finalizedMs) &&
        nowMs - auditMs <= AUDIT_SENTIMENT_MAX_AGE_MS;

      if (isAuditInCurrentCycle) {
        effectiveAuditSentiment =
          latestAudit.clientSentiment || (latestAudit.hadRudeLanguage ? "frustrado" : null);
      }
    }

    const hasNegativeAuditSentiment =
      effectiveAuditSentiment === "frustrado" ||
      effectiveAuditSentiment === "irritado" ||
      effectiveAuditSentiment === "insatisfeito";

    isConflictRisk = Boolean(conflictTriggerText) || hasNegativeAuditSentiment;
  }

  // 7. Classificação nas Categorias de Alerta
  const thresholdSeconds = openLog?.overdueThresholdSeconds || 900; // 15 min padrão
  const alertTags: AlertCategoryTag[] = [];

  if (isUnanswered && isUnassignedQueue && waitingMinutes >= 1) {
    alertTags.push("unassigned_queue");
  }

  if (isUnanswered && !isInAutomation) {
    if (waitingSeconds >= thresholdSeconds) {
      alertTags.push("sla_critical");
    } else if (waitingMinutes >= 5 || openLog) {
      alertTags.push("sla_warning");
    }
  }

  if (isUnanswered && isConflictRisk) {
    alertTags.push("conflict_risk");
  }

  if (
    isUnanswered &&
    metaWindowOpen &&
    metaWindowRemainingMinutes !== null &&
    metaWindowRemainingMinutes <= 180
  ) {
    alertTags.push("meta_window_expiring");
  }

  if (hasUnresolvedDeliveryFailure) {
    alertTags.push("delivery_failed");
  }

  if (isUnanswered && tasksInfo.overdueCount > 0) {
    alertTags.push("overdue_task");
  }

  // Espera recente (2-4 min) sem outra tag ainda entra como sla_warning (somente se cliente aguarda)
  if (alertTags.length === 0 && isUnanswered && !isInAutomation && waitingMinutes >= 2) {
    alertTags.push("sla_warning");
  }

  if (alertTags.length === 0) {
    return emptyResult({
      isUnanswered,
      waitingSeconds,
      waitingMinutes,
      clientWaitStartIso,
      metaWindowOpen,
      metaWindowRemainingMinutes,
      referenceClientMsg,
    });
  }

  // 8. Tipo primário por prioridade executiva
  let alertType: AlertPrimaryType = "sla";
  if (alertTags.includes("conflict_risk")) {
    alertType = "conflict";
  } else if (alertTags.includes("delivery_failed") && !isUnanswered) {
    alertType = "delivery_failure";
  } else if (alertTags.includes("unassigned_queue")) {
    alertType = "queue";
  } else if (alertTags.includes("sla_critical") || alertTags.includes("sla_warning")) {
    alertType = "sla";
  } else if (alertTags.includes("delivery_failed")) {
    alertType = "delivery_failure";
  } else if (alertTags.includes("meta_window_expiring")) {
    alertType = "meta_window";
  } else if (alertTags.includes("overdue_task")) {
    alertType = "overdue_task";
  }

  const isOverdue =
    isUnanswered &&
    (alertTags.includes("sla_critical") ||
      (isUnassignedQueue && waitingMinutes >= 10) ||
      alertTags.includes("conflict_risk"));

  const isCritical =
    isUnanswered &&
    (waitingSeconds >= thresholdSeconds * 2 ||
      (alertTags.includes("sla_critical") &&
        (alertTags.includes("conflict_risk") ||
          Boolean(activeDeal?.value && activeDeal.value >= 10000))) ||
      (isUnassignedQueue && waitingMinutes >= 15) ||
      alertTags.includes("conflict_risk"));

  // 9. Mensagem de exibição no card:
  // - Em alertas de cliente aguardando resposta: SEMPRE `referenceClientMsg` (estritamente do CLIENTE!)
  // - Em falha de entrega pura (sem cliente aguardando): `lastFailedMsg` (explicitamente marcada como falha de envio)
  const displayMsg =
    isUnanswered && referenceClientMsg
      ? referenceClientMsg
      : hasUnresolvedDeliveryFailure && lastFailedMsg
        ? lastFailedMsg
        : referenceClientMsg;

  // 10. Verificação de Supressão Inteligente (Vertex AI + Override Manual)
  const refClientId = referenceClientMsg?.id ?? null;
  const refClientMs = referenceClientMsg ? parseSentAtMs(referenceClientMsg.sentAt) : NaN;
  const hasPriorOutboundInCycle =
    !Number.isNaN(refClientMs) &&
    cycleRealMessages.some((m) => {
      if (m.senderType !== "agent" && m.senderType !== "bot") return false;
      if (m.status === "failed") return false;
      const ms = parseSentAtMs(m.sentAt);
      return !Number.isNaN(ms) && ms <= refClientMs;
    });

  const isSuppressed = isAssessmentSuppressingAlert(assessment, refClientId, {
    isConflictRisk,
    hasUnresolvedDeliveryFailure,
  });

  const hasCurrentAssessment = Boolean(
    assessment && refClientId && assessment.lastClientMessageId === refClientId,
  );

  const needsAiClassification =
    !isSuppressed &&
    !hasCurrentAssessment &&
    shouldEvaluateConversationAlertIntent({
      isUnanswered,
      waitingSeconds,
      isConflictRisk,
      hasUnresolvedDeliveryFailure,
      hasPriorOutboundInCycle,
      lastClientMessageId: refClientId,
    });

  const dismissal: AlertDismissalInfo | null =
    isSuppressed && assessment
      ? {
          source: assessment.manualOverride === "force_dismiss" ? "manual" : "ai",
          classification: assessment.classification,
          confidence: assessment.confidence,
          reason: assessment.reason,
          suggestedFollowUpAt: assessment.suggestedFollowupAt
            ? assessment.suggestedFollowupAt.toISOString()
            : null,
          assessedAt: assessment.assessedAt ? assessment.assessedAt.toISOString() : null,
          overrideByOperatorName: assessment.overrideByOperatorName ?? null,
        }
      : null;

  return {
    status: isSuppressed ? "dismissed" : "active",
    shouldAutoCloseStaleSlaLog,
    staleLogAgentMsg,
    needsAiClassification,
    cycleRealMessages,
    isUnanswered,
    waitingSeconds,
    waitingMinutes,
    clientWaitStartIso,
    isOverdue,
    isCritical,
    alertType,
    alertTags,
    conflictTriggerText,
    clientSentiment: effectiveAuditSentiment || (isConflictRisk ? "frustrado" : null),
    referenceClientMsg,
    displayMsg,
    lastFailedMsg,
    failedMessagesCount,
    metaWindowOpen,
    metaWindowRemainingMinutes,
    dismissal,
  };
}
