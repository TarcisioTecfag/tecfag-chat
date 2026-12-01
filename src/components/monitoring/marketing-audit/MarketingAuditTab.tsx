import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  GitMerge,
  Globe,
  LayoutDashboard,
  Loader2,
  Lock,
  Power,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { useChat } from "@/hooks/useChatState";
import { usePermissions } from "@/hooks/usePermissions";
import { getAiPersona } from "@/lib/ai-persona";
import { SystemTooltip } from "@/components/ui/tooltip";
import { Switch } from "@/components/ui/switch";
import { OverviewAndQueueSubtab } from "./OverviewAndQueueSubtab";
import { AttributionAndDeparaSubtab } from "./AttributionAndDeparaSubtab";
import { CwrClassificationSubtab } from "./CwrClassificationSubtab";
import { BackfillSubtab } from "./BackfillSubtab";
import { BiIntegrationsSubtab } from "./BiIntegrationsSubtab";
import type {
  MarketingAuditOverviewResponse,
  MarketingAuditSettingsPatch,
  MarketingAuditSettingsResponse,
  MarketingAuditSubtabId,
} from "./types";

export function MarketingAuditTab() {
  const { tenant } = useChat();
  const { canManageMarketingAudit } = usePermissions();

  const persona = useMemo(() => (tenant ? getAiPersona(tenant) : null), [tenant]);
  const aiPersonaName = persona?.name || "Assistente IA";

  const [activeSubtab, setActiveSubtab] = useState<MarketingAuditSubtabId>("overview");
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
            "Auditoria MKT ativada e campos CWR provisionados, mas não foi possível carregar as 12 regras padrão agora.",
          );
        } else {
          toast.success(
            "Auditoria MKT ativada! Campos CWR provisionados e 12 regras De-Para carregadas.",
          );
        }
      } else {
        toast.success("Auditoria MKT ativada e campos CWR provisionados!");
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

  const settings = settingsBundle?.settings ?? overview?.settings ?? null;
  const isEnabled = Boolean(settings?.enabled);
  const pendingCount = overview?.kpis?.totalPendingReviews ?? 0;
  const activeBackfills = overview?.kpis?.activeBackfillJobsCount ?? 0;

  const subtabs: Array<{
    id: MarketingAuditSubtabId;
    label: string;
    icon: React.ElementType;
    badge?: number;
    badgeTone?: "amber" | "primary";
  }> = [
    {
      id: "overview",
      label: "Visão Geral & Fila",
      icon: LayoutDashboard,
      badge: pendingCount > 0 ? pendingCount : undefined,
      badgeTone: "amber",
    },
    {
      id: "attribution",
      label: "Atribuição & De-Para",
      icon: GitMerge,
    },
    {
      id: "classification",
      label: "Classificação CWR",
      icon: Sparkles,
    },
    {
      id: "backfill",
      label: "Backfill Histórico",
      icon: Database,
      badge: activeBackfills > 0 ? activeBackfills : undefined,
      badgeTone: "primary",
    },
    {
      id: "bi",
      label: "BI & Integrações",
      icon: Globe,
    },
  ];

  if (loading && !overview) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 py-16 text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <p className="text-xs font-semibold">Carregando cockpit de Auditoria MKT...</p>
      </div>
    );
  }

  if (error && !overview) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 py-16 px-4 text-center">
        <div className="h-11 w-11 rounded-2xl bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <div className="space-y-1 max-w-md">
          <h3 className="text-sm font-extrabold text-foreground">Erro ao carregar Auditoria MKT</h3>
          <p className="text-xs text-muted-foreground">{error}</p>
        </div>
        <button
          type="button"
          onClick={() => void fetchAll(false)}
          className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Tentar novamente</span>
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden gap-3">
      {/* Top Cockpit Bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-1">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 rounded-xl bg-primary/12 text-primary flex items-center justify-center shrink-0">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-extrabold text-foreground truncate">
                Auditoria MKT · Atribuição &amp; Classificação CWR
              </h2>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${
                  isEnabled
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                    : "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isEnabled ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
                {isEnabled ? "Motor Ativo" : "Desativado (Opt-in)"}
              </span>
              {!canManageMarketingAudit && (
                <SystemTooltip content="Seu grupo possui permissão de visualização somente leitura na Auditoria MKT">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted border border-border text-[10px] font-bold text-muted-foreground">
                    <Lock className="h-2.5 w-2.5" />
                    Somente leitura
                  </span>
                </SystemTooltip>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground truncate">
              Correlação RD × WhatsApp, regras De-Para, classificação SEMI/Personnalité via{" "}
              {aiPersonaName} e backfill histórico auditável
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {canManageMarketingAudit && (
            <SystemTooltip
              content={
                isEnabled
                  ? "Desativar o motor de Auditoria MKT para esta empresa (interrompe automações mantendo o histórico)"
                  : "Ativar o motor de Auditoria MKT para esta empresa"
              }
            >
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border border-border bg-muted/25">
                <Power
                  className={`h-3.5 w-3.5 ${
                    isEnabled ? "text-emerald-500" : "text-muted-foreground"
                  }`}
                />
                <span className="text-[11px] font-bold text-foreground hidden sm:inline">
                  {isEnabled ? "Ativo" : "Inativo"}
                </span>
                <Switch
                  checked={isEnabled}
                  disabled={togglingEnabled || activatingOneClick}
                  onCheckedChange={(v) => void handleToggleGlobalEnabled(v)}
                />
              </div>
            </SystemTooltip>
          )}

          <SystemTooltip content="Atualizar métricas e configurações da Auditoria MKT">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void fetchAll(true)}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Atualizar</span>
            </button>
          </SystemTooltip>
        </div>
      </div>

      {/* Global Opt-in Banner when Disabled */}
      {!isEnabled && (
        <div className="shrink-0 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-300 shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <p className="text-xs font-extrabold text-amber-900 dark:text-amber-100">
                Auditoria MKT está desativada para esta empresa (modo seguro opt-in)
              </p>
              <p className="text-[11px] text-amber-800/90 dark:text-amber-200/90 leading-snug">
                Nenhuma atribuição automática RD × WhatsApp ou reavaliação CWR via {aiPersonaName}{" "}
                está sendo executada. Ative em 1 clique para provisionar os campos{" "}
                <strong>SEMI - PERSONNALITÉ</strong> e <strong>MÁQUINA DE INTERESSE</strong> e
                carregar as 12 regras padrão De-Para.
              </p>
            </div>
          </div>

          {canManageMarketingAudit && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <SystemTooltip content="Ativa o módulo, provisiona os campos CWR no CRM e carrega as 12 regras De-Para padrão de forma idempotente">
                <button
                  type="button"
                  disabled={activatingOneClick}
                  onClick={() => void handleActivateOneClick(true)}
                  className="inline-flex items-center gap-1.5 h-8.5 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {activatingOneClick ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  <span>Ativar + Provisionar CWR + 12 Regras</span>
                </button>
              </SystemTooltip>
              <button
                type="button"
                disabled={activatingOneClick}
                onClick={() => void handleActivateOneClick(false)}
                className="inline-flex items-center gap-1 h-8.5 px-3 rounded-xl border border-amber-600/35 bg-card/80 hover:bg-card text-amber-900 dark:text-amber-100 text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                <span>Só Ativar &amp; Provisionar</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* 5 Internal Sub-tabs */}
      <div className="shrink-0 flex items-center gap-1.5 p-1 rounded-2xl border border-border bg-muted/30 overflow-x-auto scrollbar-none">
        {subtabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeSubtab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSubtab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 whitespace-nowrap cursor-pointer ${
                active
                  ? "bg-card text-foreground shadow-2xs border border-border"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/60 border border-transparent"
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${active ? "text-primary" : ""}`} />
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge > 0 && (
                <span
                  className={`ml-0.5 h-4 min-w-4 px-1 rounded-full text-[9px] font-extrabold flex items-center justify-center tabular-nums ${
                    tab.badgeTone === "amber"
                      ? "bg-amber-500 text-white"
                      : "bg-primary text-primary-foreground"
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Scrollable Sub-tab Body */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-1 scrollbar-thin">
        {activeSubtab === "overview" && (
          <OverviewAndQueueSubtab
            overview={overview}
            canManage={canManageMarketingAudit}
            aiPersonaName={aiPersonaName}
            onRefreshOverview={() => void fetchAll(true)}
            onNavigateSubtab={setActiveSubtab}
          />
        )}

        {activeSubtab === "attribution" && (
          <AttributionAndDeparaSubtab
            settings={settings}
            rdFlows={settingsBundle?.rdFlows || []}
            canManage={canManageMarketingAudit}
            onSaveSettings={handleSaveSettings}
            onRefreshOverview={() => void fetchAll(true)}
          />
        )}

        {activeSubtab === "classification" && (
          <CwrClassificationSubtab
            settings={settings}
            cwrFieldsProvisioned={overview?.cwrFieldsProvisioned ?? null}
            pipelines={settingsBundle?.pipelines || []}
            canManage={canManageMarketingAudit}
            aiPersonaName={aiPersonaName}
            onSaveSettings={handleSaveSettings}
            onRefreshOverview={() => void fetchAll(true)}
          />
        )}

        {activeSubtab === "backfill" && (
          <BackfillSubtab
            pipelines={settingsBundle?.pipelines || []}
            canManage={canManageMarketingAudit}
            onRefreshOverview={() => void fetchAll(true)}
          />
        )}

        {activeSubtab === "bi" && <BiIntegrationsSubtab aiPersonaName={aiPersonaName} />}
      </div>
    </div>
  );
}
