import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useChat } from "@/hooks/useChatState";
import { usePermissions } from "@/hooks/usePermissions";
import { conversationReadRules } from "@/lib/access-control/conversation-policy";
import { isPersonalPendingQueueEnabled } from "@/lib/chat-pending-queue";
import { getChatLinkKey } from "@/lib/chat-link";

const AI_ASSISTANT_SLUGS = new Set(["assistente", "ia", "fagner", "valentina"]);

export const Route = createFileRoute("/chat/$chatKey")({
  component: ChatLinkPage,
});

function ChatLinkPage() {
  const { chatKey } = Route.useParams();
  const navigate = useNavigate();
  const {
    tenant, activeChat, activeQueue, activeView, conversations, currentGroup, currentOperatorId,
    isAuthenticated, selectedChatId, setActiveQueue, setActiveView, setSelectedChatId, refreshConversations,
  } = useChat();
  const { permissions } = usePermissions();
  const readRules = useMemo(
    () =>
      conversationReadRules({
        tenantId: tenant ?? "",
        operator: { id: currentOperatorId },
        permissions,
        accessGroup: currentGroup,
      }),
    [tenant, currentOperatorId, permissions, currentGroup],
  );
  const [resolved, setResolved] = useState<{ key: string; id: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    setError(null);

    if (AI_ASSISTANT_SLUGS.has(chatKey.toLowerCase())) {
      setActiveView("chat");
      setSelectedChatId("valentina");
      setResolved({ key: chatKey, id: "valentina" });
      return;
    }

    const fallbackQueue = readRules.canViewAllTab
      ? "todos"
      : readRules.queues[0] || "meus";

    // Uma troca feita na lista já atualizou o chat no estado compartilhado.
    // Navegar para a nova URL não precisa buscar nem remontar a tela inteira.
    if (activeChat && (activeChat.id === chatKey || getChatLinkKey(activeChat, conversations) === chatKey)) {
      const personalPendingMode = isPersonalPendingQueueEnabled(tenant);
      if (activeChat.queue === "fila" && !personalPendingMode && readRules.queues.includes("fila")) {
        setActiveQueue("fila");
      } else if (activeChat.queue === "automacao" && readRules.queues.includes("automacao")) {
        setActiveQueue("automacao");
      } else if (activeChat.queue === "finalizados") {
        if (readRules.queues.includes("finalizados")) {
          setActiveQueue("finalizados");
        } else if (activeQueue !== "meus" && activeQueue !== "fila") {
          setActiveQueue(fallbackQueue);
        }
      } else if (activeChat.operatorId !== currentOperatorId && readRules.canViewAllTab) {
        setActiveQueue("todos");
      }
      setResolved({ key: chatKey, id: activeChat.id });
      return;
    }
    setResolved(null);
    (async () => {
      try {
        const response = await fetch(`/api/chats/resolve?key=${encodeURIComponent(chatKey)}`, { credentials: "include" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Não foi possível abrir este atendimento.");
        if (!conversations.some((chat) => chat.id === data.conversationId)) {
          await refreshConversations(data.conversationId);
        }
        if (cancelled) return;
        setActiveQueue(fallbackQueue);
        setActiveView("chat");
        setSelectedChatId(data.conversationId);
        setResolved({ key: chatKey, id: data.conversationId });
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Não foi possível abrir este atendimento.");
      }
    })();
    return () => { cancelled = true; };
  }, [chatKey, isAuthenticated]);

  useEffect(() => {
    if (!resolved || resolved.key !== chatKey) return;
    if (activeView !== "chat") return;

    if (selectedChatId === null) {
      navigate({ to: "/chat" as any, replace: true });
    } else if (selectedChatId === "valentina" && !AI_ASSISTANT_SLUGS.has(chatKey.toLowerCase())) {
      navigate({ to: "/chat/$chatKey", params: { chatKey: "assistente" } });
    } else if (selectedChatId !== "valentina" && selectedChatId !== resolved.id && activeChat?.id === selectedChatId) {
      navigate({ to: "/chat/$chatKey", params: { chatKey: getChatLinkKey(activeChat, conversations) } });
    }
  }, [activeChat, activeView, chatKey, conversations, navigate, resolved, selectedChatId]);

  if (!error) return null;

  return (
    <div role="alert" className="fixed bottom-6 left-1/2 z-[100] flex max-w-[90vw] -translate-x-1/2 items-center gap-4 rounded-xl border border-border bg-card px-5 py-3 text-sm text-foreground shadow-xl">
      <span>{error}</span>
      <button className="shrink-0 font-semibold text-primary" onClick={() => navigate({ to: "/chat" as any })}>
        Voltar
      </button>
    </div>
  );
}

