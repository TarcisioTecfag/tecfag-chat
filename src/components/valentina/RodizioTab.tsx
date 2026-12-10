// ══════════════════════════════════════════════════════════════════════════════
// RODÍZIO TAB — Painel Executivo do Rodízio de Leads por Setor
// Reordenado conforme solicitação: "Leads por Operador" primeiro, seguido pela
// "Visão Geral do Fagner / Valentina" com KPIs e gráficos.
// Harmonizado com a paleta do sistema (Tema Claro e Escuro) — Sem Emojis.
// ══════════════════════════════════════════════════════════════════════════════

import React, { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildDealRoutePath } from "@/lib/app-routes";
import { motion, AnimatePresence } from "framer-motion";
import { AnimatedKpi } from "@/components/ui/AnimatedKpi";
import { AnalyticsDashboardSkeleton } from "@/components/ui/SystemSkeletons";
import {
  Users,
  CheckCircle2,
  BarChart3,
  TrendingUp,
  TrendingDown,
  MessageCircle,
  RefreshCw,
  FileText,
  ExternalLink,
  X,
  Building2,
  Download,
  Calendar,
  CalendarRange,
  ArrowRightLeft,
  Check,
  PlusCircle,
  FileJson,
  FileSpreadsheet,
  Search,
  Palmtree,
  Ban,
  UserCheck,
  UserX,
  HelpCircle,
  Loader2,
  SlidersHorizontal,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  Bot,
  Briefcase,
  Gem,
  Wrench,
  Package,
  CircleDollarSign,
  Settings,
  Target,
} from "lucide-react";
import { toast } from "sonner";
import { useChat } from "@/hooks/useChatState";
import { getAiPersona } from "@/lib/ai-persona";
import { SystemTooltip } from "@/components/ui/tooltip";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import {
  buildRodizioChatHref,
  buildRodizioNegotiationHref,
  buildRodizioTriageHref,
  openRouteInNewTab,
} from "@/lib/rodizio-external-links";
import {
  RodizioStats,
  LeadByDay,
  LeadByFunnel,
  OperatorCard,
  OperatorRow,
  CrmDeal,
  OperatorOption,
} from "./rodizio-dashboard-types";
import {
  SECTOR_CONFIGS,
  FUNNEL_LABELS,
  FUNNEL_COLORS,
  getOperatorSector,
  getPosVendaSubTeam,
  downloadDealsCSV,
} from "./rodizio-dashboard-data";

// ─── Ícones Vetoriais Oficiais por Setor (Sem Emojis) ────────────────────────
const SECTOR_ICONS: Record<string, React.ElementType> = {
  sdr: Target,
  personalite: Gem,
  maquinas: Wrench,
  "pos venda": Package,
  financeiro: CircleDollarSign,
  pecas: Settings,
};

// ─── Avatar do Operador com Fallback Elegante ─────────────────────────────────

function OperatorAvatar({
  name,
  avatar,
  accent,
  size = "w-7 h-7",
  fontSize = "text-[10px]",
}: {
  name: string;
  avatar?: string | null;
  accent?: string;
  size?: string;
  fontSize?: string;
}) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [avatar]);

  const initials = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  if (avatar && avatar.trim() !== "" && !imgError) {
    return (
      <img
        src={avatar}
        alt={name}
        className={`${size} rounded-full object-cover shrink-0 border border-border shadow-sm`}
        onError={() => setImgError(true)}
      />
    );
  }

  return (
    <div
      className={`${size} rounded-full flex items-center justify-center font-bold text-white shrink-0 shadow-sm ${fontSize}`}
      style={{
        background: accent
          ? `linear-gradient(135deg, ${accent}, ${accent}dd)`
          : "linear-gradient(135deg, var(--primary), var(--primary))",
      }}
    >
      {initials}
    </div>
  );
}

// ─── KPI Card com Barra de Acento Superior ────────────────────────────────────

function KpiCard({
  title,
  value,
  sub,
  icon: Icon,
  accent,
  delta,
  onClick,
}: {
  title: string;
  value: string | number;
  sub?: string;
  icon: React.ElementType;
  accent: string;
  delta?: number;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={`relative bg-card rounded-2xl border border-border p-4.5 shadow-soft transition-all duration-200 overflow-hidden flex flex-col justify-between ${
        onClick
          ? "cursor-pointer hover:border-primary/40 hover:shadow-md hover:-translate-y-0.5"
          : "hover:shadow-md"
      }`}
    >
      {/* Barra de cor superior */}
      <div
        className="absolute top-0 left-0 right-0 h-1 rounded-t-2xl"
        style={{ background: accent }}
      />

      <div>
        <div className="flex items-center justify-between mb-2.5">
          <div
            className="p-2 rounded-xl flex items-center justify-center"
            style={{ background: `${accent}18` }}
          >
            <Icon size={18} style={{ color: accent }} />
          </div>
          {delta !== undefined && (
            <span
              className={`text-xs font-semibold flex items-center gap-0.5 ${
                delta >= 0 ? "text-emerald-500" : "text-red-400"
              }`}
            >
              {delta >= 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
              {Math.abs(delta)}%
            </span>
          )}
        </div>

        <div className="text-2xl font-black text-foreground tracking-tight"><AnimatedKpi value={value} /></div>
        {sub && <div className="text-[11px] text-muted-foreground mt-0.5">{sub}</div>}
      </div>

      <div className="flex items-center justify-between mt-3 pt-2 border-t border-line/60">
        <span className="text-[11px] font-semibold text-muted-foreground">{title}</span>
        {onClick && (
          <span className="text-[9px] text-primary font-bold hover:underline">
            Clique para ver
          </span>
        )}
      </div>
    </div>
  );
}

// ─── Gráfico de Barras: Leads por Dia ─────────────────────────────────────────

function DailyBarChart({
  data,
  accent = "#f43f5e",
}: {
  data: LeadByDay[];
  accent?: string;
}) {
  const maxVal = Math.max(...data.map((d) => d.count), 1);
  const chartRef = useRef<HTMLDivElement>(null);

  return (
    <div className="w-full h-44 flex items-end gap-1 pt-4" ref={chartRef}>
      {data.map((d, i) => {
        const heightPct = Math.max(8, Math.round((d.count / maxVal) * 100));
        const formattedDate = new Date(d.day).toLocaleDateString("pt-BR", {
          day: "2-digit",
          month: "2-digit",
        });

        return (
          <div
            key={i}
            className="group relative flex-1 h-full flex flex-col justify-end items-center"
          >
            {/* Tooltip no hover */}
            <div className="absolute -top-10 opacity-0 group-hover:opacity-100 transition-opacity duration-150 pointer-events-none z-20 bg-popover text-popover-foreground text-[10px] font-bold py-1 px-2 rounded-lg shadow-xl border border-border whitespace-nowrap">
              {formattedDate}: {d.count} leads
            </div>

            {/* Barra */}
            <div
              className="w-full rounded-t-sm transition-all duration-300 hover:brightness-110"
              style={{
                height: `${heightPct}%`,
                background:
                  i === data.length - 1
                    ? `linear-gradient(180deg, ${accent}, ${accent}aa)`
                    : `linear-gradient(180deg, ${accent}cc, ${accent}66)`,
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

// ─── Gráfico Donut de Distribuição por Funil ───────────────────────────────────

function FunnelDonutChart({ data }: { data: LeadByFunnel[] }) {
  const rawTotal = data.reduce((sum, d) => sum + d.count, 0);
  const total = rawTotal || 1;

  let acc = 0;
  const slices = data.map((d) => {
    const pct = (d.count / total) * 100;
    const startAngle = (acc / total) * 360;
    acc += d.count;
    const endAngle = (acc / total) * 360;

    const startRad = ((startAngle - 90) * Math.PI) / 180;
    const endRad = ((endAngle - 90) * Math.PI) / 180;

    const r = 40;
    const cx = 50;
    const cy = 50;

    const x1 = cx + r * Math.cos(startRad);
    const y1 = cy + r * Math.sin(startRad);
    const x2 = cx + r * Math.cos(endRad);
    const y2 = cy + r * Math.sin(endRad);

    const largeArc = endAngle - startAngle > 180 ? 1 : 0;
    const pathData =
      data.length === 1
        ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r}`
        : `M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2}`;

    return {
      ...d,
      pct: Math.round(pct),
      pathData,
      color: FUNNEL_COLORS[d.funnel] || "#64748b",
      label: FUNNEL_LABELS[d.funnel] || d.funnel,
    };
  });

  return (
    <div className="flex flex-col sm:flex-row items-center gap-4 py-2">
      {/* Gráfico SVG */}
      <div className="relative w-36 h-36 shrink-0 flex items-center justify-center">
        <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
          <circle
            cx="50"
            cy="50"
            r="40"
            fill="none"
            stroke="currentColor"
            strokeWidth="12"
            className="text-muted/20"
          />
          {slices.map((s, i) => (
            <path
              key={i}
              d={s.pathData}
              fill="none"
              stroke={s.color}
              strokeWidth="12"
              strokeLinecap="round"
              className="transition-all duration-300 hover:opacity-80"
            />
          ))}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <span className="text-xl font-black text-foreground tracking-tight">
            {rawTotal.toLocaleString("pt-BR")}
          </span>
          <span className="text-[9px] uppercase tracking-wider text-muted-foreground font-semibold">
            total
          </span>
        </div>
      </div>

      {/* Legenda Lateral */}
      <div className="flex-1 w-full space-y-1.5 overflow-y-auto max-h-36 pr-1 scrollbar-thin">
        {slices.length > 0 ? (
          slices.map((s, i) => (
            <div
              key={i}
              className="flex items-center justify-between text-xs py-0.5 hover:bg-muted/40 rounded px-1.5 transition"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ background: s.color }}
                />
                <span className="text-muted-foreground truncate text-[11px] font-medium">
                  {s.label}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-bold text-foreground font-mono text-[11px]">
                  {s.count.toLocaleString("pt-BR")}
                </span>
                <span className="text-[10px] text-muted-foreground w-7 text-right">
                  {s.pct}%
                </span>
              </div>
            </div>
          ))
        ) : (
          <div className="text-xs text-muted-foreground italic py-4 text-center">
            Nenhum lead distribuído no período
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Portal Dropdown para Reatribuir Lead ─────────────────────────────────────

function ReassignDropdown({
  cardId,
  currentOwnerName,
  operators,
  onReassign,
  onClose,
  triggerRef,
}: {
  cardId: string;
  currentOwnerName: string;
  operators: OperatorOption[];
  onReassign: (cardId: string, op: OperatorOption) => Promise<void>;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxListHeight: number;
  } | null>(null);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const width = 220;

    let left = rect.right - width;
    if (left < 8) left = 8;
    if (left + width > viewportWidth - 8) left = viewportWidth - width - 8;

    const spaceBelow = viewportHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const estimatedMenuHeight = 240;

    if (spaceBelow < estimatedMenuHeight && spaceAbove > spaceBelow) {
      const maxListHeight = Math.max(100, Math.min(200, spaceAbove - 40));
      setPos({
        bottom: viewportHeight - rect.top + 4,
        left,
        width,
        maxListHeight,
      });
    } else {
      const maxListHeight = Math.max(100, Math.min(200, spaceBelow - 40));
      setPos({
        top: rect.bottom + 4,
        left,
        width,
        maxListHeight,
      });
    }
  }, [triggerRef]);

  useEffect(() => {
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [updatePosition]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        ref.current &&
        !ref.current.contains(e.target as Node) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose, triggerRef]);

  if (!pos) return null;

  return createPortal(
    <div
      ref={ref}
      style={{
        position: "fixed",
        top: pos.top !== undefined ? pos.top : "auto",
        bottom: pos.bottom !== undefined ? pos.bottom : "auto",
        left: pos.left,
        width: pos.width,
        zIndex: 9999,
      }}
      className="bg-card border border-border rounded-xl shadow-2xl py-1 overflow-hidden animate-in fade-in zoom-in-95 duration-100"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="px-3 py-1.5 border-b border-line flex items-center justify-between bg-muted/30">
        <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
          Mover lead para
        </p>
      </div>
      <div className="overflow-y-auto" style={{ maxHeight: `${pos.maxListHeight}px` }}>
        {operators.length === 0 ? (
          <p className="text-[11px] text-muted-foreground text-center py-3">
            Nenhum operador elegível
          </p>
        ) : (
          operators.map((op) => {
            const isSelf = op.name === currentOwnerName;
            const isSaving = saving === op.id;
            const isDone = done === op.id;

            return (
              <button
                key={op.id}
                disabled={isSelf || isSaving || !!saving}
                onClick={async () => {
                  if (isSelf) return;
                  setSaving(op.id);
                  await onReassign(cardId, op);
                  setDone(op.id);
                  setSaving(null);
                  setTimeout(() => onClose(), 600);
                }}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left transition-colors cursor-pointer ${
                  isSelf
                    ? "text-muted-foreground cursor-default bg-muted/40"
                    : isSaving
                    ? "text-primary bg-primary-soft/50"
                    : isDone
                    ? "text-emerald-500 bg-emerald-500/10"
                    : "text-foreground hover:bg-muted/80 hover:text-primary"
                }`}
              >
                <span className="text-[11px] font-semibold truncate flex-1">
                  {isSelf ? (
                    <>
                      <span className="text-[9px] mr-1 opacity-60">(atual)</span>
                      {op.name}
                    </>
                  ) : (
                    op.name
                  )}
                </span>
                <span className="shrink-0">
                  {isSaving ? (
                    <Loader2 size={11} className="animate-spin text-primary" />
                  ) : isDone ? (
                    <Check size={11} className="text-emerald-500" />
                  ) : (
                    <span className="text-[9px] text-muted-foreground font-mono">
                      +{op.leads_compensation || 0}
                    </span>
                  )}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>,
    document.body
  );
}

// ─── Mini Pop-up do Botão "Abrir" (3 Opções: Ver Triagem, Ver Conversa, Ver Negociação) ──

function LeadOpenActionPopup({
  card,
  deals,
  triggerRef,
  onClose,
}: {
  card: OperatorCard;
  deals: ReadonlyArray<CrmDeal>;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const popupRef = useRef<HTMLDivElement | null>(null);
  const triageHref = buildRodizioTriageHref(card);
  const chatHref = buildRodizioChatHref(card);
  const negotiationHref = buildRodizioNegotiationHref(card, deals);
  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  } | null>(null);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const width = 248;

    let left = rect.right - width;
    if (left < 8) left = 8;
    if (left + width > viewportWidth - 8) left = viewportWidth - width - 8;

    const spaceBelow = viewportHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const estimatedHeight = 215;

    if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
      setPos({
        bottom: viewportHeight - rect.top + 6,
        left,
        width,
      });
    } else {
      setPos({
        top: rect.bottom + 6,
        left,
        width,
      });
    }
  }, [triggerRef]);

  useEffect(() => {
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [updatePosition]);

  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      if (
        popupRef.current &&
        !popupRef.current.contains(e.target as Node) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose, triggerRef]);

  if (!pos) return null;

  return createPortal(
    <motion.div
      ref={popupRef}
      initial={{ opacity: 0, y: 4, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 4, scale: 0.96 }}
      transition={{ duration: 0.14, ease: [0.4, 0, 0.2, 1] }}
      style={{
        position: "fixed",
        top: pos.top !== undefined ? pos.top : "auto",
        bottom: pos.bottom !== undefined ? pos.bottom : "auto",
        left: pos.left,
        width: pos.width,
        zIndex: 9999,
      }}
      className="rounded-2xl bg-card border border-border shadow-2xl p-2 select-none"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between px-2 py-1.5 border-b border-border/70 mb-1">
        <span className="text-[10px] font-extrabold text-foreground truncate max-w-[190px]">
          Abrir — {card.name}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="p-0.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
          aria-label="Fechar opções"
        >
          <X className="h-3 w-3" />
        </button>
      </div>

      <div className="space-y-1">
        {/* Opção 1: Ver Triagem */}
        <motion.a
          href={triageHref}
          target="_blank"
          rel="noopener noreferrer"
          whileHover={{ x: 2 }}
          whileTap={{ scale: 0.98 }}
          onClick={() => {
            onClose();
          }}
          className="w-full flex items-start gap-2.5 p-2 rounded-xl text-left hover:bg-primary-soft/60 border border-transparent hover:border-primary/20 transition cursor-pointer group no-underline"
        >
          <div className="h-7 w-7 rounded-lg bg-violet-500/10 border border-violet-500/20 text-violet-600 dark:text-violet-400 grid place-items-center shrink-0 group-hover:bg-violet-600 group-hover:text-white transition">
            <Bot className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-extrabold text-foreground group-hover:text-primary transition">
                Ver Triagem
              </span>
              <ExternalLink className="h-3 w-3 text-muted-foreground group-hover:text-primary transition shrink-0" />
            </div>
            <p className="text-[9px] text-muted-foreground leading-snug mt-0.5">
              Abre o chat de atendimento da aba SDR em nova guia
            </p>
          </div>
        </motion.a>

        {/* Opção 2: Ver Conversa */}
        <motion.a
          href={chatHref}
          target="_blank"
          rel="noopener noreferrer"
          whileHover={{ x: 2 }}
          whileTap={{ scale: 0.98 }}
          onClick={() => {
            onClose();
          }}
          className="w-full flex items-start gap-2.5 p-2 rounded-xl text-left hover:bg-primary-soft/60 border border-transparent hover:border-primary/20 transition cursor-pointer group no-underline"
        >
          <div className="h-7 w-7 rounded-lg bg-primary/10 border border-primary/20 text-primary grid place-items-center shrink-0 group-hover:bg-primary group-hover:text-primary-foreground transition">
            <MessageCircle className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-extrabold text-foreground group-hover:text-primary transition">
                Ver Conversa
              </span>
              <ExternalLink className="h-3 w-3 text-muted-foreground group-hover:text-primary transition shrink-0" />
            </div>
            <p className="text-[9px] text-muted-foreground leading-snug mt-0.5">
              Abre o chat de atendimento padrão em nova guia
            </p>
          </div>
        </motion.a>

        {/* Opção 3: Ver Negociação */}
        <motion.a
          href={negotiationHref}
          target="_blank"
          rel="noopener noreferrer"
          whileHover={{ x: 2 }}
          whileTap={{ scale: 0.98 }}
          onClick={() => {
            onClose();
          }}
          className="w-full flex items-start gap-2.5 p-2 rounded-xl text-left hover:bg-primary-soft/60 border border-transparent hover:border-primary/20 transition cursor-pointer group no-underline"
        >
          <div className="h-7 w-7 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-600 dark:text-blue-400 grid place-items-center shrink-0 group-hover:bg-blue-600 group-hover:text-white transition">
            <Briefcase className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-extrabold text-foreground group-hover:text-primary transition">
                Ver Negociação
              </span>
              <ExternalLink className="h-3 w-3 text-muted-foreground group-hover:text-primary transition shrink-0" />
            </div>
            <p className="text-[9px] text-muted-foreground leading-snug mt-0.5">
              Abre o card no CRM local em nova guia
            </p>
          </div>
        </motion.a>
      </div>
    </motion.div>,
    document.body
  );
}

// ─── Card Individual do Lead na Coluna do Operador ────────────────────────────

function LeadCardItem({
  card,
  deals,
  opName,
  isOpen,
  isOpenActionPopup,
  isReassigning,
  operators,
  onToggleDropdown,
  onToggleOpenActionPopup,
  onReassign,
  onClose,
  onCloseOpenActionPopup,
  onDeleteCard,
}: {
  card: OperatorCard;
  deals: ReadonlyArray<CrmDeal>;
  opName: string;
  isOpen: boolean;
  isOpenActionPopup: boolean;
  isReassigning: boolean;
  operators: OperatorOption[];
  onToggleDropdown: () => void;
  onToggleOpenActionPopup: () => void;
  onReassign: (cardId: string, op: OperatorOption) => Promise<void>;
  onClose: () => void;
  onCloseOpenActionPopup: () => void;
  onDeleteCard?: (cardId: string, leadName: string) => void;
}) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const openBtnRef = useRef<HTMLButtonElement | null>(null);

  return (
    <div className="group/card relative flex items-center justify-between gap-2 bg-card hover:bg-muted/50 border border-border/80 rounded-xl p-2 transition-all duration-150 shadow-xs">
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-bold text-foreground truncate leading-snug">
          {card.name}
        </p>
        {card.company && (
          <p className="text-[9px] text-muted-foreground truncate flex items-center gap-1 mt-0.5 font-medium">
            <Building2 size={9} className="opacity-70 shrink-0" />
            {card.company}
          </p>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {/* Botão de Reatribuir */}
        <SystemTooltip content="Mover lead para outro vendedor">
          <button
            ref={btnRef}
            disabled={isReassigning}
            onClick={onToggleDropdown}
            className={`opacity-0 group-hover/card:opacity-100 focus:opacity-100 flex items-center justify-center w-5 h-5 rounded-md transition-all cursor-pointer ${
              isOpen
                ? "opacity-100 text-primary bg-primary-soft border border-primary/30"
                : "text-muted-foreground hover:text-primary hover:bg-muted border border-transparent"
            }`}
          >
            {isReassigning ? (
              <Loader2 size={10} className="animate-spin text-primary" />
            ) : (
              <ArrowRightLeft size={10} />
            )}
          </button>
        </SystemTooltip>

        {isOpen && (
          <ReassignDropdown
            cardId={card.id}
            currentOwnerName={opName}
            operators={operators}
            onReassign={onReassign}
            onClose={onClose}
            triggerRef={btnRef}
          />
        )}

        {/* Botão de Excluir */}
        {onDeleteCard && (
          <SystemTooltip content="Remover atendimento do operador">
            <button
              onClick={() => onDeleteCard(card.id, card.name)}
              className="opacity-0 group-hover/card:opacity-100 focus:opacity-100 flex items-center justify-center w-4.5 h-4.5 rounded text-muted-foreground hover:text-red-500 hover:bg-red-500/10 border border-transparent transition-all shrink-0 cursor-pointer"
            >
              <X size={10} />
            </button>
          </SystemTooltip>
        )}

        {/* Botão Abrir com Mini Pop-up de 3 Opções */}
        <SystemTooltip content="Escolher o que abrir (Triagem SDR, Conversa ou Negociação CRM)">
          <button
            ref={openBtnRef}
            type="button"
            onClick={onToggleOpenActionPopup}
            className={`text-[9px] font-bold px-1.5 py-0.5 rounded border transition-all shrink-0 inline-flex items-center gap-0.5 cursor-pointer ${
              isOpenActionPopup
                ? "bg-primary text-primary-foreground border-primary shadow-2xs"
                : "text-muted-foreground hover:text-primary hover:bg-primary-soft/60 border-border/60 hover:border-primary/30"
            }`}
          >
            Abrir
            <ChevronDown
              size={8}
              className={`opacity-80 transition-transform duration-150 ${
                isOpenActionPopup ? "rotate-180" : ""
              }`}
            />
          </button>
        </SystemTooltip>

        {isOpenActionPopup && (
          <LeadOpenActionPopup
            card={card}
            deals={deals}
            triggerRef={openBtnRef}
            onClose={onCloseOpenActionPopup}
          />
        )}
      </div>
    </div>
  );
}

// ─── Modal de Deals no CRM ────────────────────────────────────────────────────

function CrmDealsModal({
  deals,
  loading,
  onClose,
  period,
  onOpenDeal,
}: {
  deals: CrmDeal[];
  loading: boolean;
  onClose: () => void;
  period: string;
  onOpenDeal: (deal: CrmDeal) => void;
}) {
  const [search, setSearch] = useState("");
  const filtered = deals.filter(
    (d) =>
      !search ||
      d.name.toLowerCase().includes(search.toLowerCase()) ||
      (d.company ?? "").toLowerCase().includes(search.toLowerCase()) ||
      (d.operator_name ?? "").toLowerCase().includes(search.toLowerCase())
  );

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 ui-modal-backdrop"
      onClick={onClose}
    >
      <div
        className="bg-card rounded-2xl shadow-2xl border border-border w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden ui-modal-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-5 border-b border-line bg-muted/20">
          <div>
            <h3 className="text-sm font-extrabold text-foreground flex items-center gap-2">
              <BarChart3 size={16} className="text-blue-500" />
              Deals no CRM
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {deals.length} deals nos últimos {period} dias
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <SystemTooltip content={`Exportar ${filtered.length} deals para CSV`}>
              <button
                onClick={() => downloadDealsCSV(filtered, period)}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-emerald-500 hover:bg-emerald-500/10 transition-all cursor-pointer"
              >
                <Download size={15} />
              </button>
            </SystemTooltip>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-all cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="px-5 pt-3 pb-2 border-b border-line">
          <div className="relative">
            <Search
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="text"
              placeholder="Buscar por nome, empresa ou operador..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full text-xs pl-8 pr-3 py-2 rounded-xl border border-border bg-muted/40 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all text-foreground"
            />
          </div>
        </div>

        <div className="overflow-y-auto flex-1 p-5 space-y-2">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 size={22} className="animate-spin text-primary" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground text-xs italic">
              Nenhum deal encontrado
            </div>
          ) : (
            filtered.map((deal) => {
              const sectorKey = (deal.sector ?? "").toLowerCase();
              const accentColor =
                SECTOR_CONFIGS[sectorKey]?.accent || SECTOR_CONFIGS.maquinas.accent;
              const date = new Date(deal.created_at).toLocaleDateString("pt-BR", {
                day: "2-digit",
                month: "2-digit",
                year: "2-digit",
              });

              return (
                <div
                  key={deal.id}
                  className="flex items-center gap-3 bg-muted/20 hover:bg-muted/50 border border-border rounded-xl p-3 transition-all"
                >
                  <div
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ background: accentColor }}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-foreground truncate">{deal.name}</p>
                    {deal.company && (
                      <p className="text-[10px] text-muted-foreground truncate flex items-center gap-1 mt-0.5">
                        <Building2 size={10} />
                        {deal.company}
                      </p>
                    )}
                  </div>
                  <div className="text-[10px] text-muted-foreground font-semibold shrink-0 hidden sm:block">
                    {deal.operator_name || "—"}
                  </div>
                  <div className="text-[10px] text-muted-foreground shrink-0">{date}</div>
                  <AppNavLink
                    href={buildDealRoutePath(deal.rd_deal_id || deal.id, { from: "valentina" })}
                    onNavigate={() => onOpenDeal(deal)}
                    className="flex items-center gap-1 text-[10px] font-bold px-2.5 py-1 rounded-lg bg-primary-soft text-primary hover:bg-primary hover:text-white transition-all shrink-0 cursor-pointer"
                  >
                    <ExternalLink size={10} />
                    Abrir no CRM
                  </AppNavLink>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

// ─── Modal Instrutiva do Rodízio ──────────────────────────────────────────────

function InstrutivaModal({
  onClose,
  strictSdrOnly = false,
}: {
  onClose: () => void;
  strictSdrOnly?: boolean;
}) {
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 ui-modal-backdrop"
      onClick={onClose}
    >
      <div
        className="bg-card rounded-2xl shadow-2xl border border-border w-full max-w-lg p-6 overflow-hidden flex flex-col gap-4 ui-modal-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line pb-3">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-primary-soft text-primary">
              <HelpCircle size={18} />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-foreground">Regras do Rodízio</h3>
              <p className="text-[11px] text-muted-foreground">
                Como funciona a distribuição de leads e compensação manual
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-3 text-xs text-foreground/90 overflow-y-auto max-h-[60vh] pr-1">
          <div className="p-3 bg-muted/40 rounded-xl border border-border/60 space-y-1">
            <h4 className="font-extrabold text-foreground flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-primary" />
              1. Distribuição Circular (Round-Robin)
            </h4>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Após a qualificação do lead pelo agente de inteligência artificial, o sistema aloca o
              próximo vendedor disponível com o menor número de leads recebidos dentro de cada setor
              específico.
            </p>
          </div>

          <div className="p-3 bg-muted/40 rounded-xl border border-border/60 space-y-1">
            <h4 className="font-extrabold text-foreground flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-amber-500" />
              2. Compensação Manual (+N)
            </h4>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Quando um lead é inserido manualmente ou reatribuído para outro operador, o sistema
              registra uma compensação positiva para garantir equilíbrio de carga na esteira de
              vendas.
            </p>
          </div>

          <div className="p-3 bg-muted/40 rounded-xl border border-border/60 space-y-1">
            <h4 className="font-extrabold text-foreground flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-violet-500" />
              3. Status de Disponibilidade
            </h4>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Vendedores marcados como <strong>Folga</strong> ou <strong>Penalizado</strong> são
              temporariamente ignorados pelo rodízio automático, sem perder o histórico nem o saldo
              de atendimentos acumulados.
            </p>
          </div>

          {strictSdrOnly && (
            <div className="p-3 bg-muted/40 rounded-xl border border-border/60 space-y-1">
              <h4 className="font-extrabold text-foreground flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                4. Origem Contabilizada no Quadro
              </h4>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                O quadro <strong>Leads por Operador</strong> contabiliza estritamente transferências
                realizadas por operadores do time <strong>SDR</strong> ou efetivadas via{" "}
                <strong>aprovação no painel SDR</strong>. Transferências entre outros setores,
                trocas manuais de responsável no CRM por não-SDRs e criações automáticas externas não
                entram nessa contagem.
              </p>
            </div>
          )}
        </div>

        <div className="pt-2 border-t border-line flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-primary text-primary-foreground font-bold text-xs hover:bg-primary-hover transition cursor-pointer"
          >
            Entendido
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ─── Modal de Gestão de Disponibilidade dos Operadores ───────────────────────

function OperatorStatusModal({
  operators,
  onUpdateOperatorState,
  onResetCounters,
  isResetting,
  onClose,
}: {
  operators: OperatorRow[];
  onUpdateOperatorState: (
    opId: string,
    key: "isParticipating" | "isOnLeave" | "isPenalized"
  ) => Promise<void>;
  onResetCounters: () => Promise<void>;
  isResetting: boolean;
  onClose: () => void;
}) {
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 ui-modal-backdrop"
      onClick={onClose}
    >
      <div
        className="bg-card rounded-2xl shadow-2xl border border-border w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden ui-modal-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-5 border-b border-line bg-muted/20">
          <div>
            <h3 className="text-sm font-extrabold text-foreground flex items-center gap-2">
              <SlidersHorizontal size={16} className="text-primary" />
              Disponibilidade da Equipe no Rodízio
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Ative, pause ou configure folga para cada vendedor
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onResetCounters}
              disabled={isResetting}
              className="text-[11px] font-extrabold text-primary bg-primary-soft hover:bg-primary hover:text-white border border-primary/30 px-3 py-1.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={11} className={isResetting ? "animate-spin" : ""} />
              {isResetting ? "Zerando..." : "Zerar Contadores"}
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto flex-1 p-5 space-y-2.5">
          {operators
            .filter((op) => !op.id.startsWith("ai-triage-"))
            .map((op) => {
            const isAvailable = op.isParticipating && !op.isOnLeave && !op.isPenalized;

            return (
              <div
                key={op.id}
                className={`p-3.5 rounded-xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  isAvailable
                    ? "bg-card border-border shadow-xs"
                    : "bg-muted/30 border-border/60 opacity-80"
                }`}
              >
                <div className="flex items-center gap-3">
                  <OperatorAvatar name={op.name} avatar={op.avatar} size="w-8 h-8" />
                  <div>
                    <h4 className="text-xs font-bold text-foreground">{op.name}</h4>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      {op.isOnLeave ? (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/10 text-amber-500 border border-amber-500/20">
                          <Palmtree size={10} /> Em Folga
                        </span>
                      ) : op.isPenalized ? (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-muted text-muted-foreground border border-border">
                          <Ban size={10} /> Penalizado
                        </span>
                      ) : op.isParticipating ? (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-primary-soft text-primary border border-primary/20">
                          <UserCheck size={10} /> Ativo no Rodízio
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-muted text-muted-foreground border border-border">
                          <UserX size={10} /> Inativo
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 self-end sm:self-center">
                  <button
                    onClick={() => onUpdateOperatorState(op.id, "isParticipating")}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer border ${
                      op.isParticipating
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-muted text-muted-foreground hover:bg-muted/80 border-border"
                    }`}
                  >
                    {op.isParticipating ? "Participando" : "Inativo"}
                  </button>

                  <SystemTooltip content="Definir folga do dia">
                    <button
                      onClick={() => onUpdateOperatorState(op.id, "isOnLeave")}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer border flex items-center gap-1 ${
                        op.isOnLeave
                          ? "bg-amber-500 text-white border-amber-500"
                          : "bg-muted text-muted-foreground hover:bg-muted/80 border-border"
                      }`}
                    >
                      <Palmtree size={11} /> Folga
                    </button>
                  </SystemTooltip>

                  <SystemTooltip content="Pausar recebimento">
                    <button
                      onClick={() => onUpdateOperatorState(op.id, "isPenalized")}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer border flex items-center gap-1 ${
                        op.isPenalized
                          ? "bg-red-500 text-white border-red-500"
                          : "bg-muted text-muted-foreground hover:bg-muted/80 border-border"
                      }`}
                    >
                      <Ban size={11} /> Pausar
                    </button>
                  </SystemTooltip>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body
  );
}

// ─── Popovers Harmoniosos de Calendário do Sistema (Sem Input Nativo) ─────────

const MONTH_NAMES_PT = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];
const WEEK_DAYS_PT = ["D", "S", "T", "Q", "Q", "S", "S"];

function toLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatYmdShort(ymd: string): string {
  if (!ymd) return "";
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  return `${parts[2]}/${parts[1]}`;
}

function formatYmdFull(ymd: string): string {
  if (!ymd) return "—";
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function buildMonthGrid(viewDate: Date) {
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const totalDays = new Date(year, month + 1, 0).getDate();
  const startDay = new Date(year, month, 1).getDay();

  const cells: Array<{ day: number | null; ymd: string | null }> = [];
  for (let i = 0; i < startDay; i++) {
    cells.push({ day: null, ymd: null });
  }
  for (let d = 1; d <= totalDays; d++) {
    const mStr = String(month + 1).padStart(2, "0");
    const dStr = String(d).padStart(2, "0");
    cells.push({ day: d, ymd: `${year}-${mStr}-${dStr}` });
  }
  return cells;
}

function SingleDateFilterPopover({
  isActive,
  selectedDate,
  onSelectDate,
  onClear,
}: {
  isActive: boolean;
  selectedDate: string;
  onSelectDate: (ymd: string) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const todayYmd = toLocalYmd(new Date());
  const [viewMonth, setViewMonth] = useState<Date>(() => {
    if (selectedDate) {
      const [y, m] = selectedDate.split("-").map(Number);
      if (y && m) return new Date(y, m - 1, 1);
    }
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const cells = buildMonthGrid(viewMonth);

  const handlePickOffset = (offsetDays: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    onSelectDate(toLocalYmd(d));
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SystemTooltip
        content={
          isActive && selectedDate
            ? `Filtrando pelo dia ${formatYmdFull(selectedDate)} (clique para alterar)`
            : "Escolher dia específico"
        }
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            className={`px-2 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
              isActive
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground hover:bg-card/60"
            }`}
          >
            <Calendar size={13} />
            {isActive && selectedDate && (
              <span className="text-[10px] font-extrabold tracking-tight">
                {formatYmdShort(selectedDate)}
              </span>
            )}
          </button>
        </PopoverTrigger>
      </SystemTooltip>

      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-72 p-3.5 rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl"
      >
        <div className="flex items-center justify-between pb-2.5 mb-2.5 border-b border-border/70">
          <div className="flex items-center gap-1.5">
            <div className="h-6 w-6 rounded-lg bg-primary-soft text-primary flex items-center justify-center">
              <Calendar size={12} />
            </div>
            <div>
              <p className="text-[11px] font-extrabold text-foreground leading-none">
                Dia Específico
              </p>
              <p className="text-[9px] text-muted-foreground mt-0.5">
                Selecione uma data para filtrar leads
              </p>
            </div>
          </div>
          {isActive && selectedDate && (
            <button
              type="button"
              onClick={() => {
                onClear();
                setOpen(false);
              }}
              className="text-[10px] font-bold text-muted-foreground hover:text-primary px-1.5 py-0.5 rounded-md hover:bg-muted transition cursor-pointer"
            >
              Limpar
            </button>
          )}
        </div>

        {/* Atalhos rápidos */}
        <div className="grid grid-cols-3 gap-1.5 mb-3">
          {[
            { label: "Hoje", offset: 0 },
            { label: "Ontem", offset: -1 },
            { label: "Anteontem", offset: -2 },
          ].map((preset) => {
            const d = new Date();
            d.setDate(d.getDate() + preset.offset);
            const ymd = toLocalYmd(d);
            const isSelected = isActive && selectedDate === ymd;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => handlePickOffset(preset.offset)}
                className={`py-1 px-2 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                  isSelected
                    ? "bg-primary text-primary-foreground border-primary shadow-2xs"
                    : "bg-muted/50 text-muted-foreground border-border/60 hover:text-foreground hover:bg-muted"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {/* Navegação de Mês */}
        <div className="flex items-center justify-between mb-2 px-1">
          <button
            type="button"
            onClick={() =>
              setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))
            }
            className="h-6 w-6 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
          >
            <ChevronLeft size={14} />
          </button>
          <span className="text-[11px] font-extrabold text-foreground">
            {MONTH_NAMES_PT[viewMonth.getMonth()]} {viewMonth.getFullYear()}
          </span>
          <button
            type="button"
            onClick={() =>
              setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))
            }
            className="h-6 w-6 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
          >
            <ChevronRight size={14} />
          </button>
        </div>

        {/* Cabeçalho dos dias da semana */}
        <div className="grid grid-cols-7 gap-0.5 text-center mb-1">
          {WEEK_DAYS_PT.map((w, i) => (
            <span key={i} className="text-[9px] font-extrabold text-muted-foreground py-0.5">
              {w}
            </span>
          ))}
        </div>

        {/* Grade de dias */}
        <div className="grid grid-cols-7 gap-0.5">
          {cells.map((cell, idx) => {
            if (!cell.day || !cell.ymd) {
              return <div key={`empty-${idx}`} className="h-7" />;
            }
            const isFuture = cell.ymd > todayYmd;
            const isSelected = isActive && selectedDate === cell.ymd;
            const isToday = cell.ymd === todayYmd;

            return (
              <button
                key={cell.ymd}
                type="button"
                disabled={isFuture}
                onClick={() => {
                  onSelectDate(cell.ymd!);
                  setOpen(false);
                }}
                className={`h-7 w-full rounded-lg text-[10px] font-bold transition flex items-center justify-center ${
                  isFuture
                    ? "text-muted-foreground/30 cursor-not-allowed"
                    : isSelected
                    ? "bg-primary text-primary-foreground font-extrabold shadow-xs cursor-pointer"
                    : isToday
                    ? "border border-primary/40 bg-primary-soft/50 text-primary cursor-pointer hover:bg-primary hover:text-primary-foreground"
                    : "text-foreground hover:bg-muted cursor-pointer"
                }`}
              >
                {cell.day}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function DateRangeFilterPopover({
  isActive,
  dateFrom,
  dateTo,
  onApplyRange,
  onClear,
}: {
  isActive: boolean;
  dateFrom: string;
  dateTo: string;
  onApplyRange: (from: string, to: string) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const todayYmd = toLocalYmd(new Date());
  const [draftFrom, setDraftFrom] = useState(dateFrom || "");
  const [draftTo, setDraftTo] = useState(dateTo || "");
  const [selectingStep, setSelectingStep] = useState<"from" | "to">("from");
  const [viewMonth, setViewMonth] = useState<Date>(() => {
    const base = dateTo || dateFrom;
    if (base) {
      const [y, m] = base.split("-").map(Number);
      if (y && m) return new Date(y, m - 1, 1);
    }
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  useEffect(() => {
    if (open) {
      setDraftFrom(dateFrom || "");
      setDraftTo(dateTo || "");
      setSelectingStep("from");
    }
  }, [open, dateFrom, dateTo]);

  const cells = buildMonthGrid(viewMonth);

  const handleDayClick = (ymd: string) => {
    if (selectingStep === "from" || !draftFrom || (draftFrom && draftTo)) {
      setDraftFrom(ymd);
      setDraftTo("");
      setSelectingStep("to");
    } else {
      if (ymd < draftFrom) {
        setDraftTo(draftFrom);
        setDraftFrom(ymd);
      } else {
        setDraftTo(ymd);
      }
      setSelectingStep("from");
    }
  };

  const handleQuickRange = (type: "7d" | "15d" | "this_month" | "last_month") => {
    const now = new Date();
    if (type === "7d") {
      const start = new Date();
      start.setDate(now.getDate() - 6);
      onApplyRange(toLocalYmd(start), toLocalYmd(now));
      setOpen(false);
    } else if (type === "15d") {
      const start = new Date();
      start.setDate(now.getDate() - 14);
      onApplyRange(toLocalYmd(start), toLocalYmd(now));
      setOpen(false);
    } else if (type === "this_month") {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      onApplyRange(toLocalYmd(start), toLocalYmd(now));
      setOpen(false);
    } else if (type === "last_month") {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 0);
      onApplyRange(toLocalYmd(start), toLocalYmd(end));
      setOpen(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SystemTooltip
        content={
          isActive && dateFrom && dateTo
            ? `Período: ${formatYmdFull(dateFrom)} até ${formatYmdFull(dateTo)} (clique para alterar)`
            : "Escolher período (intervalo de datas)"
        }
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            className={`px-2 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
              isActive
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground hover:bg-card/60"
            }`}
          >
            <CalendarRange size={13} />
            {isActive && dateFrom && dateTo && (
              <span className="text-[10px] font-extrabold tracking-tight">
                {formatYmdShort(dateFrom)} - {formatYmdShort(dateTo)}
              </span>
            )}
          </button>
        </PopoverTrigger>
      </SystemTooltip>

      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-80 p-3.5 rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl"
      >
        <div className="flex items-center justify-between pb-2.5 mb-2.5 border-b border-border/70">
          <div className="flex items-center gap-1.5">
            <div className="h-6 w-6 rounded-lg bg-primary-soft text-primary flex items-center justify-center">
              <CalendarRange size={12} />
            </div>
            <div>
              <p className="text-[11px] font-extrabold text-foreground leading-none">
                Filtrar por Período
              </p>
              <p className="text-[9px] text-muted-foreground mt-0.5">
                Escolha a data inicial e a data final
              </p>
            </div>
          </div>
          {(isActive || draftFrom || draftTo) && (
            <button
              type="button"
              onClick={() => {
                setDraftFrom("");
                setDraftTo("");
                onClear();
                setOpen(false);
              }}
              className="text-[10px] font-bold text-muted-foreground hover:text-primary px-1.5 py-0.5 rounded-md hover:bg-muted transition cursor-pointer"
            >
              Limpar
            </button>
          )}
        </div>

        {/* Atalhos rápidos de período */}
        <div className="grid grid-cols-4 gap-1 mb-2.5">
          {[
            { id: "7d" as const, label: "7 dias" },
            { id: "15d" as const, label: "15 dias" },
            { id: "this_month" as const, label: "Este mês" },
            { id: "last_month" as const, label: "Mês ant." },
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => handleQuickRange(p.id)}
              className="py-1 px-1.5 rounded-lg text-[9px] font-bold bg-muted/50 text-muted-foreground border border-border/60 hover:text-foreground hover:bg-muted transition cursor-pointer"
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Indicadores de Início e Fim */}
        <div className="grid grid-cols-2 gap-2 mb-2.5">
          <button
            type="button"
            onClick={() => setSelectingStep("from")}
            className={`p-2 rounded-xl border text-left transition cursor-pointer ${
              selectingStep === "from"
                ? "border-primary bg-primary-soft/40"
                : "border-border bg-muted/30"
            }`}
          >
            <span className="block text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
              Data Inicial
            </span>
            <span className="text-[11px] font-extrabold text-foreground">
              {draftFrom ? formatYmdFull(draftFrom) : "Selecionar..."}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSelectingStep("to")}
            className={`p-2 rounded-xl border text-left transition cursor-pointer ${
              selectingStep === "to"
                ? "border-primary bg-primary-soft/40"
                : "border-border bg-muted/30"
            }`}
          >
            <span className="block text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
              Data Final
            </span>
            <span className="text-[11px] font-extrabold text-foreground">
              {draftTo ? formatYmdFull(draftTo) : "Selecionar..."}
            </span>
          </button>
        </div>

        {/* Navegação de Mês */}
        <div className="flex items-center justify-between mb-2 px-1">
          <button
            type="button"
            onClick={() =>
              setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))
            }
            className="h-6 w-6 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
          >
            <ChevronLeft size={14} />
          </button>
          <span className="text-[11px] font-extrabold text-foreground">
            {MONTH_NAMES_PT[viewMonth.getMonth()]} {viewMonth.getFullYear()}
          </span>
          <button
            type="button"
            onClick={() =>
              setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))
            }
            className="h-6 w-6 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
          >
            <ChevronRight size={14} />
          </button>
        </div>

        {/* Cabeçalho dos dias da semana */}
        <div className="grid grid-cols-7 gap-0.5 text-center mb-1">
          {WEEK_DAYS_PT.map((w, i) => (
            <span key={i} className="text-[9px] font-extrabold text-muted-foreground py-0.5">
              {w}
            </span>
          ))}
        </div>

        {/* Grade de dias */}
        <div className="grid grid-cols-7 gap-0.5">
          {cells.map((cell, idx) => {
            if (!cell.day || !cell.ymd) {
              return <div key={`empty-${idx}`} className="h-7" />;
            }
            const isFuture = cell.ymd > todayYmd;
            const isStart = draftFrom === cell.ymd;
            const isEnd = draftTo === cell.ymd;
            const isInRange =
              Boolean(draftFrom && draftTo) && cell.ymd > draftFrom && cell.ymd < draftTo;

            return (
              <button
                key={cell.ymd}
                type="button"
                disabled={isFuture}
                onClick={() => handleDayClick(cell.ymd!)}
                className={`h-7 w-full rounded-lg text-[10px] font-bold transition flex items-center justify-center ${
                  isFuture
                    ? "text-muted-foreground/30 cursor-not-allowed"
                    : isStart || isEnd
                    ? "bg-primary text-primary-foreground font-extrabold shadow-xs cursor-pointer"
                    : isInRange
                    ? "bg-primary/15 text-primary font-bold cursor-pointer"
                    : "text-foreground hover:bg-muted cursor-pointer"
                }`}
              >
                {cell.day}
              </button>
            );
          })}
        </div>

        {/* Botão de Aplicar Período */}
        <div className="mt-3 pt-2.5 border-t border-border/70 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="px-2.5 py-1.5 rounded-xl text-[10px] font-bold text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={!draftFrom || !draftTo}
            onClick={() => {
              if (!draftFrom || !draftTo) return;
              onApplyRange(draftFrom, draftTo);
              setOpen(false);
            }}
            className="px-3.5 py-1.5 rounded-xl bg-primary text-primary-foreground text-[10px] font-extrabold hover:bg-primary-hover transition cursor-pointer disabled:opacity-40 shadow-xs"
          >
            Aplicar Período
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ─── Componente Principal do Rodízio (Dashboard Executivo) ───────────────────

export interface RodizioTabProps {
  onOpenTriage?: (conversationId: string, leadName?: string) => void;
}

export function RodizioTab({ onOpenTriage }: RodizioTabProps = {}) {
  const { tenant, setActiveView, setSelectedChatId } = useChat();
  const navigate = useNavigate();
  const persona = getAiPersona(tenant || "valem");

  // Filtros de tempo da Visão Geral
  const [period, setPeriod] = useState("3650");
  const days = parseInt(period, 10);

  // Filtros específicos da seção Leads por Operador (inicia em "Hoje" por padrão)
  const [opPeriod, setOpPeriod] = useState("1");
  const [opFilterMode, setOpFilterMode] = useState<"preset" | "single" | "range">("preset");
  const [opDateFrom, setOpDateFrom] = useState("");
  const [opDateTo, setOpDateTo] = useState("");

  // Modais
  const [showCrmDeals, setShowCrmDeals] = useState(false);
  const [showInstrutiva, setShowInstrutiva] = useState(false);
  const [showStatusModal, setShowStatusModal] = useState(false);

  // Reatribuição ativa e mini pop-up do botão Abrir
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [openActionPopupCardId, setOpenActionPopupCardId] = useState<string | null>(null);
  const [reassigning, setReassigning] = useState<Set<string>>(new Set());

  // Estados dos dados
  const [stats, setStats] = useState<RodizioStats | null>(null);
  const [byDay, setByDay] = useState<LeadByDay[]>([]);
  const [byFunnel, setByFunnel] = useState<LeadByFunnel[]>([]);
  const [operators, setOperators] = useState<OperatorRow[]>([]);
  const [deals, setDeals] = useState<CrmDeal[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [exportPopoverOpen, setExportPopoverOpen] = useState(false);
  const [exportScope, setExportScope] = useState<"sdr_and_panel" | "all_transfers">("sdr_and_panel");
  const [exportingFormat, setExportingFormat] = useState<"xlsx" | "csv" | "json" | null>(null);

  const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "";

  const activeExportPeriodLabel = (() => {
    if (opFilterMode === "single" && opDateFrom) {
      return `Dia ${formatYmdFull(opDateFrom)}`;
    }
    if (opFilterMode === "range" && opDateFrom && opDateTo) {
      return `${formatYmdFull(opDateFrom)} a ${formatYmdFull(opDateTo)}`;
    }
    switch (opPeriod) {
      case "1":
        return "Hoje";
      case "3":
        return "Últimos 3 dias";
      case "7":
        return "Últimos 7 dias";
      case "30":
        return "Últimos 30 dias";
      case "3650":
        return "Todo o histórico";
      default:
        return `Últimos ${opPeriod} dias`;
    }
  })();

  const handleExportRodizioReport = async (format: "xlsx" | "csv" | "json") => {
    if (exportingFormat) return;
    setExportingFormat(format);
    try {
      const filtersPayload: Record<string, unknown> = {
        transferScope: persona.triagePolicy === "industrial" ? exportScope : "all_transfers",
        channel: "all",
        includeTestContacts: false,
      };
      if (opFilterMode === "single" && opDateFrom) {
        filtersPayload.dateFrom = opDateFrom;
        filtersPayload.dateTo = opDateFrom;
      } else if (opFilterMode === "range" && opDateFrom && opDateTo) {
        filtersPayload.dateFrom = opDateFrom;
        filtersPayload.dateTo = opDateTo;
      } else {
        filtersPayload.opDays = parseInt(opPeriod || "1", 10) || 1;
      }

      const res = await fetch(`${BACKEND_URL}/api/crm/reports/rodizio-transfers/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ format, filters: filtersPayload }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Falha ao gerar relatório (${res.status}).`);
      }

      const disposition = res.headers.get("Content-Disposition");
      const utf8Match = disposition ? /filename\*=UTF-8''([^;\s]+)/i.exec(disposition) : null;
      const simpleMatch = disposition ? /filename="([^"]+)"/i.exec(disposition) : null;
      let filename = `relatorio-rodizio-transferencias.${format}`;
      if (utf8Match?.[1]) {
        try {
          filename = decodeURIComponent(utf8Match[1]);
        } catch {
          filename = utf8Match[1];
        }
      } else if (simpleMatch?.[1]) {
        filename = simpleMatch[1];
      }

      const exportedCount = Number(res.headers.get("X-Report-Transfers") || "0");
      const uniqueLeadsCount = Number(res.headers.get("X-Report-Unique-Leads") || "0");
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

      setExportPopoverOpen(false);
      toast.success(
        exportedCount > 0
          ? `Relatório gerado: ${exportedCount.toLocaleString("pt-BR")} transferência(s) (${uniqueLeadsCount.toLocaleString("pt-BR")} lead(s) único(s)).`
          : `Relatório "${filename}" baixado (nenhuma transferência encontrada no período).`,
      );
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Não foi possível gerar o relatório do rodízio.",
      );
    } finally {
      setExportingFormat(null);
    }
  };

  // Carregamento 100% real de dados do banco e motor de triagem IA
  const fetchDashboard = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      let url = `${BACKEND_URL}/api/valentina/rodizio?tenantId=${tenant}&days=${period}`;
      if (opFilterMode === "preset" && opPeriod) {
        url += `&opDays=${opPeriod}`;
      } else if (opFilterMode === "single" && opDateFrom) {
        url += `&dateFrom=${opDateFrom}`;
      } else if (opFilterMode === "range" && opDateFrom && opDateTo) {
        url += `&dateFrom=${opDateFrom}&dateTo=${opDateTo}`;
      }

      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        if (data.stats) setStats(data.stats);
        if (Array.isArray(data.byDay)) setByDay(data.byDay);
        if (Array.isArray(data.byFunnel)) setByFunnel(data.byFunnel);
        if (Array.isArray(data.dashboardOperators)) {
          setOperators(data.dashboardOperators);
        } else if (Array.isArray(data.operators)) {
          setOperators(data.operators);
        } else {
          setOperators([]);
        }
        if (Array.isArray(data.deals)) setDeals(data.deals);
      }
    } catch (err) {
      console.error("[RodizioTab] Erro ao carregar métricas reais do rodízio:", err);
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [tenant, period, opPeriod, opFilterMode, opDateFrom, opDateTo, BACKEND_URL]);

  useEffect(() => {
    fetchDashboard(false);
    const interval = setInterval(() => {
      fetchDashboard(true);
    }, 6000);
    return () => clearInterval(interval);
  }, [fetchDashboard]);

  // Lista simples para opções de reatribuição (excluindo fila virtual de triagem IA)
  const operatorOptions: OperatorOption[] = operators
    .filter((o) => !o.id.startsWith("ai-triage-") && !o.id.startsWith("ai-sdr-"))
    .map((o) => ({
      id: o.id,
      name: o.name,
      sector: o.sector,
      leads_compensation: o.compensation,
      avatar: o.avatar,
    }));

  // Reatribuir lead para outro operador
  const handleReassign = async (cardId: string, targetOp: OperatorOption) => {
    setReassigning((prev) => new Set(prev).add(cardId));
    try {
      const res = await fetch(`${BACKEND_URL}/api/valentina/rodizio`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reassign",
          tenantId: tenant,
          cardId,
          toOperatorId: targetOp.id,
          toOperatorName: targetOp.name,
        }),
      });

      if (res.ok) {
        toast.success(`Lead transferido com sucesso para ${targetOp.name}!`);
        setOperators((prev) => {
          let movedCard: OperatorCard | null = null;
          const cleaned = prev.map((op) => {
            const found = (op.cards || []).find((c) => c.id === cardId);
            if (found) movedCard = found;
            return {
              ...op,
              cards: (op.cards || []).filter((c) => c.id !== cardId),
            };
          });

          if (!movedCard) return prev;

          return cleaned.map((op) => {
            if (op.id === targetOp.id || op.name === targetOp.name) {
              return {
                ...op,
                count: op.count + 1,
                compensation: op.compensation + 1,
                cards: [movedCard!, ...(op.cards || [])],
              };
            }
            return op;
          });
        });
      } else {
        toast.error("Não foi possível salvar a transferência.");
        fetchDashboard();
      }
    } catch {
      toast.error("Erro de comunicação ao reatribuir lead.");
    } finally {
      setReassigning((prev) => {
        const next = new Set(prev);
        next.delete(cardId);
        return next;
      });
    }
  };

  // Excluir card de atendimento do operador
  const handleDeleteCard = async (cardId: string, leadName: string) => {
    if (!confirm(`Deseja remover o atendimento de "${leadName}" deste operador?`)) return;

    try {
      const res = await fetch(`${BACKEND_URL}/api/valentina/rodizio`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "remove_card",
          tenantId: tenant,
          cardId,
        }),
      });

      if (res.ok) {
        toast.success(`Atendimento de "${leadName}" removido.`);
        setOperators((prev) =>
          prev.map((op) => {
            const nextCards = (op.cards || []).filter((c) => c.id !== cardId);
            return {
              ...op,
              count: nextCards.length,
              cards: nextCards,
            };
          })
        );
      } else {
        toast.error("Erro ao remover atendimento.");
      }
    } catch {
      toast.error("Erro de conexão.");
    }
  };

  const handleOpenDeal = (deal: CrmDeal) => {
    const targetDealId = deal.rd_deal_id || deal.id;
    const href = targetDealId
      ? `/crm/deals/${encodeURIComponent(targetDealId)}?from=valentina`
      : "/negociacoes/quadro";
    openRouteInNewTab(href);
  };

  // Atualizar estado de disponibilidade
  const handleUpdateOperatorState = async (
    opId: string,
    key: "isParticipating" | "isOnLeave" | "isPenalized"
  ) => {
    const targetOp = operators.find((o) => o.id === opId);
    if (!targetOp) return;

    const updatedValue = !targetOp[key];
    const patch: Record<string, boolean> = { [key]: updatedValue };
    if (key === "isOnLeave" && updatedValue) patch.isPenalized = false;
    if (key === "isPenalized" && updatedValue) patch.isOnLeave = false;

    const updatedOps = operators.map((op) => {
      if (op.id !== opId) return op;
      return { ...op, ...patch };
    });

    setOperators(updatedOps);

    try {
      await fetch(`${BACKEND_URL}/api/valentina/rodizio`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_operator",
          tenantId: tenant,
          operatorId: opId,
          patch,
        }),
      });
      toast.success(`Disponibilidade de ${targetOp.name} atualizada!`);
    } catch {
      toast.error("Erro ao salvar status.");
      fetchDashboard();
    }
  };

  // Zerar contadores de rodízio
  const handleResetCounters = async () => {
    if (!confirm("Tem certeza que deseja zerar os contadores de leads de todos os operadores?")) {
      return;
    }

    setIsResetting(true);
    try {
      const res = await fetch(`${BACKEND_URL}/api/valentina/rodizio`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reset",
          tenantId: tenant,
        }),
      });

      if (res.ok) {
        toast.success("Contadores do rodízio zerados com sucesso!");
        fetchDashboard();
      } else {
        toast.error("Erro ao zerar contadores.");
      }
    } catch {
      toast.error("Erro de comunicação.");
    } finally {
      setIsResetting(false);
    }
  };

  // Agrupamento por setor
  const groups: Record<string, OperatorRow[]> = {
    sdr: [],
    personalite: [],
    maquinas: [],
    "pos venda": [],
    financeiro: [],
    pecas: [],
  };

  operators.forEach((op) => {
    const sec = getOperatorSector(op);
    if (!groups[sec]) groups[sec] = [];
    groups[sec].push(op);
  });

  const maxOperatorLeads = Math.max(...operators.map((o) => o.count), 1);
  const sectorOrder = ["sdr", "personalite", "maquinas", "pos venda", "financeiro", "pecas"];

  const renderOperatorRowItem = (
    op: OperatorRow,
    accentColor: string,
    gradientColor: string,
    keyIndex: string | number
  ) => {
    const effective = op.count;

    return (
      <div key={op.id || keyIndex} className="flex flex-col gap-1.5">
        {/* Linha do Operador */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <OperatorAvatar
              name={op.name}
              avatar={op.avatar}
              accent={accentColor}
            />
            <span className="text-xs font-semibold text-foreground truncate">
              {op.name}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span className="text-xs font-bold text-foreground font-mono">
              {effective}
            </span>
            {op.compensation !== 0 && (
              <SystemTooltip content={`Compensação manual: ${op.compensation > 0 ? "+" : ""}${op.compensation}`}>
                <span
                  className={`text-[9px] font-mono px-1 py-0.2 rounded font-bold cursor-help ${
                    op.compensation > 0
                      ? "text-emerald-600 dark:text-emerald-400 bg-emerald-500/10"
                      : "text-red-500 bg-red-500/10"
                  }`}
                >
                  {op.compensation > 0 ? `+${op.compensation}` : op.compensation}
                </span>
              </SystemTooltip>
            )}
          </div>
        </div>

        {/* Barra de Progresso Proporcional */}
        <div className="w-full bg-muted/60 rounded-full h-1.5 overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-300 bg-gradient-to-r ${gradientColor}`}
            style={{
              width: `${Math.min(
                100,
                Math.round((effective / maxOperatorLeads) * 100)
              )}%`,
            }}
          />
        </div>

        {/* Cards de Leads Ativos do Operador */}
        {op.cards && op.cards.length > 0 && (
          <div className="space-y-1.5 mt-1 pt-1 border-t border-border/40">
            {op.cards.map((card) => {
              const uniquePopupKey = `${op.id}:${card.id}`;
              return (
                <LeadCardItem
                  key={card.id}
                  card={card}
                  deals={deals}
                  opName={op.name}
                  isOpen={openDropdown === card.id}
                  isOpenActionPopup={openActionPopupCardId === uniquePopupKey}
                  isReassigning={reassigning.has(card.id)}
                  operators={operatorOptions}
                  onToggleDropdown={() => {
                    setOpenActionPopupCardId(null);
                    setOpenDropdown((prev) => (prev === card.id ? null : card.id));
                  }}
                  onToggleOpenActionPopup={() => {
                    setOpenDropdown(null);
                    setOpenActionPopupCardId((prev) =>
                      prev === uniquePopupKey ? null : uniquePopupKey
                    );
                  }}
                  onReassign={handleReassign}
                  onClose={() => setOpenDropdown(null)}
                  onCloseOpenActionPopup={() => setOpenActionPopupCardId(null)}
                  onDeleteCard={handleDeleteCard}
                />
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="h-full overflow-y-auto pr-1 pb-6 space-y-5 scrollbar-thin">
      {/* ── 1. LEADS POR OPERADOR (PRIMEIRO NA TELA CONFORME SOLICITAÇÃO) ────── */}
      <div className="bg-card rounded-2xl border border-border p-5 shadow-soft flex flex-col gap-4">
        {/* Header da Seção de Operadores */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-line pb-4">
          <div>
            <h3 className="text-sm font-extrabold text-foreground flex items-center gap-2">
              <Users size={16} className="text-primary" />
              Leads por Operador
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {persona.triagePolicy === "industrial"
                ? "Apenas transferências feitas por SDR ou aprovação no painel SDR • Com compensações do rodízio manual"
                : "Com compensações do rodízio manual"}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap justify-end">
            {/* Atalhos Rápidos */}
            <div className="flex items-center gap-0.5 bg-muted/60 rounded-xl p-0.5 border border-border">
              {[
                { v: "1", l: "Hoje", tip: "Leads alocados hoje (00:00 às 23:59)" },
                { v: "3", l: "3d", tip: "Leads alocados nos últimos 3 dias" },
                { v: "7", l: "7d", tip: "Leads alocados nos últimos 7 dias" },
                { v: "30", l: "30d", tip: "Leads alocados nos últimos 30 dias" },
                { v: "3650", l: "Tudo", tip: "Todo o histórico de leads alocados" },
              ].map((d) => (
                <SystemTooltip key={d.v} content={d.tip}>
                  <button
                    onClick={() => {
                      setOpPeriod(d.v);
                      setOpFilterMode("preset");
                      setOpDateFrom("");
                      setOpDateTo("");
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                      opFilterMode === "preset" && opPeriod === d.v
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {d.l}
                  </button>
                </SystemTooltip>
              ))}
            </div>

            {/* Filtros Diretos de Data (Popovers do Sistema com SystemTooltip) */}
            <div className="flex items-center gap-1 bg-muted/40 p-1 rounded-xl border border-border">
              <SingleDateFilterPopover
                isActive={opFilterMode === "single"}
                selectedDate={opDateFrom}
                onSelectDate={(ymd) => {
                  setOpFilterMode("single");
                  setOpDateFrom(ymd);
                  setOpDateTo("");
                }}
                onClear={() => {
                  setOpFilterMode("preset");
                  setOpDateFrom("");
                  setOpDateTo("");
                }}
              />
              <DateRangeFilterPopover
                isActive={opFilterMode === "range"}
                dateFrom={opDateFrom}
                dateTo={opDateTo}
                onApplyRange={(from, to) => {
                  setOpFilterMode("range");
                  setOpDateFrom(from);
                  setOpDateTo(to);
                }}
                onClear={() => {
                  setOpFilterMode("preset");
                  setOpDateFrom("");
                  setOpDateTo("");
                }}
              />
            </div>

            {/* Botão Relatório Completo (Excel formatado, CSV e JSON) */}
            <Popover open={exportPopoverOpen} onOpenChange={setExportPopoverOpen}>
              <SystemTooltip content="Gerar relatório completo de transferências (Excel formatado com 4 abas, links clicáveis, CSV ou JSON)">
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    disabled={exportingFormat !== null}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:opacity-95 border border-primary/80 transition shadow-xs cursor-pointer disabled:opacity-60"
                  >
                    {exportingFormat !== null ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <FileSpreadsheet size={13} />
                    )}
                    <span>{exportingFormat !== null ? "Gerando..." : "Relatório"}</span>
                    <ChevronDown size={11} className="opacity-80" />
                  </button>
                </PopoverTrigger>
              </SystemTooltip>

              <PopoverContent
                align="end"
                sideOffset={8}
                className="w-80 p-3.5 rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl"
              >
                <div className="flex items-start justify-between gap-2 pb-2.5 mb-2.5 border-b border-border/70">
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold text-foreground leading-tight">
                      Relatório de Transferências
                    </p>
                    <p className="text-[10px] text-muted-foreground mt-0.5 leading-snug">
                      Período ativo:{" "}
                      <strong className="text-foreground">{activeExportPeriodLabel}</strong>
                    </p>
                  </div>
                  <span className="shrink-0 inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[9px] font-bold text-primary">
                    Completo
                  </span>
                </div>

                <p className="text-[10px] text-muted-foreground leading-relaxed mb-3">
                  Mede todos os leads transferidos no período (incluindo finalizados): cliente,
                  telefone, empresa, máquina de interesse, fonte e campanha do card, operador
                  destino, setor, SDR aprovador, evolução diária por operador e links clicáveis.
                </p>

                {persona.triagePolicy === "industrial" && (
                  <div className="mb-3 space-y-1.5">
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Escopo da Contagem
                    </span>
                    <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-muted/50 p-1 border border-border">
                      <button
                        type="button"
                        onClick={() => setExportScope("sdr_and_panel")}
                        className={`rounded-lg px-2 py-1.5 text-[10px] font-bold transition cursor-pointer ${
                          exportScope === "sdr_and_panel"
                            ? "bg-card text-foreground shadow-xs border border-border/70"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        SDR + Painel SDR
                      </button>
                      <button
                        type="button"
                        onClick={() => setExportScope("all_transfers")}
                        className={`rounded-lg px-2 py-1.5 text-[10px] font-bold transition cursor-pointer ${
                          exportScope === "all_transfers"
                            ? "bg-card text-foreground shadow-xs border border-border/70"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        Todas as transf.
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <button
                    type="button"
                    disabled={exportingFormat !== null}
                    onClick={() => void handleExportRodizioReport("xlsx")}
                    className="w-full flex items-center gap-2.5 rounded-xl border border-primary/40 bg-primary/10 hover:bg-primary/15 px-3 py-2.5 text-left transition cursor-pointer disabled:opacity-50"
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                      {exportingFormat === "xlsx" ? (
                        <Loader2 size={15} className="animate-spin" />
                      ) : (
                        <FileSpreadsheet size={15} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-extrabold text-foreground">
                          Excel Formatado (.xlsx)
                        </span>
                        <span className="rounded-full bg-primary/20 px-1.5 py-0.5 text-[9px] font-bold text-primary">
                          Recomendado
                        </span>
                      </div>
                      <p className="text-[10px] text-muted-foreground leading-tight mt-0.5">
                        4 abas (incl. Evolução Diária por Operador), Fonte/Campanha e links
                      </p>
                    </div>
                  </button>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={exportingFormat !== null}
                      onClick={() => void handleExportRodizioReport("csv")}
                      className="flex items-center gap-2 rounded-xl border border-border bg-card hover:bg-muted/60 px-2.5 py-2 text-left transition cursor-pointer disabled:opacity-50"
                    >
                      {exportingFormat === "csv" ? (
                        <Loader2 size={13} className="shrink-0 animate-spin text-primary" />
                      ) : (
                        <FileText size={13} className="shrink-0 text-muted-foreground" />
                      )}
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold text-foreground leading-tight">
                          CSV (.csv)
                        </p>
                        <p className="text-[9px] text-muted-foreground truncate">Detalhado + URLs</p>
                      </div>
                    </button>

                    <button
                      type="button"
                      disabled={exportingFormat !== null}
                      onClick={() => void handleExportRodizioReport("json")}
                      className="flex items-center gap-2 rounded-xl border border-border bg-card hover:bg-muted/60 px-2.5 py-2 text-left transition cursor-pointer disabled:opacity-50"
                    >
                      {exportingFormat === "json" ? (
                        <Loader2 size={13} className="shrink-0 animate-spin text-primary" />
                      ) : (
                        <FileJson size={13} className="shrink-0 text-muted-foreground" />
                      )}
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold text-foreground leading-tight">
                          JSON (.json)
                        </p>
                        <p className="text-[9px] text-muted-foreground truncate">Estruturado</p>
                      </div>
                    </button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>
          </div>
        </div>

        {/* ── 6 COLUNAS DE SETORES COM ÍCONES VETORIAIS (SEM EMOJIS) ────────── */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
          {sectorOrder.map((key) => {
            const config = SECTOR_CONFIGS[key] || SECTOR_CONFIGS.maquinas;
            const ops = groups[key] || [];
            const totalSectorLeads = ops.reduce((sum, o) => sum + o.count, 0);

            // Container especial de Pós Venda com separação interna dos dois times:
            // 1) Pós Venda (Rastreio, NF, Pós-Venda Geral)
            // 2) Suporte Técnico (Assistência Técnica / Suporte)
            if (key === "pos venda") {
              const posVendaOps = ops.filter((op) => getPosVendaSubTeam(op) === "pos_venda");
              const suporteTecnicoOps = ops.filter(
                (op) => getPosVendaSubTeam(op) === "suporte_tecnico"
              );
              const posVendaLeadsCount = posVendaOps.reduce((sum, o) => sum + o.count, 0);
              const suporteLeadsCount = suporteTecnicoOps.reduce((sum, o) => sum + o.count, 0);

              return (
                <div
                  key={key}
                  className={`rounded-2xl border transition-all duration-200 p-3.5 flex flex-col justify-between ${config.bgLight} ${config.bgDark} ${config.borderLight} ${config.borderDark} hover:shadow-md`}
                >
                  <div>
                    {/* Cabeçalho Principal do Container Pós Venda */}
                    <div className="flex items-center justify-between mb-3 pb-2 border-b border-border/60">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Package
                          size={14}
                          className={`shrink-0 ${config.badgeText.split(" ")[0]}`}
                        />
                        <span className="text-xs font-extrabold text-foreground truncate">
                          {config.label}
                        </span>
                      </div>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${config.badgeBg} ${config.badgeText}`}
                      >
                        {totalSectorLeads} lead{totalSectorLeads !== 1 ? "s" : ""}
                      </span>
                    </div>

                    {/* Área com os 2 Times Separados dentro do mesmo Container */}
                    <div className="space-y-3 overflow-y-auto max-h-[460px] pr-0.5 scrollbar-thin">
                      {/* ── SUB-TIME 1: PÓS VENDA ── */}
                      <div className="rounded-xl bg-card/70 dark:bg-card/40 border border-amber-200/80 dark:border-amber-800/40 p-2.5 space-y-2.5 shadow-2xs">
                        <div className="flex items-center justify-between pb-1.5 border-b border-amber-200/50 dark:border-amber-800/30">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Package
                              size={12}
                              className="text-amber-600 dark:text-amber-400 shrink-0"
                            />
                            <span className="text-[11px] font-extrabold text-foreground truncate">
                              Pós Venda
                            </span>
                          </div>
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 shrink-0">
                            {posVendaLeadsCount} lead{posVendaLeadsCount !== 1 ? "s" : ""}
                          </span>
                        </div>

                        {posVendaOps.length > 0 ? (
                          <div className="space-y-3">
                            {posVendaOps.map((op, i) =>
                              renderOperatorRowItem(op, config.accent, config.color, `pv-${i}`)
                            )}
                          </div>
                        ) : (
                          <div className="text-center py-3 text-muted-foreground text-[11px] italic">
                            Sem operadores em Pós Venda
                          </div>
                        )}
                      </div>

                      {/* ── SUB-TIME 2: SUPORTE TÉCNICO ── */}
                      <div className="rounded-xl bg-card/70 dark:bg-card/40 border border-sky-200/80 dark:border-sky-800/40 p-2.5 space-y-2.5 shadow-2xs">
                        <div className="flex items-center justify-between pb-1.5 border-b border-sky-200/50 dark:border-sky-800/30">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Wrench
                              size={12}
                              className="text-sky-600 dark:text-sky-400 shrink-0"
                            />
                            <span className="text-[11px] font-extrabold text-foreground truncate">
                              Suporte Técnico
                            </span>
                          </div>
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300 shrink-0">
                            {suporteLeadsCount} lead{suporteLeadsCount !== 1 ? "s" : ""}
                          </span>
                        </div>

                        {suporteTecnicoOps.length > 0 ? (
                          <div className="space-y-3">
                            {suporteTecnicoOps.map((op, i) =>
                              renderOperatorRowItem(
                                op,
                                "#0284c7",
                                "from-sky-500 to-blue-600",
                                `st-${i}`
                              )
                            )}
                          </div>
                        ) : (
                          <div className="text-center py-3 text-muted-foreground text-[11px] italic">
                            Sem operadores em Suporte Técnico
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={key}
                className={`rounded-2xl border transition-all duration-200 p-3.5 flex flex-col justify-between ${
                  config.bgLight
                } ${config.bgDark} ${config.borderLight} ${config.borderDark} hover:shadow-md`}
              >
                <div>
                  {/* Cabeçalho da Coluna do Setor com Ícone Vetorial */}
                  <div className="flex items-center justify-between mb-3 pb-2 border-b border-border/60">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {(() => {
                        const SectorIcon = SECTOR_ICONS[key] || Target;
                        return (
                          <SectorIcon
                            size={14}
                            className={`shrink-0 ${config.badgeText.split(" ")[0]}`}
                          />
                        );
                      })()}
                      <span className="text-xs font-extrabold text-foreground truncate">
                        {config.label}
                      </span>
                    </div>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${config.badgeBg} ${config.badgeText}`}
                    >
                      {totalSectorLeads} lead{totalSectorLeads !== 1 ? "s" : ""}
                    </span>
                  </div>

                  {/* Lista de Operadores do Setor */}
                  <div className="space-y-3.5 overflow-y-auto max-h-[460px] pr-0.5 scrollbar-thin">
                    {ops.length > 0 ? (
                      ops.map((op, i) =>
                        renderOperatorRowItem(op, config.accent, config.color, i)
                      )
                    ) : (
                      <div className="text-center py-6 text-muted-foreground text-xs italic">
                        Sem operadores
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── 2. HEADER EXECUTIVO (VISÃO GERAL DO FAGNER / VALENTINA) ──────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-card border border-border p-4.5 rounded-2xl shadow-soft">
        <div>
          <h2 className="text-base sm:text-lg font-extrabold text-foreground flex items-center gap-2">
            Visão Geral {persona.gender === "female" ? "da" : "do"} {persona.name}
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Métricas reais de triagem, conversão e rodízio equilibrado
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap justify-end">
          <button
            onClick={() => setShowInstrutiva(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground border border-border transition-all cursor-pointer shadow-xs"
          >
            <HelpCircle size={13} className="text-primary" />
            Instrutiva
          </button>

          <button
            onClick={() => setShowStatusModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground border border-border transition-all cursor-pointer shadow-xs"
          >
            <SlidersHorizontal size={13} />
            Equipe
          </button>

          {/* Seletor de Período Geral */}
          <div className="flex bg-muted/60 rounded-xl p-0.5 border border-border">
            {[
              { v: "3650", l: "Tudo" },
              { v: "30", l: "30d" },
              { v: "90", l: "90d" },
              { v: "7", l: "7d" },
              { v: "14", l: "14d" },
            ].map((o) => (
              <button
                key={o.v}
                onClick={() => setPeriod(o.v)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  period === o.v
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {o.l}
              </button>
            ))}
          </div>

          <SystemTooltip content="Atualizar dados ao vivo">
            <button
              onClick={() => fetchDashboard(false)}
              className="p-2 rounded-xl bg-card border border-border text-muted-foreground hover:text-foreground transition-all shadow-xs cursor-pointer"
            >
              <RefreshCw size={13} className={isLoading ? "animate-spin text-primary" : ""} />
            </button>
          </SystemTooltip>
        </div>
      </div>

      {isLoading && !stats && operators.length === 0 ? (
        <AnalyticsDashboardSkeleton kpiCount={5} />
      ) : (
        <>
      {/* ── 3. GRID DE 5 KPIS SUPERIORES ──────────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
        <KpiCard
          title="Leads Capturados"
          icon={Users}
          value={(stats?.totalLeads ?? 0).toLocaleString("pt-BR")}
          sub={days >= 365 ? "todos os meses" : `últimos ${days} dias`}
          accent="#f43f5e"
        />

        <KpiCard
          title="Taxa de Triagem"
          icon={CheckCircle2}
          value={`${stats?.triageRate ?? 0}%`}
          sub={`${(stats?.triageDone ?? 0).toLocaleString("pt-BR")} triados`}
          accent="#10b981"
        />

        <KpiCard
          title="Deals no CRM"
          icon={BarChart3}
          value={(stats?.syncedToCrm ?? 0).toLocaleString("pt-BR")}
          sub={
            stats && stats.totalLeads > 0
              ? `${Math.min(100, Math.round((stats.syncedToCrm / stats.totalLeads) * 100))}% de conversão`
              : "0% de conversão"
          }
          accent="#3b82f6"
          onClick={() => setShowCrmDeals(true)}
        />

        <KpiCard
          title="Score Médio LMS"
          icon={TrendingUp}
          value={`P${stats?.avgScore ?? "0.0"}`}
          sub="qualificação LMS"
          accent="#8b5cf6"
        />

        <KpiCard
          title="Sessões Ativas"
          icon={MessageCircle}
          value={stats?.activeSessions ?? 0}
          sub="em andamento agora"
          accent="#06b6d4"
        />
      </div>

      {/* ── 4. GRÁFICOS (LEADS POR DIA & FUNIL) ───────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* Gráfico 1: Leads por Dia */}
        <div className="lg:col-span-3 bg-card rounded-2xl border border-border p-5 shadow-soft flex flex-col justify-between">
          <div className="mb-2">
            <h3 className="text-sm font-extrabold text-foreground">Leads por Dia</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Capturados {persona.gender === "female" ? "pela" : "pelo"} {persona.name}{" "}
              {days >= 365 ? "(todos os meses)" : `(últimos ${days} dias)`}
            </p>
          </div>

          {byDay.length > 0 ? (
            <DailyBarChart data={byDay} accent="#f43f5e" />
          ) : (
            <div className="flex items-center justify-center h-44 text-muted-foreground text-xs italic">
              Nenhum lead registrado no período
            </div>
          )}
        </div>

        {/* Gráfico 2: Distribuição por Funil */}
        <div className="lg:col-span-2 bg-card rounded-2xl border border-border p-5 shadow-soft flex flex-col justify-between">
          <div className="mb-2">
            <h3 className="text-sm font-extrabold text-foreground">Distribuição por Funil</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Proporção de leads por tipo de atendimento
            </p>
          </div>

          <FunnelDonutChart data={byFunnel} />
        </div>
      </div>
        </>
      )}

      {/* ── MODAIS DE SUPORTE ─────────────────────────────────────────────────── */}
      {showCrmDeals && (
        <CrmDealsModal
          deals={deals}
          loading={isLoading}
          onClose={() => setShowCrmDeals(false)}
          period={period}
          onOpenDeal={handleOpenDeal}
        />
      )}

      {showInstrutiva && (
        <InstrutivaModal
          onClose={() => setShowInstrutiva(false)}
          strictSdrOnly={persona.triagePolicy === "industrial"}
        />
      )}

      {showStatusModal && (
        <OperatorStatusModal
          operators={operators}
          onUpdateOperatorState={handleUpdateOperatorState}
          onResetCounters={handleResetCounters}
          isResetting={isResetting}
          onClose={() => setShowStatusModal(false)}
        />
      )}
    </div>
  );
}
