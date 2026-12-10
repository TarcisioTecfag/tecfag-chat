import React, { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import {
  Building2,
  User,
  Star,
  MessageSquare,
  MessageCircle,
  Clock,
  AlertTriangle,
  CheckCircle2,
  MoreVertical,
  Pencil,
  Copy,
  Trash2,
  ListTodo,
  ArrowRight,
  EyeOff,
  Check,
  X,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { invalidateDealCache, prefetchDealDetail, seedDealPreview } from "@/lib/crm/deal-prefetch";
import {
  formatTaskScheduleTooltip,
  getNextTaskDisplayMeta,
} from "@/lib/crm/next-task-display";
import { getDealStatusMeta } from "./deal-status-config";
import {
  computeServiceSlaSnapshot,
  getServicePriorityMeta,
  type PipelineMode,
  type PipelineServiceConfig,
} from "@/lib/crm/service-pipeline-policy";
import {
  AppNavLink,
  handleMiddleClickAuxOpen,
  handleMiddleClickMouseDown,
  handleModifiedNewTabClick,
} from "@/components/ui/AppNavLink";
import { buildChatRoutePath } from "@/lib/app-routes";

export {
  formatTaskScheduleTooltip,
  getNextTaskDisplayMeta,
  type NextTaskDisplayMeta,
  type NextTaskScheduleInput,
  type NextTaskScheduleState,
} from "@/lib/crm/next-task-display";

// Singleton de formatação monetária (evita instanciar Intl.NumberFormat centenas de vezes por render)
const BRL_CURRENCY_FORMATTER = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

// Contenção de layout/pintura por card para isolar repaints na GPU/CPU
const CARD_CONTAIN_STYLE: React.CSSProperties = {
  contain: "layout paint style",
};

// ── SINGLETON GLOBAL DE TOOLTIP LEVE PARA CARDS DO KANBAN (ZERO HOOKS / ZERO RE-RENDERS) ──
let sharedTooltipEl: HTMLDivElement | null = null;
let sharedTooltipTimer: number | null = null;

function getEffectiveDocumentZoom(): number {
  if (typeof window === "undefined") return 1;
  const raw = window.getComputedStyle(document.documentElement).zoom;
  const parsed = raw ? parseFloat(raw) : 1;
  return !isNaN(parsed) && parsed > 0 ? parsed : 1;
}

export function hideSharedCardTooltip() {
  if (sharedTooltipTimer !== null) {
    window.clearTimeout(sharedTooltipTimer);
    sharedTooltipTimer = null;
  }
  if (sharedTooltipEl) {
    sharedTooltipEl.style.opacity = "0";
    sharedTooltipEl.style.transform = "translate3d(-9999px, -9999px, 0)";
  }
}

function showSharedCardTooltip(target: HTMLElement, text: string) {
  if (typeof document === "undefined") return;
  if (document.body?.dataset?.crmInteracting === "true") {
    hideSharedCardTooltip();
    return;
  }

  if (sharedTooltipTimer !== null) {
    window.clearTimeout(sharedTooltipTimer);
  }

  sharedTooltipTimer = window.setTimeout(() => {
    sharedTooltipTimer = null;
    if (document.body?.dataset?.crmInteracting === "true" || !target.isConnected) {
      hideSharedCardTooltip();
      return;
    }

    if (!sharedTooltipEl) {
      sharedTooltipEl = document.createElement("div");
      sharedTooltipEl.setAttribute("role", "tooltip");
      sharedTooltipEl.className =
        "fixed top-0 left-0 z-[10150] pointer-events-none overflow-hidden rounded-xl bg-foreground px-3 py-1.5 text-xs font-semibold text-background shadow-lg whitespace-nowrap transition-opacity duration-100";
      sharedTooltipEl.style.opacity = "0";
      sharedTooltipEl.style.transform = "translate3d(-9999px, -9999px, 0)";
      document.body.appendChild(sharedTooltipEl);
    }

    sharedTooltipEl.textContent = text;

    const rect = target.getBoundingClientRect();
    const zoom = getEffectiveDocumentZoom();
    // Em navegadores onde getBoundingClientRect já está na mesma escala ou onde fixed sofre zoom
    const rectProbe = sharedTooltipEl.getBoundingClientRect();
    const tWidth = rectProbe.width || sharedTooltipEl.offsetWidth * zoom;
    const tHeight = rectProbe.height || sharedTooltipEl.offsetHeight * zoom;

    // Mede se 1px em translate3d sofre fator de zoom em relação a getBoundingClientRect
    const scaleRatio =
      sharedTooltipEl.offsetWidth > 0 ? rectProbe.width / sharedTooltipEl.offsetWidth : 1;

    let screenX = rect.left + rect.width / 2 - tWidth / 2;
    let screenY = rect.top - tHeight - 6;

    const maxScreenX = window.innerWidth - tWidth - 8;
    if (screenX < 8) screenX = 8;
    if (screenX > maxScreenX) screenX = Math.max(8, maxScreenX);
    if (screenY < 8) screenY = rect.bottom + 6;

    const cssX = Math.round(screenX / (scaleRatio || 1));
    const cssY = Math.round(screenY / (scaleRatio || 1));

    sharedTooltipEl.style.transform = `translate3d(${cssX}px, ${cssY}px, 0)`;
    sharedTooltipEl.style.opacity = "1";
  }, 180);
}

export function CardTooltip({
  content,
  disabled,
  children,
}: {
  content: React.ReactNode;
  disabled?: boolean;
  children: React.ReactElement;
}) {
  if (disabled || !content || typeof content !== "string") return children;
  const childProps = children.props as Record<string, any>;
  return React.cloneElement(children, {
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseEnter?.(e);
      showSharedCardTooltip(e.currentTarget, content);
    },
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseLeave?.(e);
      hideSharedCardTooltip();
    },
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      hideSharedCardTooltip();
      childProps.onPointerDown?.(e);
    },
  } as any);
}

export interface DealCardData {
  id: string;
  title: string;
  pipelineId: string;
  stageId: string;
  status: "open" | "won" | "lost" | "paused";
  value: string | number | null;
  currency?: string;
  rating?: number | null;
  operatorId?: string | null;
  ownerId?: string | null;
  accountId?: string | null;
  version: number;
  coolingAlertDays?: number | null;
  lastActivityAt?: string | Date | null;
  createdAt: string | Date;
  updatedAt: string | Date;
  closedAt?: string | Date | null;
  protocolNumber?: string | null;
  servicePriority?: "baixa" | "normal" | "alta" | "critica" | string | null;
  slaDueAt?: string | Date | null;
  slaPausedAt?: string | Date | null;
  slaPausedTotalSeconds?: number | null;
  resolutionOutcome?: string | null;
  isRetentionSaved?: boolean | null;
  originDealId?: string | null;
  reopenCount?: number | null;
  csatScore?: number | null;
  account?: {
    id: string;
    name: string;
    tradeName?: string | null;
    type?: "person" | "company";
    document?: string | null;
    documentType?: string | null;
    email?: string | null;
    phone?: string | null;
    city?: string | null;
    state?: string | null;
  } | null;
  conversationsCount?: number;
  contactsCount?: number;
  primaryConversationId?: string | null;
  primaryContactId?: string | null;
  nextTask?: {
    id?: string;
    title: string;
    type?: string;
    dueDate?: string | Date | null;
    isOverdue?: boolean;
    isToday?: boolean;
    isFuture?: boolean;
    hasNoDueDate?: boolean;
    responsibleName?: string | null;
  } | null;
}

export interface DealCardProps {
  deal: DealCardData;
  pipelineMode?: PipelineMode;
  serviceConfig?: PipelineServiceConfig;
  coolingDays?: number;
  coolingEnabled?: boolean;
  operatorName?: string;
  onClick?: (deal: DealCardData) => void;
  onQuickMove?: (dealId: string, newStageId: string, currentVersion: number) => void;
  onTaskCompleted?: (dealId: string, activityId: string) => void;
  onCreateTaskClick?: (deal: DealCardData) => void;
  onDuplicateClick?: (deal: DealCardData) => void;
  onDeleteClick?: (deal: DealCardData) => void;
  allStages?: Array<{ id: string; name: string; isVisible?: boolean }>;
  isDragging?: boolean;
  isOverlay?: boolean;
  onStartDrag?: (e: React.PointerEvent<HTMLDivElement>, deal: DealCardData) => void;
}

function parseInlineCurrencyInput(raw: string): number | null {
  const cleaned = raw.replace(/[R$\s]/g, "").trim();
  if (!cleaned) return null;
  let normalized = cleaned;
  if (cleaned.includes(",") && cleaned.includes(".")) {
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  } else if (cleaned.includes(",")) {
    normalized = cleaned.replace(",", ".");
  }
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

export const DealCard = React.memo(function DealCard({
  deal,
  pipelineMode = "commercial",
  serviceConfig,
  coolingDays = 10,
  coolingEnabled = true,
  operatorName,
  onClick,
  onQuickMove,
  onTaskCompleted,
  onCreateTaskClick,
  onDuplicateClick,
  onDeleteClick,
  allStages = [],
  isDragging = false,
  isOverlay = false,
  onStartDrag,
}: DealCardProps) {
  const isServiceMode = pipelineMode === "service";
  const [completingTask, setCompletingTask] = useState(false);
  const completingTaskRef = useRef(false);
  const [completedTaskIds, setCompletedTaskIds] = useState<string[]>([]);
  const [showQuickMenu, setShowQuickMenu] = useState(false);
  const [isEditingValue, setIsEditingValue] = useState(false);
  const [valueInput, setValueInput] = useState("");
  const [savingValue, setSavingValue] = useState(false);
  const [optimisticValue, setOptimisticValue] = useState<number | null | undefined>(undefined);
  const valueInputRef = useRef<HTMLInputElement | null>(null);
  const quickMenuRef = useRef<HTMLDivElement | null>(null);
  const hoverPrefetchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!showQuickMenu) return;
    const handlePointerDownOutside = (event: PointerEvent) => {
      if (quickMenuRef.current && !quickMenuRef.current.contains(event.target as Node)) {
        setShowQuickMenu(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowQuickMenu(false);
    };
    document.addEventListener("pointerdown", handlePointerDownOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDownOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [showQuickMenu]);

  useEffect(() => {
    setOptimisticValue(undefined);
  }, [deal.value]);

  useEffect(() => {
    if (isEditingValue) {
      window.setTimeout(() => {
        valueInputRef.current?.focus();
        valueInputRef.current?.select();
      }, 10);
    }
  }, [isEditingValue]);

  useEffect(() => {
    return () => {
      if (hoverPrefetchTimerRef.current !== null) {
        window.clearTimeout(hoverPrefetchTimerRef.current);
      }
    };
  }, []);

  // Cálculo de estagnação ("Esfriando há X dias")
  const rawDate = deal.lastActivityAt || deal.updatedAt || deal.createdAt;
  const lastActiveMs = typeof rawDate === "string" ? Date.parse(rawDate) : rawDate instanceof Date ? rawDate.getTime() : 0;
  const diffDays = lastActiveMs > 0 ? Math.max(0, Math.floor((Date.now() - lastActiveMs) / 86_400_000)) : 0;
  const isCooling = coolingEnabled && deal.status === "open" && diffDays >= coolingDays;

  // Formatação de valor com singleton (considerando valor otimista salvo inline)
  const effectiveRawSource = optimisticValue !== undefined ? optimisticValue : deal.value;
  const isNullValue = effectiveRawSource === null || effectiveRawSource === undefined || effectiveRawSource === "";
  const rawValue = !isNullValue ? Number(effectiveRawSource) : null;
  const formattedValue =
    rawValue !== null && !isNaN(rawValue) && rawValue > 0
      ? BRL_CURRENCY_FORMATTER.format(rawValue)
      : rawValue === 0 && optimisticValue === 0
      ? BRL_CURRENCY_FORMATTER.format(0)
      : !isNullValue && rawValue !== null && !isNaN(rawValue)
      ? BRL_CURRENCY_FORMATTER.format(rawValue)
      : null;

  const effectiveNextTask =
    deal.nextTask && (!deal.nextTask.id || !completedTaskIds.includes(deal.nextTask.id))
      ? deal.nextTask
      : null;
  const nextTaskDisplay = effectiveNextTask ? getNextTaskDisplayMeta(effectiveNextTask) : null;

  // Status visual padronizado em todo o sistema
  const statusMeta = getDealStatusMeta(deal.status, pipelineMode);
  const statusBadge = {
    label: statusMeta.label,
    color: statusMeta.badgeColor,
    icon: statusMeta.icon,
  };

  // Metadados de Serviço / Pós-Venda (calculados apenas quando pipelineMode === "service")
  const priorityMeta = isServiceMode ? getServicePriorityMeta(deal.servicePriority) : null;
  // Somente chamados com prazo sla_due_at definido entram na medição de SLA (sem retroativo em cards legados)
  const slaSnapshot = isServiceMode ? computeServiceSlaSnapshot(deal) : null;
  const slaBadgeClass =
    slaSnapshot?.state === "breached" || slaSnapshot?.state === "missed"
      ? "bg-primary/12 text-primary border-primary/30"
      : slaSnapshot?.state === "warning"
        ? "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/30"
        : slaSnapshot?.state === "paused"
          ? "bg-muted text-muted-foreground border-border"
          : slaSnapshot?.state === "met" || slaSnapshot?.state === "ok"
            ? "bg-muted/70 text-foreground/80 border-border"
            : "bg-muted text-muted-foreground border-border";

  const handleStartEditValue = (e: React.MouseEvent) => {
    e.stopPropagation();
    hideSharedCardTooltip();
    const initial =
      rawValue !== null && !isNaN(rawValue) && rawValue > 0
        ? String(rawValue).replace(".", ",")
        : "";
    setValueInput(initial);
    setIsEditingValue(true);
  };

  const handleSaveInlineValue = async () => {
    if (savingValue) return;
    const parsed = parseInlineCurrencyInput(valueInput);
    if (parsed === null) {
      toast.error("Informe um valor numérico válido.");
      return;
    }
    const previousOptimistic = optimisticValue;
    setSavingValue(true);
    setOptimisticValue(parsed);
    setIsEditingValue(false);
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: parsed }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao atualizar valor da negociação.");
      }
      invalidateDealCache(deal.id);
      seedDealPreview({ ...deal, value: parsed });
      toast.success("Valor atualizado!");
      window.dispatchEvent(
        new CustomEvent("crm:deal-value-updated", {
          detail: { dealId: deal.id, stageId: deal.stageId, value: parsed, previousValue: rawValue ?? 0 },
        }),
      );
    } catch (err: any) {
      setOptimisticValue(previousOptimistic);
      toast.error(err.message || "Erro ao atualizar valor.");
    } finally {
      setSavingValue(false);
    }
  };

  const dealHref = `/crm/deals/${encodeURIComponent(deal.id)}`;

  // Pointer Down para Drag customizado fluido sem disparar requisição HTTP no início do gesto
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    hideSharedCardTooltip();
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }
    if (isOverlay || isDragging || isEditingValue) return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; // apenas clique esquerdo sem modificador de nova guia
    const target = e.target as HTMLElement;
    // Não iniciar drag se clicou em botões, links ou menus internos (exceto o título do card que permite drag)
    const interactiveTarget = target.closest(
      'button, a, input, select, textarea, [role="button"], [data-no-drag]',
    );
    if (interactiveTarget && !interactiveTarget.hasAttribute("data-card-title-link")) {
      return;
    }
    seedDealPreview(deal);
    if (onStartDrag) {
      onStartDrag(e, deal);
    }
  };

  const handleCardClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isOverlay || isDragging || isEditingValue) return;
    if (handleModifiedNewTabClick(e, dealHref)) return;
    seedDealPreview(deal);
    if (!onStartDrag && onClick) {
      onClick(deal);
    }
  };

  const handleCardMouseEnter = () => {
    if (isOverlay || isDragging) return;
    if (typeof document !== "undefined" && document.body?.dataset?.crmInteracting === "true") {
      return;
    }
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
    }
    hoverPrefetchTimerRef.current = window.setTimeout(() => {
      hoverPrefetchTimerRef.current = null;
      if (typeof document !== "undefined" && document.body?.dataset?.crmInteracting === "true") {
        return;
      }
      prefetchDealDetail(deal.id, deal);
    }, 280);
  };

  const handleCardMouseLeave = () => {
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }
  };

  const [taskToCompleteConfirm, setTaskToCompleteConfirm] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [quickCompletionNote, setQuickCompletionNote] = useState("");

  // Abrir pop-up de confirmação antes de concluir tarefa pelo atalho do card
  const handleCompleteTask = (e: React.MouseEvent) => {
    e.stopPropagation();
    hideSharedCardTooltip();
    const taskId = effectiveNextTask?.id;
    if (!taskId || completingTaskRef.current || completingTask) return;
    setQuickCompletionNote("");
    setTaskToCompleteConfirm({
      id: taskId,
      title: (effectiveNextTask?.title || "Tarefa comercial").replace(/^Hoje:\s*/i, ""),
    });
  };

  // Confirmar e concluir tarefa rapidamente (com trava síncrona e atualização otimista imediata)
  const handleConfirmCompleteTask = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const targetTask = taskToCompleteConfirm;
    const taskId = targetTask?.id || effectiveNextTask?.id;
    if (!taskId || completingTaskRef.current || completingTask) return;
    const trimmedNote = quickCompletionNote.trim();
    completingTaskRef.current = true;
    setCompletingTask(true);
    setCompletedTaskIds((prev) => (prev.includes(taskId) ? prev : [...prev, taskId]));
    try {
      const res = await fetch(`/api/crm/deals/${deal.id}/activities/${taskId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "completed",
          ...(trimmedNote ? { completionNote: trimmedNote } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao concluir tarefa.");
      }
      invalidateDealCache(deal.id);
      seedDealPreview({ ...deal, nextTask: null });
      toast.success(
        trimmedNote ? "Tarefa concluída e anotação registrada!" : "Tarefa concluída!"
      );
      setTaskToCompleteConfirm(null);
      setQuickCompletionNote("");
      onTaskCompleted?.(deal.id, taskId);
      window.dispatchEvent(
        new CustomEvent("crm:deal-task-completed", {
          detail: { dealId: deal.id, activityId: taskId },
        }),
      );
    } catch (err: any) {
      setCompletedTaskIds((prev) => prev.filter((id) => id !== taskId));
      toast.error(err.message || "Erro ao concluir tarefa.");
    } finally {
      completingTaskRef.current = false;
      setCompletingTask(false);
    }
  };

  // Ação de abrir diretamente na conversa específica dentro do Mini Chat
  const handleOpenMiniChat = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.dispatchEvent(
      new CustomEvent("crm:open-mini-chat", {
        detail: {
          conversationId: deal.primaryConversationId || undefined,
          contactId: deal.primaryContactId || undefined,
          dealId: deal.id,
          phone: deal.account?.phone || undefined,
          name: deal.account?.name || deal.title,
        },
      })
    );
  };

  // Ação de abrir conversa completa no Chat (via evento desacoplado para não assinar useChat em cada card)
  const handleOpenFullChat = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.dispatchEvent(
      new CustomEvent("crm:open-full-chat", {
        detail: deal,
      })
    );
  };

  return (
    <div
      data-deal-card={deal.id}
      data-tour="crm.deal-card"
      data-stage-id={deal.stageId}
      onPointerDown={handlePointerDown}
      onMouseDown={(e) => handleMiddleClickMouseDown(e, dealHref)}
      onAuxClick={(e) => handleMiddleClickAuxOpen(e, dealHref)}
      onClick={handleCardClick}
      onMouseEnter={handleCardMouseEnter}
      onMouseLeave={handleCardMouseLeave}
      style={showQuickMenu || isOverlay ? undefined : CARD_CONTAIN_STYLE}
      className={`group relative flex flex-col justify-between h-[196px] min-h-[196px] max-h-[196px] rounded-xl border p-3 select-none ${
        showQuickMenu ? "overflow-visible z-30" : "overflow-hidden"
      } data-[is-ghost=true]:opacity-25 data-[is-ghost=true]:border-dashed data-[is-ghost=true]:border-2 data-[is-ghost=true]:border-primary/50 data-[is-ghost=true]:bg-primary/[0.04] data-[is-ghost=true]:pointer-events-none ${
        isOverlay
          ? "border-primary bg-card shadow-xl ring-2 ring-primary/80 cursor-grabbing pointer-events-none transition-none"
          : isDragging
          ? "opacity-25 border-dashed border-2 border-primary/50 bg-primary/[0.04] pointer-events-none"
          : isServiceMode && slaSnapshot?.state === "breached"
          ? "border-primary/45 bg-primary/[0.03] shadow-xs cursor-grab active:cursor-grabbing hover:border-primary/70 transition-colors duration-100"
          : isServiceMode && slaSnapshot?.state === "warning"
          ? "border-amber-500/45 bg-amber-500/[0.03] shadow-xs cursor-grab active:cursor-grabbing hover:border-primary/60 transition-colors duration-100"
          : !isServiceMode && isCooling
          ? "border-amber-400/70 dark:border-amber-500/50 bg-amber-500/[0.04] shadow-xs cursor-grab active:cursor-grabbing hover:border-primary/60 transition-colors duration-100"
          : deal.status === "won"
          ? isServiceMode
            ? "border-border bg-card/85 shadow-xs cursor-grab active:cursor-grabbing hover:border-primary/60 transition-colors duration-100"
            : "border-emerald-500/40 bg-emerald-500/[0.02] shadow-xs cursor-grab active:cursor-grabbing hover:border-primary/60 transition-colors duration-100"
          : deal.status === "lost"
          ? "border-destructive/30 bg-destructive/[0.02] shadow-xs cursor-grab active:cursor-grabbing hover:border-primary/60 transition-colors duration-100"
          : "border-border/80 bg-card shadow-xs cursor-grab active:cursor-grabbing hover:border-primary/60 transition-colors duration-100"
      }`}
    >
      {/* ── 1. TOPO: Título (altura fixa 36px) + Chip de Esfriamento + Menu ── */}
      <div className="flex items-start justify-between gap-1.5 min-h-[36px] max-h-[36px]">
        <CardTooltip content={deal.title} disabled={isOverlay}>
          <AppNavLink
            href={dealHref}
            data-card-title-link="true"
            onNavigate={() => {
              if (!onStartDrag && onClick) {
                seedDealPreview(deal);
                onClick(deal);
              }
            }}
            className="min-w-0 flex-1 break-words text-xs font-bold text-foreground leading-snug line-clamp-2 group-hover:text-primary transition-colors cursor-pointer"
          >
            {deal.title}
          </AppNavLink>
        </CardTooltip>

        <div className="flex items-center gap-1 shrink-0">
          {/* Chip compacto de Prioridade (Pós-Venda) ou Esfriamento (Comercial) */}
          {isServiceMode && priorityMeta && (priorityMeta.value === "critica" || priorityMeta.value === "alta") ? (
            <CardTooltip content={`Prioridade: ${priorityMeta.label}`} disabled={isOverlay}>
              <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold shrink-0 ${priorityMeta.badgeClass}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${priorityMeta.dotClass}`} />
                <span>{priorityMeta.shortLabel}</span>
              </span>
            </CardTooltip>
          ) : !isServiceMode && isCooling ? (
            <CardTooltip
              content={`Esfriando há ${diffDays} ${diffDays === 1 ? "dia" : "dias"} sem atividade recente`}
              disabled={isOverlay}
            >
              <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 border border-amber-500/35 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300 shrink-0">
                <AlertTriangle className="h-2.5 w-2.5 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>{diffDays}d</span>
              </span>
            </CardTooltip>
          ) : null}

          {/* Menu Rápido de Ações */}
          <div ref={quickMenuRef} className="relative">
            <CardTooltip content="Ações rápidas" disabled={isOverlay}>
              <button
                type="button"
                aria-label={`${isServiceMode ? "Ações do chamado" : "Ações da negociação"} ${deal.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowQuickMenu(!showQuickMenu);
                }}
                className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <MoreVertical className="h-3.5 w-3.5" />
              </button>
            </CardTooltip>

            {showQuickMenu && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-6 z-30 w-48 rounded-xl border border-border bg-popover p-1.5 shadow-xl text-[11px] font-medium text-popover-foreground animate-in fade-in zoom-in-95"
              >
                <AppNavLink
                  href={dealHref}
                  onNavigate={() => {
                    setShowQuickMenu(false);
                    onClick?.(deal);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-accent hover:text-accent-foreground cursor-pointer transition-colors"
                >
                  <Pencil className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <span>{isServiceMode ? "Editar Chamado" : "Editar Negociação"}</span>
                </AppNavLink>

                <button
                  type="button"
                  onClick={() => {
                    setShowQuickMenu(false);
                    onCreateTaskClick ? onCreateTaskClick(deal) : onClick?.(deal);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-accent hover:text-accent-foreground cursor-pointer transition-colors"
                >
                  <ListTodo className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <span>Criar Tarefa</span>
                </button>

                {onDuplicateClick && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowQuickMenu(false);
                      onDuplicateClick(deal);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-accent hover:text-accent-foreground cursor-pointer transition-colors"
                  >
                    <Copy className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span>{isServiceMode ? "Duplicar Chamado" : "Duplicar Negociação"}</span>
                  </button>
                )}

                {allStages.length > 1 && onQuickMove && (
                  <div className="border-t border-border/60 my-1 pt-1 max-h-40 overflow-y-auto">
                    <p className="px-2 py-0.5 text-[9px] font-bold text-muted-foreground uppercase">
                      Mover para etapa:
                    </p>
                    {allStages
                      .filter((s) => s.id !== deal.stageId)
                      .map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            setShowQuickMenu(false);
                            onQuickMove(deal.id, s.id, deal.version);
                          }}
                          className="flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1 text-left text-[10px] hover:bg-accent truncate cursor-pointer transition-colors"
                        >
                          <span className="flex items-center gap-1.5 min-w-0 truncate">
                            <ArrowRight className="h-3 w-3 text-muted-foreground shrink-0" />
                            <span className="truncate">{s.name}</span>
                          </span>
                          {s.isVisible === false && (
                            <EyeOff className="h-3 w-3 text-amber-500 shrink-0" />
                          )}
                        </button>
                      ))}
                  </div>
                )}

                {onDeleteClick && (
                  <div className="border-t border-border/60 mt-1 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setShowQuickMenu(false);
                        onDeleteClick(deal);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-destructive hover:bg-destructive/10 cursor-pointer transition-colors font-semibold"
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{isServiceMode ? "Excluir Chamado" : "Excluir Negociação"}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── 2. CLIENTE / EMPRESA (altura fixa 16px) ── */}
      <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground h-4 min-w-0 overflow-hidden">
        {deal.account ? (
          <>
            {deal.account.type === "company" ? (
              <Building2 className="h-3 w-3 text-primary/70 shrink-0" />
            ) : (
              <User className="h-3 w-3 text-primary/70 shrink-0" />
            )}
            <CardTooltip content={deal.account.name || deal.account.tradeName} disabled={isOverlay}>
              <span className="truncate font-medium text-foreground/80 cursor-default">
                {deal.account.name || deal.account.tradeName}
              </span>
            </CardTooltip>
          </>
        ) : (
          <span className="text-[11px] text-muted-foreground/60 italic truncate">
            Sem empresa vinculada
          </span>
        )}
      </div>

      {/* ── 3. PROTOCOLO/PRIORIDADE (Pós-Venda) OU VALOR COMERCIAL + RESPONSÁVEL/CONVERSAS (altura fixa 20px) ── */}
      <div className="mt-1.5 flex items-center justify-between gap-2 text-xs h-5">
        <div className="min-w-0 shrink-0 flex items-center gap-1.5" data-no-drag>
          {isServiceMode ? (
            <>
              {deal.protocolNumber ? (
                <CardTooltip content={`Protocolo / OS: ${deal.protocolNumber}`} disabled={isOverlay}>
                  <span className="inline-flex items-center rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-bold text-foreground border border-border/70">
                    #{deal.protocolNumber}
                  </span>
                </CardTooltip>
              ) : (
                <span className="inline-flex items-center rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground border border-border/50">
                  #{deal.id.slice(-5).toUpperCase()}
                </span>
              )}
              {priorityMeta && priorityMeta.value !== "critica" && priorityMeta.value !== "alta" && (
                <CardTooltip content={`Prioridade: ${priorityMeta.label}`} disabled={isOverlay}>
                  <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${priorityMeta.badgeClass}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${priorityMeta.dotClass}`} />
                    {priorityMeta.shortLabel}
                  </span>
                </CardTooltip>
              )}
            </>
          ) : isEditingValue ? (
            <div
              data-no-drag
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              className="flex items-center gap-1"
            >
              <span className="text-[10px] font-bold text-muted-foreground">R$</span>
              <input
                ref={valueInputRef}
                type="text"
                inputMode="decimal"
                placeholder="0,00"
                value={valueInput}
                disabled={savingValue}
                onChange={(e) => setValueInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSaveInlineValue();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setIsEditingValue(false);
                  }
                }}
                className="h-5 w-20 rounded border border-primary bg-card px-1.5 text-[11px] font-bold text-foreground outline-none focus:ring-1 focus:ring-primary tabular-nums"
              />
              <CardTooltip content="Salvar valor (Enter)" disabled={isOverlay}>
                <button
                  type="button"
                  disabled={savingValue}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleSaveInlineValue();
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded bg-primary text-primary-foreground hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50"
                >
                  {savingValue ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Check className="h-3 w-3" />
                  )}
                </button>
              </CardTooltip>
              <CardTooltip content="Cancelar edição (Esc)" disabled={isOverlay}>
                <button
                  type="button"
                  disabled={savingValue}
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsEditingValue(false);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </CardTooltip>
            </div>
          ) : formattedValue !== null ? (
            <CardTooltip content="Clique para editar o valor na prévia" disabled={isOverlay}>
              <button
                type="button"
                data-no-drag
                onClick={handleStartEditValue}
                className="font-bold text-foreground hover:text-primary tabular-nums text-xs transition-colors cursor-pointer"
              >
                {formattedValue}
              </button>
            </CardTooltip>
          ) : (
            <CardTooltip content="Clique para adicionar valor direto no card" disabled={isOverlay}>
              <button
                type="button"
                data-no-drag
                onClick={handleStartEditValue}
                className="text-[11px] font-medium text-primary hover:underline transition-colors cursor-pointer"
              >
                + Adicionar valor
              </button>
            </CardTooltip>
          )}
        </div>

        {!isEditingValue && (
          <div className="flex items-center gap-1.5 min-w-0 justify-end">
            {(deal.conversationsCount || 0) > 0 && (
              <CardTooltip content={`${deal.conversationsCount} conversa(s) vinculada(s)`} disabled={isOverlay}>
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-primary/10 px-1 py-0.5 text-[10px] font-bold text-primary">
                  <MessageSquare className="h-2.5 w-2.5" />
                  {deal.conversationsCount}
                </span>
              </CardTooltip>
            )}

            {operatorName ? (
              <CardTooltip content={`Responsável: ${operatorName}`} disabled={isOverlay}>
                <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                  <User className="h-3 w-3 shrink-0" />
                  <span className="truncate max-w-[120px]">{operatorName}</span>
                </span>
              </CardTooltip>
            ) : (
              <span className="text-[11px] text-muted-foreground/60 truncate">
                Sem responsável
              </span>
            )}
          </div>
        )}
      </div>

      {/* ── 4. PRÓXIMA TAREFA / AÇÕES RÁPIDAS (Ícones discretos substituindo + Tarefa) ── */}
      <div className="mt-1.5 pt-1.5 border-t border-border/50">
        <div data-tour="crm.card-task" className="flex items-center justify-between gap-2 h-7 px-2 rounded-lg border bg-muted/40 border-border/50 text-xs">
          {effectiveNextTask && nextTaskDisplay ? (
            <CardTooltip
              content={formatTaskScheduleTooltip(effectiveNextTask.dueDate)}
              disabled={isOverlay}
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1 cursor-default">
                <Clock
                  className={`h-3 w-3 shrink-0 ${
                    nextTaskDisplay.state === "overdue"
                      ? "text-red-600 dark:text-red-400"
                      : nextTaskDisplay.state === "today"
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-muted-foreground"
                  }`}
                />
                <span className="truncate text-foreground/80 text-[11px]">
                  {nextTaskDisplay.prefix && (
                    <>
                      <strong
                        className={`font-bold tabular-nums ${
                          nextTaskDisplay.state === "overdue"
                            ? "text-red-600 dark:text-red-400"
                            : nextTaskDisplay.state === "today"
                            ? "text-amber-600 dark:text-amber-400"
                            : "text-foreground/75"
                        }`}
                      >
                        {nextTaskDisplay.prefix}
                      </strong>
                      {nextTaskDisplay.cleanTitle ? (
                        <span className="mx-1 text-muted-foreground/60">·</span>
                      ) : null}
                    </>
                  )}
                  {nextTaskDisplay.cleanTitle}
                </span>
              </div>
            </CardTooltip>
          ) : (
            <div className="flex items-center gap-1.5 min-w-0 flex-1 text-[11px] text-muted-foreground">
              {isCooling ? (
                <span className="truncate text-amber-700 dark:text-amber-400 font-medium">
                  Sem tarefas recentes
                </span>
              ) : (
                <span className="truncate">Sem tarefas pendentes</span>
              )}
            </div>
          )}

          {/* Ícones de ação à direita: Checkmark de tarefa + Mini Chat + Chat Completo */}
          <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
            {effectiveNextTask?.id && (
              <CardTooltip content="Concluir tarefa rapidamente" disabled={isOverlay}>
                <button
                  type="button"
                  aria-label={`Concluir tarefa: ${effectiveNextTask.title}`}
                  onClick={handleCompleteTask}
                  disabled={completingTask}
                  className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:text-emerald-500 hover:bg-muted transition-colors cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                </button>
              </CardTooltip>
            )}

            {/* Abrir no Mini Chat */}
            <CardTooltip content="Abrir no Mini Chat" disabled={isOverlay}>
              <button
                type="button"
                aria-label="Abrir no Mini Chat"
                onClick={handleOpenMiniChat}
                className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer"
              >
                <MessageCircle className="h-3.5 w-3.5" />
              </button>
            </CardTooltip>

            {/* Abrir conversa no Chat */}
            <CardTooltip content="Abrir conversa no Chat" disabled={isOverlay}>
              <AppNavLink
                href={buildChatRoutePath(deal.primaryConversationId || `deal-${deal.id}`)}
                stopPropagation
                aria-label="Abrir conversa no Chat"
                onNavigate={handleOpenFullChat}
                className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer"
              >
                <MessageSquare className="h-3.5 w-3.5" />
              </AppNavLink>
            </CardTooltip>
          </div>
        </div>
      </div>

      {/* ── 5. RODAPÉ: Status + SLA/CSAT (Pós-Venda) ou Estrelas (Comercial) ── */}
      <div className="mt-1.5 flex items-center justify-between gap-1.5 h-5">
        <div className="flex items-center gap-1 min-w-0">
          {statusBadge && (
            <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${statusBadge.color}`}>
              <statusBadge.icon className="h-2.5 w-2.5" />
              {statusBadge.label}
            </span>
          )}
          {isServiceMode && (deal.reopenCount || 0) > 0 && (
            <CardTooltip content={`Chamado reaberto ${deal.reopenCount}x`} disabled={isOverlay}>
              <span className="inline-flex items-center gap-0.5 rounded border border-amber-500/35 bg-amber-500/10 px-1 py-0.5 text-[9px] font-bold text-amber-700 dark:text-amber-400 shrink-0">
                <RotateCcw className="h-2.5 w-2.5" />
                {deal.reopenCount}x
              </span>
            </CardTooltip>
          )}
        </div>

        {isServiceMode ? (
          <div className="flex items-center gap-1 shrink-0">
            {typeof deal.csatScore === "number" && deal.csatScore >= 1 && (
              <CardTooltip content={`Avaliação CSAT do cliente: ${deal.csatScore}/5`} disabled={isOverlay}>
                <span className="inline-flex items-center gap-0.5 rounded border border-amber-500/30 bg-amber-500/10 px-1 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300 tabular-nums">
                  <Star className="h-2.5 w-2.5 fill-amber-500 text-amber-500" />
                  {deal.csatScore}
                </span>
              </CardTooltip>
            )}
            {slaSnapshot && slaSnapshot.state !== "none" && (
              <CardTooltip content={slaSnapshot.label} disabled={isOverlay}>
                <span
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${slaBadgeClass}`}
                >
                  <Clock className="h-2.5 w-2.5 shrink-0" />
                  <span>{slaSnapshot.shortLabel}</span>
                </span>
              </CardTooltip>
            )}
          </div>
        ) : (
          /* Estrelas vermelhas na cor primária do sistema */
          <div aria-label={`Qualificação: ${deal.rating || 0} de 5`} className="flex items-center gap-0.5">
            {[1, 2, 3, 4, 5].map((star) => (
              <Star
                key={star}
                aria-hidden="true"
                className={`h-3 w-3 ${
                  (deal.rating || 0) >= star
                    ? "fill-primary text-primary"
                    : "text-muted-foreground/25"
                }`}
              />
            ))}
          </div>
        )}
      </div>

      {/* Modal Obrigatório de Confirmação de Conclusão de Tarefa */}
      {taskToCompleteConfirm &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            data-no-drag
            className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 animate-in fade-in duration-150"
            onClick={(e) => {
              e.stopPropagation();
              if (!completingTask) setTaskToCompleteConfirm(null);
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-3xl bg-card border border-border shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
            >
              <div className="px-6 py-5 border-b border-border flex items-center justify-between bg-primary/5">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/15 text-primary">
                    <CheckCircle2 className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-extrabold text-foreground">
                      Concluir Tarefa?
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {isServiceMode
                        ? "Confirme a conclusão desta atividade técnica"
                        : "Confirme a conclusão desta atividade comercial"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={completingTask}
                  onClick={(e) => {
                    e.stopPropagation();
                    setTaskToCompleteConfirm(null);
                  }}
                  className="grid h-8 w-8 place-items-center rounded-full hover:bg-muted text-muted-foreground transition cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="p-6 space-y-3.5">
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Finalizar a tarefa{" "}
                  <strong className="text-foreground">"{taskToCompleteConfirm.title}"</strong>? Após concluída, ela não poderá ser reativada.
                </p>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-foreground">
                      Anotação / Observação
                    </label>
                    <span className="text-[10px] font-semibold uppercase text-muted-foreground">
                      Opcional
                    </span>
                  </div>
                  <textarea
                    rows={3}
                    autoFocus
                    disabled={completingTask}
                    value={quickCompletionNote}
                    onChange={(e) => setQuickCompletionNote(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                        e.preventDefault();
                        void handleConfirmCompleteTask();
                      }
                    }}
                    placeholder="Adicione uma observação sobre a conclusão desta tarefa (opcional)..."
                    className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:border-primary resize-none"
                  />
                </div>
              </div>
              <div className="px-6 py-4 bg-muted/30 border-t border-border flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={completingTask}
                  onClick={(e) => {
                    e.stopPropagation();
                    setTaskToCompleteConfirm(null);
                    setQuickCompletionNote("");
                  }}
                  className="rounded-xl border border-border px-4 py-2 text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-card transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={completingTask}
                  onClick={handleConfirmCompleteTask}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground px-4 py-2 text-xs font-bold shadow-sm transition cursor-pointer disabled:opacity-60"
                >
                  {completingTask ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  Salvar e concluir
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
});
