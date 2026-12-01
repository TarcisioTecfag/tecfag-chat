import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Coins,
  Cpu,
  GitMerge,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Tag,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import {
  CWR_LINE_OPTIONS,
  formatAttributionDirectionLabel,
  formatBrlFromUsd,
  formatConfidencePct,
  formatCwrLineBadgeClass,
  formatCwrTriggerLabel,
  formatDateTimeBr,
  formatUsd,
  isVertexMethod,
  normalizeCwrDistribution,
  type AttributionAuditItemDto,
  type AttributionCandidateCapture,
  type CwrClassificationAuditItemDto,
  type MarketingAuditOverviewResponse,
  type MarketingAuditSubtabId,
} from "./types";

interface OverviewAndQueueSubtabProps {
  overview: MarketingAuditOverviewResponse | null;
  canManage: boolean;
  aiPersonaName: string;
  onRefreshOverview: () => void;
  onNavigateSubtab: (subtab: MarketingAuditSubtabId) => void;
}

type QueueFilter = "all" | "attribution" | "classification";

function extractCandidateId(cand: AttributionCandidateCapture, index: number): string {
  return String(cand.rdCaptureId || cand.captureId || cand.id || `cand-${index}`);
}

export function OverviewAndQueueSubtab({
  overview,
  canManage,
  aiPersonaName,
  onRefreshOverview,
  onNavigateSubtab,
}: OverviewAndQueueSubtabProps) {
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [pendingAttributions, setPendingAttributions] = useState<AttributionAuditItemDto[]>([]);
  const [pendingClassifications, setPendingClassifications] = useState<
    CwrClassificationAuditItemDto[]
  >([]);
  const [loadingQueue, setLoadingQueue] = useState(true);
  const [queueError, setQueueError] = useState<string | null>(null);

  // Per-item selection/override states
  const [selectedRdByAudit, setSelectedRdByAudit] = useState<Record<string, string>>({});
  const [attrNotes, setAttrNotes] = useState<Record<string, string>>({});
  const [cwrLineOverrides, setCwrLineOverrides] = useState<Record<string, string>>({});
  const [cwrMachineOverrides, setCwrMachineOverrides] = useState<Record<string, string>>({});
  const [cwrLockAfter, setCwrLockAfter] = useState<Record<string, boolean>>({});
  const [cwrNotes, setCwrNotes] = useState<Record<string, string>>({});
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});

  const fetchPendingQueue = useCallback(async () => {
    setLoadingQueue(true);
    setQueueError(null);
    try {
      const [attrRes, cwrRes] = await Promise.all([
        fetch("/api/gestao/marketing-audit/attribution?status=pending_review&limit=50&offset=0", {
          credentials: "include",
        }),
        fetch(
          "/api/gestao/marketing-audit/classification?status=pending_review&limit=50&offset=0",
          {
            credentials: "include",
          },
        ),
      ]);

      if (!attrRes.ok || !cwrRes.ok) {
        const errPayload = !attrRes.ok
          ? await attrRes.json().catch(() => ({}))
          : await cwrRes.json().catch(() => ({}));
        throw new Error(errPayload?.error || "Não foi possível carregar a fila de revisão.");
      }

      const attrData = await attrRes.json();
      const cwrData = await cwrRes.json();

      const attrs: AttributionAuditItemDto[] = Array.isArray(attrData?.items) ? attrData.items : [];
      const cwrs: CwrClassificationAuditItemDto[] = Array.isArray(cwrData?.items)
        ? cwrData.items
        : [];

      setPendingAttributions(attrs);
      setPendingClassifications(cwrs);

      // Default select first candidate capture for each pending attribution
      setSelectedRdByAudit((prev) => {
        const next = { ...prev };
        for (const item of attrs) {
          if (!next[item.id]) {
            const firstCand = item.candidateCaptures?.[0];
            if (firstCand) {
              next[item.id] = extractCandidateId(firstCand, 0);
            } else if (item.rdCaptureId) {
              next[item.id] = item.rdCaptureId;
            }
          }
        }
        return next;
      });

      // Default pre-fill override editors with proposed values
      setCwrLineOverrides((prev) => {
        const next = { ...prev };
        for (const item of cwrs) {
          if (next[item.id] === undefined) {
            next[item.id] = item.newLine || "";
          }
        }
        return next;
      });
      setCwrMachineOverrides((prev) => {
        const next = { ...prev };
        for (const item of cwrs) {
          if (next[item.id] === undefined) {
            next[item.id] = item.newMachine || "";
          }
        }
        return next;
      });
    } catch (err: unknown) {
      setQueueError(
        err instanceof Error && err.message ? err.message : "Erro ao carregar fila de revisão.",
      );
    } finally {
      setLoadingQueue(false);
    }
  }, []);

  useEffect(() => {
    void fetchPendingQueue();
  }, [fetchPendingQueue]);

  const kpis = overview?.kpis;
  const dist = useMemo(
    () => normalizeCwrDistribution(kpis?.cwrDistribution),
    [kpis?.cwrDistribution],
  );

  const duplicatesPrevented = kpis?.duplicatesPreventedCount ?? kpis?.autoMergedCount ?? 0;

  const handleResolveAttribution = async (
    item: AttributionAuditItemDto,
    action: "approve" | "reject" | "apply_phrase_only",
  ) => {
    if (!canManage) return;
    setBusyIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const selectedRdId = selectedRdByAudit[item.id] || item.rdCaptureId || undefined;
      const res = await fetch("/api/gestao/marketing-audit/attribution", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          auditId: item.id,
          action,
          ...(action === "approve" && selectedRdId ? { selectedRdCaptureId: selectedRdId } : {}),
          ...(attrNotes[item.id]?.trim() ? { note: attrNotes[item.id].trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Erro ao resolver auditoria de atribuição.");
        return;
      }
      const actionLabel =
        action === "approve"
          ? "Atribuição aprovada e aplicada"
          : action === "apply_phrase_only"
            ? "Campanha da frase aplicada sem merge"
            : "Revisão rejeitada";
      toast.success(actionLabel);
      setPendingAttributions((prev) => prev.filter((x) => x.id !== item.id));
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao resolver atribuição.");
    } finally {
      setBusyIds((prev) => ({ ...prev, [item.id]: false }));
    }
  };

  const handleResolveCwr = async (
    item: CwrClassificationAuditItemDto,
    decision: "approve" | "reject",
  ) => {
    if (!canManage) return;
    setBusyIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const overrideLine = cwrLineOverrides[item.id]?.trim();
      const overrideMachine = cwrMachineOverrides[item.id]?.trim();
      const lockAfter = Boolean(cwrLockAfter[item.id]);
      const res = await fetch("/api/gestao/marketing-audit/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "resolve",
          auditId: item.id,
          decision,
          ...(decision === "approve" && overrideLine ? { overrideLine } : {}),
          ...(decision === "approve" && overrideMachine !== undefined
            ? { overrideMachine: overrideMachine || null }
            : {}),
          ...(decision === "approve" ? { lockAfter } : {}),
          ...(cwrNotes[item.id]?.trim() ? { note: cwrNotes[item.id].trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Erro ao resolver classificação CWR.");
        return;
      }
      toast.success(
        decision === "approve"
          ? "Classificação CWR aprovada e aplicada no card."
          : "Sugestão de classificação CWR rejeitada.",
      );
      setPendingClassifications((prev) => prev.filter((x) => x.id !== item.id));
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao resolver classificação CWR.");
    } finally {
      setBusyIds((prev) => ({ ...prev, [item.id]: false }));
    }
  };

  const distSegments = [
    {
      key: "semi",
      label: "Semi",
      count: dist.semi,
      barClass: "bg-sky-500",
      badgeClass: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
    },
    {
      key: "personnalite",
      label: "Personnalité",
      count: dist.personnalite,
      barClass: "bg-violet-500",
      badgeClass: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
    },
    {
      key: "ambos",
      label: "Ambos",
      count: dist.ambos,
      barClass: "bg-indigo-500",
      badgeClass: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
    },
    {
      key: "naoSeAplica",
      label: "Não se aplica / Indefinido",
      count: dist.naoSeAplica,
      barClass: "bg-slate-400",
      badgeClass: "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30",
    },
    {
      key: "unclassified",
      label: "Sem Classificação",
      count: dist.unclassified,
      barClass: "bg-muted-foreground/30",
      badgeClass: "bg-muted text-muted-foreground border-border",
    },
  ];

  const showAttributions = queueFilter === "all" || queueFilter === "attribution";
  const showClassifications = queueFilter === "all" || queueFilter === "classification";
  const totalVisibleQueue =
    (showAttributions ? pendingAttributions.length : 0) +
    (showClassifications ? pendingClassifications.length : 0);

  return (
    <div className="space-y-5 pb-6">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {/* Card 1: Auto-merges */}
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Auto-Merges RD × WhatsApp
            </span>
            <div className="h-7 w-7 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <GitMerge className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-foreground tabular-nums">
              {(kpis?.autoMergedCount ?? 0).toLocaleString("pt-BR")}
            </span>
            <span className="text-[11px] text-muted-foreground">
              de {(kpis?.totalAttributionAudits ?? 0).toLocaleString("pt-BR")} eventos
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            +{(kpis?.fixedSourceAppliedCount ?? 0).toLocaleString("pt-BR")} fontes fixas · +
            {(kpis?.phraseOnlyAppliedCount ?? 0).toLocaleString("pt-BR")} só frase
          </p>
        </div>

        {/* Card 2: Duplicidades evitadas */}
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Duplicidades Evitadas
            </span>
            <div className="h-7 w-7 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <CheckCircle2 className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-foreground tabular-nums">
              {duplicatesPrevented.toLocaleString("pt-BR")}
            </span>
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
              contatos / cards unificados
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {(kpis?.activeDeparaRulesCount ?? 0).toLocaleString("pt-BR")} regras De-Para ativas no
            motor
          </p>
        </div>

        {/* Card 3: Cards sem campanha / fonte 30d */}
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Cards s/ Campanha ou Fonte (30d)
            </span>
            <div className="h-7 w-7 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <Tag className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="flex items-baseline gap-3">
            <div>
              <span className="text-2xl font-extrabold text-foreground tabular-nums">
                {(kpis?.dealsMissingCampaign30d ?? 0).toLocaleString("pt-BR")}
              </span>
              <span className="text-[11px] text-muted-foreground ml-1">s/ campanha</span>
            </div>
            <span className="text-border">|</span>
            <div>
              <span className="text-lg font-bold text-foreground tabular-nums">
                {(kpis?.dealsMissingSource30d ?? 0).toLocaleString("pt-BR")}
              </span>
              <span className="text-[11px] text-muted-foreground ml-1">s/ fonte</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigateSubtab("backfill")}
            className="text-[11px] font-bold text-primary hover:underline inline-flex items-center gap-1 w-fit cursor-pointer"
          >
            <span>Executar backfill retroativo</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        </div>

        {/* Card 4: Revisões pendentes */}
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Revisões Pendentes
            </span>
            <div
              className={`h-7 w-7 rounded-xl flex items-center justify-center shrink-0 ${
                (kpis?.totalPendingReviews ?? 0) > 0
                  ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                  : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-foreground tabular-nums">
              {(kpis?.totalPendingReviews ?? 0).toLocaleString("pt-BR")}
            </span>
            <span className="text-[11px] text-muted-foreground">itens na fila humana</span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {(kpis?.pendingAttributionReviews ?? 0).toLocaleString("pt-BR")} atribuição RD×WA ·{" "}
            {(kpis?.pendingClassificationReviews ?? 0).toLocaleString("pt-BR")} classificação CWR
          </p>
        </div>

        {/* Card 5: Backfills ativos */}
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Cobertura & Jobs CWR
            </span>
            <div className="h-7 w-7 rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
              <Layers className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-foreground tabular-nums">
              {dist.total > 0
                ? `${Math.round(((dist.total - dist.unclassified) / dist.total) * 100)}%`
                : "0%"}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {(dist.total - dist.unclassified).toLocaleString("pt-BR")} /{" "}
              {dist.total.toLocaleString("pt-BR")} classificados
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {(kpis?.activeBackfillJobsCount ?? 0).toLocaleString("pt-BR")} job(s) de backfill em
            andamento
          </p>
        </div>

        {/* Card 6: Custo Vertex AI no mês */}
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Custo Vertex AI (Mês)
            </span>
            <div className="h-7 w-7 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
              <Coins className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-extrabold text-foreground tabular-nums">
              {formatUsd(kpis?.monthAiCostUsd)}
            </span>
            <span className="text-xs font-semibold text-muted-foreground tabular-nums">
              (~{formatBrlFromUsd(kpis?.monthAiCostUsd)})
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {(kpis?.monthAiCalls ?? 0).toLocaleString("pt-BR")} chamadas via Vertex AI (
            <code className="text-[10px]">mkt_classification_audit</code>)
          </p>
        </div>
      </div>

      {/* Distribuição SEMI vs Personnalité */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-primary" />
              Distribuição Comercial CWR (SEMI × Personnalité)
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Proporção atual dos cards no funil comercial por linha de equipamento
            </p>
          </div>
          <span className="text-[11px] font-bold text-muted-foreground tabular-nums">
            Total analisado: {dist.total.toLocaleString("pt-BR")} cards
          </span>
        </div>

        <div className="h-3 w-full rounded-full bg-muted overflow-hidden flex">
          {dist.total > 0 ? (
            distSegments
              .filter((s) => s.count > 0)
              .map((seg) => {
                const pct = (seg.count / dist.total) * 100;
                return (
                  <SystemTooltip
                    key={seg.key}
                    content={`${seg.label}: ${seg.count.toLocaleString("pt-BR")} (${pct.toFixed(1)}%)`}
                  >
                    <div
                      className={`${seg.barClass} h-full transition-all`}
                      style={{ width: `${Math.max(pct, 1)}%` }}
                    />
                  </SystemTooltip>
                );
              })
          ) : (
            <div className="w-full h-full bg-muted" />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {distSegments.map((seg) => {
            const pct = dist.total > 0 ? (seg.count / dist.total) * 100 : 0;
            return (
              <span
                key={seg.key}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-[11px] font-bold ${seg.badgeClass}`}
              >
                <span className={`h-2 w-2 rounded-full ${seg.barClass}`} />
                <span>{seg.label}:</span>
                <span className="tabular-nums">{seg.count.toLocaleString("pt-BR")}</span>
                <span className="opacity-75 font-semibold tabular-nums">({pct.toFixed(1)}%)</span>
              </span>
            );
          })}
        </div>
      </div>

      {/* Fila Unificada de Revisão Pendente */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-2 bg-muted/20">
          <div className="min-w-0">
            <h3 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
              Fila Unificada de Revisão Humana
              <span className="ml-1 px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-extrabold tabular-nums">
                {pendingAttributions.length + pendingClassifications.length}
              </span>
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Matches ambíguos RD × WhatsApp e classificações CWR abaixo do limiar de confiança
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-xl border border-border bg-background p-0.5">
              {(
                [
                  {
                    id: "all",
                    label: `Todas (${pendingAttributions.length + pendingClassifications.length})`,
                  },
                  { id: "attribution", label: `Atribuição (${pendingAttributions.length})` },
                  { id: "classification", label: `CWR (${pendingClassifications.length})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setQueueFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    queueFilter === tab.id
                      ? "bg-primary text-primary-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <SystemTooltip content="Atualizar fila de revisão">
              <button
                type="button"
                onClick={() => void fetchPendingQueue()}
                disabled={loadingQueue}
                className="p-1.5 rounded-xl border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingQueue ? "animate-spin" : ""}`} />
              </button>
            </SystemTooltip>
          </div>
        </div>

        <div className="p-4 space-y-3">
          {loadingQueue ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              <span className="text-xs font-medium">Carregando fila de revisão...</span>
            </div>
          ) : queueError ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 flex items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
              <span>{queueError}</span>
              <button
                type="button"
                onClick={() => void fetchPendingQueue()}
                className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-bold text-[11px] cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          ) : totalVisibleQueue === 0 ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-center">
              <div className="h-10 w-10 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <p className="text-xs font-extrabold text-foreground">
                Nenhuma pendência na fila de revisão
              </p>
              <p className="text-[11px] text-muted-foreground max-w-md">
                Todas as atribuições RD × WhatsApp e classificações CWR do período foram resolvidas
                ou aplicadas automaticamente.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Pending Attributions */}
              {showAttributions &&
                pendingAttributions.map((item) => {
                  const busy = Boolean(busyIds[item.id]);
                  const candidates = Array.isArray(item.candidateCaptures)
                    ? item.candidateCaptures
                    : [];
                  const selectedCandId = selectedRdByAudit[item.id] || "";
                  const signalReason =
                    typeof item.matchSignals?.reason === "string"
                      ? item.matchSignals.reason
                      : typeof item.matchSignals?.conflictReason === "string"
                        ? item.matchSignals.conflictReason
                        : null;

                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-amber-500/35 bg-amber-500/[0.04] p-3.5 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[10px] font-extrabold">
                              <GitMerge className="h-3 w-3" />
                              Atribuição RD × WA
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-muted border border-border text-[10px] font-bold text-foreground">
                              {formatAttributionDirectionLabel(item.direction)}
                            </span>
                            {item.confidenceScore !== null && (
                              <span className="px-2 py-0.5 rounded-md bg-primary/10 text-primary border border-primary/20 text-[10px] font-bold tabular-nums">
                                Confiança {formatConfidencePct(item.confidenceScore)}
                              </span>
                            )}
                            <span className="text-[10px] text-muted-foreground">
                              {formatDateTimeBr(item.createdAt)}
                            </span>
                          </div>
                          <p className="text-xs font-extrabold text-foreground">
                            {item.winnerContactName || item.waPushName || "Contato WhatsApp"}{" "}
                            {item.winnerContactPhone || item.waPhone ? (
                              <span className="font-mono text-[11px] font-normal text-muted-foreground">
                                ({item.winnerContactPhone || item.waPhone})
                              </span>
                            ) : null}
                            {item.winnerDealTitle ? (
                              <span className="text-muted-foreground font-semibold">
                                {" "}
                                · Card: {item.winnerDealTitle}
                              </span>
                            ) : null}
                          </p>
                          {(item.waRawText || item.rulePhrase) && (
                            <p className="text-[11px] text-muted-foreground line-clamp-2">
                              <strong className="text-foreground">Frase capturada:</strong>{" "}
                              {item.waRawText || item.rulePhrase}
                            </p>
                          )}
                          {signalReason && (
                            <p className="text-[11px] text-amber-700 dark:text-amber-300">
                              Motivo da revisão: {signalReason}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Candidate RD captures radio selection */}
                      {candidates.length > 0 && (
                        <div className="space-y-1.5">
                          <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                            Conversões RD candidatas ({candidates.length}) — selecione a correta:
                          </p>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {candidates.map((cand, idx) => {
                              const cid = extractCandidateId(cand, idx);
                              const checked = selectedCandId === cid;
                              return (
                                <button
                                  key={cid}
                                  type="button"
                                  disabled={!canManage || busy}
                                  onClick={() =>
                                    setSelectedRdByAudit((prev) => ({ ...prev, [item.id]: cid }))
                                  }
                                  className={`text-left rounded-xl border p-2.5 transition cursor-pointer disabled:cursor-not-allowed ${
                                    checked
                                      ? "border-primary bg-primary/8 ring-1 ring-primary/30"
                                      : "border-border bg-card hover:border-primary/40"
                                  }`}
                                >
                                  <div className="flex items-start gap-2">
                                    <span
                                      className={`mt-0.5 h-3.5 w-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                                        checked
                                          ? "border-primary bg-primary"
                                          : "border-muted-foreground/50"
                                      }`}
                                    >
                                      {checked && (
                                        <span className="h-1.5 w-1.5 rounded-full bg-white" />
                                      )}
                                    </span>
                                    <div className="min-w-0 flex-1 space-y-0.5">
                                      <p className="text-xs font-bold text-foreground truncate">
                                        {String(cand.leadName || "Lead RD")}
                                        {cand.phone ? (
                                          <span className="font-mono text-[10px] text-muted-foreground ml-1.5">
                                            {String(cand.phone)}
                                          </span>
                                        ) : null}
                                      </p>
                                      <p className="text-[10px] text-muted-foreground truncate">
                                        {String(
                                          cand.campaign ||
                                            cand.utmCampaign ||
                                            cand.flowName ||
                                            "Fluxo RD",
                                        )}
                                        {cand.source ? ` · ${String(cand.source)}` : ""}
                                      </p>
                                      <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                                        {cand.conversionOccurredAt && (
                                          <span>
                                            Conv.:{" "}
                                            {formatDateTimeBr(String(cand.conversionOccurredAt))}
                                          </span>
                                        )}
                                        {typeof cand.deltaSeconds === "number" && (
                                          <span className="tabular-nums">
                                            Δ {Math.round(cand.deltaSeconds)}s
                                          </span>
                                        )}
                                        {typeof cand.nameSimilarity === "number" && (
                                          <span className="tabular-nums">
                                            Nome {Math.round(cand.nameSimilarity * 100)}%
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          disabled={!canManage || busy}
                          value={attrNotes[item.id] || ""}
                          onChange={(e) =>
                            setAttrNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Observação da revisão (opcional)..."
                          className="flex-1 min-w-[200px] h-8 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
                        />

                        <SystemTooltip
                          content={
                            canManage
                              ? "Aprovar o vínculo selecionado e mesclar contato/card preservando o histórico"
                              : "Somente gestores autorizados podem aprovar revisões"
                          }
                        >
                          <button
                            type="button"
                            disabled={!canManage || busy}
                            onClick={() => void handleResolveAttribution(item, "approve")}
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition cursor-pointer disabled:opacity-50"
                          >
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            <span>Aprovar & Mesclar</span>
                          </button>
                        </SystemTooltip>

                        <SystemTooltip
                          content={
                            canManage
                              ? "Aplicar somente campanha/fonte da regra De-Para sem mesclar contatos"
                              : "Somente gestores autorizados podem aplicar ações"
                          }
                        >
                          <button
                            type="button"
                            disabled={!canManage || busy}
                            onClick={() => void handleResolveAttribution(item, "apply_phrase_only")}
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-xs font-bold transition cursor-pointer disabled:opacity-50"
                          >
                            <Tag className="h-3.5 w-3.5" />
                            <span>Só Frase</span>
                          </button>
                        </SystemTooltip>

                        <SystemTooltip
                          content={
                            canManage
                              ? "Descartar esta correspondência e encerrar a pendência"
                              : "Somente gestores autorizados podem rejeitar"
                          }
                        >
                          <button
                            type="button"
                            disabled={!canManage || busy}
                            onClick={() => void handleResolveAttribution(item, "reject")}
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/15 text-rose-700 dark:text-rose-300 text-xs font-bold transition cursor-pointer disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Rejeitar</span>
                          </button>
                        </SystemTooltip>
                      </div>
                    </div>
                  );
                })}

              {/* Pending CWR Classifications */}
              {showClassifications &&
                pendingClassifications.map((item) => {
                  const busy = Boolean(busyIds[item.id]);
                  const vertex = isVertexMethod(null, item.aiModel, item.evidence);
                  const currentOverrideLine = cwrLineOverrides[item.id] ?? item.newLine ?? "";
                  const currentOverrideMachine =
                    cwrMachineOverrides[item.id] ?? item.newMachine ?? "";

                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-violet-500/35 bg-violet-500/[0.04] p-3.5 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/30 text-[10px] font-extrabold">
                              <Sparkles className="h-3 w-3" />
                              Classificação CWR
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-muted border border-border text-[10px] font-bold text-foreground">
                              {formatCwrTriggerLabel(item.triggerType)}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                                vertex
                                  ? "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30"
                                  : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                              }`}
                            >
                              <Cpu className="h-2.5 w-2.5" />
                              {vertex ? `Vertex AI (${aiPersonaName})` : "Determinístico"}
                            </span>
                            {item.confidence !== null && (
                              <span className="px-2 py-0.5 rounded-md bg-primary/10 text-primary border border-primary/20 text-[10px] font-bold tabular-nums">
                                Confiança {formatConfidencePct(item.confidence)}
                              </span>
                            )}
                            <span className="text-[10px] text-muted-foreground">
                              {formatDateTimeBr(item.createdAt)}
                            </span>
                          </div>
                          <p className="text-xs font-extrabold text-foreground">
                            {item.dealTitle || `Card ${item.dealId}`}
                            {item.pipelineName ? (
                              <span className="text-muted-foreground font-semibold">
                                {" "}
                                · {item.pipelineName}
                              </span>
                            ) : null}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="text-muted-foreground">Antes:</span>
                            <span
                              className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${formatCwrLineBadgeClass(item.previousLine)}`}
                            >
                              {item.previousLine || "Vazio"}
                            </span>
                            {item.previousMachine && (
                              <span className="text-muted-foreground">
                                ({item.previousMachine})
                              </span>
                            )}
                            <ArrowRight className="h-3 w-3 text-muted-foreground" />
                            <span className="text-muted-foreground">Proposto:</span>
                            <span
                              className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${formatCwrLineBadgeClass(item.newLine)}`}
                            >
                              {item.newLine || "Vazio"}
                            </span>
                            {item.newMachine && (
                              <span className="font-semibold text-foreground">
                                ({item.newMachine})
                              </span>
                            )}
                          </div>
                          {item.rationale && (
                            <p className="text-[11px] text-muted-foreground">
                              <strong className="text-foreground">Justificativa:</strong>{" "}
                              {item.rationale}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Quick Override Controls */}
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1">
                        <div className="space-y-1">
                          <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                            SEMI - PERSONNALITÉ (Aplicar / Ajustar)
                          </label>
                          <Select
                            value={currentOverrideLine || "__none__"}
                            onValueChange={(val) =>
                              setCwrLineOverrides((prev) => ({
                                ...prev,
                                [item.id]: val === "__none__" ? "" : val,
                              }))
                            }
                            disabled={!canManage || busy}
                          >
                            <SelectTrigger className="h-8.5 text-xs rounded-xl">
                              <SelectValue placeholder="Selecione a linha..." />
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
                          <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                            MÁQUINA DE INTERESSE
                          </label>
                          <input
                            type="text"
                            disabled={!canManage || busy}
                            value={currentOverrideMachine}
                            onChange={(e) =>
                              setCwrMachineOverrides((prev) => ({
                                ...prev,
                                [item.id]: e.target.value,
                              }))
                            }
                            placeholder="Nome da máquina de interesse..."
                            className="w-full h-8.5 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                            Nota da Revisão
                          </label>
                          <input
                            type="text"
                            disabled={!canManage || busy}
                            value={cwrNotes[item.id] || ""}
                            onChange={(e) =>
                              setCwrNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                            }
                            placeholder="Opcional..."
                            className="w-full h-8.5 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                          <Checkbox
                            checked={Boolean(cwrLockAfter[item.id])}
                            onCheckedChange={(checked) =>
                              setCwrLockAfter((prev) => ({
                                ...prev,
                                [item.id]: checked === true,
                              }))
                            }
                            disabled={!canManage || busy}
                          />
                          <span className="inline-flex items-center gap-1 font-medium text-[11px]">
                            <Lock className="h-3 w-3 text-muted-foreground" />
                            Travar classificação manual após aprovar
                          </span>
                        </label>

                        <div className="flex items-center gap-2">
                          <SystemTooltip
                            content={
                              canManage
                                ? "Aprovar classificação (ou ajuste manual) e gravar nos campos CWR do card"
                                : "Somente gestores autorizados podem aprovar"
                            }
                          >
                            <button
                              type="button"
                              disabled={!canManage || busy}
                              onClick={() => void handleResolveCwr(item, "approve")}
                              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition cursor-pointer disabled:opacity-50"
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              )}
                              <span>Aprovar & Aplicar</span>
                            </button>
                          </SystemTooltip>

                          <SystemTooltip
                            content={
                              canManage
                                ? "Rejeitar esta sugestão mantendo os campos atuais do card"
                                : "Somente gestores autorizados podem rejeitar"
                            }
                          >
                            <button
                              type="button"
                              disabled={!canManage || busy}
                              onClick={() => void handleResolveCwr(item, "reject")}
                              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/15 text-rose-700 dark:text-rose-300 text-xs font-bold transition cursor-pointer disabled:opacity-50"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              <span>Rejeitar</span>
                            </button>
                          </SystemTooltip>
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
