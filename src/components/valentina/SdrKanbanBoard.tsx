// ══════════════════════════════════════════════════════════════════════════════
// 📋 SDR KANBAN BOARD — Visão de Funil de Triagem Fagner / Valentina
// ══════════════════════════════════════════════════════════════════════════════

import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Clock,
  CheckCircle2,
  ChevronRight,
  ChevronLeft,
  Square,
  UserCheck,
  MessageSquare,
  Sparkles,
  EyeOff,
  Loader2,
} from "lucide-react";
import type { SdrTriageSession } from "./SdrTab";
import {
  KANBAN_COLUMNS,
  KanbanColumnKey,
  classifySessionToColumn,
  filterSdrSessions,
  SdrFilterState,
  computeOffscreenKanbanIndicators,
  getColumnScrollTarget,
  OffscreenIndicatorInfo,
  OffscreenColumnMetric,
  isInformativeClosureSession,
  isUnhiddenInformativeSession,
} from "./sdr-kanban-data";
import { getAiPersona } from "@/lib/ai-persona";
import { computeIndustrialTriageProgress } from "@/lib/triage/industrial-policy";
import { SystemTooltip } from "@/components/ui/tooltip";
import { buildAppRoutePath, buildUrlWithSearchParams } from "@/lib/app-routes";
import {
  handleMiddleClickAuxOpen,
  handleMiddleClickMouseDown,
  handleModifiedNewTabClick,
} from "@/components/ui/AppNavLink";

export interface SdrKanbanBoardProps {
  tenant?: string | null;
  channelScope?: "whatsapp" | "site";
  sessions: SdrTriageSession[];
  selectedSessionId?: string | null;
  onSelectSession: (session: SdrTriageSession) => void;
  onHideSession?: (session: SdrTriageSession) => void;
  hidingConversationId?: string | null;
  filterState: SdrFilterState;
  sdrEnabled?: boolean;
}

function formatTimeAgoFromIso(isoDate?: string | null): string {
  if (!isoDate) return "Recente";
  const ms = Date.parse(isoDate);
  if (Number.isNaN(ms)) return "Recente";
  const diffMin = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (diffMin < 1) return "Agora";
  if (diffMin < 60) return `${diffMin} min`;
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hours < 24) {
    return mins > 0 ? `${hours}h ${mins} min` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

function isSameIndicator(
  a: OffscreenIndicatorInfo | null,
  b: OffscreenIndicatorInfo | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.targetColumnKey === b.targetColumnKey &&
    a.targetCount === b.targetCount &&
    a.totalHiddenCount === b.totalHiddenCount &&
    a.hiddenColumnsWithCards.length === b.hiddenColumnsWithCards.length
  );
}

interface SdrKanbanCardProps {
  session: SdrTriageSession;
  sessionHref: string;
  columnKey: KanbanColumnKey;
  isSelected: boolean;
  sdrEnabled: boolean;
  personaName: string;
  onSelectSession: (session: SdrTriageSession) => void;
  onHideSession?: (session: SdrTriageSession) => void;
  isHiding?: boolean;
}

const SdrKanbanCard = React.memo(function SdrKanbanCard({
  session,
  sessionHref,
  columnKey,
  isSelected,
  sdrEnabled,
  personaName,
  onSelectSession,
  onHideSession,
  isHiding = false,
}: SdrKanbanCardProps) {
  const initials =
    session.contactName
      ?.split(" ")
      .filter(Boolean)
      .map((n) => n[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "C";

  // Usa o progresso já calculado pelo servidor; só recorre ao fallback se ausente
  const fallbackProgress = session.triageProgress
    ? null
    : computeIndustrialTriageProgress({
        subflow: session.subflow || null,
        funnelStage: session.funnelStage || columnKey || null,
        targetFunnel: session.targetFunnel || null,
        collectedData: session.collectedData || {},
        company:
          session.company && session.company !== "Empresa não informada"
            ? session.company
            : null,
        isCompleted: session.status === "completed",
      });

  const filledCount = session.triageProgress?.filledCount ?? fallbackProgress?.filledCount ?? 0;
  const totalCount = session.triageProgress?.totalCount ?? fallbackProgress?.totalCount ?? 0;
  const progress = session.triageProgress?.percentage ?? fallbackProgress?.percentage ?? 0;

  const botRunning = sdrEnabled && session.status === "active";
  const isInformative = isInformativeClosureSession(session);
  const isUnhiddenInfo = isUnhiddenInformativeSession(session);
  const isAwaitingApproval = !isInformative && session.status === "awaiting_approval";
  const pendingApproval = session.pendingApproval || session.monitoring?.pendingApproval || null;
  const informativeTopicLabel =
    String(session.subflow || "").toUpperCase() === "5B_CURRICULO"
      ? "Currículos · Sólides"
      : String(session.subflow || "").toUpperCase() === "5C_COMPRAS"
        ? "Fornecedores · adm@tecfag.com.br"
        : String(session.subflow || "").toUpperCase() === "3_AT_TERCEIROS"
          ? "Terceiros · Sem manutenção"
          : session.targetFunnel || "Atendimento informativo";
  const timeAgo = formatTimeAgoFromIso(
    session.lastClientMessageAt || session.lastMessageAt || session.startedAt,
  );

  return (
    <div
      onClick={(e) => {
        if ((e.target as HTMLElement | null)?.closest("button, a")) return;
        if (handleModifiedNewTabClick(e, sessionHref)) return;
        onSelectSession(session);
      }}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement | null)?.closest("button, a")) return;
        handleMiddleClickMouseDown(e, sessionHref);
      }}
      onAuxClick={(e) => {
        if ((e.target as HTMLElement | null)?.closest("button, a")) return;
        handleMiddleClickAuxOpen(e, sessionHref);
      }}
      className={`sdr-card-enter group relative p-2.5 rounded-xl border bg-card text-left transition-[transform,box-shadow,border-color,background-color] duration-200 ease-out cursor-pointer shadow-xs hover:-translate-y-0.5 hover:shadow-md hover:border-primary/50 active:scale-[0.99] [contain:layout_style] ${
        isSelected
          ? "border-primary ring-2 ring-primary/20 bg-primary-soft/10"
          : isAwaitingApproval
            ? "border-amber-500/60 ring-1 ring-amber-500/20 bg-amber-500/[0.04] hover:border-amber-500"
            : "border-border/80 hover:bg-card"
      }`}
    >
      {/* Top row: Foto real (com fallback de iniciais) + Nome + Unread */}
      <div className="flex items-start justify-between gap-1.5">
        <div className="flex items-start gap-2 min-w-0">
          {session.contactAvatar ? (
            <img
              src={session.contactAvatar}
              alt={session.contactName}
              loading="lazy"
              decoding="async"
              className="h-7 w-7 rounded-full object-cover border border-primary/25 shrink-0"
              onError={(e) => {
                const img = e.currentTarget;
                img.style.display = "none";
                const fallback = img.nextElementSibling as HTMLElement | null;
                if (fallback) fallback.style.display = "flex";
              }}
            />
          ) : null}
          <div
            style={{ display: session.contactAvatar ? "none" : "flex" }}
            className="h-7 w-7 rounded-full bg-primary/10 border border-primary/20 items-center justify-center text-primary font-bold text-[10px] shrink-0"
          >
            {initials}
          </div>

          <div className="min-w-0">
            <h5 className="text-[11px] font-bold text-foreground truncate group-hover:text-primary transition leading-tight">
              {session.contactName}
            </h5>
            <p className="text-[9px] text-muted-foreground truncate leading-tight mt-0.5">
              {session.company && session.company !== "Empresa não informada"
                ? session.company
                : session.phone || "Contato WhatsApp"}
            </p>
          </div>
        </div>

        {Boolean(session.unreadCount && session.unreadCount > 0) && (
          <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-primary text-primary-foreground shrink-0 tabular-nums">
            {session.unreadCount}
          </span>
        )}
      </div>

      {/* Middle row: Progresso fiel a Campos X/Y (ou resumo enxuto p/ informativos não-lead) */}
      {isInformative ? (
        <div className="mt-2 px-2 py-1 rounded-lg bg-muted/60 border border-border/70 text-[9px] text-muted-foreground flex items-center justify-between gap-1.5">
          <span className="font-semibold text-foreground truncate">{informativeTopicLabel}</span>
          <span className="shrink-0 text-[8px] font-bold uppercase tracking-wide text-muted-foreground">
            Não é lead
          </span>
        </div>
      ) : (
        <div className="mt-2.5 space-y-1">
          <div className="flex items-center justify-between text-[9px] text-muted-foreground">
            <span>
              Campos {filledCount}/{totalCount}
            </span>
            <span className="font-bold text-foreground tabular-nums">{Math.round(progress)}%</span>
          </div>
          <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
            <div
              className={`h-full rounded-full transition-[width,background-color] duration-500 ease-out ${
                progress >= 100 ? "bg-emerald-500" : progress > 50 ? "bg-primary" : "bg-primary/65"
              }`}
              style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
            />
          </div>
        </div>
      )}

      {/* Status Pill Fiel & Tempo */}
      <div className="mt-2 flex items-center justify-between gap-1 text-[10px]">
        {isInformative ? (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-500/12 text-slate-700 dark:text-slate-300 border border-slate-500/25">
            <CheckCircle2 className="h-2.5 w-2.5" />
            Encerrado
          </span>
        ) : isAwaitingApproval ? (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-amber-500/18 text-amber-700 dark:text-amber-300 border border-amber-500/40">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
            Aguardando Aprovação
          </span>
        ) : session.status === "completed" ? (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25">
            <CheckCircle2 className="h-2.5 w-2.5" />
            Transferido
          </span>
        ) : session.status === "abandoned" ? (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/30">
            <Clock className="h-2.5 w-2.5" />
            Sem Resposta
          </span>
        ) : session.status === "stopped" ? (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-500/12 text-rose-600 dark:text-rose-400 border border-rose-500/25">
            <Square className="h-2.5 w-2.5" />
            Interrompido
          </span>
        ) : session.status === "manual" ? (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-sky-500/12 text-sky-600 dark:text-sky-400 border border-sky-500/25">
            <UserCheck className="h-2.5 w-2.5" />
            Manual
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-primary-soft text-primary border border-primary/25">
            <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
            Em Triagem
          </span>
        )}

        <span className="text-[9px] text-muted-foreground font-mono shrink-0">{timeAgo}</span>
      </div>

      {isAwaitingApproval && pendingApproval && (
        <div className="mt-1.5 px-2 py-1 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[9px] text-amber-800 dark:text-amber-200 flex items-center gap-1 truncate">
          <Sparkles className="h-2.5 w-2.5 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="truncate font-semibold">
            {pendingApproval.suggestedSectorName || pendingApproval.targetFunnel || "Setor"}
            {pendingApproval.suggestedOperatorName ? ` → ${pendingApproval.suggestedOperatorName}` : ""}
          </span>
        </div>
      )}

      {/* Bottom Row: Estado real do Bot (respeitando toggle global) */}
      <div className="mt-2 pt-1.5 border-t border-border/50 flex items-center justify-between text-[9px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isInformative
                ? "bg-slate-400"
                : isAwaitingApproval
                  ? "bg-amber-500"
                  : botRunning
                    ? "bg-emerald-500"
                    : "bg-zinc-400"
            }`}
          />
          <span className="font-semibold">
            {personaName}:{" "}
            {isInformative
              ? "encerrado"
              : isAwaitingApproval
                ? "pronto p/ aprovação"
                : botRunning
                  ? "ativo"
                  : sdrEnabled
                    ? "parado"
                    : "pausado"}
          </span>
        </span>

        {isUnhiddenInfo && onHideSession ? (
          <SystemTooltip content="Ocultar este atendimento informativo do painel SDR">
            <button
              type="button"
              data-no-pan="true"
              disabled={isHiding}
              onClick={(e) => {
                e.stopPropagation();
                onHideSession(session);
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[9px] font-bold border border-border bg-muted/70 hover:bg-muted text-foreground hover:text-primary transition active:scale-[0.97] cursor-pointer disabled:opacity-50"
            >
              {isHiding ? (
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
              ) : (
                <EyeOff className="h-2.5 w-2.5" />
              )}
              <span>{isHiding ? "Ocultando..." : "Ocultar"}</span>
            </button>
          </SystemTooltip>
        ) : (
          <span
            className={`text-[9px] sm:text-[8px] font-bold transition flex items-center gap-0.5 ${
              isAwaitingApproval
                ? "text-amber-700 dark:text-amber-300 opacity-100"
                : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 text-primary"
            }`}
          >
            {isAwaitingApproval ? (
              <>
                <CheckCircle2 className="h-2.5 w-2.5" /> Aprovar
              </>
            ) : (
              <>
                <MessageSquare className="h-2.5 w-2.5" /> Ver chat
              </>
            )}
          </span>
        )}
      </div>
    </div>
  );
});

export const SdrKanbanBoard = React.memo(function SdrKanbanBoard({
  tenant,
  channelScope,
  sessions,
  selectedSessionId,
  onSelectSession,
  onHideSession,
  hidingConversationId,
  filterState,
  sdrEnabled = true,
}: SdrKanbanBoardProps) {
  const persona = useMemo(() => getAiPersona(tenant || ""), [tenant]);
  const sdrBasePath = useMemo(
    () =>
      buildAppRoutePath("valentina", {
        tabId: channelScope === "site" ? "site" : "sdr",
      }),
    [channelScope],
  );

  const boardContainerRef = useRef<HTMLDivElement>(null);
  const columnRefs = useRef<Partial<Record<KanbanColumnKey, HTMLDivElement | null>>>({});
  const scrollRafRef = useRef<number | null>(null);

  // ── PAN SCROLL HORIZONTAL SEM RE-RENDER REACT (atualiza cursor direto no DOM) ──
  const panStateRef = useRef<{
    startX: number;
    startY: number;
    scrollLeft: number;
    hasMoved: boolean;
  } | null>(null);

  const handleBoardPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const target = e.target as HTMLElement;

    if (target.closest('button, a, input, select, textarea, [role="button"], [data-no-pan]')) {
      return;
    }

    const container = boardContainerRef.current;
    if (!container) return;

    panStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: container.scrollLeft,
      hasMoved: false,
    };

    const handlePointerMove = (ev: PointerEvent) => {
      if (!panStateRef.current || !boardContainerRef.current) return;
      const dx = ev.clientX - panStateRef.current.startX;
      const dy = ev.clientY - panStateRef.current.startY;

      if (!panStateRef.current.hasMoved && Math.hypot(dx, dy) > 4) {
        panStateRef.current.hasMoved = true;
        boardContainerRef.current.classList.remove("sm:cursor-grab");
        boardContainerRef.current.classList.add("sm:cursor-grabbing");
        document.body.style.userSelect = "none";
      }

      if (panStateRef.current.hasMoved) {
        boardContainerRef.current.scrollLeft = panStateRef.current.scrollLeft - dx;
      }
    };

    const handlePointerUp = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);

      document.body.style.userSelect = "";
      if (boardContainerRef.current) {
        boardContainerRef.current.classList.remove("sm:cursor-grabbing");
        boardContainerRef.current.classList.add("sm:cursor-grab");
      }

      if (panStateRef.current?.hasMoved) {
        const suppressClick = (clickEv: MouseEvent) => {
          clickEv.stopImmediatePropagation();
          clickEv.preventDefault();
          window.removeEventListener("click", suppressClick, true);
        };
        window.addEventListener("click", suppressClick, true);
      }
      panStateRef.current = null;
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
  }, []);

  const handleBoardWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const cardList = target.closest("[data-column-card-list]");
    if (cardList && cardList.scrollHeight > cardList.clientHeight) {
      return;
    }
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && boardContainerRef.current) {
      boardContainerRef.current.scrollLeft += e.deltaY;
    }
  }, []);

  // Fonte única de filtragem compartilhada com SdrTab
  const filteredSessions = useMemo(
    () => filterSdrSessions(sessions, filterState),
    [sessions, filterState],
  );

  // Agrupamento pelas 9 colunas ativas
  const sessionsByColumn = useMemo(() => {
    const map: Record<KanbanColumnKey, SdrTriageSession[]> = {
      triagem: [],
      assistencia_tecnica: [],
      pos_venda: [],
      maquinas: [],
      personalite: [],
      financeiro: [],
      pecas: [],
      outros: [],
      sem_resposta: [],
    };

    for (const session of filteredSessions) {
      const colKey = classifySessionToColumn(session);
      if (map[colKey]) {
        map[colKey].push(session);
      } else {
        map.outros.push(session);
      }
    }

    return map;
  }, [filteredSessions]);

  // ── INDICADORES DE AVISO PARA COLUNAS FORA DA ÁREA VISÍVEL (leitura única sem layout thrashing) ──
  const [offscreenIndicators, setOffscreenIndicators] = useState<{
    left: OffscreenIndicatorInfo | null;
    right: OffscreenIndicatorInfo | null;
  }>({ left: null, right: null });
  const [hasNewRightArrival, setHasNewRightArrival] = useState(false);
  const prevSessionIdsByColRef = useRef<Record<string, Set<string>> | null>(null);

  const measureAndSyncOffscreen = useCallback(
    (detectNewRightArrivals: boolean) => {
      const container = boardContainerRef.current;
      if (!container) return;

      const scrollLeft = container.scrollLeft;
      const containerWidth = container.clientWidth;

      const metrics: OffscreenColumnMetric[] = [];
      let detectedNewRight = false;
      const prevMap = detectNewRightArrivals ? prevSessionIdsByColRef.current : null;
      const currentMap: Record<string, Set<string>> | null = detectNewRightArrivals ? {} : null;

      for (const col of KANBAN_COLUMNS) {
        const el = columnRefs.current[col.key];
        const colSessions = sessionsByColumn[col.key] || [];
        if (currentMap) {
          currentMap[col.key] = new Set(colSessions.map((s) => s.id));
        }
        if (!el) continue;

        // Usa offsetLeft/offsetWidth relativos ao scroll container (muito mais leve que getBoundingClientRect em loop)
        const visibleLeft = el.offsetLeft - scrollLeft;
        const visibleRight = visibleLeft + el.offsetWidth;

        metrics.push({
          key: col.key,
          label: col.label,
          accentColor: col.accentColor,
          count: colSessions.length,
          visibleLeft,
          visibleRight,
        });

        if (prevMap && currentMap && visibleRight > containerWidth + 12) {
          const prevSet = prevMap[col.key];
          if (prevSet) {
            for (const id of currentMap[col.key]) {
              if (!prevSet.has(id)) {
                detectedNewRight = true;
                break;
              }
            }
          }
        }
      }

      if (currentMap) {
        prevSessionIdsByColRef.current = currentMap;
      }

      const next = computeOffscreenKanbanIndicators(containerWidth, metrics);
      setOffscreenIndicators((prev) =>
        isSameIndicator(prev.left, next.left) && isSameIndicator(prev.right, next.right)
          ? prev
          : next,
      );

      if (!next.right) {
        setHasNewRightArrival((prev) => (prev ? false : prev));
      } else if (detectedNewRight) {
        setHasNewRightArrival(true);
      }
    },
    [sessionsByColumn],
  );

  const scheduleMeasure = useCallback(
    (detectNewRightArrivals: boolean) => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        measureAndSyncOffscreen(detectNewRightArrivals);
      });
    },
    [measureAndSyncOffscreen],
  );

  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      measureAndSyncOffscreen(true);
    });
    return () => cancelAnimationFrame(rafId);
  }, [measureAndSyncOffscreen]);

  useEffect(() => {
    const container = boardContainerRef.current;
    if (!container) return;

    const handleResize = () => scheduleMeasure(false);

    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(handleResize) : null;
    ro?.observe(container);
    window.addEventListener("resize", handleResize);

    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", handleResize);
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [scheduleMeasure]);

  const handleBoardScroll = useCallback(() => {
    scheduleMeasure(false);
  }, [scheduleMeasure]);

  const handleScrollToColumn = useCallback(
    (direction: "left" | "right", targetKey: KanbanColumnKey) => {
      const container = boardContainerRef.current;
      const colEl = columnRefs.current[targetKey];
      if (!container || !colEl) return;

      const containerRect = container.getBoundingClientRect();
      const colRect = colEl.getBoundingClientRect();

      const targetScrollLeft = getColumnScrollTarget({
        direction,
        currentScrollLeft: container.scrollLeft,
        containerWidth: container.clientWidth,
        columnVisibleLeft: colRect.left - containerRect.left,
        columnVisibleRight: colRect.right - containerRect.left,
        paddingPx: 8,
      });

      if (direction === "right") {
        setHasNewRightArrival(false);
      }

      container.scrollTo({
        left: targetScrollLeft,
        behavior: "smooth",
      });
    },
    [],
  );

  return (
    <div className="relative flex flex-col flex-1 h-full min-h-0 shrink-0 sdr-enter">
      {/* ── FAIXA DE NAVEGAÇÃO OFFSCREEN NO MOBILE (< sm) — SEM SOBREPOR CARDS ── */}
      {(offscreenIndicators.left || offscreenIndicators.right) && (
        <div className="sm:hidden flex items-center justify-between gap-2 pb-1.5 shrink-0">
          {offscreenIndicators.left ? (
            <button
              type="button"
              data-no-pan="true"
              aria-label={`Rolar para ${offscreenIndicators.left.targetColumnLabel} (${offscreenIndicators.left.targetCount})`}
              onClick={() =>
                offscreenIndicators.left &&
                handleScrollToColumn("left", offscreenIndicators.left.targetColumnKey)
              }
              className="min-h-9 px-2.5 py-1 rounded-xl bg-card border border-border/90 hover:border-primary/60 shadow-2xs flex items-center gap-1.5 text-[10px] font-bold text-foreground active:scale-95 transition cursor-pointer max-w-[48%]"
            >
              <ChevronLeft className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded-full bg-primary text-primary-foreground leading-none shrink-0">
                {offscreenIndicators.left.targetCount}
              </span>
              <span className="truncate uppercase tracking-wide text-muted-foreground">
                {offscreenIndicators.left.targetColumnLabel}
              </span>
            </button>
          ) : (
            <span />
          )}

          {offscreenIndicators.right ? (
            <button
              type="button"
              data-no-pan="true"
              aria-label={`Rolar para ${offscreenIndicators.right.targetColumnLabel} (${offscreenIndicators.right.targetCount})`}
              onClick={() =>
                offscreenIndicators.right &&
                handleScrollToColumn("right", offscreenIndicators.right.targetColumnKey)
              }
              className={`min-h-9 px-2.5 py-1 rounded-xl bg-card border shadow-2xs flex items-center gap-1.5 text-[10px] font-bold text-foreground active:scale-95 transition cursor-pointer max-w-[48%] ml-auto ${
                hasNewRightArrival
                  ? "border-primary ring-1 ring-primary/30"
                  : "border-border/90 hover:border-primary/60"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                  hasNewRightArrival ? "bg-primary animate-ping" : ""
                }`}
                style={{
                  backgroundColor: hasNewRightArrival
                    ? undefined
                    : offscreenIndicators.right.accentColor,
                }}
              />
              <span className="truncate uppercase tracking-wide text-muted-foreground">
                {offscreenIndicators.right.targetColumnLabel}
              </span>
              <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded-full bg-primary text-primary-foreground leading-none shrink-0">
                {offscreenIndicators.right.targetCount}
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-primary shrink-0" />
            </button>
          ) : null}
        </div>
      )}

      {/* ── INDICADOR DISCRETO ESQUERDO (DESKTOP >= sm) ── */}
      <AnimatePresence>
      {offscreenIndicators.left && (
        <motion.div
          key="offscreen-left"
          initial={{ opacity: 0, x: -10, scale: 0.94 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: -10, scale: 0.94 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          className="hidden sm:block pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 z-20"
        >
          <SystemTooltip
            content={`${offscreenIndicators.left.targetCount} atendimento(s) em ${offscreenIndicators.left.targetColumnLabel} — Clique para rolar`}
          >
            <button
              type="button"
              data-no-pan="true"
              onClick={() =>
                offscreenIndicators.left &&
                handleScrollToColumn("left", offscreenIndicators.left.targetColumnKey)
              }
              className="pointer-events-auto group/nav flex items-center gap-1 sm:gap-1.5 h-8 px-2 sm:px-2.5 rounded-full bg-card/95 dark:bg-zinc-900/95 backdrop-blur-md border border-border/90 hover:border-primary/60 shadow-md hover:shadow-lg active:scale-95 transition-all duration-200 cursor-pointer"
            >
              <ChevronLeft className="h-3.5 w-3.5 text-muted-foreground group-hover/nav:text-primary group-hover/nav:-translate-x-0.5 transition-all shrink-0" />
              <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded-full bg-primary text-primary-foreground leading-none">
                {offscreenIndicators.left.targetCount}
              </span>
              <span className="hidden sm:inline text-[10px] font-bold uppercase tracking-wide text-muted-foreground group-hover/nav:text-foreground transition-colors">
                {offscreenIndicators.left.targetColumnLabel}
              </span>
            </button>
          </SystemTooltip>
        </motion.div>
      )}
      </AnimatePresence>

      {/* ── INDICADOR DISCRETO DIREITO (DESKTOP >= sm) ── */}
      <AnimatePresence>
      {offscreenIndicators.right && (
        <motion.div
          key="offscreen-right"
          initial={{ opacity: 0, x: 10, scale: 0.94 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 10, scale: 0.94 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          className="hidden sm:block pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 z-20"
        >
          <SystemTooltip
            content={
              offscreenIndicators.right.hiddenColumnsWithCards.length > 1
                ? `${offscreenIndicators.right.targetCount} em ${offscreenIndicators.right.targetColumnLabel} (${offscreenIndicators.right.totalHiddenCount} no total à direita) — Clique para rolar`
                : `${offscreenIndicators.right.targetCount} atendimento(s) em ${offscreenIndicators.right.targetColumnLabel} — Clique para rolar`
            }
          >
            <button
              type="button"
              data-no-pan="true"
              onClick={() =>
                offscreenIndicators.right &&
                handleScrollToColumn("right", offscreenIndicators.right.targetColumnKey)
              }
              className={`pointer-events-auto group/nav flex items-center gap-1 sm:gap-1.5 h-8 px-2 sm:px-2.5 rounded-full bg-card/95 dark:bg-zinc-900/95 backdrop-blur-md border shadow-md hover:shadow-lg active:scale-95 transition-all duration-200 cursor-pointer ${
                hasNewRightArrival
                  ? "border-primary ring-2 ring-primary/30"
                  : "border-border/90 hover:border-primary/60"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                  hasNewRightArrival ? "bg-primary animate-ping" : ""
                }`}
                style={{
                  backgroundColor: hasNewRightArrival
                    ? undefined
                    : offscreenIndicators.right.accentColor,
                }}
              />
              <span className="hidden sm:inline text-[10px] font-bold uppercase tracking-wide text-muted-foreground group-hover/nav:text-foreground transition-colors">
                {offscreenIndicators.right.targetColumnLabel}
              </span>
              <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded-full bg-primary text-primary-foreground leading-none">
                {offscreenIndicators.right.targetCount}
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground group-hover/nav:text-primary group-hover/nav:translate-x-0.5 transition-all shrink-0" />
            </button>
          </SystemTooltip>
        </motion.div>
      )}
      </AnimatePresence>

      {/* ── QUADRO KANBAN COM PAN SCROLL (9 COLUNAS) ── */}
      <div
        ref={boardContainerRef}
        onScroll={handleBoardScroll}
        onPointerDown={handleBoardPointerDown}
        onWheel={handleBoardWheel}
        className="relative w-full flex-1 min-h-0 flex flex-col overflow-x-auto overflow-y-hidden touch-pan-x snap-x snap-mandatory sm:snap-none pb-2 pt-0.5 select-none transition-colors sm:cursor-grab [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar-track]:bg-muted/40 [&::-webkit-scrollbar-track]:rounded-full [&::-webkit-scrollbar-thumb]:bg-muted-foreground/35 [&::-webkit-scrollbar-thumb:hover]:bg-primary [&::-webkit-scrollbar-thumb]:rounded-full"
      >
        <div className="flex items-stretch gap-2.5 sm:gap-3 min-w-max flex-1 min-h-0 h-full">
          {KANBAN_COLUMNS.map((column) => {
            const ColumnIcon = column.icon;
            const columnSessions = sessionsByColumn[column.key] || [];
            const count = columnSessions.length;
            const awaitingCount = columnSessions.filter(
              (s) => s.status === "awaiting_approval",
            ).length;

            return (
              <div
                key={column.key}
                ref={(el) => {
                  columnRefs.current[column.key] = el;
                }}
                data-kanban-col={column.key}
                className="w-[82vw] max-w-[290px] sm:w-[260px] shrink-0 snap-start h-full min-h-0 flex flex-col bg-muted/15 dark:bg-zinc-900/30 rounded-2xl border border-border/80 overflow-hidden shadow-xs"
              >
                {/* Cabeçalho da Coluna */}
                <div
                  className={`flex items-center justify-between px-3 py-2.5 border-b border-border/80 shrink-0 ${column.headerBg}`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <ColumnIcon className="h-3.5 w-3.5 shrink-0" style={{ color: column.accentColor }} />
                    <span className="text-[11px] font-extrabold uppercase tracking-wide truncate text-foreground">
                      {column.label}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {awaitingCount > 0 && (
                      <SystemTooltip
                        content={`${awaitingCount} triagem(ns) aguardando aprovação SDR nesta coluna`}
                      >
                        <span className="inline-flex items-center gap-0.5 text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/35">
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                          {awaitingCount}
                        </span>
                      </SystemTooltip>
                    )}
                    <span
                      className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 ${column.badgeBg}`}
                    >
                      {count}
                    </span>
                  </div>
                </div>

                {/* Lista de Cards da Coluna */}
                <div
                  data-column-card-list="true"
                  className="p-2.5 flex flex-col gap-2 flex-1 min-h-0 overflow-y-auto scrollbar-thin"
                >
                  {columnSessions.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center p-4 text-center border border-dashed border-border/70 rounded-xl bg-card/40 min-h-[140px]">
                      <div className="h-8 w-8 rounded-full bg-muted/60 flex items-center justify-center text-muted-foreground mb-2">
                        <ColumnIcon className="h-4 w-4" style={{ color: column.accentColor }} />
                      </div>
                      <span className="text-[11px] font-bold text-foreground">Nenhum cliente</span>
                      <p className="text-[9px] text-muted-foreground mt-0.5 leading-tight max-w-[170px]">
                        {column.emptyText}
                      </p>
                    </div>
                  ) : (
                    columnSessions.map((session) => (
                      <SdrKanbanCard
                        key={session.id}
                        session={session}
                        sessionHref={buildUrlWithSearchParams(sdrBasePath, {
                          view: "live",
                          conversationId: session.conversationId,
                        })}
                        columnKey={column.key}
                        isSelected={selectedSessionId === session.id}
                        sdrEnabled={sdrEnabled}
                        personaName={persona.name}
                        onSelectSession={onSelectSession}
                        onHideSession={onHideSession}
                        isHiding={hidingConversationId === session.conversationId}
                      />
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});
