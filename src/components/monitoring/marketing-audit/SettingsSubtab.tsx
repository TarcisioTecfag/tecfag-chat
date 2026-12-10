import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FlaskConical,
  GitMerge,
  Globe,
  HelpCircle,
  Layers,
  Loader2,
  Pencil,
  Plus,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildAppRoutePath, buildUrlWithSearchParams } from "@/lib/app-routes";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BiIntegrationsSubtab } from "./BiIntegrationsSubtab";
import {
  NO_SPIN_NUMBER_CLASS,
  type CwrFieldsProvisionedInfo,
  type DeparaSimulateResponse,
  type MarketingAuditSettingsDto,
  type MarketingAuditSettingsPatch,
  type MarketingAuditSettingsSectionId,
  type MarketingPhraseDeparaRuleDto,
  type PhraseDeparaRuleType,
  type PipelineOptionDto,
  type RdFlowOptionDto,
} from "./types";

interface SettingsSubtabProps {
  activeSection: MarketingAuditSettingsSectionId;
  onSectionChange: (section: MarketingAuditSettingsSectionId) => void;
  settings: MarketingAuditSettingsDto | null;
  cwrFieldsProvisioned: CwrFieldsProvisionedInfo | null;
  rdFlows: RdFlowOptionDto[];
  pipelines: PipelineOptionDto[];
  canManage: boolean;
  aiPersonaName: string;
  onSaveSettings: (patch: MarketingAuditSettingsPatch) => Promise<boolean>;
  onRefreshOverview: () => void;
}

interface RuleFormState {
  id: string | null;
  phrase: string;
  ruleType: PhraseDeparaRuleType;
  primaryCampaign: string;
  secondaryCampaign: string;
  rdFlowIds: string[];
  fixedSource: string;
  ambiguousRequiresReview: boolean;
  priority: number;
  enabled: boolean;
  notes: string;
}

const EMPTY_RULE_FORM: RuleFormState = {
  id: null,
  phrase: "",
  ruleType: "rd_conversion",
  primaryCampaign: "",
  secondaryCampaign: "",
  rdFlowIds: [],
  fixedSource: "",
  ambiguousRequiresReview: false,
  priority: 100,
  enabled: true,
  notes: "",
};

const CONFIDENCE_OPTIONS = [
  { value: "70", label: "70% — Mais permissivo (mais automático)" },
  { value: "75", label: "75% — Moderado" },
  { value: "80", label: "80% — Equilibrado" },
  { value: "85", label: "85% — Recomendado (padrão)" },
  { value: "90", label: "90% — Rigoroso (revisa mais casos)" },
  { value: "95", label: "95% — Máximo rigor" },
];

export function SettingsSubtab({
  activeSection,
  onSectionChange,
  settings,
  cwrFieldsProvisioned,
  rdFlows: initialRdFlows,
  pipelines,
  canManage,
  aiPersonaName,
  onSaveSettings,
  onRefreshOverview,
}: SettingsSubtabProps) {
  // ── Geral ───────────────────────────────────────────────────────────────────
  const [provisioningFields, setProvisioningFields] = useState(false);

  // ── Atribuição & De-Para ────────────────────────────────────────────────────
  const [attributionEnabled, setAttributionEnabled] = useState(
    settings?.attributionEnabled ?? true,
  );
  const [attributionAutoMerge, setAttributionAutoMerge] = useState(
    settings?.attributionAutoMerge ?? true,
  );
  const [windowBeforeSeconds, setWindowBeforeSeconds] = useState(
    settings?.windowBeforeSeconds ?? 30,
  );
  const [windowAfterSeconds, setWindowAfterSeconds] = useState(settings?.windowAfterSeconds ?? 180);
  const [delayedRdLookbackMinutes, setDelayedRdLookbackMinutes] = useState(
    settings?.delayedRdLookbackMinutes ?? 60,
  );
  const [savingAttr, setSavingAttr] = useState(false);

  // Regras De-Para
  const [rules, setRules] = useState<MarketingPhraseDeparaRuleDto[]>([]);
  const [rdFlows, setRdFlows] = useState<RdFlowOptionDto[]>(initialRdFlows);
  const [loadingRules, setLoadingRules] = useState(false);
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [ruleSearch, setRuleSearch] = useState("");
  const [seedingDefaults, setSeedingDefaults] = useState(false);
  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState<RuleFormState>(EMPTY_RULE_FORM);
  const [savingRule, setSavingRule] = useState(false);
  const [flowPickerSearch, setFlowPickerSearch] = useState("");
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);

  // Simulador
  const [simText, setSimText] = useState("");
  const [simulating, setSimulating] = useState(false);
  const [simResult, setSimResult] = useState<DeparaSimulateResponse | null>(null);

  // ── Classificação CWR & Gatilhos ────────────────────────────────────────────
  const [cwrEnabled, setCwrEnabled] = useState(settings?.cwrClassificationEnabled ?? true);
  const [confidenceThresholdPct, setConfidenceThresholdPct] = useState(
    String(Math.round((settings?.cwrConfidenceThreshold ?? 0.85) * 100)),
  );
  const [triggerValue, setTriggerValue] = useState(settings?.triggerOnValueChange ?? true);
  const [triggerProducts, setTriggerProducts] = useState(settings?.triggerOnProductsChange ?? true);
  const [triggerOwner, setTriggerOwner] = useState(settings?.triggerOnOwnerChange ?? true);
  const [triggerWon, setTriggerWon] = useState(settings?.triggerOnDealWon ?? true);
  const [debounceSec, setDebounceSec] = useState(settings?.reevalDebounceSeconds ?? 20);
  const [bulkThreshold, setBulkThreshold] = useState(settings?.bulkIgnoreThreshold ?? 10);
  const [cwrPipelineId, setCwrPipelineId] = useState(settings?.cwrPipelineId || "");
  const [savingCwr, setSavingCwr] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setAttributionEnabled(settings.attributionEnabled);
    setAttributionAutoMerge(settings.attributionAutoMerge);
    setWindowBeforeSeconds(settings.windowBeforeSeconds);
    setWindowAfterSeconds(settings.windowAfterSeconds);
    setDelayedRdLookbackMinutes(settings.delayedRdLookbackMinutes);
    setCwrEnabled(settings.cwrClassificationEnabled);
    setConfidenceThresholdPct(String(Math.round((settings.cwrConfidenceThreshold ?? 0.85) * 100)));
    setTriggerValue(settings.triggerOnValueChange);
    setTriggerProducts(settings.triggerOnProductsChange);
    setTriggerOwner(settings.triggerOnOwnerChange);
    setTriggerWon(settings.triggerOnDealWon);
    setDebounceSec(settings.reevalDebounceSeconds);
    setBulkThreshold(settings.bulkIgnoreThreshold);
    setCwrPipelineId(settings.cwrPipelineId || "");
  }, [settings]);

  useEffect(() => {
    if (initialRdFlows.length > 0 && rdFlows.length === 0) {
      setRdFlows(initialRdFlows);
    }
  }, [initialRdFlows, rdFlows.length]);

  const fetchRules = useCallback(async () => {
    setLoadingRules(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/depara-rules", {
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível carregar as regras De-Para.");
        return;
      }
      setRules(Array.isArray(data?.rules) ? data.rules : []);
      if (Array.isArray(data?.rdFlows) && data.rdFlows.length > 0) {
        setRdFlows(data.rdFlows);
      }
      setRulesLoaded(true);
    } catch {
      toast.error("Erro de conexão ao carregar regras De-Para.");
    } finally {
      setLoadingRules(false);
    }
  }, []);

  useEffect(() => {
    if (activeSection === "attribution_depara" && !rulesLoaded) {
      void fetchRules();
    }
  }, [activeSection, rulesLoaded, fetchRules]);

  const flowNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of rdFlows) map.set(f.id, f.name);
    return map;
  }, [rdFlows]);

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        r.phrase.toLowerCase().includes(q) ||
        r.primaryCampaign.toLowerCase().includes(q) ||
        (r.secondaryCampaign || "").toLowerCase().includes(q) ||
        (r.fixedSource || "").toLowerCase().includes(q),
    );
  }, [rules, ruleSearch]);

  const filteredFlowsForPicker = useMemo(() => {
    const q = flowPickerSearch.trim().toLowerCase();
    if (!q) return rdFlows;
    return rdFlows.filter(
      (f) => f.name.toLowerCase().includes(q) || f.id.toLowerCase().includes(q),
    );
  }, [rdFlows, flowPickerSearch]);

  const handleProvisionFields = async () => {
    if (!canManage) return;
    setProvisioningFields(true);
    try {
      const ok = await onSaveSettings({ provisionCwrFields: true });
      if (ok) {
        toast.success("Campos SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE prontos no CRM!");
      }
    } finally {
      setProvisioningFields(false);
    }
  };

  const handleSaveAttributionConfig = async () => {
    if (!canManage) return;
    setSavingAttr(true);
    try {
      await onSaveSettings({
        attributionEnabled,
        attributionAutoMerge,
        windowBeforeSeconds: Math.max(0, Math.min(600, Number(windowBeforeSeconds) || 30)),
        windowAfterSeconds: Math.max(10, Math.min(3600, Number(windowAfterSeconds) || 180)),
        delayedRdLookbackMinutes: Math.max(
          1,
          Math.min(1440, Number(delayedRdLookbackMinutes) || 60),
        ),
      });
    } finally {
      setSavingAttr(false);
    }
  };

  const handleSaveCwrConfig = async () => {
    if (!canManage) return;
    setSavingCwr(true);
    try {
      const clampedPct = Math.max(50, Math.min(100, Number(confidenceThresholdPct) || 85));
      await onSaveSettings({
        cwrClassificationEnabled: cwrEnabled,
        cwrConfidenceThreshold: Number((clampedPct / 100).toFixed(2)),
        triggerOnValueChange: triggerValue,
        triggerOnProductsChange: triggerProducts,
        triggerOnOwnerChange: triggerOwner,
        triggerOnDealWon: triggerWon,
        reevalDebounceSeconds: Math.max(0, Math.min(600, Number(debounceSec) || 20)),
        bulkIgnoreThreshold: Math.max(1, Math.min(500, Number(bulkThreshold) || 10)),
        cwrPipelineId: cwrPipelineId || null,
      });
    } finally {
      setSavingCwr(false);
    }
  };

  const handleSeedDefaults = async () => {
    if (!canManage) return;
    setSeedingDefaults(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/depara-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "seed_defaults" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível carregar as regras padrão.");
        return;
      }
      const inserted = typeof data?.inserted === "number" ? data.inserted : null;
      toast.success(
        inserted !== null
          ? `Regras padrão sincronizadas (${inserted} novas inseridas).`
          : "Regras padrão De-Para carregadas com sucesso!",
      );
      await fetchRules();
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao carregar regras padrão.");
    } finally {
      setSeedingDefaults(false);
    }
  };

  const openCreateRule = () => {
    setRuleForm(EMPTY_RULE_FORM);
    setFlowPickerSearch("");
    setRuleDialogOpen(true);
  };

  const openEditRule = (rule: MarketingPhraseDeparaRuleDto) => {
    setRuleForm({
      id: rule.id,
      phrase: rule.phrase,
      ruleType: rule.ruleType === "fixed_source" ? "fixed_source" : "rd_conversion",
      primaryCampaign: rule.primaryCampaign,
      secondaryCampaign: rule.secondaryCampaign || "",
      rdFlowIds: Array.isArray(rule.rdFlowIds) ? rule.rdFlowIds : [],
      fixedSource: rule.fixedSource || "",
      ambiguousRequiresReview: Boolean(rule.ambiguousRequiresReview),
      priority: rule.priority ?? 100,
      enabled: Boolean(rule.enabled),
      notes: rule.notes || "",
    });
    setFlowPickerSearch("");
    setRuleDialogOpen(true);
  };

  const handleSaveRule = async () => {
    if (!canManage) return;
    if (!ruleForm.phrase.trim() || !ruleForm.primaryCampaign.trim()) {
      toast.error("Preencha ao menos a Frase e a Campanha Principal.");
      return;
    }
    setSavingRule(true);
    try {
      const isEdit = Boolean(ruleForm.id);
      const payload = {
        ...(isEdit ? { id: ruleForm.id } : {}),
        phrase: ruleForm.phrase.trim(),
        ruleType: ruleForm.ruleType,
        primaryCampaign: ruleForm.primaryCampaign.trim(),
        secondaryCampaign: ruleForm.secondaryCampaign.trim() || null,
        rdFlowIds: ruleForm.ruleType === "rd_conversion" ? ruleForm.rdFlowIds : [],
        fixedSource:
          ruleForm.ruleType === "fixed_source" ? ruleForm.fixedSource.trim() || null : null,
        ambiguousRequiresReview: ruleForm.ambiguousRequiresReview,
        priority: Number(ruleForm.priority) || 100,
        enabled: ruleForm.enabled,
        notes: ruleForm.notes.trim() || null,
      };
      const res = await fetch("/api/gestao/marketing-audit/depara-rules", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Erro ao salvar regra De-Para.");
        return;
      }
      toast.success(isEdit ? "Regra De-Para atualizada." : "Regra De-Para criada.");
      setRuleDialogOpen(false);
      await fetchRules();
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao salvar regra De-Para.");
    } finally {
      setSavingRule(false);
    }
  };

  const handleToggleRuleEnabled = async (
    rule: MarketingPhraseDeparaRuleDto,
    nextEnabled: boolean,
  ) => {
    if (!canManage) return;
    setBusyRuleId(rule.id);
    try {
      const res = await fetch("/api/gestao/marketing-audit/depara-rules", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id: rule.id, enabled: nextEnabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Erro ao atualizar status da regra.");
        return;
      }
      setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, enabled: nextEnabled } : r)));
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao atualizar regra.");
    } finally {
      setBusyRuleId(null);
    }
  };

  const handleDeleteRule = async (rule: MarketingPhraseDeparaRuleDto) => {
    if (!canManage) return;
    setBusyRuleId(rule.id);
    try {
      const res = await fetch(
        `/api/gestao/marketing-audit/depara-rules?id=${encodeURIComponent(rule.id)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Erro ao remover regra De-Para.");
        return;
      }
      toast.success("Regra De-Para removida.");
      setRules((prev) => prev.filter((r) => r.id !== rule.id));
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao remover regra.");
    } finally {
      setBusyRuleId(null);
    }
  };

  const handleSimulatePhrase = async () => {
    if (!simText.trim()) {
      toast.error("Cole uma frase inicial de WhatsApp para testar.");
      return;
    }
    setSimulating(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/depara-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "simulate", text: simText }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível simular a frase.");
        return;
      }
      setSimResult({
        normalized: String(data?.normalized || ""),
        match: data?.match || null,
      });
    } catch {
      toast.error("Erro de conexão ao simular frase.");
    } finally {
      setSimulating(false);
    }
  };

  const fieldsReady = Boolean(cwrFieldsProvisioned?.ready);
  const confidenceOptionsList = useMemo(() => {
    const exists = CONFIDENCE_OPTIONS.some((o) => o.value === confidenceThresholdPct);
    if (exists) return CONFIDENCE_OPTIONS;
    return [
      ...CONFIDENCE_OPTIONS,
      { value: confidenceThresholdPct, label: `${confidenceThresholdPct}% — Personalizado` },
    ].sort((a, b) => Number(a.value) - Number(b.value));
  }, [confidenceThresholdPct]);

  const sections: Array<{
    id: MarketingAuditSettingsSectionId;
    label: string;
    subtitle: string;
    icon: React.ElementType;
  }> = [
    {
      id: "general",
      label: "Geral & Campos CRM",
      subtitle: "Chave mestra e campos",
      icon: ShieldCheck,
    },
    {
      id: "attribution_depara",
      label: "Campanhas & De-Para",
      subtitle: "RD × WhatsApp e frases",
      icon: GitMerge,
    },
    {
      id: "cwr_triggers",
      label: "Semi × Personnalité",
      subtitle: "Confiança e 4 gatilhos",
      icon: Sparkles,
    },
    {
      id: "integrations",
      label: "BI & Integrações",
      subtitle: "API, Webhooks e MCP",
      icon: Globe,
    },
  ];

  return (
    <div className="space-y-4 pb-6">
      {/* Navegação interna das 4 seções de configuração */}
      <div className="rounded-2xl border border-border bg-card p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <Settings2 className="h-4 w-4 text-primary shrink-0" />
            <div>
              <h3 className="text-xs font-extrabold text-foreground">
                Central de Configurações da Auditoria MKT
              </h3>
              <p className="text-[11px] text-muted-foreground">
                Todas as regras, janelas, frases De-Para, gatilhos e integrações ficam reunidos
                aqui, separados das telas do dia a dia.
              </p>
            </div>
          </div>
          {!canManage && (
            <span className="px-2.5 py-1 rounded-lg border border-border bg-muted/40 text-[10px] font-bold text-muted-foreground">
              Modo somente visualização
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          {sections.map((sec) => {
            const Icon = sec.icon;
            const active = activeSection === sec.id;
            return (
              <AppNavLink
                key={sec.id}
                href={buildUrlWithSearchParams(
                  buildAppRoutePath("monitor", { tabId: "marketing_audit" }),
                  { subtab: "settings", section: sec.id === "general" ? null : sec.id },
                )}
                onNavigate={() => onSectionChange(sec.id)}
                className={`text-left rounded-xl border px-3 py-2.5 transition cursor-pointer flex items-center gap-2.5 ${
                  active
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-muted/20 hover:bg-muted/45 text-muted-foreground hover:text-foreground"
                }`}
              >
                <div
                  className={`h-7 w-7 rounded-lg flex items-center justify-center shrink-0 ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "bg-card border border-border text-muted-foreground"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold truncate text-foreground">{sec.label}</p>
                  <p className="text-[10px] text-muted-foreground truncate">{sec.subtitle}</p>
                </div>
              </AppNavLink>
            );
          })}
        </div>
      </div>

      {/* SEÇÃO 1: Geral & Campos CRM */}
      {activeSection === "general" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h4 className="text-xs font-extrabold text-foreground">
                  Chave Mestra da Auditoria MKT
                </h4>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  Liga ou desliga todas as automações em tempo real (atribuição RD × WhatsApp e
                  classificação CWR) para esta empresa. Desligar pausa os disparos sem apagar nenhum
                  histórico.
                </p>
              </div>
              <Switch
                checked={Boolean(settings?.enabled)}
                disabled={!canManage}
                onCheckedChange={(v) => void onSaveSettings({ enabled: v })}
              />
            </div>

            <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5 text-[11px] text-muted-foreground">
              <p className="font-bold text-foreground flex items-center gap-1.5">
                <HelpCircle className="h-3.5 w-3.5 text-primary" />
                Status atual das duas frentes:
              </p>
              <p>
                • <strong className="text-foreground">Campanhas &amp; Duplicidades:</strong>{" "}
                {settings?.enabled && settings?.attributionEnabled ? "Ativa" : "Pausada"} (
                {settings?.attributionAutoMerge
                  ? "unificação automática ligada"
                  : "modo revisão manual"}
                )
              </p>
              <p>
                • <strong className="text-foreground">Semi × Personnalité (CWR):</strong>{" "}
                {settings?.enabled && settings?.cwrClassificationEnabled ? "Ativa" : "Pausada"}{" "}
                (confiança mínima {Math.round((settings?.cwrConfidenceThreshold ?? 0.85) * 100)}%)
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-border bg-card p-4 space-y-3 flex flex-col justify-between">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold text-foreground">
                  Campos Personalizados no CRM
                </h4>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                    fieldsReady
                      ? "bg-primary/12 text-primary border-primary/25"
                      : "bg-warning/15 text-warning border-warning/35"
                  }`}
                >
                  {fieldsReady ? "Provisionados" : "Pendente"}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Garante que os dois campos oficiais existam no Funil CWR e funis comerciais:
              </p>
              <ul className="text-[11px] text-muted-foreground space-y-1 pt-1">
                <li>
                  • <strong className="text-foreground">SEMI - PERSONNALITÉ</strong> (opções: Semi,
                  Personnalité, Ambos, Não se aplica / Indefinido)
                </li>
                <li>
                  • <strong className="text-foreground">MÁQUINA DE INTERESSE</strong> (texto com o
                  equipamento identificado)
                </li>
              </ul>
            </div>

            <div className="pt-2">
              <SystemTooltip
                content={
                  fieldsReady
                    ? "Verifica novamente se os dois campos estão vinculados corretamente aos funis comerciais"
                    : "Cria automaticamente os dois campos personalizados no CRM sem duplicar existentes"
                }
              >
                <button
                  type="button"
                  disabled={!canManage || provisioningFields}
                  onClick={() => void handleProvisionFields()}
                  className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl border border-border bg-muted/30 hover:bg-muted text-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                >
                  {provisioningFields ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : fieldsReady ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
                  ) : (
                    <Wrench className="h-3.5 w-3.5 text-primary" />
                  )}
                  <span>{fieldsReady ? "Verificar Campos no CRM" : "Criar Campos CWR no CRM"}</span>
                </button>
              </SystemTooltip>
            </div>
          </div>
        </div>
      )}

      {/* SEÇÃO 2: Campanhas & De-Para (RD × WhatsApp) */}
      {activeSection === "attribution_depara" && (
        <div className="space-y-4">
          {/* Parâmetros do Motor */}
          <div className="rounded-2xl border border-border bg-card p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
                  <GitMerge className="h-3.5 w-3.5 text-primary" />
                  Regras de Correspondência RD Marketing × WhatsApp
                </h4>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Defina se o motor pode unificar contatos automaticamente e qual a tolerância de
                  horário entre o formulário e a mensagem no WhatsApp.
                </p>
              </div>
              <SystemTooltip
                content={
                  canManage
                    ? "Salvar os parâmetros de atribuição RD × WhatsApp"
                    : "Somente gestores autorizados podem salvar"
                }
              >
                <button
                  type="button"
                  disabled={!canManage || savingAttr}
                  onClick={() => void handleSaveAttributionConfig()}
                  className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                >
                  {savingAttr ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  <span>Salvar Parâmetros</span>
                </button>
              </SystemTooltip>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-foreground">Ativar rastreio RD × WhatsApp</p>
                  <p className="text-[10px] text-muted-foreground">
                    Analisa a primeira mensagem do WhatsApp e cruza com os fluxos recebidos do RD
                  </p>
                </div>
                <Switch
                  checked={attributionEnabled}
                  onCheckedChange={setAttributionEnabled}
                  disabled={!canManage}
                />
              </div>

              <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-foreground">
                    Unificar automaticamente quando houver 1 único lead
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    Se encontrar 2 ou mais candidatos no mesmo DDD/horário, envia para sua fila de
                    revisão
                  </p>
                </div>
                <Switch
                  checked={attributionAutoMerge}
                  onCheckedChange={setAttributionAutoMerge}
                  disabled={!canManage}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                    <Clock className="h-3 w-3 text-primary" />
                    Tolerância Antes (seg)
                  </label>
                  <SystemTooltip content="Cobre pequenos atrasos de relógio caso a mensagem do WhatsApp chegue alguns segundos antes do registro de conversão no RD (padrão: 30s)">
                    <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                  </SystemTooltip>
                </div>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={600}
                  disabled={!canManage}
                  value={windowBeforeSeconds}
                  onChange={(e) => setWindowBeforeSeconds(Number(e.target.value))}
                  className={`w-full h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 ${NO_SPIN_NUMBER_CLASS}`}
                />
                <p className="text-[10px] text-muted-foreground">Recomendado: 30 segundos</p>
              </div>

              <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                    <Clock className="h-3 w-3 text-primary" />
                    Janela Após Conversão (seg)
                  </label>
                  <SystemTooltip content="Tempo máximo entre o cliente preencher o formulário no site e mandar a primeira mensagem no WhatsApp (padrão: 180s = 3 minutos)">
                    <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                  </SystemTooltip>
                </div>
                <input
                  type="number"
                  inputMode="numeric"
                  min={10}
                  max={3600}
                  disabled={!canManage}
                  value={windowAfterSeconds}
                  onChange={(e) => setWindowAfterSeconds(Number(e.target.value))}
                  className={`w-full h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 ${NO_SPIN_NUMBER_CLASS}`}
                />
                <p className="text-[10px] text-muted-foreground">
                  Recomendado: 180 segundos (3 minutos)
                </p>
              </div>

              <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                    <Clock className="h-3 w-3 text-primary" />
                    Espera por RD Atrasado (min)
                  </label>
                  <SystemTooltip content="Se o webhook do RD demorar para chegar, o sistema ainda olha para trás por até N minutos para unificar com o WhatsApp que já chegou">
                    <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                  </SystemTooltip>
                </div>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={1440}
                  disabled={!canManage}
                  value={delayedRdLookbackMinutes}
                  onChange={(e) => setDelayedRdLookbackMinutes(Number(e.target.value))}
                  className={`w-full h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 ${NO_SPIN_NUMBER_CLASS}`}
                />
                <p className="text-[10px] text-muted-foreground">Recomendado: 60 minutos</p>
              </div>
            </div>
          </div>

          {/* Simulador de Frase */}
          <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
            <div>
              <h4 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
                <FlaskConical className="h-3.5 w-3.5 text-primary" />
                Testar uma Frase do WhatsApp (Simulador)
              </h4>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Cole qualquer frase inicial que um cliente manda no WhatsApp para confirmar qual
                regra De-Para será ativada — não altera nenhum dado real.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                disabled={!canManage || simulating}
                value={simText}
                onChange={(e) => setSimText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && canManage) void handleSimulatePhrase();
                }}
                placeholder="Ex.: Olá! Gostaria de saber mais sobre os equipamentos da Tecfag Personnalité."
                className="flex-1 h-8.5 rounded-xl border border-border bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
              />
              <SystemTooltip
                content={
                  canManage
                    ? "Testa esta frase contra todas as regras De-Para ativas"
                    : "Somente gestores autorizados podem testar"
                }
              >
                <button
                  type="button"
                  disabled={!canManage || simulating || !simText.trim()}
                  onClick={() => void handleSimulatePhrase()}
                  className="inline-flex items-center justify-center gap-1.5 h-8.5 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50 shrink-0"
                >
                  {simulating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>Testar Frase</span>
                </button>
              </SystemTooltip>
            </div>

            {simResult && (
              <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    Texto normalizado:
                  </span>
                  <code className="px-2 py-0.5 rounded-md bg-card border border-border text-[11px] font-mono text-foreground">
                    {simResult.normalized || "(vazio)"}
                  </code>
                </div>
                {simResult.match ? (
                  <div className="space-y-1 pt-1.5 border-t border-line">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-primary/12 text-primary border border-primary/25 text-[10px] font-bold">
                        <CheckCircle2 className="h-3 w-3" />
                        Regra encontrada ({simResult.match.matchType})
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-card border border-border text-[10px] font-semibold">
                        {simResult.match.rule.ruleType === "fixed_source"
                          ? "Fonte Fixa"
                          : "Conversão RD"}
                      </span>
                      {simResult.match.rule.ambiguousRequiresReview && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-warning/15 text-warning border border-warning/35 text-[10px] font-bold">
                          <AlertTriangle className="h-3 w-3" />
                          Ambígua (vai para revisão se não achar RD)
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-foreground">
                      <strong>Campanha:</strong> {simResult.match.rule.primaryCampaign}
                      {simResult.match.rule.secondaryCampaign
                        ? ` · Secundária: ${simResult.match.rule.secondaryCampaign}`
                        : ""}
                      {simResult.match.rule.fixedSource
                        ? ` · Fonte Fixa: ${simResult.match.rule.fixedSource}`
                        : ""}
                    </p>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-muted-foreground pt-1.5 border-t border-line">
                    <XCircle className="h-3.5 w-3.5 text-destructive shrink-0" />
                    <span>Nenhuma regra De-Para ativa correspondeu a esta frase.</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Tabela Editável De-Para */}
          <div className="rounded-2xl border border-border bg-card overflow-hidden">
            <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-2 bg-muted/20">
              <div>
                <h4 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
                  <Tag className="h-3.5 w-3.5 text-primary" />
                  Tabela De-Para (Frase do WhatsApp → Campanha &amp; Fluxos RD)
                  <span className="px-1.5 py-0.5 rounded-full bg-primary/12 text-primary text-[10px] font-extrabold tabular-nums">
                    {rules.length}
                  </span>
                </h4>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Quando um cliente inicia conversa com uma dessas frases, o sistema sabe exatamente
                  em qual fluxo do RD procurar.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={ruleSearch}
                    onChange={(e) => setRuleSearch(e.target.value)}
                    placeholder="Filtrar frase ou campanha..."
                    className="h-8 pl-8 pr-3 w-48 rounded-xl border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                </div>

                <SystemTooltip
                  content={
                    canManage
                      ? "Importa as regras padrão do De-Para sem duplicar as que já existem"
                      : "Somente gestores autorizados podem sincronizar regras padrão"
                  }
                >
                  <button
                    type="button"
                    disabled={!canManage || seedingDefaults}
                    onClick={() => void handleSeedDefaults()}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    {seedingDefaults ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 text-primary" />
                    )}
                    <span>Sincronizar Padrão</span>
                  </button>
                </SystemTooltip>

                <SystemTooltip
                  content={
                    canManage
                      ? "Cadastrar uma nova frase inicial na tabela De-Para"
                      : "Somente gestores autorizados podem criar regras"
                  }
                >
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={openCreateRule}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Nova Regra</span>
                  </button>
                </SystemTooltip>
              </div>
            </div>

            <div className="overflow-x-auto scrollbar-none">
              {loadingRules ? (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                  <span>Carregando tabela De-Para...</span>
                </div>
              ) : filteredRules.length === 0 ? (
                <div className="py-10 text-center space-y-1.5 px-4">
                  <p className="text-xs font-bold text-foreground">
                    Nenhuma regra De-Para encontrada
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Clique em &quot;Sincronizar Padrão&quot; ou adicione uma nova frase acima.
                  </p>
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                      <th className="px-3.5 py-2.5">Prior.</th>
                      <th className="px-3.5 py-2.5">Frase do WhatsApp</th>
                      <th className="px-3.5 py-2.5">Tipo</th>
                      <th className="px-3.5 py-2.5">Campanha</th>
                      <th className="px-3.5 py-2.5">Fluxos RD / Fonte Fixa</th>
                      <th className="px-3.5 py-2.5 text-center">Ativa</th>
                      <th className="px-3.5 py-2.5 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-xs">
                    {filteredRules.map((rule) => {
                      const isBusy = busyRuleId === rule.id;
                      return (
                        <tr key={rule.id} className="hover:bg-muted/20 transition-colors">
                          <td className="px-3.5 py-2.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                            {rule.priority}
                          </td>
                          <td className="px-3.5 py-2.5 max-w-[300px]">
                            <p className="font-semibold text-foreground leading-snug">
                              {rule.phrase}
                            </p>
                            {rule.ambiguousRequiresReview && (
                              <span className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-warning/15 text-warning border border-warning/35 text-[9px] font-bold">
                                <AlertTriangle className="h-2.5 w-2.5" />
                                Ambígua → Revisão
                              </span>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                                rule.ruleType === "fixed_source"
                                  ? "bg-foreground/8 text-foreground border-border"
                                  : "bg-primary/10 text-primary border-primary/25"
                              }`}
                            >
                              {rule.ruleType === "fixed_source" ? "Fonte Fixa" : "Conversão RD"}
                            </span>
                          </td>
                          <td className="px-3.5 py-2.5 max-w-[220px]">
                            <p className="font-bold text-foreground truncate">
                              {rule.primaryCampaign}
                            </p>
                            {rule.secondaryCampaign && (
                              <p className="text-[10px] text-muted-foreground truncate">
                                Sec.: {rule.secondaryCampaign}
                              </p>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 max-w-[220px]">
                            {rule.ruleType === "fixed_source" ? (
                              <span className="text-[11px] font-medium text-foreground">
                                {rule.fixedSource || "—"}
                              </span>
                            ) : rule.rdFlowIds?.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {rule.rdFlowIds.slice(0, 2).map((fid) => (
                                  <span
                                    key={fid}
                                    className="px-1.5 py-0.5 rounded bg-muted border border-border text-[10px] text-foreground truncate max-w-[160px]"
                                  >
                                    {flowNameMap.get(fid) || fid}
                                  </span>
                                ))}
                                {rule.rdFlowIds.length > 2 && (
                                  <span className="text-[10px] text-muted-foreground font-semibold">
                                    +{rule.rdFlowIds.length - 2}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-[10px] text-muted-foreground">
                                Automático pelo nome da campanha
                              </span>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 text-center">
                            <Switch
                              checked={rule.enabled}
                              disabled={!canManage || isBusy}
                              onCheckedChange={(val) => void handleToggleRuleEnabled(rule, val)}
                            />
                          </td>
                          <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <SystemTooltip content="Editar esta regra">
                                <button
                                  type="button"
                                  disabled={!canManage || isBusy}
                                  onClick={() => openEditRule(rule)}
                                  className="p-1.5 rounded-lg border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-40"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                              </SystemTooltip>
                              <SystemTooltip content="Excluir esta regra">
                                <button
                                  type="button"
                                  disabled={!canManage || isBusy}
                                  onClick={() => void handleDeleteRule(rule)}
                                  className="p-1.5 rounded-lg border border-border bg-card hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition cursor-pointer disabled:opacity-40"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </SystemTooltip>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SEÇÃO 3: Classificação Semi × Personnalité & 4 Gatilhos */}
      {activeSection === "cwr_triggers" && (
        <div className="rounded-2xl border border-border bg-card p-4 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-primary" />
                Regras de Classificação Semi × Personnalité ({aiPersonaName})
              </h4>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Configure a confiança mínima para aplicar sozinho e escolha quais dos 4 eventos do
                CRM disparam nova avaliação pós-transferência.
              </p>
            </div>
            <SystemTooltip
              content={
                canManage
                  ? "Salvar as configurações de classificação e os 4 gatilhos"
                  : "Somente gestores autorizados podem salvar"
              }
            >
              <button
                type="button"
                disabled={!canManage || savingCwr}
                onClick={() => void handleSaveCwrConfig()}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                {savingCwr ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>Salvar Parâmetros</span>
              </button>
            </SystemTooltip>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-foreground">Classificação Automática CWR</p>
                <p className="text-[10px] text-muted-foreground">
                  Preenche na triagem e reavalia nos gatilhos abaixo
                </p>
              </div>
              <Switch checked={cwrEnabled} onCheckedChange={setCwrEnabled} disabled={!canManage} />
            </div>

            <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  Confiança Mínima p/ Aplicar Sozinho
                </label>
                <SystemTooltip content="Quando a certeza da IA for menor que este percentual, ela não sobrescreve o card — manda para a fila de revisão humana">
                  <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                </SystemTooltip>
              </div>
              <Select
                value={confidenceThresholdPct}
                onValueChange={setConfidenceThresholdPct}
                disabled={!canManage}
              >
                <SelectTrigger className="h-8 text-xs rounded-lg">
                  <SelectValue placeholder="Escolha o mínimo..." />
                </SelectTrigger>
                <SelectContent>
                  {confidenceOptionsList.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="text-xs">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                <Layers className="h-3 w-3 text-primary" />
                Funil Principal de Classificação
              </label>
              <Select
                value={cwrPipelineId || "__auto__"}
                onValueChange={(val) => setCwrPipelineId(val === "__auto__" ? "" : val)}
                disabled={!canManage}
              >
                <SelectTrigger className="h-8 text-xs rounded-lg">
                  <SelectValue placeholder="Detecção automática (FUNIL CWR)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__auto__" className="text-xs">
                    Detecção automática (FUNIL CWR)
                  </SelectItem>
                  {pipelines.map((p) => (
                    <SelectItem key={p.id} value={p.id} className="text-xs">
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* 4 Gatilhos pós-transferência */}
          <div className="space-y-2">
            <div>
              <p className="text-xs font-extrabold text-foreground">
                4 Gatilhos Pós-Transferência (economia de IA)
              </p>
              <p className="text-[11px] text-muted-foreground">
                Depois que o lead é transferido, o {aiPersonaName} só volta a analisar o card quando
                algum dos eventos ligados abaixo acontecer:
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-foreground">1. Valor Alterado</p>
                  <p className="text-[10px] text-muted-foreground">
                    Quando o valor da negociação muda
                  </p>
                </div>
                <Switch
                  checked={triggerValue}
                  onCheckedChange={setTriggerValue}
                  disabled={!canManage}
                />
              </div>

              <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-foreground">2. Produtos Alterados</p>
                  <p className="text-[10px] text-muted-foreground">
                    Quando um equipamento é incluído ou trocado
                  </p>
                </div>
                <Switch
                  checked={triggerProducts}
                  onCheckedChange={setTriggerProducts}
                  disabled={!canManage}
                />
              </div>

              <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-foreground">3. Responsável Alterado</p>
                  <p className="text-[10px] text-muted-foreground">
                    Quando o card troca de vendedor/consultor
                  </p>
                </div>
                <Switch
                  checked={triggerOwner}
                  onCheckedChange={setTriggerOwner}
                  disabled={!canManage}
                />
              </div>

              <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-foreground">4. Negociação Vendida</p>
                  <p className="text-[10px] text-muted-foreground">
                    Conferência final ao marcar como ganha
                  </p>
                </div>
                <Switch
                  checked={triggerWon}
                  onCheckedChange={setTriggerWon}
                  disabled={!canManage}
                />
              </div>
            </div>
          </div>

          {/* Proteções de custo */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-line">
            <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold text-foreground">Tempo de agrupamento (segundos)</p>
                <p className="text-[10px] text-muted-foreground">
                  Aguarda N segundos para juntar várias edições seguidas no mesmo card em 1 única
                  análise
                </p>
              </div>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={600}
                disabled={!canManage}
                value={debounceSec}
                onChange={(e) => setDebounceSec(Number(e.target.value))}
                className={`w-20 h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground text-right focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 shrink-0 ${NO_SPIN_NUMBER_CLASS}`}
              />
            </div>

            <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold text-foreground">
                  Proteção contra edição em massa (cards)
                </p>
                <p className="text-[10px] text-muted-foreground">
                  Alterações simultâneas de N ou mais cards não disparam IA para evitar custo
                  inesperado
                </p>
              </div>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={500}
                disabled={!canManage}
                value={bulkThreshold}
                onChange={(e) => setBulkThreshold(Number(e.target.value))}
                className={`w-20 h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground text-right focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 shrink-0 ${NO_SPIN_NUMBER_CLASS}`}
              />
            </div>
          </div>
        </div>
      )}

      {/* SEÇÃO 4: BI & Integrações */}
      {activeSection === "integrations" && <BiIntegrationsSubtab aiPersonaName={aiPersonaName} />}

      {/* Modal Criar / Editar Regra De-Para */}
      <Dialog open={ruleDialogOpen} onOpenChange={setRuleDialogOpen}>
        <DialogContent className="max-w-xl rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-sm font-extrabold">
              {ruleForm.id ? "Editar Regra De-Para" : "Nova Regra De-Para"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Vincule uma frase inicial do WhatsApp aos fluxos de conversão do RD Marketing ou a uma
              fonte fixa.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 max-h-[65vh] overflow-y-auto scrollbar-none pr-0.5">
            <div className="space-y-1">
              <label className="text-[11px] font-bold text-foreground">
                Frase inicial do WhatsApp *
              </label>
              <textarea
                rows={2}
                value={ruleForm.phrase}
                onChange={(e) => setRuleForm((prev) => ({ ...prev, phrase: e.target.value }))}
                placeholder="Ex.: Olá! Gostaria de saber mais sobre..."
                className="w-full rounded-xl border border-border bg-card p-2.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-foreground">Tipo da Regra</label>
                <Select
                  value={ruleForm.ruleType}
                  onValueChange={(v) =>
                    setRuleForm((prev) => ({ ...prev, ruleType: v as PhraseDeparaRuleType }))
                  }
                >
                  <SelectTrigger className="h-9 text-xs rounded-xl">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="rd_conversion" className="text-xs">
                      Conversão RD (Unificação + Atribuição)
                    </SelectItem>
                    <SelectItem value="fixed_source" className="text-xs">
                      Fonte Fixa (Sem RD)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-foreground">
                  Prioridade (menor testa primeiro)
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={9999}
                  value={ruleForm.priority}
                  onChange={(e) =>
                    setRuleForm((prev) => ({ ...prev, priority: Number(e.target.value) || 100 }))
                  }
                  className={`w-full h-9 rounded-xl border border-border bg-card px-3 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 ${NO_SPIN_NUMBER_CLASS}`}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-foreground">
                  Campanha Principal *
                </label>
                <input
                  type="text"
                  value={ruleForm.primaryCampaign}
                  onChange={(e) =>
                    setRuleForm((prev) => ({ ...prev, primaryCampaign: e.target.value }))
                  }
                  placeholder="Nome exato da campanha / fluxo RD"
                  className="w-full h-9 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-foreground">
                  Campanha Secundária (opcional)
                </label>
                <input
                  type="text"
                  value={ruleForm.secondaryCampaign}
                  onChange={(e) =>
                    setRuleForm((prev) => ({ ...prev, secondaryCampaign: e.target.value }))
                  }
                  placeholder="Segunda campanha aceita"
                  className="w-full h-9 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>
            </div>

            {ruleForm.ruleType === "fixed_source" ? (
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-foreground">Fonte Fixa Canônica</label>
                <input
                  type="text"
                  value={ruleForm.fixedSource}
                  onChange={(e) =>
                    setRuleForm((prev) => ({ ...prev, fixedSource: e.target.value }))
                  }
                  placeholder="Ex.: Busca Paga | Meta ou Busca Paga | google-rede-pesquisa"
                  className="w-full h-9 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>
            ) : (
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-foreground">
                  Fluxos RD Marketing vinculados ({ruleForm.rdFlowIds.length} selecionado(s))
                </label>
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="w-full h-9 rounded-xl border border-border bg-card px-3 text-left text-xs text-foreground flex items-center justify-between hover:border-primary/50 transition cursor-pointer"
                    >
                      <span className="truncate">
                        {ruleForm.rdFlowIds.length > 0
                          ? ruleForm.rdFlowIds.map((id) => flowNameMap.get(id) || id).join(", ")
                          : "Deixar automático pelo nome da campanha ou escolher fluxos..."}
                      </span>
                      <Tag className="h-3.5 w-3.5 text-muted-foreground shrink-0 ml-2" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-80 p-2.5 space-y-2" align="start">
                    <input
                      type="text"
                      value={flowPickerSearch}
                      onChange={(e) => setFlowPickerSearch(e.target.value)}
                      placeholder="Filtrar fluxo RD..."
                      className="w-full h-8 rounded-lg border border-border bg-background px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                    <div className="max-h-52 overflow-y-auto scrollbar-none space-y-1">
                      {filteredFlowsForPicker.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground py-2 text-center">
                          Nenhum fluxo RD encontrado.
                        </p>
                      ) : (
                        filteredFlowsForPicker.map((flow) => {
                          const checked = ruleForm.rdFlowIds.includes(flow.id);
                          return (
                            <label
                              key={flow.id}
                              className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-muted cursor-pointer text-xs"
                            >
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(val) => {
                                  setRuleForm((prev) => ({
                                    ...prev,
                                    rdFlowIds:
                                      val === true
                                        ? [...new Set([...prev.rdFlowIds, flow.id])]
                                        : prev.rdFlowIds.filter((x) => x !== flow.id),
                                  }));
                                }}
                              />
                              <span className="truncate">{flow.name}</span>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-foreground">Observações</label>
              <input
                type="text"
                value={ruleForm.notes}
                onChange={(e) => setRuleForm((prev) => ({ ...prev, notes: e.target.value }))}
                placeholder="Notas internas sobre a campanha..."
                className="w-full h-9 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer pt-1">
              <Checkbox
                checked={ruleForm.ambiguousRequiresReview}
                onCheckedChange={(v) =>
                  setRuleForm((prev) => ({ ...prev, ambiguousRequiresReview: v === true }))
                }
              />
              <span>Frase ambígua (enviar para fila de revisão se não encontrar match no RD)</span>
            </label>
          </div>

          <DialogFooter className="gap-2">
            <button
              type="button"
              onClick={() => setRuleDialogOpen(false)}
              className="h-9 px-4 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={savingRule}
              onClick={() => void handleSaveRule()}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {savingRule ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>Salvar Regra</span>
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
