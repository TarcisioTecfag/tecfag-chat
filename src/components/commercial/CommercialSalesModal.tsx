import { useCallback, useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  ExternalLink,
  History,
  Layers,
  Loader2,
  Mail,
  MapPin,
  MessageSquare,
  Package,
  Phone,
  RefreshCw,
  Search,
  Tag,
  Trophy,
  User,
  X,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SystemTooltip } from "@/components/ui/tooltip";
import { AppNavLink, MotionAppNavLink } from "@/components/ui/AppNavLink";
import { buildAppRoutePath, buildChatRoutePath, buildDealRoutePath } from "@/lib/app-routes";
import { cn } from "@/lib/utils";
import {
  MONTH_SHORT_PT,
  formatDayDateBr,
  formatDocumentBr,
  formatMonthLabelPt,
  formatShortMonthLabelPt,
  getPreviousMonthKey,
  groupSalesByDateHierarchy,
  stepMonthKey,
  type CommercialConsultantSalesResponse,
  type CommercialSaleItem,
} from "@/lib/commercial/sales-types";

function formatBRL(val: number | string | null | undefined): string {
  const num = typeof val === "string" ? parseFloat(val) : Number(val || 0);
  if (Number.isNaN(num)) return "R$ 0,00";
  return num.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatIsoDayBr(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function buildSaleChatHref(sale: CommercialSaleItem): string {
  if (sale.conversationId) return buildChatRoutePath(sale.conversationId);
  if (sale.contactId) return buildChatRoutePath(`contact:${sale.contactId}`);
  return buildDealRoutePath(sale.id, { from: "crm" });
}

export interface CommercialSalesModalProps {
  isOpen: boolean;
  onClose: () => void;
  operatorId?: string;
  initialMonth?: string;
  consultantName?: string;
  isManagementPreview?: boolean;
  startingChatKey?: string | null;
  onOpenDeal: (dealId: string) => void;
  onOpenChat: (item: {
    id: string;
    dealId: string;
    conversationId?: string | null;
    contactId?: string | null;
  }) => Promise<void> | void;
  onOpenCompany: (accountId?: string | null) => void;
}

export function CommercialSalesModal({
  isOpen,
  onClose,
  operatorId,
  initialMonth,
  consultantName,
  isManagementPreview = false,
  startingChatKey = null,
  onOpenDeal,
  onOpenChat,
  onOpenCompany,
}: CommercialSalesModalProps) {
  const fallbackCurrentMonth = useMemo(() => {
    if (initialMonth && /^\d{4}-\d{2}$/.test(initialMonth)) return initialMonth;
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  }, [initialMonth]);

  const [selectedPeriod, setSelectedPeriod] = useState<string>(fallbackCurrentMonth);
  const [data, setData] = useState<CommercialConsultantSalesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sortDirection, setSortDirection] = useState<"desc" | "asc">("desc");
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState<number>(
    () => Number(fallbackCurrentMonth.slice(0, 4)) || new Date().getFullYear(),
  );

  // Reinicia para o mês atual ao reabrir o modal
  useEffect(() => {
    if (isOpen) {
      setSelectedPeriod(fallbackCurrentMonth);
      setPickerYear(Number(fallbackCurrentMonth.slice(0, 4)) || new Date().getFullYear());
      setSearch("");
      setMonthPickerOpen(false);
    }
  }, [isOpen, fallbackCurrentMonth]);

  // Fechar com tecla ESC
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !monthPickerOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, monthPickerOpen, onClose]);

  const fetchSales = useCallback(
    async (period: string, signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (period) params.set("month", period);
        if (operatorId) params.set("operatorId", operatorId);
        const res = await fetch(`/api/commercial/sales?${params.toString()}`, {
          credentials: "same-origin",
          signal,
        });
        if (!res.ok) {
          const errPayload = await res.json().catch(() => ({}));
          throw new Error(
            errPayload.error ||
              (res.status === 403
                ? "Você não tem permissão para consultar estas vendas."
                : "Não foi possível carregar as vendas realizadas."),
          );
        }
        const payload = (await res.json()) as CommercialConsultantSalesResponse;
        if (!signal?.aborted) {
          setData(payload);
        }
      } catch (cause) {
        if (!signal?.aborted) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Não foi possível carregar as vendas realizadas.",
          );
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [operatorId],
  );

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    void fetchSales(selectedPeriod, controller.signal);
    return () => controller.abort();
  }, [isOpen, selectedPeriod, fetchSales]);

  const currentMonth = data?.currentMonth || fallbackCurrentMonth;
  const previousMonth = data?.previousMonth || getPreviousMonthKey(currentMonth);
  const currentYear = Number(currentMonth.slice(0, 4));
  const isAllMode = selectedPeriod === "all";
  const canStepNext = !isAllMode && selectedPeriod < currentMonth;

  const availableMonthsMap = useMemo(() => {
    const map = new Map<string, { count: number; totalValue: number }>();
    for (const item of data?.availableMonths || []) {
      map.set(item.month, { count: item.count, totalValue: item.totalValue });
    }
    return map;
  }, [data?.availableMonths]);

  const latestMonthWithSales = useMemo(() => {
    const list = data?.availableMonths || [];
    return list.find((m) => m.month !== selectedPeriod && m.count > 0) || null;
  }, [data?.availableMonths, selectedPeriod]);

  const handleStepMonth = (delta: number) => {
    if (isAllMode) {
      const target = delta < 0 ? previousMonth : currentMonth;
      setSelectedPeriod(target);
      setPickerYear(Number(target.slice(0, 4)));
      return;
    }
    const next = stepMonthKey(selectedPeriod, delta);
    if (delta > 0 && next > currentMonth) return;
    setSelectedPeriod(next);
    setPickerYear(Number(next.slice(0, 4)));
  };

  const handleSelectMonthFromGrid = (monthIndex: number) => {
    const next = `${pickerYear}-${String(monthIndex + 1).padStart(2, "0")}`;
    if (next > currentMonth) return;
    setSelectedPeriod(next);
    setMonthPickerOpen(false);
  };

  const handleSelectPeriod = (period: string) => {
    setSelectedPeriod(period);
    if (period !== "all" && /^\d{4}-\d{2}$/.test(period)) {
      setPickerYear(Number(period.slice(0, 4)));
    }
    setMonthPickerOpen(false);
  };

  const filteredSales = useMemo(() => {
    const items = data?.sales || [];
    const q = search.trim().toLowerCase();
    if (!q) return items;
    const qDigits = q.replace(/\D/g, "");
    return items.filter((sale) => {
      if (sale.title.toLowerCase().includes(q)) return true;
      if (sale.accountName?.toLowerCase().includes(q)) return true;
      if (sale.accountLegalName?.toLowerCase().includes(q)) return true;
      if (sale.accountDocument && sale.accountDocument.toLowerCase().includes(q)) return true;
      if (
        qDigits.length >= 3 &&
        sale.accountDocument &&
        sale.accountDocument.replace(/\D/g, "").includes(qDigits)
      ) {
        return true;
      }
      if (sale.contactName?.toLowerCase().includes(q)) return true;
      if (sale.contactPhone && sale.contactPhone.toLowerCase().includes(q)) return true;
      if (
        qDigits.length >= 3 &&
        sale.contactPhone &&
        sale.contactPhone.replace(/\D/g, "").includes(qDigits)
      ) {
        return true;
      }
      if (sale.contactEmail?.toLowerCase().includes(q)) return true;
      if (sale.pipelineName?.toLowerCase().includes(q)) return true;
      if (sale.stageName?.toLowerCase().includes(q)) return true;
      if (sale.source?.toLowerCase().includes(q)) return true;
      if (sale.campaign?.toLowerCase().includes(q)) return true;
      if (sale.accountCity?.toLowerCase().includes(q)) return true;
      if (sale.products.some((p) => p.name.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [data?.sales, search]);

  const groupedHierarchy = useMemo(
    () => groupSalesByDateHierarchy(filteredSales, sortDirection),
    [filteredSales, sortDirection],
  );

  const filteredTotalValue = useMemo(
    () => filteredSales.reduce((acc, s) => acc + Number(s.value || 0), 0),
    [filteredSales],
  );

  const isSearchActive = search.trim().length > 0;
  const activeSalesCount = isSearchActive
    ? filteredSales.length
    : (data?.summary.salesCount ?? filteredSales.length);
  const activeTotalValue = isSearchActive
    ? filteredTotalValue
    : (data?.summary.totalValue ?? filteredTotalValue);
  const activeAverageTicket = activeSalesCount > 0 ? activeTotalValue / activeSalesCount : 0;
  const activeHighestValue = isSearchActive
    ? filteredSales.reduce((max, s) => Math.max(max, Number(s.value || 0)), 0)
    : (data?.summary.highestSaleValue ?? 0);

  const displayPeriodTitle = isAllMode
    ? "Todas as Vendas (Histórico Completo)"
    : formatMonthLabelPt(selectedPeriod);

  const resolvedConsultantName = data?.consultant.name || consultantName || "";

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          data-tour="home.sales-dialog"
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 backdrop-blur-sm p-2.5 sm:p-5 ui-modal-backdrop"
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Vendas realizadas"
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: 0.2 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-[6px] border border-border bg-card shadow-2xl dark:border-zinc-800 dark:bg-zinc-950"
          >
            {/* Cabeçalho do Modal */}
            <div className="flex items-start justify-between gap-3 border-b border-border bg-muted/20 px-4 py-3.5 sm:px-6 sm:py-4 dark:border-zinc-800 dark:bg-zinc-900/40">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold uppercase tracking-[.18em] text-emerald-500">
                  <Trophy size={14} />
                  <span>Vendas Realizadas</span>
                  {isManagementPreview && resolvedConsultantName && (
                    <>
                      <span className="text-muted-foreground">·</span>
                      <span className="text-foreground dark:text-zinc-200">
                        {resolvedConsultantName}
                      </span>
                    </>
                  )}
                </div>
                <h3 className="mt-1 font-mono text-lg sm:text-xl font-bold text-foreground dark:text-zinc-50 truncate">
                  {displayPeriodTitle}
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Lista cronológica completa das suas vendas fechadas com valores, contato, empresa
                  e acesso rápido ao card no CRM.
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <SystemTooltip content="Atualizar lista de vendas">
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.08 }}
                    whileTap={{ scale: 0.92 }}
                    onClick={() => void fetchSales(selectedPeriod)}
                    disabled={loading}
                    aria-label="Atualizar vendas"
                    className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-[4px] border border-border bg-card text-muted-foreground hover:border-emerald-500/50 hover:text-foreground dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-50 cursor-pointer transition-colors"
                  >
                    <RefreshCw
                      size={14}
                      className={loading ? "animate-spin text-emerald-500" : ""}
                    />
                  </motion.button>
                </SystemTooltip>

                <SystemTooltip content="Fechar">
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.08, rotate: 90 }}
                    whileTap={{ scale: 0.92 }}
                    onClick={onClose}
                    aria-label="Fechar vendas"
                    className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-[4px] border border-border bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-50 cursor-pointer transition-colors"
                  >
                    <X size={16} />
                  </motion.button>
                </SystemTooltip>
              </div>
            </div>

            {/* Barra de Navegação Temporal (Mês Atual / Anterior / Qualquer Mês Anterior / Todos os Meses) */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-card px-4 py-3 sm:px-6 dark:border-zinc-800">
              {/* Stepper + Popover Customizado de Mês/Ano */}
              <div className="flex items-center rounded-[4px] border border-border/80 bg-muted/20 dark:border-zinc-800 dark:bg-zinc-900/60 shadow-xs">
                <SystemTooltip content="Voltar para o mês anterior">
                  <button
                    type="button"
                    onClick={() => handleStepMonth(-1)}
                    aria-label="Voltar para o mês anterior"
                    className="flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-l-[4px] text-muted-foreground hover:bg-muted/60 hover:text-foreground dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                  >
                    <ChevronLeft size={16} />
                  </button>
                </SystemTooltip>

                <Popover open={monthPickerOpen} onOpenChange={setMonthPickerOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="flex min-h-9 sm:min-h-8 items-center gap-2 border-x border-border/70 px-3 py-1 text-xs font-mono font-bold text-foreground hover:text-emerald-500 dark:border-zinc-800 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <CalendarDays size={14} className="text-emerald-500 shrink-0" />
                      <span>{formatMonthLabelPt(selectedPeriod)}</span>
                      <ChevronDown size={14} className="text-muted-foreground shrink-0" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    sideOffset={6}
                    collisionPadding={12}
                    className="w-72 sm:w-80 p-3 bg-card dark:bg-zinc-950 border border-border dark:border-zinc-800 rounded-[4px] shadow-2xl font-mono z-[180]"
                  >
                    {/* Seletor de Ano */}
                    <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-border/80 dark:border-zinc-800">
                      <SystemTooltip content="Ano anterior">
                        <button
                          type="button"
                          onClick={() => setPickerYear((y) => y - 1)}
                          aria-label="Ano anterior"
                          className="p-1 rounded-[2px] hover:bg-muted dark:hover:bg-zinc-800 text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          <ChevronLeft size={15} />
                        </button>
                      </SystemTooltip>
                      <span className="text-xs font-bold text-foreground dark:text-zinc-100">
                        {pickerYear}
                      </span>
                      <SystemTooltip content="Próximo ano">
                        <button
                          type="button"
                          onClick={() => setPickerYear((y) => Math.min(currentYear, y + 1))}
                          disabled={pickerYear >= currentYear}
                          aria-label="Próximo ano"
                          className="p-1 rounded-[2px] hover:bg-muted dark:hover:bg-zinc-800 text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ChevronRight size={15} />
                        </button>
                      </SystemTooltip>
                    </div>

                    {/* Grade 3x4 dos Meses do Ano */}
                    <div className="grid grid-cols-3 gap-1.5">
                      {MONTH_SHORT_PT.map((mName, idx) => {
                        const key = `${pickerYear}-${String(idx + 1).padStart(2, "0")}`;
                        const isFuture = key > currentMonth;
                        const isSelected = selectedPeriod === key;
                        const monthStats = availableMonthsMap.get(key);
                        const hasSales = Boolean(monthStats && monthStats.count > 0);
                        return (
                          <button
                            key={mName}
                            type="button"
                            disabled={isFuture}
                            onClick={() => handleSelectMonthFromGrid(idx)}
                            className={cn(
                              "relative flex items-center justify-center gap-1 py-1.5 px-1 rounded-[3px] text-xs font-mono font-bold transition-all border",
                              isFuture
                                ? "opacity-30 cursor-not-allowed border-transparent text-muted-foreground"
                                : isSelected
                                  ? "bg-primary text-primary-foreground border-primary shadow-xs cursor-pointer"
                                  : hasSales
                                    ? "border-emerald-500/35 bg-emerald-500/10 text-foreground hover:border-emerald-500 hover:bg-emerald-500/20 cursor-pointer dark:text-zinc-100"
                                    : "border-transparent hover:bg-muted dark:hover:bg-zinc-800 text-foreground dark:text-zinc-300 cursor-pointer",
                            )}
                          >
                            <span>{mName}</span>
                            {hasSales && monthStats && (
                              <span
                                className={cn(
                                  "rounded-[2px] px-1 text-[9px] leading-tight font-bold",
                                  isSelected
                                    ? "bg-white/20 text-white"
                                    : "bg-emerald-500/20 text-emerald-600 dark:text-emerald-400",
                                )}
                              >
                                {monthStats.count}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {/* Lista rápida dos meses anteriores com vendas registradas */}
                    {data && data.availableMonths.length > 0 && (
                      <div className="mt-3 pt-2.5 border-t border-border/80 dark:border-zinc-800">
                        <div className="mb-1.5 flex items-center justify-between text-[9px] font-bold uppercase tracking-[.14em] text-muted-foreground">
                          <span>Meses com vendas ({data.availableMonths.length})</span>
                          <span>Total</span>
                        </div>
                        <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
                          {data.availableMonths.map((m) => {
                            const active = selectedPeriod === m.month;
                            return (
                              <button
                                key={m.month}
                                type="button"
                                onClick={() => handleSelectPeriod(m.month)}
                                className={cn(
                                  "flex w-full items-center justify-between gap-2 rounded-[3px] border px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer",
                                  active
                                    ? "border-primary bg-primary/15 text-foreground"
                                    : "border-border/60 bg-muted/20 hover:border-emerald-500/50 hover:bg-muted/50 text-foreground dark:border-zinc-800 dark:bg-zinc-900/50",
                                )}
                              >
                                <div className="min-w-0">
                                  <div className="font-bold truncate">
                                    {formatMonthLabelPt(m.month)}
                                  </div>
                                  <div className="text-[10px] text-muted-foreground">
                                    {m.count} {m.count === 1 ? "venda" : "vendas"}
                                  </div>
                                </div>
                                <span className="shrink-0 font-bold text-emerald-500 dark:text-emerald-400">
                                  {formatBRL(m.totalValue)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Rodapé rápido do Popover */}
                    <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/80 pt-2 dark:border-zinc-800">
                      <button
                        type="button"
                        onClick={() => handleSelectPeriod(currentMonth)}
                        className="text-[10px] font-bold uppercase tracking-wider text-primary hover:underline cursor-pointer"
                      >
                        Mês atual
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectPeriod("all")}
                        className="text-[10px] font-bold uppercase tracking-wider text-emerald-500 hover:underline cursor-pointer"
                      >
                        Todos os meses
                      </button>
                    </div>
                  </PopoverContent>
                </Popover>

                <SystemTooltip
                  content={
                    canStepNext ? "Avançar para o próximo mês" : "Já está no mês mais recente"
                  }
                >
                  <button
                    type="button"
                    onClick={() => handleStepMonth(1)}
                    disabled={!canStepNext}
                    aria-label="Avançar para o próximo mês"
                    className="flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-r-[4px] text-muted-foreground hover:bg-muted/60 hover:text-foreground dark:hover:bg-zinc-800 disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <ChevronRight size={16} />
                  </button>
                </SystemTooltip>
              </div>

              {/* Atalhos rápidos: Mês atual, Mês anterior, Todos os meses */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSelectPeriod(currentMonth)}
                  className={cn(
                    "inline-flex min-h-8 items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer",
                    selectedPeriod === currentMonth
                      ? "border-primary bg-primary text-primary-foreground shadow-xs"
                      : "border-border bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground dark:border-zinc-800 dark:bg-zinc-900",
                  )}
                >
                  Mês atual
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectPeriod(previousMonth)}
                  className={cn(
                    "inline-flex min-h-8 items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer",
                    selectedPeriod === previousMonth
                      ? "border-primary bg-primary text-primary-foreground shadow-xs"
                      : "border-border bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground dark:border-zinc-800 dark:bg-zinc-900",
                  )}
                >
                  <span>Mês anterior</span>
                  <span
                    className={cn(
                      "font-mono text-[10px]",
                      selectedPeriod === previousMonth
                        ? "text-primary-foreground/85"
                        : "text-muted-foreground",
                    )}
                  >
                    ({formatShortMonthLabelPt(previousMonth)})
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectPeriod("all")}
                  className={cn(
                    "inline-flex min-h-8 items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer",
                    isAllMode
                      ? "border-emerald-600 bg-emerald-600 text-white shadow-xs"
                      : "border-border bg-card text-muted-foreground hover:border-emerald-500/50 hover:text-foreground dark:border-zinc-800 dark:bg-zinc-900",
                  )}
                >
                  <History size={12} />
                  <span>Todos os meses</span>
                  {data && data.summary.allTimeSalesCount > 0 && (
                    <span
                      className={cn(
                        "rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] leading-none",
                        isAllMode ? "bg-white/20 text-white" : "bg-emerald-500/15 text-emerald-500",
                      )}
                    >
                      {data.summary.allTimeSalesCount}
                    </span>
                  )}
                </button>
              </div>
            </div>

            {/* Faixa de Indicadores Consolidados do Período */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 border-b border-border bg-muted/10 px-4 py-3 sm:px-6 dark:border-zinc-800">
              <div className="rounded-[4px] border border-border/80 bg-card px-3 py-2 dark:border-zinc-800/80 dark:bg-zinc-900/60">
                <div className="text-[9px] font-bold uppercase tracking-[.14em] text-muted-foreground">
                  {isSearchActive ? "Total Filtrado" : "Total Vendido"}
                </div>
                <div className="mt-0.5 font-mono text-sm sm:text-base font-bold text-emerald-500 dark:text-emerald-400 truncate">
                  {formatBRL(activeTotalValue)}
                </div>
                {isSearchActive && data && (
                  <div className="text-[10px] font-mono text-muted-foreground truncate">
                    de {formatBRL(data.summary.totalValue)} no período
                  </div>
                )}
              </div>

              <div className="rounded-[4px] border border-border/80 bg-card px-3 py-2 dark:border-zinc-800/80 dark:bg-zinc-900/60">
                <div className="text-[9px] font-bold uppercase tracking-[.14em] text-muted-foreground">
                  Vendas Fechadas
                </div>
                <div className="mt-0.5 flex items-baseline gap-1.5">
                  <span className="font-mono text-base sm:text-lg font-bold text-foreground">
                    {String(activeSalesCount).padStart(2, "0")}
                  </span>
                  {data && activeSalesCount > 0 && (
                    <span className="text-[10px] font-mono text-muted-foreground truncate">
                      {isAllMode
                        ? `em ${data.summary.activeMonthsCount} mês(es)`
                        : `em ${groupedHierarchy.reduce((acc, m) => acc + m.days.length, 0)} dia(s)`}
                    </span>
                  )}
                </div>
              </div>

              <div className="rounded-[4px] border border-border/80 bg-card px-3 py-2 dark:border-zinc-800/80 dark:bg-zinc-900/60">
                <div className="text-[9px] font-bold uppercase tracking-[.14em] text-muted-foreground">
                  Ticket Médio
                </div>
                <div className="mt-0.5 font-mono text-sm sm:text-base font-bold text-foreground truncate">
                  {formatBRL(activeAverageTicket)}
                </div>
                {activeSalesCount > 1 && activeHighestValue > 0 && (
                  <div className="text-[10px] font-mono text-muted-foreground truncate">
                    Maior: {formatBRL(activeHighestValue)}
                  </div>
                )}
              </div>

              <div className="rounded-[4px] border border-border/80 bg-card px-3 py-2 dark:border-zinc-800/80 dark:bg-zinc-900/60">
                {!isAllMode ? (
                  <>
                    <div className="text-[9px] font-bold uppercase tracking-[.14em] text-muted-foreground">
                      Meta do Mês
                    </div>
                    <div className="mt-0.5 flex items-baseline justify-between gap-1.5">
                      <span className="font-mono text-sm sm:text-base font-bold text-foreground truncate">
                        {data?.summary.goalConfigured
                          ? formatBRL(data.summary.goalTargetValue)
                          : "Sem meta"}
                      </span>
                      {data?.summary.goalConfigured && data.summary.goalTargetValue > 0 && (
                        <span
                          className={cn(
                            "shrink-0 rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] font-bold",
                            data.summary.goalAttainmentPercent >= 100
                              ? "bg-emerald-500/15 text-emerald-500"
                              : "bg-primary/15 text-primary",
                          )}
                        >
                          {data.summary.goalAttainmentPercent.toFixed(1)}%
                        </span>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-[9px] font-bold uppercase tracking-[.14em] text-muted-foreground">
                      Histórico Coberto
                    </div>
                    <div className="mt-0.5 font-mono text-xs sm:text-sm font-bold text-foreground truncate">
                      {data?.summary.earliestMonth
                        ? `${formatShortMonthLabelPt(data.summary.earliestMonth)} → ${formatShortMonthLabelPt(currentMonth)}`
                        : "Sem vendas"}
                    </div>
                    <div className="text-[10px] font-mono text-muted-foreground">
                      {data?.availableMonths.length || 0} mês(es) com venda
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Barra de Busca e Ordenação Cronológica */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-muted/15 px-4 py-2.5 sm:px-6 dark:border-zinc-800">
              <div className="relative min-w-[220px] flex-1 sm:max-w-md">
                <Search
                  size={13}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar por card, empresa, CNPJ, contato, telefone ou produto..."
                  className="w-full rounded-[4px] border border-border bg-card py-1.5 pl-8 pr-8 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none dark:border-zinc-800 dark:bg-zinc-900"
                />
                {search && (
                  <SystemTooltip content="Limpar busca">
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      aria-label="Limpar busca"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  </SystemTooltip>
                )}
              </div>

              {/* Controle de Hierarquia Cronológica */}
              <div className="flex items-center gap-1.5">
                <span className="hidden sm:inline text-[10px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
                  Ordem:
                </span>
                <div className="inline-flex rounded-[4px] border border-border bg-card p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
                  <button
                    type="button"
                    onClick={() => setSortDirection("desc")}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-[3px] px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer",
                      sortDirection === "desc"
                        ? "bg-primary text-primary-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <ArrowDownWideNarrow size={12} />
                    <span>Mais recentes</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortDirection("asc")}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-[3px] px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer",
                      sortDirection === "asc"
                        ? "bg-primary text-primary-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <ArrowUpNarrowWide size={12} />
                    <span>Mais antigas</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Corpo Rolável: Lista Hierárquica por Data */}
            <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 space-y-5">
              {loading && !data ? (
                <div className="space-y-3">
                  {[1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="animate-pulse rounded-[4px] border border-border/80 bg-muted/20 p-4 dark:border-zinc-800 dark:bg-zinc-900/40"
                    >
                      <div className="flex items-center justify-between">
                        <div className="h-4 w-48 rounded bg-muted dark:bg-zinc-800" />
                        <div className="h-5 w-28 rounded bg-muted dark:bg-zinc-800" />
                      </div>
                      <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div className="h-12 rounded bg-muted/70 dark:bg-zinc-800/70" />
                        <div className="h-12 rounded bg-muted/70 dark:bg-zinc-800/70" />
                        <div className="h-12 rounded bg-muted/70 dark:bg-zinc-800/70" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : error ? (
                <div className="flex flex-col items-center justify-center rounded-[4px] border border-red-300/60 bg-red-50/40 px-6 py-10 text-center dark:border-red-900/60 dark:bg-red-950/20">
                  <p className="font-mono text-sm font-bold text-red-600 dark:text-red-400">
                    {error}
                  </p>
                  <button
                    type="button"
                    onClick={() => void fetchSales(selectedPeriod)}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-[4px] bg-primary px-3.5 py-2 text-xs font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                  >
                    <RefreshCw size={13} />
                    Tentar novamente
                  </button>
                </div>
              ) : groupedHierarchy.length > 0 ? (
                <div className={cn("space-y-5 transition-opacity", loading ? "opacity-60" : "")}>
                  {groupedHierarchy.map((monthGroup) => (
                    <section key={monthGroup.month} className="space-y-3.5">
                      {/* Cabeçalho de Mês (exibido em modo "Todos os meses") */}
                      {isAllMode && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 dark:border-emerald-800/60 dark:bg-emerald-950/30">
                          <div className="flex items-center gap-2">
                            <CalendarDays size={14} className="text-emerald-500 shrink-0" />
                            <span className="font-mono text-xs sm:text-sm font-bold uppercase tracking-wide text-foreground dark:text-zinc-100">
                              {monthGroup.label}
                            </span>
                            <span className="rounded-[2px] border border-emerald-500/30 bg-card/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-600 dark:bg-zinc-900 dark:text-emerald-400">
                              {monthGroup.count} {monthGroup.count === 1 ? "venda" : "vendas"}
                            </span>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="font-mono text-xs sm:text-sm font-bold text-emerald-600 dark:text-emerald-400">
                              {formatBRL(monthGroup.totalValue)}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleSelectPeriod(monthGroup.month)}
                              className="rounded-[3px] border border-border bg-card px-2 py-0.5 text-[10px] font-bold text-foreground hover:border-primary/50 hover:text-primary dark:border-zinc-700 dark:bg-zinc-900 cursor-pointer transition-colors"
                            >
                              Ver só este mês
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Grupos por Dia (Hierarquia Temporal Dia -> Hora) */}
                      {monthGroup.days.map((dayGroup) => (
                        <div key={dayGroup.day} className="space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-1.5 dark:border-zinc-800/80">
                            <div className="flex items-center gap-2">
                              <span className="size-2 rounded-full bg-emerald-500 shrink-0" />
                              <span className="font-mono text-xs font-bold text-foreground dark:text-zinc-100">
                                {dayGroup.shortDate}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                · {dayGroup.weekday}
                              </span>
                              <span className="rounded-[2px] border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] font-bold text-muted-foreground dark:border-zinc-800 dark:bg-zinc-900">
                                {dayGroup.count} {dayGroup.count === 1 ? "venda" : "vendas"}
                              </span>
                            </div>
                            <div className="font-mono text-xs font-bold text-emerald-500 dark:text-emerald-400">
                              {formatBRL(dayGroup.totalValue)}
                            </div>
                          </div>

                          <div className="space-y-2.5">
                            {dayGroup.sales.map((sale) => {
                              const formattedDoc = formatDocumentBr(sale.accountDocument);
                              const createdDayBr = formatIsoDayBr(sale.createdAt);
                              const locationText = [sale.accountCity, sale.accountState]
                                .filter(Boolean)
                                .join(" / ");
                              const chatHref = buildSaleChatHref(sale);
                              const dealHref = buildDealRoutePath(sale.id, { from: "crm" });

                              return (
                                <motion.article
                                  key={sale.id}
                                  whileHover={{ y: -1 }}
                                  transition={{ duration: 0.15 }}
                                  className="rounded-[4px] border border-border/80 border-l-4 border-l-emerald-500 bg-muted/20 p-3.5 sm:p-4 hover:border-emerald-500/60 transition-colors shadow-xs dark:border-zinc-800 dark:border-l-emerald-500 dark:bg-zinc-900/50"
                                >
                                  {/* Linha 1: Selo Venda, Data/Hora exata, Funil/Etapa e Valor */}
                                  <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="inline-flex items-center gap-1 rounded-[2px] border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                                        <CheckCircle2 size={11} />
                                        {sale.status === "won" ? "Venda Ganha" : "Fechamento"}
                                      </span>

                                      <span className="inline-flex items-center gap-1 rounded-[2px] border border-border bg-card px-2 py-0.5 font-mono text-[10px] font-bold text-foreground dark:border-zinc-700 dark:bg-zinc-900">
                                        <Clock3 size={10} className="text-emerald-500" />
                                        {formatDayDateBr(sale.closedDay)} · {sale.closedTime}
                                      </span>

                                      {sale.cycleDays !== null && (
                                        <span className="inline-flex items-center gap-1 rounded-[2px] border border-border bg-card px-2 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground dark:border-zinc-800 dark:bg-zinc-900">
                                          Ciclo: {sale.cycleDays}d
                                        </span>
                                      )}

                                      {sale.source && (
                                        <span className="inline-flex items-center gap-1 rounded-[2px] border border-border bg-card px-2 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground dark:border-zinc-800 dark:bg-zinc-900">
                                          <Tag size={9} />
                                          {sale.source}
                                        </span>
                                      )}
                                    </div>

                                    <div className="text-right shrink-0">
                                      <div
                                        className={cn(
                                          "font-mono text-base sm:text-lg font-bold tracking-tight",
                                          sale.value > 0
                                            ? "text-emerald-500 dark:text-emerald-400"
                                            : "text-muted-foreground",
                                        )}
                                      >
                                        {formatBRL(sale.value)}
                                      </div>
                                    </div>
                                  </div>

                                  {/* Linha 2: Título do Card + Produtos vinculados */}
                                  <div className="mt-2.5">
                                    <div className="flex flex-wrap items-baseline gap-2">
                                      <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
                                        Card:
                                      </span>
                                      <AppNavLink
                                        href={dealHref}
                                        onNavigate={() => {
                                          onClose();
                                          onOpenDeal(sale.id);
                                        }}
                                        className="text-sm sm:text-[15px] font-bold text-foreground hover:text-primary transition-colors dark:text-zinc-100 cursor-pointer"
                                      >
                                        {sale.title}
                                      </AppNavLink>
                                    </div>

                                    {sale.products.length > 0 && (
                                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                        {sale.products.slice(0, 4).map((prod) => (
                                          <span
                                            key={prod.id}
                                            className="inline-flex items-center gap-1 rounded-[3px] border border-border/70 bg-card/80 px-2 py-0.5 text-[10px] font-medium text-foreground dark:border-zinc-800 dark:bg-zinc-950/60"
                                          >
                                            <Package size={10} className="text-primary shrink-0" />
                                            <span className="font-mono font-bold">
                                              {Number.isInteger(prod.quantity)
                                                ? prod.quantity
                                                : prod.quantity.toFixed(1)}
                                              ×
                                            </span>
                                            <span className="truncate max-w-[200px]">
                                              {prod.name}
                                            </span>
                                            {prod.totalPrice > 0 && (
                                              <span className="font-mono text-emerald-500">
                                                ({formatBRL(prod.totalPrice)})
                                              </span>
                                            )}
                                          </span>
                                        ))}
                                        {sale.products.length > 4 && (
                                          <span className="font-mono text-[10px] text-muted-foreground">
                                            +{sale.products.length - 4} item(ns)
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>

                                  {/* Linha 3: Grid estruturado (Card/Funil · Empresa · Contato) */}
                                  <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-[4px] border border-border/60 bg-card/60 p-2.5 text-[11px] dark:border-zinc-800/80 dark:bg-zinc-950/50">
                                    {/* Bloco Card / Funil */}
                                    <div className="min-w-0 space-y-0.5">
                                      <span className="flex items-center gap-1 text-[9px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
                                        <Layers size={10} className="text-primary" />
                                        Card · Funil / Etapa
                                      </span>
                                      <div className="truncate font-semibold text-foreground dark:text-zinc-100">
                                        {sale.pipelineName ? `${sale.pipelineName} › ` : ""}
                                        {sale.stageName || "Fechamento"}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-x-2 text-[10px] text-muted-foreground font-mono">
                                        {createdDayBr && <span>Criado em {createdDayBr}</span>}
                                        {sale.campaign && (
                                          <span className="truncate max-w-[160px]">
                                            · {sale.campaign}
                                          </span>
                                        )}
                                      </div>
                                    </div>

                                    {/* Bloco Empresa */}
                                    <div className="min-w-0 space-y-0.5">
                                      <span className="flex items-center gap-1 text-[9px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
                                        <Building2 size={10} className="text-primary" />
                                        Empresa
                                      </span>
                                      <div className="truncate font-semibold text-foreground dark:text-zinc-100">
                                        {sale.accountName || "Empresa não vinculada"}
                                      </div>
                                      {sale.accountLegalName && (
                                        <div className="truncate text-[10px] text-muted-foreground">
                                          {sale.accountLegalName}
                                        </div>
                                      )}
                                      <div className="flex flex-wrap items-center gap-x-2 text-[10px] text-muted-foreground font-mono">
                                        {formattedDoc && <span>{formattedDoc}</span>}
                                        {locationText && (
                                          <span className="inline-flex items-center gap-0.5 truncate">
                                            <MapPin size={9} />
                                            {locationText}
                                          </span>
                                        )}
                                      </div>
                                    </div>

                                    {/* Bloco Contato */}
                                    <div className="min-w-0 space-y-0.5">
                                      <span className="flex items-center gap-1 text-[9px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
                                        <User size={10} className="text-primary" />
                                        Contato
                                      </span>
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="truncate font-semibold text-foreground dark:text-zinc-100">
                                          {sale.contactName || "Contato não informado"}
                                        </span>
                                        {sale.additionalContactsCount > 0 && (
                                          <span className="shrink-0 rounded-[2px] border border-border bg-muted/60 px-1 py-0.2 font-mono text-[9px] font-bold text-muted-foreground">
                                            +{sale.additionalContactsCount}
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-muted-foreground font-mono">
                                        {sale.contactPhone && (
                                          <span className="inline-flex items-center gap-1">
                                            <Phone size={9} />
                                            {sale.contactPhone}
                                          </span>
                                        )}
                                        {sale.contactEmail && (
                                          <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                                            <Mail size={9} />
                                            {sale.contactEmail}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </div>

                                  {/* Linha 4: Ações Diretas */}
                                  <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-2.5 dark:border-zinc-800/80">
                                    <MotionAppNavLink
                                      href={dealHref}
                                      whileHover={{ scale: 1.03 }}
                                      whileTap={{ scale: 0.96 }}
                                      onNavigate={() => {
                                        onClose();
                                        onOpenDeal(sale.id);
                                      }}
                                      className="inline-flex items-center gap-1.5 rounded-[4px] bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground hover:opacity-95 shadow-xs transition-all cursor-pointer"
                                    >
                                      <ExternalLink size={13} />
                                      Abrir Card no CRM
                                    </MotionAppNavLink>

                                    <MotionAppNavLink
                                      href={chatHref}
                                      whileHover={{ scale: 1.03 }}
                                      whileTap={{ scale: 0.96 }}
                                      disabled={startingChatKey === sale.id}
                                      onNavigate={() => {
                                        onClose();
                                        void onOpenChat({
                                          id: sale.id,
                                          dealId: sale.id,
                                          conversationId: sale.conversationId,
                                          contactId: sale.contactId,
                                        });
                                      }}
                                      className={cn(
                                        "inline-flex items-center gap-1.5 rounded-[4px] border border-border bg-card px-3 py-1.5 text-xs font-bold text-foreground hover:border-primary/50 hover:text-primary transition-all cursor-pointer dark:border-zinc-700 dark:bg-zinc-900",
                                        startingChatKey === sale.id &&
                                          "opacity-50 pointer-events-none",
                                      )}
                                    >
                                      {startingChatKey === sale.id ? (
                                        <Loader2 size={13} className="animate-spin" />
                                      ) : (
                                        <MessageSquare size={13} />
                                      )}
                                      Abrir Chat
                                    </MotionAppNavLink>

                                    <MotionAppNavLink
                                      href={buildAppRoutePath("contacts", { tabId: "companies" })}
                                      whileHover={{ scale: 1.03 }}
                                      whileTap={{ scale: 0.96 }}
                                      onNavigate={() => {
                                        onClose();
                                        onOpenCompany(sale.accountId);
                                      }}
                                      className="inline-flex items-center gap-1.5 rounded-[4px] border border-border bg-card px-3 py-1.5 text-xs font-bold text-foreground hover:border-primary/50 hover:text-primary transition-all cursor-pointer dark:border-zinc-700 dark:bg-zinc-900"
                                    >
                                      <Building2 size={13} />
                                      Abrir Empresa
                                    </MotionAppNavLink>
                                  </div>
                                </motion.article>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </section>
                  ))}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <div className="flex size-12 items-center justify-center rounded-full border border-border bg-muted/40 text-muted-foreground">
                    <Trophy size={22} />
                  </div>
                  <p className="mt-3 font-mono text-sm font-bold text-foreground">
                    {isSearchActive
                      ? "Nenhuma venda encontrada para sua busca"
                      : isAllMode
                        ? "Nenhuma venda registrada no histórico"
                        : `Nenhuma venda registrada em ${formatMonthLabelPt(selectedPeriod)}`}
                  </p>
                  <p className="mt-1 max-w-md text-xs text-muted-foreground">
                    {isSearchActive
                      ? "Tente buscar por outro nome de card, empresa, contato ou limpe o filtro."
                      : "Use os atalhos abaixo ou o seletor de mês acima para consultar vendas de meses anteriores."}
                  </p>

                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    {isSearchActive ? (
                      <button
                        type="button"
                        onClick={() => setSearch("")}
                        className="inline-flex items-center gap-1.5 rounded-[4px] bg-primary px-3.5 py-2 text-xs font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                      >
                        <X size={13} />
                        Limpar busca
                      </button>
                    ) : (
                      <>
                        {!isAllMode && (
                          <button
                            type="button"
                            onClick={() => handleStepMonth(-1)}
                            className="inline-flex items-center gap-1.5 rounded-[4px] border border-border bg-card px-3.5 py-2 text-xs font-bold text-foreground hover:border-primary/50 hover:text-primary dark:border-zinc-700 dark:bg-zinc-900 cursor-pointer transition-colors"
                          >
                            <ChevronLeft size={14} />
                            Ver {formatMonthLabelPt(stepMonthKey(selectedPeriod, -1))}
                          </button>
                        )}

                        {latestMonthWithSales && (
                          <button
                            type="button"
                            onClick={() => handleSelectPeriod(latestMonthWithSales.month)}
                            className="inline-flex items-center gap-1.5 rounded-[4px] bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-500 cursor-pointer transition-colors shadow-xs"
                          >
                            <CalendarDays size={13} />
                            Último mês com vendas (
                            {formatShortMonthLabelPt(latestMonthWithSales.month)} ·{" "}
                            {latestMonthWithSales.count})
                          </button>
                        )}

                        {!isAllMode && data && data.summary.allTimeSalesCount > 0 && (
                          <button
                            type="button"
                            onClick={() => handleSelectPeriod("all")}
                            className="inline-flex items-center gap-1.5 rounded-[4px] border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-bold text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400 cursor-pointer transition-colors"
                          >
                            <History size={13} />
                            Ver todos os meses ({data.summary.allTimeSalesCount})
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Rodapé do Modal */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-4 py-3 sm:px-6 dark:border-zinc-800 dark:bg-zinc-900/40">
              <div className="text-[11px] text-muted-foreground font-mono">
                Exibindo <strong className="text-foreground">{filteredSales.length}</strong>
                {data && filteredSales.length !== data.summary.salesCount
                  ? ` de ${data.summary.salesCount}`
                  : ""}{" "}
                venda(s) · Total exibido:{" "}
                <strong className="text-emerald-500 dark:text-emerald-400">
                  {formatBRL(filteredTotalValue)}
                </strong>
                {data?.summary.truncated && (
                  <span className="ml-2 text-amber-500">
                    (mostrando as {data.sales.length} mais recentes — filtre por mês para ver todas)
                  </span>
                )}
              </div>

              <motion.button
                type="button"
                whileHover={{ scale: 1.04 }}
                whileTap={{ scale: 0.96 }}
                onClick={onClose}
                className="inline-flex min-h-9 sm:min-h-0 items-center justify-center rounded-[4px] border border-border bg-card px-4 py-2 text-xs font-bold text-foreground hover:bg-muted dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 cursor-pointer"
              >
                Fechar
              </motion.button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
