import React, { useMemo, useState } from "react";
import {
  Building2,
  Calendar,
  Check,
  ChevronDown,
  Crown,
  EyeOff,
  Globe,
  Inbox,
  Lock,
  Search,
  User,
  Users,
  X,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SystemTooltip } from "@/components/ui/tooltip";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildUrlWithSearchParams } from "@/lib/app-routes";
import { cn } from "@/lib/utils";
import { buildRecentMonthOptions, resolveGestaoPeriod } from "@/lib/gestao-period";
import type { GestaoAnalyticsPeriod, UseGestaoScopeReturn } from "@/hooks/useGestaoScope";

interface GestaoScopeBarProps {
  scope: UseGestaoScopeReturn;
  /** Exibe seletor de período global (usado no módulo Estatísticas) */
  showPeriod?: boolean;
  /** Permite ocultar opções de período não aplicáveis se necessário */
  periodOptions?: Array<{ value: GestaoAnalyticsPeriod; label: string }>;
  /** Exibe toggle de ocultar operadores inativos / sem volume */
  showHideInactive?: boolean;
  /** Exibe toggle de incluir fila órfã sem setor quando filtrado */
  showUnassignedToggle?: boolean;
  /** Conteúdo extra opcional alinhado à direita (ex.: botão de modo compacto em Alertas) */
  rightSlot?: React.ReactNode;
  className?: string;
}

const DEFAULT_PERIOD_OPTIONS: Array<{ value: GestaoAnalyticsPeriod; label: string }> = [
  { value: "today", label: "Hoje" },
  { value: "this_week", label: "Esta semana" },
  { value: "last_week", label: "Semana passada" },
  { value: "7d", label: "Últimos 7 dias" },
  { value: "15d", label: "Últimos 15 dias" },
  { value: "30d", label: "Últimos 30 dias" },
  { value: "month", label: "Este mês (MTD)" },
  { value: "90d", label: "Últimos 90 dias" },
  { value: "all", label: "Todo o histórico" },
];

export const GestaoScopeBar: React.FC<GestaoScopeBarProps> = ({
  scope,
  showPeriod = false,
  periodOptions = DEFAULT_PERIOD_OPTIONS,
  showHideInactive = true,
  showUnassignedToggle = true,
  rightSlot,
  className,
}) => {
  const {
    catalog,
    selection,
    cascadedOperators,
    selectManaged,
    selectAll,
    selectManagerPreset,
    toggleSector,
    selectSingleSector,
    setOperatorId,
    setIncludeUnassigned,
    setHideInactive,
    setPeriod,
  } = scope;

  const [sectorPopoverOpen, setSectorPopoverOpen] = useState(false);
  const [sectorSearch, setSectorSearch] = useState("");
  const [operatorPopoverOpen, setOperatorPopoverOpen] = useState(false);
  const [operatorSearch, setOperatorSearch] = useState("");
  const [presetsPopoverOpen, setPresetsPopoverOpen] = useState(false);
  const [periodPopoverOpen, setPeriodPopoverOpen] = useState(false);

  const recentMonths = useMemo(() => buildRecentMonthOptions(12), []);
  const resolvedPeriodMeta = useMemo(
    () => resolveGestaoPeriod(selection.period),
    [selection.period],
  );
  const activePeriodLabel = useMemo(() => {
    const preset = periodOptions.find((o) => o.value === selection.period);
    if (preset) return preset.label;
    const monthMatch = recentMonths.find((m) => m.value === selection.period);
    if (monthMatch) return monthMatch.shortLabel;
    return resolvedPeriodMeta.currentLabel;
  }, [periodOptions, recentMonths, selection.period, resolvedPeriodMeta.currentLabel]);

  const managedSectors = useMemo(() => {
    if (!catalog || !catalog.isManager) return [];
    const set = new Set(catalog.managedSectorIds);
    return catalog.sectors.filter((s) => set.has(s.id));
  }, [catalog]);

  const otherManagerPresets = useMemo(() => {
    if (!catalog || catalog.isLocked) return [];
    return catalog.managerPresets.filter((p) => p.managerId !== catalog.viewerOperatorId);
  }, [catalog]);

  const filteredSectors = useMemo(() => {
    if (!catalog) return [];
    const q = sectorSearch.trim().toLowerCase();
    if (!q) return catalog.sectors;
    return catalog.sectors.filter((s) => s.name.toLowerCase().includes(q));
  }, [catalog, sectorSearch]);

  const filteredOperators = useMemo(() => {
    const q = operatorSearch.trim().toLowerCase();
    if (!q) return cascadedOperators;
    return cascadedOperators.filter(
      (op) => op.name.toLowerCase().includes(q) || (op.sectorName || "").toLowerCase().includes(q),
    );
  }, [cascadedOperators, operatorSearch]);

  const selectedOperator = useMemo(
    () => cascadedOperators.find((o) => o.id === selection.operatorId) ?? null,
    [cascadedOperators, selection.operatorId],
  );

  if (!catalog) {
    return (
      <div
        className={cn(
          "flex items-center gap-2 px-4 md:px-5 py-2 border-b border-line bg-muted/20 shrink-0 min-h-[44px]",
          className,
        )}
      >
        <div className="h-6 w-36 rounded-lg bg-muted animate-pulse" />
        <div className="h-6 w-28 rounded-lg bg-muted animate-pulse" />
      </div>
    );
  }

  const isFiltered = selection.mode !== "all" && selection.sectorIds.length > 0;
  const onlineInScopeCount = cascadedOperators.filter((o) => o.isOnline).length;
  const managedQuickChipsVisible =
    catalog.isManager && managedSectors.length > 1 && managedSectors.length <= 4;
  const managedSectorNamesTooltip = managedSectors.map((s) => s.name).join(", ");

  // Verifica se o escopo atual já está representado por um dos chips rápidos à esquerda,
  // evitando duplicar visualmente o nome do setor (ex.: chip "Suporte Técnico" + dropdown "Suporte Técnico").
  const isScopeAlreadyHighlightedByChip =
    selection.mode === "all" ||
    selection.mode === "managed" ||
    Boolean(selection.presetManagerId && selection.mode === "sectors") ||
    (managedQuickChipsVisible &&
      selection.mode === "sectors" &&
      selection.sectorIds.length === 1 &&
      managedSectors.some((s) => s.id === selection.sectorIds[0]));

  const showSectorDropdown = catalog.sectors.length > 1;
  const isCustomSectorSelection = isFiltered && !isScopeAlreadyHighlightedByChip;

  const sectorButtonLabel = (() => {
    if (!isCustomSectorSelection) {
      return "Setores";
    }
    if (selection.sectorIds.length === 1) {
      return catalog.sectors.find((s) => s.id === selection.sectorIds[0])?.name || "1 setor";
    }
    return `${selection.sectorIds.length} setores`;
  })();

  const buildScopeHref = (params: Record<string, string | null>) => {
    const pathname = typeof window !== "undefined" ? window.location.pathname : "/monitorar/ao-vivo";
    const search = typeof window !== "undefined" ? window.location.search : "";
    return buildUrlWithSearchParams(pathname, params, search);
  };

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 px-3 md:px-5 py-2 border-b border-line bg-card/80 backdrop-blur-xs shrink-0",
        className,
      )}
    >
      {/* Bloco esquerdo: Chips de Gestão + Setores do Gestor + Atalhos da Diretoria */}
      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
        {/* Chip principal do gestor: Minha Gestão */}
        {catalog.isManager && catalog.managedSectorIds.length > 0 && (
          <SystemTooltip
            content={`Ver todos os ${catalog.managedSectorIds.length} setor(es) sob sua gestão: ${managedSectorNamesTooltip || "seus setores"}`}
          >
            <AppNavLink
              href={buildScopeHref({
                scope: "managed",
                scopeSectors: null,
                scopeManager: null,
              })}
              isActive={selection.mode === "managed"}
              onNavigate={selectManaged}
              className={cn(
                "inline-flex items-center gap-1.5 min-h-9 md:min-h-7 px-2.5 rounded-lg text-[11px] font-extrabold border transition cursor-pointer shrink-0",
                selection.mode === "managed"
                  ? "bg-amber-500 text-white border-amber-600 shadow-2xs"
                  : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/20",
              )}
            >
              <Crown className="h-3 w-3 shrink-0" />
              <span>Minha Gestão</span>
            </AppNavLink>
          </SystemTooltip>
        )}

        {/* Sub-chips rápidos dos setores que o gestor lidera (quando lidera 2+) */}
        {managedQuickChipsVisible &&
          managedSectors.map((sec) => {
            const isOnlyThis =
              selection.mode === "sectors" &&
              selection.sectorIds.length === 1 &&
              selection.sectorIds[0] === sec.id;
            return (
              <SystemTooltip
                key={sec.id}
                content={`Focar somente no setor ${sec.name} (${sec.onlineOperators}/${sec.totalOperators} operadores online)`}
              >
                <AppNavLink
                  href={buildScopeHref({
                    scope: "sectors",
                    scopeSectors: sec.id,
                    scopeManager: null,
                  })}
                  isActive={isOnlyThis}
                  onNavigate={() => selectSingleSector(sec.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 min-h-9 md:min-h-7 px-2.5 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0",
                    isOnlyThis
                      ? "bg-primary text-primary-foreground border-primary shadow-2xs"
                      : "bg-muted/50 text-muted-foreground border-border hover:text-foreground hover:bg-muted",
                  )}
                >
                  <span className="truncate max-w-[130px]">{sec.name}</span>
                </AppNavLink>
              </SystemTooltip>
            );
          })}

        {/* Chip "Toda Empresa" (apenas se não estiver travado) */}
        {!catalog.isLocked && (
          <SystemTooltip content="Visualizar toda a operação da empresa sem recorte de setor">
            <AppNavLink
              href={buildScopeHref({
                scope: "all",
                scopeSectors: null,
                scopeManager: null,
              })}
              isActive={selection.mode === "all"}
              onNavigate={selectAll}
              className={cn(
                "inline-flex items-center gap-1.5 min-h-9 md:min-h-7 px-2.5 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0",
                selection.mode === "all"
                  ? "bg-primary text-primary-foreground border-primary shadow-2xs"
                  : "bg-card text-muted-foreground border-border hover:text-foreground hover:bg-muted/60",
              )}
            >
              <Globe className="h-3 w-3 shrink-0" />
              <span>Toda Empresa</span>
            </AppNavLink>
          </SystemTooltip>
        )}

        {/* Atalhos rápidos de outros gestores (visão da Diretoria / Admins) */}
        {!catalog.isLocked &&
          otherManagerPresets.length > 0 &&
          (otherManagerPresets.length <= 3 && !catalog.isManager ? (
            otherManagerPresets.map((preset) => {
              const active =
                selection.mode === "sectors" && selection.presetManagerId === preset.managerId;
              return (
                <SystemTooltip
                  key={preset.managerId}
                  content={`Ver gestão de ${preset.managerName}: ${preset.sectorNames.join(", ")} (${preset.onlineCount}/${preset.operatorCount} online)`}
                >
                  <AppNavLink
                    href={buildScopeHref({
                      scope: "sectors",
                      scopeSectors: preset.sectorIds.join(","),
                      scopeManager: preset.managerId,
                    })}
                    isActive={active}
                    onNavigate={() => selectManagerPreset(preset)}
                    className={cn(
                      "inline-flex items-center gap-1.5 min-h-9 md:min-h-7 px-2.5 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0",
                      active
                        ? "bg-amber-500 text-white border-amber-600 shadow-2xs"
                        : "bg-muted/40 text-muted-foreground border-border hover:border-amber-500/40 hover:text-foreground",
                    )}
                  >
                    <Crown className="h-3 w-3 shrink-0 opacity-80" />
                    <span>{preset.managerFirstName}</span>
                    <span className="text-[9px] opacity-75">({preset.sectorIds.length})</span>
                  </AppNavLink>
                </SystemTooltip>
              );
            })
          ) : (
            <Popover open={presetsPopoverOpen} onOpenChange={setPresetsPopoverOpen}>
              <SystemTooltip content="Alternar rapidamente para a visão de qualquer gestor cadastrado">
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      "inline-flex items-center gap-1.5 min-h-9 md:min-h-7 px-2.5 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0",
                      selection.presetManagerId && selection.mode === "sectors"
                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/35"
                        : "bg-card text-muted-foreground border-border hover:text-foreground hover:bg-muted/60",
                    )}
                  >
                    <Crown className="h-3 w-3 shrink-0" />
                    <span>
                      {selection.presetManagerId && selection.mode === "sectors"
                        ? `Gestão ${
                            otherManagerPresets.find(
                              (p) => p.managerId === selection.presetManagerId,
                            )?.managerFirstName || "Gestor"
                          }`
                        : "Gestões"}
                    </span>
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  </button>
                </PopoverTrigger>
              </SystemTooltip>
              <PopoverContent
                align="start"
                className="w-72 p-1.5 border-border bg-popover shadow-xl"
              >
                <div className="px-2 py-1.5 border-b border-border/60 mb-1">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                    Atalhos por Gestor
                  </span>
                </div>
                <div className="space-y-1 max-h-64 overflow-y-auto scrollbar-thin">
                  {otherManagerPresets.map((preset) => {
                    const active =
                      selection.mode === "sectors" &&
                      selection.presetManagerId === preset.managerId;
                    return (
                      <AppNavLink
                        key={preset.managerId}
                        href={buildScopeHref({
                          scope: "sectors",
                          scopeSectors: preset.sectorIds.join(","),
                          scopeManager: preset.managerId,
                        })}
                        onNavigate={() => {
                          selectManagerPreset(preset);
                          setPresetsPopoverOpen(false);
                        }}
                        className={cn(
                          "w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition cursor-pointer",
                          active
                            ? "bg-amber-500/15 text-foreground font-bold border border-amber-500/30"
                            : "hover:bg-muted/60 text-foreground",
                        )}
                      >
                        <div className="min-w-0">
                          <span className="text-xs font-bold block truncate">
                            {preset.managerName}
                          </span>
                          <span className="text-[10px] text-muted-foreground block truncate">
                            {preset.sectorNames.join(" · ")}
                          </span>
                        </div>
                        <span className="text-[10px] font-bold text-muted-foreground shrink-0 tabular-nums">
                          {preset.onlineCount}/{preset.operatorCount}
                        </span>
                      </AppNavLink>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>
          ))}

        <div className="h-4 w-px bg-border/70 mx-0.5 hidden sm:block" />

        {/* Seletor Multi-Setor (compacto quando o escopo já está nos chips rápidos) */}
        {showSectorDropdown && (
          <Popover open={sectorPopoverOpen} onOpenChange={setSectorPopoverOpen}>
            <SystemTooltip content="Combinar ou alternar entre qualquer setor da operação">
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    "inline-flex items-center gap-1.5 min-h-9 md:min-h-7 px-2.5 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0",
                    isCustomSectorSelection
                      ? "bg-primary/10 text-primary border-primary/30 hover:bg-primary/15"
                      : "bg-card text-muted-foreground border-border hover:text-foreground hover:bg-muted/60",
                  )}
                >
                  <Building2 className="h-3 w-3 shrink-0" />
                  <span className="truncate max-w-[140px]">{sectorButtonLabel}</span>
                  <ChevronDown className="h-3 w-3 opacity-60 shrink-0" />
                </button>
              </PopoverTrigger>
            </SystemTooltip>
            <PopoverContent
              align="start"
              className="w-72 p-0 overflow-hidden border-border bg-popover shadow-xl"
            >
              <div className="p-2.5 border-b border-border/60 bg-muted/20 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold text-foreground flex items-center gap-1.5">
                    <Building2 className="h-3.5 w-3.5 text-primary" />
                    Filtrar Setores
                  </span>
                  <div className="flex items-center gap-2">
                    {catalog.isManager && (
                      <AppNavLink
                        href={buildScopeHref({
                          scope: "managed",
                          scopeSectors: null,
                          scopeManager: null,
                        })}
                        onNavigate={() => {
                          selectManaged();
                          setSectorPopoverOpen(false);
                        }}
                        className="text-[10px] font-bold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        Minha Gestão
                      </AppNavLink>
                    )}
                    {!catalog.isLocked && isFiltered && (
                      <AppNavLink
                        href={buildScopeHref({
                          scope: "all",
                          scopeSectors: null,
                          scopeManager: null,
                        })}
                        onNavigate={() => {
                          selectAll();
                          setSectorPopoverOpen(false);
                        }}
                        className="text-[10px] font-bold text-primary hover:underline cursor-pointer"
                      >
                        Todos
                      </AppNavLink>
                    )}
                  </div>
                </div>
                <div className="relative">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
                  <input
                    type="text"
                    value={sectorSearch}
                    onChange={(e) => setSectorSearch(e.target.value)}
                    placeholder="Buscar setor..."
                    className="h-7 w-full rounded-lg bg-card pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground border border-border outline-none focus:border-primary"
                  />
                  {sectorSearch && (
                    <button
                      type="button"
                      onClick={() => setSectorSearch("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-64 overflow-y-auto scrollbar-thin p-1.5 space-y-0.5">
                {filteredSectors.map((sec) => {
                  const checked = selection.mode !== "all" && selection.sectorIds.includes(sec.id);
                  const isManagedSec = catalog.managedSectorIds.includes(sec.id);
                  return (
                    <label
                      key={sec.id}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition cursor-pointer select-none",
                        checked
                          ? "bg-primary/10 text-foreground font-semibold"
                          : "hover:bg-muted/60 text-foreground/90",
                      )}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Checkbox checked={checked} onCheckedChange={() => toggleSector(sec.id)} />
                        <span className="truncate">{sec.name}</span>
                        {isManagedSec && <Crown className="h-3 w-3 text-amber-500 shrink-0" />}
                      </span>
                      <span className="text-[10px] text-muted-foreground shrink-0 tabular-nums">
                        <span
                          className={
                            sec.onlineOperators > 0
                              ? "text-emerald-600 dark:text-emerald-400 font-bold"
                              : ""
                          }
                        >
                          {sec.onlineOperators}
                        </span>
                        /{sec.totalOperators}
                      </span>
                    </label>
                  );
                })}
                {filteredSectors.length === 0 && (
                  <p className="py-4 text-center text-[11px] text-muted-foreground">
                    Nenhum setor encontrado.
                  </p>
                )}
              </div>
            </PopoverContent>
          </Popover>
        )}

        {/* Seletor de Operador em Cascata (lista apenas operadores dos setores selecionados) */}
        <Popover open={operatorPopoverOpen} onOpenChange={setOperatorPopoverOpen}>
          <SystemTooltip content="Filtrar por um operador específico dentro dos setores selecionados">
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  "inline-flex items-center gap-1.5 min-h-9 md:min-h-7 px-2.5 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0",
                  selectedOperator
                    ? "bg-primary/10 text-primary border-primary/30 hover:bg-primary/15"
                    : "bg-card text-foreground border-border hover:bg-muted/60",
                )}
              >
                {selectedOperator ? (
                  <>
                    <User className="h-3 w-3 shrink-0" />
                    <span className="truncate max-w-[130px]">{selectedOperator.name}</span>
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOperatorId("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.stopPropagation();
                          setOperatorId("");
                        }
                      }}
                      className="rounded-full hover:bg-primary/20 p-0.5 -mr-1"
                    >
                      <X className="h-2.5 w-2.5" />
                    </span>
                  </>
                ) : (
                  <>
                    <Users className="h-3 w-3 shrink-0 text-muted-foreground" />
                    <span>Equipe ({cascadedOperators.length})</span>
                    <span className="text-[9px] font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                      • {onlineInScopeCount} on
                    </span>
                    <ChevronDown className="h-3 w-3 opacity-60 shrink-0" />
                  </>
                )}
              </button>
            </PopoverTrigger>
          </SystemTooltip>
          <PopoverContent
            align="start"
            className="w-72 p-0 overflow-hidden border-border bg-popover shadow-xl"
          >
            <div className="p-2.5 border-b border-border/60 bg-muted/20 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-extrabold text-foreground flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-primary" />
                  Operadores no Escopo ({cascadedOperators.length})
                </span>
                {selection.operatorId && (
                  <button
                    type="button"
                    onClick={() => {
                      setOperatorId("");
                      setOperatorPopoverOpen(false);
                    }}
                    className="text-[10px] font-bold text-primary hover:underline cursor-pointer"
                  >
                    Todos da equipe
                  </button>
                )}
              </div>
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
                <input
                  type="text"
                  value={operatorSearch}
                  onChange={(e) => setOperatorSearch(e.target.value)}
                  placeholder="Buscar operador..."
                  className="h-7 w-full rounded-lg bg-card pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground border border-border outline-none focus:border-primary"
                />
                {operatorSearch && (
                  <button
                    type="button"
                    onClick={() => setOperatorSearch("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-64 overflow-y-auto scrollbar-thin p-1.5 space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setOperatorId("");
                  setOperatorPopoverOpen(false);
                }}
                className={cn(
                  "w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition cursor-pointer",
                  !selection.operatorId
                    ? "bg-primary/10 text-primary font-bold"
                    : "hover:bg-muted/60 text-foreground",
                )}
              >
                <span>Todos da equipe ({cascadedOperators.length})</span>
                {!selection.operatorId && <Check className="h-3.5 w-3.5 shrink-0" />}
              </button>

              {filteredOperators.map((op) => {
                const active = selection.operatorId === op.id;
                return (
                  <button
                    key={op.id}
                    type="button"
                    onClick={() => {
                      setOperatorId(active ? "" : op.id);
                      setOperatorPopoverOpen(false);
                    }}
                    className={cn(
                      "w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition cursor-pointer text-left",
                      active
                        ? "bg-primary/10 text-primary font-bold"
                        : "hover:bg-muted/60 text-foreground",
                    )}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={cn(
                          "h-2 w-2 rounded-full shrink-0",
                          op.isOnline ? "bg-emerald-500" : "bg-muted-foreground/35",
                        )}
                      />
                      <span className="truncate">{op.name}</span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {op.sectorName && (
                        <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-muted text-muted-foreground truncate max-w-[90px]">
                          {op.sectorName}
                        </span>
                      )}
                      {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </span>
                  </button>
                );
              })}

              {filteredOperators.length === 0 && (
                <p className="py-4 text-center text-[11px] text-muted-foreground">
                  Nenhum operador neste escopo.
                </p>
              )}
            </div>
          </PopoverContent>
        </Popover>
      </div>

      {/* Bloco direito: Período Global + Toggles rápidos + Lock Badge + Slot extra */}
      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        {showPeriod && (
          <Popover open={periodPopoverOpen} onOpenChange={setPeriodPopoverOpen}>
            <SystemTooltip
              content={
                resolvedPeriodMeta.previousLabel
                  ? `Período ativo: ${resolvedPeriodMeta.currentLabel} · Comparando automaticamente com ${resolvedPeriodMeta.previousLabel}`
                  : `Período compartilhado entre as abas de Estatísticas: ${resolvedPeriodMeta.currentLabel}`
              }
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 min-h-9 md:min-h-7 px-2.5 rounded-lg text-[11px] font-bold bg-card border border-border hover:border-primary/40 text-foreground transition cursor-pointer"
                >
                  <Calendar className="h-3 w-3 text-primary shrink-0" />
                  <span>{activePeriodLabel}</span>
                  {resolvedPeriodMeta.comparisonBadge && (
                    <span className="hidden lg:inline text-[9px] font-semibold px-1.5 py-0.2 rounded bg-muted text-muted-foreground">
                      {resolvedPeriodMeta.comparisonBadge}
                    </span>
                  )}
                  <ChevronDown className="h-3 w-3 text-muted-foreground opacity-70 shrink-0" />
                </button>
              </PopoverTrigger>
            </SystemTooltip>
            <PopoverContent
              align="end"
              className="w-[340px] max-w-[calc(100vw-1.5rem)] sm:w-[390px] p-2.5 border-border bg-popover shadow-xl"
            >
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <p className="px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                    Períodos Rápidos
                  </p>
                  <div className="space-y-0.5">
                    {periodOptions.map((opt) => {
                      const active = selection.period === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            setPeriod(opt.value);
                            setPeriodPopoverOpen(false);
                          }}
                          className={cn(
                            "w-full flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition cursor-pointer text-left",
                            active
                              ? "bg-primary/12 text-primary font-bold"
                              : "text-foreground hover:bg-muted/60",
                          )}
                        >
                          <span className="truncate">{opt.label}</span>
                          {active && <Check className="h-3 w-3 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1 border-l border-border/60 pl-2.5">
                  <p className="px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                    Mês Fechado (vs. Anterior)
                  </p>
                  <div className="max-h-[250px] overflow-y-auto scrollbar-thin space-y-0.5 pr-0.5">
                    {recentMonths.map((m) => {
                      const active = selection.period === m.value;
                      return (
                        <button
                          key={m.value}
                          type="button"
                          onClick={() => {
                            setPeriod(m.value);
                            setPeriodPopoverOpen(false);
                          }}
                          className={cn(
                            "w-full flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition cursor-pointer text-left",
                            active
                              ? "bg-primary/12 text-primary font-bold"
                              : "text-foreground hover:bg-muted/60",
                          )}
                        >
                          <span className="truncate">
                            {m.shortLabel}
                            {m.isCurrent ? " (atual)" : ""}
                          </span>
                          {active && <Check className="h-3 w-3 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
              {resolvedPeriodMeta.previousLabel && (
                <div className="mt-2 pt-2 border-t border-border/60 px-1 flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>Comparação macro ativa:</span>
                  <strong className="text-foreground">{resolvedPeriodMeta.previousLabel}</strong>
                </div>
              )}
            </PopoverContent>
          </Popover>
        )}

        {showUnassignedToggle && isFiltered && !catalog.isLocked && (
          <SystemTooltip
            content={
              selection.includeUnassigned
                ? "Mostrando também atendimentos na fila geral sem operador e sem setor definido (clique para ocultar)"
                : "Fila geral sem setor está oculta para manter sua visão limpa (clique para incluir)"
            }
          >
            <button
              type="button"
              aria-label="Alternar exibição de atendimentos sem setor"
              onClick={() => setIncludeUnassigned(!selection.includeUnassigned)}
              className={cn(
                "inline-flex items-center justify-center gap-1 min-h-9 min-w-9 md:min-h-7 md:min-w-0 px-2 rounded-lg text-[11px] font-bold border transition cursor-pointer",
                selection.includeUnassigned
                  ? "bg-primary/10 text-primary border-primary/30"
                  : "bg-card text-muted-foreground border-border hover:text-foreground hover:bg-muted/50",
              )}
            >
              <Inbox className="h-3 w-3 shrink-0" />
              <span className="hidden md:inline">Sem setor</span>
            </button>
          </SystemTooltip>
        )}

        {showHideInactive && (
          <SystemTooltip
            content={
              selection.hideInactive
                ? "Ocultando operadores sem atividade no recorte atual (clique para exibir todos)"
                : "Ocultar operadores sem atividade/volume para leitura mais rápida"
            }
          >
            <button
              type="button"
              aria-label="Alternar exibição apenas de operadores ativos"
              onClick={() => setHideInactive(!selection.hideInactive)}
              className={cn(
                "inline-flex items-center justify-center gap-1 min-h-9 min-w-9 md:min-h-7 md:min-w-0 px-2 rounded-lg text-[11px] font-bold border transition cursor-pointer",
                selection.hideInactive
                  ? "bg-primary/10 text-primary border-primary/30"
                  : "bg-card text-muted-foreground border-border hover:text-foreground hover:bg-muted/50",
              )}
            >
              <EyeOff className="h-3 w-3 shrink-0" />
              <span className="hidden md:inline">Só ativos</span>
            </button>
          </SystemTooltip>
        )}

        {catalog.isLocked && (
          <SystemTooltip content="Seu perfil está configurado para visualizar exclusivamente os setores sob sua gestão">
            <span className="inline-flex items-center gap-1 min-h-9 md:min-h-7 px-2 rounded-lg text-[10px] font-extrabold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/25">
              <Lock className="h-3 w-3 shrink-0" />
              <span className="hidden sm:inline">Escopo restrito</span>
            </span>
          </SystemTooltip>
        )}

        {rightSlot}
      </div>
    </div>
  );
};
