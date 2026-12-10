import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@/hooks/useChatState";
import { usePermissions } from "@/hooks/usePermissions";
import {
  UserPlus,
  ArrowRightLeft,
  CheckCircle,
  User,
  X,
  BookOpen,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { SharedFiles } from "@/components/chat/SharedFiles";
import { getAiPersona } from "@/lib/ai-persona";
import { AiAvatar } from "@/components/ui/AiAvatar";
import { ConversationDealTransferContext } from "@/components/crm/ConversationDealContext";
import { cachedDealContext, fetchDealContext } from "@/lib/crm/conversation-deal-client";
import { getPermittedDealActions, resolveTransferTargetDeal } from "@/lib/crm/chat-transfer-deal-action";
import { isManualTransferReasonRequired } from "@/lib/crm/manual-transfer-reason";
import {
  ChatTransferDealActionModal,
  type PendingChatTransferIntent,
} from "@/components/chat/ChatTransferDealActionModal";
import {
  OperatorInitialQuickBar,
  OperatorAvatarWithInitial,
  type OperatorInitialMatchMeta,
} from "@/components/chat/OperatorInitialQuickBar";
import {
  sortAlphabeticallyByName,
  getAvailableInitials,
  cycleItemByInitial,
  normalizeInitialLetter,
  isEditableKeyboardTarget,
  extractInitialKeyFromKeyboardEvent,
} from "@/lib/operator-initial-navigation";

interface MobileActionsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const MobileActionsModal: React.FC<MobileActionsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const {
    activeChat,
    currentOperatorId,
    captureChat,
    finishChat,
    operators,
    sectors,
    transferChat,
    setActiveView,
    tenant,
  } = useChat();
  const {
    permissions,
    canCaptureChat,
    canOverrideChat,
    canTransferChat,
    canFinishChat,
    canViewCrm,
    canCloseDeals,
    canEditDeals,
    canMoveStages,
  } = usePermissions();

  const persona = getAiPersona(tenant || "valem");

  const [showTransferSelect, setShowTransferSelect] = useState(false);
  const [selectedSectorFilterId, setSelectedSectorFilterId] = useState<string | null>(null);
  const [transferDealSelection, setTransferDealSelection] = useState<
    { dealId: string; expectedVersion: number } | undefined
  >(undefined);
  const [pendingTransferIntent, setPendingTransferIntent] =
    useState<PendingChatTransferIntent | null>(null);
  const [showCustomerFile, setShowCustomerFile] = useState(false);
  const [showFinishConfirm, setShowFinishConfirm] = useState(false);
  const [highlightedOpId, setHighlightedOpId] = useState<string | null>(null);
  const [initialMeta, setInitialMeta] = useState<OperatorInitialMatchMeta | null>(null);
  const transferListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setTransferDealSelection(undefined);
    if (!showTransferSelect) {
      setSelectedSectorFilterId(null);
    }
  }, [showTransferSelect, activeChat?.id]);

  const initiateMobileTransfer = useCallback(
    async (targetOpId: string, sectorName: string | null = null) => {
      if (!activeChat) return;
      const targetOp = targetOpId ? operators.find((op) => op.id === targetOpId) : null;
      if (!targetOpId || !targetOp) {
        return;
      }
      const targetLabel = targetOp.name;

      let resolvedContext =
        tenant && currentOperatorId
          ? cachedDealContext(tenant, currentOperatorId, activeChat.id)
          : undefined;
      if (!resolvedContext && tenant && currentOperatorId) {
        resolvedContext = await fetchDealContext(
          tenant,
          currentOperatorId,
          activeChat.id,
        ).catch(() => undefined);
      }

      const currentDeal = resolveTransferTargetDeal(resolvedContext);
      const dealPerms = getPermittedDealActions(
        {
          canViewCrm,
          canCloseDeals,
          canEditDeals,
          canMoveStages,
          canSendToHiddenStagesOrPipelines: Boolean(
            permissions?.crm?.canSendToHiddenStagesOrPipelines,
          ),
        },
        currentDeal?.status,
      );

      const shouldPromptTransferReason =
        isManualTransferReasonRequired(tenant) && targetOpId !== currentOperatorId;

      if ((currentDeal && dealPerms.hasAnyAction) || shouldPromptTransferReason) {
        setShowTransferSelect(false);
        setHighlightedOpId(null);
        setInitialMeta(null);
        setPendingTransferIntent({
          conversationId: activeChat.id,
          contactName: activeChat.name,
          sectorName,
          targetOperatorId: targetOpId,
          targetLabel,
          dealSelection: transferDealSelection,
          currentDeal: currentDeal && dealPerms.hasAnyAction ? currentDeal : null,
        });
        return;
      }

      if (await transferChat(activeChat.id, sectorName, targetOpId, transferDealSelection)) {
        setShowTransferSelect(false);
        setHighlightedOpId(null);
        setInitialMeta(null);
        onClose();
      }
    },
    [
      activeChat,
      operators,
      tenant,
      currentOperatorId,
      canViewCrm,
      canCloseDeals,
      canEditDeals,
      canMoveStages,
      permissions?.crm?.canSendToHiddenStagesOrPipelines,
      transferDealSelection,
      transferChat,
      onClose,
    ],
  );

  const sortedSectors = useMemo(() => sortAlphabeticallyByName(sectors), [sectors]);
  const selectedSectorFilter = useMemo(
    () => (selectedSectorFilterId ? sectors.find((s) => s.id === selectedSectorFilterId) || null : null),
    [sectors, selectedSectorFilterId],
  );
  const sortedOperators = useMemo(() => {
    const baseOps = operators.filter((op) => op.id !== currentOperatorId);
    const filtered = selectedSectorFilter
      ? baseOps.filter((op) => selectedSectorFilter.operatorIds.includes(op.id))
      : baseOps;
    return sortAlphabeticallyByName(filtered);
  }, [operators, currentOperatorId, selectedSectorFilter]);
  const availableInitials = useMemo(
    () => getAvailableInitials(sortedOperators),
    [sortedOperators],
  );

  const handleCycleInitial = useCallback(
    (letter: string) => {
      const match = cycleItemByInitial({
        items: sortedOperators,
        letter,
        currentActiveId: highlightedOpId,
      });
      if (match) {
        setHighlightedOpId(match.id);
        setInitialMeta({
          letter: match.letter,
          position: match.matchPosition,
          total: match.matchCount,
        });
        requestAnimationFrame(() => {
          const container = transferListRef.current;
          if (!container) return;
          const rows = container.querySelectorAll<HTMLElement>("[data-transfer-op-id]");
          for (const row of Array.from(rows)) {
            if (row.getAttribute("data-transfer-op-id") === match.id) {
              row.scrollIntoView({ block: "nearest", behavior: "smooth" });
              break;
            }
          }
        });
      }
    },
    [sortedOperators, highlightedOpId],
  );

  useEffect(() => {
    if (!isOpen || !activeChat || !showTransferSelect) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableKeyboardTarget(e.target)) return;
      if (e.key === "Enter" && highlightedOpId) {
        const target = sortedOperators.find((op) => op.id === highlightedOpId);
        if (target) {
          e.preventDefault();
          void initiateMobileTransfer(target.id, null);
        }
        return;
      }
      const initialKey = extractInitialKeyFromKeyboardEvent(e);
      if (initialKey) {
        e.preventDefault();
        handleCycleInitial(initialKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isOpen,
    activeChat,
    showTransferSelect,
    highlightedOpId,
    sortedOperators,
    initiateMobileTransfer,
    handleCycleInitial,
  ]);

  if (!isOpen && !pendingTransferIntent) return null;
  if (pendingTransferIntent) {
    return (
      <ChatTransferDealActionModal
        open={Boolean(pendingTransferIntent)}
        intent={pendingTransferIntent}
        onClose={() => {
          setPendingTransferIntent(null);
          onClose();
        }}
        onCompleted={() => {
          setPendingTransferIntent(null);
          onClose();
        }}
      />
    );
  }
  if (!activeChat) return null;

  const isAiChat =
    activeChat.id === "valentina" ||
    activeChat.id === "fagner" ||
    activeChat.contactId === "valentina" ||
    activeChat.contactId === "fagner";

  // Permissões RBAC e Estado do Chat
  const canCapture = canCaptureChat;
  const canTransfer = canTransferChat;
  const canFinish = canFinishChat;

  // O chat pertence ao operador atual?
  const isMine = activeChat.operatorId === currentOperatorId && activeChat.queue === "meus";

  // O chat está na fila/bot aguardando captura?
  const isPendingInQueue =
    !activeChat.operatorId &&
    activeChat.queue !== "finalizados" &&
    !isAiChat;
  const canTakeFromOther = !!activeChat.operatorId && !isMine && canOverrideChat && activeChat.queue === "meus";

  const handleCapture = () => {
    captureChat(activeChat.id);
    onClose();
  };

  const handleFinish = () => {
    finishChat(activeChat.id);
    onClose();
  };

  const handleTransfer = async (targetOpId: string, sectorName: string | null = null) => {
    await initiateMobileTransfer(targetOpId, sectorName);
  };

  return (
    <AnimatePresence>
      {/* ── MODAL PRINCIPAL: AÇÕES DE ATENDIMENTO ── */}
      {!showCustomerFile ? (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4">
          {/* Backdrop overlay */}
          <div className="absolute inset-0" onClick={onClose} />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Ações de atendimento"
            initial={{ opacity: 0, y: 100 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 100 }}
            transition={{ type: "spring", damping: 25, stiffness: 300 }}
            className="relative w-full max-w-md max-h-[88dvh] min-w-0 overflow-y-auto bg-card border border-border rounded-t-3xl sm:rounded-3xl p-4 sm:p-5 shadow-2xl z-10 flex flex-col gap-4"
          >
            {/* Header do Modal */}
            <div className="flex items-center justify-between gap-2 border-b border-border pb-3 min-w-0">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-10 h-10 rounded-full bg-primary-soft text-primary font-bold flex items-center justify-center text-sm border border-primary/20 shrink-0 overflow-hidden">
                  {isAiChat ? (
                    <AiAvatar tenantId={tenant} className="w-full h-full rounded-full" />
                  ) : activeChat.avatar ? (
                    <img
                      src={activeChat.avatar}
                      alt={activeChat.name}
                      className="w-full h-full rounded-full object-cover"
                    />
                  ) : (
                    activeChat.name.charAt(0)
                  )}
                </div>
                <div className="flex flex-col min-w-0 flex-1">
                  <h3 className="text-sm font-bold text-foreground leading-tight truncate">
                    {activeChat.name}
                  </h3>
                  <span className="text-[11px] text-muted-foreground font-medium truncate">
                    {isAiChat ? "Assistente Virtual IA" : "Ações de Atendimento"}
                  </span>
                </div>
              </div>
              <button
                type="button"
                aria-label="Fechar"
                onClick={onClose}
                className="w-10 h-10 rounded-full flex items-center justify-center bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* CASO 1: AÇÕES DA IA */}
            {isAiChat ? (
              <div className="flex flex-col gap-2.5 py-1">
                <button
                  onClick={() => {
                    setActiveView("valentina");
                    onClose();
                  }}
                  className="w-full py-3 px-4 rounded-2xl bg-primary-soft text-primary font-bold text-xs flex items-center gap-3 border border-primary/20 hover:bg-primary-soft/80 transition cursor-pointer"
                >
                  <BookOpen className="w-4 h-4" />
                  <span>Ver Feed & Sugestões {persona.gender === "female" ? "da" : "do"} {persona.name}</span>
                </button>
              </div>
            ) : showFinishConfirm ? (
              /* CASO 2.5: CONFIRMAÇÃO DE FINALIZAÇÃO */
              <div className="flex flex-col gap-3.5 py-1">
                <div className="flex items-start gap-3">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 border border-primary/20 text-primary">
                    <CheckCircle className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <h4 className="text-sm font-extrabold text-foreground">Finalizar Atendimento?</h4>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Encerrar a conversa com <strong className="text-foreground">{activeChat.name}</strong> e mover para Finalizados?
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowFinishConfirm(false)}
                    className="flex-1 py-2.5 rounded-xl border border-border bg-card text-xs font-bold text-muted-foreground hover:bg-muted transition cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleFinish}
                    className="flex-1 py-2.5 rounded-xl bg-primary text-xs font-bold text-primary-foreground hover:opacity-90 shadow-soft transition cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <CheckCircle className="w-3.5 h-3.5" />
                    Sim, Finalizar
                  </button>
                </div>
              </div>
            ) : !showTransferSelect ? (
              /* CASO 2: AÇÕES DE CLIENTE REAL (PARIDADE 100% COM PC) */
              <div className="flex flex-col gap-2.5 py-1">
                {/* Capturar Atendimento (Disponível apenas se o atendimento estiver na Fila e NÃO for do operador) */}
                {isPendingInQueue && canCapture && (
                  <motion.button
                    whileTap={{ scale: 0.96 }}
                    onClick={handleCapture}
                    className="w-full py-3 px-4 rounded-2xl bg-primary text-primary-foreground font-bold text-xs flex items-center justify-center gap-2.5 shadow-soft hover:opacity-90 transition cursor-pointer"
                  >
                    <UserPlus className="w-4.5 h-4.5" />
                    <span>Capturar Atendimento para Mim</span>
                  </motion.button>
                )}
                {canTakeFromOther && (
                  <motion.button
                    whileTap={{ scale: 0.96 }}
                    onClick={handleCapture}
                    className="w-full py-3 px-4 rounded-2xl bg-primary text-primary-foreground font-bold text-xs flex items-center justify-center gap-2.5 shadow-soft hover:opacity-90 transition cursor-pointer"
                  >
                    <UserPlus className="w-4.5 h-4.5" />
                    <span>Assumir Atendimento</span>
                  </motion.button>
                )}

                {/* Transferir Atendimento (Se tiver permissão) */}
                {canTransfer && (isMine || canOverrideChat || !activeChat.operatorId) && activeChat.queue !== "finalizados" && (
                  <motion.button
                    whileTap={{ scale: 0.96 }}
                    onClick={() => setShowTransferSelect(true)}
                    className="w-full py-3 px-4 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold text-xs flex items-center justify-center gap-2.5 border border-emerald-500/20 hover:bg-emerald-500/20 transition cursor-pointer"
                  >
                    <ArrowRightLeft className="w-4 h-4" />
                    <span>Transferir para Outro Operador</span>
                  </motion.button>
                )}

                {/* Finalizar Atendimento (Verde Padrão do Sistema - Emerald 500/600) */}
                {(isMine || (isPendingInQueue && canCapture)) && canFinish && activeChat.queue !== "finalizados" && (
                  <motion.button
                    whileTap={{ scale: 0.96 }}
                    onClick={() => setShowFinishConfirm(true)}
                    className="w-full py-3 px-4 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-xs flex items-center justify-center gap-2.5 shadow-soft transition cursor-pointer"
                  >
                    <CheckCircle className="w-4 h-4" />
                    <span>Finalizar Atendimento</span>
                  </motion.button>
                )}

                {/* Ver Ficha Cadastral do Cliente (Abre as 3 Abas: Dados / Arquivos / Eventos) */}
                <motion.button
                  whileTap={{ scale: 0.96 }}
                  onClick={() => setShowCustomerFile(true)}
                  className="w-full py-3 px-4 rounded-2xl bg-muted text-foreground font-bold text-xs flex items-center justify-center gap-2.5 hover:bg-muted/80 transition cursor-pointer"
                >
                  <User className="w-4 h-4 text-muted-foreground" />
                  <span>Ver Ficha Cadastral do Cliente</span>
                </motion.button>
              </div>
            ) : (
              /* Seleção de Operador ou Setor para Transferência */
              <div className="flex flex-col gap-2.5 py-1 w-full max-w-full min-w-0">
                <div className="flex items-center justify-between gap-2 border-b border-border pb-2 min-w-0">
                  <span className="text-xs font-bold text-foreground truncate">
                    Selecione o Operador Responsável:
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowTransferSelect(false);
                      setSelectedSectorFilterId(null);
                      setHighlightedOpId(null);
                      setInitialMeta(null);
                    }}
                    className="inline-flex min-h-9 items-center px-2 text-xs text-primary font-bold hover:underline cursor-pointer shrink-0"
                  >
                    Voltar
                  </button>
                </div>

                {activeChat.id !== "valentina" && (
                  <div className="w-full max-w-full min-w-0 overflow-hidden [&_button]:w-full [&_button]:max-w-full [&_button]:min-w-0 [&_button]:min-h-10 [&_button]:h-auto [&_button]:py-2 [&_button>span]:min-w-0 [&_button>span]:flex-1 [&_button>span]:whitespace-normal [&_button>span]:break-words [&_button>span]:line-clamp-2 [&_button>span]:text-left [&>div>span:last-child]:whitespace-normal [&>div>span:last-child]:break-words">
                    <ConversationDealTransferContext
                      conversationId={activeChat.id}
                      onChange={setTransferDealSelection}
                    />
                  </div>
                )}

                {sortedSectors.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSectorFilterId(null);
                        setHighlightedOpId(null);
                        setInitialMeta(null);
                      }}
                      className={`inline-flex min-h-9 items-center justify-center rounded-full px-3 py-1.5 text-[11px] font-bold transition cursor-pointer ${
                        selectedSectorFilterId === null
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:bg-muted/80"
                      }`}
                    >
                      Todos os setores
                    </button>
                    {sortedSectors.map((sec) => {
                      const active = selectedSectorFilterId === sec.id;
                      return (
                        <button
                          type="button"
                          key={sec.id}
                          onClick={() => {
                            setSelectedSectorFilterId(active ? null : sec.id);
                            setHighlightedOpId(null);
                            setInitialMeta(null);
                          }}
                          className={`inline-flex min-h-9 items-center justify-center rounded-full px-3 py-1.5 text-[11px] font-bold transition cursor-pointer ${
                            active
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground hover:bg-muted/80"
                          }`}
                        >
                          {sec.name}
                        </button>
                      );
                    })}
                  </div>
                )}

                {sortedOperators.length > 0 && (
                  <div className="w-full max-w-full min-w-0 [&_button]:min-h-8 [&_button]:min-w-8 [&_button]:h-8 [&_button]:px-2 [&_button]:text-[11px]">
                    <OperatorInitialQuickBar
                      initials={availableInitials}
                      activeLetter={
                        highlightedOpId
                          ? normalizeInitialLetter(
                              sortedOperators.find((op) => op.id === highlightedOpId)?.name,
                            )
                          : null
                      }
                      matchMeta={initialMeta}
                      onSelectLetter={handleCycleInitial}
                    />
                  </div>
                )}

                <div
                  ref={transferListRef}
                  className="max-h-60 overflow-y-auto flex flex-col gap-1.5 pr-1 min-w-0"
                >
                  <div className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground px-1 pt-0.5 truncate">
                    {selectedSectorFilter
                      ? `Operadores em ${selectedSectorFilter.name} (A–Z)`
                      : "Operadores (A–Z)"}
                  </div>
                  {sortedOperators.length === 0 ? (
                    <div className="py-3 text-center text-xs text-muted-foreground italic">
                      Nenhum operador disponível neste setor
                    </div>
                  ) : (
                    sortedOperators.map((op) => {
                      const isHighlighted = op.id === highlightedOpId;
                      return (
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.97 }}
                          key={op.id}
                          data-transfer-op-id={op.id}
                          onClick={() => handleTransfer(op.id, selectedSectorFilter?.name ?? null)}
                          className={`flex min-h-11 min-w-0 items-center justify-between gap-2 p-2.5 rounded-xl text-left transition cursor-pointer ${
                            isHighlighted
                              ? "bg-primary/15 ring-1 ring-primary/40 shadow-2xs"
                              : "bg-muted/60 hover:bg-primary-soft"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <OperatorAvatarWithInitial
                              name={op.name}
                              avatar={op.avatar}
                              sizeClassName="w-7 h-7 text-[11px]"
                              highlighted={isHighlighted}
                            />
                            <span className="text-xs font-bold text-foreground truncate">
                              {op.name}
                            </span>
                          </div>
                          <span className="text-[10px] font-bold text-primary shrink-0">
                            {isHighlighted ? "Transferir ↵" : "Transferir"}
                          </span>
                        </motion.button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </motion.div>
        </div>
      ) : (
        /* ── MODAL FULLSCREEN / DRAWER: FICHA CADASTRAL DO CLIENTE (DADOS / ARQUIVOS / EVENTOS) ── */
        <div className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-4">
          <div className="absolute inset-0" onClick={() => setShowCustomerFile(false)} />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Ficha cadastral completa"
            initial={{ opacity: 0, y: "100%" }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: "100%" }}
            transition={{ type: "spring", damping: 26, stiffness: 280 }}
            className="relative w-full max-w-lg h-[92dvh] bg-card border border-border rounded-t-3xl sm:rounded-3xl shadow-2xl z-10 flex flex-col overflow-hidden"
          >
            {/* Header Ficha Cadastral */}
            <div className="flex items-center justify-between gap-2 p-4 border-b border-border bg-muted/40 shrink-0 min-w-0">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-10 h-10 rounded-full bg-primary-soft text-primary font-bold flex items-center justify-center text-sm border border-primary/20 shrink-0 overflow-hidden">
                  {isAiChat ? (
                    <AiAvatar tenantId={tenant} className="w-full h-full rounded-full" />
                  ) : activeChat.avatar ? (
                    <img
                      src={activeChat.avatar}
                      alt={activeChat.name}
                      className="w-full h-full rounded-full object-cover"
                    />
                  ) : (
                    activeChat.name.charAt(0)
                  )}
                </div>
                <div className="flex flex-col min-w-0 flex-1">
                  <h3 className="text-sm font-bold text-foreground leading-tight truncate">
                    {activeChat.name}
                  </h3>
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold truncate">
                    Ficha Cadastral Completa
                  </span>
                </div>
              </div>
              <button
                type="button"
                aria-label="Fechar ficha cadastral"
                onClick={() => setShowCustomerFile(false)}
                className="w-10 h-10 rounded-full flex items-center justify-center bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Conteúdo Ficha Cadastral: SharedFiles (Dados, Arquivos, Eventos) */}
            <div className="flex-1 overflow-y-auto p-2">
              <SharedFiles />
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
