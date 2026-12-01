import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Coins,
  Cpu,
  Database,
  GitMerge,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Rocket,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { CrmDatePicker } from "@/components/crm/CrmDatePicker";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  formatBrlFromUsd,
  formatConfidencePct,
  formatCwrLineBadgeClass,
  formatDateTimeBr,
  formatUsd,
  type BackfillJobStatus,
  type BackfillJobType,
  type MarketingBackfillJobDetailResponse,
  type MarketingBackfillJobDto,
  type MarketingBackfillJobItemDto,
  type PipelineOptionDto,
} from "./types";

interface BackfillSubtabProps {
  pipelines: PipelineOptionDto[];
  canManage: boolean;
  onRefreshOverview: () => void;
}

const ITEMS_PAGE_SIZE = 30;

function formatJobStatusMeta(status: BackfillJobStatus | string): {
  label: string;
  className: string;
} {
  switch (status) {
    case "pending":
      return {
        label: "Na Fila",
        className: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
      };
    case "running":
      return {
        label: "Processando",
        className: "bg-primary/15 text-primary border-primary/30",
      };
    case "ready_to_apply":
      return {
        label: "Prévia Pronta",
        className: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35",
      };
    case "paused":
      return {
        label: "Pausado",
        className: "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30",
      };
    case "completed":
      return {
        label: "Concluído",
        className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
      };
    case "failed":
      return {
        label: "Falhou",
        className: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
      };
    case "cancelled":
      return {
        label: "Cancelado",
        className: "bg-muted text-muted-foreground border-border",
      };
    default:
      return {
        label: status,
        className: "bg-muted text-muted-foreground border-border",
      };
  }
}

function formatItemStatusMeta(status: string): { label: string; className: string } {
  switch (status) {
    case "preview":
      return {
        label: "Prévia",
        className: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
      };
    case "applied":
      return {
        label: "Aplicado",
        className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
      };
    case "pending_review":
      return {
        label: "Fila Revisão",
        className: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35",
      };
    case "skipped":
      return {
        label: "Ignorado",
        className: "bg-muted text-muted-foreground border-border",
      };
    case "error":
      return {
        label: "Erro",
        className: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
      };
    default:
      return {
        label: status,
        className: "bg-muted text-muted-foreground border-border",
      };
  }
}

function summarizeBeforeOrProposed(
  data: Record<string, unknown> | null | undefined,
  jobType: BackfillJobType,
): { primary: string; secondary: string | null } {
  if (!data || typeof data !== "object") return { primary: "—", secondary: null };
  if (jobType === "cwr_classification") {
    const line = String(data.semiPersonnalite || data.line || "").trim();
    const machine = String(data.machineOfInterest || data.machine || "").trim();
    return {
      primary: line || "Vazio",
      secondary: machine || null,
    };
  }
  const campaign = String(data.campaign || data.utmCampaign || "").trim();
  const source = String(data.source || data.utmSource || "").trim();
  return {
    primary: campaign || "Sem campanha",
    secondary: source ? `Fonte: ${source}` : null,
  };
}

export function BackfillSubtab({ pipelines, canManage, onRefreshOverview }: BackfillSubtabProps) {
  // ── 1. Launcher form state ──────────────────────────────────────────────────
  const [jobType, setJobType] = useState<BackfillJobType>("cwr_classification");
  const [createdFrom, setCreatedFrom] = useState<string | null>(null);
  const [createdTo, setCreatedTo] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<string[]>(["open", "won", "lost"]);
  const [pipelineId, setPipelineId] = useState<string>("");
  const [excludeBlackNovember, setExcludeBlackNovember] = useState(true);
  const [onlyEmpty, setOnlyEmpty] = useState(true);
  const [limit, setLimit] = useState<number>(300);
  const [launching, setLaunching] = useState(false);

  // ── 2. Jobs list & selected job detail ──────────────────────────────────────
  const [jobs, setJobs] = useState<MarketingBackfillJobDto[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MarketingBackfillJobDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [itemStatusFilter, setItemStatusFilter] = useState<string>("all");
  const [itemOffset, setItemOffset] = useState(0);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const fetchJobs = useCallback(async (selectFirstIfEmpty = false) => {
    setLoadingJobs(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/backfill", {
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível carregar jobs de backfill.");
        return;
      }
      const list: MarketingBackfillJobDto[] = Array.isArray(data?.jobs) ? data.jobs : [];
      setJobs(list);
      if (selectFirstIfEmpty && list.length > 0) {
        setSelectedJobId((prev) => prev || list[0].id);
      }
    } catch {
      toast.error("Erro de conexão ao carregar histórico de backfills.");
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  const fetchJobDetail = useCallback(
    async (jobId: string, silent = false) => {
      if (!silent) setLoadingDetail(true);
      try {
        const params = new URLSearchParams();
        params.set("jobId", jobId);
        params.set("limit", String(ITEMS_PAGE_SIZE));
        params.set("offset", String(itemOffset));
        if (itemStatusFilter !== "all") params.set("status", itemStatusFilter);

        const res = await fetch(`/api/gestao/marketing-audit/backfill?${params.toString()}`, {
          credentials: "include",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return;
        const nextDetail: MarketingBackfillJobDetailResponse = {
          job: data?.job || null,
          items: Array.isArray(data?.items) ? data.items : [],
          totalItems: Number(data?.totalItems || 0),
          statusCounts: data?.statusCounts || {},
        };
        setDetail(nextDetail);
        if (nextDetail.job) {
          setJobs((prev) => prev.map((j) => (j.id === nextDetail.job!.id ? nextDetail.job! : j)));
        }
      } catch {
        // Silent retry on next poll
      } finally {
        if (!silent) setLoadingDetail(false);
      }
    },
    [itemOffset, itemStatusFilter],
  );

  useEffect(() => {
    void fetchJobs(true);
  }, [fetchJobs]);

  useEffect(() => {
    if (!selectedJobId) {
      setDetail(null);
      return;
    }
    void fetchJobDetail(selectedJobId);
  }, [selectedJobId, fetchJobDetail]);

  const activeJob = useMemo(
    () => detail?.job || jobs.find((j) => j.id === selectedJobId) || null,
    [detail?.job, jobs, selectedJobId],
  );

  const isPolling = activeJob?.status === "pending" || activeJob?.status === "running";

  useEffect(() => {
    if (!selectedJobId || !isPolling) return;
    const timer = setInterval(() => {
      void fetchJobDetail(selectedJobId, true);
    }, 3000);
    return () => clearInterval(timer);
  }, [selectedJobId, isPolling, fetchJobDetail]);

  const toggleStatusFilter = (st: string) => {
    setStatuses((prev) =>
      prev.includes(st) ? (prev.length > 1 ? prev.filter((x) => x !== st) : prev) : [...prev, st],
    );
  };

  const handleCreateDryRun = async () => {
    if (!canManage) return;
    setLaunching(true);
    try {
      const filters: Record<string, unknown> = {
        statuses,
        excludeBlackNovemberBulk2211: excludeBlackNovember,
        onlyEmpty,
      };
      if (createdFrom) filters.createdFrom = createdFrom;
      if (createdTo) filters.createdTo = createdTo;
      if (pipelineId) filters.pipelineId = pipelineId;
      if (Number.isFinite(limit) && limit > 0) filters.limit = Math.trunc(limit);

      const res = await fetch("/api/gestao/marketing-audit/backfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "create_dry_run",
          jobType,
          filters,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível iniciar o Dry-Run.");
        return;
      }
      const createdJob: MarketingBackfillJobDto | null = data?.job || null;
      toast.success("Dry-Run criado e em execução! Acompanhe a prévia e o custo estimado abaixo.");
      setSelectedItemIds(new Set());
      setItemOffset(0);
      setItemStatusFilter("all");
      await fetchJobs(false);
      if (createdJob?.id) {
        setSelectedJobId(createdJob.id);
        await fetchJobDetail(createdJob.id);
      }
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao criar Dry-Run de backfill.");
    } finally {
      setLaunching(false);
    }
  };

  const handleJobAction = async (action: "apply" | "pause" | "resume" | "cancel") => {
    if (!canManage || !activeJob) return;
    setActionBusy(action);
    try {
      const payload: Record<string, unknown> = {
        action,
        jobId: activeJob.id,
      };
      if (action === "apply" && selectedItemIds.size > 0) {
        payload.itemIds = Array.from(selectedItemIds);
      }
      const res = await fetch("/api/gestao/marketing-audit/backfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || `Erro ao executar ação '${action}' no job.`);
        return;
      }
      const msgMap: Record<string, string> = {
        apply:
          selectedItemIds.size > 0
            ? `Aplicação iniciada para ${selectedItemIds.size} item(ns) selecionado(s).`
            : "Aplicação do lote iniciada em background!",
        pause: "Job pausado.",
        resume: "Job retomado.",
        cancel: "Job cancelado.",
      };
      toast.success(msgMap[action]);
      setSelectedItemIds(new Set());
      await fetchJobDetail(activeJob.id);
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao controlar job de backfill.");
    } finally {
      setActionBusy(null);
    }
  };

  const progressPct = useMemo(() => {
    if (!activeJob || activeJob.totalCandidates <= 0) return 0;
    return Math.min(100, Math.round((activeJob.processedCount / activeJob.totalCandidates) * 100));
  }, [activeJob]);

  const previewItemsOnPage = useMemo(
    () => (detail?.items || []).filter((it) => it.status === "preview"),
    [detail?.items],
  );

  const toggleItemSelection = (id: string, checked: boolean) => {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const totalItemPages = Math.max(1, Math.ceil((detail?.totalItems || 0) / ITEMS_PAGE_SIZE));
  const currentItemPage = Math.floor(itemOffset / ITEMS_PAGE_SIZE) + 1;

  return (
    <div className="space-y-5 pb-6">
      {/* 1. Lançador de Backfill Histórico */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
              <Database className="h-3.5 w-3.5 text-primary" />
              Lançador de Backfill Histórico (Dry-Run Obrigatório)
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Simule o lote, confira o diff item a item e o custo Vertex AI estimado antes de gravar
              qualquer dado no CRM
            </p>
          </div>

          {/* Job type selector */}
          <div className="flex items-center rounded-xl border border-border bg-background p-0.5">
            <button
              type="button"
              onClick={() => setJobType("cwr_classification")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                jobType === "cwr_classification"
                  ? "bg-primary text-primary-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Classificação CWR</span>
            </button>
            <button
              type="button"
              onClick={() => setJobType("rd_wa_attribution")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                jobType === "rd_wa_attribution"
                  ? "bg-primary text-primary-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <GitMerge className="h-3.5 w-3.5" />
              <span>Atribuição Retroativa (De-Para)</span>
            </button>
          </div>
        </div>

        {/* Filters Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              Data Inicial (Criação)
            </label>
            <CrmDatePicker
              value={createdFrom}
              onChange={setCreatedFrom}
              placeholder="Desde o início..."
              tooltipText="Filtrar cards criados a partir desta data"
              footerPrefix="De:"
              disabled={!canManage || launching}
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              Data Final (Criação)
            </label>
            <CrmDatePicker
              value={createdTo}
              onChange={setCreatedTo}
              placeholder="Até hoje..."
              tooltipText="Filtrar cards criados até esta data"
              footerPrefix="Até:"
              disabled={!canManage || launching}
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              Funil CRM (Opcional)
            </label>
            <Select
              value={pipelineId || "__all__"}
              onValueChange={(v) => setPipelineId(v === "__all__" ? "" : v)}
              disabled={!canManage || launching}
            >
              <SelectTrigger className="h-8 text-xs rounded-lg">
                <SelectValue placeholder="Funil CWR padrão / Todos" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__" className="text-xs">
                  Padrão do Motor (FUNIL CWR)
                </SelectItem>
                {pipelines.map((p) => (
                  <SelectItem key={p.id} value={p.id} className="text-xs">
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              Limite Máximo de Cards
            </label>
            <input
              type="number"
              min={1}
              max={5000}
              disabled={!canManage || launching}
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value) || 300)}
              className="w-full h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
            />
          </div>
        </div>

        {/* Status multi-toggle & safety checkboxes */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-border/60">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                Status:
              </span>
              {(
                [
                  { id: "open", label: "Aberto" },
                  { id: "won", label: "Ganho" },
                  { id: "lost", label: "Perdido" },
                ] as const
              ).map((st) => {
                const active = statuses.includes(st.id);
                return (
                  <button
                    key={st.id}
                    type="button"
                    disabled={!canManage || launching}
                    onClick={() => toggleStatusFilter(st.id)}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition cursor-pointer disabled:opacity-50 ${
                      active
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border bg-muted/30 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {st.label}
                  </button>
                );
              })}
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
              <Checkbox
                checked={excludeBlackNovember}
                onCheckedChange={(v) => setExcludeBlackNovember(v === true)}
                disabled={!canManage || launching}
              />
              <span className="font-semibold text-[11px]">
                Excluir carga em massa Black November (22/11)
              </span>
            </label>

            <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
              <Checkbox
                checked={onlyEmpty}
                onCheckedChange={(v) => setOnlyEmpty(v === true)}
                disabled={!canManage || launching}
              />
              <span className="font-semibold text-[11px]">
                Somente cards sem preenchimento (onlyEmpty)
              </span>
            </label>
          </div>

          <SystemTooltip
            content={
              canManage
                ? "Cria job em modo prévia (dry_run) sem alterar nenhum card no CRM"
                : "Somente gestores autorizados podem executar backfills"
            }
          >
            <button
              type="button"
              disabled={!canManage || launching}
              onClick={() => void handleCreateDryRun()}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-extrabold shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              {launching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Rocket className="h-3.5 w-3.5" />
              )}
              <span>Executar Dry-Run (Prévia + Custo)</span>
            </button>
          </SystemTooltip>
        </div>
      </div>

      {/* 2. Seletor de Jobs + Painel de Progresso */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Lista lateral de jobs */}
        <div className="lg:col-span-4 rounded-2xl border border-border bg-card overflow-hidden flex flex-col">
          <div className="px-3.5 py-2.5 border-b border-line bg-muted/20 flex items-center justify-between">
            <span className="text-xs font-extrabold text-foreground">
              Jobs Recentes ({jobs.length})
            </span>
            <SystemTooltip content="Atualizar lista de jobs">
              <button
                type="button"
                onClick={() => void fetchJobs(false)}
                disabled={loadingJobs}
                className="p-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingJobs ? "animate-spin" : ""}`} />
              </button>
            </SystemTooltip>
          </div>
          <div className="divide-y divide-line max-h-[420px] overflow-y-auto">
            {loadingJobs && jobs.length === 0 ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Carregando jobs...</span>
              </div>
            ) : jobs.length === 0 ? (
              <div className="py-8 px-4 text-center text-xs text-muted-foreground">
                Nenhum job de backfill executado ainda.
              </div>
            ) : (
              jobs.map((job) => {
                const st = formatJobStatusMeta(job.status);
                const selected = job.id === selectedJobId;
                const pct =
                  job.totalCandidates > 0
                    ? Math.min(100, Math.round((job.processedCount / job.totalCandidates) * 100))
                    : 0;
                return (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => {
                      setSelectedJobId(job.id);
                      setItemOffset(0);
                      setItemStatusFilter("all");
                      setSelectedItemIds(new Set());
                    }}
                    className={`w-full text-left p-3 space-y-1.5 transition cursor-pointer ${
                      selected ? "bg-primary/8 border-l-2 border-l-primary" : "hover:bg-muted/30"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-foreground truncate">
                        {job.jobType === "cwr_classification"
                          ? "Classificação CWR"
                          : "Atribuição De-Para"}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded-md border text-[9px] font-extrabold shrink-0 ${st.className}`}
                      >
                        {st.label}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                      <span>
                        Modo: <strong className="text-foreground">{job.mode}</strong>
                      </span>
                      <span className="tabular-nums">
                        {job.processedCount}/{job.totalCandidates} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full bg-primary transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                      <span>{formatDateTimeBr(job.createdAt)}</span>
                      <span className="tabular-nums font-semibold">
                        Est.: {formatUsd(job.estimatedCostUsd)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Detalhe do Job Selecionado */}
        <div className="lg:col-span-8 rounded-2xl border border-border bg-card p-4 space-y-4">
          {!activeJob ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              Selecione um job à esquerda ou lance um novo Dry-Run acima.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-extrabold text-foreground">
                      {activeJob.jobType === "cwr_classification"
                        ? "Backfill de Classificação CWR"
                        : "Backfill de Atribuição Retroativa (De-Para)"}
                    </h4>
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${
                        formatJobStatusMeta(activeJob.status).className
                      }`}
                    >
                      {formatJobStatusMeta(activeJob.status).label}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-muted border border-border text-[10px] font-bold uppercase">
                      {activeJob.mode === "dry_run" ? "Prévia (Dry-Run)" : "Aplicação (Apply)"}
                    </span>
                    {isPolling && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-primary">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Atualizando ao vivo...
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-0.5 font-mono">
                    Job {activeJob.id} · Criado em {formatDateTimeBr(activeJob.createdAt)}
                  </p>
                </div>

                {/* Action buttons */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeJob.status === "ready_to_apply" && (
                    <SystemTooltip
                      content={
                        canManage
                          ? "Aplica as alterações seguras do lote no CRM (itens com aviso de aprovação vão para fila de revisão)"
                          : "Somente gestores autorizados podem aplicar lotes"
                      }
                    >
                      <button
                        type="button"
                        disabled={!canManage || actionBusy !== null}
                        onClick={() => void handleJobAction("apply")}
                        className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold transition cursor-pointer disabled:opacity-50"
                      >
                        {actionBusy === "apply" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {selectedItemIds.size > 0
                            ? `Aplicar Selecionados (${selectedItemIds.size})`
                            : "Aplicar Lote"}
                        </span>
                      </button>
                    </SystemTooltip>
                  )}

                  {(activeJob.status === "pending" || activeJob.status === "running") && (
                    <button
                      type="button"
                      disabled={!canManage || actionBusy !== null}
                      onClick={() => void handleJobAction("pause")}
                      className="inline-flex items-center gap-1 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <Pause className="h-3.5 w-3.5" />
                      <span>Pausar</span>
                    </button>
                  )}

                  {(activeJob.status === "paused" || activeJob.status === "failed") && (
                    <button
                      type="button"
                      disabled={!canManage || actionBusy !== null}
                      onClick={() => void handleJobAction("resume")}
                      className="inline-flex items-center gap-1 h-8 px-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>Retomar</span>
                    </button>
                  )}

                  {activeJob.status !== "completed" && activeJob.status !== "cancelled" && (
                    <button
                      type="button"
                      disabled={!canManage || actionBusy !== null}
                      onClick={() => void handleJobAction("cancel")}
                      className="inline-flex items-center gap-1 h-8 px-3 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/15 text-rose-700 dark:text-rose-300 text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      <span>Cancelar</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Progress Bar */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-foreground">
                    Progresso: {activeJob.processedCount.toLocaleString("pt-BR")} /{" "}
                    {activeJob.totalCandidates.toLocaleString("pt-BR")} cards
                  </span>
                  <span className="font-extrabold text-primary tabular-nums">{progressPct}%</span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-muted overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      activeJob.status === "completed"
                        ? "bg-emerald-500"
                        : activeJob.status === "failed"
                          ? "bg-rose-500"
                          : "bg-primary"
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>

              {/* Metrics + Vertex AI Cost Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                  <p className="text-[10px] font-bold text-muted-foreground uppercase">
                    Determinístico ($0)
                  </p>
                  <p className="text-base font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {activeJob.deterministicCount.toLocaleString("pt-BR")}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                  <p className="text-[10px] font-bold text-muted-foreground uppercase">Vertex AI</p>
                  <p className="text-base font-extrabold text-violet-600 dark:text-violet-400 tabular-nums">
                    {activeJob.aiCount.toLocaleString("pt-BR")}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                  <p className="text-[10px] font-bold text-muted-foreground uppercase">
                    Aplicados / Revisão
                  </p>
                  <p className="text-base font-extrabold text-foreground tabular-nums">
                    {activeJob.autoAppliedCount} /{" "}
                    <span className="text-amber-600 dark:text-amber-400">
                      {activeJob.reviewQueuedCount}
                    </span>
                  </p>
                </div>
                <div className="rounded-xl border border-primary/25 bg-primary/5 p-2.5">
                  <p className="text-[10px] font-bold text-primary uppercase flex items-center gap-1">
                    <Coins className="h-3 w-3" />
                    Custo Vertex AI
                  </p>
                  <p className="text-sm font-extrabold text-foreground tabular-nums">
                    Est. {formatUsd(activeJob.estimatedCostUsd)}
                    <span className="text-[10px] font-semibold text-muted-foreground ml-1">
                      (~{formatBrlFromUsd(activeJob.estimatedCostUsd)})
                    </span>
                  </p>
                  <p className="text-[10px] text-muted-foreground tabular-nums">
                    Real: {formatUsd(activeJob.actualCostUsd)} (
                    {formatBrlFromUsd(activeJob.actualCostUsd)})
                  </p>
                </div>
              </div>

              {activeJob.lastError && (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-2.5 text-xs text-rose-700 dark:text-rose-300">
                  <strong>Último erro:</strong> {activeJob.lastError}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* 3. Tabela de Itens do Job (Prévia / Aplicados / Revisão) */}
      {activeJob && (
        <div className="rounded-2xl border border-border bg-card overflow-hidden">
          <div className="px-4 py-3 border-b border-line bg-muted/20 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-extrabold text-foreground mr-1">
                Itens do Lote ({(detail?.totalItems ?? 0).toLocaleString("pt-BR")}):
              </span>
              {(
                [
                  { id: "all", label: "Todos" },
                  { id: "preview", label: "Prévia" },
                  { id: "applied", label: "Aplicados" },
                  { id: "pending_review", label: "Fila Revisão" },
                  { id: "skipped", label: "Ignorados" },
                  { id: "error", label: "Erros" },
                ] as const
              ).map((tab) => {
                const count =
                  tab.id === "all"
                    ? Object.values(detail?.statusCounts || {}).reduce((a, b) => a + b, 0)
                    : detail?.statusCounts?.[tab.id] || 0;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setItemStatusFilter(tab.id);
                      setItemOffset(0);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                      itemStatusFilter === tab.id
                        ? "bg-primary text-primary-foreground"
                        : "bg-card border border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {tab.label} ({count})
                  </button>
                );
              })}
            </div>

            {activeJob.status === "ready_to_apply" &&
              previewItemsOnPage.length > 0 &&
              canManage && (
                <button
                  type="button"
                  onClick={() => {
                    const allSelected = previewItemsOnPage.every((it) =>
                      selectedItemIds.has(it.id),
                    );
                    setSelectedItemIds((prev) => {
                      const next = new Set(prev);
                      for (const it of previewItemsOnPage) {
                        if (allSelected) next.delete(it.id);
                        else next.add(it.id);
                      }
                      return next;
                    });
                  }}
                  className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                >
                  {previewItemsOnPage.every((it) => selectedItemIds.has(it.id))
                    ? "Desmarcar prévias da página"
                    : "Selecionar prévias da página"}
                </button>
              )}
          </div>

          <div className="overflow-x-auto">
            {loadingDetail && !detail ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Carregando prévia de itens...</span>
              </div>
            ) : !detail || detail.items.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted-foreground">
                Nenhum item neste status.
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                    {activeJob.status === "ready_to_apply" && canManage && (
                      <th className="px-3 py-2.5 w-8" />
                    )}
                    <th className="px-3 py-2.5">Negociação</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Método</th>
                    <th className="px-3 py-2.5">Antes → Proposto</th>
                    <th className="px-3 py-2.5">Conf.</th>
                    <th className="px-3 py-2.5">Justificativa / Alertas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-xs">
                  {detail.items.map((item: MarketingBackfillJobItemDto) => {
                    const st = formatItemStatusMeta(item.status);
                    const beforeSum = summarizeBeforeOrProposed(item.beforeData, activeJob.jobType);
                    const propSum = summarizeBeforeOrProposed(item.proposedData, activeJob.jobType);
                    const isAi = item.method === "vertex_ai";

                    return (
                      <tr key={item.id} className="hover:bg-muted/20 transition-colors">
                        {activeJob.status === "ready_to_apply" && canManage && (
                          <td className="px-3 py-2.5">
                            {item.status === "preview" && (
                              <Checkbox
                                checked={selectedItemIds.has(item.id)}
                                onCheckedChange={(v) => toggleItemSelection(item.id, v === true)}
                              />
                            )}
                          </td>
                        )}
                        <td className="px-3 py-2.5 max-w-[210px]">
                          <p className="font-bold text-foreground truncate">
                            {item.dealTitle || item.dealId}
                          </p>
                          <p className="text-[10px] font-mono text-muted-foreground truncate">
                            {item.dealId}
                          </p>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${st.className}`}
                          >
                            {st.label}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                              isAi
                                ? "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30"
                                : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                            }`}
                          >
                            <Cpu className="h-2.5 w-2.5" />
                            {isAi ? "Vertex AI" : item.method || "Determinístico"}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 max-w-[280px]">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                                activeJob.jobType === "cwr_classification"
                                  ? formatCwrLineBadgeClass(beforeSum.primary)
                                  : "bg-muted text-muted-foreground border-border"
                              }`}
                            >
                              {beforeSum.primary}
                            </span>
                            <ArrowRight className="h-3 w-3 text-muted-foreground shrink-0" />
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                                activeJob.jobType === "cwr_classification"
                                  ? formatCwrLineBadgeClass(propSum.primary)
                                  : "bg-primary/10 text-primary border-primary/25"
                              }`}
                            >
                              {propSum.primary}
                            </span>
                          </div>
                          {(beforeSum.secondary || propSum.secondary) && (
                            <p className="text-[10px] text-muted-foreground truncate mt-0.5">
                              {beforeSum.secondary || "—"} →{" "}
                              <strong className="text-foreground">
                                {propSum.secondary || "—"}
                              </strong>
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap font-bold text-[11px] tabular-nums">
                          {formatConfidencePct(item.confidence)}
                        </td>
                        <td className="px-3 py-2.5 max-w-[280px] space-y-1">
                          {item.requiresApproval && (
                            <SystemTooltip content="Este item não será mesclado/aplicado automaticamente; ao aplicar o lote ele será encaminhado para a fila humana de revisão">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/35 text-[10px] font-extrabold">
                                <AlertTriangle className="h-3 w-3" />
                                Requer Aprovação
                              </span>
                            </SystemTooltip>
                          )}
                          {item.errorMessage ? (
                            <p className="text-[11px] text-rose-600 dark:text-rose-400">
                              {item.errorMessage}
                            </p>
                          ) : item.rationale ? (
                            <p className="text-[11px] text-muted-foreground line-clamp-2">
                              {item.rationale}
                            </p>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {(detail?.totalItems || 0) > ITEMS_PAGE_SIZE && (
            <div className="px-4 py-2.5 border-t border-line flex items-center justify-between text-xs text-muted-foreground">
              <span>
                Página {currentItemPage} de {totalItemPages} (
                {(detail?.totalItems || 0).toLocaleString("pt-BR")} itens)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={itemOffset === 0}
                  onClick={() => setItemOffset((o) => Math.max(0, o - ITEMS_PAGE_SIZE))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-foreground font-semibold disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Anterior
                </button>
                <button
                  type="button"
                  disabled={itemOffset + ITEMS_PAGE_SIZE >= (detail?.totalItems || 0)}
                  onClick={() => setItemOffset((o) => o + ITEMS_PAGE_SIZE)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-foreground font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Próxima
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
