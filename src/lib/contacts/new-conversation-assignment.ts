import {
  canReadConversation,
  type ConversationPrincipal,
} from "../access-control/conversation-policy";

export type NewConversationOrigin =
  "contact_create" | "contact_conversation_start" | "deal_conversation_ensure";

export interface ResolveNewConversationAssignmentParams {
  session: ConversationPrincipal;
  /** Canal principal do contato/conversa nova (padrão: "whatsapp"). */
  mainChannel?: string | null;
  /** ID da conexão Baileys dedicada quando o operador opera em roteamento exclusivo. */
  preferredConnectionId?: string | null;
  /** True quando o tenant usa provedor com captura explícita para conversas pré-existentes (ex.: Meta). */
  requiresExplicitCapture: boolean;
  /** Fluxo que está criando a nova conversa do zero. */
  origin: NewConversationOrigin;
  /** Valor explícito de `autoCapture` quando informado pelo chamador. */
  explicitAutoCapture?: boolean;
}

export interface NewConversationAssignmentDecision {
  assignToCreator: boolean;
  operatorId: string | null;
  queueState: "meus" | "fila";
  canReadOwnMine: boolean;
  canReadUnassignedQueue: boolean;
}

/**
 * Decide a atribuição inicial apenas ao CRIAR uma conversa NOVA do zero
 * (nunca ao abrir uma conversa pré-existente, onde `requiresExplicitCapture` continua protegendo
 * atendimentos de terceiros, fila de triagem, automação/IA e históricos finalizados).
 *
 * Motivação: em tenants Meta (`requiresExplicitCapture = true`), criar um novo contato ou
 * iniciar a 1ª conversa de um contato sem histórico jogava o registro em `queueState = "fila"`
 * com `operatorId = null`. Operadores com `restrictToOwnChats = true` (ex.: grupo Vendedor)
 * não possuem acesso operacional à fila sem dono e ficavam trancados em modo Somente Leitura
 * no próprio contato que acabaram de cadastrar.
 */
export function resolveNewConversationAssignment(
  params: ResolveNewConversationAssignmentParams,
): NewConversationAssignmentDecision {
  const {
    session,
    preferredConnectionId = null,
    requiresExplicitCapture,
    origin,
    explicitAutoCapture,
  } = params;

  const effectiveMainChannel =
    !params.mainChannel || params.mainChannel === "livechat" ? "whatsapp" : params.mainChannel;

  const canCapture = session.permissions?.chat?.canCaptureChat === true;
  const hasDedicatedConnection = Boolean(preferredConnectionId);

  const canReadOwnMine = canReadConversation(session, {
    id: "conv-new",
    tenantId: session.tenantId,
    operatorId: session.operator.id,
    queueState: "meus",
    mainChannel: effectiveMainChannel,
    whatsappConnectionId: preferredConnectionId,
    connectionOwnerOperatorId: hasDedicatedConnection ? session.operator.id : null,
  });

  const canReadUnassignedQueue = canReadConversation(session, {
    id: "conv-new",
    tenantId: session.tenantId,
    operatorId: null,
    queueState: "fila",
    mainChannel: effectiveMainChannel,
    whatsappConnectionId: preferredConnectionId,
    connectionOwnerOperatorId: hasDedicatedConnection ? session.operator.id : null,
  });

  let assignToCreator = false;

  if (hasDedicatedConnection) {
    assignToCreator = true;
  } else if (origin === "contact_create") {
    assignToCreator = !requiresExplicitCapture || (canCapture && canReadOwnMine);
  } else if (origin === "contact_conversation_start") {
    assignToCreator = canCapture && canReadOwnMine;
  } else {
    // deal_conversation_ensure (POST /api/crm/deals/:dealId/conversations, !targetConv):
    // Respeita `autoCapture: false` explícito quando o operador tem acesso operacional à fila
    // (ex.: Admin/SDR abrindo card legado); atribui direto em "meus" quando o operador não pode
    // operar a fila sem dono (ex.: Vendedor com restrictToOwnChats=true) ou quando autoCapture !== false.
    if (explicitAutoCapture === false) {
      assignToCreator = canCapture && canReadOwnMine && !canReadUnassignedQueue;
    } else {
      assignToCreator = canCapture && canReadOwnMine;
    }
  }

  return {
    assignToCreator,
    operatorId: assignToCreator ? session.operator.id : null,
    queueState: assignToCreator ? "meus" : "fila",
    canReadOwnMine,
    canReadUnassignedQueue,
  };
}
