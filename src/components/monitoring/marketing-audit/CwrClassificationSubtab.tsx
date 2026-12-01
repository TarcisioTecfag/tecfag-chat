import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Eye,
  Layers,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Unlock,
  Wrench,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CWR_LINE_OPTIONS,
  formatConfidencePct,
  formatCwrLineBadgeClass,
  formatCwrStatusMeta,
  formatCwrTriggerLabel,
  formatDateTimeBr,
  isVertexMethod,
  type CwrClassificationAuditItemDto,
  type CwrFieldsProvisionedInfo,
  type MarketingAuditSettingsDto,
  type MarketingAuditSettingsPatch,
  type PipelineOptionDto,
} from "./types";

interface CwrClassificationSubtabProps {
  settings: MarketingAuditSettingsDto | null;
  cwrFieldsProvisioned: CwrFieldsProvisionedInfo | null;
  pipelines: PipelineOptionDto[];
  canManage: boolean;
  aiPersonaName: string;
  onSaveSettings: (patch: MarketingAuditSettingsPatch) => Promise<boolean>;
  onRefreshOverview: () => void;
}

const PAGE_SIZE = 25;

export function CwrClassificationSubtab({
  settings,
  cwrFieldsProvisioned,
  pipelines,
  canManage,
  aiPersonaName,
  onSaveSettings,
  onRefreshOverview,
}: CwrClassificationSubtabProps) {
  // ── 1. Settings state ───────────────────────────────────────────────────────
  const [cwrEnabled, setCwrEnabled] = useState(settings?.cwrClassificationEnabled ?? true);
  const [confidenceThresholdPct, setConfidenceThresholdPct] = useState(
    Math.round((settings?.cwrConfidenceThreshold ?? 0.85) * 100),
  );
  const [triggerValue, setTriggerValue] = useState(settings?.triggerOnValueChange ?? true);
  const [triggerProducts, setTriggerProducts] = useState(settings?.triggerOnProductsChange ?? true);
  const [triggerOwner, setTriggerOwner] = useState(settings?.triggerOnOwnerChange ?? true);
  const [triggerWon, setTriggerWon] = useState(settings?.triggerOnDealWon ?? true);
  const [debounceSec, setDebounceSec] = useState(settings?.reevalDebounceSeconds ?? 20);
  const [bulkThreshold, setBulkThreshold] = useState(settings?.bulkIgnoreThreshold ?? 10);
  const [cwrPipelineId, setCwrPipelineId] = useState(settings?.cwrPipelineId || "");
  const [savingSettings, setSavingSettings] = useState(false);
  const [provisioningFields, setProvisioningFields] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setCwrEnabled(settings.cwrClassificationEnabled);
    setConfidenceThresholdPct(Math.round((settings.cwrConfidenceThreshold ?? 0.85) * 100));
    setTriggerValue(settings.triggerOnValueChange);
    setTriggerProducts(settings.triggerOnProductsChange);
    setTriggerOwner(settings.triggerOnOwnerChange);
    setTriggerWon(settings.triggerOnDealWon);
    setDebounceSec(settings.reevalDebounceSeconds);
    setBulkThreshold(settings.bulkIgnoreThreshold);
    setCwrPipelineId(settings.cwrPipelineId || "");
  }, [settings]);

  const handleSaveCwrConfig = async () => {
    if (!canManage) return;
    setSavingSettings(true);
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
      setSavingSettings(false);
    }
  };

  const handleProvisionFields = async () => {
    if (!canManage) return;
    setProvisioningFields(true);
    try {
      const ok = await onSaveSettings({ provisionCwrFields: true });
      if (ok) {
        toast.success(
          "Campos customizados CWR (SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE) prontos!",
        );
      }
    } finally {
      setProvisioningFields(false);
    }
  };

  // ── 2. Manual On-Demand Reeval ──────────────────────────────────────────────
  const [manualDealId, setManualDealId] = useState("");
  const [manualForce, setManualForce] = useState(false);
  const [runningManualReeval, setRunningManualReeval] = useState(false);

  // ── 3. Audit Log Table ──────────────────────────────────────────────────────
  const [items, setItems] = useState<CwrClassificationAuditItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("all");
  const [triggerFilter, setTriggerFilter] = useState("all");
  const [lineFilter, setLineFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);

  const [busyDealIds, setBusyDealIds] = useState<Record<string, boolean>>({});
  const [detailRow, setDetailRow] = useState<CwrClassificationAuditItemDto | null>(null);
  const [detailLineOverride, setDetailLineOverride] = useState("");
  const [detailMachineOverride, setDetailMachineOverride] = useState("");
  const [detailLockAfter, setDetailLockAfter] = useState(false);
  const [detailNote, setDetailNote] = useState("");
  const [resolvingDetail, setResolvingDetail] = useState(false);

  const fetchAudits = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (triggerFilter !== "all") params.set("triggerType", triggerFilter);
      if (lineFilter !== "all") params.set("line", lineFilter);
      if (search.trim()) params.set("search", search.trim());
      params.set("limit", String(PAGE_SIZE));
      params.set("offset", String(offset));

      const res = await fetch(`/api/gestao/marketing-audit/classification?${params.toString()}`, {
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível carregar auditorias de classificação CWR.");
        return;
      }
      setItems(Array.isArray(data?.items) ? data.items : []);
      setTotal(Number(data?.total || 0));
    } catch {
      toast.error("Erro de conexão ao carregar classificações CWR.");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, triggerFilter, lineFilter, search, offset]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchAudits();
    }, 200);
    return () => clearTimeout(t);
  }, [fetchAudits]);

  const runReevalForDeal = async (dealId: string, force: boolean) => {
    if (!canManage || !dealId.trim()) return;
    setBusyDealIds((prev) => ({ ...prev, [dealId]: true }));
    try {
      const res = await fetch("/api/gestao/marketing-audit/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "reeval",
          dealId: dealId.trim(),
          force,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível reavaliar o card.");
        return;
      }
      toast.success("Reavaliação CWR executada com sucesso.");
      await fetchAudits();
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao reavaliar negociação.");
    } finally {
      setBusyDealIds((prev) => ({ ...prev, [dealId]: false }));
    }
  };

  const handleManualReevalSubmit = async () => {
    if (!manualDealId.trim()) {
      toast.error("Informe o ID da negociação (dealId) para reavaliar.");
      return;
    }
    setRunningManualReeval(true);
    try {
      await runReevalForDeal(manualDealId.trim(), manualForce);
      setManualDealId("");
    } finally {
      setRunningManualReeval(false);
    }
  };

  const handleToggleLock = async (row: CwrClassificationAuditItemDto) => {
    if (!canManage) return;
    const nextLocked = !row.manualLocked;
    setBusyDealIds((prev) => ({ ...prev, [row.dealId]: true }));
    try {
      const res = await fetch("/api/gestao/marketing-audit/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "lock",
          dealId: row.dealId,
          locked: nextLocked,
          reason: nextLocked
            ? "Travado manualmente no painel Auditoria MKT"
            : "Destravado manualmente no painel Auditoria MKT",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Erro ao alterar trava manual do card.");
        return;
      }
      toast.success(
        nextLocked
          ? "Classificação travada — gatilhos automáticos não alterarão este card."
          : "Classificação destravada — gatilhos automáticos liberados.",
      );
      setItems((prev) =>
        prev.map((x) => (x.dealId === row.dealId ? { ...x, manualLocked: nextLocked } : x)),
      );
    } catch {
      toast.error("Erro de conexão ao atualizar trava manual.");
    } finally {
      setBusyDealIds((prev) => ({ ...prev, [row.dealId]: false }));
    }
  };

  const openDetail = (row: CwrClassificationAuditItemDto) => {
    setDetailRow(row);
    setDetailLineOverride(row.newLine || row.currentLine || "");
    setDetailMachineOverride(row.newMachine || row.currentMachine || "");
    setDetailLockAfter(false);
    setDetailNote("");
  };

  const handleResolveDetail = async (decision: "approve" | "reject") => {
    if (!detailRow || !canManage) return;
    setResolvingDetail(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "resolve",
          auditId: detailRow.id,
          decision,
          ...(decision === "approve" && detailLineOverride
            ? { overrideLine: detailLineOverride }
            : {}),
          ...(decision === "approve"
            ? { overrideMachine: detailMachineOverride.trim() || null, lockAfter: detailLockAfter }
            : {}),
          ...(detailNote.trim() ? { note: detailNote.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Erro ao resolver classificação.");
        return;
      }
      toast.success(
        decision === "approve"
          ? "Classificação CWR aprovada e aplicada."
          : "Sugestão de classificação rejeitada.",
      );
      setDetailRow(null);
      await fetchAudits();
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao resolver classificação.");
    } finally {
      setResolvingDetail(false);
    }
  };

  const fieldsReady = Boolean(cwrFieldsProvisioned?.ready);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  return (
    <div className="space-y-5 pb-6">
      {/* 1. Status de Campos CWR + Configurações */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-primary" />
              Classificação Comercial CWR ({aiPersonaName} · 2 Camadas)
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Camada 1 determinística ($0 IA via catálogo/produtos) + Camada 2 Vertex AI (
              <code className="text-[10px]">gemini-2.5-flash</code>) sob gatilhos pós-transferência
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SystemTooltip
              content={
                fieldsReady
                  ? "Os campos customizados SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE estão provisionados"
                  : "Cria/vincula os campos customizados SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE no funil comercial"
              }
            >
              <button
                type="button"
                disabled={!canManage || provisioningFields}
                onClick={() => void handleProvisionFields()}
                className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                  fieldsReady
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                }`}
              >
                {provisioningFields ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : fieldsReady ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <Wrench className="h-3.5 w-3.5" />
                )}
                <span>{fieldsReady ? "Campos CWR Provisionados" : "Provisionar Campos CWR"}</span>
              </button>
            </SystemTooltip>

            <SystemTooltip
              content={
                canManage
                  ? "Salvar configurações de classificação e gatilhos CWR"
                  : "Somente gestores autorizados podem alterar configurações"
              }
            >
              <button
                type="button"
                disabled={!canManage || savingSettings}
                onClick={() => void handleSaveCwrConfig()}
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
        </div>

        {/* Row 1: Main toggle, pipeline, confidence slider */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-foreground">Classificação Automática CWR</p>
              <p className="text-[10px] text-muted-foreground">
                Ativa reavaliação contínua pós-transferência
              </p>
            </div>
            <Switch checked={cwrEnabled} onCheckedChange={setCwrEnabled} disabled={!canManage} />
          </div>

          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                Limiar de Confiança (Auto-Aplicação)
              </label>
              <span className="text-xs font-extrabold text-primary tabular-nums">
                {confidenceThresholdPct}%
              </span>
            </div>
            <Slider
              value={[confidenceThresholdPct]}
              min={50}
              max={100}
              step={1}
              disabled={!canManage}
              onValueChange={(vals) => {
                if (typeof vals[0] === "number") setConfidenceThresholdPct(vals[0]);
              }}
            />
            <p className="text-[10px] text-muted-foreground">
              Abaixo de {confidenceThresholdPct}% vai para fila humana de revisão
            </p>
          </div>

          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
              <Layers className="h-3 w-3" />
              Funil Principal CWR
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

        {/* Row 2: 4 Post-Transfer Triggers */}
        <div className="space-y-2">
          <p className="text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
            Gatilhos Pós-Transferência Individuais (4 eventos monitorados)
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-foreground">1. Valor Alterado</p>
                <p className="text-[10px] text-muted-foreground">Mudança de valor/desconto</p>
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
                <p className="text-[10px] text-muted-foreground">Item adicionado/removido</p>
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
                <p className="text-[10px] text-muted-foreground">Troca de consultor/carteira</p>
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
                <p className="text-[10px] text-muted-foreground">Card marcado como ganho</p>
              </div>
              <Switch checked={triggerWon} onCheckedChange={setTriggerWon} disabled={!canManage} />
            </div>
          </div>
        </div>

        {/* Row 3: Debounce & Bulk ignore */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-foreground">Debounce de Reavaliação (seg)</p>
              <p className="text-[10px] text-muted-foreground">
                Agrupa edições seguidas no mesmo card antes de chamar {aiPersonaName}
              </p>
            </div>
            <input
              type="number"
              min={0}
              max={600}
              disabled={!canManage}
              value={debounceSec}
              onChange={(e) => setDebounceSec(Number(e.target.value))}
              className="w-20 h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground text-right focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 shrink-0"
            />
          </div>

          <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-foreground">
                Ignorar Edição em Massa (cards/lote)
              </p>
              <p className="text-[10px] text-muted-foreground">
                Lotes com ≥ N cards são ignorados para evitar picos de custo IA
              </p>
            </div>
            <input
              type="number"
              min={1}
              max={500}
              disabled={!canManage}
              value={bulkThreshold}
              onChange={(e) => setBulkThreshold(Number(e.target.value))}
              className="w-20 h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground text-right focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 shrink-0"
            />
          </div>
        </div>
      </div>

      {/* 2. Reavaliação Sob Demanda por Deal ID */}
      <div className="rounded-2xl border border-border bg-card p-3.5 flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[220px]">
          <input
            type="text"
            disabled={!canManage || runningManualReeval}
            value={manualDealId}
            onChange={(e) => setManualDealId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleManualReevalSubmit();
            }}
            placeholder="Reavaliar card específico sob demanda: cole o ID da negociação (dealId)..."
            className="w-full h-9 rounded-xl border border-border bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
          />
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
          <Checkbox
            checked={manualForce}
            onCheckedChange={(v) => setManualForce(v === true)}
            disabled={!canManage || runningManualReeval}
          />
          <span className="text-[11px] font-semibold">Ignorar trava manual</span>
        </label>
        <SystemTooltip
          content={
            canManage
              ? "Executa classificação CWR (determinística + Vertex AI se necessário) neste card agora"
              : "Somente gestores autorizados podem disparar reavaliação manual"
          }
        >
          <button
            type="button"
            disabled={!canManage || runningManualReeval || !manualDealId.trim()}
            onClick={() => void handleManualReevalSubmit()}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
          >
            {runningManualReeval ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>Reavaliar Agora</span>
          </button>
        </SystemTooltip>
      </div>

      {/* 3. Tabela de Auditoria de Classificação CWR */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-2 bg-muted/20">
          <div>
            <h3 className="text-xs font-extrabold text-foreground">
              Trilha de Auditoria de Classificação CWR
              <span className="ml-1.5 text-[11px] font-bold text-muted-foreground tabular-nums">
                ({total.toLocaleString("pt-BR")})
              </span>
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Alterações de SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE com trava individual e
              reavaliação sob demanda
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setOffset(0);
                }}
                placeholder="Buscar card, máquina..."
                className="h-8 pl-8 pr-3 w-44 rounded-xl border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>

            <Select
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v);
                setOffset(0);
              }}
            >
              <SelectTrigger className="h-8 w-36 text-xs rounded-xl">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">
                  Todos Status
                </SelectItem>
                <SelectItem value="applied" className="text-xs">
                  Aplicado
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
                <SelectItem value="skipped_locked" className="text-xs">
                  Travado (Ignorado)
                </SelectItem>
                <SelectItem value="unchanged" className="text-xs">
                  Sem Alteração
                </SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={triggerFilter}
              onValueChange={(v) => {
                setTriggerFilter(v);
                setOffset(0);
              }}
            >
              <SelectTrigger className="h-8 w-40 text-xs rounded-xl">
                <SelectValue placeholder="Gatilho" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">
                  Todos Gatilhos
                </SelectItem>
                <SelectItem value="hitl_auto" className="text-xs">
                  HITL Automático
                </SelectItem>
                <SelectItem value="sdr_edit" className="text-xs">
                  Edição SDR
                </SelectItem>
                <SelectItem value="value_changed" className="text-xs">
                  Alteração de Valor
                </SelectItem>
                <SelectItem value="products_changed" className="text-xs">
                  Alteração de Produtos
                </SelectItem>
                <SelectItem value="owner_changed" className="text-xs">
                  Troca de Responsável
                </SelectItem>
                <SelectItem value="deal_won" className="text-xs">
                  Negociação Vendida
                </SelectItem>
                <SelectItem value="backfill" className="text-xs">
                  Backfill Histórico
                </SelectItem>
                <SelectItem value="manual_reeval" className="text-xs">
                  Reavaliação Manual
                </SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={lineFilter}
              onValueChange={(v) => {
                setLineFilter(v);
                setOffset(0);
              }}
            >
              <SelectTrigger className="h-8 w-36 text-xs rounded-xl">
                <SelectValue placeholder="Linha" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">
                  Todas as Linhas
                </SelectItem>
                {CWR_LINE_OPTIONS.map((opt) => (
                  <SelectItem key={opt} value={opt} className="text-xs">
                    {opt}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <SystemTooltip content="Atualizar auditorias CWR">
              <button
                type="button"
                onClick={() => void fetchAudits()}
                disabled={loading}
                className="p-1.5 rounded-xl border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            </SystemTooltip>
          </div>
        </div>

        <div className="overflow-x-auto">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>Carregando classificações CWR...</span>
            </div>
          ) : items.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              Nenhum registro de classificação CWR encontrado com os filtros atuais.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2.5">Data/Hora</th>
                  <th className="px-3 py-2.5">Negociação</th>
                  <th className="px-3 py-2.5">Gatilho</th>
                  <th className="px-3 py-2.5">Antes → Depois</th>
                  <th className="px-3 py-2.5">Método</th>
                  <th className="px-3 py-2.5">Conf.</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-xs">
                {items.map((row) => {
                  const st = formatCwrStatusMeta(row.status);
                  const vertex = isVertexMethod(null, row.aiModel, row.evidence);
                  const busy = Boolean(busyDealIds[row.dealId]);

                  return (
                    <tr key={row.id} className="hover:bg-muted/20 transition-colors">
                      <td className="px-3 py-2.5 whitespace-nowrap text-[11px] text-muted-foreground tabular-nums">
                        {formatDateTimeBr(row.createdAt)}
                      </td>
                      <td className="px-3 py-2.5 max-w-[230px]">
                        <p className="font-bold text-foreground truncate flex items-center gap-1">
                          {row.manualLocked && (
                            <SystemTooltip content="Classificação travada manualmente">
                              <Lock className="h-3 w-3 text-amber-500 shrink-0" />
                            </SystemTooltip>
                          )}
                          <span className="truncate">{row.dealTitle || row.dealId}</span>
                        </p>
                        {row.pipelineName && (
                          <p className="text-[10px] text-muted-foreground truncate">
                            {row.pipelineName}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-[11px] font-medium text-foreground">
                        {formatCwrTriggerLabel(row.triggerType)}
                      </td>
                      <td className="px-3 py-2.5 max-w-[300px]">
                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${formatCwrLineBadgeClass(row.previousLine)}`}
                          >
                            {row.previousLine || "—"}
                          </span>
                          <ArrowRight className="h-3 w-3 text-muted-foreground shrink-0" />
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${formatCwrLineBadgeClass(row.newLine)}`}
                          >
                            {row.newLine || "—"}
                          </span>
                        </div>
                        {(row.previousMachine || row.newMachine) && (
                          <p className="text-[10px] text-muted-foreground truncate mt-0.5">
                            {row.previousMachine || "—"} →{" "}
                            <strong className="text-foreground">{row.newMachine || "—"}</strong>
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                            vertex
                              ? "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30"
                              : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                          }`}
                        >
                          <Cpu className="h-2.5 w-2.5" />
                          {vertex ? "Vertex AI" : "Determinístico"}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-[11px] font-bold tabular-nums">
                        {formatConfidencePct(row.confidence)}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${st.className}`}
                        >
                          {st.label}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <SystemTooltip
                            content={
                              row.manualLocked
                                ? "Destravar classificação manual deste card"
                                : "Travar classificação manual (protege contra futuras reavaliações automáticas)"
                            }
                          >
                            <button
                              type="button"
                              disabled={!canManage || busy}
                              onClick={() => void handleToggleLock(row)}
                              className={`p-1.5 rounded-lg border transition cursor-pointer disabled:opacity-40 ${
                                row.manualLocked
                                  ? "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  : "border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              {row.manualLocked ? (
                                <Lock className="h-3.5 w-3.5" />
                              ) : (
                                <Unlock className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </SystemTooltip>

                          <SystemTooltip content="Reavaliar este card agora">
                            <button
                              type="button"
                              disabled={!canManage || busy}
                              onClick={() => void runReevalForDeal(row.dealId, false)}
                              className="p-1.5 rounded-lg border border-border bg-card hover:bg-muted text-muted-foreground hover:text-primary transition cursor-pointer disabled:opacity-40"
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </SystemTooltip>

                          <SystemTooltip content="Ver justificativa completa e evidências">
                            <button
                              type="button"
                              onClick={() => openDetail(row)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border bg-card hover:bg-muted text-[11px] font-bold text-foreground transition cursor-pointer"
                            >
                              <Eye className="h-3 w-3" />
                              <span>Ver</span>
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

        {total > PAGE_SIZE && (
          <div className="px-4 py-2.5 border-t border-line flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Página {currentPage} de {totalPages} ({total.toLocaleString("pt-BR")} registros)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-foreground font-semibold disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Anterior
              </button>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset((o) => o + PAGE_SIZE)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-foreground font-semibold disabled:opacity-40 cursor-pointer"
              >
                Próxima
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal Detalhes / Revisão */}
      <Dialog open={Boolean(detailRow)} onOpenChange={(open) => !open && setDetailRow(null)}>
        <DialogContent className="max-w-2xl rounded-2xl">
          {detailRow && (
            <>
              <DialogHeader>
                <DialogTitle className="text-sm font-extrabold">
                  Auditoria CWR · {detailRow.dealTitle || detailRow.dealId}
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {formatCwrTriggerLabel(detailRow.triggerType)} ·{" "}
                  {formatDateTimeBr(detailRow.createdAt)} · Confiança{" "}
                  {formatConfidencePct(detailRow.confidence)}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 max-h-[65vh] overflow-y-auto pr-1 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">Antes</p>
                    <p className="font-bold text-foreground">
                      Linha: {detailRow.previousLine || "Vazio"}
                    </p>
                    <p className="text-muted-foreground">
                      Máquina: {detailRow.previousMachine || "Vazio"}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">
                      Proposto / Aplicado
                    </p>
                    <p className="font-bold text-foreground">
                      Linha: {detailRow.newLine || "Vazio"}
                    </p>
                    <p className="text-muted-foreground">
                      Máquina: {detailRow.newMachine || "Vazio"}
                    </p>
                  </div>
                </div>

                {detailRow.rationale && (
                  <div className="rounded-xl border border-border bg-card p-3 space-y-1">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">
                      Justificativa (
                      {isVertexMethod(null, detailRow.aiModel, detailRow.evidence)
                        ? `Vertex AI · ${detailRow.aiModel || "gemini-2.5-flash"}`
                        : "Determinístico"}
                      )
                    </p>
                    <p className="text-xs text-foreground leading-relaxed">{detailRow.rationale}</p>
                    {(detailRow.aiTokensIn || detailRow.aiTokensOut) && (
                      <p className="text-[10px] text-muted-foreground pt-1 font-mono">
                        Tokens: {detailRow.aiTokensIn ?? 0} in / {detailRow.aiTokensOut ?? 0} out
                      </p>
                    )}
                  </div>
                )}

                <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                  <p className="text-[10px] font-bold uppercase text-muted-foreground">
                    Evidências Estruturadas
                  </p>
                  <pre className="text-[11px] font-mono whitespace-pre-wrap break-all text-muted-foreground">
                    {JSON.stringify(detailRow.evidence || {}, null, 2)}
                  </pre>
                </div>

                {detailRow.status === "pending_review" && canManage && (
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/5 p-3 space-y-2.5">
                    <p className="text-[11px] font-extrabold text-foreground">
                      Resolver Revisão Pendente
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-muted-foreground uppercase">
                          SEMI - PERSONNALITÉ
                        </label>
                        <Select
                          value={detailLineOverride || "__none__"}
                          onValueChange={(v) => setDetailLineOverride(v === "__none__" ? "" : v)}
                        >
                          <SelectTrigger className="h-8.5 text-xs rounded-xl">
                            <SelectValue placeholder="Selecione..." />
                          </SelectTrigger>
                          <SelectContent>
                            {CWR_LINE_OPTIONS.map((opt) => (
                              <SelectItem key={opt} value={opt} className="text-xs">
                                {opt}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-muted-foreground uppercase">
                          MÁQUINA DE INTERESSE
                        </label>
                        <input
                          type="text"
                          value={detailMachineOverride}
                          onChange={(e) => setDetailMachineOverride(e.target.value)}
                          className="w-full h-8.5 rounded-xl border border-border bg-card px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                        />
                      </div>
                    </div>
                    <input
                      type="text"
                      value={detailNote}
                      onChange={(e) => setDetailNote(e.target.value)}
                      placeholder="Nota opcional da revisão..."
                      className="w-full h-8.5 rounded-xl border border-border bg-card px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                    <label className="inline-flex items-center gap-2 text-[11px] text-foreground cursor-pointer">
                      <Checkbox
                        checked={detailLockAfter}
                        onCheckedChange={(v) => setDetailLockAfter(v === true)}
                      />
                      <span>Travar classificação manual após aprovar</span>
                    </label>
                  </div>
                )}
              </div>

              <DialogFooter className="gap-2">
                {detailRow.status === "pending_review" && canManage && (
                  <>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleResolveDetail("approve")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Aprovar &amp; Aplicar
                    </button>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleResolveDetail("reject")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Rejeitar
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setDetailRow(null)}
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
