import type { ContactDealInput } from "@/lib/crm/contact-deal-input";
import { cachedDealContext, fetchDealContext, invalidateDealContextCache } from "@/lib/crm/conversation-deal-client";
import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from "react";
import QRCode from "qrcode";
import { toast } from "sonner";
import {
  Conversation,
  Channel,
  QueueType,
  Message,
  QuickResponse,
  OperatorTemplate,
} from "@/lib/mockData";
import { GroupPermissions, DEFAULT_ADMIN_PERMISSIONS, normalizeGroupPermissions } from "@/lib/rbac";
import { conversationReadRules, isConversationLookupReadOnly } from "@/lib/access-control/conversation-policy";
import {
  isPersonalPendingQueueEnabled,
  resolveConversationPendingQueueReason,
} from "@/lib/chat-pending-queue";
import { parseAppRoute, parseChatQueueFromSearch } from "@/lib/app-routes";
import { clearWhatsappConnectionsCache } from "./useWhatsappConnections";
import { getAiPersona } from "@/lib/ai-persona";
import { formatMetaErrorMessagePt } from "@/lib/whatsapp/meta-template-common";
import { sortAlphabeticallyByName } from "@/lib/operator-initial-navigation";
import { resolveTemplateVariables } from "@/lib/utils";
import {
  buildAgenticThoughtTrace,
  buildInitialLiveTraceForIntent,
  isCasualConversationQuery,
  type AgenticThoughtTraceData,
} from "@/lib/valentina/agentic-thought-trace";
import { buildOperatorCopilotWelcome } from "@/lib/valentina/sector-copilot-config";
import { normalizeCitedMessageMedia } from "@/lib/valentina/cited-media";
import {
  playNotificationSound,
  playNewLeadAlertSound,
  playSupervisorAttentionAlertSound,
} from "@/lib/sound-notifications";
import {
  enqueueIncomingLeadAlert,
  extractIncomingLeadAlertFromNotification,
  markLeadAlertDismissed,
  parseResolvedLeadAlertBroadcast,
  readDismissedLeadAlertIds,
  removeIncomingLeadAlert,
  RESOLVED_LEAD_ALERT_BROADCAST_KEY,
  shouldRecoverUnreadLeadAlert,
  type IncomingLeadAlert,
} from "@/lib/lead-alert-queue";
import {
  enqueueSupervisorAttentionAlert,
  extractRecoverableSupervisorAlertsFromConversations,
  extractSupervisorAttentionAlertFromEvent,
  markSupervisorAlertDismissed,
  normalizeSupervisorAttentionState,
  parseResolvedSupervisorAlertBroadcast,
  readDismissedSupervisorAlertIds,
  removeSupervisorAttentionAlert,
  RESOLVED_SUPERVISOR_ALERT_BROADCAST_KEY,
  type IncomingSupervisorAttentionAlert,
} from "@/lib/supervisor-attention-queue";
import {
  renderFormattedNotificationText,
  cleanPlainNotificationText,
} from "@/lib/format-notification-text";
import {
  MessageSquare,
  MessageCircle,
  ExternalLink,
  X,
  Clock,
  AlertTriangle,
  UserCheck,
  Users,
  ArrowRight,
  Bell,
  Megaphone,
  CheckCircle2,
  Briefcase,
} from "lucide-react";

export type MetaConfig = {
  businessAccountId: string;
  phoneNumberId: string;
  accessToken: string;
  webhookVerifyToken: string;
  status: "connected" | "disconnected" | "error";
};

export type BaileysConfig = {
  status: "disconnected" | "connecting" | "qr_ready" | "connected";
  pairedPhone: string;
  qrCodeUrl: string;
};

export type OperatorProfile = {
  name: string;
  email: string;
  avatar: string;
  status: "disponivel" | "pausa" | "desconectado";
};

export type AccessGroup = {
  revision?: string;
  id: string;
  name: string;
  allowedTenants: ("tecfag" | "valem")[];
  allowedChannels: ("whatsapp" | "instagram" | "messenger" | "livechat")[];
  // Administração do painel (legado)
  canCreateUser: boolean;
  canResetPassword: boolean;
  canEditProfile: boolean;
  // ── Permissões de Atendimento (RBAC legado) ──────────────────────────────
  canCaptureChat: boolean;   // Pode puxar chats da fila para si
  canTransferChat: boolean;  // Pode transferir chats para outro operador
  canFinishChat: boolean;    // Pode encerrar conversas
  canViewAllChats: boolean;  // Vê chats de todos os operadores (somente leitura)
  canOverrideChat: boolean;  // Pode assumir chat de outro operador sem transferência prévia
  // ── Matriz Granular de 10 Blocos ──────────────────────────────────────────
  permissions?: GroupPermissions;
  tenantId?: "tecfag" | "valem";
};

export type Operator = {
  id: string;
  name: string;
  email: string;
  avatar: string;
  status: "disponivel" | "pausa" | "desconectado";
  /** @deprecated NUNCA persista no localStorage nem envie ao servidor. Campo mantido para compatibilidade de tipo. */
  passwordHash?: string;
  groupId: string;
  tenantId?: "tecfag" | "valem";
  isOnline?: boolean;
  lastSeenAt?: string | null;
  usageSecondsToday?: number;
  mustChangePassword?: boolean;
  restrictGestaoToManagedSectors?: boolean;
  wizardCompletionPct?: number;
  wizardCompletedSteps?: number;
  wizardTotalSteps?: number;
  wizardStatus?: "not_started" | "in_progress" | "paused" | "completed";
  wizardCompletedAt?: string | null;
};

export type Sector = {
  id: string;
  name: string;
  operatorIds: string[];
  managerIds?: string[];
  pipelineIds?: string[];
  reportProfile?: "comercial" | "pos_venda" | "pecas" | "financeiro" | "geral";
  tenantId?: "tecfag" | "valem";
  copilotWelcomeMessage?: string | null;
  copilotSuggestions?: string[] | null;
};

type ChatContextType = {
  tenant: "tecfag" | "valem";
  setTenant: (tenant: "tecfag" | "valem") => void;
  availableTenants: ("tecfag" | "valem")[];
  activeQueue: QueueType;
  setActiveQueue: (queue: QueueType) => void;
  pendingQueueCount: number;
  refreshPendingQueueCount: () => Promise<void>;
  seenFeatureAnnouncements: Record<string, string>;
  ackFeatureAnnouncement: (key: string) => Promise<void>;
  selectedChatId: string | null;
  setSelectedChatId: (id: string | null) => void;
  hydratingChatId: string | null;
  openConversationInChat: (conversationId: string) => Promise<boolean>;
  conversations: Conversation[];
  chatListReady: boolean;
  activeChat: Conversation | null;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  channelFilter: Channel | "all";
  setChannelFilter: (filter: Channel | "all") => void;
  baileysConnectionFilter: string | null;
  setBaileysConnectionFilter: (connectionId: string | null) => void;
  activeView:
    | "chat"
    | "commercialHome"
    | "commercialManagement"
    | "commercialBi"
    | "crm"
    | "contacts"
    | "wallet"
    | "settings"
    | "groups"
    | "monitor"
    | "analytics"
    | "tasks"
    | "valentina"
    | "ligacoes";
  setActiveView: (
    view:
      | "chat"
      | "commercialHome"
      | "commercialManagement"
      | "commercialBi"
      | "crm"
      | "contacts"
      | "wallet"
      | "settings"
      | "groups"
      | "monitor"
      | "analytics"
      | "tasks"
      | "valentina"
      | "ligacoes",
  ) => void;
  rightSidebarOpen: boolean;
  setRightSidebarOpen: (open: boolean) => void;

  // Operator Profile State
  operatorProfile: OperatorProfile;
  updateOperatorProfile: (profile: Partial<OperatorProfile> & { password?: string }) => Promise<boolean>;
  isProfileModalOpen: boolean;
  setIsProfileModalOpen: (open: boolean) => void;
  mustChangePassword: boolean;
  completeMandatoryPasswordChange: (
    newPassword: string,
  ) => Promise<{ success: boolean; error?: string }>;

  // RBAC State & Operations
  operators: Operator[];
  refreshOperators: () => Promise<void>;
  completeOperatorWizard: (
    operatorId: string,
  ) => Promise<{ success: boolean; error?: string }>;
  toggleOperatorPasswordReset: (
    operatorId: string,
    enabled?: boolean,
  ) => Promise<{ success: boolean; mustChangePassword?: boolean; error?: string }>;
  accessGroups: AccessGroup[];
  sectors: Sector[];
  currentOperatorId: string;
  currentGroup: AccessGroup;
  sessionPermissions: GroupPermissions | null;
  sessionRole: string | null;
  isCommercialConsultant: boolean;
  commercialDivision: string | null;
  impersonateOperator: (id: string) => void;
  createOperator: (
    operator: Omit<Operator, "id" | "status" | "avatar">,
  ) => Promise<{ success: boolean; operator?: Operator; error?: string }>;
  updateOperator: (
    id: string,
    fields: Partial<Operator> & { password?: string },
  ) => Promise<{ success: boolean; error?: string }>;
  deleteOperator: (
    id: string,
    transferToOperatorId?: string,
  ) => Promise<{ success: boolean; stats?: any }>;
  resetOperatorPassword: (
    id: string,
    newPasswordHash: string,
  ) => Promise<{ success: boolean; error?: string }>;
  createAccessGroup: (group: Omit<AccessGroup, "id">) => void;
  updateAccessGroup: (id: string, fields: Partial<AccessGroup>) => Promise<boolean>;
  deleteAccessGroup: (id: string) => void;
  createSector: (name: string) => Promise<void>;
  updateSector: (id: string, fields: Partial<Sector>) => Promise<void>;
  deleteSector: (id: string) => Promise<void>;
  setOperatorSectors: (operatorId: string, sectorIds: string[]) => Promise<boolean>;
  setOperatorManagedSectors: (operatorId: string, sectorIds: string[]) => Promise<boolean>;
  refreshSectors: () => Promise<void>;

  // Quick Responses State & Operations
  quickResponses: QuickResponse[];
  createQuickResponse: (qr: Omit<QuickResponse, "id">) => void;
  updateQuickResponse: (id: string, fields: Partial<QuickResponse>) => void;
  deleteQuickResponse: (id: string) => void;

  // Individual Templates State & Operations
  templates: OperatorTemplate[];
  createTemplate: (title: string, text: string) => Promise<void>;
  updateTemplate: (id: string, title: string, text: string) => Promise<void>;
  deleteTemplate: (id: string) => Promise<void>;

  // Actions
  sendMessage: (
    text: string,
    isInternalNote?: boolean,
    attachments?: File[],
    quotedMessage?: { id: string; sender: string; content: string } | null,
    metaTemplate?: { name: string; language: string; parameters: string[] },
    intent?: { id: string; conversationId: string; tenantId: string; expectedContextVersion?: number; noteScope?: "current" | "general" },
  ) => Promise<boolean>;
  dismissPendingMessage: (chatId: string, messageIdOrClientId: string) => void;
  captureChat: (id: string) => void;
  transferChat: (
    id: string,
    sectorName: string | null,
    targetOperatorId: string,
    dealSelection?: { dealId: string; expectedVersion: number },
    transferReason?: import("@/lib/crm/manual-transfer-reason").ManualTransferReasonPayload,
  ) => Promise<boolean>;
  finishChat: (id: string) => void;
  logSystemEvent: (chatId: string, eventText: string) => Promise<void>;
  updateTags: (id: string, tags: string[]) => void;
  updateClientInfo: (
    id: string,
    fields: Partial<Pick<Conversation, "name" | "phone" | "email">> & {
      accountId?: string | null;
      phones?: import("@/lib/contact-phone-types").ContactPhoneInput[];
      emails?: string[];
    },
  ) => Promise<void>;
  updateContactWallet: (
    contactId: string,
    walletOperatorId: string | null,
    targetOperatorId?: string | null,
    transferReason?: import("@/lib/crm/manual-transfer-reason").ManualTransferReasonPayload,
  ) => Promise<void>;
  createContact: (
    name: string,
    phone: string,
    email: string,
    accountId: string | null,
    channel: Channel,
    dealInput: ContactDealInput,
    customFields?: Record<string, unknown>,
    phones?: import("@/lib/contact-phone-types").ContactPhoneInput[],
    emails?: string[],
  ) => Promise<{
    contactId: string;
    conversationId: string;
    chatReady: boolean;
    queueState: QueueType;
  }>;
  refreshConversations: (conversationId?: string) => Promise<void>;
  syncConversationMessages: (conversationId: string, loadedMessages: Message[]) => void;
  loadConversationPage: (
    queue: QueueType,
    cursor?: { before: string; beforeId: string; beforeQueue: "active" | "finalizados" },
    connectionId?: string | null,
  ) => Promise<{
    nextCursor: { before: string; beforeId: string; beforeQueue: "active" | "finalizados" } | null;
  }>;
  markAsRead: (id: string) => void;
  markAsUnread: (id: string) => void;
  pinChat: (id: string) => void;
  toggleReaction: (conversationId: string, messageId: string, emoji: string) => Promise<void>;

  // Configurations
  activeProvider: "baileys" | "meta";
  setActiveProvider: React.Dispatch<React.SetStateAction<"baileys" | "meta">>;
  metaConfig: MetaConfig;
  setMetaConfig: React.Dispatch<React.SetStateAction<MetaConfig>>;
  baileysConfig: BaileysConfig;
  setBaileysConfig: React.Dispatch<React.SetStateAction<BaileysConfig>>;
  clientTypingStatus: Record<
    string,
    { status: "composing" | "recording"; timestamp: number } | null
  >;
  /** Status de entrega/leitura recebidos em tempo real (SSE), por id da mensagem. Prevalecem sobre o histórico carregado. */
  messageStatusOverrides: Record<string, { status: string; error?: string | null }>;
  /** Outro operador digitando na conversa (visível a quem acompanha o atendimento). */
  operatorTypingStatus: Record<
    string,
    { operatorId: string; operatorName: string; timestamp: number } | null
  >;
  isValentinaTyping: boolean;
  valentinaThoughtTrace: AgenticThoughtTraceData | null;
  valentinaResetAt: string | null;
  reloadValentinaHistory: (limit?: number) => Promise<void>;
  resetValentinaChat: () => Promise<void>;
  acknowledgeWhisper: (whisperId: string, note?: string) => Promise<boolean>;
  incomingLeadAlerts: IncomingLeadAlert[];
  dismissIncomingLeadAlert: (alertId: string, conversationId?: string | null) => void;
  openIncomingLeadAlert: (alert: IncomingLeadAlert) => Promise<void>;
  incomingSupervisorAlerts: IncomingSupervisorAttentionAlert[];
  dismissIncomingSupervisorAlert: (alertId: string, conversationId?: string | null) => void;
  openIncomingSupervisorAlert: (alert: IncomingSupervisorAttentionAlert) => Promise<void>;
  disconnectBaileys: () => void;
  connectBaileys: (forceNew?: boolean) => void;

  // Authentication
  isAuthenticated: boolean;
  isRestoringSession: boolean;
  login: (
    tenantOrEmail: "tecfag" | "valem" | string,
    emailOrPass: string,
    maybePass?: string,
    onError?: (errorMessage: string, status?: number) => void,
  ) => Promise<boolean>;
  logout: () => void;
};

const ChatContext = createContext<ChatContextType | undefined>(undefined);

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "";

function getIframeEmbedContext(): { embedded: boolean; embedOrigin: string | null } {
  if (typeof window === "undefined") {
    return { embedded: false, embedOrigin: null };
  }
  let embedded = false;
  try {
    embedded = window.self !== window.top;
  } catch {
    embedded = true;
  }
  if (!embedded) {
    return { embedded: false, embedOrigin: null };
  }

  let embedOrigin: string | null = null;
  try {
    const ancestors = (window.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
    if (ancestors && ancestors.length > 0) {
      const topOrigin = ancestors[ancestors.length - 1];
      if (typeof topOrigin === "string" && topOrigin.trim() && topOrigin !== "null") {
        embedOrigin = topOrigin.trim();
      }
    }
  } catch {}

  if (!embedOrigin) {
    try {
      if (document.referrer) {
        const refOrigin = new URL(document.referrer).origin;
        if (refOrigin && refOrigin !== window.location.origin) {
          embedOrigin = refOrigin;
        }
      }
    } catch {}
  }

  if (embedOrigin) {
    try {
      sessionStorage.setItem("chat_embed_origin", embedOrigin);
    } catch {}
  } else {
    try {
      const cached = sessionStorage.getItem("chat_embed_origin");
      if (cached && cached !== window.location.origin) {
        embedOrigin = cached;
      }
    } catch {}
  }

  return { embedded: true, embedOrigin };
}

export function getBrtTodayDateStr(dateObj: Date = new Date()): string {
  return dateObj.toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo",
  });
}

export function extractBrtMessageDateStr(msg: Message | null | undefined): string | null {
  if (!msg) return null;
  if (msg.date && /^\d{2}\/\d{2}\/\d{4}$/.test(msg.date)) return msg.date;
  if (msg.sentAtISO) {
    try {
      const d = new Date(msg.sentAtISO);
      if (!isNaN(d.getTime())) {
        return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
      }
    } catch {
      // ignore
    }
  }
  return msg.date || null;
}

export function getValentinaResetStorageKey(
  tenant: string | null | undefined,
  operatorId: string | null | undefined
): string {
  return `valentina_reset_at_${tenant || "default"}_${operatorId || "default"}`;
}

export function readStoredValentinaResetAt(
  tenant: string | null | undefined,
  operatorId: string | null | undefined
): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(getValentinaResetStorageKey(tenant, operatorId)) || null;
  } catch {
    return null;
  }
}

export function isValentinaMessageArchived(
  msg: Message | null | undefined,
  currentBrtDateStr: string = getBrtTodayDateStr(),
  resetAtISO?: string | null
): boolean {
  if (!msg || msg.id === "val_welcome") return false;
  if (msg.archivedByReset) return true;
  const mDate = extractBrtMessageDateStr(msg);
  if (mDate && mDate !== currentBrtDateStr) return true;
  if (resetAtISO && msg.sentAtISO) {
    const msgMs = new Date(msg.sentAtISO).getTime();
    const resetMs = new Date(resetAtISO).getTime();
    if (!isNaN(msgMs) && !isNaN(resetMs) && msgMs <= resetMs) {
      return true;
    }
  }
  return false;
}

type SectorWelcomeContext = {
  operatorId?: string | null;
  groupName?: string | null;
  role?: string | null;
  sectors?: Sector[];
};

function buildValentinaWelcomeMessage(
  tenant: string | null | undefined,
  operatorName: string | undefined,
  nowDateObj: Date = new Date(),
  firstTodayMsg?: Message,
  sectorContext?: SectorWelcomeContext
): Message {
  const aiPersona = getAiPersona(tenant || undefined);
  const todayDateStr = getBrtTodayDateStr(nowDateObj);
  const welcomeTimeStr =
    firstTodayMsg?.time ||
    nowDateObj.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "America/Sao_Paulo",
    });
  const welcomeIsoStr = firstTodayMsg?.sentAtISO || nowDateObj.toISOString();

  const resolved = buildOperatorCopilotWelcome({
    tenant,
    tenantId: tenant,
    operatorId: sectorContext?.operatorId,
    operatorName,
    operatorGroupName: sectorContext?.groupName,
    operatorRole: sectorContext?.role,
    sectors: sectorContext?.sectors || [],
    nowDateObj,
    nowDate: nowDateObj,
  });

  return {
    id: "val_welcome",
    author: aiPersona.name,
    text:
      resolved.welcomeMessage ||
      resolved.text ||
      `Olá! Sou ${aiPersona.name}, seu copiloto. Como posso te ajudar agora?`,
    welcomeSuggestions: resolved.suggestions,
    welcomeSectorName: resolved.sectorName,
    time: welcomeTimeStr,
    date: todayDateStr,
    sentAtISO: welcomeIsoStr,
    side: "in",
    isInternalNote: false,
  };
}

function composeValentinaMessagesWithTodayWelcome(
  realMessages: Message[],
  tenant: string | null | undefined,
  operatorName: string | undefined,
  nowDateObj: Date = new Date(),
  resetAtISO?: string | null,
  sectorContext?: SectorWelcomeContext
): Message[] {
  const cleanReal = realMessages.filter((m) => m.id !== "val_welcome");
  const todayDateStr = getBrtTodayDateStr(nowDateObj);
  const olderMessages: Message[] = [];
  const todayMessages: Message[] = [];

  for (const msg of cleanReal) {
    if (isValentinaMessageArchived(msg, todayDateStr, resetAtISO)) {
      olderMessages.push(msg);
    } else {
      todayMessages.push(msg);
    }
  }

  const welcomeMsg = buildValentinaWelcomeMessage(
    tenant,
    operatorName,
    nowDateObj,
    todayMessages[0],
    sectorContext
  );

  return [...olderMessages, welcomeMsg, ...todayMessages];
}

function getMaxMessageTimestampMs(messages: Message[] | undefined): number {
  if (!messages || messages.length === 0) return 0;
  let maxMs = 0;
  for (const m of messages) {
    if (!m?.sentAtISO) continue;
    const ms = new Date(m.sentAtISO).getTime();
    if (!Number.isNaN(ms) && ms > maxMs) maxMs = ms;
  }
  return maxMs;
}

function buildMonotonicMessageTime(
  existingMessages: Message[] | undefined,
  preferredIso?: string | null,
): { sentAtISO: string; time: string; date: string } {
  const maxExistingMs = getMaxMessageTimestampMs(existingMessages);
  const preferredMs = preferredIso ? new Date(preferredIso).getTime() : NaN;
  const baseMs = !Number.isNaN(preferredMs) ? preferredMs : Date.now();
  const effectiveMs = !Number.isNaN(preferredMs)
    ? Math.max(preferredMs, maxExistingMs > 0 && maxExistingMs - preferredMs <= 120_000 ? maxExistingMs + 1 : preferredMs)
    : Math.max(baseMs, maxExistingMs + 1);
  const d = new Date(effectiveMs);
  return {
    sentAtISO: d.toISOString(),
    time: d.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "America/Sao_Paulo",
    }),
    date: d.toLocaleDateString("pt-BR", {
      timeZone: "America/Sao_Paulo",
    }),
  };
}

function mergeRecentMessages(current: Message[], incoming: Message[]): Message[] {
  if (!incoming.length) return current;
  const merged = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) {
    merged.set(message.id, { ...merged.get(message.id), ...message });
  }
  return Array.from(merged.values()).sort((a, b) => {
    if (!a.sentAtISO || !b.sentAtISO) return 0;
    return a.sentAtISO.localeCompare(b.sentAtISO) || a.id.localeCompare(b.id);
  });
}

// Atualiza dinamicamente o favicon da aba do navegador conforme o tenant ativo
export const updateFavicon = (currentTenant: string | null) => {
  if (typeof document === "undefined") return;
  const isValem = currentTenant === "valem";
  const isTecfag = currentTenant === "tecfag";
  const iconHref = isValem ? "/favicon.png" : isTecfag ? "/logo_tecfag.png" : "/logo_t_preto.png";
  const themeColor = isValem ? "#2dc4a0" : isTecfag ? "#df3d3d" : "#0a0a0a";

  const head = document.head || document.getElementsByTagName("head")[0];
  if (!head) return;

  // IMPORTANTE: Nunca usar removeChild() em <link rel="icon"> ou <meta>, pois o React 19 (HostHoistable, case 26)
  // mantém referência direta ao stateNode em <HeadContent /> e lança Uncaught TypeError (reading 'removeChild')
  // se parentNode ficar null durante re-renderizações de rota.
  const existingIcons = document.querySelectorAll<HTMLLinkElement>(
    "link[rel='icon'], link[rel='shortcut icon']"
  );
  if (existingIcons.length > 0) {
    existingIcons.forEach((el) => {
      if (el.getAttribute("href") !== iconHref) {
        el.href = iconHref;
      }
    });
  } else {
    const link = document.createElement("link");
    link.rel = "icon";
    link.type = "image/png";
    link.href = iconHref;
    head.appendChild(link);
  }

  const themeMeta = document.querySelector<HTMLMetaElement>("meta[name='theme-color']");
  if (themeMeta && themeMeta.getAttribute("content") !== themeColor) {
    themeMeta.setAttribute("content", themeColor);
  }

  // Garante que o ícone de atalho mobile (PWA / tela de início) permaneça com a logo oficial do app
  let appleLink = document.querySelector<HTMLLinkElement>("link[rel='apple-touch-icon']");
  if (!appleLink) {
    appleLink = document.createElement("link");
    appleLink.rel = "apple-touch-icon";
    appleLink.href = "/apple-touch-icon.png";
    head.appendChild(appleLink);
  }
};

// Atualiza dinamicamente o título do documento e o favicon sem fixar canal por tenant
export const updateDocumentTitle = (currentTenant: string | null, _provider?: "baileys" | "meta") => {
  if (typeof document === "undefined") return;
  const tName = currentTenant === "valem" ? "Valem Chat" : currentTenant === "tecfag" ? "Tecfag Chat" : "Tecfag Group";
  document.title = tName;
  updateFavicon(currentTenant);
};

export const ChatProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Provedor ativo de WhatsApp do tenant ('baileys' ou 'meta')
  const [activeProvider, setActiveProvider] = useState<"baileys" | "meta">("baileys");

  // Tenant ativo. Inicializado como null antes do login se não houver sessão salva no localStorage (regras do MVP)
  const [tenant, setTenantState] = useState<"tecfag" | "valem" | null>(() => {
    if (typeof window !== "undefined") {
      const savedTenant = localStorage.getItem("chat_tenant");
      if (savedTenant === "valem" || savedTenant === "tecfag") {
        return savedTenant;
      }
    }
    return null;
  });
  const [availableTenants, setAvailableTenants] = useState<("tecfag" | "valem")[]>([]);
  const switchingTenantRef = useRef(false);
  const [activeQueue, setActiveQueue] = useState<QueueType>(() => {
    if (typeof window !== "undefined") {
      const urlQueue = parseChatQueueFromSearch(window.location.search);
      if (urlQueue) return urlQueue as QueueType;
    }
    return "meus";
  });
  const [selectedChatId, setSelectedChatId] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      const parsed = parseAppRoute(window.location.pathname);
      if (parsed.viewId === "chat") {
        if (parsed.isAiAssistantChat) return "valentina";
        if (parsed.chatKey) return null;
        if (parseChatQueueFromSearch(window.location.search)) return null;
      }
      return localStorage.getItem("chat_selected_id");
    }
    return null;
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [hydratingChatId, setHydratingChatId] = useState<string | null>(null);
  const pendingOpenChatIdRef = useRef<string | null>(null);
  const hydratedAttemptsRef = useRef<Set<string>>(new Set());
  const [channelFilter, setChannelFilter] = useState<Channel | "all">("all");
  const [baileysConnectionFilter, setBaileysConnectionFilter] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<"chat" | "commercialHome" | "commercialManagement" | "commercialBi" | "crm" | "contacts" | "wallet" | "settings" | "groups" | "monitor" | "analytics" | "tasks" | "valentina" | "ligacoes">(() => {
    if (typeof window !== "undefined") {
      const parsed = parseAppRoute(window.location.pathname);
      if (parsed.viewId) return parsed.viewId;
      const savedView = localStorage.getItem("chat_active_view");
      if (savedView) return savedView as any;
    }
    return "chat";
  });

  const [rightSidebarOpen, setRightSidebarOpen] = useState(false);

  // Menu lateral direito de informações do cliente vem fechado por padrão em todas as conversas
  useEffect(() => {
    setRightSidebarOpen(false);
  }, [selectedChatId]);

  // Status de presença (digitando / gravando áudio) do cliente por conversa
  const [clientTypingStatus, setClientTypingStatus] = useState<Record<string, { status: "composing" | "recording"; timestamp: number } | null>>({});
  const [messageStatusOverrides, setMessageStatusOverrides] = useState<Record<string, { status: string; error?: string | null }>>({});
  const [operatorTypingStatus, setOperatorTypingStatus] = useState<Record<string, { operatorId: string; operatorName: string; timestamp: number } | null>>({});
  const [isValentinaTyping, setIsValentinaTyping] = useState(false);
  const [valentinaThoughtTrace, setValentinaThoughtTrace] = useState<AgenticThoughtTraceData | null>(null);
  const [incomingLeadAlerts, setIncomingLeadAlerts] = useState<IncomingLeadAlert[]>([]);
  const [incomingSupervisorAlerts, setIncomingSupervisorAlerts] = useState<
    IncomingSupervisorAttentionAlert[]
  >([]);
  const supervisorAlertRecoveryKeyRef = useRef<string>("");
  // Ref para controle de cancelamento e debounce natural de 8s da resposta do Fagner/Valentina
  // Cada nova mensagem reseta o timer de 8s e acumula os envios antes de iniciar a animação e o fetch
  const valentinaPendingRef = useRef<{ controller: AbortController; generation: number } | null>(null);
  const valentinaGenerationRef = useRef(0);
  const valentinaDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const valentinaQueuedInputsRef = useRef<
    Array<{
      tempUserMsgId: string;
      text: string;
      displayUserText: string;
      nowISO: string;
      firstAttachment: File | null;
    }>
  >([]);

  const [sectors, setSectors] = useState<Sector[]>([]);
  const [accessGroups, setAccessGroups] = useState<AccessGroup[]>([]);
  const [quickResponses, setQuickResponses] = useState<QuickResponse[]>([]);
  const [templates, setTemplates] = useState<OperatorTemplate[]>([]);

  // Inicializar lista de operadores do localStorage se disponível (sem forçar op-1 tecfag hardcoded)
  const [operators, setOperators] = useState<Operator[]>(() => {
    if (typeof window !== "undefined") {
      const savedOperators = localStorage.getItem("rbac_operators");
      if (savedOperators) {
        try {
          const parsed = JSON.parse(savedOperators);
          if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        } catch (e) {}
      }
    }
    return [];
  });

  // A identidade de escrita vem sempre da sessão do servidor, nunca do localStorage.
  const [currentOperatorId, setCurrentOperatorId] = useState("");
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [seenFeatureAnnouncements, setSeenFeatureAnnouncements] = useState<Record<string, string>>({});
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const pendingCountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sessionPermissions, setSessionPermissions] = useState<GroupPermissions | null>(null);
  const [sessionRole, setSessionRole] = useState<string | null>(null);
  const [isCommercialConsultant, setIsCommercialConsultant] = useState(false);
  const [commercialDivision, setCommercialDivision] = useState(null as string | null);

  // Refs to avoid stale closures in SSE event listener
  const selectedChatIdRef = useRef(selectedChatId);
  const currentOperatorIdRef = useRef(currentOperatorId);
  const sessionRoleRef = useRef(sessionRole);
  const sessionPermissionsRef = useRef(sessionPermissions);
  const tenantRef = useRef(tenant);
  const refreshAssignedChatRef = useRef<(conversationId: string) => Promise<void>>(async () => {});
  const conversationsRef = useRef<Conversation[]>([]);
  // Flag para evitar loop de troca de tenant: só sincroniza UMA vez por login
  const tenantSyncedRef = useRef(false);

  useEffect(() => {
    selectedChatIdRef.current = selectedChatId;
  }, [selectedChatId]);

  useEffect(() => {
    currentOperatorIdRef.current = currentOperatorId;
  }, [currentOperatorId]);

  // Isolamento estrito: ao trocar tenant ou operador, zera filas de pop-ups pendentes
  useEffect(() => {
    setIncomingLeadAlerts([]);
    setIncomingSupervisorAlerts([]);
    supervisorAlertRecoveryKeyRef.current = "";
  }, [tenant, currentOperatorId]);

  // Sincroniza fechamento de pop-ups (lead novo e atenção da supervisão) entre múltiplas abas abertas
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleStorage = (event: StorageEvent) => {
      if (!event.newValue) return;
      if (event.key === RESOLVED_LEAD_ALERT_BROADCAST_KEY) {
        const parsed = parseResolvedLeadAlertBroadcast(event.newValue);
        if (!parsed) return;
        if (
          parsed.tenantId !== tenantRef.current ||
          parsed.operatorId !== currentOperatorIdRef.current
        ) {
          return;
        }
        setIncomingLeadAlerts((prev) =>
          removeIncomingLeadAlert(prev, {
            id: parsed.alertId,
            conversationId: parsed.conversationId,
          }),
        );
        return;
      }
      if (event.key === RESOLVED_SUPERVISOR_ALERT_BROADCAST_KEY) {
        const parsed = parseResolvedSupervisorAlertBroadcast(event.newValue);
        if (!parsed) return;
        if (
          parsed.tenantId !== tenantRef.current ||
          parsed.operatorId !== currentOperatorIdRef.current
        ) {
          return;
        }
        setIncomingSupervisorAlerts((prev) =>
          removeSupervisorAttentionAlert(prev, {
            id: parsed.alertId,
            conversationId: parsed.conversationId,
          }),
        );
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  useEffect(() => {
    sessionRoleRef.current = sessionRole;
  }, [sessionRole]);

  useEffect(() => {
    sessionPermissionsRef.current = sessionPermissions;
  }, [sessionPermissions]);

  useEffect(() => {
    tenantRef.current = tenant;
  }, [tenant]);

  const activeViewRef = useRef(activeView);
  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  const isCurrentlyViewingConversation = useCallback((convId: string) => {
    if (typeof document !== "undefined" && document.hidden) return false;
    const isChatPanelOpen = activeViewRef.current === "chat" && selectedChatIdRef.current === convId;
    const miniChat = typeof window !== "undefined" ? (window as any).__miniChatState : null;
    const isMiniChatThreadOpen = Boolean(miniChat?.open && miniChat?.selectedChatId === convId);
    return isChatPanelOpen || isMiniChatThreadOpen;
  }, []);

  // Cookies são compartilhados entre abas; todas precisam acompanhar a troca real de sessão.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === "chat_tenant" && event.newValue !== tenantRef.current) {
        window.location.reload();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Sincroniza título e favicon do navegador com o tenant ativo
  useEffect(() => {
    if (tenant) {
      updateDocumentTitle(tenant, activeProvider);
    }
  }, [tenant, activeProvider]);

  const [isClient, setIsClient] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isRestoringSession, setIsRestoringSession] = useState(true);
  const [chatListReady, setChatListReady] = useState(false);

  // Restaurar dados da sessão do servidor após montagem no cliente
  useEffect(() => {
    setIsClient(true);
    if (typeof window !== "undefined") {
      // Captura e memoriza a origem do iframe logo na montagem inicial (útil p/ Firefox após reload)
      getIframeEmbedContext();

      try {
        const savedTenant = localStorage.getItem("chat_tenant");
        if (savedTenant === "valem" || savedTenant === "tecfag") {
          setTenantState(savedTenant as any);
        }
      } catch {}

      try {
        localStorage.removeItem("chat_active_queue");
      } catch {}
      const initialUrlQueue = parseChatQueueFromSearch(window.location.search);
      setActiveQueue((initialUrlQueue || "meus") as QueueType);

      const parsedUrlRoute = parseAppRoute(window.location.pathname);
      if (parsedUrlRoute.viewId) {
        setActiveView(parsedUrlRoute.viewId);
        if (parsedUrlRoute.viewId === "chat") {
          if (parsedUrlRoute.isAiAssistantChat) {
            setSelectedChatId("valentina");
          } else if (parsedUrlRoute.chatKey || initialUrlQueue) {
            setSelectedChatId(null);
          }
        }
      } else {
        try {
          const savedView = localStorage.getItem("chat_active_view");
          if (savedView) {
            setActiveView(savedView as any);
          }
        } catch {}
      }

      // Validar sessão ativa no servidor com cookie HttpOnly
      fetch(`${BACKEND_URL}/api/auth/session`, {
        credentials: "include",
      })
        .then((res) => {
          if (!res.ok) throw new Error("Sessão inválida ou não autenticado");
          return res.json();
        })
        .then((data) => {
          if (data && (data.authenticated || data.success) && data.operator) {
            setIsAuthenticated(true);
            setMustChangePassword(Boolean(data.operator.mustChangePassword));
            const activeTenant = data.tenantId || (data.operator.tenantId as "tecfag" | "valem") || null;
            if (activeTenant) {
              setTenantState(activeTenant);
              setAvailableTenants(Array.isArray(data.availableTenants) ? data.availableTenants : [activeTenant]);
            }
            if (data.channelConfig?.activeProvider) {
              setActiveProvider(data.channelConfig.activeProvider);
              updateDocumentTitle(activeTenant, data.channelConfig.activeProvider);
            } else if (activeTenant) {
              updateDocumentTitle(activeTenant, "baileys");
            }
            setCurrentOperatorId(data.operator.id);
            setSeenFeatureAnnouncements(
              data.operator.seenFeatureAnnouncements &&
                typeof data.operator.seenFeatureAnnouncements === "object"
                ? data.operator.seenFeatureAnnouncements
                : {},
            );
            setSessionPermissions(data.permissions || null);
            setSessionRole(data.operator.role || null);
            setIsCommercialConsultant(Boolean(data.isCommercialConsultant));
            setCommercialDivision(data.commercialDivision || null);
            const currentUrlRoute = parseAppRoute(window.location.pathname);
            if (currentUrlRoute.viewId) {
              setActiveView(currentUrlRoute.viewId);
            } else if (activeTenant === "tecfag" && !localStorage.getItem("chat_active_view") &&
              Boolean(data.isCommercialConsultant)) {
              setActiveView("commercialHome");
            }

            setOperators((prev) => {
              const exists = prev.some((o) => o.id === data.operator.id);
              return exists ? prev.map((o) => (o.id === data.operator.id ? data.operator : o)) : [data.operator, ...prev];
            });

          } else {
            setIsAuthenticated(false);
            setMustChangePassword(false);
            setSeenFeatureAnnouncements({});
            setPendingQueueCount(0);
            setSessionPermissions(null);
            setSessionRole(null);
            setIsCommercialConsultant(false);
            setCommercialDivision(null);
            localStorage.removeItem("chat_is_authenticated");
            localStorage.removeItem("rbac_operators");
          }
        })
        .catch(() => {
          setIsAuthenticated(false);
          setMustChangePassword(false);
          setSeenFeatureAnnouncements({});
          setPendingQueueCount(0);
          setSessionPermissions(null);
          setSessionRole(null);
          setIsCommercialConsultant(false);
          setCommercialDivision(null);
          localStorage.removeItem("chat_is_authenticated");
          localStorage.removeItem("rbac_operators");
        })
        .finally(() => setIsRestoringSession(false));
    }
  }, []);

  const refreshOperators = useCallback(async () => {
    if (typeof window === "undefined" || !isAuthenticated) return;
    try {
      const res = await fetch(`${BACKEND_URL}/api/operators`, {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        setOperators(data);
        const me = data.find((o: any) => o.id === currentOperatorIdRef.current);
        if (me && typeof me.mustChangePassword === "boolean") {
          setMustChangePassword(Boolean(me.mustChangePassword));
        }
        try {
          const safeOps = data.map(({ passwordHash: _ph, ...rest }: any) => rest);
          localStorage.setItem("rbac_operators", JSON.stringify(safeOps));
        } catch (e) {}
      }
    } catch (err) {
      console.error("Erro ao sincronizar operadores do banco:", err);
    }
  }, [isAuthenticated]);

  const refreshSectors = useCallback(async () => {
    if (typeof window === "undefined" || !isAuthenticated) return;
    try {
      const res = await fetch(`${BACKEND_URL}/api/sectors`, {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data)) {
        setSectors(data);
      }
    } catch (err) {
      console.error("Erro ao sincronizar setores do banco:", err);
    }
  }, [isAuthenticated]);

  // Sincronizar grupos, setores, respostas rápidas e operadores do banco de dados quando o tenant mudar.
  // O tenantId não é mais enviado na URL — o servidor usa a sessão autenticada como autoridade.
  useEffect(() => {
    if (typeof window !== "undefined" && isAuthenticated && tenant) {
      void refreshOperators();
      void refreshSectors();

      fetch(`${BACKEND_URL}/api/groups`, { credentials: "include" })
        .then((res) => res.json())
        .then((data) => {
          if (Array.isArray(data)) {
            setAccessGroups(data);
          }
        })
        .catch((err) => console.error("Erro ao sincronizar grupos do banco:", err));

      fetch(`${BACKEND_URL}/api/quick-responses`, { credentials: "include", cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (Array.isArray(data)) {
            setQuickResponses(data);
          }
        })
        .catch((err) => console.error("Erro ao sincronizar respostas rápidas do banco:", err));
    }
  }, [tenant, isAuthenticated, refreshOperators, refreshSectors]);

  // Sincronizar templates individuais do operador quando o tenant ou o operador ativo mudar.
  // tenantId e operatorId são resolvidos pelo servidor a partir da sessão autenticada.
  useEffect(() => {
    if (typeof window !== "undefined" && isAuthenticated && currentOperatorId) {
      fetch(`${BACKEND_URL}/api/templates`, { credentials: "include", cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (Array.isArray(data)) {
            setTemplates(data);
          }
        })
        .catch((err) => console.error("Erro ao sincronizar templates do banco:", err));
    }
  }, [tenant, currentOperatorId, isAuthenticated]);

  // SSE é imediato, mas pode perder eventos entre instâncias do servidor.
  // Reconcilia somente a atribuição, sem recarregar mensagens nem sobrescrever rascunhos.
  useEffect(() => {
    if (!isAuthenticated || !currentOperatorId) return;
    let disposed = false;
    let checkingOwnership = false;
    const reconcileOwnership = async () => {
      if (disposed || document.hidden || checkingOwnership) return;
      checkingOwnership = true;
      try {
        const response = await fetch(`${BACKEND_URL}/api/chats?ownership=1`, {
          credentials: "include",
          cache: "no-store",
        });
        if (response.status === 401) {
          setIsAuthenticated(false);
          setMustChangePassword(false);
          return;
        }
        if (!response.ok) return;
        const data = await response.json();
        if (data.operatorId !== currentOperatorIdRef.current) {
          window.location.reload();
          return;
        }
        setSessionRole(data.role || null);
        if (data.permissions) {
          setSessionPermissions((previous) =>
            JSON.stringify(previous) === JSON.stringify(data.permissions) ? previous : data.permissions
          );
        }
        // Check exactly the cached IDs in bounded batches; absence from a paginated snapshot is not revocation.
        const cachedIds = conversationsRef.current.filter((chat) => chat.id !== "valentina").map((chat) => chat.id);
        const removed = new Set<string>();
        for (let offset = 0; offset < cachedIds.length; offset += 100) {
          if (disposed) return;
          const batch = cachedIds.slice(offset, offset + 100);
          const check = await fetch(`${BACKEND_URL}/api/chats`, { method: "POST", credentials: "include", cache: "no-store",
            headers: { "Content-Type": "application/json" }, body: JSON.stringify({ checkAccessIds: batch }) });
          if (!check.ok) continue;
          const checked = await check.json();
          if (checked.operatorId !== currentOperatorIdRef.current || !Array.isArray(checked.visibleConversationIds)) continue;
          const visible = new Set(checked.visibleConversationIds);
          for (const id of batch) if (!visible.has(id)) removed.add(id);
        }
        if (disposed) return;
        if (removed.size) {
          setConversations((previous) => previous.filter((chat) => !removed.has(chat.id)));
          setSelectedChatId((previous) => previous && removed.has(previous) ? null : previous);
        }
        const byId = new Map<string, any>((data.ownership || []).map((item: any) => [item.id, item]));
        if (disposed) return;
        setConversations((previous) => {
          let changed = false;
          const next = previous.map((chat) => {
            const latest = byId.get(chat.id);
            if (!latest) return chat;
            const nextContactName =
              typeof latest.contactName === "string" && latest.contactName.trim()
                ? latest.contactName.trim()
                : chat.name;
            const nameChanged = nextContactName !== chat.name;
            if (
              !nameChanged &&
              chat.operatorId === latest.operatorId &&
              chat.queue === latest.queueState &&
              chat.version === latest.version
            ) {
              return chat;
            }
            changed = true;
            const nextInitials = nameChanged
              ? nextContactName
                  .split(/\s+/)
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((p: string) => p[0]?.toUpperCase() || "")
                  .join("") || chat.initials
              : chat.initials;
            return {
              ...chat,
              name: nextContactName,
              initials: nextInitials,
              operatorId: latest.operatorId,
              queue: latest.queueState,
              responsibleName: latest.responsibleName,
              sectorId: latest.sectorId,
              version: latest.version,
            };
          });
          return changed ? next : previous;
        });
        const knownById = new Map(conversationsRef.current.map((chat) => [chat.id, chat]));
        const newlyAssigned = (data.ownership || []).filter((item: any) => {
          if (item.queueState !== "meus" || item.operatorId !== currentOperatorIdRef.current) return false;
          const existing = knownById.get(item.id);
          if (!existing) return true;
          if (
            !existing.contactId ||
            existing.name === "Contato" ||
            (typeof item.contactName === "string" && item.contactName.trim() && existing.name !== item.contactName.trim())
          ) {
            return true;
          }
          return false;
        }).slice(0, 10);
        for (const item of newlyAssigned) {
          if (disposed) break;
          await refreshAssignedChatRef.current(item.id).catch((error) =>
            console.warn("Falha ao carregar atendimento transferido:", error)
          );
        }
      } catch (error) {
        console.warn("[Chat] Falha temporária ao reconciliar responsáveis:", error);
      } finally {
        checkingOwnership = false;
      }
    };
    void reconcileOwnership();
    const timer = window.setInterval(reconcileOwnership, 12000);
    const onFocus = () => void reconcileOwnership();
    const onVisibility = () => { if (!document.hidden) void reconcileOwnership(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isAuthenticated, currentOperatorId, tenant]);

  // Persistir alterações apenas após o cliente estar pronto.
  // passwordHash é explicitamente excluído — NUNCA deve ficar no localStorage.
  useEffect(() => {
    if (isClient && typeof window !== "undefined") {
      try {
        const safeOperators = operators.map(({ passwordHash: _ph, ...rest }) => rest);
        localStorage.setItem("rbac_operators", JSON.stringify(safeOperators));
      } catch (e) {
        console.error("Erro ao persistir rbac_operators no localStorage:", e);
      }
    }
  }, [operators, isClient]);

  useEffect(() => {
    setBaileysConnectionFilter(null);
  }, [tenant]);

  useEffect(() => {
    if (isClient && typeof window !== "undefined") {
      try {
        localStorage.setItem("chat_active_view", activeView);
      } catch (e) {
        console.error("Erro ao persistir chat_active_view no localStorage:", e);
      }
    }
  }, [activeView, isClient]);

  useEffect(() => {
    if (isClient && typeof window !== "undefined") {
      try {
        if (selectedChatId) {
          localStorage.setItem("chat_selected_id", selectedChatId);
        } else {
          localStorage.removeItem("chat_selected_id");
        }
      } catch (e) {
        console.error("Erro ao persistir chat_selected_id no localStorage:", e);
      }
    }
  }, [selectedChatId, isClient]);

  const defaultAdminGroup: AccessGroup = useMemo(() => ({
    id: "group-admin",
    name: "Administradores",
    allowedTenants: tenant ? [tenant] : [],
    allowedChannels: ["whatsapp", "instagram", "messenger", "livechat"],
    canCreateUser: true,
    canResetPassword: true,
    canEditProfile: true,
    canCaptureChat: true,
    canTransferChat: true,
    canFinishChat: true,
    canViewAllChats: true,
    canOverrideChat: true,
    permissions: DEFAULT_ADMIN_PERMISSIONS,
  }), [tenant]);

  const defaultOperator: Operator = {
    id: "op-1",
    name: "Operador",
    email: "",
    avatar: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=80&fit=crop",
    status: "disponivel",
    groupId: "group-admin",
  };

  const currentOperator = operators.find((op) => op.id === currentOperatorId)
    || (operators.length > 0 ? operators[0] : defaultOperator);

  const rawGroup = accessGroups.find((g) => g.id === currentOperator.groupId) || defaultAdminGroup;
  const currentGroup: AccessGroup = useMemo(() => ({
    ...rawGroup,
    permissions: normalizeGroupPermissions(rawGroup),
  }), [rawGroup]);

  const operatorProfile: OperatorProfile = {
    name: currentOperator.name,
    email: currentOperator.email,
    avatar: currentOperator.avatar,
    status: currentOperator.status,
  };

  const updateOperatorProfile = async (
    fields: Partial<OperatorProfile> & { password?: string },
  ): Promise<boolean> => {
    // Snapshot do estado antes da atualização otimista — necessário para rollback
    const previousOperators = operators;

    setOperators((prev) =>
      prev.map((op) =>
        op.id === currentOperatorId
          ? {
              ...op,
              name: fields.name ?? op.name,
              email: fields.email ?? op.email,
              avatar: fields.avatar ?? op.avatar,
              status: fields.status ?? op.status,
            }
          : op
      )
    );

    try {
      const cleanPassword =
        typeof fields.password === "string" &&
        fields.password.trim().length > 0 &&
        fields.password.trim() !== "********"
          ? fields.password.trim()
          : undefined;

      const res = await fetch(`${BACKEND_URL}/api/operators/profile`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: fields.name,
          email: fields.email,
          avatar: fields.avatar,
          status: fields.status,
          ...(cleanPassword ? { password: cleanPassword } : {}),
        }),
      });

      if (!res.ok) {
        // Reverter estado se o servidor rejeitar
        const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        console.error("[updateOperatorProfile] Servidor rejeitou a atualização:", errBody);
        setOperators(previousOperators);
        toast.error(`Erro ao salvar perfil: ${errBody.error || res.statusText}`);
        return false;
      }
      return true;
    } catch (err) {
      console.error("Erro ao sincronizar atualização de perfil de operador no DB:", err);
      setOperators(previousOperators);
      toast.error("Erro de conexão ao salvar perfil.");
      return false;
    }
  };

  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);

  // Impersonation
  const impersonateOperator = (id: string) => {
    if (id !== currentOperatorId) toast.error("Troque de conta para atuar como outro operador.");
  };

  // CRUD Operators
  const createOperator = async (
    opData: Omit<Operator, "id" | "status" | "avatar">,
  ): Promise<{ success: boolean; operator?: Operator; error?: string }> => {
    // Extrair passwordHash do opData — não deve entrar no estado React nem no localStorage
    const { passwordHash, ...opFields } = opData;

    const newOp: Operator = {
      ...opFields,
      id: `op-${Date.now()}`,
      status: "disponivel",
      avatar: `https://i.pravatar.cc/80?img=${Math.floor(Math.random() * 70)}`,
      tenantId: tenant ?? undefined,
    };

    try {
      // Envia ao servidor ANTES de atualizar o estado — padrão pessimista
      const res = await fetch(`${BACKEND_URL}/api/operators`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        // Envia 'password' em claro para o servidor fazer o hash; nunca envia passwordHash
        body: JSON.stringify({ ...newOp, password: passwordHash }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        console.error("[createOperator] Falha na API:", errBody);
        const errMsg = errBody.error || res.statusText;
        toast.error(`Erro ao criar operador: ${errMsg}`);
        return { success: false, error: errMsg };
      }

      const data = await res.json().catch(() => ({}));
      const savedOp: Operator = data?.operator
        ? {
            ...newOp,
            ...data.operator,
            avatar: data.operator.avatar || newOp.avatar,
            groupId: data.operator.groupId ?? newOp.groupId,
          }
        : newOp;

      setOperators((prev) => [...prev, savedOp]);
      return { success: true, operator: savedOp };
    } catch (err) {
      console.error("Erro ao criar operador no DB:", err);
      toast.error("Erro de conexão ao criar operador.");
      return { success: false, error: "Erro de conexão ao criar operador." };
    }
  };

  const updateOperator = async (
    id: string,
    fields: Partial<Operator> & { password?: string },
  ): Promise<{ success: boolean; error?: string }> => {
    const previousOperators = operators;
    const { passwordHash: _ph, password, ...safeFields } = fields;
    const cleanPassword =
      typeof password === "string" && password.trim().length > 0
        ? password.trim()
        : typeof _ph === "string" && _ph.trim().length > 0
          ? _ph.trim()
          : undefined;

    setOperators((prev) => {
      const updated = prev.map((op) => (op.id === id ? { ...op, ...safeFields } : op));
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem("rbac_operators", JSON.stringify(updated));
        } catch (e) {}
      }
      return updated;
    });

    const targetOp = operators.find((op) => op.id === id);
    const { passwordHash: _hash, ...safeTarget } = targetOp || ({ id } as Operator);

    try {
      const res = await fetch(`${BACKEND_URL}/api/operators`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...safeTarget,
          ...safeFields,
          id,
          ...(cleanPassword ? { password: cleanPassword } : {}),
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        const errMsg = errBody.error || res.statusText;
        console.error("[updateOperator] Erro ao atualizar operador:", errBody);
        setOperators(previousOperators);
        if (typeof window !== "undefined") {
          try {
            localStorage.setItem("rbac_operators", JSON.stringify(previousOperators));
          } catch (e) {}
        }
        toast.error(`Erro ao atualizar operador: ${errMsg}`);
        return { success: false, error: errMsg };
      }

      const data = await res.json().catch(() => ({}));
      if (data?.operator) {
        setOperators((prev) =>
          prev.map((op) =>
            op.id === id
              ? {
                  ...op,
                  ...data.operator,
                  avatar: data.operator.avatar || op.avatar,
                  groupId: data.operator.groupId ?? safeFields.groupId ?? op.groupId,
                }
              : op,
          ),
        );
      }
      return { success: true };
    } catch (err) {
      console.error("Erro ao atualizar operador no DB:", err);
      setOperators(previousOperators);
      toast.error("Erro de conexão ao atualizar operador.");
      return { success: false, error: "Erro de conexão ao atualizar operador." };
    }
  };

  const deleteOperator = async (
    id: string,
    transferToOperatorId?: string,
  ): Promise<{ success: boolean; stats?: any }> => {
    if (id === currentOperatorId) return { success: false };

    // Otimista: remove da UI imediatamente
    const previousOperators = operators;
    setOperators((prev) => {
      const updated = prev.filter((op) => op.id !== id);
      if (typeof window !== "undefined") {
        try { localStorage.setItem("rbac_operators", JSON.stringify(updated)); } catch (e) {}
      }
      return updated;
    });

    try {
      const params = new URLSearchParams({ id });
      if (transferToOperatorId && transferToOperatorId !== "unassign") {
        params.set("transferToOperatorId", transferToOperatorId);
      }
      const res = await fetch(`${BACKEND_URL}/api/operators?${params.toString()}`, {
        method: "DELETE",
        credentials: "include",
      });

      if (!res.ok) {
        // ── DELETE falhou no backend → reverter estado ──────────────────────
        const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        console.error("[deleteOperator] Erro no backend:", errBody);
        // Rollback: restaura lista anterior
        setOperators(previousOperators);
        if (typeof window !== "undefined") {
          try { localStorage.setItem("rbac_operators", JSON.stringify(previousOperators)); } catch (e) {}
        }
        toast.error(`Erro ao excluir operador: ${errBody.error || res.statusText}`);
        return { success: false };
      }

      const data = await res.json().catch(() => ({ success: true }));
      // Remover operador excluído dos setores no estado local
      setSectors((prev) =>
        prev.map((s) =>
          s.operatorIds.includes(id)
            ? { ...s, operatorIds: s.operatorIds.filter((opId) => opId !== id) }
            : s,
        ),
      );
      // Atualizar lista de conversas no estado local
      if (transferToOperatorId && transferToOperatorId !== "unassign") {
        setConversations((prev) =>
          prev.map((c) => (c.operatorId === id ? { ...c, operatorId: transferToOperatorId } : c))
        );
      } else {
        setConversations((prev) =>
          prev.map((c) =>
            c.operatorId === id ? { ...c, operatorId: undefined, queueState: "fila" as any } : c,
          ),
        );
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("refresh-conversations"));
      }
      return { success: true, stats: data.stats };
    } catch (err) {
      console.error("[deleteOperator] Falha na requisição:", err);
      // Rollback em caso de erro de rede
      setOperators(previousOperators);
      if (typeof window !== "undefined") {
        try { localStorage.setItem("rbac_operators", JSON.stringify(previousOperators)); } catch (e) {}
      }
      toast.error("Erro de conexão ao tentar excluir o operador.");
      return { success: false };
    }
  };

  const resetOperatorPassword = async (
    id: string,
    newPasswordHash: string,
  ): Promise<{ success: boolean; error?: string }> => {
    const cleanPassword = newPasswordHash.trim();
    if (!cleanPassword) {
      toast.error("Informe uma nova senha válida.");
      return { success: false, error: "Senha vazia" };
    }

    const targetOp = operators.find((op) => op.id === id);
    const { passwordHash: _hash, ...safeTarget } = targetOp || ({ id } as Operator);

    try {
      const res = await fetch(`${BACKEND_URL}/api/operators`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...safeTarget,
          id,
          password: cleanPassword,
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        const errMsg = errBody.error || res.statusText;
        console.error("[resetOperatorPassword] Erro na API:", errBody);
        toast.error(`Erro ao redefinir senha: ${errMsg}`);
        return { success: false, error: errMsg };
      }

      return { success: true };
    } catch (err) {
      console.error("Erro ao redefinir senha de operador no DB:", err);
      toast.error("Erro de conexão ao redefinir senha.");
      return { success: false, error: "Erro de conexão ao redefinir senha." };
    }
  };

  const completeOperatorWizard = useCallback(
    async (operatorId: string): Promise<{ success: boolean; error?: string }> => {
      try {
        const res = await fetch(`${BACKEND_URL}/api/operators`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "complete-wizard", id: operatorId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = data.error || "Não foi possível concluir o wizard.";
          toast.error(msg);
          return { success: false, error: msg };
        }
        setOperators((prev) =>
          prev.map((op) =>
            op.id === operatorId
              ? {
                  ...op,
                  wizardCompletionPct: 100,
                  wizardCompletedSteps: data?.wizard?.wizardTotalSteps ?? op.wizardTotalSteps ?? 0,
                  wizardTotalSteps: data?.wizard?.wizardTotalSteps ?? op.wizardTotalSteps ?? 0,
                  wizardStatus: "completed",
                  wizardCompletedAt: data?.wizard?.wizardCompletedAt ?? new Date().toISOString(),
                }
              : op,
          ),
        );
        if (operatorId === currentOperatorIdRef.current && typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("valem:onboarding-updated"));
        }
        toast.success("Wizard marcado como 100% concluído!");
        return { success: true };
      } catch (err) {
        console.error("[completeOperatorWizard] Erro:", err);
        toast.error("Erro de conexão ao concluir o wizard.");
        return { success: false, error: "Erro de conexão." };
      }
    },
    [],
  );

  const toggleOperatorPasswordReset = useCallback(
    async (
      operatorId: string,
      enabled?: boolean,
    ): Promise<{ success: boolean; mustChangePassword?: boolean; error?: string }> => {
      try {
        const res = await fetch(`${BACKEND_URL}/api/operators`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "require-password-reset",
            id: operatorId,
            ...(typeof enabled === "boolean" ? { enabled } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = data.error || "Não foi possível alterar a exigência de redefinição de senha.";
          toast.error(msg);
          return { success: false, error: msg };
        }
        const nextState = Boolean(data.mustChangePassword);
        setOperators((prev) =>
          prev.map((op) =>
            op.id === operatorId
              ? {
                  ...op,
                  mustChangePassword: nextState,
                  ...(nextState ? { isOnline: false, lastSeenAt: new Date().toISOString() } : {}),
                }
              : op,
          ),
        );
        if (nextState) {
          if (operatorId === currentOperatorIdRef.current) {
            toast.info(
              "Sua sessão foi encerrada para redefinição de senha. Faça login novamente para escolher sua nova senha.",
            );
            setIsAuthenticated(false);
            setMustChangePassword(false);
            setSessionPermissions(null);
            setSessionRole(null);
            setCurrentOperatorId("");
          } else {
            toast.success(
              "Usuário desconectado! No próximo acesso será solicitado que ele escolha uma nova senha.",
            );
          }
        } else {
          toast.success("Solicitação obrigatória de redefinição de senha desativada.");
        }
        return { success: true, mustChangePassword: nextState };
      } catch (err) {
        console.error("[toggleOperatorPasswordReset] Erro:", err);
        toast.error("Erro de conexão ao atualizar exigência de senha.");
        return { success: false, error: "Erro de conexão." };
      }
    },
    [],
  );

  const completeMandatoryPasswordChange = async (
    newPassword: string,
  ): Promise<{ success: boolean; error?: string }> => {
    const clean = newPassword.trim();
    if (clean.length < 4) {
      return { success: false, error: "A nova senha deve ter pelo menos 4 caracteres." };
    }
    const ok = await updateOperatorProfile({ password: clean });
    if (!ok) {
      return { success: false, error: "Não foi possível salvar a nova senha." };
    }
    setMustChangePassword(false);
    setOperators((prev) =>
      prev.map((op) =>
        op.id === currentOperatorIdRef.current ? { ...op, mustChangePassword: false } : op,
      ),
    );
    toast.success("Senha redefinida com sucesso! Bem-vindo(a) de volta.");
    return { success: true };
  };

  // CRUD Access Groups
  const createAccessGroup = async (groupData: Omit<AccessGroup, "id">) => {
    const id = `group-${Date.now()}`;
    const newGroup: AccessGroup = {
      ...groupData,
      id,
      allowedTenants: tenant ? [tenant] : [],
    };
    
    // Update local state optimistically
    setAccessGroups((prev) => [...prev, newGroup]);

    try {
      const response = await fetch(`${BACKEND_URL}/api/groups`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newGroup),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const saved = await response.json();
      setAccessGroups((previous) => previous.map((group) => group.id === id ? saved : group));
      toast.success("Grupo de acesso criado com sucesso!");
    } catch (err) {
      console.error("Erro ao criar grupo de acesso no DB:", err);
      setAccessGroups((prev) => prev.filter((group) => group.id !== id));
      toast.error("Erro ao salvar grupo de acesso.");
    }
  };

  const updateAccessGroup = async (id: string, fields: Partial<AccessGroup>): Promise<boolean> => {
    const targetGroup = accessGroups.find((group) => group.id === id);
    if (!targetGroup) return false;
    try {
      const response = await fetch(`${BACKEND_URL}/api/groups`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...targetGroup, ...fields, expectedRevision: targetGroup.revision, allowedTenants: tenant ? [tenant] : [] }),
      });
      const body = await response.json();
      if (!response.ok) {
        if (body.group) setAccessGroups((previous) => previous.map((group) => group.id === id ? body.group : group));
        throw new Error(body.error || "Não foi possível salvar o grupo.");
      }
      setAccessGroups((previous) => previous.map((group) => group.id === id ? body : group));
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro ao salvar grupo.");
      return false;
    }
  };

  const deleteAccessGroup = async (id: string) => {
    if (id === "group-admin") return;
    const group = accessGroups.find((item) => item.id === id);
    try {
      const query = new URLSearchParams({ id, revision: group?.revision || "" });
      const response = await fetch(`${BACKEND_URL}/api/groups?${query}`, { method: "DELETE", credentials: "include" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Erro ao excluir grupo.");
      setAccessGroups((previous) => previous.filter((item) => item.id !== id));
      toast.success("Grupo de acesso excluído com sucesso!");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro ao excluir grupo.");
    }
  };

  // CRUD Sectors
  const createSector = async (name: string) => {
    const id = `sec-${Date.now()}`;
    const newSector: Sector = {
      id,
      tenantId: tenant ?? undefined,
      name,
      operatorIds: [],
    };

    setSectors((prev) => [...prev, newSector]);

    try {
      const res = await fetch(`${BACKEND_URL}/api/sectors`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...newSector, tenantId: tenant }),
      });
      const data = await res.json().catch(() => null);
      if (Array.isArray(data?.sectors)) {
        setSectors(data.sectors);
      } else if (data?.sector) {
        setSectors((prev) => prev.map((s) => (s.id === id ? { ...s, ...data.sector } : s)));
      }
      toast.success("Setor criado com sucesso!");
    } catch (err) {
      console.error("Erro ao criar setor no DB:", err);
      toast.error("Erro ao salvar setor.");
    }
  };

  const updateSector = async (id: string, fields: Partial<Sector>) => {
    let payloadSector: Sector | undefined;
    const nextOpIds = Array.isArray(fields.operatorIds)
      ? Array.from(new Set(fields.operatorIds))
      : undefined;
    const assignedSet = nextOpIds ? new Set(nextOpIds) : null;

    setSectors((prev) =>
      prev.map((s) => {
        if (s.id === id) {
          const updated: Sector = {
            ...s,
            ...fields,
            ...(nextOpIds ? { operatorIds: nextOpIds } : {}),
          };
          payloadSector = updated;
          return updated;
        }
        if (assignedSet && assignedSet.size > 0 && s.tenantId === tenant) {
          const filtered = s.operatorIds.filter((opId) => !assignedSet.has(opId));
          if (filtered.length !== s.operatorIds.length) {
            return { ...s, operatorIds: filtered };
          }
        }
        return s;
      }),
    );

    const targetSector = payloadSector || sectors.find((s) => s.id === id);
    if (targetSector) {
      try {
        const res = await fetch(`${BACKEND_URL}/api/sectors`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...targetSector,
            ...fields,
            ...(nextOpIds ? { operatorIds: nextOpIds } : {}),
            tenantId: tenant,
          }),
        });
        const data = await res.json().catch(() => null);
        if (Array.isArray(data?.sectors)) {
          setSectors(data.sectors);
        } else if (data?.sector) {
          setSectors((prev) => prev.map((s) => (s.id === id ? { ...s, ...data.sector } : s)));
        }
      } catch (err) {
        console.error("Erro ao atualizar setor no DB:", err);
      }
    }
  };

  const setOperatorSectors = async (
    operatorId: string,
    sectorIds: string[],
  ): Promise<boolean> => {
    const cleanSectorIds = Array.isArray(sectorIds)
      ? sectorIds.filter((s) => typeof s === "string" && s.trim().length > 0)
      : [];
    const targetSectorId =
      cleanSectorIds.length > 0 ? cleanSectorIds[cleanSectorIds.length - 1] : null;

    // Atualização otimista: garante exclusividade de 1 setor por operador
    setSectors((prev) =>
      prev.map((s) => {
        if (s.tenantId && tenant && s.tenantId !== tenant) return s;
        if (s.id === targetSectorId) {
          return s.operatorIds.includes(operatorId)
            ? s
            : { ...s, operatorIds: [...s.operatorIds, operatorId] };
        }
        return s.operatorIds.includes(operatorId)
          ? { ...s, operatorIds: s.operatorIds.filter((id) => id !== operatorId) }
          : s;
      }),
    );

    try {
      const res = await fetch(`${BACKEND_URL}/api/sectors`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_operator_sectors",
          operatorId,
          sectorIds: targetSectorId ? [targetSectorId] : [],
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        void refreshSectors();
        return false;
      }
      if (Array.isArray(data?.sectors)) {
        setSectors(data.sectors);
      }
      return true;
    } catch (err) {
      console.error("Erro ao atualizar setor do operador no DB:", err);
      void refreshSectors();
      return false;
    }
  };

  const setOperatorManagedSectors = async (
    operatorId: string,
    sectorIds: string[],
  ): Promise<boolean> => {
    const cleanSectorIds = Array.from(
      new Set(
        (Array.isArray(sectorIds) ? sectorIds : []).filter(
          (s): s is string => typeof s === "string" && s.trim().length > 0,
        ),
      ),
    );
    const targetSet = new Set(cleanSectorIds);

    // Atualização otimista: um gestor pode liderar múltiplos setores sem remover outros gestores
    setSectors((prev) =>
      prev.map((s) => {
        if (s.tenantId && tenant && s.tenantId !== tenant) return s;
        const currentManagers = Array.isArray(s.managerIds) ? s.managerIds : [];
        if (targetSet.has(s.id)) {
          return currentManagers.includes(operatorId)
            ? s
            : { ...s, managerIds: [...currentManagers, operatorId] };
        }
        return currentManagers.includes(operatorId)
          ? { ...s, managerIds: currentManagers.filter((id) => id !== operatorId) }
          : s;
      }),
    );

    try {
      const res = await fetch(`${BACKEND_URL}/api/sectors`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_operator_managed_sectors",
          operatorId,
          sectorIds: cleanSectorIds,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        void refreshSectors();
        return false;
      }
      if (Array.isArray(data?.sectors)) {
        setSectors(data.sectors);
      }
      return true;
    } catch (err) {
      console.error("Erro ao atualizar setores gerenciados do operador no DB:", err);
      void refreshSectors();
      return false;
    }
  };

  const deleteSector = async (id: string) => {
    setSectors((prev) => prev.filter((s) => s.id !== id));

    try {
      await fetch(`${BACKEND_URL}/api/sectors?id=${id}`, {
        method: "DELETE",
        credentials: "include",
      });
      toast.success("Setor excluído com sucesso!");
    } catch (err) {
      console.error("Erro ao excluir setor no DB:", err);
      toast.error("Erro ao excluir setor.");
    }
  };

  // CRUD Quick Responses
  const createQuickResponse = async (qrData: Omit<QuickResponse, "id">) => {
    const id = `qr-${Date.now()}`;
    const newQr: QuickResponse = {
      ...qrData,
      id,
      tenantId: tenant ?? undefined,
    };

    setQuickResponses((prev) => [...prev, newQr]);

    try {
      const res = await fetch(`${BACKEND_URL}/api/quick-responses`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newQr),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || "Erro ao salvar resposta rápida.");
      }
      toast.success("Resposta rápida criada com sucesso!");
    } catch (err: any) {
      setQuickResponses((prev) => prev.filter((qr) => qr.id !== id));
      console.error("Erro ao criar resposta rápida no DB:", err);
      toast.error(err?.message || "Erro ao salvar resposta rápida.");
    }
  };

  const updateQuickResponse = async (id: string, fields: Partial<QuickResponse>) => {
    const previousList = quickResponses;
    setQuickResponses((prev) => prev.map((qr) => (qr.id === id ? { ...qr, ...fields } : qr)));

    const targetQr = quickResponses.find((qr) => qr.id === id);
    if (targetQr) {
      try {
        const res = await fetch(`${BACKEND_URL}/api/quick-responses`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...targetQr,
            ...fields,
            tenantId: tenant ?? undefined,
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData?.error || "Erro ao atualizar resposta rápida.");
        }
        toast.success("Resposta rápida atualizada com sucesso!");
      } catch (err: any) {
        setQuickResponses(previousList);
        console.error("Erro ao atualizar resposta rápida no DB:", err);
        toast.error(err?.message || "Erro ao atualizar resposta rápida.");
      }
    }
  };

  const deleteQuickResponse = async (id: string) => {
    const previousList = quickResponses;
    setQuickResponses((prev) => prev.filter((qr) => qr.id !== id));

    try {
      const res = await fetch(`${BACKEND_URL}/api/quick-responses?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || "Erro ao excluir resposta rápida.");
      }
      toast.success("Resposta rápida excluída com sucesso!");
    } catch (err: any) {
      setQuickResponses(previousList);
      console.error("Erro ao excluir resposta rápida no DB:", err);
      toast.error(err?.message || "Erro ao excluir resposta rápida.");
    }
  };

  const createTemplate = async (title: string, text: string) => {
    const id = `tpl-${Date.now()}`;
    const newTpl: OperatorTemplate = {
      id,
      tenantId: tenant ?? "",
      operatorId: currentOperatorId,
      title,
      text,
    };
    setTemplates((prev) => [...prev, newTpl]);

    try {
      const res = await fetch(`${BACKEND_URL}/api/templates`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newTpl),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || "Erro ao criar template.");
      }
      toast.success("Template criado com sucesso!");
    } catch (err: any) {
      setTemplates((prev) => prev.filter((tpl) => tpl.id !== id));
      console.error("Erro ao criar template no DB:", err);
      toast.error(err?.message || "Erro ao criar template.");
    }
  };

  const updateTemplate = async (id: string, title: string, text: string) => {
    const previousList = templates;
    setTemplates((prev) => prev.map((tpl) => (tpl.id === id ? { ...tpl, title, text } : tpl)));

    try {
      const res = await fetch(`${BACKEND_URL}/api/templates`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          tenantId: tenant,
          operatorId: currentOperatorId,
          title,
          text,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || "Erro ao atualizar template.");
      }
      toast.success("Template atualizado com sucesso!");
    } catch (err: any) {
      setTemplates(previousList);
      console.error("Erro ao atualizar template no DB:", err);
      toast.error(err?.message || "Erro ao atualizar template.");
    }
  };

  const deleteTemplate = async (id: string) => {
    const previousList = templates;
    setTemplates((prev) => prev.filter((tpl) => tpl.id !== id));

    try {
      const res = await fetch(`${BACKEND_URL}/api/templates?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || "Erro ao excluir template.");
      }
      toast.success("Template excluído com sucesso!");
    } catch (err: any) {
      setTemplates(previousList);
      console.error("Erro ao excluir template no DB:", err);
      toast.error(err?.message || "Erro ao excluir template.");
    }
  };

  // Keep state for both tenants separately
  const [tecfagConvs, setTecfagConvs] = useState<Conversation[]>([]);
  const [valemConvs, setValemConvs] = useState<Conversation[]>([]);

  // Configuration States
  const [metaConfig, setMetaConfig] = useState<MetaConfig>({
    businessAccountId: "act_meta_88329910243",
    phoneNumberId: "phone_9918239023",
    accessToken: "EAAGzo...T4ZD",
    webhookVerifyToken: "tecfag_chat_secret_token_2026",
    status: "connected",
  });

  const eventSourceRef = useRef<EventSource | null>(null);

  const [baileysConfig, setBaileysConfig] = useState<BaileysConfig>({
    status: "disconnected",
    pairedPhone: "",
    qrCodeUrl: "",
  });

  const matchesActiveQueue = useCallback(
    (c: Conversation, queueTab: QueueType) => {
      if (queueTab === "todos") return true;
      if (queueTab === "fila" && isPersonalPendingQueueEnabled(tenant)) {
        return resolveConversationPendingQueueReason(c, currentOperatorId) !== null;
      }
      if (c.queue !== queueTab) return false;
      if (queueTab === "meus" && c.operatorId !== currentOperatorId) return false;
      return true;
    },
    [tenant, currentOperatorId],
  );

  // Load default selected chat when tenant changes
  useEffect(() => {
    if (typeof window !== "undefined") {
      const parsed = parseAppRoute(window.location.pathname);
      if (parsed.viewId === "chat" && (parsed.chatKey || parsed.isAiAssistantChat)) {
        return;
      }
    }
    const currentConvs = tenant === "tecfag" ? tecfagConvs : valemConvs;
    if (currentConvs.length === 0) return;
    const savedSelectedId = typeof window !== "undefined" ? localStorage.getItem("chat_selected_id") : null;
    if (savedSelectedId && currentConvs.some((c) => c.id === savedSelectedId)) {
      setSelectedChatId(savedSelectedId);
      return;
    }
    const firstChat = currentConvs.find((c) => matchesActiveQueue(c, activeQueue)) || currentConvs[0];
    setSelectedChatId(firstChat ? firstChat.id : null);
  }, [tenant]);

  const refreshPendingQueueCount = useCallback(async () => {
    if (
      typeof window === "undefined" ||
      !isAuthenticated ||
      !tenant ||
      !currentOperatorId ||
      !isPersonalPendingQueueEnabled(tenant)
    ) {
      setPendingQueueCount(0);
      return;
    }
    try {
      const params = new URLSearchParams({ pendingCountOnly: "1" });
      if (baileysConnectionFilter) params.set("connectionId", baileysConnectionFilter);
      const res = await fetch(`${BACKEND_URL}/api/chats?${params}`, {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data && typeof data.count === "number" && Number.isFinite(data.count)) {
        setPendingQueueCount(Math.max(0, Math.floor(data.count)));
      }
    } catch {
      // Silencioso para não interromper a experiência do chat
    }
  }, [isAuthenticated, tenant, currentOperatorId, baileysConnectionFilter]);

  const scheduleRefreshPendingQueueCount = useCallback(() => {
    if (!tenant || !isPersonalPendingQueueEnabled(tenant)) return;
    if (pendingCountTimerRef.current) clearTimeout(pendingCountTimerRef.current);
    pendingCountTimerRef.current = setTimeout(() => {
      pendingCountTimerRef.current = null;
      void refreshPendingQueueCount();
    }, 220);
  }, [tenant, refreshPendingQueueCount]);

  useEffect(() => {
    void refreshPendingQueueCount();
    return () => {
      if (pendingCountTimerRef.current) {
        clearTimeout(pendingCountTimerRef.current);
        pendingCountTimerRef.current = null;
      }
    };
  }, [refreshPendingQueueCount]);

  const ackFeatureAnnouncement = useCallback(async (key: string) => {
    const cleanKey = key.trim();
    if (!cleanKey) return;
    const optimisticIso = new Date().toISOString();
    setSeenFeatureAnnouncements((prev) => ({ ...prev, [cleanKey]: optimisticIso }));
    try {
      const res = await fetch(`${BACKEND_URL}/api/auth/announcements`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: cleanKey }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.seenFeatureAnnouncements && typeof data.seenFeatureAnnouncements === "object") {
          setSeenFeatureAnnouncements(data.seenFeatureAnnouncements);
        }
      }
    } catch (err) {
      console.warn("[ackFeatureAnnouncement] Falha ao persistir confirmação do aviso:", err);
    }
  }, []);

  // Sync tab/queue changes to first chat in that queue if present
  useEffect(() => {
    if (
      pendingOpenChatIdRef.current &&
      pendingOpenChatIdRef.current === selectedChatIdRef.current
    ) {
      pendingOpenChatIdRef.current = null;
      return;
    }
    const currentConvs = tenant === "tecfag" ? tecfagConvs : valemConvs;
    if (currentConvs.length === 0) return;
    const currentPrincipal = {
      tenantId: tenant ?? "",
      operator: { id: currentOperatorId, role: sessionRole ?? undefined, groupId: currentGroup?.id ?? null },
      permissions: sessionPermissions ?? undefined,
      accessGroup: currentGroup,
    };
    const currentReadRules = conversationReadRules(currentPrincipal);
    if (
      selectedChatId &&
      currentConvs.some(
        (c) =>
          c.id === selectedChatId &&
          (matchesActiveQueue(c, activeQueue) ||
            c.lookupReadOnly === true ||
            isConversationLookupReadOnly(currentPrincipal, {
              id: c.id,
              tenantId: tenant ?? "",
              operatorId: c.operatorId ?? null,
              queueState: c.queue,
              mainChannel: c.channel,
              whatsappConnectionId: c.whatsappConnectionId ?? null,
              connectionCanRead: Boolean(c.whatsappConnectionId),
            }) ||
            (c.queue === "finalizados" &&
              (currentReadRules.allowAllClosedHistory ||
                (currentReadRules.allowOwnClosedHistory &&
                  c.operatorId === currentOperatorId)))),
      )
    ) {
      return;
    }
    const firstInQueue = currentConvs.find((c) => matchesActiveQueue(c, activeQueue));
    if (firstInQueue) {
      setSelectedChatId(firstInQueue.id);
    } else {
      setSelectedChatId(null);
    }
  }, [activeQueue]);

  // Re-verify tenant quando o operador logado for carregado ou mudar.
  // IMPORTANTE: Só executa quando isAuthenticated for true e a lista de operadores contiver o operador ativo.
  useEffect(() => {
    if (!isAuthenticated || !currentOperatorId || operators.length === 0) return;
    if (tenantSyncedRef.current) return;

    const activeOp = operators.find((op) => op.id === currentOperatorId);
    if (!activeOp) return; // Esperar a lista carregar o operador ativo antes de inferir tenant!

    const currentTenant = tenantRef.current;
    let targetTenant: "tecfag" | "valem" | null = null;

    // Prioridade 1: usar tenantId explícito do operador no banco
    if (activeOp.tenantId === "valem" || activeOp.tenantId === "tecfag") {
      targetTenant = activeOp.tenantId;
    } else {
      const email = (activeOp.email || "").toLowerCase();
      if (email.includes("@valempack") || email.includes("@valem")) {
        targetTenant = "valem";
      } else if (email.includes("@tecfag")) {
        targetTenant = "tecfag";
      }
    }

    if (targetTenant && targetTenant !== currentTenant) {
      console.log(`[useChatState] Sincronizando tenant do operador '${activeOp.name}': ${currentTenant} -> ${targetTenant}`);
      tenantSyncedRef.current = true;
      setTenantState(targetTenant);
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem("chat_tenant", targetTenant);
        } catch (e) {}
      }
      updateDocumentTitle(targetTenant, activeProvider);
    } else {
      tenantSyncedRef.current = true;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentOperatorId, operators, isAuthenticated]);

  const setTenant = async (newTenant: "tecfag" | "valem") => {
    if (newTenant === tenant) return;
    if (switchingTenantRef.current) return;
    if (!availableTenants.includes(newTenant)) {
      toast.error(`Acesso bloqueado: você não tem permissão para acessar o tenant ${newTenant.toUpperCase()}`);
      return;
    }
    switchingTenantRef.current = true;
    try {
      const embedContext = getIframeEmbedContext();
      const response = await fetch(`${BACKEND_URL}/api/auth/switch-tenant`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: newTenant,
          embedded: embedContext.embedded,
          embedOrigin: embedContext.embedOrigin,
        }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Acesso negado.");
      // Recarregar encerra conexões em tempo real e limpa estados do tenant anterior.
      try {
        localStorage.setItem("chat_tenant", newTenant);
        localStorage.setItem("chat_active_view", "chat");
        localStorage.removeItem("rbac_operators");
      } catch {}
      window.location.reload();
    } catch (error: any) {
      toast.error(error?.message || "Não foi possível alternar a empresa.");
    } finally {
      switchingTenantRef.current = false;
    }
  };

  // Carregar conversas persistidas no banco (Railway)
  useEffect(() => {
    if (!isAuthenticated || !tenant) return;
    let cancelled = false;
    setChatListReady(false);
    const fetchChatsBatch = (url: string) =>
      fetch(url, { credentials: "include" })
        .then((res) => (res.ok ? res.json() : []))
        .then((rows) => (Array.isArray(rows) ? rows : []))
        .catch(() => []);

    Promise.all([
      fetchChatsBatch(`${BACKEND_URL}/api/chats?queue=meus&mine=1&limit=250`),
      fetchChatsBatch(`${BACKEND_URL}/api/chats?limit=150`),
    ])
      .then(([mineChats, globalChats]) => {
        if (cancelled) return;
        const mergedById = new Map<string, any>();
        for (const chat of mineChats) {
          if (chat?.id) mergedById.set(chat.id, chat);
        }
        for (const chat of globalChats) {
          if (chat?.id && !mergedById.has(chat.id)) mergedById.set(chat.id, chat);
        }
        const data = Array.from(mergedById.values());
        if (Array.isArray(data)) {
          const pinnedKey = `pinned_chats_${currentOperatorId || "global"}`;
          let pinnedIds: string[] = [];
          try {
            const stored = localStorage.getItem(pinnedKey);
            if (stored) pinnedIds = JSON.parse(stored);
          } catch (e) {
            console.error("Erro ao ler pinned_chats do localStorage:", e);
          }

          const aiPersona = getAiPersona(tenant);
          const existingValHistory = valentinaHistoryRef.current.filter((m) => m.id !== "val_welcome");
          const nowDateObj = new Date();
          const initialValMessages = composeValentinaMessagesWithTodayWelcome(
            existingValHistory,
            tenant,
            operatorProfile?.name,
            nowDateObj,
            valentinaResetAtRef.current,
            sectorWelcomeContextRef.current
          );
          const lastValMsg = initialValMessages[initialValMessages.length - 1];

          const valentinaDefault: Conversation = {
            id: "valentina",
            name: aiPersona.name,
            avatar: aiPersona.avatarUrl,
            initials: aiPersona.name.substring(0, 2).toUpperCase(),
            initialsBg: "var(--primary)",
            phone: "IA",
            email: `${aiPersona.name.toLowerCase()}@${tenant}.ai`,
            cnpj: "",
            cpf: "",
            tags: ["IA", aiPersona.company],
            channel: "whatsapp",
            queue: "meus",
            messages: initialValMessages,
            lastMessageTime:
              lastValMsg?.time ||
              nowDateObj.toLocaleTimeString("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
                timeZone: "America/Sao_Paulo",
              }),
            unreadCount: 0,
            operatorId: currentOperatorId,
            walletOperatorId: null,
            sectorId: null,
            sectorName: null,
            responsibleName: `${aiPersona.name} IA`,
          };
          
          const chatsWithPinned = [valentinaDefault, ...data].map((c: any) => ({
            ...c,
            pinned: c.id === "valentina" ? true : pinnedIds.includes(c.id),
          }));
          setConversations((previous) => {
            const incomingIds = new Set(chatsWithPinned.map((c: any) => c.id));
            const preservedDeepLinked = previous.filter(
              (item) => item.id !== "valentina" && !incomingIds.has(item.id),
            );
            return preservedDeepLinked.length > 0
              ? [...chatsWithPinned, ...preservedDeepLinked]
              : chatsWithPinned;
          });

          const parsedUrl =
            typeof window !== "undefined" ? parseAppRoute(window.location.pathname) : null;
          const isExplicitChatDeepLink = Boolean(
            parsedUrl?.viewId === "chat" && (parsedUrl.chatKey || parsedUrl.isAiAssistantChat),
          );

          if (!isExplicitChatDeepLink) {
            // Restaurar atendimento selecionado pós-deploy ou selecionar o primeiro disponível na fila ativa
            const savedSelectedId = typeof window !== "undefined" ? localStorage.getItem("chat_selected_id") : null;
            if (savedSelectedId && chatsWithPinned.some((c: any) => c.id === savedSelectedId)) {
              setSelectedChatId(savedSelectedId);
            } else if (!selectedChatIdRef.current) {
              const firstInQueue = chatsWithPinned.find((c: any) => (activeQueue === "todos" || c.queue === activeQueue) && (activeQueue !== "meus" || c.operatorId === currentOperatorId));
              if (firstInQueue) {
                setSelectedChatId(firstInQueue.id);
              }
            }
          }
        }
      })
      .catch((err) => console.error("Erro ao sincronizar conversas do banco:", err))
      .finally(() => {
        if (!cancelled) setChatListReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [tenant, currentOperatorId, isAuthenticated]);

  const valentinaHistoryRef = useRef<Message[]>([]);
  const [valentinaResetAt, setValentinaResetAt] = useState<string | null>(() =>
    readStoredValentinaResetAt(tenant, currentOperatorId)
  );
  const valentinaResetAtRef = useRef<string | null>(valentinaResetAt);
  useEffect(() => {
    const stored = readStoredValentinaResetAt(tenant, currentOperatorId);
    valentinaResetAtRef.current = stored;
    setValentinaResetAt(stored);
  }, [tenant, currentOperatorId]);

  const operatorNameRef = useRef<string | undefined>(operatorProfile?.name);
  useEffect(() => {
    operatorNameRef.current = operatorProfile?.name;
  }, [operatorProfile?.name]);

  const sectorWelcomeContextRef = useRef<SectorWelcomeContext>({
    operatorId: currentOperatorId,
    groupName: currentGroup?.name,
    role: sessionRole,
    sectors,
  });
  useEffect(() => {
    sectorWelcomeContextRef.current = {
      operatorId: currentOperatorId,
      groupName: currentGroup?.name,
      role: sessionRole,
      sectors,
    };
  }, [currentOperatorId, currentGroup?.name, sessionRole, sectors]);

  const mapInternalRowToMessage = useCallback(
    (r: any): Message => {
      const personaName = getAiPersona(tenant || "valem").name;
      const meta = r.metadata || {};
      const rawContent =
        typeof r.content === "string"
          ? r.content.replace(/\[object Object\]/gi, "").trim()
          : "";
      const isLeadTransfer = meta.type === "lead_transfer" || meta.warningType === "new_lead";
      const isWhisper = meta.type === "supervisor_whisper" || meta.warningType === "whisper" || r.warningType === "whisper";
      const isSlaDelay =
        meta.type === "sla_alert" ||
        meta.type === "no_response" ||
        meta.warningType === "delay" ||
        /^\*?SLA\s+(?:Estourado|em\s+risco)/i.test(rawContent.trim());
      const isOverload =
        meta.type === "operator_overload" || meta.warningType === "overload";
      const isWarning = Boolean(
        r.isWarning || meta.isWarning || isLeadTransfer || isWhisper || isSlaDelay || isOverload
      );
      const warningType: "delay" | "new_lead" | "overload" | "whisper" | undefined = isWhisper
        ? "whisper"
        : isLeadTransfer
        ? "new_lead"
        : isSlaDelay
        ? "delay"
        : isOverload
        ? "overload"
        : r.warningType;
      const targetClientId =
        meta.conversationId || meta.clientId || r.warningMetadata?.clientId || "";
      const extractedClientName =
        meta.clientName ||
        meta.contactName ||
        r.warningMetadata?.clientName ||
        (() => {
          const m = rawContent.match(
            /O cliente\s+\*?([^*!\n]+?)\*?\s+(?:já passou|está aguardando|aguarda)/i,
          );
          return m?.[1]?.trim() || "";
        })();
      const rawConversationsList = Array.isArray(meta.conversations)
        ? meta.conversations
        : Array.isArray(meta.relatedConversations)
        ? meta.relatedConversations
        : Array.isArray(r.warningMetadata?.conversations)
        ? r.warningMetadata.conversations
        : Array.isArray(r.relatedConversations)
        ? r.relatedConversations
        : undefined;
      const conversationsList = rawConversationsList?.map((conv: any) => {
        if (!conv || typeof conv !== "object") return conv;
        const normalizedConvMedia = normalizeCitedMessageMedia(conv.lastMessageMedia, BACKEND_URL);
        return normalizedConvMedia
          ? { ...conv, lastMessageMedia: normalizedConvMedia }
          : conv;
      });
      const normalizedWarningLastMedia = normalizeCitedMessageMedia(
        meta.lastMessageMedia ?? r.warningMetadata?.lastMessageMedia,
        BACKEND_URL,
      );
      const warningMetadata =
        warningType &&
        (isWhisper ||
          targetClientId ||
          extractedClientName ||
          (conversationsList && conversationsList.length > 0))
          ? {
              conversationId: targetClientId || conversationsList?.[0]?.clientId || undefined,
              clientId: targetClientId || conversationsList?.[0]?.clientId || "",
              clientName:
                extractedClientName ||
                conversationsList?.[0]?.clientName ||
                (isWhisper ? "" : "Cliente"),
              machine: meta.machine || r.warningMetadata?.machine || null,
              company: meta.company || r.warningMetadata?.company || null,
              targetFunnel: meta.targetFunnel || r.warningMetadata?.targetFunnel || null,
              transferSource: meta.transferSource || r.warningMetadata?.transferSource || null,
              transferredBy: meta.transferredBy || r.warningMetadata?.transferredBy || null,
              conversionLabel: meta.conversionLabel || r.warningMetadata?.conversionLabel || null,
              returnedDealMode: meta.returnedDealMode || r.warningMetadata?.returnedDealMode || null,
              receivedAt: meta.receivedAt || r.warningMetadata?.receivedAt || r.createdAt || null,
              lastMessage: meta.lastMessage || r.warningMetadata?.lastMessage || undefined,
              ...(normalizedWarningLastMedia
                ? { lastMessageMedia: normalizedWarningLastMedia }
                : {}),
              interest: meta.interest || r.warningMetadata?.interest || undefined,
              temperature: meta.temperature || r.warningMetadata?.temperature || undefined,
              dealId: meta.dealId || r.warningMetadata?.dealId || undefined,
              dealTitle: meta.dealTitle || r.warningMetadata?.dealTitle || undefined,
              dealPipelineName: meta.dealPipelineName || r.warningMetadata?.dealPipelineName || undefined,
              dealStageName: meta.dealStageName || r.warningMetadata?.dealStageName || undefined,
              taskId: meta.taskId || r.warningMetadata?.taskId || undefined,
              taskTitle: meta.taskTitle || r.warningMetadata?.taskTitle || undefined,
              conversations: conversationsList,
              ...(isWhisper
                ? {
                    whisperId: r.id || r.warningMetadata?.whisperId || undefined,
                    priority:
                      (meta.priority || r.warningMetadata?.priority || "normal") as
                        | "normal"
                        | "alta"
                        | "urgente",
                    title: meta.customTitle || meta.title || r.warningMetadata?.title || undefined,
                    senderName: meta.senderName || r.warningMetadata?.senderName || undefined,
                    asAiOnly: Boolean(meta.asAiOnly ?? r.warningMetadata?.asAiOnly),
                    acknowledgedAt:
                      typeof meta.acknowledgedAt === "string"
                        ? meta.acknowledgedAt
                        : typeof r.warningMetadata?.acknowledgedAt === "string"
                          ? r.warningMetadata.acknowledgedAt
                          : null,
                    acknowledgedNote:
                      typeof meta.acknowledgedNote === "string"
                        ? meta.acknowledgedNote
                        : typeof r.warningMetadata?.acknowledgedNote === "string"
                          ? r.warningMetadata.acknowledgedNote
                          : null,
                  }
                : {}),
            }
          : undefined;
      const relatedConversations =
        !isWarning && conversationsList && conversationsList.length > 0
          ? conversationsList
          : undefined;
      const relatedDeals =
        !isWarning && Array.isArray(meta.relatedDeals) && meta.relatedDeals.length > 0
          ? meta.relatedDeals
          : !isWarning && Array.isArray(r.relatedDeals) && r.relatedDeals.length > 0
          ? r.relatedDeals
          : undefined;
      const relatedCalls =
        !isWarning && Array.isArray(meta.relatedCalls) && meta.relatedCalls.length > 0
          ? meta.relatedCalls
          : !isWarning && Array.isArray(r.relatedCalls) && r.relatedCalls.length > 0
          ? r.relatedCalls
          : undefined;
      const thoughtTrace =
        !isWarning && meta.thoughtTrace
          ? meta.thoughtTrace
          : !isWarning && r.thoughtTrace
          ? r.thoughtTrace
          : undefined;

      const parsedDate = r.createdAt ? new Date(r.createdAt) : new Date();
      const validDate = !isNaN(parsedDate.getTime()) ? parsedDate : new Date();

      let displayContent = rawContent;
      if (meta.attachedImageInfo?.dataUrl && !rawContent.startsWith("[LOCAL_MEDIA:")) {
        const imgName =
          meta.attachedImageInfo.name || meta.attachedFileInfo?.name || "Imagem.jpg";
        const mediaTag = `[LOCAL_MEDIA:image:${meta.attachedImageInfo.dataUrl}:${imgName}]`;
        const cleanCaption = rawContent
          .replace(/^\[(?:Arquivo|Imagem)\s+(?:anexad[oa]|enviad[oa])[^\]]*\]\s*/i, "")
          .replace(/\[object Object\]/gi, "")
          .trim();
        displayContent = cleanCaption ? `${mediaTag}\n${cleanCaption}` : mediaTag;
      } else if (!rawContent.startsWith("[LOCAL_MEDIA:")) {
        const sendImageMatch = rawContent.match(/\[SEND_IMAGE:([^\]]+)\]/i);
        if (sendImageMatch) {
          const rawUrl = sendImageMatch[1].trim();
          const kfMatch = rawUrl.match(/(kf-[a-z0-9-]+)(?:\.([a-z0-9]+))?/i);
          const resolvedUrl = kfMatch
            ? `${BACKEND_URL}/api/valentina/catalog-images?action=rawImage&fileId=${encodeURIComponent(kfMatch[1])}`
            : rawUrl;
          const fileName = kfMatch ? `${kfMatch[1]}.${kfMatch[2] || "png"}` : "equipamento.png";
          const remainder = rawContent.replace(/\[SEND_IMAGE:[^\]]+\]/gi, "").trim();
          displayContent = remainder
            ? `[LOCAL_MEDIA:image:${resolvedUrl}:${fileName}]\n${remainder}`
            : `[LOCAL_MEDIA:image:${resolvedUrl}:${fileName}]`;
        } else {
          const legacyImgMatch = rawContent
            .trim()
            .match(
              /^\[(?:Arquivo|Imagem)\s+(?:anexad[oa]|enviad[oa])[^:]*:\s*([^\]]+\.(?:jpe?g|png|webp|gif|bmp))\](?:\s*\n?([\s\S]*))?$/i
            );
          if (legacyImgMatch) {
            const fName = legacyImgMatch[1].trim();
            const caption = (legacyImgMatch[2] || "").replace(/\[object Object\]/gi, "").trim();
            const fallbackUrl = `${BACKEND_URL}/api/valentina/catalog-images?action=rawImage&fileName=${encodeURIComponent(fName)}`;
            const mediaTag = `[LOCAL_MEDIA:image:${fallbackUrl}:${fName}]`;
            displayContent = caption ? `${mediaTag}\n${caption}` : mediaTag;
          }
        }
      }

      return {
        id: r.id,
        author: r.direction === "to_agent" ? "Você" : personaName,
        text: displayContent,
        time: validDate.toLocaleTimeString("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "America/Sao_Paulo",
        }),
        date: validDate.toLocaleDateString("pt-BR", {
          timeZone: "America/Sao_Paulo",
        }),
        sentAtISO: validDate.toISOString(),
        side: r.direction === "to_agent" ? "out" : "in",
        isInternalNote: false,
        ...(meta.archivedByReset ? { archivedByReset: true } : {}),
        ...(meta.catalogPhoto || r.catalogPhoto ? { catalogPhoto: meta.catalogPhoto || r.catalogPhoto } : {}),
        ...(meta.vtexProductPreview || r.vtexProductPreview
          ? { vtexProductPreview: meta.vtexProductPreview || r.vtexProductPreview }
          : {}),
        ...(Array.isArray(meta.vtexProductPreviews)
          ? { vtexProductPreviews: meta.vtexProductPreviews }
          : Array.isArray(r.vtexProductPreviews)
          ? { vtexProductPreviews: r.vtexProductPreviews }
          : {}),
        ...(Array.isArray(meta.knowledgeSources)
          ? { knowledgeSources: meta.knowledgeSources }
          : Array.isArray(r.knowledgeSources)
          ? { knowledgeSources: r.knowledgeSources }
          : {}),
        ...(meta.knowledgeSourceStatus || r.knowledgeSourceStatus
          ? { knowledgeSourceStatus: meta.knowledgeSourceStatus || r.knowledgeSourceStatus }
          : {}),
        ...(meta.knowledgeSourceStatusLabel || r.knowledgeSourceStatusLabel
          ? { knowledgeSourceStatusLabel: meta.knowledgeSourceStatusLabel || r.knowledgeSourceStatusLabel }
          : {}),
        ...(meta.knowledgeSourceStatusDescription || r.knowledgeSourceStatusDescription
          ? {
              knowledgeSourceStatusDescription:
                meta.knowledgeSourceStatusDescription || r.knowledgeSourceStatusDescription,
            }
          : {}),
        ...(isWarning ? { isWarning: true } : {}),
        ...(warningType ? { warningType } : {}),
        ...(warningMetadata ? { warningMetadata } : {}),
        ...(relatedConversations ? { relatedConversations } : {}),
        ...(relatedDeals ? { relatedDeals } : {}),
        ...(relatedCalls ? { relatedCalls } : {}),
        ...(thoughtTrace ? { thoughtTrace } : {}),
      };
    },
    [tenant]
  );

  const rawConversations = tenant === "tecfag" ? tecfagConvs : valemConvs;
  const conversations = useMemo(() => rawConversations.filter((c) =>
    currentGroup.allowedChannels.includes(c.channel)
  ), [rawConversations, currentGroup.allowedChannels]);
  const setConversations = tenant === "tecfag" ? setTecfagConvs : setValemConvs;

  const reloadValentinaHistory = useCallback(
    async (limit = 100) => {
      if (!currentOperatorId || !tenant) return;
      try {
        const res = await fetch(
          `/api/valentina/messages?tenantId=${tenant}&operatorId=${currentOperatorId}&scope=operator&limit=${limit}`,
          { credentials: "include", cache: "no-store" }
        );
        if (!res.ok) return;
        const rows: any[] = await res.json();
        if (Array.isArray(rows) && rows.length > 0) {
          const validRows = rows.filter((r) => {
            const rawTxt =
              typeof r?.content === "string"
                ? r.content.replace(/\[object Object\]/gi, "").trim()
                : "";
            const metaObj =
              typeof r?.metadata === "string"
                ? (() => {
                    try {
                      return JSON.parse(r.metadata);
                    } catch {
                      return {};
                    }
                  })()
                : r?.metadata || {};
            const hasAttachment = Boolean(
              metaObj?.attachedImageInfo?.dataUrl || metaObj?.attachedFileInfo?.name
            );
            return hasAttachment || rawTxt.length > 0;
          });
          const mappedMessages: Message[] = validRows.map((r) => mapInternalRowToMessage(r));
          valentinaHistoryRef.current = mappedMessages;

          // Recupera leads recém-transferidos (<= 5 min) que ainda não foram vistos/dispensados
          // para que um reload ou deploy rápido não esconda um lead que acabou de cair para o vendedor.
          const dismissedIds = readDismissedLeadAlertIds(tenant, currentOperatorId);
          const nowMs = Date.now();
          const freshLeadAlerts = validRows
            .map((r) =>
              shouldRecoverUnreadLeadAlert(r, {
                tenantId: tenant,
                operatorId: currentOperatorId,
                nowMs,
                dismissedIds,
              }),
            )
            .filter((item): item is IncomingLeadAlert => Boolean(item));
          if (freshLeadAlerts.length > 0) {
            let addedAny = false;
            setIncomingLeadAlerts((prev) => {
              let next = prev;
              for (const alert of freshLeadAlerts) {
                const updated = enqueueIncomingLeadAlert(next, alert, dismissedIds);
                if (updated.length > next.length) addedAny = true;
                next = updated;
              }
              return next;
            });
            if (addedAny) {
              playNewLeadAlertSound();
            }
          }

          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== "valentina") return c;
              const merged = composeValentinaMessagesWithTodayWelcome(
                mappedMessages,
                tenant,
                operatorNameRef.current,
                new Date(),
                valentinaResetAtRef.current,
                sectorWelcomeContextRef.current
              );
              const lastMsg = merged[merged.length - 1];
              return {
                ...c,
                messages: merged,
                lastMessageTime: lastMsg?.time || c.lastMessageTime,
              };
            })
          );
        } else {
          valentinaHistoryRef.current = [];
          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== "valentina") return c;
              const merged = composeValentinaMessagesWithTodayWelcome(
                [],
                tenant,
                operatorNameRef.current,
                new Date(),
                valentinaResetAtRef.current,
                sectorWelcomeContextRef.current
              );
              const lastMsg = merged[merged.length - 1];
              return {
                ...c,
                messages: merged,
                lastMessageTime: lastMsg?.time || c.lastMessageTime,
              };
            })
          );
        }
      } catch (e) {
        console.error("Erro ao carregar histórico do chat do operador:", e);
      }
    },
    [tenant, currentOperatorId, mapInternalRowToMessage, setConversations]
  );

  const resetValentinaChat = useCallback(async () => {
    if (!tenant || !currentOperatorId) return;
    const personaName = getAiPersona(tenant).name;

    // Cancela qualquer resposta pendente ou timer de debounce da IA
    if (valentinaDebounceTimerRef.current) {
      clearTimeout(valentinaDebounceTimerRef.current);
      valentinaDebounceTimerRef.current = null;
    }
    valentinaQueuedInputsRef.current = [];
    if (valentinaPendingRef.current) {
      try {
        valentinaPendingRef.current.controller.abort();
      } catch {}
      valentinaPendingRef.current = null;
    }
    valentinaGenerationRef.current += 1;
    setValentinaThoughtTrace(null);
    setIsValentinaTyping(false);

    const nowDate = new Date();
    const resetIso = nowDate.toISOString();
    const storageKey = getValentinaResetStorageKey(tenant, currentOperatorId);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(storageKey, resetIso);
      } catch {}
    }
    valentinaResetAtRef.current = resetIso;
    setValentinaResetAt(resetIso);

    // Marca todas as mensagens existentes no histórico em memória como arquivadas pelo reset
    valentinaHistoryRef.current = valentinaHistoryRef.current.map((m) =>
      m.id === "val_welcome" ? m : { ...m, archivedByReset: true }
    );

    // Reposiciona todas as mensagens atuais como anteriores à mensagem de boas-vindas (val_welcome)
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== "valentina") return c;
        const archivedExisting = c.messages
          .filter((m) => m.id !== "val_welcome")
          .map((m) => ({ ...m, archivedByReset: true }));
        const merged = composeValentinaMessagesWithTodayWelcome(
          archivedExisting,
          tenant,
          operatorNameRef.current,
          nowDate,
          resetIso,
          sectorWelcomeContextRef.current
        );
        const lastMsg = merged[merged.length - 1];
        return {
          ...c,
          messages: merged,
          lastMessageTime: lastMsg?.time || c.lastMessageTime,
          unreadCount: 0,
        };
      })
    );

    // Dispara o mesmo evento da virada do dia para que a UI recolha automaticamente para "Ver anteriores"
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("valentina:day-changed", {
          detail: { date: getBrtTodayDateStr(nowDate), resetAt: resetIso },
        })
      );
    }

    try {
      await fetch("/api/valentina/messages", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reset",
          scope: "operator",
          tenantId: tenant,
          operatorId: currentOperatorId,
        }),
      });
    } catch (err) {
      console.error("Erro ao persistir reset do chat da IA:", err);
    }

    toast.success(`Conversa com ${personaName} arquivada para anteriores.`);
  }, [tenant, currentOperatorId, setConversations]);

  const acknowledgeWhisper = useCallback(
    async (whisperId: string, note?: string): Promise<boolean> => {
      const cleanId = String(whisperId || "").trim();
      if (!cleanId) return false;
      const optimisticIso = new Date().toISOString();

      const applyAck = (list: Message[]) =>
        list.map((m) =>
          m.id === cleanId || m.warningMetadata?.whisperId === cleanId
            ? {
                ...m,
                warningMetadata: {
                  ...(m.warningMetadata || { clientId: "", clientName: "" }),
                  whisperId: cleanId,
                  acknowledgedAt: optimisticIso,
                  ...(note ? { acknowledgedNote: note } : {}),
                },
              }
            : m,
        );

      valentinaHistoryRef.current = applyAck(valentinaHistoryRef.current);
      setConversations((prev) =>
        prev.map((c) => (c.id === "valentina" ? { ...c, messages: applyAck(c.messages) } : c)),
      );

      try {
        const res = await fetch("/api/valentina/whisper-ack", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ whisperId: cleanId, note: note || null }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || "Não foi possível confirmar ciência.");
        }
        const data = await res.json().catch(() => ({}));
        const confirmedAt =
          typeof data.acknowledgedAt === "string" ? data.acknowledgedAt : optimisticIso;
        const applyConfirmed = (list: Message[]) =>
          list.map((m) =>
            m.id === cleanId || m.warningMetadata?.whisperId === cleanId
              ? {
                  ...m,
                  warningMetadata: {
                    ...(m.warningMetadata || { clientId: "", clientName: "" }),
                    whisperId: cleanId,
                    acknowledgedAt: confirmedAt,
                  },
                }
              : m,
          );
        valentinaHistoryRef.current = applyConfirmed(valentinaHistoryRef.current);
        setConversations((prev) =>
          prev.map((c) =>
            c.id === "valentina" ? { ...c, messages: applyConfirmed(c.messages) } : c,
          ),
        );
        return true;
      } catch (err: any) {
        toast.error(err?.message || "Erro ao confirmar ciência do sussurro.");
        return false;
      }
    },
    [setConversations],
  );

  // Carrega histórico do chat individual do operador com Valentina/Fagner (scope=operator + alertas proativos)
  useEffect(() => {
    if (!currentOperatorId || !tenant) return;
    void reloadValentinaHistory(150);
  }, [tenant, currentOperatorId, reloadValentinaHistory]);

  // Atualiza a mensagem de boas-vindas do dia e sugestões quando o nome do operador, setor ou grupo for carregado/alterado
  useEffect(() => {
    if (!tenant) return;
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== "valentina") return c;
        const merged = composeValentinaMessagesWithTodayWelcome(
          c.messages,
          tenant,
          operatorProfile?.name,
          new Date(),
          valentinaResetAtRef.current,
          {
            operatorId: currentOperatorId,
            groupName: currentGroup?.name,
            role: sessionRole,
            sectors,
          }
        );
        return {
          ...c,
          messages: merged,
        };
      })
    );
  }, [operatorProfile?.name, tenant, currentOperatorId, currentGroup?.name, sessionRole, sectors, setConversations]);

  // Monitora virada de dia no fuso America/Sao_Paulo: reposiciona val_welcome no novo dia e notifica a UI para ocultar dias anteriores
  const currentBrtDateRef = useRef<string>(getBrtTodayDateStr());
  useEffect(() => {
    const checkDayRollover = () => {
      const nowDateStr = getBrtTodayDateStr();
      if (nowDateStr !== currentBrtDateRef.current) {
        currentBrtDateRef.current = nowDateStr;
        setConversations((prev) =>
          prev.map((c) => {
            if (c.id !== "valentina") return c;
            const merged = composeValentinaMessagesWithTodayWelcome(
              c.messages,
              tenant,
              operatorNameRef.current,
              new Date(),
              valentinaResetAtRef.current,
              sectorWelcomeContextRef.current
            );
            const lastMsg = merged[merged.length - 1];
            return {
              ...c,
              messages: merged,
              lastMessageTime: lastMsg?.time || c.lastMessageTime,
            };
          })
        );
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("valentina:day-changed", { detail: { date: nowDateStr } })
          );
        }
      }
    };

    const intervalId = window.setInterval(checkDayRollover, 20000);
    window.addEventListener("focus", checkDayRollover);
    document.addEventListener("visibilitychange", checkDayRollover);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", checkDayRollover);
      document.removeEventListener("visibilitychange", checkDayRollover);
    };
  }, [tenant, setConversations]);

  // Ref to track latest conversations and avoid stale closures in event listeners
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  // Sincroniza o avatar da IA (Fagner tema claro/escuro) nas conversas quando o tema muda
  useEffect(() => {
    const handleThemeChange = () => {
      const p = getAiPersona(tenant || undefined);
      setTecfagConvs((prev) =>
        prev.map((c) => (c.id === "valentina" ? { ...c, name: p.name, avatar: p.avatarUrl } : c))
      );
      setValemConvs((prev) =>
        prev.map((c) => (c.id === "valentina" ? { ...c, name: p.name, avatar: p.avatarUrl } : c))
      );
    };

    window.addEventListener("themechange", handleThemeChange);
    return () => window.removeEventListener("themechange", handleThemeChange);
  }, [tenant]);

  const activeChat = conversations.find((c) => c.id === selectedChatId) || null;

  // Actions
  const sendMessage = async (
    text: string,
    isInternalNote = false,
    attachments?: File[],
    quotedMessage?: { id: string; sender: string; content: string } | null,
    metaTemplate?: { name: string; language: string; parameters: string[] },
    intent?: { id: string; conversationId: string; tenantId: string; expectedContextVersion?: number; noteScope?: "current" | "general" },
  ) => {
    const rawInputText =
      typeof text === "string" && text.trim() !== "[object Object]" ? text : "";
    const targetChatId = intent?.conversationId || selectedChatId;
    if (intent && intent.tenantId !== tenant) return false;
    if (!targetChatId) return false;

    const currentChat =
      conversationsRef.current.find((c) => c.id === targetChatId) ||
      conversations.find((c) => c.id === targetChatId);
    if (!currentChat && !isInternalNote) return false;

    const safeInputText =
      targetChatId !== "valentina" && rawInputText
        ? resolveTemplateVariables(rawInputText, {
            clientName: currentChat?.name || "Cliente",
            operatorName: operatorProfile.name,
            tenantId: tenant,
            clientCompanyName:
              (currentChat as any)?.companyName ||
              currentChat?.cnpjDetails?.nomeFantasia ||
              currentChat?.cnpjDetails?.razaoSocial ||
              null,
          })
        : rawInputText;

    if (targetChatId === "valentina") {
      const nowDate = new Date();
      const now = nowDate.toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "America/Sao_Paulo",
      });
      const nowDateStr = nowDate.toLocaleDateString("pt-BR", {
        timeZone: "America/Sao_Paulo",
      });
      const nowISO = nowDate.toISOString();
      const firstAttachment = attachments && attachments.length > 0 ? attachments[0] : null;
      const isImageFile = Boolean(
        firstAttachment &&
          ((firstAttachment.type || "").startsWith("image/") ||
            /\.(jpe?g|png|gif|webp|bmp)$/i.test(firstAttachment.name || ""))
      );

      let bubbleMediaText = "";
      if (firstAttachment) {
        const mime = firstAttachment.type || (isImageFile ? "image/jpeg" : "application/octet-stream");
        let mediaType = "document";
        if (isImageFile || mime.startsWith("image/")) mediaType = "image";
        else if (mime.startsWith("video/")) mediaType = "video";
        else if (mime.startsWith("audio/")) mediaType = "audio";

        const localPreviewUrl = URL.createObjectURL(firstAttachment);
        const mediaTag = `[LOCAL_MEDIA:${mediaType}:${localPreviewUrl}:${firstAttachment.name || "Imagem.jpg"}]`;
        bubbleMediaText = safeInputText.trim()
          ? `${mediaTag}\n${safeInputText.trim()}`
          : mediaTag;
      }

      const displayUserText =
        safeInputText.trim() ||
        (firstAttachment ? `[Arquivo anexado: ${firstAttachment.name}]` : "");

      const tempUserMsgId = `msg-${nowDate.getTime()}-${Math.random().toString(36).slice(2, 6)}`;
      const userMsg: Message = {
        id: tempUserMsgId,
        author: "Você",
        text: bubbleMediaText || displayUserText,
        time: now,
        date: nowDateStr,
        sentAtISO: nowISO,
        side: "out",
        senderType: "agent",
        isInternalNote,
        quotedMessageId: quotedMessage?.id || null,
        quotedMessageSender: quotedMessage?.sender || null,
        quotedMessageContent: quotedMessage?.content || null,
      };

      valentinaHistoryRef.current = [...valentinaHistoryRef.current, userMsg];

      // Adicionar mensagem do operador imediatamente (exibindo a foto real no balão!)
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id === "valentina") {
            return {
              ...c,
              lastMessageTime: now,
              messages: [...c.messages, userMsg],
            };
          }
          return c;
        })
      );

      // ── Valentina/Fagner: cancela chamada anterior e reseta o delay de 8s ─────
      if (valentinaPendingRef.current) {
        valentinaPendingRef.current.controller.abort();
        valentinaPendingRef.current = null;
      }
      if (valentinaDebounceTimerRef.current) {
        clearTimeout(valentinaDebounceTimerRef.current);
        valentinaDebounceTimerRef.current = null;
      }

      const myGeneration = ++valentinaGenerationRef.current;
      // Exibe imediatamente a animação limpa "Trabalhando" (gradiente suave) durante a espera inicial,
      // e depois converte para a árvore de pesquisa apenas se a pergunta exigir coleta de dados!
      setValentinaThoughtTrace({
        taskTitle: "Trabalhando",
        finishedTitle: "Resposta enviada",
        totalDurationSeconds: 1,
        scope: "operator",
        isWaitingPhase: true,
        isMinimalWorking: true,
        steps: [],
      });
      setIsValentinaTyping(true);

      valentinaQueuedInputsRef.current.push({
        tempUserMsgId,
        text: safeInputText,
        displayUserText,
        nowISO,
        firstAttachment,
      });

      const isSingleCasualWait =
        !firstAttachment &&
        valentinaQueuedInputsRef.current.length === 1 &&
        isCasualConversationQuery(safeInputText);
      const debounceWaitMs = isSingleCasualWait ? 2000 : 8000;

      valentinaDebounceTimerRef.current = setTimeout(() => {
        valentinaDebounceTimerRef.current = null;
        if (valentinaGenerationRef.current !== myGeneration) return;

        const batch = [...valentinaQueuedInputsRef.current];
        valentinaQueuedInputsRef.current = [];
        if (batch.length === 0) return;

        const combinedText = batch
          .map((b) => (typeof b.text === "string" ? b.text.trim() : ""))
          .filter(Boolean)
          .join("\n");
        const combinedDisplayUserText = batch
          .map((b) => (typeof b.displayUserText === "string" ? b.displayUserText.trim() : ""))
          .filter(Boolean)
          .join(" • ");
        const batchAttachment =
          [...batch].reverse().find((b) => b.firstAttachment)?.firstAttachment || null;
        const batchedUserMessages = batch.map((b) => ({
          tempId: b.tempUserMsgId,
          content: b.displayUserText,
          createdAt: b.nowISO,
        }));

        const controller = new AbortController();
        valentinaPendingRef.current = { controller, generation: myGeneration };

        // Chamar API real /api/valentina/messages após o tempo de espera (com signal de cancelamento)
        (async () => {
          const currentPersona = getAiPersona(tenantRef.current || tenant || "valem");
          const initialTrace = buildInitialLiveTraceForIntent({
            userQuery: combinedDisplayUserText,
            scope: "operator",
            personaName: currentPersona.name,
            knowledgeBase: tenantRef.current || tenant || "tecfag",
            hasAttachedImage: Boolean(batchAttachment),
            attachedFileName: batchAttachment?.name || null,
          });
          setValentinaThoughtTrace(initialTrace);
          setIsValentinaTyping(true);
          try {
            let attachmentPayload: { name: string; mimeType: string; base64: string } | undefined;
            let imageBase64Payload: string | undefined;
            let imageFileNamePayload: string | undefined;

            if (batchAttachment) {
              const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ""));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(batchAttachment);
              });
              const isBatchImg =
                (batchAttachment.type || "").startsWith("image/") ||
                /\.(jpe?g|png|gif|webp|bmp)$/i.test(batchAttachment.name || "");
              if (isBatchImg) {
                imageBase64Payload = dataUrl;
                imageFileNamePayload = batchAttachment.name || "Imagem.jpg";
              } else {
                const base64Part = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
                attachmentPayload = {
                  name: batchAttachment.name,
                  mimeType: batchAttachment.type || "application/octet-stream",
                  base64: base64Part,
                };
              }
            }

            const res = await fetch("/api/valentina/messages", {
              method: "POST",
              signal: controller.signal,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                tenantId: tenantRef.current || tenant,
                operatorId: currentOperatorIdRef.current || currentOperatorId,
                content: combinedText || combinedDisplayUserText,
                batchedUserMessages,
                scope: "operator",
                ...(attachmentPayload ? { attachment: attachmentPayload } : {}),
                ...(imageBase64Payload
                  ? { imageBase64: imageBase64Payload, imageFileName: imageFileNamePayload }
                  : {}),
              }),
            });

            // Se uma nova mensagem foi enviada enquanto aguardávamos, descartar esta resposta
            if (valentinaGenerationRef.current !== myGeneration) return;

            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();

            // Sincroniza IDs e datas das mensagens do operador salvas no servidor
            const syncedMap = new Map<string, { id: string; sentAtISO: string; date: string }>();
            if (Array.isArray(data?.userMessages) && data.userMessages.length > 0) {
              for (const um of data.userMessages) {
                if (um?.tempId && um?.id) {
                  const dObj = um.createdAt ? new Date(um.createdAt) : nowDate;
                  const validD = !isNaN(dObj.getTime()) ? dObj : nowDate;
                  syncedMap.set(um.tempId, {
                    id: um.id,
                    sentAtISO: validD.toISOString(),
                    date: validD.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }),
                  });
                }
              }
            } else if (data?.userMessage?.id) {
              const serverUserDate = data.userMessage.createdAt
                ? new Date(data.userMessage.createdAt)
                : nowDate;
              const validServerUserDate = !isNaN(serverUserDate.getTime())
                ? serverUserDate
                : nowDate;
              syncedMap.set(tempUserMsgId, {
                id: data.userMessage.id,
                sentAtISO: validServerUserDate.toISOString(),
                date: validServerUserDate.toLocaleDateString("pt-BR", {
                  timeZone: "America/Sao_Paulo",
                }),
              });
            }

            if (syncedMap.size > 0) {
              valentinaHistoryRef.current = valentinaHistoryRef.current.map((m) => {
                const s = syncedMap.get(m.id);
                return s ? { ...m, id: s.id, sentAtISO: s.sentAtISO, date: s.date } : m;
              });
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === "valentina"
                    ? {
                        ...c,
                        messages: c.messages.map((m) => {
                          const s = syncedMap.get(m.id);
                          return s ? { ...m, id: s.id, sentAtISO: s.sentAtISO, date: s.date } : m;
                        }),
                      }
                    : c
                )
              );
            }

            // Processar fragmentos com delays incrementais para simular digitação
            const fragments = data.fragments || [];
            const alerts = data.alerts || [];
            const resolvedTrace: AgenticThoughtTraceData =
              data.thoughtTrace || fragments[0]?.thoughtTrace || initialTrace;
            const combinedPreviewText = fragments
              .map((f: any) => f.content || f.text || "")
              .filter(Boolean)
              .join(" ");
            let hasNotifiedOutOfChat = false;

            for (let i = 0; i < fragments.length; i++) {
              // Verificar cancelamento antes de cada fragmento
              if (valentinaGenerationRef.current !== myGeneration) return;

              const frag = fragments[i];
              const stepDelay =
                i === 0 ? 150 : Math.min(Math.max(Number(frag.delay) || 680, 480), 1100);

              // Aguardar delay cancelável — rejeita se o sinal foi abortado
              await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(resolve, stepDelay);
                controller.signal.addEventListener(
                  "abort",
                  () => {
                    clearTimeout(timer);
                    reject(new DOMException("Aborted", "AbortError"));
                  },
                  { once: true }
                );
              });

              // Verificar cancelamento novamente após o delay
              if (valentinaGenerationRef.current !== myGeneration) return;

              if (i === 0) {
                setValentinaThoughtTrace(null);
                setIsValentinaTyping(false);
              }

              const fragDateObj = frag.createdAt ? new Date(frag.createdAt) : new Date();
              const validFragDate = !isNaN(fragDateObj.getTime()) ? fragDateObj : new Date();
              const respTime = validFragDate.toLocaleTimeString("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
                timeZone: "America/Sao_Paulo",
              });
              const respDateStr = validFragDate.toLocaleDateString("pt-BR", {
                timeZone: "America/Sao_Paulo",
              });
              const candidateTrace = frag.thoughtTrace || resolvedTrace;
              const shouldIncludeThoughtTrace =
                i === 0 &&
                Boolean(
                  candidateTrace &&
                    !candidateTrace.isMinimalWorking &&
                    Array.isArray(candidateTrace.steps) &&
                    candidateTrace.steps.length > 0
                );
              const valentinaMsg: Message = {
                id: frag.id || `msg-val-${Date.now()}-${i}`,
                author: currentPersona.name,
                text: frag.content || frag.text || "",
                time: respTime,
                date: respDateStr,
                sentAtISO: validFragDate.toISOString(),
                side: "in",
                isInternalNote: false,
                ...(shouldIncludeThoughtTrace ? { thoughtTrace: candidateTrace } : {}),
                ...(frag.catalogPhoto ? { catalogPhoto: frag.catalogPhoto } : {}),
                ...(frag.vtexProductPreview ? { vtexProductPreview: frag.vtexProductPreview } : {}),
                ...(Array.isArray(frag.vtexProductPreviews)
                  ? { vtexProductPreviews: frag.vtexProductPreviews }
                  : {}),
                ...(Array.isArray(frag.knowledgeSources)
                  ? { knowledgeSources: frag.knowledgeSources }
                  : {}),
                ...(frag.knowledgeSourceStatus
                  ? { knowledgeSourceStatus: frag.knowledgeSourceStatus }
                  : {}),
                ...(frag.knowledgeSourceStatusLabel
                  ? { knowledgeSourceStatusLabel: frag.knowledgeSourceStatusLabel }
                  : {}),
                ...(frag.knowledgeSourceStatusDescription
                  ? { knowledgeSourceStatusDescription: frag.knowledgeSourceStatusDescription }
                  : {}),
                ...(Array.isArray(frag.relatedConversations) &&
                frag.relatedConversations.length > 0
                  ? { relatedConversations: frag.relatedConversations }
                  : {}),
                ...(Array.isArray(frag.relatedDeals) && frag.relatedDeals.length > 0
                  ? { relatedDeals: frag.relatedDeals }
                  : {}),
                ...(Array.isArray(frag.relatedCalls) && frag.relatedCalls.length > 0
                  ? { relatedCalls: frag.relatedCalls }
                  : {}),
              };

              valentinaHistoryRef.current = [...valentinaHistoryRef.current, valentinaMsg];

              const isViewingVal = isCurrentlyViewingConversation("valentina");

              setConversations((prev) =>
                prev.map((c) => {
                  if (c.id === "valentina") {
                    return {
                      ...c,
                      lastMessageTime: respTime,
                      unreadCount: isViewingVal ? 0 : (c.unreadCount || 0) + 1,
                      messages: [...c.messages, valentinaMsg],
                    };
                  }
                  return c;
                })
              );

              // Se o operador saiu do chat do Fagner/Valentina enquanto pensava, dispara notificação única
              if (!isViewingVal && !hasNotifiedOutOfChat) {
                hasNotifiedOutOfChat = true;
                playNotificationSound();

                const previewSnippetText = cleanPlainNotificationText(
                  combinedPreviewText || valentinaMsg.text,
                  { maxLength: 140 }
                );
                const isTecfag = tenantRef.current === "tecfag";

                if (
                  typeof window !== "undefined" &&
                  "Notification" in window &&
                  Notification.permission === "granted" &&
                  document.hidden
                ) {
                  try {
                    const n = new Notification(currentPersona.name, {
                      body: previewSnippetText,
                      icon:
                        currentPersona.avatarUrl ||
                        (isTecfag ? "/logo_tecfag.png" : "/logo_valem.jpg"),
                      tag: "chat-valentina",
                    });
                    n.onclick = () => {
                      window.focus();
                      setSelectedChatId("valentina");
                      setActiveView("chat");
                      markAsRead("valentina");
                      n.close();
                    };
                  } catch (err) {
                    console.warn("[Notification] Erro ao disparar notificação nativa da IA:", err);
                  }
                }

                toast.custom(
                  (t) => (
                    <div className="flex flex-col gap-2.5 w-[388px] max-w-[calc(100vw-2rem)] bg-card/95 backdrop-blur-xl border border-border rounded-2xl p-3.5 shadow-card animate-in slide-in-from-top-3 duration-200 border-l-[4px] border-l-primary text-foreground">
                      <div className="flex items-start gap-3">
                        <div className="relative shrink-0">
                          <img
                            src={currentPersona.avatarUrl}
                            alt={currentPersona.name}
                            className="h-10 w-10 rounded-xl object-cover border border-border shadow-2xs"
                          />
                          <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-primary border-2 border-card" />
                        </div>

                        <div className="flex-1 min-w-0 pr-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <p className="text-xs font-bold text-primary truncate">
                                {currentPersona.name}
                              </p>
                              <span className="px-1.5 py-0.2 rounded bg-primary text-primary-foreground text-[8px] font-black uppercase tracking-wider shrink-0">
                                IA
                              </span>
                            </div>
                            <span className="text-[10px] text-muted-foreground font-mono shrink-0">
                              Agora
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground line-clamp-2 mt-0.5 leading-relaxed">
                            {previewSnippetText}
                          </p>
                        </div>

                        <button
                          onClick={() => toast.dismiss(t)}
                          className="h-6 w-6 grid place-items-center rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer shrink-0 -mt-0.5 -mr-0.5"
                          title="Fechar aviso"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
                        <button
                          onClick={() => {
                            setSelectedChatId("valentina");
                            markAsRead("valentina");
                            window.dispatchEvent(
                              new CustomEvent("crm:open-mini-chat", {
                                detail: { conversationId: "valentina" },
                              })
                            );
                            toast.dismiss(t);
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-muted hover:bg-muted/80 text-foreground border border-border/80 transition shadow-2xs cursor-pointer"
                        >
                          <MessageCircle className="h-3.5 w-3.5 text-primary" />
                          Abrir Mini Chat
                        </button>

                        <button
                          onClick={() => {
                            setSelectedChatId("valentina");
                            setActiveView("chat");
                            markAsRead("valentina");
                            if (
                              typeof window !== "undefined" &&
                              window.location.pathname.startsWith("/crm/deals/")
                            ) {
                              window.location.href = "/chat/assistente";
                            }
                            toast.dismiss(t);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-primary hover:bg-primary/90 text-primary-foreground transition shadow-2xs cursor-pointer"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Abrir Chat
                        </button>
                      </div>
                    </div>
                  ),
                  { id: "chat-msg-valentina", duration: 8000, position: "top-right" }
                );
              }
            }

            // Processar alertas como mensagens de warning
            for (const alert of alerts) {
              if (valentinaGenerationRef.current !== myGeneration) return;
              const alertNow = new Date();
              const respTime = alertNow.toLocaleTimeString("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
                timeZone: "America/Sao_Paulo",
              });
              const respDateStr = alertNow.toLocaleDateString("pt-BR", {
                timeZone: "America/Sao_Paulo",
              });
              const alertMsg: Message = {
                id: `msg-alert-${alertNow.getTime()}-${Math.random().toString(36).slice(2, 6)}`,
                author: currentPersona.name,
                text: `[${alert.type === "sla_warning" ? "SLA" : "Alerta"}] ${alert.clientName || "Cliente"} está aguardando há ${alert.waitMinutes || "?"} minutos`,
                time: respTime,
                date: respDateStr,
                sentAtISO: alertNow.toISOString(),
                side: "in",
                isInternalNote: false,
                isWarning: true,
                warningType: "delay" as const,
                warningMetadata: {
                  clientId: alert.conversationId || "",
                  clientName: alert.clientName || "Cliente",
                  lastMessage: alert.lastMessage || "",
                },
              };

              const isViewingVal = isCurrentlyViewingConversation("valentina");

              setConversations((prev) =>
                prev.map((c) => {
                  if (c.id === "valentina") {
                    return {
                      ...c,
                      lastMessageTime: respTime,
                      unreadCount: isViewingVal ? 0 : (c.unreadCount || 0) + 1,
                      messages: [...c.messages, alertMsg],
                    };
                  }
                  return c;
                })
              );
            }
          } catch (err: any) {
            // AbortError é intencional (nova mensagem enviada) — não mostrar erro
            if (err?.name === "AbortError") return;
            console.error("[useChatState] Erro ao chamar API Valentina:", err);
            // Fallback local em caso de erro de rede real
            if (valentinaGenerationRef.current !== myGeneration) return;
            const fallbackNow = new Date();
            const fallbackTime = fallbackNow.toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "America/Sao_Paulo",
            });
            const fallbackDateStr = fallbackNow.toLocaleDateString("pt-BR", {
              timeZone: "America/Sao_Paulo",
            });
            const fallbackMsg: Message = {
              id: `msg-val-fallback-${fallbackNow.getTime()}`,
              author: currentPersona.name,
              text: "Ops, tive um problema ao processar sua mensagem. Pode tentar de novo?",
              time: fallbackTime,
              date: fallbackDateStr,
              sentAtISO: fallbackNow.toISOString(),
              side: "in",
              isInternalNote: false,
            };
            setConversations((prev) =>
              prev.map((c) => {
                if (c.id === "valentina") {
                  return {
                    ...c,
                    lastMessageTime: fallbackTime,
                    messages: [...c.messages, fallbackMsg],
                  };
                }
                return c;
              })
            );
          } finally {
            // Só desligar o indicador se esta geração ainda é a ativa
            if (valentinaGenerationRef.current === myGeneration) {
              setIsValentinaTyping(false);
              setValentinaThoughtTrace(null);
            }
          }
        })();
      }, debounceWaitMs);

      return true;
    }

    if (
      !isInternalNote &&
      (!currentChat || currentChat.queue !== "meus" || currentChat.operatorId !== currentOperatorId)
    ) {
      toast.error("Capture o atendimento antes de enviar mensagens.");
      return false;
    }

    const shouldSendReal =
      Boolean(currentChat && currentChat.channel === "whatsapp") &&
      !isInternalNote;
    const clientMessageId =
      intent?.id || `cmsg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const optimisticMessageId = shouldSendReal && currentChat && text.trim() && !attachments?.length && !metaTemplate
      ? `pending-${clientMessageId}` : null;
    if (optimisticMessageId && currentChat) {
      const optTime = buildMonotonicMessageTime(currentChat.messages);
      const pendingTime = optTime.time;
      const nowIso = optTime.sentAtISO;
      setConversations((previous) =>
        previous.map((chat) => {
          if (chat.id !== targetChatId) return chat;
          const alreadyExists = chat.messages.some(
            (m) => m.id === optimisticMessageId || m.clientMessageId === clientMessageId,
          );
          const nextMessages = alreadyExists
            ? chat.messages.map((m) =>
                m.id === optimisticMessageId || m.clientMessageId === clientMessageId
                  ? {
                      ...m,
                      id: optimisticMessageId,
                      clientMessageId,
                      status: "sending",
                      errorMessage: undefined,
                      time: pendingTime,
                      sentAtISO: nowIso,
                    }
                  : m,
              )
            : [
                ...chat.messages,
                {
                  id: optimisticMessageId,
                  clientMessageId,
                  author: "Você",
                  text,
                  time: pendingTime,
                  sentAtISO: nowIso,
                  side: "out" as const,
                  senderType: "agent",
                  status: "sending",
                  provider: currentChat.whatsappConnectionId ? "baileys" : activeProvider,
                  quotedMessageId: quotedMessage?.id || null,
                  quotedMessageSender: quotedMessage?.sender || null,
                  quotedMessageContent: quotedMessage?.content || null,
                },
              ];
          return {
            ...chat,
            lastMessageTime: pendingTime,
            lastMessageAtISO: nowIso,
            messages: nextMessages,
          };
        }),
      );
    }
    let sentTextMessageId: string | undefined;
    let sentTextStatus: string | undefined;
    let sentRenderedText: string | undefined;
    let sentTextSentAtISO: string | undefined;
    const sentAttachmentSentAtISOs: string[] = [];
    const sentAttachmentMessageIds: string[] = [];
    const sentAttachmentStatuses: string[] = [];
    const sentAttachmentMediaContents: string[] = [];

    console.log("[SendMessage Frontend] Diagnóstico de envio:", {
      tenant,
      channel: currentChat?.channel,
      isInternalNote,
      phone: currentChat?.phone,
      targetChatId,
      shouldSendReal,
      quotedMessage,
    });

    if (shouldSendReal) {
      let partAlreadySent = false;

      try {
        // Envia mensagem pelo endpoint unificado /api/whatsapp/send (Baileys ou Meta conforme activeProvider)
        if (text.trim() || metaTemplate) {
          const response = await fetch(`${BACKEND_URL}/api/whatsapp/send`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({
              conversationId: targetChatId,
              text,
              clientMessageId,
              quotedMessageId: quotedMessage?.id || null,
              ...(metaTemplate
                ? {
                    templateName: metaTemplate.name,
                    templateLanguage: metaTemplate.language,
                    templateComponents: metaTemplate.parameters.length
                      ? [
                          {
                            type: "body",
                            parameters: metaTemplate.parameters.map((value) => ({
                              type: "text",
                              text: value,
                            })),
                          },
                        ]
                      : [],
                  }
                : {}),
            }),
          });

          if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            throw Object.assign(
              new Error(errData.error || "Erro na resposta do envio de mensagem"),
              { messageId: errData.messageId, deliveryStatus: errData.status },
            );
          }
          const sendResult = await response.json().catch(() => ({}));
          sentTextMessageId = sendResult.messageId;
          sentTextStatus = sendResult.status;
          sentRenderedText = typeof sendResult.renderedText === "string" ? sendResult.renderedText : undefined;
          sentTextSentAtISO = typeof sendResult.sentAtISO === "string" ? sendResult.sentAtISO : undefined;
          partAlreadySent = true;
        }

        // Enviar anexos via endpoint unificado /api/whatsapp/send (funciona para Baileys e Meta)
        if (attachments && attachments.length > 0) {
          for (const [attachmentIndex, file] of attachments.entries()) {
            try {
              const formData = new FormData();
              formData.append("conversationId", targetChatId);
              formData.append("clientMessageId", `${clientMessageId}-att-${attachmentIndex}`);
              const safeName = (file as any).name || file.name || "arquivo";
              formData.append("file", file, safeName);
              if (quotedMessage?.id) {
                formData.append("quotedMessageId", quotedMessage.id);
              }

              const mediaRes = await fetch(`${BACKEND_URL}/api/whatsapp/send`, {
                method: "POST",
                credentials: "include",
                body: formData,
              });
              if (!mediaRes.ok) {
                const errData = await mediaRes.json().catch(() => ({}));
                throw new Error(errData.error || "Falha ao enviar anexo pelo canal unificado");
              }
              const mediaResult = await mediaRes.json().catch(() => ({}));
              sentAttachmentMessageIds.push(mediaResult.messageId || "");
              sentAttachmentStatuses.push(mediaResult.status || "");
              sentAttachmentMediaContents.push(mediaResult.mediaContent || "");
              sentAttachmentSentAtISOs.push(mediaResult.sentAtISO || "");
              partAlreadySent = true;
            } catch (err) {
              console.error("Falha ao enviar anexo:", err);
              throw err;
            }
          }
        }
      } catch (err: any) {
        if (optimisticMessageId) {
          setConversations((previous) =>
            previous.map((chat) =>
              chat.id === targetChatId
                ? {
                    ...chat,
                    messages: chat.messages.map((message) =>
                      message.id === optimisticMessageId
                        ? {
                            ...message,
                            id: err.messageId || message.id,
                            status: err.deliveryStatus || "unknown",
                            errorMessage: err.message || "Confirmação pendente",
                          }
                        : message,
                    ),
                  }
                : chat,
            ),
          );
        }
        console.error("Falha ao enviar mensagem de WhatsApp pelo backend:", err);
        const friendlyErrMsg =
          formatMetaErrorMessagePt(err?.message) || err?.message || "Conexão falhou";
        toast.error(partAlreadySent
          ? `Envio parcial: ${friendlyErrMsg}. Confira o histórico antes de repetir.`
          : `Erro ao enviar mensagem: ${friendlyErrMsg}`);
        return false;
      }
    } else {
      // Para mensagens internas, outras plataformas ou outros inquilinos (ex: Tecfag), persistir no banco de dados local
      try {
        const noteContext = isInternalNote && !intent
          ? cachedDealContext(tenant!, currentOperatorId!, targetChatId) || await fetchDealContext(tenant!, currentOperatorId!, targetChatId)
          : null;
        const effectiveExpectedVersion = intent?.expectedContextVersion ?? noteContext?.version;
        const effectiveNoteScope = intent?.noteScope || "current";

        if (attachments && attachments.length > 0) {
          for (const [attachmentIndex, file] of attachments.entries()) {
            const formData = new FormData();
            formData.append("conversationId", targetChatId);
            formData.append("senderType", "agent");
            formData.append("senderName", operatorProfile.name || "");
            if (operatorProfile.email) {
              formData.append("senderEmail", operatorProfile.email);
            }
            formData.append("content", attachmentIndex === 0 ? text.trim() : "");
            formData.append("isInternalNote", isInternalNote ? "true" : "false");
            if (effectiveExpectedVersion !== undefined) {
              formData.append("expectedContextVersion", String(effectiveExpectedVersion));
            }
            formData.append("noteScope", effectiveNoteScope);
            formData.append("clientMessageId", `${clientMessageId}-att-${attachmentIndex}`);
            if (attachmentIndex === 0 && quotedMessage?.id) {
              formData.append("quotedMessageId", quotedMessage.id);
              if (quotedMessage.sender) formData.append("quotedMessageSender", quotedMessage.sender);
              if (quotedMessage.content) formData.append("quotedMessageContent", quotedMessage.content);
            }
            const safeName = (file as any).name || file.name || "arquivo";
            formData.append("file", file, safeName);

            const mediaRes = await fetch(`${BACKEND_URL}/api/chats`, {
              method: "POST",
              credentials: "include",
              body: formData,
            });

            if (!mediaRes.ok) {
              const error = await mediaRes.json().catch(() => ({}));
              toast.error(error.error || "Erro ao salvar anexo da anotação interna.");
              if (mediaRes.status === 409) window.dispatchEvent(new Event("conversation-deal-context-changed"));
              return false;
            }
            const savedMediaMsg = await mediaRes.json().catch(() => ({}));
            sentAttachmentMessageIds.push(savedMediaMsg.id || "");
            sentAttachmentStatuses.push("accepted");
            sentAttachmentMediaContents.push(savedMediaMsg.mediaContent || "");
            sentAttachmentSentAtISOs.push(
              typeof savedMediaMsg.sentAtISO === "string" ? savedMediaMsg.sentAtISO : "",
            );
          }
        } else {
          const response = await fetch(`${BACKEND_URL}/api/chats`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({
              tenantId: tenant,
              conversationId: targetChatId,
              senderType: "agent",
              senderName: operatorProfile.name,
              senderEmail: operatorProfile.email,
              content: text,
              isInternalNote,
              expectedContextVersion: effectiveExpectedVersion,
              noteScope: effectiveNoteScope,
              clientMessageId: intent?.id,
              quotedMessageId: quotedMessage?.id || null,
              quotedMessageSender: quotedMessage?.sender || null,
              quotedMessageContent: quotedMessage?.content || null,
            }),
          });

          if (!response.ok) {
            const error = await response.json().catch(() => ({}));
            toast.error(error.error || "Erro ao salvar mensagem local no banco.");
            if (response.status === 409) window.dispatchEvent(new Event("conversation-deal-context-changed"));
            return false;
          }
          const savedMessage = await response.json().catch(() => ({}));
          sentTextMessageId = savedMessage.id;
          sentTextSentAtISO = typeof savedMessage.sentAtISO === "string" ? savedMessage.sentAtISO : undefined;
        }
      } catch (err) {
        console.error("Falha ao salvar mensagem local no banco:", err);
        toast.error("Falha ao salvar mensagem local no banco.");
        return false;
      }
    }

    const latestCurrentChat = conversationsRef.current.find((c) => c.id === targetChatId) || currentChat;
    const baseExistingMsgs = (latestCurrentChat?.messages || []).filter((m) => m.id !== optimisticMessageId);
    const resolvedTextStamp = buildMonotonicMessageTime(baseExistingMsgs, sentTextSentAtISO);
    const now = resolvedTextStamp.time;

    // Mensagem de texto (só adiciona se tiver conteúdo e não tiver sido fundida como legenda em anexo local/interno)
    const messagesToAdd: Message[] = [];
    const captionMergedIntoLocalAttachment = !shouldSendReal && Boolean(attachments && attachments.length > 0);

    // Provedor real do envio: os checks (✓/✓✓/azul) só aparecem para a Meta, que confirma entrega/leitura.
    const sentProvider = shouldSendReal ? activeProvider : null;

    if ((text.trim() || metaTemplate) && !captionMergedIntoLocalAttachment) {
      messagesToAdd.push({
        id: sentTextMessageId || `msg-${Date.now()}`,
        clientMessageId,
        author: isInternalNote ? operatorProfile.name : "Você",
        text: metaTemplate ? sentRenderedText || `[Template Meta: ${metaTemplate.name}]` : text,
        time: resolvedTextStamp.time,
        sentAtISO: resolvedTextStamp.sentAtISO,
        date: resolvedTextStamp.date,
        side: "out",
        senderType: "agent",
        isInternalNote,
        quotedMessageId: quotedMessage?.id || null,
        quotedMessageSender: quotedMessage?.sender || null,
        quotedMessageContent: quotedMessage?.content || null,
        status: sentTextStatus,
        provider: sentProvider,
      });
    }

    // Mensagens de mídia — usa URL persistente do servidor ([MEDIA:...]) sempre que disponível, evitando vazamento de blob: URL
    if (attachments && attachments.length > 0) {
      attachments.forEach((file, i) => {
        const mime = file.type || "application/octet-stream";
        const fileName = file.name || "arquivo";

        let mediaType = "document";
        if (mime.startsWith("image/")) mediaType = "image";
        else if (mime.startsWith("video/")) mediaType = "video";
        else if (mime.startsWith("audio/")) mediaType = "audio";

        const serverMediaContent = sentAttachmentMediaContents[i];
        const fallbackCaption = captionMergedIntoLocalAttachment && i === 0 && text.trim() ? `\n${text.trim()}` : "";
        const mediaText = serverMediaContent
          ? serverMediaContent
          : `[LOCAL_MEDIA:${mediaType}:${URL.createObjectURL(file)}:${fileName}]${fallbackCaption}`;

        const attachQuote = (!text.trim() || captionMergedIntoLocalAttachment) && !metaTemplate && i === 0;
        const attStamp = buildMonotonicMessageTime([...baseExistingMsgs, ...messagesToAdd], sentAttachmentSentAtISOs[i]);

        messagesToAdd.push({
          id: sentAttachmentMessageIds[i] || `msg-media-${Date.now()}-${i}`,
          clientMessageId: `${clientMessageId}-att-${i}`,
          author: isInternalNote ? operatorProfile.name : "Você",
          text: mediaText,
          time: attStamp.time,
          sentAtISO: attStamp.sentAtISO,
          date: attStamp.date,
          side: "out",
          senderType: "agent",
          isInternalNote,
          quotedMessageId: attachQuote ? quotedMessage?.id || null : null,
          quotedMessageSender: attachQuote ? quotedMessage?.sender || null : null,
          quotedMessageContent: attachQuote ? quotedMessage?.content || null : null,
          status: sentAttachmentStatuses[i] || undefined,
          provider: sentProvider,
        });
      });
    }

    const latestAddedStamp = messagesToAdd.at(-1);
    const finalLastTime = latestAddedStamp?.time || now;
    const finalLastIso = latestAddedStamp?.sentAtISO || resolvedTextStamp.sentAtISO;

    setConversations((prev) =>
      prev.map((c) => {
        if (c.id === targetChatId) {
          // Atualiza in-place para manter a mesma chave e evitar unmount/re-animação do balão
          let optimisticUpdated = false;
          const updatedMessages = c.messages.map((m) => {
            if (optimisticMessageId && (m.id === optimisticMessageId || m.clientMessageId === clientMessageId)) {
              optimisticUpdated = true;
              return {
                ...m,
                id: sentTextMessageId || m.id,
                clientMessageId,
                status: sentTextStatus || "sent",
                errorMessage: undefined,
                sentAtISO: resolvedTextStamp.sentAtISO,
                time: resolvedTextStamp.time,
                date: resolvedTextStamp.date,
                provider: sentProvider,
              };
            }
            return m;
          });

          if (optimisticUpdated) {
            const extraMessages = messagesToAdd.filter(
              (msg) =>
                msg.id !== sentTextMessageId &&
                !updatedMessages.some(
                  (m) => m.id === msg.id || (msg.clientMessageId && m.clientMessageId === msg.clientMessageId),
                ),
            );
            return {
              ...c,
              lastMessageTime: finalLastTime,
              lastMessageAtISO: finalLastIso,
              ...(isInternalNote
                ? {}
                : {
                    supervisorAttention: null,
                    pendingQueueReason: null,
                    pendingTransferAtISO: null,
                  }),
              messages: extraMessages.length > 0 ? [...updatedMessages, ...extraMessages] : updatedMessages,
            };
          }

          const existingMessages = optimisticMessageId
            ? c.messages.filter((message) => message.id !== optimisticMessageId)
            : c.messages;
          return {
            ...c,
            ...(isInternalNote
              ? {}
              : {
                  lastMessageTime: finalLastTime,
                  lastMessageAtISO: finalLastIso,
                  supervisorAttention: null,
                  pendingQueueReason: null,
                  pendingTransferAtISO: null,
                }),
            messages: [
              ...existingMessages,
              ...messagesToAdd.filter(
                (message) =>
                  !existingMessages.some(
                    (existing) =>
                      existing.id === message.id ||
                      (message.clientMessageId && existing.clientMessageId === message.clientMessageId),
                  ),
              ),
            ],
          };
        }
        return c;
      }),
    );
    if (!isInternalNote) {
      setIncomingSupervisorAlerts((prev) =>
        removeSupervisorAttentionAlert(prev, { conversationId: targetChatId }),
      );
      scheduleRefreshPendingQueueCount();
    }
    return true;
  };

  const dismissPendingMessage = useCallback((chatId: string, messageIdOrClientId: string) => {
    const cleanKey = String(messageIdOrClientId || "").trim();
    if (!chatId || !cleanKey) return;
    const rawClientId = cleanKey.startsWith("pending-") ? cleanKey.slice("pending-".length) : cleanKey;
    const pendingId = cleanKey.startsWith("pending-") ? cleanKey : `pending-${cleanKey}`;
    setConversations((previous) =>
      previous.map((chat) =>
        chat.id === chatId
          ? {
              ...chat,
              messages: chat.messages.filter(
                (msg) =>
                  !(
                    msg.id.startsWith("pending-") &&
                    (msg.id === pendingId || msg.clientMessageId === rawClientId)
                  ),
              ),
            }
          : chat,
      ),
    );
  }, []);

  const captureChat = async (id: string) => {
    const previousState = conversationsRef.current.find((c) => c.id === id);
    const isTakingFromAnother =
      previousState?.queue !== "finalizados" &&
      !!previousState?.operatorId &&
      previousState.operatorId !== currentOperatorId;
    if (!previousState || (isTakingFromAnother
      ? sessionRole !== "admin" && !sessionPermissions?.chat.canOverrideChat
      : sessionRole !== "admin" && !sessionPermissions?.chat.canCaptureChat)) {
      toast.error("Sem permissão para assumir este atendimento.");
      return;
    }

    const textLog = `CONVERSA INICIADA POR ${operatorProfile.name.toUpperCase()}`;
    try {
      const res = await fetch(`${BACKEND_URL}/api/chats/update-queue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          conversationId: id,
          queueState: "meus",
          operatorId: currentOperatorId,
          systemMessageText: textLog,
          expectedVersion: previousState?.version ?? 1,
        }),
      });

      if (res.status === 409) {
        toast.error("Este atendimento mudou. Atualizei o responsável; tente novamente se ainda tiver permissão.");
        await refreshConversations(id);
        return;
      }

      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        throw new Error(error.error || `HTTP ${res.status}`);
      }
      const updated = await res.json();
      const targetConvId = updated.conversationId || id;
      const redirected = Boolean(updated.redirected && targetConvId !== id);
      const capturedContactId = updated.contactId || previousState?.contactId;
      const nextWalletOpId = updated.walletOperatorId ?? updated.operatorId ?? currentOperatorId;
      setConversations((prev) =>
        prev.map((c) => {
          if (redirected && c.id === id) {
            return {
              ...c,
              queue: "finalizados",
              walletOperatorId: nextWalletOpId,
            };
          }
          if (c.id === targetConvId) {
            return {
              ...c,
              queue: updated.queueState,
              operatorId: updated.operatorId,
              walletOperatorId: nextWalletOpId,
              responsibleName: updated.responsibleName,
              version: updated.version,
            };
          }
          if (capturedContactId && c.contactId === capturedContactId && c.id !== "valentina") {
            return { ...c, walletOperatorId: nextWalletOpId };
          }
          return c;
        }),
      );
      setActiveQueue("meus");
      if (redirected) {
        await refreshConversations(targetConvId).catch((error) =>
          console.warn("Atendimento redirecionado para número dedicado; falha ao recarregar:", error),
        );
        setSelectedChatId(targetConvId);
        if (updated.targetConnectionDisconnected) {
          toast.warning(
            `Atendimento aberto no seu WhatsApp dedicado (${updated.targetConnectionName || "Baileys"}), mas ele está desconectado. Reconecte o QR Code para enviar.`,
          );
        } else if (updated.targetConnectionName) {
          toast.success(`Atendimento aberto no seu WhatsApp dedicado (${updated.targetConnectionName}).`);
        }
      } else {
        setSelectedChatId(targetConvId);
        void refreshConversations(targetConvId).catch((error) => console.warn("Atendimento capturado; falha ao atualizar detalhes:", error));
      }
    } catch (err) {
      console.error("[captureChat] Erro ao assumir atendimento:", err);
      toast.error(err instanceof Error ? err.message : "Não foi possível assumir o atendimento.");
    }
  };

  const transferChat = async (
    id: string,
    sectorName: string | null,
    targetOperatorId: string,
    dealSelection?: { dealId: string; expectedVersion: number },
    transferReason?: import("@/lib/crm/manual-transfer-reason").ManualTransferReasonPayload,
  ): Promise<boolean> => {
    const previousState = conversationsRef.current.find((c) => c.id === id);
    const targetOp = targetOperatorId ? operators.find((op) => op.id === targetOperatorId) : null;
    if (!previousState) {
      toast.error("Atendimento não encontrado.");
      return false;
    }
    if (!targetOperatorId || !targetOp) {
      toast.error("Selecione um operador responsável para transferir o atendimento.");
      return false;
    }
    const canTransfer = sessionRole === "admin" || sessionPermissions?.chat.canTransferChat === true;
    const canOverride = sessionRole === "admin" || sessionPermissions?.chat.canOverrideChat === true;
    const isActiveOtherOwner =
      previousState.queue !== "finalizados" &&
      Boolean(previousState.operatorId) &&
      previousState.operatorId !== currentOperatorId;
    if (!canTransfer || (isActiveOtherOwner && !canOverride)) {
      toast.error("Sem permissão para transferir este atendimento.");
      return false;
    }
    const targetQueueState = "meus" as const;
    const targetSector = sectorName ? sectors.find((sector) => sector.name === sectorName) : null;
    const sectorId = sectorName ? (targetSector?.id ?? null) : undefined;
    const textLog = `Atendimento transferido diretamente para ${targetOp.name} por ${operatorProfile.name}.`;
    try {
      const dealContext = cachedDealContext(tenant!, currentOperatorId!, id) || await fetchDealContext(tenant!, currentOperatorId!, id);
      const res = await fetch(`${BACKEND_URL}/api/chats/update-queue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          conversationId: id,
          queueState: targetQueueState,
          operatorId: targetOp.id,
          ...(sectorId !== undefined ? { sectorId } : {}),
          systemMessageText: textLog,
          isTransfer: true,
          ...(transferReason
            ? {
                transferReasonCode: transferReason.reasonCode,
                transferReasonText: transferReason.reasonText,
              }
            : {}),
          expectedContextVersion: dealSelection?.expectedVersion ?? dealContext.version,
          nextDealId: dealSelection?.dealId,
          expectedVersion: previousState?.version ?? 1,
        }),
      });

      if (res.status === 409) {
        const error = await res.json().catch(() => ({}));
        toast.error(error.error || "Este atendimento mudou. Confira a negociação e tente novamente.");
        window.dispatchEvent(new Event("conversation-deal-context-changed"));
        await refreshConversations(id);
        return false;
      }

      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        throw new Error(error.error || `HTTP ${res.status}`);
      }
      const updated = await res.json();
      const targetConvId = updated.conversationId || id;
      const redirected = Boolean(updated.redirected && targetConvId !== id);
      const transferredContactId = updated.contactId || previousState?.contactId;
      const nextTransferWalletId =
        updated.walletOperatorId !== undefined
          ? updated.walletOperatorId
          : targetQueueState === "meus" && updated.operatorId
            ? updated.operatorId
            : undefined;
      setConversations((prev) =>
        prev.map((chat) => {
          if (redirected && chat.id === id) {
            return {
              ...chat,
              queue: "finalizados",
              ...(nextTransferWalletId !== undefined ? { walletOperatorId: nextTransferWalletId } : {}),
            };
          }
          if (chat.id === targetConvId) {
            return {
              ...chat,
              queue: updated.queueState,
              operatorId: updated.operatorId,
              ...(nextTransferWalletId !== undefined ? { walletOperatorId: nextTransferWalletId } : {}),
              responsibleName: updated.responsibleName,
              sectorId: updated.sectorId,
              sectorName: sectorName || chat.sectorName,
              version: updated.version,
            };
          }
          if (
            nextTransferWalletId !== undefined &&
            transferredContactId &&
            chat.contactId === transferredContactId &&
            chat.id !== "valentina"
          ) {
            return { ...chat, walletOperatorId: nextTransferWalletId };
          }
          return chat;
        }),
      );
      const transferRules = conversationReadRules({
        tenantId: tenant ?? "",
        operator: { id: currentOperatorId, role: sessionRole ?? undefined },
        permissions: sessionPermissions ?? undefined,
      });
      if (transferRules.canViewAllTab) {
        setActiveQueue("todos");
        setSelectedChatId(redirected ? (updated.whatsappConnectionId && targetOp?.id !== currentOperatorId ? id : targetConvId) : id);
      } else {
        setSelectedChatId(targetOp.id === currentOperatorId ? (redirected ? targetConvId : id) : null);
      }
      scheduleRefreshPendingQueueCount();
      void refreshConversations(redirected ? targetConvId : id).catch((error) => console.warn("Atendimento transferido; falha ao recarregar o histórico:", error));
      const channelSuffix = updated.targetConnectionName
        ? ` (WhatsApp dedicado: ${updated.targetConnectionName})`
        : redirected
          ? " (WhatsApp Oficial)"
          : "";
      if (updated.targetConnectionDisconnected) {
        toast.warning(
          `Atendimento transferido para ${targetOp.name}${channelSuffix}. Atenção: o WhatsApp dedicado do destino está desconectado no momento.`,
        );
      } else {
        toast.success(`Atendimento transferido para ${targetOp.name}${channelSuffix}.`);
      }
      window.dispatchEvent(new Event("conversation-deal-context-changed"));
      return true;
    } catch (err) {
      console.error("[transferChat] Erro ao transferir atendimento:", err);
      toast.error(err instanceof Error ? err.message : "Não foi possível transferir o atendimento.");
      return false;
    }
  };

  const finishChat = async (id: string) => {
    const textLog = "Conversa encerrada e movida para Finalizados.";
    const previousState = conversationsRef.current.find((c) => c.id === id);

    setConversations((prev) =>
      prev.map((c) => {
        if (c.id === id) {
          const systemMsg: Message = {
            id: `sys-${Date.now()}`,
            author: "Sistema",
            text: textLog,
            time: new Date().toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "America/Sao_Paulo",
            }),
            side: "out",
            isInternalNote: true,
          };
          return {
            ...c,
            queue: "finalizados",
            responsibleName: "Finalizado",
            pendingQueueReason: null,
            pendingTransferAtISO: null,
            messages: [...c.messages, systemMsg],
          };
        }
        return c;
      })
    );
    const finishRules = conversationReadRules({
      tenantId: tenant ?? "",
      operator: { id: currentOperatorId, role: sessionRole ?? undefined },
      permissions: sessionPermissions ?? undefined,
    });
    if (finishRules.queues.includes("finalizados")) {
      setActiveQueue("finalizados");
      setSelectedChatId(id);
    } else {
      setSelectedChatId(null);
    }
    scheduleRefreshPendingQueueCount();

    try {
      let expectedContextVersion: number | undefined;
      if (tenant && currentOperatorId) {
        try {
          const dealContext =
            cachedDealContext(tenant, currentOperatorId, id) ||
            (await fetchDealContext(tenant, currentOperatorId, id));
          expectedContextVersion = dealContext?.version;
        } catch {
          // Finalizar conversa não depende de negociação vinculada ou contexto CRM
        }
      }
      const res = await fetch(`${BACKEND_URL}/api/chats/update-queue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          conversationId: id,
          queueState: "finalizados",
          ...(expectedContextVersion !== undefined ? { expectedContextVersion } : {}),
          systemMessageText: textLog,
          expectedVersion: previousState?.version ?? 1,
        }),
      });

      if (res.status === 409) {
        console.warn("[finishChat] Conflito: chat já foi finalizado ou alterado por outro operador.");
        const error = await res.json().catch(() => ({}));
        toast.error(error.error || "O atendimento foi modificado por outro operador. Tente novamente.");
        window.dispatchEvent(new Event("conversation-deal-context-changed"));
        if (previousState) {
          setConversations((prev) =>
            prev.map((c) => (c.id === id ? { ...previousState } : c))
          );
        }
        setSelectedChatId(null);
        return;
      }

      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        throw new Error(error.error || `HTTP ${res.status}`);
      }
      const updated = await res.json();
      invalidateDealContextCache(id);
      window.dispatchEvent(new Event("conversation-deal-context-changed"));
      setConversations((prev) =>
        prev.map((c) => (c.id === id ? { ...c, version: updated.version } : c)),
      );
    } catch (err) {
      console.error("Erro ao persistir encerramento de chat no DB:", err);
      toast.error(err instanceof Error ? err.message : "Não foi possível finalizar o atendimento.");
      if (previousState) {
        setConversations((prev) =>
          prev.map((c) => (c.id === id ? { ...previousState } : c))
        );
      }
    }
  };

  const logSystemEvent = async (chatId: string, eventText: string) => {
    const now = new Date().toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "America/Sao_Paulo",
    });
    const systemMsg: Message = {
      id: `sys-${Date.now()}`,
      author: "Sistema",
      text: eventText,
      time: now,
      side: "out",
      isInternalNote: true,
      senderType: "system",
    };

    setConversations((prev) =>
      prev.map((c) => {
        if (c.id === chatId) {
          return {
            ...c,
            lastMessageTime: now,
            messages: [...c.messages, systemMsg],
          };
        }
        return c;
      })
    );

    try {
      await fetch(`${BACKEND_URL}/api/chats`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: tenant,
          conversationId: chatId,
          senderType: "system",
          senderName: "Sistema",
          content: eventText,
          isInternalNote: true,
        }),
      });
    } catch (err) {
      console.error("Erro ao salvar log de evento no banco:", err);
    }
  };

  const updateTags = async (id: string, tags: string[]) => {
    // 1. Atualizar estado local imediatamente
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, tags } : c))
    );

    // 2. Obter contactId e persistir no banco de dados via API
    const conv = rawConversations.find((c) => c.id === id);
    const contactId = (conv as any)?.contactId as string | undefined;

    if (!contactId) {
      console.warn("[updateTags] Sem contactId para conversa:", id);
      return;
    }

    try {
      const res = await fetch(`${BACKEND_URL}/api/contacts/${contactId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Attendance-Conversation": id },
        body: JSON.stringify({ tags }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        console.error("[updateTags] Erro ao persistir tags:", err);
      } else {
        console.log("[updateTags] Tags persistidas com sucesso para o contato:", contactId);
      }
    } catch (e) {
      console.error("[updateTags] Falha ao enviar requisição de tags:", e);
    }
  };

  const markAsRead = (id: string) => {
    const targetChat = conversationsRef.current.find((chat) => chat.id === id);
    if (!targetChat || targetChat.unreadCount <= 0) return;
    if (
      id !== "valentina" &&
      (targetChat.lookupReadOnly ||
        targetChat.queue !== "meus" ||
        targetChat.operatorId !== currentOperatorIdRef.current)
    ) {
      return;
    }
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, unreadCount: 0 } : c))
    );

    if (id === "valentina") return;

    // Persistir no banco de dados via PATCH
    fetch(`${BACKEND_URL}/api/chats`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ conversationId: id, unreadCount: 0 }),
    }).catch((e) => {
      console.error("[markAsRead] Falha ao atualizar unreadCount no servidor:", e);
    });
  };

  // Zera automaticamente o contador de não lidas do Fagner/Valentina quando o operador abre o chat
  useEffect(() => {
    if (selectedChatId === "valentina" && activeView === "chat") {
      setConversations((prev) =>
        prev.some((c) => c.id === "valentina" && (c.unreadCount || 0) > 0)
          ? prev.map((c) => (c.id === "valentina" ? { ...c, unreadCount: 0 } : c))
          : prev
      );
    }
  }, [selectedChatId, activeView, setConversations]);

  const markAsUnread = (id: string) => {
    const targetChat = conversationsRef.current.find((chat) => chat.id === id);
    if (
      id !== "valentina" &&
      (!targetChat ||
        targetChat.lookupReadOnly ||
        targetChat.queue !== "meus" ||
        targetChat.operatorId !== currentOperatorIdRef.current)
    ) {
      return;
    }
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, unreadCount: Math.max(c.unreadCount, 1) } : c))
    );

    if (id === "valentina") return;

    // Persistir no banco de dados via PATCH
    fetch(`${BACKEND_URL}/api/chats`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ conversationId: id, unreadCount: 1 }),
    }).catch((e) => {
      console.error("[markAsUnread] Falha ao atualizar unreadCount no servidor:", e);
    });
  };

  const pinChat = (id: string) => {
    setConversations((prev) => {
      const updated = prev.map((c) => (c.id === id ? { ...c, pinned: !(c as any).pinned } : c));
      
      // Persistir no localStorage
      const pinnedKey = `pinned_chats_${currentOperatorId || "global"}`;
      const nextPinnedIds = updated.filter((c) => (c as any).pinned).map((c) => c.id);
      try {
        localStorage.setItem(pinnedKey, JSON.stringify(nextPinnedIds));
      } catch (e) {
        console.error("Erro ao salvar pinned_chats no localStorage:", e);
      }
      
      return updated;
    });
  };

  const toggleReaction = useCallback(async (conversationId: string, messageId: string, emoji: string) => {
    // 1. Atualização otimista imediata na conversa ativa
    setConversations((prev) =>
      prev.map((c) =>
        c.id !== conversationId
          ? c
          : {
              ...c,
              messages: c.messages.map((m) => {
                if (m.id !== messageId) return m;
                const existing = m.reactions || [];
                const filtered = existing.filter((r) => r.from !== "operator");
                const nextReactions = emoji
                  ? [...filtered, { emoji, from: "operator" }]
                  : filtered;
                return { ...m, reactions: nextReactions };
              }),
            }
      )
    );

    // 2. Dispara requisição ao servidor para persistir e propagar via Meta/Baileys
    try {
      await fetch(`${BACKEND_URL}/api/whatsapp/react`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ conversationId, messageId, emoji }),
      });
    } catch (err) {
      console.error("[useChatState.toggleReaction] Erro ao enviar reação:", err);
    }
  }, []);

  const updateClientInfo = async (
    id: string,
    fields: Partial<Pick<Conversation, "name" | "phone" | "email">> & {
      accountId?: string | null;
      phones?: import("@/lib/contact-phone-types").ContactPhoneInput[];
      emails?: string[];
    },
  ) => {
    const conv = rawConversations.find((c) => c.id === id);
    const contactId = ((conv as any)?.contactId as string | undefined) || (id.startsWith("cont-") ? id : undefined);

    const nextInitials =
      typeof fields.name === "string" && fields.name.trim()
        ? fields.name
            .trim()
            .split(/\s+/)
            .slice(0, 2)
            .map((part) => part[0]?.toUpperCase() || "")
            .join("") || "C"
        : undefined;

    // 1. Atualiza estado local imediatamente (optimistic update) em todas as conversas do contato
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== id && (!contactId || c.contactId !== contactId)) return c;
        const { phones: _ignoredPhones, emails: _ignoredEmails, ...restFields } = fields;
        const shouldUpdatePhone = c.id === id || !c.contactPhoneId;
        const safeFields = shouldUpdatePhone
          ? restFields
          : { ...restFields, ...(restFields.phone !== undefined ? { phone: c.phone } : {}) };
        return {
          ...c,
          ...safeFields,
          ...(nextInitials ? { initials: nextInitials } : {}),
        };
      })
    );

    // 2. Persiste no banco via API usando o contactId da conversa
    if (!contactId) {
      throw new Error("Contato do atendimento não encontrado.");
    }

    try {
      const isOwnedActiveAttendance =
        conv?.queue === "meus" &&
        Boolean(currentOperatorId) &&
        conv?.operatorId === currentOperatorId;

      let res = await fetch(`${BACKEND_URL}/api/contacts/${encodeURIComponent(contactId)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...(isOwnedActiveAttendance ? { "X-Attendance-Conversation": id } : {}),
        },
        body: JSON.stringify(fields),
      });

      if (!res.ok && res.status === 403 && isOwnedActiveAttendance) {
        res = await fetch(`${BACKEND_URL}/api/contacts/${encodeURIComponent(contactId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(fields),
        });
      }

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Não foi possível salvar os dados do contato.");
      } else {
        const data = await res.json().catch(() => ({}));
        const updatedPhones = data?.contact?.phones;
        if (Array.isArray(updatedPhones)) {
          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== id && c.contactId !== contactId) return c;
              const matched = c.contactPhoneId
                ? updatedPhones.find((p: any) => p.id === c.contactPhoneId)
                : updatedPhones.find((p: any) => p.isPrimary) || updatedPhones[0];
              return {
                ...c,
                contactPhones: updatedPhones,
                ...(matched?.phone ? { phone: matched.phone, phoneType: matched.type || null } : {}),
              };
            }),
          );
        }
        console.log("[updateClientInfo] Contato atualizado com sucesso:", contactId);
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("crm-deals-changed"));
        }
      }
    } catch (e) {
      console.error("[updateClientInfo] Falha na requisição:", e);
      throw e;
    }
  };

  const updateContactWallet = async (
    contactId: string,
    walletOperatorId: string | null,
    targetOperatorId?: string | null,
    transferReason?: import("@/lib/crm/manual-transfer-reason").ManualTransferReasonPayload,
  ) => {
    // 1. Identifica a conversa ativa do contato (não finalizada) antes de alterar o estado
    const activeConversation = conversations.find(
      (c) =>
        (c.contactId === contactId || c.id === contactId) &&
        c.queue !== "finalizados"
    );

    // Determina o novo estado da fila com base no operador-alvo
    const targetOp = targetOperatorId
      ? operators.find((o) => o.id === targetOperatorId)
      : null;
    const newQueueState = targetOp ? "meus" : walletOperatorId ? "fila" : "fila";
    const logText = targetOp
      ? `Carteira transferida para ${targetOp.name}. Atendimento movido automaticamente.`
      : walletOperatorId
      ? `Cliente adicionado à carteira.`
      : `Cliente removido da carteira. Atendimento retornou para a fila.`;

    // 2. Optimistic update: carteira + conversa ativa (se existir)
    setConversations((prev) =>
      prev.map((c) => {
        const isContact = c.contactId === contactId || c.id === contactId;
        if (!isContact) return c;

        const isActive = c.queue !== "finalizados";
        if (isActive && activeConversation && c.id === activeConversation.id) {
          const systemMsg: Message = {
            id: `sys-${Date.now()}`,
            author: "Sistema",
            text: logText,
            time: new Date().toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "America/Sao_Paulo",
            }),
            side: "out",
            isInternalNote: true,
          };
          return {
            ...c,
            walletOperatorId,
            operatorId: targetOperatorId !== undefined ? targetOperatorId : c.operatorId,
            queue: newQueueState,
            messages: [...c.messages, systemMsg],
          };
        }

        return { ...c, walletOperatorId };
      })
    );

    const previousActiveConvState = activeConversation ? { ...activeConversation } : null;

    // 3. Persiste carteira no banco de dados
    try {
      const res = await fetch(`${BACKEND_URL}/api/contacts/update-wallet`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactId, walletOperatorId }),
      });
      if (!res.ok) {
        console.error("[updateContactWallet] Erro ao persistir no DB");
        // Rollback do estado local (ambos carteira e conversa ativa)
        setConversations((prev) =>
          prev.map((c) => {
            const isContact = c.contactId === contactId || c.id === contactId;
            if (!isContact) return c;
            if (previousActiveConvState && c.id === previousActiveConvState.id) {
              return { ...previousActiveConvState };
            }
            return { ...c, walletOperatorId: activeConversation?.walletOperatorId ?? null };
          })
        );
        return;
      }
    } catch (err) {
      console.error("[updateContactWallet] Erro na requisição:", err);
      // Rollback
      setConversations((prev) =>
        prev.map((c) => {
          const isContact = c.contactId === contactId || c.id === contactId;
          if (!isContact) return c;
          if (previousActiveConvState && c.id === previousActiveConvState.id) {
            return { ...previousActiveConvState };
          }
          return { ...c, walletOperatorId: activeConversation?.walletOperatorId ?? null };
        })
      );
      return;
    }

    // 4. Se há conversa ativa e um operador-alvo, sincroniza o atendimento via update-queue
    if (activeConversation && targetOperatorId !== undefined) {
      try {
        const dealContext = cachedDealContext(tenant!, currentOperatorId!, activeConversation.id) || await fetchDealContext(tenant!, currentOperatorId!, activeConversation.id);
        const res = await fetch(`${BACKEND_URL}/api/chats/update-queue`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            conversationId: activeConversation.id,
            expectedContextVersion: dealContext.version,
            queueState: newQueueState,
            operatorId: targetOperatorId,
            systemMessageText: logText,
            isTransfer: true,
            ...(transferReason
              ? {
                  transferReasonCode: transferReason.reasonCode,
                  transferReasonText: transferReason.reasonText,
                }
              : {}),
            expectedVersion: activeConversation.version ?? 1,
          }),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
      } catch (err) {
        console.error("[updateContactWallet] Erro ao sincronizar atendimento:", err);
        // Rollback da parte da conversa
        if (previousActiveConvState) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === previousActiveConvState.id ? { ...previousActiveConvState } : c,
            ),
          );
        }
      }
    }
  };

  const fetchAndUpsertConversation = useCallback(
    async (conversationId: string): Promise<Conversation | null> => {
      const cleanId = conversationId.trim();
      if (!cleanId) return null;
      const response = await fetch(
        `${BACKEND_URL}/api/chats?conversationId=${encodeURIComponent(cleanId)}`,
        { credentials: "include" },
      );
      if (!response.ok) {
        throw new Error("Não foi possível carregar este atendimento.");
      }
      const freshChats = (await response.json()) as Conversation[];
      if (!Array.isArray(freshChats) || freshChats.length === 0) {
        throw new Error("Atendimento não encontrado ou sem permissão de acesso.");
      }
      const fresh = freshChats[0];
      setConversations((previous) => {
        const current = previous.find((item) => item.id === fresh.id);
        const updated = {
          ...fresh,
          pinned: (current as { pinned?: boolean } | undefined)?.pinned || false,
          messages: current
            ? mergeRecentMessages(current.messages, fresh.messages)
            : fresh.messages,
        };
        return current
          ? previous.map((item) => (item.id === fresh.id ? updated : item))
          : [updated, ...previous];
      });
      return fresh;
    },
    [],
  );

  const alignQueueAndFiltersForConversation = useCallback(
    (target: Conversation) => {
      const currentPrincipal = {
        tenantId: tenantRef.current ?? "",
        operator: {
          id: currentOperatorIdRef.current,
          role: sessionRoleRef.current ?? undefined,
          groupId: currentGroup?.id ?? null,
        },
        permissions: sessionPermissionsRef.current ?? undefined,
        accessGroup: currentGroup,
      };
      const readRules = conversationReadRules(currentPrincipal);
      const personalPendingMode = isPersonalPendingQueueEnabled(tenantRef.current);

      let nextQueue: QueueType | null = null;
      if (!matchesActiveQueue(target, activeQueue)) {
        if (
          target.queue === "meus" &&
          target.operatorId === currentOperatorIdRef.current &&
          readRules.queues.includes("meus")
        ) {
          nextQueue = "meus";
        } else if (
          target.queue === "fila" &&
          !personalPendingMode &&
          readRules.queues.includes("fila")
        ) {
          nextQueue = "fila";
        } else if (
          target.queue === "automacao" &&
          readRules.queues.includes("automacao")
        ) {
          nextQueue = "automacao";
        } else if (
          target.queue === "finalizados" &&
          readRules.queues.includes("finalizados")
        ) {
          nextQueue = "finalizados";
        } else if (readRules.canViewAllTab) {
          nextQueue = "todos";
        }
      }

      if (searchQuery) setSearchQuery("");
      if (channelFilter !== "all" && target.channel && target.channel !== channelFilter) {
        setChannelFilter("all");
      }
      if (
        baileysConnectionFilter &&
        (baileysConnectionFilter === "corporate"
          ? Boolean(target.whatsappConnectionId)
          : target.whatsappConnectionId !== baileysConnectionFilter)
      ) {
        setBaileysConnectionFilter(null);
      }

      if (nextQueue && nextQueue !== activeQueue) {
        pendingOpenChatIdRef.current = target.id;
        setActiveQueue(nextQueue);
      }
    },
    [
      activeQueue,
      baileysConnectionFilter,
      channelFilter,
      currentGroup,
      matchesActiveQueue,
      searchQuery,
    ],
  );

  const openConversationInChat = useCallback(
    async (conversationId: string): Promise<boolean> => {
      const cleanId = conversationId?.trim();
      if (!cleanId) return false;

      if (cleanId === "valentina") {
        setSelectedChatId("valentina");
        setActiveView("chat");
        return true;
      }

      pendingOpenChatIdRef.current = cleanId;
      selectedChatIdRef.current = cleanId;
      hydratedAttemptsRef.current.add(cleanId);
      setSelectedChatId(cleanId);
      setActiveView("chat");

      const existing = conversationsRef.current.find((c) => c.id === cleanId);
      if (existing) {
        alignQueueAndFiltersForConversation(existing);
        setHydratingChatId(null);
        return true;
      }

      setHydratingChatId(cleanId);
      try {
        const loaded = await fetchAndUpsertConversation(cleanId);
        if (!loaded) {
          throw new Error("Atendimento não encontrado.");
        }
        if (selectedChatIdRef.current === cleanId) {
          alignQueueAndFiltersForConversation(loaded);
          setSelectedChatId(loaded.id);
        }
        return true;
      } catch (err) {
        if (pendingOpenChatIdRef.current === cleanId) {
          pendingOpenChatIdRef.current = null;
        }
        toast.error(
          err instanceof Error
            ? err.message
            : "Não foi possível abrir este atendimento no Chat.",
        );
        return false;
      } finally {
        setHydratingChatId((prev) => (prev === cleanId ? null : prev));
      }
    },
    [alignQueueAndFiltersForConversation, fetchAndUpsertConversation],
  );

  // Rede de segurança: se qualquer tela definir selectedChatId + activeView="chat" para uma
  // conversa que não está na fatia em memória (top 100), hidrata automaticamente sem cair no limbo.
  useEffect(() => {
    hydratedAttemptsRef.current.clear();
  }, [tenant]);

  useEffect(() => {
    if (!isAuthenticated || !chatListReady || activeView !== "chat") return;
    if (!selectedChatId || selectedChatId === "valentina") {
      if (hydratingChatId) setHydratingChatId(null);
      return;
    }
    if (activeChat) {
      if (hydratingChatId === selectedChatId) setHydratingChatId(null);
      return;
    }
    if (hydratedAttemptsRef.current.has(selectedChatId)) return;
    hydratedAttemptsRef.current.add(selectedChatId);

    let cancelled = false;
    const targetId = selectedChatId;
    pendingOpenChatIdRef.current = targetId;
    setHydratingChatId(targetId);

    void fetchAndUpsertConversation(targetId)
      .then((loaded) => {
        if (cancelled || !loaded) return;
        if (selectedChatIdRef.current === targetId) {
          alignQueueAndFiltersForConversation(loaded);
        }
      })
      .catch(() => {
        if (pendingOpenChatIdRef.current === targetId) {
          pendingOpenChatIdRef.current = null;
        }
      })
      .finally(() => {
        if (!cancelled) {
          setHydratingChatId((prev) => (prev === targetId ? null : prev));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    isAuthenticated,
    chatListReady,
    activeView,
    selectedChatId,
    activeChat,
    hydratingChatId,
    fetchAndUpsertConversation,
    alignQueueAndFiltersForConversation,
  ]);

  const refreshConversations = async (conversationId?: string) => {
    if (conversationId) {
      await fetchAndUpsertConversation(conversationId);
      return;
    }
    const response = await fetch(`${BACKEND_URL}/api/chats?limit=100`, { credentials: "include" });
    if (!response.ok) throw new Error("Não foi possível atualizar os atendimentos.");
    const freshChats = (await response.json()) as Conversation[];
    if (!Array.isArray(freshChats)) throw new Error("Resposta inválida ao atualizar atendimentos.");
    setConversations((previous) => {
      const previousById = new Map(previous.map((item) => [item.id, item]));
      const aiChat = previous.find((item) => item.id === "valentina");
      const freshIds = new Set(freshChats.map((item) => item.id));
      return [
        ...(aiChat ? [aiChat] : []),
        ...freshChats.map((item) => ({
          ...item,
          pinned: (previousById.get(item.id) as any)?.pinned || false,
          messages: previousById.has(item.id)
            ? mergeRecentMessages(previousById.get(item.id)!.messages, item.messages)
            : item.messages,
        })),
        ...previous.filter((item) => item.id !== "valentina" && !freshIds.has(item.id)),
      ];
    });
  };

  const syncConversationMessages = useCallback(
    (conversationId: string, loadedMessages: Message[]) => {
      if (!conversationId || conversationId === "valentina" || !Array.isArray(loadedMessages) || loadedMessages.length === 0) {
        return;
      }
      setConversations((previous) =>
        previous.map((item) => {
          if (item.id !== conversationId) return item;
          const merged = mergeRecentMessages(item.messages, loadedMessages);
          const isAutoDeal = (m?: Message) =>
            Boolean(
              m &&
                /^(?:\[(?:Sistema|Nota)\]\s*)?Negociaç(?:ão|ões) (?:atual|deste atendimento|criada neste atendimento|vinculada)/i.test(
                  (m.text || "").trim(),
                ),
            );
          const isSys = (m?: Message) =>
            Boolean(m && (m.senderType === "system" || m.author === "Sistema"));
          let previewMsg: Message | undefined;
          for (let i = merged.length - 1; i >= 0; i--) {
            if (!isAutoDeal(merged[i]) && !isSys(merged[i])) {
              previewMsg = merged[i];
              break;
            }
          }
          if (!previewMsg) {
            for (let i = merged.length - 1; i >= 0; i--) {
              if (!isAutoDeal(merged[i])) {
                previewMsg = merged[i];
                break;
              }
            }
          }
          if (!previewMsg) previewMsg = merged.at(-1);
          const rawPreviewIso = previewMsg?.isInternalNote
            ? undefined
            : previewMsg?.sentAtISO;
          const existingSortMs = item.lastMessageAtISO ? Date.parse(item.lastMessageAtISO) : NaN;
          const previewSortMs = rawPreviewIso ? Date.parse(rawPreviewIso) : NaN;
          const nextIso =
            Number.isFinite(existingSortMs) &&
            (!Number.isFinite(previewSortMs) || existingSortMs > previewSortMs)
              ? item.lastMessageAtISO
              : rawPreviewIso || item.lastMessageAtISO;
          const nextTime = previewMsg?.sentAtISO
            ? new Date(previewMsg.sentAtISO).toLocaleTimeString("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
                timeZone: "America/Sao_Paulo",
              })
            : nextIso
              ? new Date(nextIso).toLocaleTimeString("pt-BR", {
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: "America/Sao_Paulo",
                })
              : previewMsg?.time || item.lastMessageTime;
          return {
            ...item,
            messages: merged,
            lastMessageTime: nextTime,
            lastMessageAtISO: nextIso || item.lastMessageAtISO,
          };
        }),
      );
    },
    [setConversations],
  );

  const loadConversationPage = async (
    queue: QueueType,
    cursor?: { before: string; beforeId: string; beforeQueue: "active" | "finalizados" },
    connectionId?: string | null,
  ) => {
    const params = new URLSearchParams({ limit: queue === "meus" ? "150" : "100" });
    if (queue !== "todos") params.set("queue", queue);
    if (queue === "meus") params.set("mine", "1");
    if (connectionId) params.set("connectionId", connectionId);
    if (cursor) {
      params.set("before", cursor.before);
      params.set("beforeId", cursor.beforeId);
      if (queue === "todos") params.set("beforeQueue", cursor.beforeQueue);
    }
    const response = await fetch(`${BACKEND_URL}/api/chats?${params}`, { credentials: "include" });
    if (!response.ok) throw new Error("Não foi possível carregar mais atendimentos.");
    const pendingHeader = response.headers.get("X-Pending-Queue-Count");
    if (pendingHeader !== null) {
      const parsedCount = Number(pendingHeader);
      if (Number.isFinite(parsedCount) && parsedCount >= 0) {
        setPendingQueueCount(Math.floor(parsedCount));
      }
    }
    const page = (await response.json()) as Conversation[];
    if (!Array.isArray(page)) throw new Error("Resposta inválida ao carregar atendimentos.");
    if (page.length) {
      const pinnedKey = `pinned_chats_${currentOperatorId || "global"}`;
      let pinnedIds: string[] = [];
      try {
        const stored = typeof window !== "undefined" ? localStorage.getItem(pinnedKey) : null;
        if (stored) pinnedIds = JSON.parse(stored);
      } catch {}
      setConversations((previous) => {
        const pageById = new Map(page.map((chat) => [chat.id, chat]));
        const updatedExisting = previous.map((chat) => {
          const fresh = pageById.get(chat.id);
          if (!fresh) return chat;
          return {
            ...chat,
            pendingQueueReason: fresh.pendingQueueReason ?? null,
            pendingTransferAtISO: fresh.pendingTransferAtISO ?? null,
          };
        });
        const known = new Set(previous.map((chat) => chat.id));
        const additions = page
          .filter((chat) => !known.has(chat.id))
          .map((chat) => ({ ...chat, pinned: pinnedIds.includes(chat.id) }));
        return additions.length ? [...updatedExisting, ...additions] : updatedExisting;
      });
    }
    const last = page.at(-1);
    const cursorIso = last?.cursorAtISO || last?.lastMessageAtISO;
    const nextCursor =
      response.headers.get("X-Has-More") === "1" && cursorIso
        ? {
            before: cursorIso,
            beforeId: last.id,
            beforeQueue:
              last.queue === "finalizados" ? ("finalizados" as const) : ("active" as const),
          }
        : null;
    return { nextCursor };
  };
  refreshAssignedChatRef.current = refreshConversations;

  const createContact = async (
    name: string,
    phone: string,
    email: string,
    accountId: string | null,
    channel: Channel,
    dealInput: ContactDealInput,
    customFields?: Record<string, unknown>,
    phones?: import("@/lib/contact-phone-types").ContactPhoneInput[],
    emails?: string[],
  ) => {
    const response = await fetch(`${BACKEND_URL}/api/contacts`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        phone,
        ...(Array.isArray(phones) && phones.length > 0 ? { phones } : {}),
        email,
        ...(Array.isArray(emails) && emails.length > 0 ? { emails } : {}),
        accountId,
        channel,
        customFields,
        ...dealInput,
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(result.error || "Não foi possível criar o contato."), { code: result.code, contactId: result.contactId, contact: result.contact });
    let chatReady = false;
    try {
      await refreshConversations(result.conversationId);
      chatReady = true;
    } catch (error) {
      console.warn("Contato criado, mas a lista de atendimentos não atualizou:", error);
    }
    if (chatReady) setSelectedChatId(result.conversationId);
    const queueState: QueueType = result.queueState === "fila" ? "fila" : "meus";
    return { contactId: result.contactId as string, conversationId: result.conversationId as string, chatReady, queueState };
  };

  const disconnectBaileys = async () => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    try {
      await fetch(`${BACKEND_URL}/api/baileys/disconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: tenant }),
      });
    } catch (e) {
      console.error("Erro ao desconectar do Baileys no backend:", e);
    }

    setBaileysConfig({
      status: "disconnected",
      pairedPhone: "",
      qrCodeUrl: "",
    });
  };
  // Subscrever presença no Baileys quando o operador seleciona um chat ativo (exceto chat interno da IA)
  useEffect(() => {
    if (!selectedChatId || selectedChatId === "valentina") return;
    const currentChat = conversationsRef.current.find((c) => c.id === selectedChatId);
    const hasNumericPhone = Boolean(currentChat?.phone && /\d{8,}/.test(currentChat.phone));
    if (currentChat && hasNumericPhone && (currentChat.channel === "whatsapp" || !currentChat.channel)) {
      fetch(`${BACKEND_URL}/api/baileys/presence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: currentChat.id }),
      }).catch(() => {});
    }
  }, [selectedChatId, tenant]);

  // Auto-limpar estados de "digitando" / "gravando" antigos (> 5s) caso evento 'paused' falhe
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      setClientTypingStatus((prev) => {
        let changed = false;
        const updated = { ...prev };
        for (const [key, value] of Object.entries(updated)) {
          if (value && now - value.timestamp > 5000) {
            updated[key] = null;
            changed = true;
          }
        }
        return changed ? updated : prev;
      });
      setOperatorTypingStatus((prev) => {
        let changed = false;
        const updated = { ...prev };
        for (const [key, value] of Object.entries(updated)) {
          if (value && now - value.timestamp > 6000) {
            updated[key] = null;
            changed = true;
          }
        }
        return changed ? updated : prev;
      });
    }, 2000);
    return () => clearInterval(interval);
  }, []);

  // ── Extração do processador de eventos SSE recebidos ─────────────────────
  const handleIncomingSseEvent = useCallback(
    (data: any) => {
      try {
        if (!data) return;

        if (data.type === "access_changed") {
          setConversations([]);
          setSelectedChatId(null);
          window.location.reload();
          return;
        }

        if (data.type === "whatsapp_connection_status") {
          window.dispatchEvent(
            new CustomEvent("whatsapp:connections-changed", { detail: data }),
          );
          return;
        }

        if (data.type === "status") {
          if (activeProvider === "baileys") {
          setBaileysConfig((prev) => ({
            ...prev,
            status: data.status,
            pairedPhone: data.phone ? `+${data.phone}` : prev.pairedPhone,
            qrCodeUrl: data.status === "qr_ready" ? prev.qrCodeUrl : "",
          }));

          // Ao conectar, sincroniza fotos de contatos sem avatar em background
          if (data.status === "connected") {
            const tenantId = tenantRef.current;
            fetch(`${BACKEND_URL}/api/baileys/sync-avatars`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ tenantId }),
            })
              .then((r) => r.json())
              .then((result) =>
                console.log(`[sync-avatars] ${result.updated} fotos sincronizadas, ${result.failed} sem foto`)
              )
              .catch(() => {});
          }
        } else if (activeProvider === "meta") {
          setMetaConfig((prev) => ({
            ...prev,
            status: data.status === "connected" ? "connected" : "disconnected",
          }));
        }
        } else if (data.type === "channel_switched" && data.provider) {
          console.log(`[SSE] Provedor alternado via servidor para '${data.provider}'`);
          setActiveProvider(data.provider);
          updateDocumentTitle(tenantRef.current, data.provider);
        } else if (data.type === "qr" && activeProvider === "baileys") {
          QRCode.toDataURL(data.qr, { width: 250, margin: 1, errorCorrectionLevel: "M" })
          .then((qrUrl) => {
            setBaileysConfig((prev) => ({
              ...prev,
              status: "qr_ready",
              qrCodeUrl: qrUrl,
            }));
          })
          .catch((err) => {
            console.error("[QRCode] Erro ao gerar QR Code local:", err);
          });
        } else if (data.type === "error" && activeProvider === "baileys") {
          const message = data.message || "Falha ao iniciar a conexão WhatsApp.";
          console.error("[Baileys]", message);
          toast.error(message);
          setBaileysConfig((prev) => ({ ...prev, status: "disconnected", qrCodeUrl: "" }));
        } else if (data.type === "contact_avatar") {
          setConversations((prev) =>
          prev.map((c) => {
            const matchById = data.contactId && c.id.includes(data.contactId);
            const matchByPhone = c.phone && data.phone &&
              c.phone.replace(/\D/g, "").endsWith(data.phone.replace(/\D/g, "").slice(-8));
            return matchById || matchByPhone
              ? { ...c, avatar: data.avatar }
              : c;
          })
        );
        } else if (data.type === "chat_updated" && data.chat) {
          const updatedChat = data.chat;
          setConversations((prev) =>
          prev.map((c) => {
            if (c.id === updatedChat.id) {
              return {
                ...c,
                queue: updatedChat.queue || c.queue,
                operatorId: updatedChat.operatorId !== undefined ? updatedChat.operatorId : c.operatorId,
                walletOperatorId: updatedChat.walletOperatorId !== undefined ? updatedChat.walletOperatorId : c.walletOperatorId,
                responsibleName: updatedChat.responsibleName || c.responsibleName,
              };
            }
            return c;
          })
        );
        } else if (data.type === "presence_update" && data.id) {
          const presenceId = data.id;
          let lastState: string | undefined;

          if (data.presences) {
          const pObj = data.presences[presenceId] || Object.values(data.presences)[0];
          if (pObj && typeof pObj === "object") {
            lastState = (pObj as any).lastKnownPresence || (pObj as any).presence || (pObj as any).state;
          }
        }

          setClientTypingStatus((prev) => {
          const cleanPresence = presenceId.replace(/\D/g, "");
          const targetConv = conversationsRef.current.find((c) => {
            if (data.conversationId) return c.id === data.conversationId;
            if (c.whatsappConnectionId) return false;
            if (!c.phone) return false;
            const cleanPhone = c.phone.replace(/\D/g, "");
            if (!cleanPresence || !cleanPhone) return false;
            const last8Presence = cleanPresence.slice(-8);
            const last8Phone = cleanPhone.slice(-8);
            return last8Presence === last8Phone || c.id === presenceId;
          });

          if (!targetConv) return prev;

          const isTyping = lastState === "composing" || lastState === "recording";
          const currentTyping = prev[targetConv.id];

          // Se já está nulo e não está digitando, não re-renderiza
          if (!isTyping && !currentTyping) return prev;

          // Se já está com o mesmo status há menos de 2 segundos, não re-renderiza
          if (isTyping && currentTyping && currentTyping.status === lastState && Date.now() - currentTyping.timestamp < 2000) {
            return prev;
          }

          if (isTyping) {
            return { ...prev, [targetConv.id]: { status: lastState as "composing" | "recording", timestamp: Date.now() } };
          } else {
            return { ...prev, [targetConv.id]: null };
          }
        });
        } else if (data.type === "contact_updated") {
          const contactId = data.contact?.id || data.contactId;
          if (contactId && data.contact) {
            const incomingPhones = Array.isArray(data.contact.phones) ? data.contact.phones : undefined;
            setConversations((prev) =>
              prev.map((c) => {
                if (c.contactId !== contactId && c.id !== contactId) return c;
                const nextName =
                  typeof data.contact.name === "string" && data.contact.name.trim()
                    ? data.contact.name.trim()
                    : c.name;
                const nextInitials =
                  nextName
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((p: string) => p[0]?.toUpperCase() || "")
                    .join("") || c.initials;
                const matchedPhoneItem =
                  incomingPhones && c.contactPhoneId
                    ? incomingPhones.find((p: any) => p.id === c.contactPhoneId)
                    : undefined;
                const nextPhone = matchedPhoneItem
                  ? matchedPhoneItem.phone
                  : !c.contactPhoneId && data.contact.phone !== undefined
                    ? data.contact.phone || ""
                    : c.phone;
                return {
                  ...c,
                  name: nextName,
                  initials: nextInitials,
                  phone: nextPhone,
                  ...(incomingPhones ? { contactPhones: incomingPhones } : {}),
                  ...(data.contact.email !== undefined ? { email: data.contact.email || "" } : {}),
                };
              }),
            );
          }
          const matchingConversations = conversationsRef.current.filter((chat) => chat.contactId === contactId);
          for (const chat of matchingConversations) {
            void refreshAssignedChatRef.current(chat.id).catch((error) =>
              console.warn("Falha ao atualizar contato da conversa:", error)
            );
          }
        } else if (data.type === "message") {
          const { message } = data;

          if (message?.conversationId) {
            setClientTypingStatus((prev) => ({ ...prev, [message.conversationId]: null }));
            if (message.senderType !== "client") {
              setOperatorTypingStatus((prev) =>
                prev[message.conversationId] ? { ...prev, [message.conversationId]: null } : prev,
              );
            }
          }

          const currentOperatorId = currentOperatorIdRef.current;
          const selectedChatId = selectedChatIdRef.current;
          const currentConvs = conversationsRef.current;

          const existingConv = currentConvs.find((c) => c.id === message.conversationId);
          const operatorId =
            message.operatorId !== undefined
              ? message.operatorId
              : existingConv
                ? existingConv.operatorId
                : null;

          const queueState =
            message.queue !== undefined ? message.queue : existingConv ? existingConv.queue : null;

          const walletOperatorId =
            message.walletOperatorId !== undefined
              ? message.walletOperatorId
              : existingConv
                ? existingConv.walletOperatorId
                : null;

          const isAssignedToMe = Boolean(currentOperatorId && operatorId === currentOperatorId);
          const isInMyWallet = Boolean(currentOperatorId && walletOperatorId === currentOperatorId);

          const isSupervisorWhisper = Boolean(
            message.isSupervisorWhisper ||
              message.metaDetails?.supervisorWhisper ||
              /\(Supervisão\)/i.test(String(message.senderName || ""))
          );
          const whisperSenderOperatorId =
            message.metaDetails?.attendanceActor?.operatorId || null;
          const explicitWhisperTargetOperatorId =
            message.metaDetails?.targetOperatorId || null;
          const isSentByMe = Boolean(
            currentOperatorId && whisperSenderOperatorId === currentOperatorId
          );
          const isWhisperTargetedToMe = Boolean(
            currentOperatorId &&
              (explicitWhisperTargetOperatorId
                ? explicitWhisperTargetOperatorId === currentOperatorId
                : isAssignedToMe || isInMyWallet)
          );

          // Notificar o operador se o atendimento está com ele ou se é cliente da sua carteira
          const shouldNotify = isAssignedToMe || isInMyWallet;
          const isCurrentOpen = isCurrentlyViewingConversation(message.conversationId);

          const isPairedWithInternalWhisper = Boolean(
            message.metaDetails?.pairedWithInternalWhisper,
          );
          const hasSupervisorAttentionPopup = Boolean(
            message.metaDetails?.hasSupervisorAttentionPopup,
          );

          if (
            isSupervisorWhisper &&
            isWhisperTargetedToMe &&
            !isSentByMe &&
            !isPairedWithInternalWhisper &&
            !hasSupervisorAttentionPopup
          ) {
            playNotificationSound();

            const clientName =
              existingConv?.name || message.contactName || "Atendimento";
            const supervisorName =
              message.metaDetails?.attendanceActor?.name ||
              String(message.senderName || "Supervisão").replace(/\s*\(Supervisão\)\s*$/i, "");
            const whisperText = cleanPlainNotificationText(message.content || "", {
              maxLength: 180,
            });
            const isTecfag = tenantRef.current === "tecfag";

            if (
              typeof window !== "undefined" &&
              "Notification" in window &&
              Notification.permission === "granted" &&
              document.hidden
            ) {
              try {
                const n = new Notification(`Supervisão (${supervisorName}) · ${clientName}`, {
                  body: whisperText,
                  icon: isTecfag ? "/logo_tecfag.png" : "/logo_valem.jpg",
                  tag: `whisper-${message.conversationId}`,
                });
                n.onclick = () => {
                  window.focus();
                  setSelectedChatId(message.conversationId);
                  setActiveView("chat");
                  markAsRead(message.conversationId);
                  n.close();
                };
              } catch (err) {
                console.warn("[Notification] Erro ao disparar notificação de supervisão:", err);
              }
            }

            toast.custom(
              (t) => (
                <div className="flex flex-col gap-2.5 w-[396px] max-w-[calc(100vw-2rem)] bg-card/95 backdrop-blur-xl border border-primary/40 rounded-2xl p-3.5 shadow-card animate-in slide-in-from-top-3 duration-200 border-l-[4px] border-l-primary text-foreground">
                  <div className="flex items-start gap-3">
                    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/15 border border-primary/30 text-primary shadow-2xs">
                      <AlertTriangle className="h-5 w-5" />
                    </div>

                    <div className="flex-1 min-w-0 pr-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="px-1.5 py-0.5 rounded bg-primary text-primary-foreground text-[9px] font-black uppercase tracking-wider shrink-0">
                            Supervisão
                          </span>
                          <p className="text-xs font-extrabold text-foreground truncate">
                            {clientName}
                          </p>
                        </div>
                        <span className="text-[10px] text-muted-foreground font-mono shrink-0">
                          Agora
                        </span>
                      </div>
                      <p className="text-[10px] font-bold text-primary mt-0.5 truncate">
                        Orientação de {supervisorName}
                      </p>
                      <p className="text-[11px] text-foreground line-clamp-3 mt-1 leading-relaxed font-medium">
                        {whisperText}
                      </p>
                    </div>

                    <button
                      onClick={() => toast.dismiss(t)}
                      className="h-6 w-6 grid place-items-center rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer shrink-0 -mt-0.5 -mr-0.5"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
                    <button
                      onClick={() => {
                        setSelectedChatId(message.conversationId);
                        markAsRead(message.conversationId);
                        window.dispatchEvent(
                          new CustomEvent("crm:open-mini-chat", {
                            detail: { conversationId: message.conversationId },
                          }),
                        );
                        toast.dismiss(t);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-muted hover:bg-muted/80 text-foreground border border-border/80 transition shadow-2xs cursor-pointer"
                    >
                      <MessageCircle className="h-3.5 w-3.5 text-primary" />
                      Abrir Mini Chat
                    </button>

                    <button
                      onClick={() => {
                        setSelectedChatId(message.conversationId);
                        setActiveView("chat");
                        markAsRead(message.conversationId);
                        if (
                          typeof window !== "undefined" &&
                          window.location.pathname.startsWith("/crm/deals/")
                        ) {
                          window.location.href = `/?chatId=${message.conversationId}`;
                        }
                        toast.dismiss(t);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-primary hover:bg-primary/90 text-primary-foreground transition shadow-2xs cursor-pointer"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Abrir Atendimento
                    </button>
                  </div>
                </div>
              ),
              {
                id: `whisper-msg-${message.id || message.conversationId}`,
                duration: 12000,
                position: "top-right",
              },
            );
          } else if (shouldNotify && message.senderType === "client" && !isCurrentOpen) {
            // 1. Tocar alerta sonoro cristalino sintetizado
            playNotificationSound();

            const clientName =
              existingConv?.name ||
              (typeof message.contactName === "string" && message.contactName.trim()) ||
              (message.senderType === "client" ? message.senderName : null) ||
              "Cliente";
            const clientAvatar = existingConv?.avatar || message.avatar || "";
            const initials = clientName
            .split(" ")
            .map((w: string) => w[0])
            .join("")
            .toUpperCase()
            .substring(0, 2) || "C";

            let previewText = message.content || "";
            if (previewText.startsWith("[LOCAL_MEDIA:") || previewText.startsWith("[MEDIA:")) {
            if (previewText.includes("image")) previewText = "Imagem";
            else if (previewText.includes("video")) previewText = "Vídeo";
            else if (previewText.includes("audio")) previewText = "Áudio";
            else if (previewText.includes("sticker")) previewText = "Figurinha";
            else if (previewText.includes("document")) {
              const parts = previewText.split(":");
              const rawName = parts[parts.length - 1] || "";
              previewText = rawName.split("]")[0] || "Documento";
            }
          }

            const isTecfag = tenantRef.current === "tecfag";
            const primaryColor = isTecfag ? "#df3d3d" : "#2dc4a0";
            const primarySoftBg = isTecfag ? "#fde8e8" : "#d8f1ea";

            // 2. Disparar notificação nativa do sistema operacional caso a aba esteja em segundo plano
            if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted" && document.hidden) {
            try {
              const n = new Notification(clientName, {
                body: previewText,
                icon: isTecfag ? "/logo_tecfag.png" : "/logo_valem.jpg",
                tag: `chat-${message.conversationId}`,
              });
              n.onclick = () => {
                window.focus();
                setSelectedChatId(message.conversationId);
                setActiveView("chat");
                markAsRead(message.conversationId);
                n.close();
              };
            } catch (err) {
              console.warn("[Notification] Erro ao disparar notificação nativa de SO:", err);
            }
          }

            // 3. Renderizar Toast rico na parte superior com DUPLO BOTÃO: 'Abrir Chat' e 'Abrir Mini Chat'
            toast.custom(
              (t) => (
                <div
                  className="flex flex-col gap-2.5 w-[388px] max-w-[calc(100vw-2rem)] bg-card/95 backdrop-blur-xl border border-border rounded-2xl p-3.5 shadow-card animate-in slide-in-from-top-3 duration-200 border-l-[4px] border-l-primary text-foreground"
                >
                  <div className="flex items-start gap-3">
                    <div className="relative shrink-0">
                      {clientAvatar ? (
                        <img
                          src={clientAvatar}
                          alt={clientName}
                          className="h-10 w-10 rounded-xl object-cover border border-border shadow-2xs"
                        />
                      ) : (
                        <div className="grid h-10 w-10 place-items-center rounded-xl text-xs font-bold bg-primary/12 border border-primary/25 text-primary shadow-2xs">
                          {initials}
                        </div>
                      )}
                      <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-emerald-500 border-2 border-card" />
                    </div>

                    <div className="flex-1 min-w-0 pr-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <p className="text-xs font-bold text-foreground truncate">{clientName}</p>
                        <span className="text-[10px] text-muted-foreground font-mono shrink-0">
                          Agora
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground line-clamp-2 mt-0.5 leading-relaxed">
                        {cleanPlainNotificationText(previewText, { maxLength: 140 })}
                      </p>
                    </div>

                    <button
                      onClick={() => toast.dismiss(t)}
                      className="h-6 w-6 grid place-items-center rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer shrink-0 -mt-0.5 -mr-0.5"
                      title="Fechar aviso"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
                    <button
                      onClick={() => {
                        setSelectedChatId(message.conversationId);
                        markAsRead(message.conversationId);
                        window.dispatchEvent(
                          new CustomEvent("crm:open-mini-chat", {
                            detail: { conversationId: message.conversationId },
                          }),
                        );
                        toast.dismiss(t);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-muted hover:bg-muted/80 text-foreground border border-border/80 transition shadow-2xs cursor-pointer"
                    >
                      <MessageCircle className="h-3.5 w-3.5 text-primary" />
                      Abrir Mini Chat
                    </button>

                    <button
                      onClick={() => {
                        setSelectedChatId(message.conversationId);
                        setActiveView("chat");
                        markAsRead(message.conversationId);
                        if (
                          typeof window !== "undefined" &&
                          window.location.pathname.startsWith("/crm/deals/")
                        ) {
                          window.location.href = `/?chatId=${message.conversationId}`;
                        }
                        toast.dismiss(t);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-primary hover:bg-primary/90 text-primary-foreground transition shadow-2xs cursor-pointer"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Abrir Chat
                    </button>
                  </div>
                </div>
              ),
              { id: `chat-msg-${message.conversationId}`, duration: 8000, position: "top-right" },
            );
          }

          setConversations((prev) => {
            const exists = prev.some((c) => c.id === message.conversationId);
            const sentAtIso = message.sentAt ? new Date(message.sentAt).toISOString() : new Date().toISOString();
            const timeStr = new Date(sentAtIso).toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "America/Sao_Paulo",
            });
            const isClientMsg = message.senderType === "client";
            const explicitContactName =
              typeof message.contactName === "string" && message.contactName.trim()
                ? message.contactName.trim()
                : "";
            const resolvedContactName =
              explicitContactName ||
              (isClientMsg && typeof message.senderName === "string" && message.senderName.trim()
                ? message.senderName.trim()
                : "");
            const incomingMsg: Message = {
            id: message.id,
            conversationId: message.conversationId,
            provider: message.provider,
            clientMessageId: message.clientMessageId || undefined,
            author: message.senderName,
            text: message.content ?? "",
            time: timeStr,
            sentAtISO: sentAtIso,
            side: isClientMsg ? "in" : "out",
            isInternalNote: !!message.isInternalNote,
            isSupervisorWhisper,
            metaDetails: message.metaDetails || null,
            senderType: message.senderType,
            quotedMessageId: message.quotedMessageId || null,
            quotedMessageSender: message.quotedMessageSender || null,
            quotedMessageContent: message.quotedMessageContent || null,
            mediaInterpretation: message.mediaInterpretation || null,
          };

            if (exists) {
              return prev.map((c) => {
                if (c.id === message.conversationId) {
                  if (!incomingMsg.quotedMessageContent && incomingMsg.quotedMessageId) {
                  const quoted = c.messages.find((m) => m.id === incomingMsg.quotedMessageId || (m as any).externalId === incomingMsg.quotedMessageId);
                  if (quoted) {
                    incomingMsg.quotedMessageContent = quoted.text;
                    incomingMsg.quotedMessageSender = quoted.author || (quoted.side === "out" ? "Você" : c.name);
                  }
                }

                  const isCurrentOpen = isCurrentlyViewingConversation(message.conversationId);
                  const shouldCountUnread =
                    isClientMsg || (isSupervisorWhisper && !isSentByMe);
                  const newUnread =
                    shouldCountUnread
                      ? isCurrentOpen
                        ? 0
                        : c.unreadCount + 1
                      : c.unreadCount;

                  if (isCurrentOpen && shouldCountUnread) {
                  fetch(`${BACKEND_URL}/api/chats`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({ conversationId: c.id, unreadCount: 0 }),
                  }).catch((e) => console.error("Erro ao marcar como lido via SSE:", e));
                }

                  const matchIdx = c.messages.findIndex(
                  (m) => m.id === incomingMsg.id || (incomingMsg.clientMessageId && m.clientMessageId === incomingMsg.clientMessageId)
                );
                  const updatedList =
                    matchIdx !== -1
                      ? c.messages.map((m, i) =>
                          i === matchIdx
                            ? {
                                ...m,
                                ...incomingMsg,
                                mediaInterpretation: incomingMsg.mediaInterpretation || m.mediaInterpretation || null,
                                ...buildMonotonicMessageTime(c.messages.filter((_, idx) => idx !== matchIdx), sentAtIso),
                                id: incomingMsg.id,
                              }
                            : m,
                        )
                      : [...c.messages, { ...incomingMsg, ...buildMonotonicMessageTime(c.messages, sentAtIso) }];

                  const isSystemMsg = incomingMsg.senderType === "system" || incomingMsg.author === "Sistema";
                  const shouldUpdatePreviewTime = (!isSystemMsg && !incomingMsg.isInternalNote) || !c.lastMessageTime;
                  const shouldHealName =
                    Boolean(resolvedContactName) &&
                    (!c.name ||
                      c.name === "Contato" ||
                      c.name === "Cliente" ||
                      c.name === c.phone ||
                      (Boolean(explicitContactName) && c.name !== explicitContactName));
                  const nextName = shouldHealName ? resolvedContactName : c.name;
                  const nextInitials = shouldHealName
                    ? nextName
                        .split(/\s+/)
                        .filter(Boolean)
                        .slice(0, 2)
                        .map((w: string) => w[0]?.toUpperCase() || "")
                        .join("") || c.initials
                    : c.initials;

                  const incomingSupervisorAttention = normalizeSupervisorAttentionState(
                    message.supervisorAttention,
                  );
                  const shouldClearAttentionFromMsg =
                    Boolean(message.clearSupervisorAttention) ||
                    (!incomingMsg.isInternalNote && incomingMsg.senderType === "agent");

                  const effectiveNextQueue = message.queue || c.queue;
                  const effectiveNextOpId =
                    message.operatorId !== undefined ? message.operatorId : c.operatorId;
                  const isOwnActiveAfterMsg =
                    effectiveNextQueue === "meus" &&
                    effectiveNextOpId === currentOperatorIdRef.current;
                  let nextPendingReason = c.pendingQueueReason ?? null;
                  let nextPendingTransferAtISO = c.pendingTransferAtISO ?? null;
                  if (!incomingMsg.isInternalNote) {
                    if (incomingMsg.senderType === "agent") {
                      nextPendingReason = null;
                      nextPendingTransferAtISO = null;
                    } else if (isOwnActiveAfterMsg && (isClientMsg || incomingMsg.senderType === "bot")) {
                      nextPendingReason =
                        nextPendingReason === "transferred_no_first_reply"
                          ? "transferred_no_first_reply"
                          : "unanswered";
                    }
                  }
                  if (isOwnActiveAfterMsg && !incomingMsg.isInternalNote) {
                    scheduleRefreshPendingQueueCount();
                  }

                  return {
                  ...c,
                  name: nextName,
                  initials: nextInitials,
                  lastMessageTime: shouldUpdatePreviewTime ? timeStr : c.lastMessageTime,
                  lastMessageAtISO: shouldUpdatePreviewTime ? sentAtIso : c.lastMessageAtISO || sentAtIso,
                  lastClientMessageAtISO: isClientMsg ? sentAtIso : c.lastClientMessageAtISO,
                  unreadCount: newUnread,
                  messages: updatedList,
                  phone: message.phone || c.phone,
                  avatar: message.avatar || c.avatar,
                  queue: effectiveNextQueue,
                  operatorId: effectiveNextOpId,
                  pendingQueueReason: nextPendingReason,
                  pendingTransferAtISO: nextPendingTransferAtISO,
                  walletOperatorId: message.walletOperatorId !== undefined ? message.walletOperatorId : c.walletOperatorId,
                  supervisorAttention: shouldClearAttentionFromMsg
                    ? null
                    : incomingSupervisorAttention ?? c.supervisorAttention,
                };
                }
                return c;
              });
            } else {
              const fallbackContactName =
                resolvedContactName ||
                (typeof message.phone === "string" && message.phone.trim()) ||
                "Contato";
              const initials =
                String(fallbackContactName || "Contato")
                  .split(/\s+/)
                  .filter(Boolean)
                  .map((w: string) => w[0])
                  .join("")
                  .toUpperCase()
                  .substring(0, 2) || "C";
              const initialsBg = "";

              const isCurrentOpen = isCurrentlyViewingConversation(message.conversationId);
              const newUnread = isClientMsg && !isCurrentOpen ? 1 : 0;

              if (isCurrentOpen && isClientMsg) {
              fetch(`${BACKEND_URL}/api/chats`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({ conversationId: message.conversationId, unreadCount: 0 }),
              }).catch((e) => console.error("Erro ao marcar como lido via SSE para nova conversa:", e));
            }

              const pinnedKey = `pinned_chats_${currentOperatorId || "global"}`;
              let pinnedIds: string[] = [];
              try {
              const stored = localStorage.getItem(pinnedKey);
              if (stored) pinnedIds = JSON.parse(stored);
            } catch (e) {}
              const isPinned = pinnedIds.includes(message.conversationId);

              const newConv: Conversation = {
              id: message.conversationId,
              contactId: message.contactId,
              whatsappConnectionId: message.whatsappConnectionId || null,
              name: fallbackContactName,
              avatar: message.avatar || "",
              initials,
              initialsBg,
              phone: message.phone || "",
              tags: ["WhatsApp Inbound"],
              channel: "whatsapp",
              queue: message.queue || "fila",
              operatorId: message.operatorId || null,
              walletOperatorId: message.walletOperatorId || null,
              unreadCount: newUnread,
              lastMessageTime: timeStr,
              lastMessageAtISO: sentAtIso,
              lastClientMessageAtISO: isClientMsg ? sentAtIso : undefined,
              supervisorAttention: normalizeSupervisorAttentionState(message.supervisorAttention),
              messages: [incomingMsg],
              pinned: isPinned,
            } as any;
              return [newConv, ...prev];
            }
          });

          if (
            Boolean(message.clearSupervisorAttention) ||
            (!message.isInternalNote && message.senderType === "agent")
          ) {
            setIncomingSupervisorAlerts((prev) =>
              removeSupervisorAttentionAlert(prev, { conversationId: message.conversationId }),
            );
          }

          if (!existingConv && message.conversationId) {
            void refreshAssignedChatRef.current(message.conversationId).catch((error) =>
              console.warn("Falha ao hidratar conversa criada via SSE:", error)
            );
          }
          if (
            typeof window !== "undefined" &&
            message.conversationId &&
            (message.queue === "automacao" ||
              message.sender === "bot" ||
              existingConv?.queue === "automacao")
          ) {
            window.dispatchEvent(
              new CustomEvent("sdr_live_activity", {
                detail: { conversationId: message.conversationId, source: "new_message" },
              }),
            );
          }
        } else if (data.type === "message_reaction") {
          const { conversationId, messageId, reactions } = data;
          setConversations((prev) =>
          prev.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === messageId ? { ...m, reactions: Array.isArray(reactions) ? reactions : [] } : m
                  ),
                }
          )
        );
        } else if (data.type === "message_status" && data.messageId && data.status) {
          // Guarda mesmo se a mensagem ainda não estiver na tela: o webhook "delivered" pode
          // chegar antes da resposta do POST /send que adiciona o balão.
          const { conversationId, messageId, status, error, clearSupervisorAttention } = data;
          setMessageStatusOverrides((prev) => ({ ...prev, [messageId]: { status, error: error || null } }));
          setConversations((prev) =>
            prev.map((c) =>
              c.id !== conversationId
                ? c
                : {
                    ...c,
                    ...(clearSupervisorAttention ? { supervisorAttention: null } : {}),
                    messages: c.messages.map((m) =>
                      m.id === messageId ? { ...m, status, errorMessage: error || null } : m,
                    ),
                  },
            ),
          );
          if (clearSupervisorAttention && conversationId) {
            setIncomingSupervisorAlerts((prev) =>
              removeSupervisorAttentionAlert(prev, { conversationId }),
            );
          }
        } else if (data.type === "message_transcription" && data.messageId && data.mediaInterpretation) {
          const { conversationId, messageId, mediaInterpretation } = data;
          setConversations((prev) =>
            prev.map((c) =>
              c.id !== conversationId && !c.messages.some((m) => m.id === messageId)
                ? c
                : {
                    ...c,
                    messages: c.messages.map((m) =>
                      m.id === messageId ? { ...m, mediaInterpretation } : m,
                    ),
                  },
            ),
          );
        } else if (data.type === "operator_typing" && data.conversationId) {
          if (data.operatorId && data.operatorId === currentOperatorIdRef.current) return;
          setOperatorTypingStatus((prev) => {
          const current = prev[data.conversationId];
          if (current && current.operatorId === data.operatorId && Date.now() - current.timestamp < 2000) {
            return prev; // sem mudança relevante de estado
          }
          return {
            ...prev,
            [data.conversationId]: {
              operatorId: data.operatorId,
              operatorName: data.operatorName || "Operador",
              timestamp: Date.now(),
            },
          };
        });
        } else if (data.type === "queue_update") {
          const {
            conversationId,
            contactId: eventContactId,
            contactName: eventContactName,
            queueState,
            operatorId: newOperatorId,
            walletOperatorId: newWalletOperatorId,
            sectorId: newSectorId,
            responsibleName,
            version,
            supervisorAttention: eventSupervisorAttention,
          } = data;

          if (queueState === "meus" && newOperatorId === currentOperatorIdRef.current) {
            void refreshAssignedChatRef.current(conversationId).catch((error) =>
              console.warn("Falha ao carregar atendimento recebido:", error)
            );
          }
          if (
            newOperatorId === currentOperatorIdRef.current ||
            conversationsRef.current.some(
              (c) => c.id === conversationId && c.operatorId === currentOperatorIdRef.current,
            )
          ) {
            scheduleRefreshPendingQueueCount();
          }
          if (typeof window !== "undefined" && conversationId && queueState === "automacao") {
            window.dispatchEvent(
              new CustomEvent("sdr_live_activity", {
                detail: { conversationId, source: "queue_update" },
              }),
            );
          }

          const resolvedWalletOperatorId =
            newWalletOperatorId !== undefined
              ? newWalletOperatorId
              : queueState === "meus" && newOperatorId
                ? newOperatorId
                : undefined;

          const cleanEventContactName =
            typeof eventContactName === "string" && eventContactName.trim()
              ? eventContactName.trim()
              : "";
          const normalizedQueueAttention =
            queueState === "finalizados"
              ? null
              : eventSupervisorAttention !== undefined
                ? normalizeSupervisorAttentionState(eventSupervisorAttention)
                : undefined;

          setConversations((prev) =>
            prev.map((c) => {
              if (c.id === conversationId) {
                const nextName = cleanEventContactName || c.name;
                const nextInitials = cleanEventContactName
                  ? nextName
                      .split(/\s+/)
                      .filter(Boolean)
                      .slice(0, 2)
                      .map((w: string) => w[0]?.toUpperCase() || "")
                      .join("") || c.initials
                  : c.initials;
                const nextOpId = newOperatorId !== undefined ? newOperatorId : c.operatorId;
                const transferredToMe =
                  queueState === "meus" &&
                  nextOpId === currentOperatorIdRef.current &&
                  (c.operatorId !== currentOperatorIdRef.current || c.queue !== "meus");
                const leftMyActive =
                  queueState !== "meus" || nextOpId !== currentOperatorIdRef.current;
                const transferNowIso = transferredToMe ? new Date().toISOString() : null;
                return {
                  ...c,
                  name: nextName,
                  initials: nextInitials,
                  queue: queueState,
                  operatorId: nextOpId,
                  ...(transferredToMe && transferNowIso
                    ? {
                        pendingQueueReason: "transferred_no_first_reply" as const,
                        pendingTransferAtISO: transferNowIso,
                        lastMessageAtISO: transferNowIso,
                        unreadCount: Math.max(c.unreadCount || 0, 1),
                      }
                    : leftMyActive
                      ? { pendingQueueReason: null, pendingTransferAtISO: null }
                      : {}),
                  ...(resolvedWalletOperatorId !== undefined
                    ? { walletOperatorId: resolvedWalletOperatorId }
                    : {}),
                  sectorId: newSectorId !== undefined ? newSectorId : (c as any).sectorId,
                  responsibleName:
                    responsibleName !== undefined ? responsibleName : c.responsibleName,
                  version: version !== undefined ? version : c.version ? c.version + 1 : 1,
                  ...(normalizedQueueAttention !== undefined
                    ? { supervisorAttention: normalizedQueueAttention }
                    : {}),
                };
              }
              if (
                resolvedWalletOperatorId !== undefined &&
                eventContactId &&
                c.contactId === eventContactId &&
                c.id !== "valentina"
              ) {
                return { ...c, walletOperatorId: resolvedWalletOperatorId };
              }
              return c;
            }),
          );

          if (queueState === "finalizados" && conversationId) {
            setIncomingSupervisorAlerts((prev) =>
              removeSupervisorAttentionAlert(prev, { conversationId }),
            );
          }

          // Quem estava lendo a conversa continua vendo o histórico. O composer
          // muda para somente leitura quando o operador responsável muda.
        } else if (data.type === "supervisor_attention_alert" && data.alert) {
          const activeTenantId = tenantRef.current || "";
          const activeOperatorId = currentOperatorIdRef.current || "";
          if (!activeTenantId || !activeOperatorId) return;
          const supervisorAlert = extractSupervisorAttentionAlertFromEvent(data, {
            tenantId: activeTenantId,
            operatorId: activeOperatorId,
          });
          if (!supervisorAlert) return;

          const dismissedIds = readDismissedSupervisorAlertIds(activeTenantId, activeOperatorId);
          if (!dismissedIds.has(supervisorAlert.id)) {
            playSupervisorAttentionAlertSound();
            setIncomingSupervisorAlerts((prev) =>
              enqueueSupervisorAttentionAlert(prev, supervisorAlert, dismissedIds),
            );
          }

          setConversations((prev) =>
            prev.map((c) =>
              c.id === supervisorAlert.conversationId
                ? {
                    ...c,
                    supervisorAttention: {
                      at: supervisorAlert.receivedAt,
                      operatorId: supervisorAlert.operatorId,
                      message: supervisorAlert.warningText,
                      by: supervisorAlert.supervisorName,
                      messageId: supervisorAlert.id,
                    },
                  }
                : c,
            ),
          );
          void refreshAssignedChatRef.current(supervisorAlert.conversationId).catch(() => {});

          if (
            typeof window !== "undefined" &&
            "Notification" in window &&
            Notification.permission === "granted" &&
            document.hidden
          ) {
            try {
              const isTecfag = activeTenantId === "tecfag";
              const n = new Notification(
                `ATENÇÃO · ${supervisorAlert.supervisorName} (${supervisorAlert.clientName})`,
                {
                  body: cleanPlainNotificationText(supervisorAlert.warningText, { maxLength: 180 }),
                  icon: isTecfag ? "/logo_tecfag.png" : "/logo_valem.jpg",
                  tag: `supervisor-attention-${supervisorAlert.conversationId}`,
                  requireInteraction: true,
                },
              );
              n.onclick = () => {
                window.focus();
                markSupervisorAlertDismissed(activeTenantId, activeOperatorId, supervisorAlert.id, {
                  conversationId: supervisorAlert.conversationId,
                });
                setIncomingSupervisorAlerts((prev) =>
                  removeSupervisorAttentionAlert(prev, {
                    id: supervisorAlert.id,
                    conversationId: supervisorAlert.conversationId,
                  }),
                );
                setActiveQueue("meus");
                setSearchQuery("");
                setSelectedChatId(supervisorAlert.conversationId);
                setActiveView("chat");
                markAsRead(supervisorAlert.conversationId);
                n.close();
              };
            } catch {}
          }
        } else if (data.type === "operator_ai_notification" && (data.message || data.notification)) {
          if (!data.operatorId || data.operatorId !== currentOperatorIdRef.current) return;

          const rawNotif = data.message || data.notification;
          const aiMsg = mapInternalRowToMessage(rawNotif);
          const isSameLogicalAlert = (m: Message) => {
            if (m.id === aiMsg.id) return true;
            if (aiMsg.warningType === "overload" && m.warningType === "overload") return true;
            if (
              aiMsg.warningType === "delay" &&
              m.warningType === "delay" &&
              aiMsg.warningMetadata?.clientId &&
              m.warningMetadata?.clientId === aiMsg.warningMetadata.clientId
            ) {
              return true;
            }
            return false;
          };

          const existingIdx = valentinaHistoryRef.current.findIndex(isSameLogicalAlert);
          if (existingIdx !== -1) {
            valentinaHistoryRef.current = [
              ...valentinaHistoryRef.current.filter((_, i) => i !== existingIdx),
              aiMsg,
            ];
          } else {
            valentinaHistoryRef.current = [...valentinaHistoryRef.current, aiMsg];
          }

          const isViewingVal = isCurrentlyViewingConversation("valentina");
          const meta = rawNotif.metadata || rawNotif.warningMetadata || {};
          const activeTenantId = tenantRef.current || "";
          const activeOperatorId = currentOperatorIdRef.current || "";
          const incomingLeadAlert =
            activeTenantId && activeOperatorId
              ? extractIncomingLeadAlertFromNotification(rawNotif, {
                  tenantId: activeTenantId,
                  operatorId: activeOperatorId,
                })
              : null;

          if (incomingLeadAlert) {
            playNewLeadAlertSound();
          } else {
            playNotificationSound();
          }

          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== "valentina") return c;
              const matchIdx = c.messages.findIndex(isSameLogicalAlert);
              const nextMessages =
                matchIdx !== -1
                  ? [...c.messages.filter((_, i) => i !== matchIdx), aiMsg]
                  : [...c.messages, aiMsg];
              return {
                ...c,
                lastMessageTime: aiMsg.time,
                unreadCount: isViewingVal ? 0 : (c.unreadCount || 0) + 1,
                messages: nextMessages,
              };
            })
          );

          if (incomingLeadAlert) {
            const dismissedIds = readDismissedLeadAlertIds(activeTenantId, activeOperatorId);
            setIncomingLeadAlerts((prev) =>
              enqueueIncomingLeadAlert(prev, incomingLeadAlert, dismissedIds),
            );
            void refreshAssignedChatRef.current(incomingLeadAlert.conversationId).catch(() => {});

            if (
              typeof window !== "undefined" &&
              "Notification" in window &&
              Notification.permission === "granted" &&
              document.hidden
            ) {
              try {
                const isTecfag = activeTenantId === "tecfag";
                const personaForNotif = getAiPersona(activeTenantId || "valem");
                const machineNotifLabel =
                  personaForNotif.triagePolicy === "industrial" ? "Máquina" : "Produto";
                const isReturningClient =
                  incomingLeadAlert.transferSource === "rd_client_returned";
                const notifLines = [
                  isReturningClient && incomingLeadAlert.conversionLabel
                    ? `LP/RD: ${incomingLeadAlert.conversionLabel}`
                    : null,
                  incomingLeadAlert.machine
                    ? `${machineNotifLabel}: ${incomingLeadAlert.machine}`
                    : null,
                  incomingLeadAlert.company ? `Empresa: ${incomingLeadAlert.company}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const n = new Notification(
                  `${isReturningClient ? "CLIENTE RETORNOU" : "LEAD NOVO"} · ${incomingLeadAlert.clientName}`,
                  {
                    body: notifLines || "Clique para abrir a conversa agora.",
                    icon: isTecfag ? "/logo_tecfag.png" : "/logo_valem.jpg",
                    tag: `${isReturningClient ? "returning-client" : "new-lead"}-${incomingLeadAlert.id}`,
                    requireInteraction: true,
                  },
                );
                n.onclick = () => {
                  window.focus();
                  markLeadAlertDismissed(activeTenantId, activeOperatorId, incomingLeadAlert.id, {
                    conversationId: incomingLeadAlert.conversationId,
                  });
                  setIncomingLeadAlerts((prev) =>
                    removeIncomingLeadAlert(prev, {
                      id: incomingLeadAlert.id,
                      conversationId: incomingLeadAlert.conversationId,
                    }),
                  );
                  setActiveQueue("meus");
                  setSearchQuery("");
                  setSelectedChatId(incomingLeadAlert.conversationId);
                  setActiveView("chat");
                  markAsRead(incomingLeadAlert.conversationId);
                  n.close();
                };
              } catch {}
            }
            return;
          }

          const targetConvId =
            meta.conversationId || meta.clientId || aiMsg.warningMetadata?.clientId;
          const targetDealId = meta.dealId || aiMsg.warningMetadata?.dealId || null;
          const targetDealTitle = meta.dealTitle || aiMsg.warningMetadata?.dealTitle || null;
          const persona = getAiPersona(tenantRef.current || "valem");
          const isWhisper =
            meta.type === "supervisor_whisper" ||
            rawNotif.warningType === "whisper" ||
            aiMsg.warningType === "whisper";
          const isLead =
            !isWhisper &&
            (meta.type === "lead_transfer" ||
              rawNotif.warningType === "new_lead" ||
              aiMsg.warningType === "new_lead");
          const isOverload =
            !isWhisper &&
            (meta.type === "operator_overload" ||
              rawNotif.warningType === "overload" ||
              aiMsg.warningType === "overload");
          const whisperPriority = (meta.priority || aiMsg.warningMetadata?.priority || "normal") as
            | "normal"
            | "alta"
            | "urgente";
          const whisperAsAiOnly = Boolean(meta.asAiOnly ?? aiMsg.warningMetadata?.asAiOnly);
          const whisperSender =
            meta.senderName || aiMsg.warningMetadata?.senderName || "Gestão Comercial";
          const clientName =
            meta.clientName ||
            meta.contactName ||
            aiMsg.warningMetadata?.clientName ||
            "Cliente";
          const waitMinutes = Number(meta.waitMinutes) || 0;
          const isHighSla =
            !isWhisper &&
            !isLead &&
            !isOverload &&
            (meta.priority === "high" || meta.type === "no_response" || waitMinutes >= 15);

          const waitBadge =
            !isWhisper && !isLead && !isOverload && waitMinutes > 0
              ? waitMinutes >= 60
                ? `${Math.floor(waitMinutes / 60)}h${waitMinutes % 60 > 0 ? ` ${waitMinutes % 60}m` : ""}`
                : `${waitMinutes} min`
              : null;

          const badgeLabel = isWhisper
            ? whisperAsAiOnly
              ? `${persona.name} · Lembrete`
              : `${persona.name} · ${whisperSender}`
            : isLead
            ? `${persona.name} · Novo Lead`
            : isOverload
            ? `${persona.name} · Atendimentos Ativos`
            : isHighSla
            ? `${persona.name} · SLA Crítico`
            : `${persona.name} · Alerta de SLA`;

          const primaryHeading = isWhisper
            ? meta.customTitle ||
              meta.title ||
              targetDealTitle ||
              (targetConvId ? clientName : whisperAsAiOnly ? `Recado de ${persona.name}` : `Orientação de ${whisperSender}`)
            : isLead
            ? clientName
            : isOverload
            ? meta.activeCount
              ? `${meta.activeCount} conversas ativas na fila`
              : "Resumo de Atendimentos"
            : clientName;

          const accentBorderClass = isWhisper
            ? whisperPriority === "urgente"
              ? "border-l-rose-500"
              : whisperPriority === "alta"
                ? "border-l-amber-500"
                : "border-l-primary"
            : isLead
            ? "border-l-primary"
            : isOverload
            ? "border-l-violet-500"
            : isHighSla
            ? "border-l-rose-500"
            : "border-l-amber-500";

          const iconBoxClass = isWhisper
            ? whisperPriority === "urgente"
              ? "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/25"
              : whisperPriority === "alta"
                ? "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25"
                : "bg-primary/12 text-primary border-primary/25"
            : isLead
            ? "bg-primary/12 text-primary border-primary/25"
            : isOverload
            ? "bg-violet-500/12 text-violet-600 dark:text-violet-400 border-violet-500/25"
            : isHighSla
            ? "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/25"
            : "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25";

          const badgeTextClass = isWhisper
            ? whisperPriority === "urgente"
              ? "text-rose-600 dark:text-rose-400"
              : whisperPriority === "alta"
                ? "text-amber-600 dark:text-amber-400"
                : "text-primary"
            : isLead
            ? "text-primary"
            : isOverload
            ? "text-violet-600 dark:text-violet-400"
            : isHighSla
            ? "text-rose-600 dark:text-rose-400"
            : "text-amber-600 dark:text-amber-400";

          const pillClass = isHighSla
            ? "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/25"
            : "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25";

          const notifToastId = isWhisper
            ? `ai-whisper-${aiMsg.id}`
            : isOverload
            ? "ai-notif-overload"
            : targetConvId
            ? `ai-notif-${isLead ? "lead" : "sla"}-${targetConvId}`
            : `ai-notif-${aiMsg.id}`;

          const actionLabel = targetConvId
            ? isLead
              ? "Abrir Atendimento"
              : "Abrir Conversa"
            : targetDealId
              ? "Abrir Negociação"
              : `Ver no ${persona.name}`;

          if (
            isWhisper &&
            typeof window !== "undefined" &&
            "Notification" in window &&
            Notification.permission === "granted" &&
            document.hidden
          ) {
            try {
              const isTecfag = tenantRef.current === "tecfag";
              const n = new Notification(`${badgeLabel} · ${primaryHeading}`, {
                body: cleanPlainNotificationText(String(rawNotif.content || ""), { maxLength: 180 }),
                icon: isTecfag ? "/logo_tecfag.png" : "/logo_valem.jpg",
                tag: `whisper-${aiMsg.id}`,
              });
              n.onclick = () => {
                window.focus();
                if (targetConvId) {
                  setSelectedChatId(targetConvId);
                  setActiveView("chat");
                  markAsRead(targetConvId);
                } else {
                  setSelectedChatId("valentina");
                  setActiveView("chat");
                  markAsRead("valentina");
                }
                n.close();
              };
            } catch {}
          }

          toast.custom(
            (t) => (
              <div
                className={`flex flex-col gap-2.5 w-[408px] max-w-[calc(100vw-2rem)] bg-card/95 backdrop-blur-xl border border-border rounded-2xl p-3.5 shadow-card animate-in slide-in-from-top-3 duration-200 border-l-[4px] ${accentBorderClass} text-foreground`}
              >
                <div className="flex items-start gap-3">
                  {/* Ícone SVG Semântico */}
                  <div
                    className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${iconBoxClass} shadow-2xs mt-0.5`}
                  >
                    {isWhisper ? (
                      <Megaphone className="h-4 w-4" />
                    ) : isLead ? (
                      <UserCheck className="h-4 w-4" />
                    ) : isOverload ? (
                      <Users className="h-4 w-4" />
                    ) : isHighSla ? (
                      <AlertTriangle className="h-4 w-4" />
                    ) : (
                      <Clock className="h-4 w-4" />
                    )}
                  </div>

                  {/* Cabeçalho e Mensagem Alinhados */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        <span
                          className={`text-[10px] font-extrabold uppercase tracking-wider ${badgeTextClass}`}
                        >
                          {badgeLabel}
                        </span>
                        {isWhisper && whisperPriority !== "normal" && (
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider border ${
                              whisperPriority === "urgente"
                                ? "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30"
                                : "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30"
                            }`}
                          >
                            {whisperPriority}
                          </span>
                        )}
                        {waitBadge && (
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums border ${pillClass}`}
                          >
                            <Clock className="h-2.5 w-2.5 shrink-0" />
                            {waitBadge}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => toast.dismiss(t)}
                        aria-label="Fechar notificação"
                        className="h-6 w-6 grid place-items-center rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer shrink-0 -mr-1 -mt-0.5"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <p className="text-xs font-bold text-foreground truncate mt-0.5">
                      {primaryHeading}
                    </p>

                    <p className="text-[11px] text-muted-foreground leading-relaxed mt-1 line-clamp-3">
                      {renderFormattedNotificationText(String(rawNotif.content || ""), {
                        stripEmojis: !isWhisper,
                        stripRedundantPrefix: !isWhisper && !isLead && !isOverload,
                        maxLength: 185,
                      })}
                    </p>
                  </div>
                </div>

                {/* Rodapé de Ação */}
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60 flex-wrap">
                  {isWhisper ? (
                    <button
                      type="button"
                      onClick={() => {
                        void acknowledgeWhisper(aiMsg.id);
                        toast.dismiss(t);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 transition cursor-pointer"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Ciente</span>
                    </button>
                  ) : (
                    <span className="text-[10px] text-muted-foreground truncate">
                      {isLead
                        ? "Transferido para Meus Atendimentos"
                        : isOverload
                        ? `${meta.waitingCount || 0} aguardando resposta`
                        : "Aguardando retorno no chat"}
                    </span>
                  )}

                  <div className="flex items-center gap-1.5 ml-auto">
                    {isWhisper && targetDealId && targetConvId && (
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof window !== "undefined") {
                            window.location.href = `/crm/deals/${encodeURIComponent(targetDealId)}?from=crm`;
                          }
                          toast.dismiss(t);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-muted hover:bg-muted/80 text-foreground border border-border/80 transition cursor-pointer shrink-0"
                      >
                        <Briefcase className="h-3 w-3 text-primary" />
                        <span>Lead</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        if (targetConvId) {
                          setSelectedChatId(targetConvId);
                          setActiveView("chat");
                          markAsRead(targetConvId);
                        } else if (isWhisper && targetDealId) {
                          if (typeof window !== "undefined") {
                            window.location.href = `/crm/deals/${encodeURIComponent(targetDealId)}?from=crm`;
                          }
                        } else {
                          setSelectedChatId("valentina");
                          setActiveView("chat");
                          markAsRead("valentina");
                        }
                        toast.dismiss(t);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-primary hover:bg-primary/90 text-primary-foreground shadow-2xs transition cursor-pointer shrink-0"
                    >
                      <span>{actionLabel}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ),
            { id: notifToastId, duration: isWhisper ? 14000 : 9000, position: "top-right" },
          );
        } else if (data.type === "operator_whisper_acknowledged" && data.whisperId) {
          if (data.operatorId && data.operatorId === currentOperatorIdRef.current) {
            const wId = String(data.whisperId);
            const ackAt =
              typeof data.acknowledgedAt === "string"
                ? data.acknowledgedAt
                : new Date().toISOString();
            const patchAck = (list: Message[]) =>
              list.map((m) =>
                m.id === wId || m.warningMetadata?.whisperId === wId
                  ? {
                      ...m,
                      warningMetadata: {
                        ...(m.warningMetadata || { clientId: "", clientName: "" }),
                        whisperId: wId,
                        acknowledgedAt: ackAt,
                        ...(data.acknowledgedNote
                          ? { acknowledgedNote: String(data.acknowledgedNote) }
                          : {}),
                      },
                    }
                  : m,
              );
            valentinaHistoryRef.current = patchAck(valentinaHistoryRef.current);
            setConversations((prev) =>
              prev.map((c) =>
                c.id === "valentina" ? { ...c, messages: patchAck(c.messages) } : c,
              ),
            );
          }
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("operator_whisper_acknowledged", { detail: data }),
            );
          }
        } else if (data.type === "sdr_approval_pending") {
          const canAccessSdr =
            sessionRoleRef.current === "admin" ||
            Boolean((sessionPermissionsRef.current as any)?.valentina?.canAccessSdr);
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("sdr_approval_pending", { detail: data }),
            );
          }
          if (canAccessSdr) {
            playNotificationSound();
            const persona = getAiPersona(tenantRef.current || "");
            const clientName = String(data.clientName || "Cliente");
            const sectorLabel = String(
              data.suggestedSectorName || data.targetFunnel || "Triagem SDR",
            );
            const suggestedOp = data.suggestedOperatorName
              ? ` · Sugestão: ${String(data.suggestedOperatorName)}`
              : "";
            const convId = String(data.conversationId || "");
            const approvalToastId = `sdr-approval-${convId || Date.now()}`;

            toast.custom(
              (t) => (
                <div className="w-[370px] max-w-[calc(100vw-24px)] rounded-xl border border-border/80 border-l-[3px] border-l-amber-500 bg-card/98 backdrop-blur-md text-foreground shadow-[0_12px_32px_-8px_rgba(0,0,0,0.28)] overflow-hidden">
                  <div className="px-3.5 pt-3 pb-2.5 flex items-start gap-2.5">
                    <div className="h-8 w-8 rounded-lg border border-amber-500/30 bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
                      <Bell className="h-4 w-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                          {persona.name} · Aprovação SDR
                        </span>
                        <button
                          type="button"
                          onClick={() => toast.dismiss(t)}
                          className="p-0.5 rounded-md text-muted-foreground/70 hover:text-foreground hover:bg-muted transition cursor-pointer"
                          aria-label="Fechar notificação"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <p className="text-[13px] font-bold text-foreground truncate mt-0.5">
                        {clientName}
                      </p>
                      <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                        Triagem concluída ({sectorLabel}{suggestedOp}). Confirme o destino e o responsável.
                      </p>
                    </div>
                  </div>
                  <div className="px-3.5 py-2 bg-muted/40 border-t border-border/60 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                      Aguardando aprovação humana
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveView("valentina");
                        if (typeof window !== "undefined") {
                          window.dispatchEvent(
                            new CustomEvent("sdr_approval_open", { detail: data }),
                          );
                          setTimeout(() => {
                            window.dispatchEvent(
                              new CustomEvent("sdr_approval_open", { detail: data }),
                            );
                          }, 250);
                        }
                        toast.dismiss(t);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-amber-600 hover:bg-amber-700 text-white shadow-2xs transition cursor-pointer shrink-0"
                    >
                      <span>Revisar e Aprovar</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ),
              { id: approvalToastId, duration: 12000, position: "top-right" },
            );
          }
        } else if (data.type === "sdr_flow_updated") {
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("sdr_approval_pending", { detail: data }),
            );
          }
        } else if (data.type === "valentina_thought_progress" && data.trace) {
          if (data.operatorId && data.operatorId !== currentOperatorIdRef.current) return;
          if (data.scope !== "admin") {
            setValentinaThoughtTrace(data.trace);
          }
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("valentina:thought-progress", { detail: data })
            );
          }
        } else if (data.type === "force_logout") {
          if (!data.operatorId || data.operatorId === currentOperatorIdRef.current) {
            toast.info(
              "Sua sessão foi encerrada para redefinição de senha. Faça login novamente para escolher sua nova senha.",
            );
            setIsAuthenticated(false);
            setMustChangePassword(false);
            setSessionPermissions(null);
            setSessionRole(null);
            setIsCommercialConsultant(false);
            setCommercialDivision(null);
            setCurrentOperatorId("");
            setSelectedChatId(null);
            if (universalSseRef.current) {
              universalSseRef.current.close();
              universalSseRef.current = null;
            }
          }
        } else if (data.type === "onboarding_updated") {
          if (!data.operatorId || data.operatorId === currentOperatorIdRef.current) {
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("valem:onboarding-updated"));
            }
          }
          void refreshOperators();
        } else if (data.type === "operators_updated") {
          void refreshOperators();
        } else if (data.type === "sectors_updated") {
          void refreshSectors();
        }
      } catch (err) {
        console.error("Erro ao processar dados recebidos do SSE:", err);
      }
    },
    [
      activeProvider,
      isCurrentlyViewingConversation,
      mapInternalRowToMessage,
      markAsRead,
      refreshOperators,
      refreshSectors,
      setActiveView,
      setConversations,
      setSelectedChatId,
    ],
  );

  // ── Conexão SSE Universal (/api/events) com reconexão exponencial ──────────
  const universalSseRef = useRef<EventSource | null>(null);
  const sseRetryCountRef = useRef<number>(0);
  const sseRetryTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Mantém referência estável do handler para evitar que re-renders do componente reconectem o SSE
  const handleIncomingSseEventRef = useRef(handleIncomingSseEvent);
  useEffect(() => {
    handleIncomingSseEventRef.current = handleIncomingSseEvent;
  }, [handleIncomingSseEvent]);

  useEffect(() => {
    if (!isAuthenticated) {
      if (universalSseRef.current) {
        universalSseRef.current.close();
        universalSseRef.current = null;
      }
      if (sseRetryTimerRef.current) {
        clearTimeout(sseRetryTimerRef.current);
        sseRetryTimerRef.current = null;
      }
      sseRetryCountRef.current = 0;
      return;
    }

    let isCurrentMount = true;

    const connectUniversal = () => {
      if (!isCurrentMount) return;
      if (universalSseRef.current) {
        universalSseRef.current.close();
        universalSseRef.current = null;
      }

      const url = `${BACKEND_URL}/api/events`;
      const es = new EventSource(url, { withCredentials: true });
      universalSseRef.current = es;

      es.onopen = () => {
        console.log("[SSE Universal] Conectado ao stream /api/events");
        const wasReconnecting = sseRetryCountRef.current > 0;
        sseRetryCountRef.current = 0;

        // Na reconexão, reconcilia conversas para garantir que nenhuma mensagem foi perdida
        if (wasReconnecting) {
          const fetchBatch = (endpoint: string) =>
            fetch(endpoint, { credentials: "include" })
              .then((r) => (r.ok ? r.json() : []))
              .then((rows) => (Array.isArray(rows) ? rows : []))
              .catch(() => []);

          Promise.all([
            fetchBatch(`${BACKEND_URL}/api/chats?queue=meus&mine=1&limit=250`),
            fetchBatch(`${BACKEND_URL}/api/chats?limit=150`),
          ])
            .then(([mineChats, globalChats]) => {
              const mergedById = new Map<string, Conversation>();
              for (const chat of mineChats) {
                if (chat?.id) mergedById.set(chat.id, chat);
              }
              for (const chat of globalChats) {
                if (chat?.id && !mergedById.has(chat.id)) mergedById.set(chat.id, chat);
              }
              const freshChats = Array.from(mergedById.values());
              if (freshChats.length > 0) {
                setConversations((prev) => {
                  const map = new Map(freshChats.map((c: any) => [c.id, c]));
                  const updated = prev.map((c) => {
                    const f = map.get(c.id);
                    return f ? { ...c, ...f, messages: mergeRecentMessages(c.messages, (f as Conversation).messages) } : c;
                  });
                  const known = new Set(prev.map((chat) => chat.id));
                  return [...updated, ...freshChats.filter((chat: Conversation) => !known.has(chat.id))];
                });
                window.dispatchEvent(new Event("chat:reconnected"));
              }
            })
            .catch(() => {});
        }
      };

      es.onmessage = (event) => {
        try {
          if (!event.data || event.data.trim() === "" || event.data.trim() === ": ping") return;
          const data = JSON.parse(event.data);
          handleIncomingSseEventRef.current(data);
        } catch (e) {
          console.error("[SSE Universal] Erro ao analisar evento recebido:", e);
        }
      };

      es.onerror = (err) => {
        console.warn(`[SSE Universal] Queda no stream /api/events (tentativa ${sseRetryCountRef.current + 1}):`, err);
        es.close();
        universalSseRef.current = null;

        // Backoff exponencial: 1s, 2s, 4s, 8s, 16s, máx 30s
        const delay = Math.min(1000 * Math.pow(2, sseRetryCountRef.current), 30000);
        sseRetryCountRef.current += 1;

        if (sseRetryTimerRef.current) clearTimeout(sseRetryTimerRef.current);
        sseRetryTimerRef.current = setTimeout(() => {
          if (isCurrentMount) {
            connectUniversal();
          }
        }, delay);
      };
    };

    connectUniversal();

    return () => {
      isCurrentMount = false;
      if (universalSseRef.current) {
        universalSseRef.current.close();
        universalSseRef.current = null;
      }
      if (sseRetryTimerRef.current) {
        clearTimeout(sseRetryTimerRef.current);
        sseRetryTimerRef.current = null;
      }
    };
  }, [isAuthenticated, setConversations]);

  // ── Conexão Baileys (habilitada apenas quando activeProvider === 'baileys') ─
  const connectBaileys = (forceNew: boolean = false) => {
    if (activeProvider === "meta") {
      console.info("[Baileys] Bloqueado: Provedor ativo é 'meta'. O chat opera via SSE universal.");
      return;
    }

    if (eventSourceRef.current) {
      eventSourceRef.current.close();
    }

    setBaileysConfig((prev) => ({
      ...prev,
      status: "connecting",
      qrCodeUrl: "",
    }));

    const targetTenant = tenant || "valem";
    const url = `${BACKEND_URL}/api/baileys/connect?tenantId=${targetTenant}${forceNew ? "&force=true" : ""}`;
    const eventSource = new EventSource(url);
    eventSourceRef.current = eventSource;

    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        handleIncomingSseEvent(data);
      } catch (err) {
        console.error("[Baileys SSE] Erro ao processar dados recebidos:", err);
      }
    };

    let sseErrorCount = 0;
    eventSource.onerror = (err) => {
      sseErrorCount++;
      console.warn(`[Baileys SSE] Queda na conexão Baileys (tentativa ${sseErrorCount}).`, err);

      if (sseErrorCount === 3) {
        setBaileysConfig((prev) => ({
          ...prev,
          status: "disconnected",
        }));
      }
    };

    eventSource.onopen = () => {
      if (sseErrorCount > 0) {
        console.log("[Baileys SSE] Conexão Baileys restaurada.");
        sseErrorCount = 0;
      }
    };
  };

  // Buscar status inicial do Baileys apenas quando activeProvider === 'baileys'
  useEffect(() => {
    if (!isAuthenticated) return;

    if (activeProvider === "baileys") {
      connectBaileys();

      const targetTenant = tenant || "valem";
      fetch(`${BACKEND_URL}/api/baileys/status?tenantId=${targetTenant}`, { credentials: "include" })
        .then((res) => res.json())
        .then((data) => {
          if (data && data.status) {
            setBaileysConfig((prev) => ({
              ...prev,
              status: data.status,
              pairedPhone: data.pairedPhone ? `+${data.pairedPhone}` : data.pairedPhone || "",
            }));
          }
        })
        .catch((err) => console.error("Erro ao verificar status do Baileys:", err));
    } else {
      // Se estiver em modo Meta, fecha qualquer conexão Baileys remanescente
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      setBaileysConfig({
        status: "disconnected",
        pairedPhone: "",
        qrCodeUrl: "",
      });
    }
  }, [tenant, isAuthenticated, activeProvider]);

  useEffect(() => {
    return () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
    };
  }, []);

  const login = async (
    tenantOrEmail: "tecfag" | "valem" | string,
    emailOrPass: string,
    maybePass?: string,
    onError?: (errorMessage: string, status?: number) => void,
  ): Promise<boolean> => {
    let targetTenant: "tecfag" | "valem";
    let targetEmail: string;
    let targetPassword: string;

    if (maybePass !== undefined) {
      targetTenant = tenantOrEmail === "valem" ? "valem" : "tecfag";
      targetEmail = emailOrPass.trim();
      targetPassword = maybePass;
    } else {
      targetEmail = tenantOrEmail.trim();
      targetPassword = emailOrPass;
      targetTenant = targetEmail.toLowerCase().includes("valem") ? "valem" : "tecfag";
    }

    try {
      const embedContext = getIframeEmbedContext();
      const response = await fetch(`${BACKEND_URL}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          tenantId: targetTenant,
          email: targetEmail,
          password: targetPassword,
          embedded: embedContext.embedded,
          embedOrigin: embedContext.embedOrigin,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        if (data.success && data.operator) {
          const matchedOp = data.operator;
          setAvailableTenants(Array.isArray(data.availableTenants) ? data.availableTenants : [matchedOp.tenantId]);

          // Atualizar estado de operadores incluindo o operador logado sanitizado
          setOperators((prev) => {
            const exists = prev.some((o) => o.id === matchedOp.id);
            return exists ? prev.map((o) => (o.id === matchedOp.id ? matchedOp : o)) : [...prev, matchedOp];
          });

          setCurrentOperatorId(matchedOp.id);
          setMustChangePassword(Boolean(matchedOp.mustChangePassword));
          setSessionRole(matchedOp.role || null);
          setSessionPermissions(null);

          if (matchedOp.tenantId) {
            setTenantState(matchedOp.tenantId);
            if (typeof window !== "undefined") {
              try {
                localStorage.setItem("chat_tenant", matchedOp.tenantId);
                localStorage.setItem("rbac_current_operator_id", matchedOp.id);
                // Remove rbac_operators que podia conter hashes de senha legadas
                localStorage.removeItem("rbac_operators");
              } catch (e) {}
            }
            updateDocumentTitle(matchedOp.tenantId, activeProvider);

          }

          const sessionResponse = await fetch(`${BACKEND_URL}/api/auth/session`, { credentials: "include" });
          if (!sessionResponse.ok) throw new Error("Não foi possível confirmar as permissões da sessão.");
          const confirmedSession = await sessionResponse.json();
          setCurrentOperatorId(confirmedSession.operator.id);
          setSeenFeatureAnnouncements(
            confirmedSession.operator.seenFeatureAnnouncements &&
              typeof confirmedSession.operator.seenFeatureAnnouncements === "object"
              ? confirmedSession.operator.seenFeatureAnnouncements
              : {},
          );
          setMustChangePassword(Boolean(confirmedSession.operator.mustChangePassword ?? matchedOp.mustChangePassword));
          setSessionRole(confirmedSession.operator.role || null);
          setSessionPermissions(confirmedSession.permissions || null);
          setIsCommercialConsultant(Boolean(confirmedSession.isCommercialConsultant));
          setCommercialDivision(confirmedSession.commercialDivision || null);
          if (confirmedSession.tenantId === "tecfag" && Boolean(confirmedSession.isCommercialConsultant)) {
            setActiveView("commercialHome");
          }
          if (confirmedSession.channelConfig?.activeProvider) {
            setActiveProvider(confirmedSession.channelConfig.activeProvider);
            updateDocumentTitle(confirmedSession.tenantId, confirmedSession.channelConfig.activeProvider);
          }
          setActiveQueue("meus");
          setBaileysConnectionFilter(null);
          setIsAuthenticated(true);
          return true;
        }
      } else {
        const errData = await response.json().catch(() => ({}));
        const errMsg =
          typeof errData?.error === "string" && errData.error.trim().length > 0
            ? errData.error.trim()
            : response.statusText || "Credenciais inválidas para a empresa selecionada. Tente novamente.";
        console.warn("[Login] Falha de autenticação:", errMsg);
        onError?.(errMsg, response.status);
      }
    } catch (err: any) {
      console.error("[Login] Erro ao conectar ao serviço de autenticação:", err);
      onError?.(err?.message || "Não foi possível conectar ao servidor de autenticação.");
    }

    return false;
  };

  const logout = async () => {
    try {
      await fetch(`${BACKEND_URL}/api/auth/logout`, {
        method: "POST",
        credentials: "include",
      });
    } catch (e) {
      console.error("Erro ao efetuar logout no servidor:", e);
    } finally {
      setIsAuthenticated(false);
      setMustChangePassword(false);
      setSessionPermissions(null);
      setSessionRole(null);
      setIsCommercialConsultant(false);
      setCommercialDivision(null);
      setTenantState(null);
      setAvailableTenants([]);
      setCurrentOperatorId("");
      setSeenFeatureAnnouncements({});
      setPendingQueueCount(0);
      setIncomingLeadAlerts([]);
      setIncomingSupervisorAlerts([]);
      supervisorAlertRecoveryKeyRef.current = "";
      setSelectedChatId(null);
      setActiveQueue("meus");
      setBaileysConnectionFilter(null);
      clearWhatsappConnectionsCache();
      if (universalSseRef.current) {
        universalSseRef.current.close();
        universalSseRef.current = null;
      }
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      if (typeof window !== "undefined") {
        try {
          localStorage.removeItem("chat_tenant");
          localStorage.removeItem("chat_is_authenticated");
          localStorage.removeItem("rbac_current_operator_id");
          localStorage.removeItem("rbac_operators");
        } catch (e) {
          console.error("Erro ao limpar dados de autenticação:", e);
        }
      }
    }
  };

  const dismissIncomingLeadAlert = useCallback(
    (alertId: string, conversationId?: string | null) => {
      const activeTenantId = tenantRef.current;
      const activeOperatorId = currentOperatorIdRef.current;
      if (activeTenantId && activeOperatorId) {
        markLeadAlertDismissed(activeTenantId, activeOperatorId, alertId, {
          conversationId: conversationId || null,
        });
      }
      setIncomingLeadAlerts((prev) =>
        removeIncomingLeadAlert(prev, { id: alertId, conversationId: conversationId || null }),
      );
    },
    [],
  );

  const openIncomingLeadAlert = useCallback(
    async (alert: IncomingLeadAlert) => {
      dismissIncomingLeadAlert(alert.id, alert.conversationId);
      setActiveQueue("meus");
      setSearchQuery("");
      const alreadyLoaded = conversationsRef.current.some((c) => c.id === alert.conversationId);
      if (!alreadyLoaded) {
        await refreshAssignedChatRef.current(alert.conversationId).catch((error) =>
          console.warn("Falha ao carregar atendimento do lead novo:", error),
        );
      } else {
        void refreshAssignedChatRef.current(alert.conversationId).catch(() => {});
      }
      setSelectedChatId(alert.conversationId);
      setActiveView("chat");
      markAsRead(alert.conversationId);
    },
    [dismissIncomingLeadAlert],
  );

  const dismissIncomingSupervisorAlert = useCallback(
    (alertId: string, conversationId?: string | null) => {
      const activeTenantId = tenantRef.current;
      const activeOperatorId = currentOperatorIdRef.current;
      if (activeTenantId && activeOperatorId) {
        markSupervisorAlertDismissed(activeTenantId, activeOperatorId, alertId, {
          conversationId: conversationId || null,
        });
      }
      setIncomingSupervisorAlerts((prev) =>
        removeSupervisorAttentionAlert(prev, { id: alertId, conversationId: conversationId || null }),
      );
    },
    [],
  );

  const openIncomingSupervisorAlert = useCallback(
    async (alert: IncomingSupervisorAttentionAlert) => {
      dismissIncomingSupervisorAlert(alert.id, alert.conversationId);
      const existingConv = conversationsRef.current.find((c) => c.id === alert.conversationId);
      if (existingConv && existingConv.queue && existingConv.queue !== "finalizados") {
        setActiveQueue(existingConv.queue);
      } else {
        setActiveQueue("meus");
      }
      setSearchQuery("");
      if (!existingConv) {
        await refreshAssignedChatRef.current(alert.conversationId).catch((error) =>
          console.warn("Falha ao carregar atendimento da cobrança da supervisão:", error),
        );
      } else {
        void refreshAssignedChatRef.current(alert.conversationId).catch(() => {});
      }
      setSelectedChatId(alert.conversationId);
      setActiveView("chat");
      markAsRead(alert.conversationId);
    },
    [dismissIncomingSupervisorAlert],
  );

  // Recupera cobranças recentes (<= 10 min) ainda pendentes de resposta ao recarregar a página
  useEffect(() => {
    if (!isAuthenticated || !chatListReady || !tenant || !currentOperatorId) return;
    const recoveryKey = `${tenant}:${currentOperatorId}`;
    if (supervisorAlertRecoveryKeyRef.current === recoveryKey) return;
    if (conversations.length === 0) return;

    supervisorAlertRecoveryKeyRef.current = recoveryKey;
    const dismissedIds = readDismissedSupervisorAlertIds(tenant, currentOperatorId);
    const recovered = extractRecoverableSupervisorAlertsFromConversations(conversations, {
      tenantId: tenant,
      operatorId: currentOperatorId,
      dismissedIds,
    });
    if (recovered.length > 0) {
      let addedAny = false;
      setIncomingSupervisorAlerts((prev) => {
        let next = prev;
        for (const alert of recovered) {
          const updated = enqueueSupervisorAttentionAlert(next, alert, dismissedIds);
          if (updated.length > next.length) addedAny = true;
          next = updated;
        }
        return next;
      });
      if (addedAny) {
        playSupervisorAttentionAlertSound();
      }
    }
  }, [isAuthenticated, chatListReady, tenant, currentOperatorId, conversations]);

  return (
    <ChatContext.Provider
      value={{
        tenant: (tenant || "valem") as "tecfag" | "valem",
        setTenant,
        availableTenants,
        activeQueue,
        setActiveQueue,
        pendingQueueCount,
        refreshPendingQueueCount,
        seenFeatureAnnouncements,
        ackFeatureAnnouncement,
        selectedChatId,
        setSelectedChatId,
        hydratingChatId,
        openConversationInChat,
        conversations,
        chatListReady,
        activeChat,
        searchQuery,
        setSearchQuery,
        channelFilter,
        setChannelFilter,
        baileysConnectionFilter,
        setBaileysConnectionFilter,
        activeView,
        setActiveView,
        rightSidebarOpen,
        setRightSidebarOpen,
        operatorProfile,
        updateOperatorProfile,
        isProfileModalOpen,
        setIsProfileModalOpen,
        mustChangePassword,
        completeMandatoryPasswordChange,

        operators: sortAlphabeticallyByName(operators.filter((op) => op.tenantId === tenant)),
        refreshOperators,
        completeOperatorWizard,
        toggleOperatorPasswordReset,
        accessGroups: accessGroups.filter((g) => g.tenantId === tenant),
        sectors: (() => {
          const tenantOps = operators.filter((op) => op.tenantId === tenant);
          const validOpIdsSet = new Set(tenantOps.map((op) => op.id));
          return sortAlphabeticallyByName(
            sectors
              .filter((s) => s.tenantId === tenant)
              .map((s) => {
                const rawIds = Array.isArray(s.operatorIds) ? s.operatorIds : [];
                const cleanIds =
                  validOpIdsSet.size > 0
                    ? Array.from(new Set(rawIds.filter((id) => validOpIdsSet.has(id))))
                    : Array.from(new Set(rawIds));
                return cleanIds.length === rawIds.length ? s : { ...s, operatorIds: cleanIds };
              }),
          );
        })(),
        currentOperatorId,
        currentGroup,
        sessionPermissions,
        sessionRole,
        isCommercialConsultant,
        commercialDivision,
        impersonateOperator,
        createOperator,
        updateOperator,
        deleteOperator,
        resetOperatorPassword,
        createAccessGroup,
        updateAccessGroup,
        deleteAccessGroup,
        createSector,
        updateSector,
        deleteSector,
        setOperatorSectors,
        setOperatorManagedSectors,
        refreshSectors,
        
        quickResponses: quickResponses.filter((qr) => qr.tenantId === tenant),
        createQuickResponse,
        updateQuickResponse,
        deleteQuickResponse,
        
        templates: templates.filter((tpl) => tpl.tenantId === tenant),
        createTemplate,
        updateTemplate,
        deleteTemplate,
        
        sendMessage,
        dismissPendingMessage,
        captureChat,
        transferChat,
        finishChat,
        logSystemEvent,
        updateTags,
        updateClientInfo,
        updateContactWallet,
        createContact,
        refreshConversations,
        syncConversationMessages,
        loadConversationPage,
        markAsRead,
        markAsUnread,
        pinChat,
        toggleReaction,
        
        metaConfig,
        setMetaConfig,
        baileysConfig,
        setBaileysConfig,
        activeProvider,
        setActiveProvider,
        clientTypingStatus,
        messageStatusOverrides,
        operatorTypingStatus,
        isValentinaTyping,
        valentinaThoughtTrace,
        reloadValentinaHistory,
        valentinaResetAt,
        resetValentinaChat,
        acknowledgeWhisper,
        incomingLeadAlerts,
        dismissIncomingLeadAlert,
        openIncomingLeadAlert,
        incomingSupervisorAlerts,
        dismissIncomingSupervisorAlert,
        openIncomingSupervisorAlert,
        disconnectBaileys,
        connectBaileys,

        isAuthenticated,
        isRestoringSession,
        login,
        logout,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
};

export const useChat = () => {
  const context = useContext(ChatContext);
  if (context === undefined) {
    throw new Error("useChat must be used within a ChatProvider");
  }
  return context;
};
