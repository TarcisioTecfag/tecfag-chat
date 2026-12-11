import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  GitMerge,
  History,
  LayoutDashboard,
  Loader2,
  Lock,
  Power,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { useChat } from "@/hooks/useChatState";
import { usePermissions } from "@/hooks/usePermissions";
import { getAiPersona } from "@/lib/ai-persona";
import { SystemTooltip } from "@/components/ui/tooltip";
import { MonitorCockpitSkeleton } from "@/components/ui/SystemSkeletons";
import { Switch } from "@/components/ui/switch";
import { AppNavLink, useHorizontalActiveTabScroll } from "@/components/ui/AppNavLink";
import {
  buildAppRoutePath,
  buildUrlWithSearchParams,
  readUrlSearchParam,
  useSyncSearchParamWithState,
} from "@/lib/app-routes";
import { OverviewAndQueueSubtab } from "./OverviewAndQueueSubtab";
import { AttributionAndDeparaSubtab } from "./AttributionAndDeparaSubtab";
import { CwrClassificationSubtab } from "./CwrClassificationSubtab";
import { SanitationQueueSubtab } from "./SanitationQueueSubtab";
import { BackfillSubtab } from "./BackfillSubtab";
import { SettingsSubtab } from "./SettingsSubtab";
import type {
  BackfillJobType,
  MarketingAuditOverviewResponse,
  MarketingAuditSettingsPatch,
  MarketingAuditSettingsResponse,
  MarketingAuditSettingsSectionId,
  MarketingAuditSubtabId,
} from "./types";

export function MarketingAuditTab() {
  const { tenant } = useChat();
  const { canManageMarketingAudit } = usePermissions();

  const persona = useMemo(() => (tenant ? getAiPersona(tenant) : null), [tenant]);
  const aiPersonaName = persona?.name || "Assistente IA";

  const MARKETING_AUDIT_SUBTABS: readonly MarketingAuditSubtabId[] = [
    "overview",
    "attribution",
    "classification",
    "sanitation",
    "backfill",
    "settings",
  ];
  const MARKETING_AUDIT_SETTINGS_SECTIONS: readonly MarketingAuditSettingsSectionId[] = [
    "general",
    "attribution_depara",
    "cwr_triggers",
    "integrations",
  ];
  const MARKETING_AUDIT_BACKFILL_TYPES: readonly BackfillJobType[] = [
    "cwr_classification",
    "rd_wa_attribution",
  ];

  const [activeSubtab, setActiveSubtab] = useState<MarketingAuditSubtabId>(
    () =>
      readUrlSearchParam<MarketingAuditSubtabId>("subtab", {
        allowed: MARKETING_AUDIT_SUBTABS,
        fallback: "overview",
      }) || "overview",
  );
  const subtabsScrollRef = useHorizontalActiveTabScroll<HTMLDivElement>(activeSubtab);
  const [settingsSection, setSettingsSection] = useState<MarketingAuditSettingsSectionId>(
    () =>
      readUrlSearchParam<MarketingAuditSettingsSectionId>("section", {
        allowed: MARKETING_AUDIT_SETTINGS_SECTIONS,
        fallback: "general",
      }) || "general",
  );
  const [backfillPreferredType, setBackfillPreferredType] = useState<BackfillJobType>(
    () =>
      readUrlSearchParam<BackfillJobType>("job", {
        allowed: MARKETING_AUDIT_BACKFILL_TYPES,
        fallback: "cwr_classification",
      }) || "cwr_classification",
  );

  useSyncSearchParamWithState<MarketingAuditSubtabId>("subtab", activeSubtab, setActiveSubtab, {
    defaultValue: "overview",
    allowed: MARKETING_AUDIT_SUBTABS,
  });
  useSyncSearchParamWithState<MarketingAuditSettingsSectionId>(
    "section",
    activeSubtab === "settings" ? settingsSection : null,
    setSettingsSection,
    {
      defaultValue: "general",
      allowed: MARKETING_AUDIT_SETTINGS_SECTIONS,
      enabled: activeSubtab === "settings",
    },
  );

  const [overview, setOverview] = useState<MarketingAuditOverviewResponse | null>(null);
  const [settingsBundle, setSettingsBundle] = useState<MarketingAuditSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activatingOneClick, setActivatingOneClick] = useState(false);
  const [togglingEnabled, setTogglingEnabled] = useState(false);

  const fetchAll = useCallback(async (isManualRefresh = false) => {
    if (isManualRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [ovRes, setRes] = await Promise.all([
        fetch("/api/gestao/marketing-audit/overview", { credentials: "include" }),
        fetch("/api/gestao/marketing-audit/settings", { credentials: "include" }),
      ]);

      if (!ovRes.ok) {
        const errData = await ovRes.json().catch(() => ({}));
        throw new Error(
          errData?.error || "Não foi possível carregar a visão geral da Auditoria MKT.",
        );
      }

      const ovData: MarketingAuditOverviewResponse = await ovRes.json();
      setOverview(ovData);

      if (setRes.ok) {
        const setData: MarketingAuditSettingsResponse = await setRes.json();
        setSettingsBundle(setData);
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Erro ao carregar o painel de Auditoria MKT.",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll(false);
  }, [fetchAll]);

  const handleSaveSettings = useCallback(
    async (patch: MarketingAuditSettingsPatch): Promise<boolean> => {
      if (!canManageMarketingAudit) {
        toast.error("Permissão insuficiente para alterar configurações da Auditoria MKT.");
        return false;
      }
      try {
        const res = await fetch("/api/gestao/marketing-audit/settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(patch),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data?.error || "Não foi possível salvar as configurações.");
          return false;
        }
        toast.success("Configurações da Auditoria MKT atualizadas.");
        await fetchAll(true);
        return true;
      } catch {
        toast.error("Erro de conexão ao salvar configurações.");
        return false;
      }
    },
    [canManageMarketingAudit, fetchAll],
  );

  const handleActivateOneClick = async (seedRules: boolean) => {
    if (!canManageMarketingAudit) return;
    setActivatingOneClick(true);
    try {
      const patchRes = await fetch("/api/gestao/marketing-audit/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          enabled: true,
          attributionEnabled: true,
          cwrClassificationEnabled: true,
          provisionCwrFields: true,
        }),
      });
      const patchData = await patchRes.json().catch(() => ({}));
      if (!patchRes.ok) {
        toast.error(patchData?.error || "Erro ao ativar Auditoria MKT e provisionar campos CWR.");
        return;
      }

      if (seedRules) {
        const seedRes = await fetch("/api/gestao/marketing-audit/depara-rules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ action: "seed_defaults" }),
        });
        if (!seedRes.ok) {
          toast.warning(
            "Auditoria MKT ativada e campos CWR criados, mas não foi possível carregar as regras padrão agora.",
          );
        } else {
          toast.success(
            "Auditoria MKT ativada! Campos CWR criados e regras De-Para padrão carregadas.",
          );
        }
      } else {
        toast.success("Auditoria MKT ativada e campos CWR criados!");
      }

      await fetchAll(true);
    } catch {
      toast.error("Erro de conexão ao ativar Auditoria MKT.");
    } finally {
      setActivatingOneClick(false);
    }
  };

  const handleToggleGlobalEnabled = async (nextEnabled: boolean) => {
    if (!canManageMarketingAudit) return;
    setTogglingEnabled(true);
    try {
      await handleSaveSettings({ enabled: nextEnabled });
    } finally {
      setTogglingEnabled(false);
    }
  };

  const navigateToSettings = useCallback((section: MarketingAuditSettingsSectionId) => {
    setSettingsSection(section);
    setActiveSubtab("settings");
  }, []);

  const navigateToBackfill = useCallback((preferredType?: BackfillJobType) => {
    if (preferredType) setBackfillPreferredType(preferredType);
    setActiveSubtab("backfill");
  }, []);

  const settings = settingsBundle?.settings ?? overview?.settings ?? null;
  const isEnabled = Boolean(settings?.enabled);
  const pendingAttr = overview?.kpis?.pendingAttributionReviews ?? 0;
  const pendingCwr = overview?.kpis?.pendingClassificationReviews ?? 0;
  const activeBackfills = overview?.kpis?.activeBackfillJobsCount ?? 0;

  const subtabs: Array<{
    id: MarketingAuditSubtabId;
    label: string;
    tooltip: string;
    icon: React.ElementType;
    badge?: number;
    badgeTone?: "warning" | "primary";
  }> = [
    {
      id: "overview",
      label: "Resumo",
      tooltip: "Visão geral separada das duas frentes e guia rápido de cada aba",
      icon: LayoutDashboard,
    },
    {
      id: "attribution",
      label: "Campanhas & Duplicidades",
      tooltip:
        "Painel operacional RD Marketing × WhatsApp: origem, campanha, unificação de contatos duplicados e fila de revisão",
      icon: GitMerge,
      badge: pendingAttr > 0 ? pendingAttr : undefined,
      badgeTone: "warning",
    },
    {
      id: "classification",
      label: "Semi × Personnalité",
      tooltip: `Painel operacional do Funil CWR: classificação automática via ${aiPersonaName}, travas individuais e fila de revisão`,
      icon: Sparkles,
      badge: pendingCwr > 0 ? pendingCwr : undefined,
      badgeTone: "warning",
    },
    {
      id: "sanitation",
      label: "Saneamento",
      tooltip:
        "Fila somente leitura de cards parados no setor errado dentro da carteira de cada vendedor (N6)",
      icon: AlertTriangle,
    },
    {
      id: "backfill",
      label: "Preencher Passado",
      tooltip:
        "Preenchimento retroativo dos cards antigos em 2 passos seguros (simulação antes de aplicar no CRM)",
      icon: History,
      badge: activeBackfills > 0 ? activeBackfills : undefined,
      badgeTone: "primary",
    },
    {
      id: "settings",
      label: "Configurações",
      tooltip:
        "Aba dedicada para ajustar o motor, tabela De-Para, gatilhos automáticos e integrações (API, Webhooks e MCP)",
      icon: Settings2,
    },
  ];

  if (loading && !overview) {
    return <MonitorCockpitSkeleton cards={6} />;
  }

  if (error && !overview) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 py-16 px-4 text-center">
        <div className="h-11 w-11 rounded-2xl bg-destructive/12 text-destructive border border-destructive/25 flex items-center justify-center">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <div className="space-y-1 max-w-md">
          <h3 className="text-sm font-extrabold text-foreground">Erro ao carregar Auditoria MKT</h3>
          <p className="text-xs text-muted-foreground">{error}</p>
        </div>
        <SystemTooltip content="Tentar carregar novamente os dados da Auditoria MKT">
          <button
            type="button"
            onClick={() => void fetchAll(false)}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Tentar novamente</span>
          </button>
        </SystemTooltip>
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden gap-3">
      {/* Cabeçalho Principal */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-1">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-extrabold text-foreground truncate">Auditoria MKT</h2>
              <SystemTooltip
                content={
                  isEnabled
                    ? "O módulo está ligado e processando leads novos automaticamente conforme as regras configuradas"
                    : "O módulo está desligado — nenhuma automação de atribuição ou classificação está rodando"
                }
              >
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                    isEnabled
                      ? "bg-primary/10 text-primary border-primary/25"
                      : "bg-muted text-muted-foreground border-border"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      isEnabled ? "bg-primary" : "bg-muted-foreground/60"
                    }`}
                  />
                  {isEnabled ? "Ativo" : "Desativado"}
                </span>
              </SystemTooltip>
              {!canManageMarketingAudit && (
                <SystemTooltip content="Seu grupo pode consultar os dados, mas apenas gestores autorizados podem aprovar itens ou alterar configurações">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted border border-border text-[10px] font-bold text-muted-foreground">
                    <Lock className="h-2.5 w-2.5" />
                    Somente visualização
                  </span>
                </SystemTooltip>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground truncate">
              Separação clara entre campanhas/duplicidades (RD × WhatsApp), classificação Semi ×
              Personnalité (CWR) e configurações
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canManageMarketingAudit && (
            <SystemTooltip
              content={
                isEnabled
                  ? "Desligar temporariamente as automações da Auditoria MKT (mantém todo o histórico salvo)"
                  : "Ligar as automações da Auditoria MKT para esta empresa"
              }
            >
              <div className="inline-flex items-center gap-2 min-h-9 md:min-h-8 px-2.5 rounded-xl border border-border bg-muted/30">
                <Power
                  className={`h-3.5 w-3.5 ${isEnabled ? "text-primary" : "text-muted-foreground"}`}
                />
                <span className="text-[11px] font-bold text-foreground hidden sm:inline">
                  {isEnabled ? "Ligado" : "Desligado"}
                </span>
                <Switch
                  checked={isEnabled}
                  disabled={togglingEnabled || activatingOneClick}
                  onCheckedChange={(v) => void handleToggleGlobalEnabled(v)}
                />
              </div>
            </SystemTooltip>
          )}

          <SystemTooltip content="Recarregar números, filas e configurações agora">
            <button
              type="button"
              aria-label="Atualizar Auditoria MKT"
              disabled={refreshing}
              onClick={() => void fetchAll(true)}
              className="inline-flex items-center gap-1.5 min-h-9 md:min-h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin text-primary" : ""}`}
              />
              <span className="hidden sm:inline">Atualizar</span>
            </button>
          </SystemTooltip>
        </div>
      </div>

      {/* Aviso quando o módulo está desativado */}
      {!isEnabled && (
        <div className="shrink-0 rounded-2xl border border-border border-l-2 border-l-primary bg-muted/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertTriangle className="h-4 w-4 text-primary shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <p className="text-xs font-extrabold text-foreground">
                A Auditoria MKT está desativada no momento
              </p>
              <p className="text-[11px] text-muted-foreground leading-snug">
                Enquanto estiver desligada, nenhuma atribuição automática RD × WhatsApp ou
                classificação Semi × Personnalité pelo {aiPersonaName} será executada. Ative abaixo
                para criar os 2 campos no CRM e carregar as regras De-Para padrão.
              </p>
            </div>
          </div>

          {canManageMarketingAudit && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <SystemTooltip content="Liga o módulo, cria os 2 campos CWR no CRM e carrega as regras De-Para padrão sem duplicar existentes">
                <button
                  type="button"
                  disabled={activatingOneClick}
                  onClick={() => void handleActivateOneClick(true)}
                  className="inline-flex items-center gap-1.5 min-h-10 md:min-h-8 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {activatingOneClick ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  <span>Ativar + Criar Campos + Carregar Regras</span>
                </button>
              </SystemTooltip>
              <SystemTooltip content="Liga o módulo e cria os 2 campos CWR sem mexer na tabela De-Para">
                <button
                  type="button"
                  disabled={activatingOneClick}
                  onClick={() => void handleActivateOneClick(false)}
                  className="inline-flex items-center gap-1 min-h-10 md:min-h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                >
                  <span>Só Ativar</span>
                </button>
              </SystemTooltip>
            </div>
          )}
        </div>
      )}

      {/* Barra das 5 Abas (padrão visual do MonitorView) */}
      <div
        ref={subtabsScrollRef}
        className="shrink-0 flex items-center gap-1 p-1 rounded-2xl border border-border bg-muted/30 overflow-x-auto scrollbar-none"
      >
        {subtabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeSubtab === tab.id;
          return (
            <SystemTooltip key={tab.id} content={tab.tooltip}>
              <AppNavLink
                href={buildUrlWithSearchParams(
                  buildAppRoutePath("monitor", { tabId: "marketing_audit" }),
                  { subtab: tab.id === "overview" ? null : tab.id },
                )}
                isActive={active}
                data-active-tab={active ? "true" : undefined}
                onNavigate={() => setActiveSubtab(tab.id)}
                className={`inline-flex items-center gap-1.5 min-h-10 md:min-h-7 px-3 py-1.5 rounded-xl text-xs font-semibold transition shrink-0 whitespace-nowrap cursor-pointer ${
                  active
                    ? "bg-primary text-primary-foreground shadow-soft font-bold"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/70"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span
                    className={`ml-0.5 h-4 min-w-4 px-1 rounded-full text-[9px] font-extrabold flex items-center justify-center tabular-nums ${
                      active
                        ? "bg-white/25 text-primary-foreground"
                        : tab.badgeTone === "warning"
                          ? "bg-warning/20 text-warning border border-warning/35"
                          : "bg-primary/15 text-primary"
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </AppNavLink>
            </SystemTooltip>
          );
        })}
      </div>

      {/* Área de Conteúdo (rolagem única limpa, sem scrollbar nativa) */}
      <div key={activeSubtab} className="flex-1 min-h-0 overflow-y-auto scrollbar-none pr-0.5 ui-tab-enter">
        {activeSubtab === "overview" && (
          <OverviewAndQueueSubtab
            overview={overview}
            aiPersonaName={aiPersonaName}
            onNavigateSubtab={setActiveSubtab}
            onNavigateSettings={navigateToSettings}
            onNavigateBackfill={navigateToBackfill}
          />
        )}

        {activeSubtab === "attribution" && (
          <AttributionAndDeparaSubtab
            canManage={canManageMarketingAudit}
            aiPersonaName={aiPersonaName}
            onRefreshOverview={() => void fetchAll(true)}
            onOpenSettings={() => navigateToSettings("attribution_depara")}
          />
        )}

        {activeSubtab === "classification" && (
          <CwrClassificationSubtab
            cwrDistribution={overview?.kpis?.cwrDistribution}
            canManage={canManageMarketingAudit}
            aiPersonaName={aiPersonaName}
            onRefreshOverview={() => void fetchAll(true)}
            onOpenSettings={() => navigateToSettings("cwr_triggers")}
          />
        )}

        {activeSubtab === "sanitation" && <SanitationQueueSubtab />}

        {activeSubtab === "backfill" && (
          <BackfillSubtab
            pipelines={settingsBundle?.pipelines || []}
            canManage={canManageMarketingAudit}
            initialJobType={backfillPreferredType}
            onRefreshOverview={() => void fetchAll(true)}
          />
        )}

        {activeSubtab === "settings" && (
          <SettingsSubtab
            activeSection={settingsSection}
            onSectionChange={setSettingsSection}
            settings={settings}
            cwrFieldsProvisioned={overview?.cwrFieldsProvisioned ?? null}
            rdFlows={settingsBundle?.rdFlows || []}
            pipelines={settingsBundle?.pipelines || []}
            canManage={canManageMarketingAudit}
            aiPersonaName={aiPersonaName}
            onSaveSettings={handleSaveSettings}
            onRefreshOverview={() => void fetchAll(true)}
          />
        )}
      </div>
    </div>
  );
}
