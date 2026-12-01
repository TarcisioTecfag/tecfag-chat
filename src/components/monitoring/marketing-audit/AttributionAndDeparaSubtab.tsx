import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FlaskConical,
  GitMerge,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Tag,
  Trash2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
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
import {
  formatAttributionDirectionLabel,
  formatAttributionStatusMeta,
  formatConfidencePct,
  formatDateTimeBr,
  type AttributionAuditItemDto,
  type DeparaSimulateResponse,
  type MarketingAuditSettingsDto,
  type MarketingAuditSettingsPatch,
  type MarketingPhraseDeparaRuleDto,
  type PhraseDeparaRuleType,
  type RdFlowOptionDto,
} from "./types";

interface AttributionAndDeparaSubtabProps {
  settings: MarketingAuditSettingsDto | null;
  rdFlows: RdFlowOptionDto[];
  canManage: boolean;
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

const AUDIT_PAGE_SIZE = 25;

export function AttributionAndDeparaSubtab({
  settings,
  rdFlows: initialRdFlows,
  canManage,
  onSaveSettings,
  onRefreshOverview,
}: AttributionAndDeparaSubtabProps) {
  // ── 1. Settings form ────────────────────────────────────────────────────────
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
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setAttributionEnabled(settings.attributionEnabled);
    setAttributionAutoMerge(settings.attributionAutoMerge);
    setWindowBeforeSeconds(settings.windowBeforeSeconds);
    setWindowAfterSeconds(settings.windowAfterSeconds);
    setDelayedRdLookbackMinutes(settings.delayedRdLookbackMinutes);
  }, [settings]);

  const handleSaveAttributionConfig = async () => {
    if (!canManage) return;
    setSavingSettings(true);
    try {
      await onSaveSettings({
        attributionEnabled,
        attributionAutoMerge,
        windowBeforeSeconds: Number(windowBeforeSeconds) || 30,
        windowAfterSeconds: Number(windowAfterSeconds) || 180,
        delayedRdLookbackMinutes: Number(delayedRdLookbackMinutes) || 60,
      });
    } finally {
      setSavingSettings(false);
    }
  };

  // ── 2. De-Para Rules ────────────────────────────────────────────────────────
  const [rules, setRules] = useState<MarketingPhraseDeparaRuleDto[]>([]);
  const [rdFlows, setRdFlows] = useState<RdFlowOptionDto[]>(initialRdFlows);
  const [loadingRules, setLoadingRules] = useState(true);
  const [ruleSearch, setRuleSearch] = useState("");
  const [seedingDefaults, setSeedingDefaults] = useState(false);

  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState<RuleFormState>(EMPTY_RULE_FORM);
  const [savingRule, setSavingRule] = useState(false);
  const [flowPickerSearch, setFlowPickerSearch] = useState("");
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);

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
        toast.error(data?.error || "Não foi possível carregar regras De-Para.");
        return;
      }
      setRules(Array.isArray(data?.rules) ? data.rules : []);
      if (Array.isArray(data?.rdFlows) && data.rdFlows.length > 0) {
        setRdFlows(data.rdFlows);
      }
    } catch {
      toast.error("Erro de conexão ao carregar regras De-Para.");
    } finally {
      setLoadingRules(false);
    }
  }, []);

  useEffect(() => {
    void fetchRules();
  }, [fetchRules]);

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

  // ── 3. Simulador de Frase ───────────────────────────────────────────────────
  const [simText, setSimText] = useState("");
  const [simulating, setSimulating] = useState(false);
  const [simResult, setSimResult] = useState<DeparaSimulateResponse | null>(null);

  const handleSimulatePhrase = async () => {
    if (!simText.trim()) {
      toast.error("Digite ou cole uma frase de primeiro contato do WhatsApp para simular.");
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

  // ── 4. Log de Auditoria RD ↔ WA ────────────────────────────────────────────
  const [audits, setAudits] = useState<AttributionAuditItemDto[]>([]);
  const [auditsTotal, setAuditsTotal] = useState(0);
  const [loadingAudits, setLoadingAudits] = useState(true);
  const [auditStatus, setAuditStatus] = useState("all");
  const [auditDirection, setAuditDirection] = useState("all");
  const [auditSearch, setAuditSearch] = useState("");
  const [auditOffset, setAuditOffset] = useState(0);
  const [detailAudit, setDetailAudit] = useState<AttributionAuditItemDto | null>(null);
  const [resolvingDetail, setResolvingDetail] = useState(false);

  const fetchAudits = useCallback(async () => {
    setLoadingAudits(true);
    try {
      const params = new URLSearchParams();
      if (auditStatus !== "all") params.set("status", auditStatus);
      if (auditDirection !== "all") params.set("direction", auditDirection);
      if (auditSearch.trim()) params.set("search", auditSearch.trim());
      params.set("limit", String(AUDIT_PAGE_SIZE));
      params.set("offset", String(auditOffset));

      const res = await fetch(`/api/gestao/marketing-audit/attribution?${params.toString()}`, {
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível carregar logs de atribuição.");
        return;
      }
      setAudits(Array.isArray(data?.items) ? data.items : []);
      setAuditsTotal(Number(data?.total || 0));
    } catch {
      toast.error("Erro de conexão ao carregar auditorias de atribuição.");
    } finally {
      setLoadingAudits(false);
    }
  }, [auditStatus, auditDirection, auditSearch, auditOffset]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchAudits();
    }, 200);
    return () => clearTimeout(timer);
  }, [fetchAudits]);

  const handleDetailResolve = async (action: "approve" | "reject" | "apply_phrase_only") => {
    if (!detailAudit || !canManage) return;
    setResolvingDetail(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/attribution", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          auditId: detailAudit.id,
          action,
          ...(action === "approve" && detailAudit.rdCaptureId
            ? { selectedRdCaptureId: detailAudit.rdCaptureId }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Erro ao resolver auditoria.");
        return;
      }
      toast.success("Auditoria de atribuição atualizada.");
      setDetailAudit(null);
      await fetchAudits();
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao resolver auditoria.");
    } finally {
      setResolvingDetail(false);
    }
  };

  const filteredFlowsForPicker = useMemo(() => {
    const q = flowPickerSearch.trim().toLowerCase();
    if (!q) return rdFlows;
    return rdFlows.filter(
      (f) => f.name.toLowerCase().includes(q) || f.id.toLowerCase().includes(q),
    );
  }, [rdFlows, flowPickerSearch]);

  const totalPages = Math.max(1, Math.ceil(auditsTotal / AUDIT_PAGE_SIZE));
  const currentPage = Math.floor(auditOffset / AUDIT_PAGE_SIZE) + 1;

  return (
    <div className="space-y-5 pb-6">
      {/* 1. Configurações de Atribuição */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
              <GitMerge className="h-3.5 w-3.5 text-primary" />
              Motor de Atribuição RD Marketing × WhatsApp
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Correlação bidirecional por frase de entrada, DDD e janela de tempo com deduplicação
              segura de contatos e cards
            </p>
          </div>
          <SystemTooltip
            content={
              canManage
                ? "Salvar parâmetros do motor de atribuição"
                : "Somente gestores autorizados podem alterar configurações"
            }
          >
            <button
              type="button"
              disabled={!canManage || savingSettings}
              onClick={() => void handleSaveAttributionConfig()}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
            >
              {savingSettings ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>Salvar Parâmetros</span>
            </button>
          </SystemTooltip>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-foreground">Ativar Atribuição</p>
              <p className="text-[10px] text-muted-foreground">Intercepta WA &amp; RD</p>
            </div>
            <Switch
              checked={attributionEnabled}
              onCheckedChange={setAttributionEnabled}
              disabled={!canManage}
            />
          </div>

          <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-foreground">Auto-Merge Único</p>
              <p className="text-[10px] text-muted-foreground">2+ candidatos vão p/ fila</p>
            </div>
            <Switch
              checked={attributionAutoMerge}
              onCheckedChange={setAttributionAutoMerge}
              disabled={!canManage}
            />
          </div>

          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
              <Clock className="h-3 w-3" />
              Janela Antes (seg)
            </label>
            <input
              type="number"
              min={0}
              max={600}
              disabled={!canManage}
              value={windowBeforeSeconds}
              onChange={(e) => setWindowBeforeSeconds(Number(e.target.value))}
              className="w-full h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
            />
            <p className="text-[10px] text-muted-foreground">Padrão: -30s</p>
          </div>

          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
              <Clock className="h-3 w-3" />
              Janela Depois (seg)
            </label>
            <input
              type="number"
              min={10}
              max={3600}
              disabled={!canManage}
              value={windowAfterSeconds}
              onChange={(e) => setWindowAfterSeconds(Number(e.target.value))}
              className="w-full h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
            />
            <p className="text-[10px] text-muted-foreground">Padrão: +180s (3 min)</p>
          </div>

          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
              <Clock className="h-3 w-3" />
              Lookback RD Atrasado (min)
            </label>
            <input
              type="number"
              min={1}
              max={1440}
              disabled={!canManage}
              value={delayedRdLookbackMinutes}
              onChange={(e) => setDelayedRdLookbackMinutes(Number(e.target.value))}
              className="w-full h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
            />
            <p className="text-[10px] text-muted-foreground">Padrão: 60 min</p>
          </div>
        </div>
      </div>

      {/* 2. Simulador de Frase Interativo */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
              <FlaskConical className="h-3.5 w-3.5 text-primary" />
              Simulador de Frase De-Para
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Teste qualquer mensagem inicial de WhatsApp (incluindo prefixos de anúncio{" "}
              <code className="text-[10px]">Site:https://fb.me/...</code> e variações de acento)
            </p>
          </div>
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
            placeholder="Ex.: Site:https://fb.me/xyz Olá! Gostaria de saber mais sobre os equipamentos..."
            className="flex-1 h-9 rounded-xl border border-border bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
          />
          <SystemTooltip
            content={
              canManage
                ? "Executa o motor de normalização e matching De-Para sem gravar dados"
                : "Somente gestores autorizados podem executar simulações"
            }
          >
            <button
              type="button"
              disabled={!canManage || simulating || !simText.trim()}
              onClick={() => void handleSimulatePhrase()}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50 shrink-0"
            >
              {simulating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>Simular Frase</span>
            </button>
          </SystemTooltip>
        </div>

        {simResult && (
          <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                Normalizada:
              </span>
              <code className="px-2 py-0.5 rounded-md bg-card border border-border text-[11px] font-mono text-foreground">
                {simResult.normalized || "(vazia)"}
              </code>
            </div>
            {simResult.match ? (
              <div className="space-y-1.5 pt-1 border-t border-border/60">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-[10px] font-extrabold">
                    <CheckCircle2 className="h-3 w-3" />
                    Regra Correspondida ({simResult.match.matchType})
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-muted border border-border text-[10px] font-bold">
                    {simResult.match.rule.ruleType === "fixed_source"
                      ? "Fonte Fixa"
                      : "Conversão RD"}
                  </span>
                  {simResult.match.rule.ambiguousRequiresReview && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/35 text-[10px] font-bold">
                      <AlertTriangle className="h-3 w-3" />
                      Requer revisão humana se sem match RD
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-foreground">
                  <strong>Campanha Principal:</strong> {simResult.match.rule.primaryCampaign}
                  {simResult.match.rule.secondaryCampaign
                    ? ` · Secundária: ${simResult.match.rule.secondaryCampaign}`
                    : ""}
                  {simResult.match.rule.fixedSource
                    ? ` · Fonte Fixa: ${simResult.match.rule.fixedSource}`
                    : ""}
                </p>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-muted-foreground pt-1 border-t border-border/60">
                <XCircle className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                <span>Nenhuma regra De-Para ativa correspondeu a esta frase.</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3. Tabela Editável de Regras De-Para */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-2 bg-muted/20">
          <div>
            <h3 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
              <Tag className="h-3.5 w-3.5 text-primary" />
              Regras De-Para (Frase Inicial → Campanha / Fluxos RD)
              <span className="px-1.5 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-extrabold tabular-nums">
                {rules.length}
              </span>
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Ordenadas por prioridade crescente e especificidade da frase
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
                className="h-8 pl-8 pr-3 w-48 sm:w-56 rounded-xl border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>

            <SystemTooltip
              content={
                canManage
                  ? "Importa de forma idempotente as 12 regras padrão De-Para (sem duplicar existentes)"
                  : "Somente gestores autorizados podem carregar regras padrão"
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
                <span>Carregar 12 Regras Padrão</span>
              </button>
            </SystemTooltip>

            <SystemTooltip
              content={
                canManage
                  ? "Adicionar nova regra De-Para de frase inicial"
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

        <div className="overflow-x-auto">
          {loadingRules ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>Carregando regras De-Para...</span>
            </div>
          ) : filteredRules.length === 0 ? (
            <div className="py-10 text-center space-y-2 px-4">
              <p className="text-xs font-bold text-foreground">Nenhuma regra De-Para encontrada</p>
              <p className="text-[11px] text-muted-foreground">
                Clique em &quot;Carregar 12 Regras Padrão&quot; ou crie uma nova regra
                personalizada.
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2.5">Prior.</th>
                  <th className="px-3 py-2.5">Frase WhatsApp</th>
                  <th className="px-3 py-2.5">Tipo</th>
                  <th className="px-3 py-2.5">Campanha</th>
                  <th className="px-3 py-2.5">Fluxos RD / Fonte</th>
                  <th className="px-3 py-2.5 text-center">Ativa</th>
                  <th className="px-3 py-2.5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-xs">
                {filteredRules.map((rule) => {
                  const isBusy = busyRuleId === rule.id;
                  return (
                    <tr key={rule.id} className="hover:bg-muted/20 transition-colors">
                      <td className="px-3 py-2.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                        {rule.priority}
                      </td>
                      <td className="px-3 py-2.5 max-w-[300px]">
                        <p className="font-semibold text-foreground leading-snug">{rule.phrase}</p>
                        {rule.ambiguousRequiresReview && (
                          <span className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[9px] font-bold">
                            <AlertTriangle className="h-2.5 w-2.5" />
                            Ambígua → Revisão
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                            rule.ruleType === "fixed_source"
                              ? "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30"
                              : "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30"
                          }`}
                        >
                          {rule.ruleType === "fixed_source" ? "Fonte Fixa" : "Conversão RD"}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 max-w-[220px]">
                        <p className="font-bold text-foreground truncate">{rule.primaryCampaign}</p>
                        {rule.secondaryCampaign && (
                          <p className="text-[10px] text-muted-foreground truncate">
                            Sec.: {rule.secondaryCampaign}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5 max-w-[220px]">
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
                            Auto por nome de campanha
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <Switch
                          checked={rule.enabled}
                          disabled={!canManage || isBusy}
                          onCheckedChange={(val) => void handleToggleRuleEnabled(rule, val)}
                        />
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <SystemTooltip content="Editar regra">
                            <button
                              type="button"
                              disabled={!canManage || isBusy}
                              onClick={() => openEditRule(rule)}
                              className="p-1.5 rounded-lg border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-40"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          </SystemTooltip>
                          <SystemTooltip content="Excluir regra">
                            <button
                              type="button"
                              disabled={!canManage || isBusy}
                              onClick={() => void handleDeleteRule(rule)}
                              className="p-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 transition cursor-pointer disabled:opacity-40"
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

      {/* 4. Log de Auditoria RD ↔ WhatsApp */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-2 bg-muted/20">
          <div>
            <h3 className="text-xs font-extrabold text-foreground">
              Trilha de Auditoria RD ↔ WhatsApp
              <span className="ml-1.5 text-[11px] font-bold text-muted-foreground tabular-nums">
                ({auditsTotal.toLocaleString("pt-BR")})
              </span>
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Histórico completo de correspondências, merges automáticos, fontes fixas e revisões
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={auditSearch}
                onChange={(e) => {
                  setAuditSearch(e.target.value);
                  setAuditOffset(0);
                }}
                placeholder="Buscar contato, card, campanha..."
                className="h-8 pl-8 pr-3 w-48 rounded-xl border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>

            <Select
              value={auditStatus}
              onValueChange={(v) => {
                setAuditStatus(v);
                setAuditOffset(0);
              }}
            >
              <SelectTrigger className="h-8 w-40 text-xs rounded-xl">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">
                  Todos os Status
                </SelectItem>
                <SelectItem value="auto_merged" className="text-xs">
                  Auto-Merge
                </SelectItem>
                <SelectItem value="fixed_source_applied" className="text-xs">
                  Fonte Fixa
                </SelectItem>
                <SelectItem value="phrase_only_applied" className="text-xs">
                  Só Frase
                </SelectItem>
                <SelectItem value="pending_review" className="text-xs">
                  Pendente Revisão
                </SelectItem>
                <SelectItem value="approved" className="text-xs">
                  Aprovado
                </SelectItem>
                <SelectItem value="rejected" className="text-xs">
                  Rejeitado
                </SelectItem>
                <SelectItem value="no_rd_match" className="text-xs">
                  Sem Match RD
                </SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={auditDirection}
              onValueChange={(v) => {
                setAuditDirection(v);
                setAuditOffset(0);
              }}
            >
              <SelectTrigger className="h-8 w-40 text-xs rounded-xl">
                <SelectValue placeholder="Direção" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">
                  Todas Direções
                </SelectItem>
                <SelectItem value="wa_to_rd" className="text-xs">
                  WA → RD
                </SelectItem>
                <SelectItem value="rd_to_wa" className="text-xs">
                  RD Atrasado → WA
                </SelectItem>
                <SelectItem value="fixed_rule" className="text-xs">
                  Regra Fixa
                </SelectItem>
                <SelectItem value="backfill" className="text-xs">
                  Backfill
                </SelectItem>
              </SelectContent>
            </Select>

            <SystemTooltip content="Atualizar trilha de atribuição">
              <button
                type="button"
                onClick={() => void fetchAudits()}
                disabled={loadingAudits}
                className="p-1.5 rounded-xl border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingAudits ? "animate-spin" : ""}`} />
              </button>
            </SystemTooltip>
          </div>
        </div>

        <div className="overflow-x-auto">
          {loadingAudits ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>Carregando auditorias de atribuição...</span>
            </div>
          ) : audits.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              Nenhum registro de auditoria encontrado com os filtros atuais.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2.5">Data/Hora</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Direção</th>
                  <th className="px-3 py-2.5">Contato / Negociação</th>
                  <th className="px-3 py-2.5">Atribuição Aplicada</th>
                  <th className="px-3 py-2.5">Confiança</th>
                  <th className="px-3 py-2.5 text-right">Detalhes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-xs">
                {audits.map((row) => {
                  const st = formatAttributionStatusMeta(row.status);
                  const appliedCampaign =
                    (row.appliedAttribution?.campaign as string) ||
                    (row.appliedAttribution?.utmCampaign as string) ||
                    row.rulePrimaryCampaign ||
                    "—";
                  const appliedSource =
                    (row.appliedAttribution?.source as string) ||
                    (row.appliedAttribution?.utmSource as string) ||
                    null;

                  return (
                    <tr key={row.id} className="hover:bg-muted/20 transition-colors">
                      <td className="px-3 py-2.5 whitespace-nowrap text-[11px] text-muted-foreground tabular-nums">
                        {formatDateTimeBr(row.createdAt)}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${st.className}`}
                        >
                          {st.label}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-[11px] font-semibold text-foreground">
                        {formatAttributionDirectionLabel(row.direction)}
                      </td>
                      <td className="px-3 py-2.5 max-w-[260px]">
                        <p className="font-bold text-foreground truncate">
                          {row.winnerContactName || row.waPushName || row.winnerContactId || "—"}
                        </p>
                        <p className="text-[10px] text-muted-foreground truncate">
                          {row.winnerDealTitle || row.winnerDealId || "Sem card vinculado"}
                          {row.loserDealId ? " · Mesclou duplicata" : ""}
                        </p>
                      </td>
                      <td className="px-3 py-2.5 max-w-[240px]">
                        <p className="font-semibold text-foreground truncate">{appliedCampaign}</p>
                        {appliedSource && (
                          <p className="text-[10px] text-muted-foreground truncate">
                            Fonte: {appliedSource}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap font-bold tabular-nums text-[11px]">
                        {formatConfidencePct(row.confidenceScore)}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <SystemTooltip content="Visualizar sinais de match e diff antes/depois">
                          <button
                            type="button"
                            onClick={() => setDetailAudit(row)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-[11px] font-bold text-foreground transition cursor-pointer"
                          >
                            <Eye className="h-3 w-3" />
                            <span>Diff</span>
                          </button>
                        </SystemTooltip>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {auditsTotal > AUDIT_PAGE_SIZE && (
          <div className="px-4 py-2.5 border-t border-line flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Página {currentPage} de {totalPages} ({auditsTotal.toLocaleString("pt-BR")} registros)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={auditOffset === 0}
                onClick={() => setAuditOffset((o) => Math.max(0, o - AUDIT_PAGE_SIZE))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-foreground font-semibold disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Anterior
              </button>
              <button
                type="button"
                disabled={auditOffset + AUDIT_PAGE_SIZE >= auditsTotal}
                onClick={() => setAuditOffset((o) => o + AUDIT_PAGE_SIZE)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-foreground font-semibold disabled:opacity-40 cursor-pointer"
              >
                Próxima
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal Criar / Editar Regra De-Para */}
      <Dialog open={ruleDialogOpen} onOpenChange={setRuleDialogOpen}>
        <DialogContent className="max-w-xl rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-sm font-extrabold">
              {ruleForm.id ? "Editar Regra De-Para" : "Nova Regra De-Para"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Configure como uma frase de entrada do WhatsApp mapeia para fluxos de conversão do RD
              Marketing ou uma fonte fixa canônica.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 max-h-[65vh] overflow-y-auto pr-1">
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
                      Conversão RD (Merge + Atribuição)
                    </SelectItem>
                    <SelectItem value="fixed_source" className="text-xs">
                      Fonte Fixa (Sem RD)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-bold text-foreground">
                  Prioridade (menor executa primeiro)
                </label>
                <input
                  type="number"
                  min={1}
                  max={9999}
                  value={ruleForm.priority}
                  onChange={(e) =>
                    setRuleForm((prev) => ({ ...prev, priority: Number(e.target.value) || 100 }))
                  }
                  className="w-full h-9 rounded-xl border border-border bg-card px-3 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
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
                    <div className="max-h-52 overflow-y-auto space-y-1">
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
                placeholder="Notas internas sobre a campanha/anúncio..."
                className="w-full h-9 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer">
                <Checkbox
                  checked={ruleForm.ambiguousRequiresReview}
                  onCheckedChange={(v) =>
                    setRuleForm((prev) => ({ ...prev, ambiguousRequiresReview: v === true }))
                  }
                />
                <span>Frase ambígua (enviar para fila de revisão se sem match RD)</span>
              </label>
            </div>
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

      {/* Modal Diff Detalhado da Auditoria */}
      <Dialog open={Boolean(detailAudit)} onOpenChange={(open) => !open && setDetailAudit(null)}>
        <DialogContent className="max-w-3xl rounded-2xl">
          {detailAudit && (
            <>
              <DialogHeader>
                <DialogTitle className="text-sm font-extrabold flex items-center gap-2">
                  <GitMerge className="h-4 w-4 text-primary" />
                  Detalhes da Auditoria de Atribuição
                </DialogTitle>
                <DialogDescription className="text-xs">
                  ID: {detailAudit.id} · {formatAttributionDirectionLabel(detailAudit.direction)} ·{" "}
                  {formatDateTimeBr(detailAudit.createdAt)}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 max-h-[65vh] overflow-y-auto pr-1 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-1">
                    <p className="text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                      Atribuição Aplicada
                    </p>
                    <pre className="text-[11px] font-mono whitespace-pre-wrap break-all text-foreground">
                      {JSON.stringify(detailAudit.appliedAttribution || {}, null, 2)}
                    </pre>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-1">
                    <p className="text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                      Sinais de Match (matchSignals)
                    </p>
                    <pre className="text-[11px] font-mono whitespace-pre-wrap break-all text-foreground">
                      {JSON.stringify(detailAudit.matchSignals || {}, null, 2)}
                    </pre>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-border bg-card p-3 space-y-1">
                    <p className="text-[10px] font-extrabold uppercase tracking-wide text-rose-600 dark:text-rose-400">
                      Snapshot Antes (beforeSnapshot)
                    </p>
                    <pre className="text-[11px] font-mono whitespace-pre-wrap break-all text-muted-foreground">
                      {JSON.stringify(detailAudit.beforeSnapshot || {}, null, 2)}
                    </pre>
                  </div>
                  <div className="rounded-xl border border-border bg-card p-3 space-y-1">
                    <p className="text-[10px] font-extrabold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                      Snapshot Depois (afterSnapshot)
                    </p>
                    <pre className="text-[11px] font-mono whitespace-pre-wrap break-all text-foreground">
                      {JSON.stringify(detailAudit.afterSnapshot || {}, null, 2)}
                    </pre>
                  </div>
                </div>

                {detailAudit.reviewNote && (
                  <div className="rounded-xl border border-border bg-muted/20 p-3">
                    <p className="text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground mb-1">
                      Nota da Revisão
                    </p>
                    <p className="text-xs text-foreground">{detailAudit.reviewNote}</p>
                  </div>
                )}
              </div>

              <DialogFooter className="gap-2">
                {detailAudit.status === "pending_review" && canManage && (
                  <>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleDetailResolve("approve")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Aprovar
                    </button>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleDetailResolve("apply_phrase_only")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-indigo-500/35 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      Só Frase
                    </button>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleDetailResolve("reject")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      Rejeitar
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setDetailAudit(null)}
                  className="h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground cursor-pointer"
                >
                  Fechar
                </button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
