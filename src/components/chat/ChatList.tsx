import React from "react";
import { useTrainingSurface } from "@/hooks/useTrainingSurface";
import { useChat } from "@/hooks/useChatState";
import { useTabNavigation } from "@/hooks/useTabNavigation";
import { getAiPersona } from "@/lib/ai-persona";
import { Search, MessageSquare, Phone, Instagram, Send, Star, User, Pin, BookOpen, Bot, LogOut, FileText, Camera, Video, Mic, Smile, HelpCircle, Smartphone, Check, ChevronDown, X, Loader2, AlertTriangle, Plus } from "lucide-react";
import { Channel, QueueType } from "@/lib/mockData";
import {
  compareConversationsForList,
  hasActiveSupervisorAttention,
} from "@/lib/supervisor-attention-queue";
import { motion, AnimatePresence } from "framer-motion";
import { Skeleton } from "@/components/ui/skeleton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusWizardModal } from "./StatusWizardModal";
import { FilaFeatureWizardSpotlight } from "./FilaFeatureWizardSpotlight";
import { ProfilePopover } from "./ProfileModal";
import { AiAvatar } from "@/components/ui/AiAvatar";
import { SystemTooltip } from "@/components/ui/tooltip";
import { usePermissions } from "@/hooks/usePermissions";
import { useWhatsappConnections } from "@/hooks/useWhatsappConnections";
import { useOptionalOnboarding } from "@/hooks/useOnboarding";
import { useOnboardingAdapter } from "@/hooks/useOnboardingAdapter";
import {
  canReadConversation,
  conversationReadRules,
  isConversationLookupReadOnly,
} from "@/lib/access-control/conversation-policy";
import {
  formatPendingQueueBadge,
  getPendingQueueReasonLabel,
  isPersonalPendingQueueEnabled,
  resolveConversationPendingQueueReason,
} from "@/lib/chat-pending-queue";
import {
  classifyConversationMessageSender,
  getConversationLastRealMessage,
  getConversationPreviewMessage,
  getConversationPreviewPrefix,
  getConversationPreviewTime,
} from "@/lib/chat-preview";
import { ContactPhoneTypeBadge } from "@/components/crm/ContactPhonesEditor";
import { buildPhoneQueryPlan, matchesPhoneSearchQuery } from "@/lib/utils";
import { analyzeMetaUnsupportedMessage } from "@/lib/whatsapp/meta-message-text";
import { buildAppRoutePath, buildChatQueuePath } from "@/lib/app-routes";
import { getChatLinkKey } from "@/lib/chat-link";
import { AppNavLink } from "@/components/ui/AppNavLink";

/** Converte conteúdo de mídia em label legível para o preview da lista */
function formatLastMessage(text: string): { mediaType?: "document" | "image" | "video" | "audio" | "sticker"; label: string } {
  if (!text) return { label: "Sem mensagens" };
  const unsupported = analyzeMetaUnsupportedMessage(text);
  if (unsupported) return { label: unsupported.previewLabel };
  if (text.startsWith("[LOCAL_MEDIA:") || text.startsWith("[MEDIA:")) {
    const newlineIndex = text.indexOf("\n");
    const caption = newlineIndex !== -1 ? text.slice(newlineIndex + 1).trim() : "";
    
    let mediaType: "document" | "image" | "video" | "audio" | "sticker" = "document";
    let typeLabel = "Documento";

    if (text.includes(":image]"))       { mediaType = "image"; typeLabel = "Imagem"; }
    else if (text.includes(":video]"))   { mediaType = "video"; typeLabel = "Vídeo"; }
    else if (text.includes(":audio]"))   { mediaType = "audio"; typeLabel = "Áudio"; }
    else if (text.includes(":sticker]")) { mediaType = "sticker"; typeLabel = "Figurinha"; }

    return {
      mediaType,
      label: caption ? `${typeLabel}: ${caption}` : typeLabel
    };
  }
  return { label: text };
}

function renderMediaIcon(type?: string) {
  switch (type) {
    case "image": return <Camera className="h-3.5 w-3.5 text-muted-foreground shrink-0" />;
    case "video": return <Video className="h-3.5 w-3.5 text-muted-foreground shrink-0" />;
    case "audio": return <Mic className="h-3.5 w-3.5 text-muted-foreground shrink-0" />;
    case "sticker": return <Smile className="h-3.5 w-3.5 text-muted-foreground shrink-0" />;
    case "document": return <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />;
    default: return null;
  }
}

// Premium Inline SVGs for Channel Logos
export function WhatsappLogo({ className = "h-4.5 w-4.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor">
      <path d="M12.012 2c-5.506 0-9.989 4.478-9.99 9.984a9.96 9.96 0 001.37 5.053L2 21.855l5.023-1.317a9.927 9.927 0 004.988 1.325h.004c5.505 0 9.989-4.478 9.99-9.984C22 6.478 17.518 2 12.012 2zm0 18.29h-.003a8.266 8.266 0 01-4.224-1.163l-.303-.18-3.138.823.838-3.06-.197-.314a8.273 8.273 0 01-1.267-4.409c.001-4.566 3.717-8.278 8.29-8.278 2.217.001 4.3 0.865 5.867 2.435a8.223 8.223 0 012.424 5.85c-.001 4.567-3.717 8.279-8.288 8.279z" />
    </svg>
  );
}

export function InstagramLogo({ className = "h-4.5 w-4.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </svg>
  );
}

export function MessengerLogo({ className = "h-4.5 w-4.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" className={className} fill="currentColor">
      <path d="M14 2C7.14 2 1.5 7.24 1.5 13.8c0 3.37 1.48 6.4 3.9 8.52a.85.85 0 0 1 .28.66l-.08 2.37a.85.85 0 0 0 1.25.79l2.76-1.57a.84.84 0 0 1 .53-.1c1.22.34 2.52.53 3.86.53 6.86 0 12.5-5.24 12.5-11.8S20.86 2 14 2zm1.68 15.06l-2.9-3.1-5.65 3.1 6.22-6.6 2.95 3.1 5.6-3.1-6.22 6.6z" />
    </svg>
  );
}

export function SiteLogo({ className = "h-4.5 w-4.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="M2 12h20" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

export function ChatList({ embedded = false }: { embedded?: boolean }) {
  const {
    tenant,
    activeView,
    activeQueue,
    setActiveQueue,
    selectedChatId,
    setSelectedChatId,
    conversations,
    chatListReady,
    loadConversationPage,
    searchQuery,
    setSearchQuery,
    channelFilter,
    setChannelFilter,
    baileysConnectionFilter,
    setBaileysConnectionFilter,
    setActiveView,
    operatorProfile,
    updateOperatorProfile,
    setIsProfileModalOpen,
    currentGroup,
    currentOperatorId,
    markAsRead,
    markAsUnread,
    pinChat,
    logout,
    isValentinaTyping,
    pendingQueueCount,
  } = useChat();
  const aiPersona = getAiPersona(tenant);
  const personalPendingQueueMode = isPersonalPendingQueueEnabled(tenant);
  const aiConv = React.useMemo(
    () => conversations.find((c) => c.id === "valentina"),
    [conversations]
  );
  const aiUnreadCount = aiConv?.unreadCount || 0;
  const aiLastMsg = aiConv?.messages?.[aiConv.messages.length - 1];
  const { permissions } = usePermissions();
  const readPrincipal = React.useMemo(() => ({ tenantId: tenant ?? "", operator: { id: currentOperatorId }, permissions, accessGroup: currentGroup }),
    [tenant, currentOperatorId, permissions, currentGroup]);
  const readRules = React.useMemo(() => conversationReadRules(readPrincipal), [readPrincipal]);
  const {
    loaded: connectionsLoaded,
    enabled: multiConnectionEnabled,
    connections: whatsappConnections,
  } = useWhatsappConnections(tenant);
  const [chipPickerOpen, setChipPickerOpen] = React.useState(false);

  const personalConnectedBaileys = React.useMemo(
    () =>
      multiConnectionEnabled && currentOperatorId
        ? whatsappConnections.filter(
            (conn) =>
              !conn.corporate &&
              conn.enabled &&
              conn.provider === "baileys" &&
              conn.ownerOperatorId === currentOperatorId &&
              conn.status === "connected",
          )
        : [],
    [multiConnectionEnabled, whatsappConnections, currentOperatorId],
  );

  const baileysConnectionsById = React.useMemo(() => {
    const map = new Map<string, (typeof whatsappConnections)[number]>();
    for (const conn of whatsappConnections) {
      if (!conn.corporate) map.set(conn.id, conn);
    }
    return map;
  }, [whatsappConnections]);

  React.useEffect(() => {
    if (!connectionsLoaded || !baileysConnectionFilter) return;
    if (!personalConnectedBaileys.some((conn) => conn.id === baileysConnectionFilter)) {
      setBaileysConnectionFilter(null);
    }
  }, [connectionsLoaded, baileysConnectionFilter, personalConnectedBaileys, setBaileysConnectionFilter]);

  const handleToggleBaileysFilter = React.useCallback(
    (nextConnectionId: string | null) => {
      setBaileysConnectionFilter(nextConnectionId);
      if (nextConnectionId && channelFilter !== "all" && channelFilter !== "whatsapp") {
        setChannelFilter("whatsapp");
      }
      setChipPickerOpen(false);
    },
    [channelFilter, setBaileysConnectionFilter, setChannelFilter],
  );

  const chipStatsById = React.useMemo(() => {
    const stats = new Map<string, { total: number; unread: number }>();
    if (!personalConnectedBaileys.length) return stats;
    const allowedIds = new Set(personalConnectedBaileys.map((c) => c.id));
    for (const conv of conversations) {
      if (conv.id === "valentina" || !conv.whatsappConnectionId) continue;
      if (!allowedIds.has(conv.whatsappConnectionId)) continue;
      if (
        !canReadConversation(readPrincipal, {
          tenantId: tenant ?? "",
          operatorId: conv.operatorId ?? null,
          queueState: conv.queue,
          mainChannel: conv.channel,
        })
      ) {
        continue;
      }
      if (activeQueue === "fila" && personalPendingQueueMode) {
        if (!resolveConversationPendingQueueReason(conv, currentOperatorId)) continue;
      } else {
        if (activeQueue !== "todos" && conv.queue !== activeQueue) continue;
        if (activeQueue === "meus" && conv.operatorId !== currentOperatorId) continue;
      }
      const entry = stats.get(conv.whatsappConnectionId) || { total: 0, unread: 0 };
      entry.total += 1;
      if ((conv.unreadCount || 0) > 0) entry.unread += conv.unreadCount;
      stats.set(conv.whatsappConnectionId, entry);
    }
    return stats;
  }, [conversations, personalConnectedBaileys, activeQueue, personalPendingQueueMode, currentOperatorId, readPrincipal, tenant]);

  const [showStatusDropdown, setShowStatusDropdown] = React.useState(false);
  const [showStatusWizard, setShowStatusWizard] = React.useState(false);
  useTrainingSurface("profile.status-wizard", () => { setShowStatusWizard(true); return true; });
  useTrainingSurface("chat.main", (step) => {
    if (["profile.quick-status", "profile.status-help"].includes(step.id)) setShowStatusDropdown(true);
    const conversation = conversations.find(c => c.id !== "valentina" && c.operatorId === currentOperatorId);
    setContextMenu(step.id === "chat.row-menu" && conversation ? { chatId: conversation.id, x: 170, y: 180 } : null);
    return true;
  });
  const [contextMenu, setContextMenu] = React.useState<{ chatId: string; x: number; y: number } | null>(null);
  const onboarding = useOptionalOnboarding();

  useOnboardingAdapter("chatList", (cmd) => {
    if (cmd.command === "selectFagnerConversation") {
      setSelectedChatId("valentina");
    } else if (cmd.command === "openStatusWizard") {
      setShowStatusWizard(true);
    }
  });
  const pageCursorRef = React.useRef<{ before: string; beforeId: string; beforeQueue: "active" | "finalizados" } | null>(null);
  const pageLoadingRef = React.useRef(false);
  const pageGenerationRef = React.useRef(0);
  const fetchedQueueScopesRef = React.useRef<Set<string>>(new Set());
  const scopeCursorByKeyRef = React.useRef<
    Map<string, { before: string; beforeId: string; beforeQueue: "active" | "finalizados" } | null>
  >(new Map());
  const [hasMoreInQueue, setHasMoreInQueue] = React.useState(false);
  const [loadingMoreQueue, setLoadingMoreQueue] = React.useState(false);
  const loadPageRef = React.useRef(loadConversationPage);
  const conversationsRef = React.useRef(conversations);
  loadPageRef.current = loadConversationPage;
  conversationsRef.current = conversations;

  const currentScopeKey = `${tenant || ""}:${currentOperatorId || ""}:${activeQueue}:${baileysConnectionFilter || "all"}`;

  React.useEffect(() => {
    fetchedQueueScopesRef.current.clear();
    scopeCursorByKeyRef.current.clear();
  }, [tenant, currentOperatorId]);

  React.useEffect(() => {
    if (!chatListReady) return;
    const generation = ++pageGenerationRef.current;
    pageLoadingRef.current = false;
    setLoadingMoreQueue(false);
    const scopeKey = currentScopeKey;
    const isPersonalPendingTab = personalPendingQueueMode && activeQueue === "fila";
    const needsInitialScopeFetch = isPersonalPendingTab || !fetchedQueueScopesRef.current.has(scopeKey);
    if (!needsInitialScopeFetch) {
      const savedCursor = scopeCursorByKeyRef.current.get(scopeKey) ?? null;
      pageCursorRef.current = savedCursor;
      setHasMoreInQueue(Boolean(savedCursor));
      return;
    }
    fetchedQueueScopesRef.current.add(scopeKey);
    pageLoadingRef.current = true;
    setLoadingMoreQueue(true);
    void loadPageRef.current(activeQueue, undefined, baileysConnectionFilter)
      .then(({ nextCursor }) => {
        scopeCursorByKeyRef.current.set(scopeKey, nextCursor);
        if (pageGenerationRef.current === generation) {
          pageCursorRef.current = nextCursor;
          setHasMoreInQueue(Boolean(nextCursor));
        }
      })
      .catch((error) => {
        fetchedQueueScopesRef.current.delete(scopeKey);
        console.warn("Falha ao carregar a fila:", error);
      })
      .finally(() => {
        if (pageGenerationRef.current === generation) {
          pageLoadingRef.current = false;
          setLoadingMoreQueue(false);
        }
      });
  }, [activeQueue, baileysConnectionFilter, chatListReady, currentOperatorId, currentScopeKey, personalPendingQueueMode, tenant]);

  const loadNextPage = () => {
    const cursor = pageCursorRef.current;
    if (!cursor || pageLoadingRef.current || searchQuery.trim()) return;
    pageLoadingRef.current = true;
    setLoadingMoreQueue(true);
    const generation = pageGenerationRef.current;
    const scopeKey = currentScopeKey;
    void loadPageRef.current(activeQueue, cursor, baileysConnectionFilter)
      .then(({ nextCursor }) => {
        scopeCursorByKeyRef.current.set(scopeKey, nextCursor);
        if (pageGenerationRef.current === generation) {
          pageCursorRef.current = nextCursor;
          setHasMoreInQueue(Boolean(nextCursor));
        }
      })
      .catch((error) => console.warn("Falha ao carregar mais atendimentos:", error))
      .finally(() => {
        if (pageGenerationRef.current === generation) {
          pageLoadingRef.current = false;
          setLoadingMoreQueue(false);
        }
      });
  };

  // Fecha o context menu ao clicar em qualquer lugar
  React.useEffect(() => {
    const close = () => setContextMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  React.useEffect(() => {
    if (currentGroup && channelFilter !== "all" && !currentGroup.allowedChannels.includes(channelFilter)) {
      setChannelFilter("all");
    }
  }, [currentGroup, channelFilter]);

  const queues = React.useMemo(() => [
    { id: "meus", label: "Meus", tourKey: "chat.queue-mine" },
    { id: "todos", label: "Todos", tourKey: "chat.queue-all" },
    { id: "fila", label: "Fila", tourKey: "chat.queue-waiting" },
    { id: "automacao", label: "Bot", tourKey: "chat.queue-bot" },
    { id: "finalizados", label: "Fim", tourKey: "chat.queue-finished" },
  ].filter((queue) => readRules.enabled && (queue.id === "todos" ? readRules.canViewAllTab :
    readRules.queues.includes(queue.id as typeof readRules.queues[number]))), [readRules]);

  const queueTabIds: QueueType[] = React.useMemo(() => queues.map((q) => q.id as QueueType), [queues]);
  React.useEffect(() => {
    if (queueTabIds.length && !queueTabIds.includes(activeQueue)) {
      const nextQueue = queueTabIds[0];
      setActiveQueue(nextQueue);
      const selectedConv = selectedChatId ? conversations.find((c) => c.id === selectedChatId) : undefined;
      const selectedResource = selectedConv
        ? {
            id: selectedConv.id,
            tenantId: tenant ?? "",
            operatorId: selectedConv.operatorId ?? null,
            queueState: selectedConv.queue,
            mainChannel: selectedConv.channel,
            whatsappConnectionId: selectedConv.whatsappConnectionId ?? null,
            connectionCanRead: Boolean(selectedConv.whatsappConnectionId),
          }
        : null;
      const keepSelected =
        selectedChatId === "valentina" ||
        Boolean(
          selectedConv &&
            selectedResource &&
            canReadConversation(readPrincipal, selectedResource, { allowLookupReadOnly: true }) &&
            ((nextQueue === "fila" && personalPendingQueueMode
              ? resolveConversationPendingQueueReason(selectedConv, currentOperatorId) !== null
              : (nextQueue === "todos" || selectedConv.queue === nextQueue) &&
                (nextQueue !== "meus" || selectedConv.operatorId === currentOperatorId)) ||
              selectedConv.lookupReadOnly === true ||
              isConversationLookupReadOnly(readPrincipal, selectedResource) ||
              (selectedConv.queue === "finalizados" &&
                (readRules.allowAllClosedHistory ||
                  (readRules.allowOwnClosedHistory &&
                    selectedConv.operatorId === currentOperatorId)))),
        );
      if (!keepSelected) {
        setSelectedChatId(null);
      }
    }
  }, [queueTabIds, activeQueue, setActiveQueue, setSelectedChatId, selectedChatId, conversations, currentOperatorId, personalPendingQueueMode, readPrincipal, readRules.allowAllClosedHistory, readRules.allowOwnClosedHistory, readRules.allowAllConversationsReadOnly, tenant]);
  useTabNavigation({
    tabs: queueTabIds,
    activeTab: activeQueue,
    onChange: (q) => {
      setActiveQueue(q);
      setSelectedChatId(null);
      if (!embedded) setActiveView("chat");
    },
  });

  // Filter conversations based on UI selections
  const filteredConvs = React.useMemo(() => {
    const phonePlan = searchQuery.trim() !== "" ? buildPhoneQueryPlan(searchQuery) : null;
    return conversations.filter((c) => c.id !== "valentina").filter((c) => {
    if (!canReadConversation(readPrincipal, { tenantId: tenant ?? "", operatorId: c.operatorId ?? null, queueState: c.queue, mainChannel: c.channel })) return false;
    // 1. Queue Filter
    if (activeQueue === "fila" && personalPendingQueueMode) {
      if (!resolveConversationPendingQueueReason(c, currentOperatorId)) return false;
    } else if (activeQueue === "todos") {
      if (!readRules.queues.includes("finalizados") && c.queue === "finalizados") return false;
    } else {
      if (c.queue !== activeQueue) return false;
      // Se for a fila 'meus', apenas exibir se pertencer ao operador ativo
      if (activeQueue === "meus" && c.operatorId !== currentOperatorId) return false;
    }

    // 2. Channel Filter
    if (channelFilter !== "all" && c.channel !== channelFilter) return false;

    // 2b. Personal Baileys Chip Filter
    if (baileysConnectionFilter && c.whatsappConnectionId !== baileysConnectionFilter) return false;

    // 3. Search Query Filter
    if (searchQuery.trim() !== "" && phonePlan) {
      const q = searchQuery.toLowerCase();
      const matchName = c.name.toLowerCase().includes(q);
      const matchPhone =
        matchesPhoneSearchQuery(c.phone, phonePlan) ||
        (Array.isArray(c.contactPhones) &&
          c.contactPhones.some(
            (p) =>
              matchesPhoneSearchQuery(p.phone, phonePlan) ||
              p.label?.toLowerCase().includes(q),
          )) ||
        false;
      const matchUsername = c.whatsappUsername?.toLowerCase().includes(q.replace(/^@/, "")) || false;
      const matchCnpj = c.cnpj?.toLowerCase().includes(q) || false;
      const matchTags = c.tags.some((t) => t.toLowerCase().includes(q));
      return matchName || matchPhone || matchUsername || matchCnpj || matchTags;
    }

    return true;
  }).sort((a, b) => compareConversationsForList(a as any, b as any, currentOperatorId));
  },
    [conversations, activeQueue, personalPendingQueueMode, currentOperatorId, channelFilter, baileysConnectionFilter, searchQuery, readPrincipal, readRules.queues, tenant]);

  return (
    <>
    <aside className="flex h-full w-full md:w-[260px] md:shrink-0 flex-col rounded-3xl bg-card px-3.5 md:px-4 py-3 xl:py-4 shadow-soft select-none border border-border">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base xl:text-lg font-bold text-foreground tracking-tight">Atendimentos</h2>
        <AppNavLink
          href={buildAppRoutePath("contacts")}
          onNavigate={() => {
            setSelectedChatId(null);
            setActiveView("contacts");
          }}
          aria-label="Iniciar nova conversa na base de clientes"
          className="md:hidden grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary border border-primary/20 hover:bg-primary/20 transition cursor-pointer"
        >
          <Plus className="h-4 w-4" strokeWidth={2.5} />
        </AppNavLink>
      </div>

      <div className="my-2 xl:my-2.5 h-px bg-line" />

      {/* Vendedor Info */}
      <div className="flex flex-row md:flex-col items-center justify-between md:justify-center gap-2.5 md:gap-0 relative">
        <div className="flex items-center md:flex-col gap-2.5 md:gap-0 min-w-0">
          <ProfilePopover side="right" align="start" sideOffset={14}>
            <button
              className="relative block shrink-0 cursor-pointer transition hover:scale-105"
              aria-label="Editar Meu Perfil"
            >
              <img
                src={operatorProfile.avatar}
                alt="Atendente"
                className="h-9 w-9 md:h-12 md:w-12 xl:h-14 xl:w-14 rounded-full object-cover ring-2 ring-primary/20"
              />
              <span className={`absolute bottom-0 right-0.5 h-2.5 w-2.5 md:h-3 md:w-3 rounded-full border-2 border-card ${
                operatorProfile.status === "disponivel"
                  ? "bg-primary"
                  : operatorProfile.status === "pausa"
                  ? "bg-amber-500"
                  : "bg-gray-400"
              }`} />
            </button>
          </ProfilePopover>
          <h3 className="md:mt-1 xl:mt-1.5 text-[13px] xl:text-sm font-bold text-foreground truncate">{operatorProfile.name}</h3>
        </div>
        
        {/* Clickable Status Badge */}
        <div className="relative md:mt-0.5 shrink-0">
          <button
            onClick={() => setShowStatusDropdown(!showStatusDropdown)}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold transition hover:opacity-90 cursor-pointer capitalize ${
              operatorProfile.status === "disponivel"
                ? "bg-primary/10 text-primary border border-primary/20"
                : operatorProfile.status === "pausa"
                ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20"
                : "bg-muted text-muted-foreground border border-border"
            }`}
          >
            {operatorProfile.status === "disponivel" ? "Disponível" : operatorProfile.status === "pausa" ? "Em Pausa" : "Desconectado"}
          </button>
          
          <AnimatePresence>
            {showStatusDropdown && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowStatusDropdown(false)} />
                <motion.div
                  initial={{ opacity: 0, scale: 0.95, y: -5 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: -5 }}
                  transition={{ type: "spring", damping: 20, stiffness: 350 }}
                  className="absolute top-6 right-0 md:right-auto md:left-1/2 md:-translate-x-1/2 z-50 w-32 rounded-xl bg-card p-1 border border-border shadow-card text-[11px] font-bold origin-top"
                >
                  {(["disponivel", "pausa", "desconectado"] as const).map((st) => (
                    <button
                      key={st}
                      onClick={() => {
                        updateOperatorProfile({ status: st });
                        setShowStatusDropdown(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground hover:bg-muted transition capitalize cursor-pointer"
                    >
                      <span className={`h-2 w-2 rounded-full ${
                        st === "disponivel" ? "bg-primary" : st === "pausa" ? "bg-amber-500" : "bg-gray-400"
                      }`} />
                      {st === "disponivel" ? "Disponível" : st === "pausa" ? "Em Pausa" : "Desconectado"}
                    </button>
                  ))}
                  <div className="my-1 border-t border-border/60" />
                  <button
                    onClick={() => {
                      setShowStatusDropdown(false);
                      if (onboarding?.isDemoMode) return;
                      logout();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-destructive hover:bg-destructive/10 transition cursor-pointer"
                  >
                    <LogOut className="h-3 w-3" />
                    <span>Sair</span>
                  </button>
                  <div className="my-1 border-t border-border/60" />
                  <div className="flex items-center justify-center py-0.5">
                    <button
                      type="button"
                      data-tour="profile.status-wizard-open"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowStatusDropdown(false);
                        setShowStatusWizard(true);
                      }}
                      aria-label="Como funciona a auto-resposta e os status de atendimento"
                      className="group flex items-center justify-center h-6 w-6 rounded-full text-muted-foreground/60 hover:text-primary hover:bg-primary/10 transition-colors cursor-pointer"
                    >
                      <HelpCircle className="h-3.5 w-3.5 transition-transform group-hover:scale-110" />
                    </button>
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>

        </div>
      </div>

      {/* Search Input */}
      <div className="relative mt-2.5 md:mt-3.5">
        <Search className="absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground pointer-events-none" strokeWidth={2} />
        <input
          data-tour="chat.search"
          aria-label="Buscar contato, CNPJ ou tag"
          placeholder="Buscar contato, CNPJ, tag..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="h-10 md:h-8.5 w-full rounded-xl bg-muted px-3 pr-8 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
        />
      </div>

      {/* Channels Filter Row */}
      <div className="mt-2 md:mt-3 flex items-center justify-between gap-1 border-b border-line pb-2 md:pb-2.5">
        <button
          type="button"
          data-tour="chat.channel-all"
          aria-label="Filtrar todos os canais"
          onClick={() => setChannelFilter("all")}
          className={`inline-flex min-h-9 md:min-h-0 items-center justify-center px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
            channelFilter === "all"
              ? "bg-primary text-primary-foreground shadow-soft"
              : "bg-muted text-muted-foreground hover:bg-border hover:text-foreground"
          }`}
        >
          Todos
        </button>
        {(!currentGroup || currentGroup.allowedChannels.includes("whatsapp")) && (
          <SystemTooltip content="Apenas WhatsApp">
            <button
              type="button"
              data-tour="chat.channel-whatsapp"
              aria-label="Filtrar WhatsApp"
              onClick={() => setChannelFilter("whatsapp")}
              className={`grid h-9 w-9 md:h-7 md:w-7 place-items-center rounded-lg transition cursor-pointer ${
                channelFilter === "whatsapp"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
              }`}
            >
              <WhatsappLogo className="h-4 w-4" />
            </button>
          </SystemTooltip>
        )}
        {(!currentGroup || currentGroup.allowedChannels.includes("instagram")) && (
          <SystemTooltip content="Apenas Instagram">
            <button
              type="button"
              data-tour="chat.channel-instagram"
              aria-label="Filtrar Instagram"
              onClick={() => {
                setBaileysConnectionFilter(null);
                setChannelFilter("instagram");
              }}
              className={`grid h-9 w-9 md:h-7 md:w-7 place-items-center rounded-lg transition cursor-pointer ${
                channelFilter === "instagram"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
              }`}
            >
              <InstagramLogo className="h-4 w-4" />
            </button>
          </SystemTooltip>
        )}
        {(!currentGroup || currentGroup.allowedChannels.includes("messenger")) && (
          <SystemTooltip content="Apenas Messenger">
            <button
              type="button"
              data-tour="chat.channel-messenger"
              aria-label="Filtrar Messenger"
              onClick={() => {
                setBaileysConnectionFilter(null);
                setChannelFilter("messenger");
              }}
              className={`grid h-9 w-9 md:h-7 md:w-7 place-items-center rounded-lg transition cursor-pointer ${
                channelFilter === "messenger"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
              }`}
            >
              <MessengerLogo className="h-4 w-4" />
            </button>
          </SystemTooltip>
        )}
        {(!currentGroup || currentGroup.allowedChannels.includes("livechat")) && (
          <SystemTooltip content="Apenas Site (Live Chat)">
            <button
              type="button"
              data-tour="chat.channel-site"
              aria-label="Filtrar Chat do Site"
              onClick={() => {
                setBaileysConnectionFilter(null);
                setChannelFilter("livechat");
              }}
              className={`grid h-9 w-9 md:h-7 md:w-7 place-items-center rounded-lg transition cursor-pointer ${
                channelFilter === "livechat"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
              }`}
            >
              <SiteLogo className="h-4 w-4" />
            </button>
          </SystemTooltip>
        )}
      </div>

      {/* Filtro dedicado para operadores titulares de chip Baileys conectado */}
      {personalConnectedBaileys.length === 1 && (() => {
        const chip = personalConnectedBaileys[0];
        const isActive = baileysConnectionFilter === chip.id;
        const stats = chipStatsById.get(chip.id) || { total: 0, unread: 0 };
        const chipLabel = chip.name?.trim() || chip.phone || "Meu chip";
        const tooltipText = isActive
          ? `Exibindo apenas atendimentos do chip ${chipLabel}${chip.phone ? ` (${chip.phone})` : ""}. Clique para mostrar todos os números.`
          : `Filtrar apenas atendimentos no chip conectado: ${chipLabel}${chip.phone ? ` (${chip.phone})` : ""}`;
        return (
          <div className="mt-2 md:mt-2.5">
            <SystemTooltip content={tooltipText}>
              <button
                type="button"
                data-tour="chat.baileys-chip-filter"
                aria-pressed={isActive}
                onClick={() => handleToggleBaileysFilter(isActive ? null : chip.id)}
                className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left transition-all cursor-pointer ${
                  isActive
                    ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 shadow-soft"
                    : "border-border/80 bg-muted/60 text-foreground hover:bg-muted hover:border-emerald-500/30"
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="relative flex h-2 w-2 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                  </span>
                  <Smartphone
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isActive ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"
                    }`}
                  />
                  <span className="truncate text-[11px] font-bold leading-none">
                    {chipLabel}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {stats.unread > 0 && (
                    <span className="grid h-4 min-w-4 place-items-center rounded-full bg-emerald-600 px-1 text-[9px] font-extrabold text-white">
                      {stats.unread > 99 ? "99+" : stats.unread}
                    </span>
                  )}
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                      isActive
                        ? "bg-emerald-500/20 text-emerald-800 dark:text-emerald-200"
                        : "bg-card text-muted-foreground border border-border/60"
                    }`}
                  >
                    {stats.total}
                  </span>
                  {isActive && <X className="h-3 w-3 opacity-75" />}
                </span>
              </button>
            </SystemTooltip>
          </div>
        );
      })()}

      {personalConnectedBaileys.length > 1 && (() => {
        const activeChip = personalConnectedBaileys.find((c) => c.id === baileysConnectionFilter) || null;
        const aggregatedTotal = personalConnectedBaileys.reduce(
          (acc, chip) => acc + (chipStatsById.get(chip.id)?.total || 0),
          0,
        );
        const aggregatedUnread = personalConnectedBaileys.reduce(
          (acc, chip) => acc + (chipStatsById.get(chip.id)?.unread || 0),
          0,
        );
        const displayTotal = activeChip ? chipStatsById.get(activeChip.id)?.total || 0 : aggregatedTotal;
        const displayUnread = activeChip ? chipStatsById.get(activeChip.id)?.unread || 0 : aggregatedUnread;
        const triggerLabel = activeChip
          ? activeChip.name?.trim() || activeChip.phone || "Meu chip"
          : `Meus chips (${personalConnectedBaileys.length})`;
        return (
          <div className="mt-2 md:mt-2.5">
            <Popover open={chipPickerOpen} onOpenChange={setChipPickerOpen}>
              <SystemTooltip
                content={
                  activeChip
                    ? `Filtrando atendimentos do chip ${triggerLabel}${activeChip.phone ? ` (${activeChip.phone})` : ""}`
                    : "Filtrar atendimentos por um dos seus chips Baileys conectados"
                }
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    data-tour="chat.baileys-chip-filter"
                    aria-expanded={chipPickerOpen}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left transition-all cursor-pointer ${
                      activeChip
                        ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 shadow-soft"
                        : "border-border/80 bg-muted/60 text-foreground hover:bg-muted hover:border-emerald-500/30"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="relative flex h-2 w-2 shrink-0">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                      </span>
                      <Smartphone
                        className={`h-3.5 w-3.5 shrink-0 ${
                          activeChip ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"
                        }`}
                      />
                      <span className="truncate text-[11px] font-bold leading-none">
                        {triggerLabel}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {displayUnread > 0 && (
                        <span className="grid h-4 min-w-4 place-items-center rounded-full bg-emerald-600 px-1 text-[9px] font-extrabold text-white">
                          {displayUnread > 99 ? "99+" : displayUnread}
                        </span>
                      )}
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                          activeChip
                            ? "bg-emerald-500/20 text-emerald-800 dark:text-emerald-200"
                            : "bg-card text-muted-foreground border border-border/60"
                        }`}
                      >
                        {displayTotal}
                      </span>
                      <ChevronDown className="h-3 w-3 opacity-70" />
                    </span>
                  </button>
                </PopoverTrigger>
              </SystemTooltip>
              <PopoverContent align="start" className="w-[240px] p-1.5 rounded-xl space-y-1">
                <button
                  type="button"
                  onClick={() => handleToggleBaileysFilter(null)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                    !baileysConnectionFilter
                      ? "bg-primary/10 text-primary font-bold"
                      : "text-foreground hover:bg-muted font-medium"
                  }`}
                >
                  <span className="truncate">Todos os números</span>
                  {!baileysConnectionFilter && <Check className="h-3.5 w-3.5 shrink-0" />}
                </button>
                <div className="my-1 h-px bg-border/60" />
                {personalConnectedBaileys.map((chip) => {
                  const selected = baileysConnectionFilter === chip.id;
                  const stats = chipStatsById.get(chip.id) || { total: 0, unread: 0 };
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => handleToggleBaileysFilter(selected ? null : chip.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                        selected
                          ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-bold"
                          : "text-foreground hover:bg-muted font-medium"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                        <span className="min-w-0">
                          <span className="block truncate leading-tight">{chip.name || "Meu chip"}</span>
                          {chip.phone && (
                            <span className="block truncate text-[10px] text-muted-foreground font-normal">
                              {chip.phone}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-bold text-muted-foreground">
                          {stats.total}
                        </span>
                        {selected && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />}
                      </span>
                    </button>
                  );
                })}
              </PopoverContent>
            </Popover>
          </div>
        );
      })()}

      {/* Queue Tabs */}
      <div className="mt-2 md:mt-3 flex items-center gap-1 rounded-xl bg-muted p-1 relative">
        {queues.map((q) => {
          const isActive = activeQueue === q.id;
          const isPersonalFilaTab = q.id === "fila" && personalPendingQueueMode;
          const filaBadge = isPersonalFilaTab ? formatPendingQueueBadge(pendingQueueCount) : null;
          const useInlineBadge = queues.length <= 3;
          const tabLink = (
            <AppNavLink
              key={q.id}
              href={buildChatQueuePath(q.id)}
              data-tour={q.tourKey}
              onNavigate={() => {
                setActiveQueue(q.id as QueueType);
                setSelectedChatId(null);
                if (!embedded) setActiveView("chat");
              }}
              className={`relative flex-1 min-h-10 md:min-h-7 inline-flex items-center justify-center rounded-lg py-1.5 text-center text-xs font-semibold transition-colors duration-200 cursor-pointer z-10 ${
                isPersonalFilaTab && useInlineBadge ? "gap-1.5" : ""
              } ${
                isActive
                  ? "text-foreground font-bold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId="activeQueueIndicator"
                  className="absolute inset-0 bg-card rounded-lg shadow-soft -z-10"
                  transition={{ type: "spring", stiffness: 350, damping: 28 }}
                />
              )}
              <span>{q.label}</span>
              {filaBadge && (
                <span
                  aria-label={`${pendingQueueCount} atendimentos pendentes na fila`}
                  className={
                    useInlineBadge
                      ? "inline-flex h-4 min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-extrabold leading-none text-primary-foreground tabular-nums shadow-2xs"
                      : "pointer-events-none absolute -top-1.5 -right-1 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[9px] font-extrabold leading-none text-primary-foreground tabular-nums shadow-xs ring-2 ring-muted"
                  }
                >
                  {filaBadge}
                </span>
              )}
            </AppNavLink>
          );
          if (isPersonalFilaTab) {
            return (
              <SystemTooltip
                key={q.id}
                side="bottom"
                content="Filtro rápido: leads sem resposta e transferidos sem 1ª mensagem"
              >
                {tabLink}
              </SystemTooltip>
            );
          }
          return tabLink;
        })}
      </div>

      {/* Chat List */}
      <div
        data-tour="chat.conversation-list"
        className="mt-3 flex-1 overflow-y-auto pr-1 space-y-1.5 scrollbar-thin"
        onScroll={(event) => {
          const target = event.currentTarget;
          if (target.scrollHeight - target.scrollTop - target.clientHeight < 180) loadNextPage();
        }}
      >
        <AnimatePresence initial={false}>
          {/* Assistente do tenant */}
          <motion.div
            layout
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className="relative"
            onContextMenu={(e) => {
              e.preventDefault();
              setContextMenu({ chatId: "valentina", x: e.clientX, y: e.clientY });
            }}
          >
            <AppNavLink
              href="/chat/assistente"
              data-tour="chat.fagner-assistant-row"
              onNavigate={() => {
                setSelectedChatId("valentina");
                if (!embedded) setActiveView("chat");
                if (!onboarding?.isDemoMode) {
                  markAsRead("valentina");
                }
              }}
              className={`flex w-full items-center gap-2 rounded-2xl p-2 text-left transition-colors duration-150 cursor-pointer ${
                selectedChatId === "valentina" && (embedded || activeView === "chat") ? "bg-muted" : "hover:bg-muted/50"
              }`}
            >
              {/* Avatar da IA com indicador de canal/presença e contador de não lidas */}
              <div className="relative shrink-0">
                <AiAvatar
                  tenantId={tenant}
                  className="h-8 w-8 rounded-full border border-border shadow-xs"
                />
                
                {/* Indicador Online Pulsante como Channel Badge */}
                <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-card bg-primary text-primary-foreground shadow-soft">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-primary"></span>
                </span>

                {/* Badge de mensagens novas não lidas em cima da foto */}
                {aiUnreadCount > 0 && (
                  <span className="absolute -top-1 -left-1 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[8px] font-extrabold text-primary-foreground border border-card shadow-soft animate-in zoom-in-50">
                    {aiUnreadCount > 99 ? "99+" : aiUnreadCount}
                  </span>
                )}
              </div>

              {/* Info Text */}
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-xs font-bold text-primary flex items-center gap-1.5">
                    {aiPersona.name}
                    <span className="px-1.5 py-0.2 rounded bg-primary text-primary-foreground text-[8px] font-black uppercase tracking-wider">
                      IA
                    </span>
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground font-medium">
                    {aiConv?.lastMessageTime || "Agora"}
                  </span>
                </div>
                <div className="flex items-center justify-between mt-0.5 gap-1.5">
                  <p className="truncate text-[10px] text-primary font-bold pr-1">
                    {isValentinaTyping ? (
                      <span className="animate-pulse">Pensando...</span>
                    ) : aiUnreadCount > 0 && aiLastMsg?.text ? (
                      <span className="text-foreground font-semibold">
                        {formatLastMessage(aiLastMsg.text).label}
                      </span>
                    ) : (
                      "Online"
                    )}
                  </p>

                  {/* Unread Count Badge (mesmo padrão dos demais clientes) */}
                  {aiUnreadCount > 0 && (
                    <span className="grid h-4.5 min-w-4.5 shrink-0 place-items-center rounded-full bg-primary px-1 text-[9px] font-bold text-primary-foreground animate-in zoom-in-50">
                      {aiUnreadCount > 99 ? "99+" : aiUnreadCount}
                    </span>
                  )}
                </div>
              </div>
            </AppNavLink>
          </motion.div>

          {(!chatListReady || (loadingMoreQueue && filteredConvs.length === 0)) ? (
            <div className="space-y-2 pt-1 animate-in fade-in duration-150">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div key={i} className="flex items-center gap-2.5 rounded-2xl p-2 bg-muted/20 border border-border/40">
                  <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex justify-between items-center">
                      <Skeleton className="h-3 w-24 rounded" />
                      <Skeleton className="h-2.5 w-8 rounded" />
                    </div>
                    <Skeleton className="h-2.5 w-32 rounded" />
                  </div>
                </div>
              ))}
            </div>
          ) : filteredConvs.length > 0 ? (
            <div key={activeQueue} className="space-y-1.5 ui-tab-enter">
              {loadingMoreQueue && (
                <div className="h-0.5 w-full rounded-full bg-muted overflow-hidden sdr-sync-bar mb-1" aria-hidden="true" />
              )}
              {filteredConvs.map((c) => {
                const isSelected = c.id === selectedChatId;
                const pendingReason =
                  personalPendingQueueMode && activeQueue === "fila"
                    ? resolveConversationPendingQueueReason(c, currentOperatorId)
                    : null;
                const hasSupervisorAttention = hasActiveSupervisorAttention(c, currentOperatorId);
                const supervisorAttentionTooltip = hasSupervisorAttention
                  ? `Cobrança de ${c.supervisorAttention?.by || "Supervisão"}${
                      c.supervisorAttention?.message
                        ? `: "${c.supervisorAttention.message.slice(0, 140)}${
                            c.supervisorAttention.message.length > 140 ? "..." : ""
                          }"`
                        : ""
                    } · Expira ao enviar a 1ª mensagem ao cliente`
                  : "";
                const lastMsg = getConversationPreviewMessage(c.messages);
                const lastRealMsg = getConversationLastRealMessage(c.messages);
                const isLastFromOperator = classifyConversationMessageSender(lastRealMsg) === "operator";
                const previewPrefix = getConversationPreviewPrefix(lastMsg);
                const previewTime = getConversationPreviewTime(c, lastMsg);
                const { mediaType: msgMediaType, label: msgLabel } = formatLastMessage(lastMsg?.text || "");
                return (
                  <motion.div
                    key={c.id}
                    layout="position"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    transition={{ duration: 0.15, ease: [0.16, 1, 0.3, 1] }}
                    className="relative content-visibility-auto"
                    onContextMenu={(e) => {
                      if (c.queue !== "meus") return;
                      e.preventDefault();
                      setContextMenu({ chatId: c.id, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <AppNavLink
                      href={`/chat/${encodeURIComponent(getChatLinkKey(c, conversations))}`}
                      onNavigate={() => {
                        setSelectedChatId(c.id);
                        if (!embedded) setActiveView("chat");
                        markAsRead(c.id);
                      }}
                      className={`flex w-full items-center gap-2 rounded-2xl p-2 text-left transition-colors duration-150 ${
                        hasSupervisorAttention
                          ? isSelected
                            ? "bg-amber-500/[0.15] border border-amber-500/60 dark:bg-amber-400/[0.16] dark:border-amber-400/55"
                            : "bg-amber-500/[0.07] hover:bg-amber-500/[0.13] border border-amber-500/40 dark:bg-amber-400/[0.08] dark:hover:bg-amber-400/[0.14] dark:border-amber-400/35"
                          : isSelected
                            ? "bg-muted"
                            : "hover:bg-muted/50"
                      }`}
                    >
                      {/* Avatar with Channel Badge Overlay */}
                      <div className="relative shrink-0">
                        {c.avatar ? (
                          <img
                            src={c.avatar}
                            alt={c.name}
                            className={`h-8 w-8 rounded-full object-cover ${
                              isLastFromOperator
                                ? "border-2 border-neutral-900 dark:border-black dark:ring-1 dark:ring-neutral-600"
                                : "border border-border"
                            }`}
                          />
                        ) : (
                          <div
                            className={`grid h-8 w-8 place-items-center rounded-full text-[10px] font-bold border ${
                              isLastFromOperator
                                ? "text-white bg-neutral-950 border-neutral-900 dark:bg-black dark:text-neutral-100 dark:border-neutral-700"
                                : "text-primary bg-primary/10 border-primary/20"
                            }`}
                          >
                            {c.initials || (
                              <User
                                className={`h-3 w-3 ${
                                  isLastFromOperator ? "text-white dark:text-neutral-100" : "text-primary"
                                }`}
                              />
                            )}
                          </div>
                        )}

                        {/* Channel Badge */}
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-card shadow-soft ${
                            isLastFromOperator
                              ? "bg-neutral-950 text-white dark:bg-black dark:text-neutral-100"
                              : "bg-primary text-primary-foreground"
                          }`}
                        >
                          {c.channel === "whatsapp" && <WhatsappLogo className="h-2 w-2" />}
                          {c.channel === "instagram" && <InstagramLogo className="h-2 w-2" />}
                          {c.channel === "messenger" && <MessengerLogo className="h-2 w-2" />}
                          {c.channel === "livechat" && <SiteLogo className="h-2 w-2" />}
                        </span>

                        {/* Pin indicator */}
                        {(c as any).pinned && (
                          <span
                            className={`absolute -top-0.5 -left-0.5 grid h-3 w-3 place-items-center rounded-full ${
                              isLastFromOperator
                                ? "bg-neutral-950 text-white dark:bg-black dark:text-neutral-100"
                                : "bg-primary text-primary-foreground"
                            }`}
                          >
                            <Pin className="h-1.5 w-1.5" />
                          </span>
                        )}
                      </div>

                      {/* Info Text */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="truncate text-xs font-bold text-foreground leading-tight">{c.name}</span>
                          {c.contactPhones && c.contactPhones.length > 1 && (
                            <ContactPhoneTypeBadge
                              type={c.phoneType || "commercial"}
                              label={c.phoneLabel}
                              compact
                            />
                          )}
                        </div>
                        {previewTime && (
                          <div className="mt-0.5 text-[10px] leading-tight text-muted-foreground font-medium tabular-nums">
                            {previewTime}
                          </div>
                        )}
                        <div className="flex items-center justify-between mt-0.5">
                          <p className="truncate text-[10px] text-muted-foreground pr-2 flex items-center gap-1">
                            {lastMsg?.isInternalNote ? (
                              <span className="text-primary font-semibold shrink-0">
                                {lastMsg.isSupervisorWhisper ||
                                Boolean((lastMsg as any).metaDetails?.supervisorWhisper) ||
                                /\(Supervisão\)/i.test(lastMsg.author || "")
                                  ? "[Supervisão]"
                                  : "[Nota]"}
                              </span>
                            ) : previewPrefix ? (
                              <span
                                className={`font-bold shrink-0 ${
                                  previewPrefix === "Você"
                                    ? "text-neutral-950 dark:text-neutral-100"
                                    : "text-primary"
                                }`}
                              >
                                {previewPrefix}:
                              </span>
                            ) : null}
                            {renderMediaIcon(msgMediaType)}
                            <span className="truncate">{msgLabel}</span>
                          </p>

                          {/* Unread Count Badge */}
                          {c.unreadCount > 0 && (
                            <span className="grid h-4.5 min-w-4.5 place-items-center rounded-full bg-primary px-1 text-[9px] font-bold text-primary-foreground">
                              {c.unreadCount}
                            </span>
                          )}
                        </div>

                        {/* Render tags, pending pill & Baileys chip badge below preview */}
                        {(hasSupervisorAttention || pendingReason || c.whatsappConnectionId || (c.tags && c.tags.length > 0) || c.sectorName) && (() => {
                          const chipInfo = c.whatsappConnectionId
                            ? baileysConnectionsById.get(c.whatsappConnectionId)
                            : undefined;
                          const chipBadgeLabel = chipInfo?.name?.trim() || "Chip";
                          return (
                            <div className="flex flex-wrap gap-1 mt-1.5 items-center">
                              {hasSupervisorAttention && (
                                <SystemTooltip content={supervisorAttentionTooltip}>
                                  <span className="inline-flex items-center gap-1 rounded-md bg-amber-500 text-neutral-950 dark:bg-amber-400 dark:text-neutral-950 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider shadow-2xs ring-1 ring-amber-600/30">
                                    <AlertTriangle className="h-2.5 w-2.5 shrink-0 stroke-[2.75]" />
                                    <span>ATENÇÃO!</span>
                                  </span>
                                </SystemTooltip>
                              )}
                              {pendingReason && (
                                <span
                                  className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[9px] font-extrabold tracking-tight ${
                                    pendingReason === "transferred_no_first_reply"
                                      ? "border-sky-500/30 bg-sky-500/12 text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/12 dark:text-sky-300"
                                      : "border-primary/25 bg-primary/10 text-primary"
                                  }`}
                                >
                                  {getPendingQueueReasonLabel(pendingReason)}
                                </span>
                              )}
                              {c.whatsappConnectionId && (
                                <SystemTooltip
                                  content={`Chip Baileys: ${chipInfo?.name || "WhatsApp conectado"}${chipInfo?.phone ? ` (${chipInfo.phone})` : ""}`}
                                >
                                  <span className="inline-flex max-w-[115px] items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase text-emerald-700 dark:text-emerald-400">
                                    <Smartphone className="h-2.5 w-2.5 shrink-0" />
                                    <span className="truncate">{chipBadgeLabel}</span>
                                  </span>
                                </SystemTooltip>
                              )}
                              {c.sectorName && (
                                <span
                                  className={`text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded-md border ${
                                    isLastFromOperator
                                      ? "border-neutral-900/20 bg-neutral-950 text-white dark:border-neutral-700 dark:bg-black dark:text-neutral-200"
                                      : "border-primary/20 bg-primary/10 text-primary"
                                  }`}
                                >
                                  {c.sectorName}
                                </span>
                              )}
                              {c.tags && c.tags.slice(0, 2).map((tag, idx) => (
                                <span 
                                  key={idx} 
                                  className={`text-[9px] font-extrabold uppercase border px-1.5 py-0.5 rounded-md ${
                                    isLastFromOperator
                                      ? "border-neutral-900/20 bg-neutral-950 text-white dark:border-neutral-700 dark:bg-black dark:text-neutral-200"
                                      : "bg-primary/10 text-primary border-primary/20"
                                  }`}
                                >
                                  {tag}
                                </span>
                              ))}
                              {c.tags && c.tags.length > 2 && (
                                <span className="text-[9px] font-bold text-muted-foreground px-1 py-0.5">
                                  +{c.tags.length - 2}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    </AppNavLink>
                  </motion.div>
                );
              })}
            </div>
          ) : (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex flex-col items-center justify-center text-center py-12 text-muted-foreground"
            >
              <MessageSquare className="h-8 w-8 text-muted-foreground/30 mb-2" strokeWidth={1.5} />
              <p className="text-xs font-semibold">
                {personalPendingQueueMode && activeQueue === "fila" && !searchQuery.trim()
                  ? "Tudo em dia!"
                  : "Nenhum atendimento"}
              </p>
              <p className="text-[10px] mt-0.5 max-w-[190px]">
                {personalPendingQueueMode && activeQueue === "fila" && !searchQuery.trim()
                  ? "Nenhum lead aguardando resposta ou primeira mensagem."
                  : "Não há conversas nesta fila com os filtros aplicados."}
              </p>
              {baileysConnectionFilter && (
                <button
                  type="button"
                  onClick={() => handleToggleBaileysFilter(null)}
                  className="mt-2 inline-flex items-center gap-1 rounded-lg border border-border bg-muted px-2.5 py-1 text-[10px] font-bold text-foreground hover:bg-border transition cursor-pointer"
                >
                  <X className="h-3 w-3" />
                  Mostrar todos os números
                </button>
              )}
              {searchQuery.trim() !== "" && (
                <AppNavLink
                  href="/clientes/todos"
                  onNavigate={() => {
                    const queryToSearch = searchQuery.trim();
                    try {
                      sessionStorage.setItem("open_global_conversation_search", queryToSearch);
                    } catch {}
                    setActiveView("contacts");
                    window.dispatchEvent(
                      new CustomEvent("open-global-conversation-search", {
                        detail: { query: queryToSearch },
                      }),
                    );
                  }}
                  className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-xl bg-primary/10 hover:bg-primary/20 border border-primary/25 px-3 py-1.5 text-[11px] font-bold text-primary transition cursor-pointer"
                >
                  <Search className="h-3 w-3 shrink-0" />
                  Gostaria de procurar por conversas?
                </AppNavLink>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {chatListReady && !searchQuery.trim() && (hasMoreInQueue || loadingMoreQueue) && (
          <div className="pt-1 pb-2 flex justify-center">
            <button
              type="button"
              onClick={loadNextPage}
              disabled={loadingMoreQueue}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-border bg-muted/70 hover:bg-muted px-3 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-60 disabled:cursor-default"
            >
              {loadingMoreQueue ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Carregando atendimentos...
                </>
              ) : (
                "Carregar mais atendimentos"
              )}
            </button>
          </div>
        )}
      </div>

    </aside>

    {/* Context Menu (right-click) */}
    <AnimatePresence>
      {contextMenu && (() => {
        const chat = conversations.find((c) => c.id === contextMenu.chatId);
        if (!chat) return null;
        return (
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ duration: 0.1 }}
            data-tour="chat.row-menu" className="fixed z-[9999] min-w-[180px] rounded-xl bg-card border border-border shadow-card p-1"
            style={{ top: contextMenu.y, left: contextMenu.x }}
            onClick={(e) => e.stopPropagation()}
          >
            {chat.id !== "valentina" && (
              <button
                onClick={() => { pinChat(chat.id); setContextMenu(null); }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold text-foreground hover:bg-muted transition"
              >
                <Pin className="h-3.5 w-3.5 text-primary" />
                {(chat as any).pinned ? "Desafixar Chat" : "Fixar Chat"}
              </button>
            )}
            <button
              onClick={() => { markAsUnread(chat.id); setContextMenu(null); }}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold text-foreground hover:bg-muted transition"
            >
              <BookOpen className="h-3.5 w-3.5 text-primary" />
              Marcar como não lido
            </button>
          </motion.div>
        );
      })()}
    </AnimatePresence>

    {/* Mini Wizard Explicativo de Status e Auto-Resposta */}
    <StatusWizardModal
      isOpen={showStatusWizard}
      onClose={() => setShowStatusWizard(false)}
    />

    {/* Wizard pós-deploy do Fagner apresentando a nova função da aba Fila */}
    <FilaFeatureWizardSpotlight
      embedded={embedded}
      canSeeFilaTab={queues.some((q) => q.id === "fila")}
    />
    </>
  );
}
