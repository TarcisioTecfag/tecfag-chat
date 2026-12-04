import { useEffect, useState } from "react";
import { CheckCircle, Eye, Lock, Maximize2, Minimize2 } from "lucide-react";
import { ConversationDealsPanel } from "./ConversationDealsPanel";
import {
  INLINE_NOTE_FILES_EVENT,
  InlineChatNoteComposer,
} from "@/components/chat/InlineChatNoteComposer";
import { SystemTooltip } from "@/components/ui/tooltip";
import { usePermissions } from "@/hooks/usePermissions";
import { useChat } from "@/hooks/useChatState";
import {
  cachedDealRequirement,
  fetchDealRequirement,
  type ConversationDealRequirementState,
} from "@/lib/crm/conversation-deal-client";

export function useConversationDealRequirement(conversationId?: string) {
  const { tenant, currentOperatorId } = useChat();
  const [state, setState] = useState<ConversationDealRequirementState>(
    () =>
      cachedDealRequirement(conversationId, tenant, currentOperatorId) || {
        id: "",
        pending: false,
        currentRequired: false,
        error: "",
      },
  );
  useEffect(() => {
    if (!conversationId || conversationId === "valentina") return;
    let cancelled = false;
    const cached = cachedDealRequirement(conversationId, tenant, currentOperatorId);
    if (cached) {
      setState(cached);
    }
    const refresh = async () => {
      const latestCached = cachedDealRequirement(conversationId, tenant, currentOperatorId);
      if (latestCached && !cancelled) {
        setState(latestCached);
      }
      try {
        const nextState = await fetchDealRequirement(conversationId, tenant, currentOperatorId);
        if (!cancelled) {
          setState(nextState);
        }
      } catch (e) {
        if (!cancelled) {
          const fallback = cachedDealRequirement(conversationId, tenant, currentOperatorId);
          if (fallback && !fallback.pending) {
            setState(fallback);
          } else {
            setState({
              id: conversationId,
              pending: true,
              currentRequired: false,
              error: e instanceof Error ? e.message : "Falha ao verificar negociação.",
            });
          }
        }
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("crm-deals-changed", refresh);
    window.addEventListener("conversation-deal-context-changed", refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("crm-deals-changed", refresh);
      window.removeEventListener("conversation-deal-context-changed", refresh);
    };
  }, [conversationId, tenant, currentOperatorId]);
  if (!conversationId || conversationId === "valentina")
    return { pending: false, currentRequired: false, error: "" };
  const cached = cachedDealRequirement(conversationId, tenant, currentOperatorId);
  if (state.id === conversationId && (!cached || cached === state)) return state;
  if (cached) return cached;
  if (state.id === conversationId) return state;
  return { pending: false, currentRequired: false, error: "" };
}

export function ConversationDealRequirement({
  conversationId,
  contactId,
  customerName,
  error,
  selectionRequired,
  minimized,
  onMinimizedChange,
  onRequestFinish,
}: {
  conversationId: string;
  contactId?: string;
  customerName?: string;
  error?: string;
  selectionRequired?: boolean;
  minimized?: boolean;
  onMinimizedChange?: (next: boolean) => void;
  onRequestFinish?: () => void;
}) {
  const { canSendInternalNotes } = usePermissions();
  const [showNoteComposer, setShowNoteComposer] = useState(false);
  const [internalMinimized, setInternalMinimized] = useState(false);

  const isControlled = typeof minimized === "boolean";
  const isMinimized = isControlled ? minimized : internalMinimized;
  const setMinimized = (next: boolean) => {
    if (!isControlled) setInternalMinimized(next);
    onMinimizedChange?.(next);
  };

  useEffect(() => {
    setShowNoteComposer(false);
    setInternalMinimized(false);
  }, [conversationId]);

  useEffect(() => {
    if (!canSendInternalNotes || !conversationId || conversationId === "valentina") return;
    const handleFilesEnqueued = (event: Event) => {
      const custom = event as CustomEvent<{ conversationId?: string }>;
      if (custom.detail?.conversationId === conversationId) {
        setShowNoteComposer(true);
      }
    };
    window.addEventListener(INLINE_NOTE_FILES_EVENT, handleFilesEnqueued);
    return () => window.removeEventListener(INLINE_NOTE_FILES_EVENT, handleFilesEnqueued);
  }, [canSendInternalNotes, conversationId]);

  if (isMinimized) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-2">
        {showNoteComposer && canSendInternalNotes && conversationId !== "valentina" && (
          <InlineChatNoteComposer
            conversationId={conversationId}
            onClose={() => setShowNoteComposer(false)}
          />
        )}
        <div
          role="status"
          data-chat-deal-hub-minimized="true"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-red-500/45 bg-card/95 px-3.5 py-2.5 shadow-sm"
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/80 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground shrink-0">
              <Eye className="h-3 w-3" />
              <span>Somente leitura</span>
            </span>
            <p className="text-xs text-muted-foreground truncate">
              {selectionRequired
                ? "Escolha a negociação atual para responder este atendimento."
                : "Vincule ou crie uma negociação para responder este atendimento."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canSendInternalNotes && conversationId !== "valentina" && (
              <button
                type="button"
                data-chat-annotation-trigger="deal-requirement"
                onClick={() => setShowNoteComposer((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold shadow-xs transition-colors cursor-pointer shrink-0 ${
                  showNoteComposer
                    ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                    : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
                }`}
              >
                <Lock className="h-3.5 w-3.5 text-amber-500" />
                <span>{showNoteComposer ? "Fechar Anotação" : "Anotação"}</span>
              </button>
            )}
            {onRequestFinish && (
              <SystemTooltip content="Finalizar esta conversa mesmo sem negociação selecionada">
                <button
                  type="button"
                  data-chat-deal-hub-finish="true"
                  onClick={onRequestFinish}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 px-2.5 py-1.5 text-xs font-semibold text-foreground shadow-xs transition-colors cursor-pointer shrink-0"
                >
                  <CheckCircle className="h-3.5 w-3.5 text-primary" />
                  <span>Finalizar</span>
                </button>
              </SystemTooltip>
            )}
            <SystemTooltip content="Expandir painel para escolher ou vincular uma negociação">
              <button
                type="button"
                data-chat-deal-hub-toggle="expand"
                onClick={() => setMinimized(false)}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 hover:bg-red-700 px-3 py-1.5 text-xs font-bold text-white shadow-xs transition-colors cursor-pointer shrink-0"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span>{selectionRequired ? "Escolher negociação" : "Vincular negociação"}</span>
              </button>
            </SystemTooltip>
          </div>
        </div>
        {error && (
          <p role="alert" className="px-1 text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div
      data-chat-deal-hub-expanded="true"
      className="w-full max-h-[76vh] space-y-3 overflow-y-auto rounded-2xl border-2 border-red-600/70 dark:border-red-500/70 bg-card p-4 shadow-xl"
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
        <div className="min-w-0">
          <p role="alert" className="text-sm font-bold text-foreground">
            {selectionRequired
              ? "Escolha a negociação atual deste atendimento"
              : "Vincule uma negociação para iniciar o atendimento"}
          </p>
          <p className="text-xs text-muted-foreground">
            {selectionRequired
              ? 'Há negociações disponíveis (em andamento ou pausadas), mas nenhuma foi escolhida como atual. Selecione pelo menu suspenso ou clique em "Escolher essa" diretamente em um dos cards abaixo.'
              : "As mensagens recebidas estão preservadas. Associe um card ou crie uma negociação para continuar."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {canSendInternalNotes && conversationId !== "valentina" && (
            <button
              type="button"
              data-chat-annotation-trigger="deal-requirement"
              onClick={() => setShowNoteComposer((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold shadow-xs transition-colors cursor-pointer shrink-0 ${
                showNoteComposer
                  ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-400"
                  : "border-border/90 bg-background hover:bg-muted/70 hover:border-amber-500/50 text-foreground"
              }`}
            >
              <Lock className="h-3.5 w-3.5 text-amber-500" />
              <span>{showNoteComposer ? "Fechar Anotação" : "Anotação"}</span>
            </button>
          )}
          {onRequestFinish && (
            <SystemTooltip content="Finalizar esta conversa mesmo sem negociação selecionada">
              <button
                type="button"
                data-chat-deal-hub-finish="true"
                onClick={onRequestFinish}
                className="inline-flex items-center gap-1.5 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-primary/50 px-3 py-1.5 text-xs font-semibold text-foreground shadow-xs transition-colors cursor-pointer shrink-0"
              >
                <CheckCircle className="h-3.5 w-3.5 text-primary" />
                <span>Finalizar</span>
              </button>
            </SystemTooltip>
          )}
          <SystemTooltip content="Minimizar painel para visualizar a conversa em modo somente leitura">
            <button
              type="button"
              data-chat-deal-hub-toggle="minimize"
              onClick={() => setMinimized(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-border/90 bg-background hover:bg-muted/70 hover:border-foreground/30 px-3 py-1.5 text-xs font-semibold text-foreground shadow-xs transition-colors cursor-pointer shrink-0"
            >
              <Minimize2 className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Minimizar</span>
            </button>
          </SystemTooltip>
        </div>
      </div>
      {showNoteComposer && canSendInternalNotes && conversationId !== "valentina" && (
        <InlineChatNoteComposer
          conversationId={conversationId}
          onClose={() => setShowNoteComposer(false)}
        />
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <ConversationDealsPanel
        conversationId={conversationId}
        contactId={contactId}
        customerName={customerName}
        variant="chat"
      />
    </div>
  );
}
