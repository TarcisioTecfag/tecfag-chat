import React, { useRef, useState } from "react";
import {
  Columns3,
  List,
  Search,
  Plus,
  Filter,
  Layers,
  ArrowUpDown,
  X,
  Building2,
  ContactRound,
  ClipboardList,
  Activity,
  ChevronDown,
  Settings,
  FileSpreadsheet,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { usePermissions } from "@/hooks/usePermissions";
import { useChat } from "@/hooks/useChatState";
import { buildAppRoutePath, buildUrlWithSearchParams } from "@/lib/app-routes";
import {
  AppNavLink,
  handleMiddleClickAuxOpen,
  handleMiddleClickMouseDown,
  handleModifiedNewTabClick,
} from "@/components/ui/AppNavLink";
import { OperatorFilterPopover } from "./OperatorFilterPopover";
import {
  AdvancedFiltersState,
  CRM_FILTER_ANY_VALUE,
  countActiveAdvancedFilters,
} from "./AdvancedFiltersModal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SystemTooltip } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  getCrmStatusFilterOptions,
  getDealStatusFilterMeta,
  type CrmStatusFilter,
} from "./deal-status-config";
import {
  SERVICE_PRIORITY_OPTIONS,
  normalizePipelineMode,
  type PipelineMode,
} from "@/lib/crm/service-pipeline-policy";

export type { CrmStatusFilter };

export interface PipelineOption {
  id: string;
  name: string;
  isDefault?: boolean;
  mode?: PipelineMode | string | null;
}

interface CrmToolbarProps {
  viewMode: "kanban" | "list";
  onViewModeChange: (mode: "kanban" | "list") => void;
  pipelines: PipelineOption[];
  selectedPipelineId: string;
  onPipelineChange: (pipelineId: string) => void;
  statusFilter: CrmStatusFilter;
  onStatusFilterChange: (status: CrmStatusFilter) => void;
  servicePriorityFilter?: string;
  onServicePriorityFilterChange?: (priority: string) => void;
  slaStateFilter?: string;
  onSlaStateFilterChange?: (slaState: string) => void;
  operators: Array<{ id: string; name: string; avatar?: string | null }>;
  currentOperatorId?: string | null;
  selectedOperatorIds: string[];
  onOperatorIdsChange: (operatorIds: string[]) => void;
  sortBy: string;
  onSortByChange: (sortBy: string) => void;
  advancedFilters: AdvancedFiltersState;
  stages: Array<{ id: string; name: string }>;
  onAdvancedFiltersChange: (filters: AdvancedFiltersState) => void;
  onOpenAdvancedFilters: () => void;
  onClearFilters: () => void;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  onOpenSearch: () => void;
  onNewDealClick: () => void;
  onCreateCompanyClick: () => void;
  onCreateContactClick: () => void;
  onCreateTaskClick: () => void;
  onOpenReports?: () => void;
  onOpenPipelineSettings?: () => void;
}

const sortOptions = [
  { value: "updated_desc", label: "Atualizadas por último", shortLabel: "Atualização" },
  { value: "created_desc", label: "Criação (mais recentes)", shortLabel: "Mais recentes" },
  { value: "created_asc", label: "Criação (mais antigas)", shortLabel: "Mais antigas" },
  { value: "name_asc", label: "Nome (A - Z)", shortLabel: "Nome A–Z" },
  { value: "name_desc", label: "Nome (Z - A)", shortLabel: "Nome Z–A" },
  { value: "next_task_asc", label: "Próxima tarefa (urgente)", shortLabel: "Próxima tarefa" },
  { value: "close_date_asc", label: "Previsão (mais próxima)", shortLabel: "Previsão próxima" },
  { value: "close_date_desc", label: "Previsão (mais distante)", shortLabel: "Previsão distante" },
  { value: "rating_desc", label: "Qualificação (maior)", shortLabel: "Qualificação" },
  { value: "contact_recent", label: "Última atividade", shortLabel: "Última atividade" },
];

export function CrmToolbar({
  viewMode,
  onViewModeChange,
  pipelines,
  selectedPipelineId,
  onPipelineChange,
  statusFilter,
  onStatusFilterChange,
  servicePriorityFilter = "all",
  onServicePriorityFilterChange,
  slaStateFilter = "all",
  onSlaStateFilterChange,
  operators,
  currentOperatorId,
  selectedOperatorIds,
  onOperatorIdsChange,
  sortBy,
  onSortByChange,
  advancedFilters,
  stages,
  onAdvancedFiltersChange,
  onOpenAdvancedFilters,
  onClearFilters,
  searchQuery = "",
  onSearchQueryChange,
  onOpenSearch,
  onNewDealClick,
  onCreateCompanyClick,
  onCreateContactClick,
  onCreateTaskClick,
  onOpenReports,
  onOpenPipelineSettings,
}: CrmToolbarProps) {
  const [compactFiltersOpen, setCompactFiltersOpen] = useState(false);
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const { canAccessView } = usePermissions();
  const { setActiveView } = useChat();
  const navigate = useNavigate();
  const canConfigurePipeline = canAccessView("settings");

  const selectedPipeline = pipelines.find((pipeline) => pipeline.id === selectedPipelineId);
  const pipelineMode = normalizePipelineMode(selectedPipeline?.mode);
  const isServiceMode = pipelineMode === "service";
  const statusFilterOptions = getCrmStatusFilterOptions(pipelineMode);

  const activeAdvancedCount = countActiveAdvancedFilters(advancedFilters);
  const activeFilterCount =
    activeAdvancedCount +
    Number(statusFilter !== "all") +
    Number(selectedOperatorIds.length > 0) +
    Number(isServiceMode && servicePriorityFilter !== "all") +
    Number(isServiceMode && slaStateFilter !== "all");
  const hasFilters = activeFilterCount > 0 || Boolean(searchQuery.trim());
  const selectedSort = sortOptions.find((option) => option.value === sortBy) || sortOptions[0];
  const filterChips: Array<{ key: keyof AdvancedFiltersState; label: string }> = [];
  const currency = (value: number) =>
    new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
  const dateLabel = (value: string) => value.split("-").reverse().join("/");

  if (advancedFilters.stageIds?.length) {
    const names = advancedFilters.stageIds.map(
      (id) => stages.find((stage) => stage.id === id)?.name || "Etapa indisponível",
    );
    filterChips.push({ key: "stageIds", label: `Etapas: ${names.join(", ")}` });
  }
  if (advancedFilters.minValue != null)
    filterChips.push({
      key: "minValue",
      label: `Valor mínimo: ${currency(advancedFilters.minValue)}`,
    });
  if (advancedFilters.maxValue != null)
    filterChips.push({
      key: "maxValue",
      label: `Valor máximo: ${currency(advancedFilters.maxValue)}`,
    });
  if (advancedFilters.createdAfter)
    filterChips.push({
      key: "createdAfter",
      label: `Criadas a partir de ${dateLabel(advancedFilters.createdAfter)}`,
    });
  if (advancedFilters.createdBefore)
    filterChips.push({
      key: "createdBefore",
      label: `Criadas até ${dateLabel(advancedFilters.createdBefore)}`,
    });
  if (advancedFilters.hasOverdueTask)
    filterChips.push({ key: "hasOverdueTask", label: "Com tarefas vencidas" });
  if (advancedFilters.coolingOnly)
    filterChips.push({
      key: "coolingOnly",
      label: `Sem atividade há ${advancedFilters.coolingDays ?? 10} dias`,
    });
  const newFilterLabels: Array<[keyof AdvancedFiltersState, string]> = [
    ["withoutTask", "Sem tarefa"],
    ["rdStationOnly", "RD Station Marketing"],
    ["emptyFields", "Campos vazios"],
    ["title", "Nome"],
    ["rating", "Qualificação"],
    ["companyId", "Empresa"],
    ["campaign", "Campanha"],
    ["source", "Fonte"],
    ["productId", "Produto ou serviço"],
    ["lastContactFrom", "Último contato desde"],
    ["lastContactTo", "Último contato até"],
    ["nextTaskFrom", "Próxima tarefa desde"],
    ["nextTaskTo", "Próxima tarefa até"],
    ["closedFrom", "Fechamento desde"],
    ["closedTo", "Fechamento até"],
    ["expectedCloseFrom", "Previsão desde"],
    ["expectedCloseTo", "Previsão até"],
  ];
  for (const [key, label] of newFilterLabels) {
    const value = advancedFilters[key];
    if (
      value === undefined ||
      value === false ||
      value === "" ||
      (Array.isArray(value) && !value.length)
    )
      continue;
    const displayValue = Array.isArray(value)
      ? `${value.length} selecionado(s)`
      : value === CRM_FILTER_ANY_VALUE
        ? "Todos"
        : typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
          ? dateLabel(value)
          : value;
    filterChips.push({
      key,
      label:
        value === true || key === "companyId" || key === "productId"
          ? label
          : `${label}: ${displayValue}`,
    });
  }

  const removeFilter = (key: keyof AdvancedFiltersState) => {
    const next = { ...advancedFilters };
    delete next[key];
    if (key === "coolingOnly") delete next.coolingDays;
    onAdvancedFiltersChange(next);
  };

  const clearFilters = () => {
    onClearFilters();
  };

  const renderResponsibleFilter = () => (
    <OperatorFilterPopover
      operators={operators}
      currentOperatorId={currentOperatorId}
      selectedOperatorIds={selectedOperatorIds}
      onChange={onOperatorIdsChange}
    />
  );

  const currentStatusMeta = getDealStatusFilterMeta(statusFilter, pipelineMode);
  const CurrentStatusIcon = currentStatusMeta.icon;

  const renderStatusFilter = () => (
    <Select
      value={statusFilter}
      onValueChange={(value) => onStatusFilterChange(value as CrmStatusFilter)}
    >
      <SystemTooltip content={`Filtrar por status (${currentStatusMeta.label})`}>
        <SelectTrigger
          data-tour="crm.status"
          aria-label={isServiceMode ? "Status do chamado" : "Status da negociação"}
          className="min-h-10 md:min-h-9 h-10 md:h-9 w-full gap-2 rounded-lg bg-background px-3 text-sm shadow-none"
        >
          <div className="flex min-w-0 items-center gap-2">
            <CurrentStatusIcon className={`h-4 w-4 shrink-0 ${currentStatusMeta.iconColor}`} />
            <span className="truncate">
              <SelectValue>{currentStatusMeta.label}</SelectValue>
            </span>
          </div>
        </SelectTrigger>
      </SystemTooltip>
      <SelectContent>
        {statusFilterOptions.map((opt) => {
          const OptionIcon = opt.icon;
          return (
            <SelectItem key={opt.value} value={opt.value}>
              <span className="inline-flex items-center gap-2">
                <OptionIcon className={`h-4 w-4 shrink-0 ${opt.iconColor}`} />
                <span>{opt.label}</span>
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );

  const renderServicePriorityFilter = () =>
    isServiceMode && onServicePriorityFilterChange ? (
      <Select value={servicePriorityFilter} onValueChange={onServicePriorityFilterChange}>
        <SystemTooltip content="Filtrar chamados por prioridade">
          <SelectTrigger
            aria-label="Prioridade do chamado"
            className="min-h-10 md:min-h-9 h-10 md:h-9 w-full gap-2 rounded-lg bg-background px-2.5 text-xs font-medium shadow-none"
          >
            <SelectValue placeholder="Prioridade" />
          </SelectTrigger>
        </SystemTooltip>
        <SelectContent>
          <SelectItem value="all">Todas prioridades</SelectItem>
          {SERVICE_PRIORITY_OPTIONS.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              <span className="inline-flex items-center gap-2">
                <span className={`h-2 w-2 rounded-full ${opt.dotClass}`} />
                <span>{opt.label}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : null;

  const renderSlaStateFilter = () =>
    isServiceMode && onSlaStateFilterChange ? (
      <Select value={slaStateFilter} onValueChange={onSlaStateFilterChange}>
        <SystemTooltip content="Filtrar chamados por situação do SLA">
          <SelectTrigger
            aria-label="Situação do SLA"
            className="min-h-10 md:min-h-9 h-10 md:h-9 w-full gap-2 rounded-lg bg-background px-2.5 text-xs font-medium shadow-none"
          >
            <SelectValue placeholder="SLA" />
          </SelectTrigger>
        </SystemTooltip>
        <SelectContent>
          <SelectItem value="all">Todos os SLAs</SelectItem>
          <SelectItem value="overdue">SLA Vencido</SelectItem>
          <SelectItem value="warning">SLA Vencendo (≤24h)</SelectItem>
          <SelectItem value="ok">SLA Em dia</SelectItem>
          <SelectItem value="paused">SLA Pausado (Aguardando)</SelectItem>
        </SelectContent>
      </Select>
    ) : null;

  const renderSort = () => (
    <DropdownMenu>
      <SystemTooltip content={`Ordenar negociações (${selectedSort.label})`}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Ordenar negociações: ${selectedSort.label}`}
            data-tour="crm.sort"
            className="flex min-h-10 md:min-h-9 h-10 md:h-9 w-full items-center justify-between gap-2 whitespace-nowrap rounded-lg px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowUpDown className="h-4 w-4 shrink-0" />
            <span>
              Ordenar: <span className="text-foreground">{selectedSort.shortLabel}</span>
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          </button>
        </DropdownMenuTrigger>
      </SystemTooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Ordenar negociações</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={sortBy} onValueChange={onSortByChange}>
          {sortOptions.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const renderAdvancedButton = () => (
    <SystemTooltip content="Abrir filtros avançados de negociações">
      <button
        type="button"
        onClick={() => {
          setCompactFiltersOpen(false);
          onOpenAdvancedFilters();
        }}
        className={`flex min-h-10 md:min-h-9 h-10 md:h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${activeAdvancedCount ? "border-primary/30 bg-primary/5 text-primary" : "border-border hover:bg-muted"}`}
      >
        <Filter className="h-4 w-4" />
        Mais filtros
        {activeAdvancedCount > 0 && (
          <span className="rounded-full bg-primary/10 px-1.5 text-xs tabular-nums">
            {activeAdvancedCount}
          </span>
        )}
      </button>
    </SystemTooltip>
  );

  return (
    <div className="@container/crm-toolbar min-w-0 shrink-0 rounded-2xl border border-border bg-card shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 sm:px-4 sm:py-3">
        <Select
          value={selectedPipelineId}
          onValueChange={(val) => {
            if (val === "__configure_pipeline__") {
              if (onOpenPipelineSettings) {
                onOpenPipelineSettings();
                return;
              }
              setActiveView("settings");
              navigate({ to: "/ajustes/crm/funis" as any });
              window.dispatchEvent(new CustomEvent("crm:open-pipeline-settings"));
              return;
            }
            onPipelineChange(val);
          }}
        >
          <SystemTooltip content={`Alternar funil de vendas (${selectedPipeline?.name || "Funil"})`}>
            <SelectTrigger
              data-tour="crm.pipeline-select"
              aria-label="Funil de negociações"
              className="min-h-10 md:min-h-9 h-10 w-full @[38rem]/crm-toolbar:w-auto min-w-0 max-w-full gap-2.5 sm:gap-3 rounded-lg border-transparent bg-transparent px-1.5 text-sm sm:text-base font-semibold shadow-none @[38rem]/crm-toolbar:max-w-80 cursor-pointer hover:bg-muted/30 transition-colors"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Layers className="h-4 w-4 shrink-0 text-primary" />
                <span className="truncate">
                  <SelectValue placeholder="Selecione um funil">
                    {selectedPipeline?.name}
                  </SelectValue>
                </span>
                {isServiceMode && (
                  <span className="hidden sm:inline-flex shrink-0 items-center rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-primary">
                    Pós-Venda
                  </span>
                )}
              </div>
            </SelectTrigger>
          </SystemTooltip>
          <SelectContent>
            {pipelines.length === 0 ? (
              <SelectItem value="__none__" disabled>
                Nenhum funil
              </SelectItem>
            ) : (
              pipelines.map((pipeline) => {
                const pipelineHref = buildUrlWithSearchParams(
                  buildAppRoutePath("crm", { tabId: viewMode }),
                  { pipeline: pipeline.id },
                );
                return (
                  <SelectItem
                    key={pipeline.id}
                    value={pipeline.id}
                    onMouseDown={(e) => handleMiddleClickMouseDown(e, pipelineHref)}
                    onAuxClick={(e) => handleMiddleClickAuxOpen(e, pipelineHref)}
                    onClick={(e) => {
                      handleModifiedNewTabClick(e, pipelineHref);
                    }}
                  >
                    <span className="inline-flex items-center gap-2">
                      <span>{pipeline.name}</span>
                      {pipeline.mode === "service" && (
                        <span className="rounded border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[9px] font-bold uppercase text-primary">
                          Pós-Venda
                        </span>
                      )}
                    </span>
                  </SelectItem>
                );
              })
            )}
            {canConfigurePipeline && (
              <>
                <div className="my-1 border-t border-border/60" />
                <SelectItem
                  value="__configure_pipeline__"
                  onMouseDown={(e) => handleMiddleClickMouseDown(e, "/ajustes/crm/funis")}
                  onAuxClick={(e) => handleMiddleClickAuxOpen(e, "/ajustes/crm/funis")}
                  onClick={(e) => {
                    handleModifiedNewTabClick(e, "/ajustes/crm/funis");
                  }}
                  className="font-semibold text-primary focus:text-primary cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Settings className="h-3.5 w-3.5 shrink-0 text-primary" />
                    <span>Configurar funil</span>
                  </span>
                </SelectItem>
              </>
            )}
          </SelectContent>
        </Select>

        <div className="flex w-full @[38rem]/crm-toolbar:w-auto items-center justify-between @[38rem]/crm-toolbar:justify-end gap-2">
          <div
            role="group"
            aria-label="Visualização das negociações"
            className="flex shrink-0 items-center rounded-lg bg-muted/60 p-1"
          >
            {(["kanban", "list"] as const).map((mode) => {
              const Icon = mode === "kanban" ? Columns3 : List;
              return (
                <SystemTooltip
                  key={mode}
                  content={mode === "kanban" ? "Visualização em Quadro Kanban" : "Visualização em Lista"}
                >
                  <AppNavLink
                    href={buildUrlWithSearchParams(
                      buildAppRoutePath("crm", { tabId: mode }),
                      { pipeline: selectedPipelineId || null },
                    )}
                    data-tour={mode === "kanban" ? "crm.view-board" : "crm.view-list"}
                    aria-current={viewMode === mode ? "page" : undefined}
                    onNavigate={() => onViewModeChange(mode)}
                    className={`flex min-h-10 md:min-h-8 h-10 md:h-8 items-center gap-1.5 sm:gap-2 rounded-md px-2.5 sm:px-3 text-xs sm:text-sm font-medium transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${viewMode === mode ? "bg-card text-foreground shadow-xs font-semibold" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                    {mode === "kanban" ? "Quadro" : "Lista"}
                  </AppNavLink>
                </SystemTooltip>
              );
            })}
          </div>

          <div className="flex shrink-0 rounded-lg bg-primary text-primary-foreground shadow-xs">
            <SystemTooltip content={isServiceMode ? "Abrir novo chamado neste funil" : "Criar nova negociação no funil"}>
              <button
                type="button"
                data-tour="crm.new-deal"
                onClick={onNewDealClick}
                className="flex min-h-10 h-10 items-center gap-1.5 sm:gap-2 rounded-l-lg px-3 sm:px-4 text-xs sm:text-sm font-semibold hover:bg-black/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 whitespace-nowrap cursor-pointer"
              >
                <Plus className="h-4 w-4 shrink-0" />
                {isServiceMode ? "Novo chamado" : "Nova negociação"}
              </button>
            </SystemTooltip>
            <DropdownMenu>
              <SystemTooltip content="Outras opções (Empresa, Contato, Tarefa, Relatórios e Funil)">
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    data-tour="crm.quick-create-trigger"
                    aria-label="Outras opções"
                    className="flex min-h-10 h-10 w-10 items-center justify-center rounded-r-lg border-l border-primary-foreground/25 hover:bg-black/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 cursor-pointer"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </button>
                </DropdownMenuTrigger>
              </SystemTooltip>
              <DropdownMenuContent align="end" className="min-w-52">
                <DropdownMenuLabel>Outras criações</DropdownMenuLabel>
                <DropdownMenuItem onSelect={onCreateCompanyClick}>
                  <Building2 />
                  Criar empresa
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onCreateContactClick}>
                  <ContactRound />
                  Criar contato
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onCreateTaskClick}>
                  <ClipboardList />
                  Criar tarefa
                </DropdownMenuItem>
                {(onOpenReports || onOpenPipelineSettings || canConfigurePipeline) && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>Gestão do CRM</DropdownMenuLabel>
                    {onOpenReports && (
                      <DropdownMenuItem onSelect={onOpenReports}>
                        <FileSpreadsheet />
                        Relatórios
                      </DropdownMenuItem>
                    )}
                    {(onOpenPipelineSettings || canConfigurePipeline) && (
                      <DropdownMenuItem
                        onSelect={() => {
                          if (onOpenPipelineSettings) {
                            onOpenPipelineSettings();
                            return;
                          }
                          setActiveView("settings");
                          navigate({ to: "/ajustes/crm/funis" as any });
                          window.dispatchEvent(new CustomEvent("crm:open-pipeline-settings"));
                        }}
                      >
                        <Settings />
                        Configurações do Funil
                      </DropdownMenuItem>
                    )}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 border-t border-border/60 px-3 py-2.5 sm:px-4 sm:py-3">
        <div ref={searchContainerRef} className="relative min-w-0 flex-1">
          <div
            data-tour="crm.search-trigger"
            onClick={() => {
              searchInputRef.current?.focus();
              setIsSearchFocused(true);
            }}
            className={`flex min-h-10 md:min-h-9 h-10 md:h-9 w-full min-w-0 items-center gap-2.5 rounded-lg border bg-background px-3 text-sm transition-all cursor-text ${
              isSearchFocused
                ? "border-primary/50 ring-2 ring-primary/20"
                : searchQuery.trim()
                  ? "border-primary/40 bg-primary/[0.02]"
                  : "border-border hover:bg-muted/40"
            }`}
          >
            <Search
              className={`h-4 w-4 shrink-0 transition-colors ${
                isSearchFocused || searchQuery.trim() ? "text-primary" : "text-muted-foreground"
              }`}
            />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onFocus={() => setIsSearchFocused(true)}
              onBlur={(e) => {
                if (searchContainerRef.current?.contains(e.relatedTarget as Node)) {
                  return;
                }
                setIsSearchFocused(false);
              }}
              onChange={(e) => {
                onSearchQueryChange?.(e.target.value);
                if (!isSearchFocused) setIsSearchFocused(true);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (searchQuery) {
                    onSearchQueryChange?.("");
                  } else {
                    setIsSearchFocused(false);
                    searchInputRef.current?.blur();
                  }
                }
              }}
              aria-label={
                selectedPipeline?.name
                  ? `Buscar ${isServiceMode ? "chamados ou protocolo" : "negociações"} no funil ${selectedPipeline.name}`
                  : isServiceMode
                    ? "Buscar chamados ou protocolo neste funil"
                    : "Buscar negociações neste funil"
              }
              placeholder={
                isServiceMode
                  ? "Buscar chamado ou protocolo..."
                  : selectedPipeline?.name && selectedPipeline.name.length <= 16
                    ? `Buscar em ${selectedPipeline.name}...`
                    : "Buscar negociações..."
              }
              className="min-w-0 flex-1 bg-transparent text-xs sm:text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Limpar busca do funil"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  onSearchQueryChange?.("");
                  searchInputRef.current?.focus();
                }}
                className="flex h-8 w-8 md:h-6 md:w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {isSearchFocused && (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-full max-w-lg animate-in fade-in-0 zoom-in-95 slide-in-from-top-1 duration-150">
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                }}
                onClick={() => {
                  setIsSearchFocused(false);
                  searchInputRef.current?.blur();
                  onOpenSearch();
                }}
                className="group flex w-full items-center justify-between gap-3 rounded-xl border border-border/90 bg-popover/95 px-3.5 py-2 text-left text-xs font-medium text-muted-foreground shadow-lg backdrop-blur-md transition-all hover:border-primary/40 hover:bg-muted/90 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary transition-colors group-hover:bg-primary/15">
                    <Search className="h-3.5 w-3.5" />
                  </span>
                  <span className="truncate">
                    Gostaria de procurar em todos os funis? contatos e empresas também?
                  </span>
                </span>
                <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-[11px] font-semibold text-primary transition-colors group-hover:bg-primary/15">
                  Abrir →
                </span>
              </button>
            </div>
          )}
        </div>
        <div className="hidden shrink-0 items-center gap-2 @[64rem]/crm-toolbar:flex">
          <div className="w-auto shrink-0">{renderResponsibleFilter()}</div>
          <div className="w-auto min-w-[10.5rem] shrink-0">{renderStatusFilter()}</div>
          {isServiceMode && (
            <>
              <div className="w-auto min-w-[8.5rem] shrink-0">{renderServicePriorityFilter()}</div>
              <div className="w-auto min-w-[8.5rem] shrink-0">{renderSlaStateFilter()}</div>
            </>
          )}
          {renderAdvancedButton()}
          <div className="ml-1 border-l border-border pl-2">{renderSort()}</div>
        </div>
        <div className="shrink-0 @[64rem]/crm-toolbar:hidden">
          <Popover open={compactFiltersOpen} onOpenChange={setCompactFiltersOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={`Filtros e ordenação, ${activeFilterCount} filtros ativos`}
                className="flex min-h-10 md:min-h-9 h-10 md:h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Filter className="h-4 w-4" />
                <span className="hidden @[24rem]/crm-toolbar:inline">Filtros</span>
                {activeFilterCount > 0 && (
                  <span className="rounded-full bg-primary/10 px-1.5 text-xs text-primary">
                    {activeFilterCount}
                  </span>
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] space-y-4 p-4">
              <p className="text-sm font-semibold">Filtros e ordenação</p>
              <div className="space-y-1.5">
                <p className="text-xs text-muted-foreground">Responsável</p>
                {renderResponsibleFilter()}
              </div>
              <div className="space-y-1.5">
                <p className="text-xs text-muted-foreground">Status</p>
                {renderStatusFilter()}
              </div>
              {isServiceMode && (
                <>
                  <div className="space-y-1.5">
                    <p className="text-xs text-muted-foreground">Prioridade</p>
                    {renderServicePriorityFilter()}
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-xs text-muted-foreground">Situação do SLA</p>
                    {renderSlaStateFilter()}
                  </div>
                </>
              )}
              <div className="border-t border-border pt-2">{renderSort()}</div>
              {renderAdvancedButton()}
              {hasFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="text-sm text-muted-foreground underline underline-offset-4"
                >
                  Limpar filtros
                </button>
              )}
            </PopoverContent>
          </Popover>
        </div>
        {hasFilters && (
          <SystemTooltip content="Limpar filtros">
            <button
              type="button"
              aria-label="Limpar filtros"
              onClick={clearFilters}
              className="flex min-h-10 h-10 w-10 md:min-h-9 md:h-9 md:w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" />
            </button>
          </SystemTooltip>
        )}
      </div>

      {filterChips.length > 0 && (
        <div
          data-tour="crm.filter-chips"
          aria-label="Filtros avançados aplicados"
          className="flex flex-wrap items-center gap-2 border-t border-border/60 px-4 py-2.5"
        >
          {filterChips.map(({ key, label }) => (
            <SystemTooltip key={key} content={label}>
              <button
                type="button"
                aria-label={`Remover filtro: ${label}`}
                onClick={() => removeFilter(key)}
                className="flex min-h-9 md:min-h-7 max-w-full items-center gap-2 rounded-md bg-muted px-2.5 py-1 text-xs text-foreground hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="truncate">{label}</span>
                <X className="h-3.5 w-3.5 shrink-0" />
              </button>
            </SystemTooltip>
          ))}
        </div>
      )}
    </div>
  );
}
