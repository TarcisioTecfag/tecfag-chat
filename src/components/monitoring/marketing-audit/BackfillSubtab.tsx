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
  GitMerge,
  HelpCircle,
  History,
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
  NO_SPIN_NUMBER_CLASS,
  formatBrlFromUsd,
  formatConfidencePct,
  formatCwrLineBadgeClass,
  formatDateTimeBr,
  formatUsd,
  type BackfillJobStatus,
  type BackfillJobType,
  type ClassificationCoverageResponseDto,
  type MarketingBackfillJobDetailResponse,
  type MarketingBackfillJobDto,
  type MarketingBackfillJobItemDto,
  type PipelineOptionDto,
} from "./types";

interface BackfillSubtabProps {
  pipelines: PipelineOptionDto[];
  canManage: boolean;
  initialJobType?: BackfillJobType;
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
        className: "bg-muted text-foreground border-border",
      };
    case "running":
      return {
        label: "Processando",
        className: "bg-primary/12 text-primary border-primary/25",
      };
    case "ready_to_apply":
      return {
        label: "Simulação Pronta",
        className: "bg-warning/15 text-warning border-warning/35",
      };
    case "paused":
      return {
        label: "Pausado",
        className: "bg-muted text-muted-foreground border-border",
      };
    case "completed":
      return {
        label: "Concluído",
        className: "bg-primary/12 text-primary border-primary/25",
      };
    case "failed":
      return {
        label: "Falhou",
        className: "bg-destructive/12 text-destructive border-destructive/30",
      };
    case "cancelled":
      return {
        label: "Cancelado",
        className: "bg-muted/60 text-muted-foreground border-border",
      };
    default:
      return {
        label: status,
        className: "bg-muted text-muted-foreground border-border",
      };
  }
}

function isCommercialBackfillPipelineName(name: string | null | undefined): boolean {
  const n = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!n) return false;
  if (
    n.includes("teste") ||
    n.includes("arquivo") ||
    n.includes("historico") ||
    n.includes("peca") ||
    n.includes("suporte") ||
    n.includes("assistencia") ||
    n.includes("pos venda") ||
    n.includes("posvenda") ||
    n.includes("financeiro") ||
    n.includes("externo")
  ) {
    return false;
  }
  return (
    n.includes("cwr") ||
    n.includes("war room") ||
    n.includes("maquina") ||
    n.includes("personnalit") ||
    n.includes("personalit") ||
    n.includes("projeto") ||
    n.includes("sdr")
  );
}

function formatItemStatusMeta(status: string): { label: string; className: string } {
  switch (status) {
    case "preview":
      return {
        label: "Prévia",
        className: "bg-muted text-foreground border-border",
      };
    case "applied":
      return {
        label: "Aplicado",
        className: "bg-primary/12 text-primary border-primary/25",
      };
    case "pending_review":
      return {
        label: "Aguardando Revisão",
        className: "bg-warning/15 text-warning border-warning/35",
      };
    case "skipped":
      return {
        label: "Ignorado",
        className: "bg-muted/60 text-muted-foreground border-border",
      };
    case "error":
      return {
        label: "Erro",
        className: "bg-destructive/12 text-destructive border-destructive/30",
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

export function BackfillSubtab({
  pipelines,
  canManage,
  initialJobType = "cwr_classification",
  onRefreshOverview,
}: BackfillSubtabProps) {
  const [jobType, setJobType] = useState<BackfillJobType>(initialJobType);
  const [createdFrom, setCreatedFrom] = useState<string | null>(null);
  const [createdTo, setCreatedTo] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<string[]>(["open", "won", "lost"]);
  const [pipelineId, setPipelineId] = useState<string>("");
  const [excludeBlackNovember, setExcludeBlackNovember] = useState(true);
  const [onlyEmpty, setOnlyEmpty] = useState(true);
  const [limit, setLimit] = useState<number>(300);
  const [launching, setLaunching] = useState(false);

  const [jobs, setJobs] = useState<MarketingBackfillJobDto[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MarketingBackfillJobDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [itemStatusFilter, setItemStatusFilter] = useState<string>("all");
  const [itemOffset, setItemOffset] = useState(0);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [coverageScope, setCoverageScope] = useState<"all" | "commercial">("all");
  const [coverageData, setCoverageData] = useState<ClassificationCoverageResponseDto | null>(null);
  const [loadingCoverage, setLoadingCoverage] = useState(false);

  const fetchCoverage = useCallback(async (scope: "all" | "commercial") => {
    setLoadingCoverage(true);
    try {
      const res = await fetch(
        `/api/gestao/marketing-audit/classification-coverage?scope=${scope}`,
        { credentials: "include" },
      );
      if (res.ok) {
        const data: ClassificationCoverageResponseDto = await res.json();
        setCoverageData(data);
      }
    } catch {
      // Silencioso para não bloquear o backfill
    } finally {
      setLoadingCoverage(false);
    }
  }, []);

  useEffect(() => {
    void fetchCoverage(coverageScope);
  }, [coverageScope, fetchCoverage]);

  useEffect(() => {
    setJobType(initialJobType);
  }, [initialJobType]);

  const selectablePipelines =
    jobType === "cwr_classification"
      ? pipelines.filter((p) => isCommercialBackfillPipelineName(p.name))
      : pipelines;

  useEffect(() => {
    if (
      jobType === "cwr_classification" &&
      pipelineId &&
      !selectablePipelines.some((p) => p.id === pipelineId)
    ) {
      setPipelineId("");
    }
  }, [jobType, pipelineId, selectablePipelines]);

  const fetchJobs = useCallback(async (selectFirstIfEmpty = false) => {
    setLoadingJobs(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/backfill", {
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível carregar o histórico de execuções.");
        return;
      }
      const list: MarketingBackfillJobDto[] = Array.isArray(data?.jobs) ? data.jobs : [];
      setJobs(list);
      if (selectFirstIfEmpty && list.length > 0) {
        setSelectedJobId((prev) => prev || list[0].id);
      }
    } catch {
      toast.error("Erro de conexão ao carregar o histórico retroativo.");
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
        // Retry silencioso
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

  const toggleStatusFilter = (st: string, checked: boolean) => {
    setStatuses((prev) => {
      if (checked) return Array.from(new Set([...prev, st]));
      return prev.length > 1 ? prev.filter((x) => x !== st) : prev;
    });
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
        toast.error(data?.error || "Não foi possível iniciar a simulação.");
        return;
      }
      const createdJob: MarketingBackfillJobDto | null = data?.job || null;
      toast.success(
        "Simulação iniciada! Nenhum card foi alterado — confira a prévia e o custo estimado abaixo.",
      );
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
      toast.error("Erro de conexão ao iniciar simulação.");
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
        toast.error(data?.error || "Não foi possível executar esta ação no lote.");
        return;
      }
      const msgMap: Record<string, string> = {
        apply:
          selectedItemIds.size > 0
            ? `Aplicação iniciada para ${selectedItemIds.size} card(s) selecionado(s).`
            : "Aplicação do lote iniciada em segundo plano!",
        pause: "Processamento pausado.",
        resume: "Processamento retomado.",
        cancel: "Execução cancelada.",
      };
      toast.success(msgMap[action]);
      setSelectedItemIds(new Set());
      await fetchJobDetail(activeJob.id);
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao controlar execução.");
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
    <div className="space-y-4 pb-6">
      {/* N1 — Cobertura de Classificação por Vendedor */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="space-y-0.5 min-w-0">
              <h3 className="text-xs font-extrabold text-foreground">
                Cobertura da Classificação por Vendedor (N1)
              </h3>
              <p className="text-[11px] text-muted-foreground leading-snug">
                Acompanha o % da carteira classificada em <strong>SEMI × Personnalité</strong>. O
                preenchimento retroativo apenas classifica os cards (sem mover de vendedor — Item
                23).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Select
              value={coverageScope}
              onValueChange={(v) => setCoverageScope(v === "commercial" ? "commercial" : "all")}
            >
              <SelectTrigger className="w-[175px] h-8 rounded-xl text-xs">
                <SelectValue placeholder="Escopo da cobertura" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Toda a base (exceto Lixeira)</SelectItem>
                <SelectItem value="commercial">Somente funis comerciais</SelectItem>
              </SelectContent>
            </Select>

            <SystemTooltip content="Pré-preencher o formulário abaixo para classificar primeiro as carteiras abertas sem classificação">
              <button
                type="button"
                onClick={() => {
                  setJobType("cwr_classification");
                  setStatuses(["open"]);
                  setOnlyEmpty(true);
                  toast.success("Formulário configurado para simular carteiras abertas sem classificação.");
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-primary/30 bg-primary/8 hover:bg-primary/15 text-primary text-[11px] font-bold transition cursor-pointer"
              >
                <Rocket className="h-3.5 w-3.5" />
                <span>Priorizar Carteiras Abertas</span>
              </button>
            </SystemTooltip>

            <SystemTooltip content="Atualizar indicador de cobertura por vendedor">
              <button
                type="button"
                disabled={loadingCoverage}
                onClick={() => void fetchCoverage(coverageScope)}
                className="inline-flex items-center gap-1 h-8 px-2.5 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingCoverage ? "animate-spin text-primary" : ""}`} />
              </button>
            </SystemTooltip>
          </div>
        </div>

        {loadingCoverage && !coverageData ? (
          <div className="py-4 flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            <span>Calculando cobertura da base por vendedor...</span>
          </div>
        ) : coverageData ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                <p className="text-[10px] font-semibold text-muted-foreground">Cobertura Geral</p>
                <p className="text-lg font-extrabold text-foreground tabular-nums">
                  {coverageData.summary.coveragePct}%
                </p>
                <p className="text-[10px] text-muted-foreground tabular-nums">
                  {coverageData.summary.classifiedDeals.toLocaleString("pt-BR")} /{" "}
                  {coverageData.summary.totalDeals.toLocaleString("pt-BR")} cards
                </p>
              </div>
              <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                <p className="text-[10px] font-semibold text-muted-foreground">Cobertura Carteiras Abertas</p>
                <p className="text-lg font-extrabold text-primary tabular-nums">
                  {coverageData.summary.openCoveragePct}%
                </p>
                <p className="text-[10px] text-muted-foreground tabular-nums">
                  {coverageData.summary.openClassifiedDeals.toLocaleString("pt-BR")} /{" "}
                  {coverageData.summary.openTotalDeals.toLocaleString("pt-BR")} abertos
                </p>
              </div>
              <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                <p className="text-[10px] font-semibold text-muted-foreground">Sem Classificação (Total)</p>
                <p className="text-lg font-extrabold text-warning tabular-nums">
                  {coverageData.summary.unclassifiedDeals.toLocaleString("pt-BR")}
                </p>
                <p className="text-[10px] text-muted-foreground tabular-nums">
                  {coverageData.summary.openUnclassifiedDeals.toLocaleString("pt-BR")} em aberto
                </p>
              </div>
              <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                <p className="text-[10px] font-semibold text-muted-foreground">Distribuição Classificada</p>
                <p className="text-xs font-bold text-foreground mt-1 tabular-nums">
                  Semi: {coverageData.summary.byLine.semi.toLocaleString("pt-BR")} · Pers.:{" "}
                  {coverageData.summary.byLine.personnalite.toLocaleString("pt-BR")}
                </p>
                <p className="text-[10px] text-muted-foreground tabular-nums">
                  Ambos: {coverageData.summary.byLine.ambos.toLocaleString("pt-BR")} · Indef.:{" "}
                  {coverageData.summary.byLine.indefinido.toLocaleString("pt-BR")}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 max-h-60 overflow-y-auto scrollbar-none pr-0.5">
              {coverageData.byOperator.map((op) => (
                <div
                  key={op.operatorId || "unassigned"}
                  className="rounded-xl border border-border bg-muted/15 p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-foreground truncate">{op.operatorName}</p>
                      <p className="text-[10px] text-muted-foreground truncate">
                        {op.walletSectorLabel}
                      </p>
                    </div>
                    <span className="text-xs font-extrabold text-primary tabular-nums shrink-0">
                      {op.coveragePct}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${Math.min(100, Math.max(0, op.coveragePct))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-muted-foreground tabular-nums">
                    <span>
                      Abertos: <strong className="text-foreground">{op.openCoveragePct}%</strong> (
                      {op.openClassifiedDeals}/{op.openTotalDeals})
                    </span>
                    <span>
                      Pendentes: <strong className="text-warning">{op.unclassifiedDeals}</strong>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {/* Guia simples em 3 passos */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
            <History className="h-4 w-4" />
          </div>
          <div className="space-y-0.5">
            <h3 className="text-xs font-extrabold text-foreground">
              Preencher Passado (Cards antigos do CRM)
            </h3>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Use esta tela para preencher os cards que já existiam antes da ativação. Por
              segurança, o sistema <strong>sempre simula primeiro</strong> sem gravar nada no CRM.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px]">
          <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-start gap-2.5">
            <span className="h-5 w-5 rounded-full bg-primary/15 text-primary text-[10px] font-extrabold flex items-center justify-center shrink-0">
              1
            </span>
            <div>
              <p className="font-bold text-foreground">Escolha o tipo e o período</p>
              <p className="text-muted-foreground">
                Selecione Semi × Personnalité ou Campanhas e filtre as datas desejadas.
              </p>
            </div>
          </div>
          <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-start gap-2.5">
            <span className="h-5 w-5 rounded-full bg-primary/15 text-primary text-[10px] font-extrabold flex items-center justify-center shrink-0">
              2
            </span>
            <div>
              <p className="font-bold text-foreground">Rode a Simulação (sem alterar nada)</p>
              <p className="text-muted-foreground">
                Veja quantos cards seriam preenchidos e o custo estimado de IA antes de decidir.
              </p>
            </div>
          </div>
          <div className="rounded-xl border border-border bg-muted/20 p-3 flex items-start gap-2.5">
            <span className="h-5 w-5 rounded-full bg-primary/15 text-primary text-[10px] font-extrabold flex items-center justify-center shrink-0">
              3
            </span>
            <div>
              <p className="font-bold text-foreground">Aplique no CRM quando aprovar</p>
              <p className="text-muted-foreground">
                Aplique o lote inteiro ou marque apenas os cards que desejar na prévia.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* 1. Configurador da Simulação */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-extrabold text-foreground">Nova Simulação Retroativa</h4>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {jobType === "cwr_classification"
                ? "Analisa cards antigos do Funil CWR para preencher SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE."
                : "Analisa cards antigos sem campanha usando a tabela De-Para de frases do WhatsApp."}
            </p>
          </div>

          <div className="flex items-center rounded-xl border border-border bg-muted/30 p-0.5">
            <SystemTooltip content="Preencher SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE em cards antigos do Funil CWR">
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
                <span>Semi × Personnalité (CWR)</span>
              </button>
            </SystemTooltip>
            <SystemTooltip content="Recuperar campanha e fonte de cards antigos pela frase inicial do WhatsApp (De-Para)">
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
                <span>Campanhas (De-Para)</span>
              </button>
            </SystemTooltip>
          </div>
        </div>

        {/* Filtros */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              Criados a partir de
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
              Criados até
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
              Funil CRM (opcional)
            </label>
            <Select
              value={pipelineId || "__all__"}
              onValueChange={(v) => setPipelineId(v === "__all__" ? "" : v)}
              disabled={!canManage || launching}
            >
              <SelectTrigger className="h-8 text-xs rounded-lg">
                <SelectValue placeholder="Padrão (FUNIL CWR)" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__" className="text-xs">
                  {jobType === "cwr_classification"
                    ? "Padrão (FUNIL CWR · somente comerciais)"
                    : "Todos os funis"}
                </SelectItem>
                {selectablePipelines.map((p) => (
                  <SelectItem key={p.id} value={p.id} className="text-xs">
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                Máximo de cards no lote
              </label>
              <SystemTooltip content="Comece com lotes menores (ex.: 100 ou 300) para validar rápido antes de rodar toda a base">
                <HelpCircle className="h-3 w-3 text-muted-foreground cursor-help" />
              </SystemTooltip>
            </div>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={5000}
              disabled={!canManage || launching}
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value) || 300)}
              className={`w-full h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 ${NO_SPIN_NUMBER_CLASS}`}
            />
          </div>
        </div>

        {/* Flags com Checkbox do sistema */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-line">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                Status dos cards:
              </span>
              {(
                [
                  { id: "open", label: "Aberto" },
                  { id: "won", label: "Ganho" },
                  { id: "lost", label: "Perdido" },
                ] as const
              ).map((st) => (
                <label
                  key={st.id}
                  className="inline-flex items-center gap-1.5 text-xs text-foreground cursor-pointer select-none"
                >
                  <Checkbox
                    checked={statuses.includes(st.id)}
                    onCheckedChange={(v) => toggleStatusFilter(st.id, v === true)}
                    disabled={!canManage || launching}
                  />
                  <span className="text-[11px] font-semibold">{st.label}</span>
                </label>
              ))}
            </div>

            <SystemTooltip content="Pula os cards da importação em massa de 22/11 da Black November para não gerar custo desnecessário">
              <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                <Checkbox
                  checked={excludeBlackNovember}
                  onCheckedChange={(v) => setExcludeBlackNovember(v === true)}
                  disabled={!canManage || launching}
                />
                <span className="font-semibold text-[11px]">
                  Ignorar carga Black November (22/11)
                </span>
              </label>
            </SystemTooltip>

            <SystemTooltip content="Pula cards que já possuem os campos preenchidos">
              <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                <Checkbox
                  checked={onlyEmpty}
                  onCheckedChange={(v) => setOnlyEmpty(v === true)}
                  disabled={!canManage || launching}
                />
                <span className="font-semibold text-[11px]">Somente cards vazios</span>
              </label>
            </SystemTooltip>
          </div>

          <SystemTooltip
            content={
              canManage
                ? "Gera uma prévia completa com custo estimado sem alterar nenhum card no CRM"
                : "Somente gestores autorizados podem iniciar simulações"
            }
          >
            <button
              type="button"
              disabled={!canManage || launching}
              onClick={() => void handleCreateDryRun()}
              className="inline-flex items-center gap-1.5 h-8.5 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              {launching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Rocket className="h-3.5 w-3.5" />
              )}
              <span>Simular (Prévia + Custo)</span>
            </button>
          </SystemTooltip>
        </div>
      </div>

      {/* 2. Lista de Execuções + Progresso */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-4 rounded-2xl border border-border bg-card overflow-hidden flex flex-col">
          <div className="px-3.5 py-2.5 border-b border-line bg-muted/20 flex items-center justify-between">
            <span className="text-xs font-extrabold text-foreground">
              Execuções Recentes ({jobs.length})
            </span>
            <SystemTooltip content="Recarregar lista de execuções">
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
          <div className="divide-y divide-line max-h-[380px] overflow-y-auto scrollbar-none">
            {loadingJobs && jobs.length === 0 ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Carregando execuções...</span>
              </div>
            ) : jobs.length === 0 ? (
              <div className="py-8 px-4 text-center text-xs text-muted-foreground">
                Nenhuma simulação executada ainda. Configure os filtros acima e clique em{" "}
                <strong className="text-foreground">Simular</strong>.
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
                          ? "Semi × Personnalité"
                          : "Campanhas De-Para"}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded-md border text-[9px] font-bold shrink-0 ${st.className}`}
                      >
                        {st.label}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                      <span>
                        Modo:{" "}
                        <strong className="text-foreground">
                          {job.mode === "dry_run" ? "Simulação" : "Aplicação"}
                        </strong>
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
                        Est.: {formatBrlFromUsd(job.estimatedCostUsd)}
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
            <div className="py-12 text-center space-y-1 text-xs text-muted-foreground">
              <p className="font-bold text-foreground">Nenhuma execução selecionada</p>
              <p>Selecione um lote à esquerda ou rode uma nova simulação acima.</p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-extrabold text-foreground">
                      {activeJob.jobType === "cwr_classification"
                        ? "Preenchimento Retroativo — Semi × Personnalité"
                        : "Preenchimento Retroativo — Campanhas (De-Para)"}
                    </h4>
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                        formatJobStatusMeta(activeJob.status).className
                      }`}
                    >
                      {formatJobStatusMeta(activeJob.status).label}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-muted border border-border text-[10px] font-bold">
                      {activeJob.mode === "dry_run" ? "Simulação" : "Aplicando no CRM"}
                    </span>
                    {isPolling && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-primary">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Atualizando...
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-0.5 font-mono">
                    Lote {activeJob.id} · Criado em {formatDateTimeBr(activeJob.createdAt)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {activeJob.status === "ready_to_apply" && (
                    <SystemTooltip
                      content={
                        canManage
                          ? "Grava no CRM as alterações seguras da prévia (casos com baixa confiança vão para a fila de revisão)"
                          : "Somente gestores autorizados podem aplicar lotes"
                      }
                    >
                      <button
                        type="button"
                        disabled={!canManage || actionBusy !== null}
                        onClick={() => void handleJobAction("apply")}
                        className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                      >
                        {actionBusy === "apply" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {selectedItemIds.size > 0
                            ? `Aplicar Selecionados (${selectedItemIds.size})`
                            : "Aplicar no CRM"}
                        </span>
                      </button>
                    </SystemTooltip>
                  )}

                  {(activeJob.status === "pending" || activeJob.status === "running") && (
                    <SystemTooltip content="Pausar processamento (pode ser retomado depois do ponto onde parou)">
                      <button
                        type="button"
                        disabled={!canManage || actionBusy !== null}
                        onClick={() => void handleJobAction("pause")}
                        className="inline-flex items-center gap-1 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        <Pause className="h-3.5 w-3.5" />
                        <span>Pausar</span>
                      </button>
                    </SystemTooltip>
                  )}

                  {(activeJob.status === "paused" || activeJob.status === "failed") && (
                    <SystemTooltip content="Continuar processamento a partir do último card analisado">
                      <button
                        type="button"
                        disabled={!canManage || actionBusy !== null}
                        onClick={() => void handleJobAction("resume")}
                        className="inline-flex items-center gap-1 h-8 px-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Retomar</span>
                      </button>
                    </SystemTooltip>
                  )}

                  {activeJob.status !== "completed" && activeJob.status !== "cancelled" && (
                    <SystemTooltip content="Cancelar esta execução">
                      <button
                        type="button"
                        disabled={!canManage || actionBusy !== null}
                        onClick={() => void handleJobAction("cancel")}
                        className="inline-flex items-center gap-1 h-8 px-3 rounded-xl border border-border bg-card hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        <span>Cancelar</span>
                      </button>
                    </SystemTooltip>
                  )}
                </div>
              </div>

              {/* Progresso */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-foreground">
                    Progresso: {activeJob.processedCount.toLocaleString("pt-BR")} /{" "}
                    {activeJob.totalCandidates.toLocaleString("pt-BR")} cards
                  </span>
                  <span className="font-extrabold text-primary tabular-nums">{progressPct}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      activeJob.status === "failed" ? "bg-destructive" : "bg-primary"
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>

              {/* Resumo numérico */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                  <p className="text-[10px] font-bold text-muted-foreground uppercase">
                    Catálogo (R$ 0)
                  </p>
                  <p className="text-base font-extrabold text-foreground tabular-nums">
                    {activeJob.deterministicCount.toLocaleString("pt-BR")}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                  <p className="text-[10px] font-bold text-muted-foreground uppercase">
                    Análise IA
                  </p>
                  <p className="text-base font-extrabold text-foreground tabular-nums">
                    {activeJob.aiCount.toLocaleString("pt-BR")}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-2.5">
                  <p className="text-[10px] font-bold text-muted-foreground uppercase">
                    Aplicados / Revisão
                  </p>
                  <p className="text-base font-extrabold text-foreground tabular-nums">
                    {activeJob.autoAppliedCount} /{" "}
                    <span className={activeJob.reviewQueuedCount > 0 ? "text-warning" : ""}>
                      {activeJob.reviewQueuedCount}
                    </span>
                  </p>
                </div>
                <div className="rounded-xl border border-primary/25 bg-primary/8 p-2.5">
                  <p className="text-[10px] font-bold text-primary uppercase flex items-center gap-1">
                    <Coins className="h-3 w-3" />
                    Custo IA
                  </p>
                  <p className="text-sm font-extrabold text-foreground tabular-nums">
                    Est. {formatBrlFromUsd(activeJob.estimatedCostUsd)}
                  </p>
                  <p className="text-[10px] text-muted-foreground tabular-nums">
                    Real: {formatBrlFromUsd(activeJob.actualCostUsd)} (
                    {formatUsd(activeJob.actualCostUsd)})
                  </p>
                </div>
              </div>

              {activeJob.lastError && (
                <div className="rounded-xl border border-destructive/35 bg-destructive/10 p-2.5 text-xs text-destructive">
                  <strong>Erro registrado:</strong> {activeJob.lastError}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* 3. Tabela de Itens do Lote */}
      {activeJob && (
        <div className="rounded-2xl border border-border bg-card overflow-hidden">
          <div className="px-4 py-3 border-b border-line bg-muted/20 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-extrabold text-foreground mr-1">
                Cards do Lote ({(detail?.totalItems ?? 0).toLocaleString("pt-BR")}):
              </span>
              {(
                [
                  { id: "all", label: "Todos" },
                  { id: "preview", label: "Prévia" },
                  { id: "applied", label: "Aplicados" },
                  { id: "pending_review", label: "Revisão" },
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

          <div className="overflow-x-auto scrollbar-none">
            {loadingDetail && !detail ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Carregando prévia de cards...</span>
              </div>
            ) : !detail || detail.items.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted-foreground">
                Nenhum card neste status.
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                    {activeJob.status === "ready_to_apply" && canManage && (
                      <th className="px-3.5 py-2.5 w-8" />
                    )}
                    <th className="px-3.5 py-2.5">Negociação</th>
                    <th className="px-3.5 py-2.5">Status</th>
                    <th className="px-3.5 py-2.5">Método</th>
                    <th className="px-3.5 py-2.5">Antes → Proposto</th>
                    <th className="px-3.5 py-2.5">Conf.</th>
                    <th className="px-3.5 py-2.5">Justificativa</th>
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
                          <td className="px-3.5 py-2.5">
                            {item.status === "preview" && (
                              <Checkbox
                                checked={selectedItemIds.has(item.id)}
                                onCheckedChange={(v) => toggleItemSelection(item.id, v === true)}
                              />
                            )}
                          </td>
                        )}
                        <td className="px-3.5 py-2.5 max-w-[210px]">
                          <p className="font-bold text-foreground truncate">
                            {item.dealTitle || item.dealId}
                          </p>
                          <p className="text-[10px] font-mono text-muted-foreground truncate">
                            {item.dealId}
                          </p>
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${st.className}`}
                          >
                            {st.label}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-border bg-muted/40 text-foreground text-[10px] font-semibold">
                            <Cpu
                              className={`h-2.5 w-2.5 ${isAi ? "text-primary" : "text-muted-foreground"}`}
                            />
                            {isAi ? "IA" : "Catálogo (R$ 0)"}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 max-w-[280px]">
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
                                  : "bg-primary/12 text-primary border-primary/25"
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
                        <td className="px-3.5 py-2.5 whitespace-nowrap font-bold text-[11px] tabular-nums">
                          {formatConfidencePct(item.confidence)}
                        </td>
                        <td className="px-3.5 py-2.5 max-w-[280px] space-y-1">
                          {item.requiresApproval && (
                            <SystemTooltip content="Este card não será alterado automaticamente; ao aplicar o lote ele vai para sua fila de revisão">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-warning/15 text-warning border border-warning/35 text-[10px] font-bold">
                                <AlertTriangle className="h-3 w-3" />
                                Vai p/ Revisão
                              </span>
                            </SystemTooltip>
                          )}
                          {item.errorMessage ? (
                            <p className="text-[11px] text-destructive">{item.errorMessage}</p>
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
