import React, { useState, useMemo } from "react";
import {
  DealCardData,
  formatTaskScheduleTooltip,
  getNextTaskDisplayMeta,
} from "./DealCard";
import {
  Building2,
  User,
  Star,
  MessageSquare,
  ChevronRight,
  Clock,
  AlertCircle,
  RefreshCw,
  Loader2,
  Activity,
  ThumbsDown,
  ThumbsUp,
  Pause,
  CheckCircle2,
  XCircle,
  PauseCircle,
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SystemTooltip } from "@/components/ui/tooltip";
import { BulkActionsSuite } from "./BulkActionsSuite";
import { prefetchDealDetail } from "@/lib/crm/deal-prefetch";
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

interface DealListProps {
  deals: DealCardData[];
  stages: Array<{ id: string; name: string; isWinStage?: boolean; isLossStage?: boolean }>;
  operators: Array<{ id: string; name: string; avatar?: string | null }>;
  stagesMap: Map<string, string>;
  operatorsMap: Map<string, string>;
  pipelines?: Array<{
    id: string;
    name: string;
    stages: Array<{ id: string; name: string; isWinStage?: boolean; isLossStage?: boolean; orderIndex?: number }>;
  }>;
  currentPipelineId?: string;
  pipelineMode?: PipelineMode;
  serviceConfig?: PipelineServiceConfig;
  filterParams?: Record<string, any>;
  onDealClick: (deal: DealCardData) => void;
  total: number;
  limit: number;
  offset: number;
  onPageChange: (newOffset: number) => void;
  onLimitChange?: (newLimit: number) => void;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onClearFilters?: () => void;
  onRefreshData?: () => void;
  onCreateTaskClick?: (deal: DealCardData) => void;
}

function getInitials(name: string): string {
  if (!name || name === "Não atribuído" || name === "Sem responsável") return "—";
  const cleaned = name.replace(/\s*-\s*\d+\s*$/, "").trim();
  const parts = (cleaned || name.trim()).split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function normalizeOperatorNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s*-\s*\d+\s*$/, "")
    .replace(/\(inativo\)/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isValidAvatarSource(avatar?: string | null): avatar is string {
  if (!avatar) return false;
  const trimmed = avatar.trim();
  return (
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("blob:")
  );
}

function ResponsibleAvatar({
  name,
  avatar,
}: {
  name: string;
  avatar?: string | null;
}) {
  const [imgError, setImgError] = useState(false);

  React.useEffect(() => {
    setImgError(false);
  }, [avatar]);

  if (isValidAvatarSource(avatar) && !imgError) {
    return (
      <img
        src={avatar}
        alt={name}
        className="h-6 w-6 rounded-full object-cover shrink-0 border border-border/80 shadow-2xs"
        onError={() => setImgError(true)}
      />
    );
  }

  return (
    <div className="h-6 w-6 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-[10px] flex items-center justify-center shrink-0 shadow-2xs">
      {getInitials(name)}
    </div>
  );
}

export function DealList({
  deals,
  stages,
  operators,
  stagesMap,
  operatorsMap,
  pipelines = [],
  currentPipelineId,
  pipelineMode = "commercial",
  serviceConfig,
  filterParams,
  onDealClick,
  total,
  limit,
  offset,
  onPageChange,
  onLimitChange,
  loading = false,
  error = null,
  onRetry,
  onClearFilters,
  onRefreshData,
  onCreateTaskClick,
}: DealListProps) {
  const isServiceMode = pipelineMode === "service";
  const entityPlural = isServiceMode ? "chamados" : "negociações";

  // Seleção de linhas na página
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Seleção global de todo o filtro (além da página atual)
  const [isAllFilterSelected, setIsAllFilterSelected] = useState(false);
  useTrainingSurface("crm.selection", () => { if (!deals.length) return false; setSelectedIds(new Set(deals.slice(0, 2).map((d) => d.id))); return true; });

  const currentPage = Math.floor(offset / limit) + 1;
  const totalPages = Math.ceil(total / limit) || 1;

  // Mapa rápido de avatares por ID e por nome normalizado do operador
  const operatorsAvatarLookup = useMemo(() => {
    const byId = new Map<string, string>();
    const byName = new Map<string, string>();
    for (const op of operators) {
      if (isValidAvatarSource(op.avatar)) {
        byId.set(op.id, op.avatar);
        if (op.name) {
          byName.set(normalizeOperatorNameKey(op.name), op.avatar);
        }
      }
    }
    return { byId, byName };
  }, [operators]);

  // Verifica se todos os itens da página atual estão selecionados
  const isAllCurrentSelected = useMemo(() => {
    if (deals.length === 0) return false;
    return deals.every((d) => selectedIds.has(d.id));
  }, [deals, selectedIds]);

  const handleToggleSelectAll = () => {
    if (isAllFilterSelected) {
      setIsAllFilterSelected(false);
      setSelectedIds(new Set());
      return;
    }

    if (isAllCurrentSelected) {
      // Desmarca todos da página atual
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const d of deals) next.delete(d.id);
        return next;
      });
    } else {
      // Marca todos da página atual
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const d of deals) next.add(d.id);
        return next;
      });
    }
  };

  const handleToggleSelectRow = (dealId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAllFilterSelected) {
      setIsAllFilterSelected(false);
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(dealId)) {
        next.delete(dealId);
      } else {
        next.add(dealId);
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedIds(new Set());
    setIsAllFilterSelected(false);
  };

  // Contagem efetiva
  const effectiveCount = isAllFilterSelected ? total : selectedIds.size;

  // Array de páginas para a navegação numérica
  const paginationRange = useMemo(() => {
    const delta = 2;
    const range: Array<number | string> = [];
    for (
      let i = Math.max(2, currentPage - delta);
      i <= Math.min(totalPages - 1, currentPage + delta);
      i++
    ) {
      range.push(i);
    }

    if (currentPage - delta > 2) {
      range.unshift("...");
    }
    if (currentPage + delta < totalPages - 1) {
      range.push("...");
    }

    range.unshift(1);
    if (totalPages > 1) {
      range.push(totalPages);
    }

    return range;
  }, [currentPage, totalPages]);

  return (
    <div className="flex flex-col h-full w-full bg-card rounded-2xl border border-border overflow-hidden relative">
      {/* ──────────────────────────────────────────────────────────────────────────
          BARRA DE AÇÕES EM MASSA (EXIBIDA QUANDO HOUVER SELEÇÃO ATIVA)
          ────────────────────────────────────────────────────────────────────────── */}
      {effectiveCount > 0 && (
        <BulkActionsSuite
          selectedIds={selectedIds}
          onClearSelection={handleClearSelection}
          isAllFilterSelected={isAllFilterSelected}
          onToggleAllFilter={() => setIsAllFilterSelected((prev) => !prev)}
          total={total}
          deals={deals}
          operators={operators}
          pipelines={pipelines}
          currentPipelineId={currentPipelineId}
          filterParams={filterParams}
          onSuccess={() => {
            handleClearSelection();
            if (onRefreshData) onRefreshData();
          }}
        />
      )}

      {/* Conteúdo Principal: Tabela / Carregando / Erro / Vazio */}
      <div className="flex-1 overflow-x-auto overflow-y-auto">
        {loading && deals.length === 0 ? (
          <div className="flex h-full min-h-[300px] w-full items-center justify-center">
            <div className="flex flex-col items-center gap-2 text-muted-foreground">
              <Loader2 className="h-7 w-7 animate-spin text-primary" />
              <p className="text-xs font-medium">Carregando lista de negociações...</p>
            </div>
          </div>
        ) : error ? (
          <div className="flex h-full min-h-[300px] w-full items-center justify-center p-6 text-center">
            <div className="max-w-sm space-y-3">
              <AlertCircle className="mx-auto h-8 w-8 text-red-500" />
              <h4 className="text-sm font-bold text-foreground">Falha ao carregar negociações</h4>
              <p className="text-xs text-muted-foreground">{error}</p>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground shadow-xs hover:opacity-90 transition cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Tentar novamente</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* VISÃO EM CARDS MOBILE (COM SELEÇÃO EM LOTE E TODAS AS INFORMAÇÕES) */}
            <div className="md:hidden flex flex-col divide-y divide-border/60">
              {deals.length > 0 && (
                <div className="flex items-center justify-between px-4 py-2 bg-muted/40 border-b border-border sticky top-0 z-10 backdrop-blur-xs">
                  <label className="flex min-h-9 items-center gap-2.5 py-1 text-xs font-bold text-foreground cursor-pointer select-none">
                    <Checkbox
                      checked={isAllFilterSelected || isAllCurrentSelected}
                      onCheckedChange={handleToggleSelectAll}
                      aria-label="Selecionar todas as negociações da página"
                      className="data-[state=checked]:bg-primary data-[state=checked]:border-primary rounded-sm"
                    />
                    <span>Selecionar página ({deals.length})</span>
                  </label>
                  {(isAllFilterSelected || selectedIds.size > 0) && (
                    <span className="text-[11px] font-bold text-primary">
                      {isAllFilterSelected ? total : selectedIds.size} selecionada(s)
                    </span>
                  )}
                </div>
              )}

              {deals.length === 0 ? (
                <div className="py-14 px-4 text-center text-muted-foreground">
                  <p className="font-semibold text-foreground text-sm">
                    Nenhuma negociação encontrada
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Não existem negociações que correspondam aos filtros ou busca selecionados.
                  </p>
                  {onClearFilters && (
                    <button
                      type="button"
                      onClick={onClearFilters}
                      className="mt-2.5 text-xs font-bold text-primary hover:underline cursor-pointer"
                    >
                      Limpar todos os filtros
                    </button>
                  )}
                </div>
              ) : (
                deals.map((deal) => {
                  const isSelected = isAllFilterSelected || selectedIds.has(deal.id);
                  const isNullValue = deal.value === null || deal.value === undefined;
                  const rawValue = !isNullValue ? Number(deal.value) : null;
                  const formattedValue =
                    rawValue !== null && !isNaN(rawValue)
                      ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(rawValue)
                      : null;
                  const stageName = stagesMap.get(deal.stageId) || "Etapa desconhecida";
                  const sellerId = deal.operatorId || deal.ownerId;
                  const operatorName = sellerId
                    ? operatorsMap.get(sellerId) || "Não atribuído"
                    : "Sem responsável";
                  const operatorAvatar =
                    (sellerId && operatorsAvatarLookup.byId.get(sellerId)) ||
                    (operatorName !== "Não atribuído" && operatorName !== "Sem responsável"
                      ? operatorsAvatarLookup.byName.get(normalizeOperatorNameKey(operatorName))
                      : undefined) ||
                    null;
                  const statusMeta = getDealStatusMeta(deal.status, pipelineMode);
                  const StatusIcon = statusMeta.icon;
                  const priorityMeta = isServiceMode ? getServicePriorityMeta(deal.servicePriority) : null;
                  const slaSnapshot = isServiceMode ? computeServiceSlaSnapshot(deal) : null;
                  const formattedCreatedAt = new Date(deal.createdAt).toLocaleDateString("pt-BR", {
                    day: "2-digit",
                    month: "2-digit",
                    year: "numeric",
                  });
                  const nextTask = deal.nextTask;
                  const nextTaskDisplay = nextTask ? getNextTaskDisplayMeta(nextTask) : null;
                  const dealHref = `/crm/deals/${encodeURIComponent(deal.id)}`;

                  return (
                    <div
                      key={deal.id}
                      onMouseDown={(e) => handleMiddleClickMouseDown(e, dealHref)}
                      onAuxClick={(e) => handleMiddleClickAuxOpen(e, dealHref)}
                      onClick={(e) => {
                        if (handleModifiedNewTabClick(e, dealHref)) return;
                        onDealClick(deal);
                      }}
                      onPointerDown={() => prefetchDealDetail(deal.id, deal)}
                      className={`p-3.5 transition-colors cursor-pointer ${
                        isSelected ? "bg-primary/5 dark:bg-primary/10" : "hover:bg-muted/30"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <div
                          className="-m-2 flex min-h-9 min-w-9 shrink-0 items-center justify-center p-2"
                          onClick={(e) => handleToggleSelectRow(deal.id, e)}
                        >
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={() => {}}
                            aria-label={`Selecionar ${deal.title}`}
                            className="data-[state=checked]:bg-primary data-[state=checked]:border-primary rounded-sm"
                          />
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                {isServiceMode && deal.protocolNumber && (
                                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[9px] font-bold text-foreground border border-border/60">
                                    #{deal.protocolNumber}
                                  </span>
                                )}
                                <AppNavLink
                                  href={dealHref}
                                  stopPropagation
                                  onNavigate={() => onDealClick(deal)}
                                  className="font-bold text-xs text-foreground hover:text-primary truncate block"
                                >
                                  {deal.title}
                                </AppNavLink>
                              </div>
                              {deal.account ? (
                                <div className="flex items-center gap-1 text-[11px] text-muted-foreground truncate mt-0.5">
                                  {deal.account.type === "company" ? (
                                    <Building2 className="h-3 w-3 text-muted-foreground/70 shrink-0" />
                                  ) : (
                                    <User className="h-3 w-3 text-muted-foreground/70 shrink-0" />
                                  )}
                                  <span className="truncate">{deal.account.name || deal.account.tradeName}</span>
                                </div>
                              ) : (
                                <span className="text-[10px] text-muted-foreground/60 font-mono">
                                  #{deal.id.slice(-6)}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {isServiceMode ? (
                                slaSnapshot && slaSnapshot.state !== "none" ? (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                                      slaSnapshot.state === "breached" || slaSnapshot.state === "missed"
                                        ? "bg-primary/12 text-primary border-primary/30"
                                        : slaSnapshot.state === "warning"
                                          ? "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/30"
                                          : slaSnapshot.state === "paused"
                                            ? "bg-muted text-muted-foreground border-border"
                                            : "bg-muted/70 text-foreground/80 border-border"
                                    }`}
                                  >
                                    {slaSnapshot.shortLabel}
                                  </span>
                                ) : null
                              ) : formattedValue ? (
                                <span className="font-bold text-xs text-foreground">{formattedValue}</span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onDealClick(deal);
                                  }}
                                  className="inline-flex min-h-8 items-center px-1.5 text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                                >
                                  + Valor
                                </button>
                              )}
                              <ChevronRight className="h-4 w-4 text-muted-foreground" />
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 mt-2">
                            <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-foreground border border-border/60">
                              {stageName}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground">
                              <StatusIcon className={`h-3 w-3 ${statusMeta.iconColor}`} />
                              {statusMeta.label}
                            </span>
                            {isServiceMode && priorityMeta ? (
                              <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold ${priorityMeta.badgeClass}`}>
                                <span className={`h-1.5 w-1.5 rounded-full ${priorityMeta.dotClass}`} />
                                {priorityMeta.shortLabel}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-foreground">
                                {deal.rating || 1}
                                <Star className="h-2.5 w-2.5 fill-primary text-primary" />
                              </span>
                            )}
                            {(deal.conversationsCount || 0) > 0 && (
                              <span className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">
                                <MessageSquare className="h-2.5 w-2.5" />
                                {deal.conversationsCount}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5 pt-2 border-t border-border/40 text-[11px]">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <ResponsibleAvatar name={operatorName} avatar={operatorAvatar} />
                              <span className="font-medium text-foreground truncate max-w-[140px]">
                                {operatorName}
                              </span>
                              <span className="text-[10px] text-muted-foreground">• {formattedCreatedAt}</span>
                            </div>

                            {nextTask && nextTaskDisplay ? (
                              <SystemTooltip content={formatTaskScheduleTooltip(nextTask.dueDate)}>
                                <div className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium border border-border/80 bg-muted/40 text-foreground max-w-[180px] truncate cursor-default">
                                  <Clock
                                    className={`h-2.5 w-2.5 shrink-0 ${
                                      nextTaskDisplay.state === "overdue"
                                        ? "text-red-600 dark:text-red-400"
                                        : nextTaskDisplay.state === "today"
                                        ? "text-amber-600 dark:text-amber-400"
                                        : "text-muted-foreground"
                                    }`}
                                  />
                                  <span className="truncate">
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
                              </SystemTooltip>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onCreateTaskClick ? onCreateTaskClick(deal) : onDealClick(deal);
                                }}
                                className="inline-flex min-h-9 items-center rounded-lg px-2.5 md:min-h-0 text-[11px] font-semibold text-primary hover:bg-primary/10 hover:underline transition-colors cursor-pointer"
                              >
                                + Tarefa
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* TABELA DESKTOP */}
            <table className="hidden md:table w-full text-left text-xs border-collapse">
              <thead>
              <tr className="border-b border-border bg-muted/40 text-muted-foreground font-bold uppercase text-[11px] tracking-wider sticky top-0 z-10 backdrop-blur-xs">
                {/* Checkbox selecionar todos */}
                <th className="py-3 px-3 w-10 text-center">
                  <SystemTooltip content={isAllFilterSelected || isAllCurrentSelected ? "Desmarcar todas da página" : "Selecionar todas da página"}>
                    <span>
                      <Checkbox
                        checked={isAllFilterSelected || isAllCurrentSelected}
                        onCheckedChange={handleToggleSelectAll}
                        aria-label="Selecionar todas as negociações da página"
                        className="data-[state=checked]:bg-primary data-[state=checked]:border-primary rounded-sm"
                      />
                    </span>
                  </SystemTooltip>
                </th>
                <th className="py-3 px-3">{isServiceMode ? "Chamados" : "Negociações"}</th>
                <th className="py-3 px-3">{isServiceMode ? "Técnico" : "Responsável"}</th>
                <th className="py-3 px-2 text-center">{isServiceMode ? "Prioridade" : "Qualificação"}</th>
                <th className="py-3 px-3">Etapa do Funil</th>
                <th className="py-3 px-3 text-right">{isServiceMode ? "SLA / Prazo" : "Valor Total"}</th>
                <th className="py-3 px-3">{isServiceMode ? "Abertura" : "Data de Criação"}</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3">Próxima Tarefa</th>
                <th className="py-3 px-2 text-center">Conversas</th>
                <th className="py-3 px-2 text-center w-10">Ações</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-border/60">
              {deals.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-16 text-center text-muted-foreground">
                    <div className="flex flex-col items-center justify-center gap-2 max-w-sm mx-auto">
                      <p className="font-semibold text-foreground text-sm">
                        Nenhuma negociação encontrada
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Não existem negociações que correspondam aos filtros ou busca selecionados.
                      </p>
                      {onClearFilters && (
                        <button
                          type="button"
                          onClick={onClearFilters}
                          className="mt-2 text-xs font-bold text-primary hover:underline cursor-pointer"
                        >
                          Limpar todos os filtros
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                deals.map((deal) => {
                  const isSelected = isAllFilterSelected || selectedIds.has(deal.id);
                  const isNullValue = deal.value === null || deal.value === undefined;
                  const rawValue = !isNullValue ? Number(deal.value) : null;
                  const formattedValue =
                    rawValue !== null && !isNaN(rawValue)
                      ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
                          rawValue
                        )
                      : null;

                  const stageName = stagesMap.get(deal.stageId) || "Etapa desconhecida";
                  const sellerId = deal.operatorId || deal.ownerId;
                  const operatorName = sellerId
                    ? operatorsMap.get(sellerId) || "Não atribuído"
                    : "Sem responsável";
                  const operatorAvatar =
                    (sellerId && operatorsAvatarLookup.byId.get(sellerId)) ||
                    (operatorName !== "Não atribuído" && operatorName !== "Sem responsável"
                      ? operatorsAvatarLookup.byName.get(normalizeOperatorNameKey(operatorName))
                      : undefined) ||
                    null;

                  const statusMeta = getDealStatusMeta(deal.status, pipelineMode);
                  const StatusIcon = statusMeta.icon;
                  const statusBadge = {
                    label: statusMeta.label,
                    color: statusMeta.iconColor,
                    icon: <StatusIcon className={`h-4 w-4 ${statusMeta.iconColor}`} />,
                  };
                  const priorityMeta = isServiceMode ? getServicePriorityMeta(deal.servicePriority) : null;
                  const slaSnapshot = isServiceMode ? computeServiceSlaSnapshot(deal) : null;

                  const formattedCreatedAt = new Date(deal.createdAt).toLocaleDateString("pt-BR", {
                    day: "2-digit",
                    month: "2-digit",
                    year: "numeric",
                  });

                  // Próxima Tarefa Badge
                  const nextTask = deal.nextTask;
                  const nextTaskDisplay = nextTask ? getNextTaskDisplayMeta(nextTask) : null;
                  const dealHref = `/crm/deals/${encodeURIComponent(deal.id)}`;

                  return (
                    <tr
                      key={deal.id}
                      onMouseDown={(e) => handleMiddleClickMouseDown(e, dealHref)}
                      onAuxClick={(e) => handleMiddleClickAuxOpen(e, dealHref)}
                      onClick={(e) => {
                        if (handleModifiedNewTabClick(e, dealHref)) return;
                        onDealClick(deal);
                      }}
                      onPointerDown={() => prefetchDealDetail(deal.id, deal)}
                      onMouseEnter={() => prefetchDealDetail(deal.id, deal)}
                      className={`content-visibility-auto transition-colors cursor-pointer group ${
                        isSelected
                          ? "bg-primary/5 dark:bg-primary/10 hover:bg-primary/10 dark:hover:bg-primary/15"
                          : "hover:bg-muted/40"
                      }`}
                    >
                      {/* Checkbox de Linha */}
                      <td
                        className="py-3 px-3 text-center"
                        onClick={(e) => handleToggleSelectRow(deal.id, e)}
                      >
                        <SystemTooltip content={isSelected ? `Desmarcar "${deal.title}"` : `Selecionar "${deal.title}"`}>
                          <span>
                            <Checkbox
                              checked={isSelected}
                              onCheckedChange={() => {}}
                              aria-label={`Selecionar ${deal.title}`}
                              className="data-[state=checked]:bg-primary data-[state=checked]:border-primary rounded-sm"
                            />
                          </span>
                        </SystemTooltip>
                      </td>

                      {/* Negociação / Chamado (Protocolo + Título + Cliente) */}
                      <td className="py-3 px-3 max-w-[240px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {isServiceMode && deal.protocolNumber && (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-bold text-foreground border border-border/60">
                              #{deal.protocolNumber}
                            </span>
                          )}
                          <AppNavLink
                            href={dealHref}
                            stopPropagation
                            onNavigate={() => onDealClick(deal)}
                            className="font-bold text-foreground truncate group-hover:text-primary transition-colors block"
                          >
                            {deal.title}
                          </AppNavLink>
                        </div>
                        {deal.account ? (
                          <div className="flex items-center gap-1 text-[11px] text-muted-foreground truncate">
                            {deal.account.type === "company" ? (
                              <Building2 className="h-3 w-3 text-muted-foreground/70 shrink-0" />
                            ) : (
                              <User className="h-3 w-3 text-muted-foreground/70 shrink-0" />
                            )}
                            <span className="truncate">{deal.account.name || deal.account.tradeName}</span>
                          </div>
                        ) : (
                          <div className="text-[10px] text-muted-foreground/60 font-mono truncate">
                            #{deal.id.slice(-6)}
                          </div>
                        )}
                      </td>

                      {/* Responsável (Foto do usuário com fallback para iniciais) */}
                      <td className="py-3 px-3 max-w-[140px] truncate">
                        <div className="flex items-center gap-2 truncate">
                          <ResponsibleAvatar name={operatorName} avatar={operatorAvatar} />
                          <span className="font-medium text-foreground truncate text-xs">
                            {operatorName}
                          </span>
                        </div>
                      </td>

                      {/* Qualificação ou Prioridade */}
                      <td className="py-3 px-2 text-center whitespace-nowrap">
                        {isServiceMode && priorityMeta ? (
                          <SystemTooltip content={`Prioridade: ${priorityMeta.label}`}>
                            <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold ${priorityMeta.badgeClass}`}>
                              <span className={`h-1.5 w-1.5 rounded-full ${priorityMeta.dotClass}`} />
                              {priorityMeta.shortLabel}
                            </span>
                          </SystemTooltip>
                        ) : (
                          <div className="inline-flex items-center justify-center gap-1">
                            <span className="font-bold text-xs text-foreground">
                              {deal.rating || 1}
                            </span>
                            <Star className="h-3 w-3 fill-primary text-primary" />
                          </div>
                        )}
                      </td>

                      {/* Etapa do Funil */}
                      <td className="py-3 px-3">
                        <span className="inline-block font-bold text-[11px] text-foreground uppercase tracking-wide">
                          {stageName}
                        </span>
                      </td>

                      {/* Valor Total ou SLA / Prazo */}
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        {isServiceMode ? (
                          slaSnapshot && slaSnapshot.state !== "none" ? (
                            <SystemTooltip content={slaSnapshot.label}>
                              <span
                                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-bold tabular-nums ${
                                  slaSnapshot.state === "breached" || slaSnapshot.state === "missed"
                                    ? "bg-primary/12 text-primary border-primary/30"
                                    : slaSnapshot.state === "warning"
                                      ? "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/30"
                                      : slaSnapshot.state === "paused"
                                        ? "bg-muted text-muted-foreground border-border"
                                        : "bg-muted/70 text-foreground/80 border-border"
                                }`}
                              >
                                <Clock className="h-2.5 w-2.5 shrink-0" />
                                {slaSnapshot.shortLabel}
                              </span>
                            </SystemTooltip>
                          ) : (
                            <span className="text-[11px] text-muted-foreground/60">—</span>
                          )
                        ) : formattedValue ? (
                          <span className="font-bold text-xs text-foreground">
                            {formattedValue}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDealClick(deal);
                            }}
                            className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                          >
                            Adicionar valor
                          </button>
                        )}
                      </td>

                      {/* Data de Criação */}
                      <td className="py-3 px-3 text-muted-foreground whitespace-nowrap text-xs">
                        {formattedCreatedAt}
                      </td>

                      {/* Status (Diferenciação clara por ícone neutro com Tooltip) */}
                      <td className="py-3 px-3 whitespace-nowrap">
                        <SystemTooltip content={`Status: ${statusBadge.label}`}>
                          <div className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/80 transition cursor-default">
                            {statusBadge.icon}
                          </div>
                        </SystemTooltip>
                      </td>

                      {/* Próxima Tarefa */}
                      <td className="py-3 px-3 max-w-[190px]">
                        {nextTask && nextTaskDisplay ? (
                          <SystemTooltip content={formatTaskScheduleTooltip(nextTask.dueDate)}>
                            <div className="inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-0.5 text-[10px] font-medium border border-border/80 bg-muted/40 text-foreground truncate cursor-default">
                              <Clock
                                className={`h-2.5 w-2.5 shrink-0 ${
                                  nextTaskDisplay.state === "overdue"
                                    ? "text-red-600 dark:text-red-400"
                                    : nextTaskDisplay.state === "today"
                                    ? "text-amber-600 dark:text-amber-400"
                                    : "text-muted-foreground"
                                }`}
                              />
                              <span className="truncate">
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
                          </SystemTooltip>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onCreateTaskClick ? onCreateTaskClick(deal) : onDealClick(deal);
                            }}
                            className="text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline cursor-pointer"
                          >
                            + Tarefa
                          </button>
                        )}
                      </td>

                      {/* Conversas */}
                      <td className="py-3 px-2 text-center">
                        {(deal.conversationsCount || 0) > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">
                            <MessageSquare className="h-2.5 w-2.5" />
                            {deal.conversationsCount}
                          </span>
                        ) : (
                          <span className="text-muted-foreground/40 text-[11px]">-</span>
                        )}
                      </td>

                      {/* Ações */}
                      <td className="py-3 px-2 text-center">
                        <SystemTooltip content="Ver detalhes">
                          <AppNavLink
                            href={dealHref}
                            onClick={(e) => e.stopPropagation()}
                            onNavigate={(e) => {
                              e.stopPropagation();
                              onDealClick(deal);
                            }}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                          >
                            <ChevronRight className="h-4 w-4" />
                          </AppNavLink>
                        </SystemTooltip>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          </>
        )}
      </div>

      {/* ──────────────────────────────────────────────────────────────────────────
          BARRA DE PAGINAÇÃO (ESTILO RD CRM COM BOTÕES NUMÉRICOS)
          ────────────────────────────────────────────────────────────────────────── */}
      <div data-tour="crm.pagination" className="flex flex-wrap items-center justify-between border-t border-border px-4 py-2.5 bg-muted/20 gap-2 select-none">
        {/* Esquerda: Exibindo [10 v] de X negociações */}
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Exibindo</span>
          {onLimitChange && (
            <Select value={String(limit)} onValueChange={(val) => onLimitChange(Number(val))}>
              <SystemTooltip content="Alterar quantidade de itens exibidos por página">
                <SelectTrigger className="min-h-9 md:min-h-7 h-9 md:h-7 w-[68px] border-border bg-card text-xs font-bold text-foreground rounded-lg px-2 gap-1 focus:ring-1 focus:ring-primary">
                  <SelectValue />
                </SelectTrigger>
              </SystemTooltip>
              <SelectContent>
                <SelectItem value="10" className="text-xs font-medium">10</SelectItem>
                <SelectItem value="25" className="text-xs font-medium">25</SelectItem>
                <SelectItem value="50" className="text-xs font-medium">50</SelectItem>
                <SelectItem value="100" className="text-xs font-medium">100</SelectItem>
              </SelectContent>
            </Select>
          )}
          <span>
            de <strong className="font-semibold text-foreground">{total}</strong> {entityPlural}
          </span>
        </div>

        {/* Direita: Anterior 1 2 3 4 5 ... 309 Próxima */}
        <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            onClick={() => onPageChange(Math.max(0, offset - limit))}
            disabled={offset === 0}
            className="inline-flex min-h-9 md:min-h-7 items-center px-2.5 py-1 text-xs rounded-lg border border-border bg-card text-foreground font-semibold hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          >
            Anterior
          </button>

          {paginationRange.map((item, idx) => {
            if (typeof item === "string") {
              return (
                <span
                  key={`ellipsis-${idx}`}
                  className="px-1 text-xs font-bold text-muted-foreground"
                >
                  ...
                </span>
              );
            }

            const pageOffset = (item - 1) * limit;
            const isCurrent = item === currentPage;

            return (
              <button
                key={`page-${item}`}
                type="button"
                onClick={() => onPageChange(pageOffset)}
                className={`min-w-9 min-h-9 md:min-w-[28px] md:min-h-0 md:h-7 px-1.5 text-xs rounded-lg font-bold transition cursor-pointer ${
                  isCurrent
                    ? "bg-primary text-primary-foreground shadow-2xs"
                    : "border border-border bg-card text-foreground hover:bg-muted"
                }`}
              >
                {item}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => onPageChange(offset + limit)}
            disabled={offset + limit >= total}
            className="inline-flex min-h-9 md:min-h-7 items-center px-2.5 py-1 text-xs rounded-lg border border-border bg-card text-foreground font-semibold hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          >
            Próxima
          </button>
        </div>
      </div>
    </div>
  );
}
import { useTrainingSurface } from "@/hooks/useTrainingSurface";
