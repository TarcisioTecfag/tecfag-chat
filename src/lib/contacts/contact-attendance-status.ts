import { getAiPersona } from "../ai-persona";
import {
  CONVERSATION_CHANNELS,
  conversationReadRules,
  resolveEffectiveConversationChannel,
  type ConversationPrincipal,
} from "../access-control/conversation-policy";

export type ContactAttendanceTone =
  "operator" | "awaiting_approval" | "automation" | "queue" | "unassigned";

export type ContactAttendanceStatus =
  "operator" | "awaiting_sdr_approval" | "automation" | "queue" | "unassigned";

export interface ContactAttendanceDisplay {
  status: ContactAttendanceStatus;
  tone: ContactAttendanceTone;
  label: string;
  mobileLabel: string;
  tooltip: string | null;
}

export interface ContactConversationForbiddenPayload {
  code:
    | "WALLET_FORBIDDEN"
    | "DEDICATED_CONNECTION_FORBIDDEN"
    | "CHANNEL_ACCESS_FORBIDDEN"
    | "AWAITING_SDR_APPROVAL"
    | "IN_AUTOMATION_FORBIDDEN"
    | "ASSIGNED_TO_OTHER_OPERATOR"
    | "QUEUE_ACCESS_FORBIDDEN"
    | "CLOSED_HISTORY_FORBIDDEN"
    | "FORBIDDEN";
  error: string;
}

function getPersonaWithArticle(tenantId?: string | null) {
  const persona = getAiPersona(tenantId || "");
  const article = persona.gender === "female" ? "a" : "o";
  return { name: persona.name, article };
}

function normalizeLabelForComparison(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isNonHumanResponsiblePlaceholder(value: string, aiName: string): boolean {
  const normalized = normalizeLabelForComparison(value);
  if (!normalized) return true;
  const aiLower = normalizeLabelForComparison(aiName);
  return (
    normalized === "na fila" ||
    normalized === "na fila de espera" ||
    normalized === "na fila do chat" ||
    normalized === "sem responsavel" ||
    normalized === "sem consultor" ||
    normalized === "finalizado" ||
    normalized === "automacao" ||
    normalized === "fagner ia" ||
    normalized === "valentina ia" ||
    (aiLower.length > 0 && (normalized === aiLower || normalized === `${aiLower} ia`))
  );
}

/**
 * Resolve como o status/responsável do contato deve ser exibido na Base de Clientes,
 * diferenciando explicitamente:
 * 1. Aguardando aprovação SDR (triagem concluída pela IA, parada esperando SDR liberar)
 * 2. Em atendimento na automação com a IA do tenant (Fagner / Valentina)
 * 3. Na Fila do Chat (conversa aberta em queueState='fila' aguardando captura sem operador)
 * 4. Operador humano atribuído (conversa ativa, carteira fixa ou último responsável humano)
 * 5. Sem responsável (cadastro/RD/CRM sem chat ativo, carteira limpa ou atendimento finalizado sem dono)
 */
export function resolveContactAttendanceDisplay(params: {
  tenantId?: string | null;
  operatorId?: string | null;
  operatorName?: string | null;
  walletOperatorName?: string | null;
  responsibleName?: string | null;
  latestQueueState?: string | null;
  latestTriageState?: string | null;
  latestTriageLabel?: string | null;
  latestTriageTargetFunnel?: string | null;
}): ContactAttendanceDisplay {
  const {
    tenantId,
    operatorId,
    operatorName,
    walletOperatorName,
    responsibleName,
    latestQueueState,
    latestTriageState,
    latestTriageLabel,
    latestTriageTargetFunnel,
  } = params;

  const { name: aiName, article } = getPersonaWithArticle(tenantId);
  const trimmedTargetFunnel =
    typeof latestTriageTargetFunnel === "string" && latestTriageTargetFunnel.trim()
      ? latestTriageTargetFunnel.trim()
      : null;

  // Conversa ativa na automação sem operador humano atribuído prevalece sobre
  // `contacts.responsibleName` (cujo default no banco é "Na Fila").
  if (latestQueueState === "automacao" && !operatorId) {
    if (latestTriageState === "awaiting_approval") {
      const funnelSuffix = trimmedTargetFunnel ? ` (destino: ${trimmedTargetFunnel})` : "";
      return {
        status: "awaiting_sdr_approval",
        tone: "awaiting_approval",
        label: "Aguardando aprovação SDR",
        mobileLabel: "Aguardando aprovação SDR",
        tooltip: `Triagem concluída por ${aiName}. Parado aguardando aprovação do SDR${funnelSuffix} para encaminhamento.`,
      };
    }

    const extraLabel =
      typeof latestTriageLabel === "string" &&
      latestTriageLabel.trim() &&
      latestTriageLabel.trim().toLowerCase() !== "em triagem"
        ? ` (${latestTriageLabel.trim()})`
        : "";

    return {
      status: "automation",
      tone: "automation",
      label: `Automação (${aiName})`,
      mobileLabel: `Automação (${aiName})`,
      tooltip: `Atendimento na automação com ${article} ${aiName} IA${extraLabel}.`,
    };
  }

  // Conversa realmente aberta na fila de espera do chat aguardando captura por um operador.
  if (latestQueueState === "fila" && !operatorId) {
    return {
      status: "queue",
      tone: "queue",
      label: "Na Fila do Chat",
      mobileLabel: "Na Fila do Chat",
      tooltip: "Conversa aberta na fila de espera do chat aguardando captura por um operador.",
    };
  }

  const trimmedOperatorName =
    typeof operatorName === "string" && operatorName.trim() ? operatorName.trim() : null;
  const trimmedWalletOperatorName =
    typeof walletOperatorName === "string" && walletOperatorName.trim()
      ? walletOperatorName.trim()
      : null;
  const normalizedResp =
    typeof responsibleName === "string" && responsibleName.trim() ? responsibleName.trim() : null;
  const humanResponsibleName =
    normalizedResp && !isNonHumanResponsiblePlaceholder(normalizedResp, aiName)
      ? normalizedResp
      : null;

  const resolvedOperatorName =
    trimmedOperatorName || trimmedWalletOperatorName || humanResponsibleName;

  if (resolvedOperatorName) {
    const isWalletOnlyClosed =
      !trimmedOperatorName &&
      Boolean(trimmedWalletOperatorName) &&
      latestQueueState === "finalizados";
    return {
      status: "operator",
      tone: "operator",
      label: resolvedOperatorName,
      mobileLabel: resolvedOperatorName,
      tooltip: isWalletOnlyClosed
        ? `Carteira fixa de ${resolvedOperatorName} (último atendimento finalizado).`
        : null,
    };
  }

  return {
    status: "unassigned",
    tone: "unassigned",
    label: "Sem responsável",
    mobileLabel: "Sem responsável",
    tooltip:
      latestQueueState === "finalizados"
        ? "Contato sem responsável atribuído. Último atendimento já foi finalizado."
        : "Contato sem responsável atribuído e sem conversa ativa na fila do chat.",
  };
}

/**
 * Monta mensagem 403 clara e acionável quando o operador tenta abrir uma conversa
 * existente via Base de Clientes / CRM sem permissão de leitura sobre o estado atual.
 */
export function buildContactConversationForbiddenError(params: {
  tenantId: string;
  session: ConversationPrincipal;
  targetConv: {
    id: string;
    queueState: string | null;
    operatorId: string | null;
    whatsappConnectionId?: string | null;
    mainChannel?: string | null;
  };
  preferredConnectionId?: string | null;
  triageState?: string | null;
  targetFunnel?: string | null;
}): ContactConversationForbiddenPayload {
  const { tenantId, session, targetConv, preferredConnectionId, triageState, targetFunnel } =
    params;

  const rules = conversationReadRules(session);
  const effectiveChannel = resolveEffectiveConversationChannel({
    id: targetConv.id,
    whatsappConnectionId: targetConv.whatsappConnectionId ?? null,
    mainChannel: targetConv.mainChannel ?? "whatsapp",
  });

  if (
    preferredConnectionId &&
    (targetConv.whatsappConnectionId ?? null) !== preferredConnectionId
  ) {
    return {
      code: "DEDICATED_CONNECTION_FORBIDDEN",
      error: "Este atendimento pertence a outro número de WhatsApp fora da sua conexão dedicada.",
    };
  }

  if (!rules.channels.includes(effectiveChannel as (typeof CONVERSATION_CHANNELS)[number])) {
    return {
      code: "CHANNEL_ACCESS_FORBIDDEN",
      error: "Seu grupo não tem permissão para acessar atendimentos deste canal.",
    };
  }

  const { name: aiName, article } = getPersonaWithArticle(tenantId);
  const trimmedFunnel =
    typeof targetFunnel === "string" && targetFunnel.trim() ? targetFunnel.trim() : null;

  if (targetConv.queueState === "automacao" && !targetConv.operatorId) {
    if (triageState === "awaiting_approval") {
      const funnelSuffix = trimmedFunnel ? ` (destino: ${trimmedFunnel})` : "";
      return {
        code: "AWAITING_SDR_APPROVAL",
        error: `Este cliente concluiu a triagem com ${article} ${aiName} e está aguardando aprovação do SDR${funnelSuffix} para ser encaminhado. Solicite a liberação à equipe de SDR.`,
      };
    }

    return {
      code: "IN_AUTOMATION_FORBIDDEN",
      error: `Este cliente está em atendimento na automação com ${article} ${aiName} IA e seu grupo não tem permissão para puxar conversas da automação.`,
    };
  }

  if (
    targetConv.queueState === "meus" &&
    targetConv.operatorId &&
    targetConv.operatorId !== session.operator.id
  ) {
    return {
      code: "ASSIGNED_TO_OTHER_OPERATOR",
      error:
        "Este cliente já está em atendimento com outro operador e seu grupo não tem permissão para abrir atendimentos de terceiros.",
    };
  }

  if (targetConv.queueState === "fila") {
    return {
      code: "QUEUE_ACCESS_FORBIDDEN",
      error:
        "Este cliente está na fila de espera e seu grupo não tem permissão para abrir ou puxar conversas sem responsável.",
    };
  }

  if (targetConv.queueState === "finalizados") {
    return {
      code: "CLOSED_HISTORY_FORBIDDEN",
      error:
        "O último atendimento deste cliente está finalizado e seu grupo não tem permissão para visualizar esse histórico.",
    };
  }

  return {
    code: "FORBIDDEN",
    error: "Permissão insuficiente.",
  };
}
