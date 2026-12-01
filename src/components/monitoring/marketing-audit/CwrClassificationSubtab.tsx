import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Cpu,
  Eye,
  HelpCircle,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Unlock,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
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
  normalizeCwrDistribution,
  type CwrClassificationAuditItemDto,
} from "./types";

interface CwrClassificationSubtabProps {
  cwrDistribution?: Record<string, number> | null;
  canManage: boolean;
  aiPersonaName: string;
  onRefreshOverview: () => void;
  onOpenSettings: () => void;
}

const PAGE_SIZE = 25;

export function CwrClassificationSubtab({
  cwrDistribution,
  canManage,
  aiPersonaName,
  onRefreshOverview,
  onOpenSettings,
}: CwrClassificationSubtabProps) {
  const dist = useMemo(() => normalizeCwrDistribution(cwrDistribution), [cwrDistribution]);

  // ── 1. Fila de Revisão Pendente (somente Classificação CWR) ─────────────────
  const [pendingItems, setPendingItems] = useState<CwrClassificationAuditItemDto[]>([]);
  const [loadingPending, setLoadingPending] = useState(true);
  const [lineOverrides, setLineOverrides] = useState<Record<string, string>>({});
  const [machineOverrides, setMachineOverrides] = useState<Record<string, string>>({});
  const [lockAfterMap, setLockAfterMap] = useState<Record<string, boolean>>({});
  const [notesMap, setNotesMap] = useState<Record<string, string>>({});
  const [busyPendingIds, setBusyPendingIds] = useState<Record<string, boolean>>({});

  // ── 2. Reavaliação Manual por Card ──────────────────────────────────────────
  const [manualDealId, setManualDealId] = useState("");
  const [manualForce, setManualForce] = useState(false);
  const [runningManualReeval, setRunningManualReeval] = useState(false);

  // ── 3. Histórico de Classificações CWR ──────────────────────────────────────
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
  const [showRawEvidence, setShowRawEvidence] = useState(false);
  const [detailLineOverride, setDetailLineOverride] = useState("");
  const [detailMachineOverride, setDetailMachineOverride] = useState("");
  const [detailLockAfter, setDetailLockAfter] = useState(false);
  const [detailNote, setDetailNote] = useState("");
  const [resolvingDetail, setResolvingDetail] = useState(false);

  const fetchPending = useCallback(async () => {
    setLoadingPending(true);
    try {
      const res = await fetch(
        "/api/gestao/marketing-audit/classification?status=pending_review&limit=50&offset=0",
        { credentials: "include" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      const list: CwrClassificationAuditItemDto[] = Array.isArray(data?.items) ? data.items : [];
      setPendingItems(list);
      setLineOverrides((prev) => {
        const next = { ...prev };
        for (const it of list) {
          if (next[it.id] === undefined) next[it.id] = it.newLine || "";
        }
        return next;
      });
      setMachineOverrides((prev) => {
        const next = { ...prev };
        for (const it of list) {
          if (next[it.id] === undefined) next[it.id] = it.newMachine || "";
        }
        return next;
      });
    } catch {
      // Silencioso
    } finally {
      setLoadingPending(false);
    }
  }, []);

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
        toast.error(data?.error || "Não foi possível carregar o histórico de classificações CWR.");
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
    void fetchPending();
  }, [fetchPending]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchAudits();
    }, 180);
    return () => clearTimeout(t);
  }, [fetchAudits]);

  const handleResolvePending = async (
    item: CwrClassificationAuditItemDto,
    decision: "approve" | "reject",
  ) => {
    if (!canManage) return;
    setBusyPendingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const overrideLine = lineOverrides[item.id]?.trim();
      const overrideMachine = machineOverrides[item.id]?.trim();
      const lockAfter = Boolean(lockAfterMap[item.id]);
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
          ...(notesMap[item.id]?.trim() ? { note: notesMap[item.id].trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Erro ao resolver classificação CWR.");
        return;
      }
      toast.success(
        decision === "approve"
          ? "Classificação aprovada e gravada no card do CRM."
          : "Sugestão rejeitada — os campos do card foram mantidos.",
      );
      setPendingItems((prev) => prev.filter((x) => x.id !== item.id));
      await fetchAudits();
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao resolver classificação.");
    } finally {
      setBusyPendingIds((prev) => ({ ...prev, [item.id]: false }));
    }
  };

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
      await Promise.all([fetchPending(), fetchAudits()]);
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao reavaliar negociação.");
    } finally {
      setBusyDealIds((prev) => ({ ...prev, [dealId]: false }));
    }
  };

  const handleManualReevalSubmit = async () => {
    if (!manualDealId.trim()) {
      toast.error("Cole o ID da negociação (ex.: deal-...) para reavaliar.");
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
          ? "Card travado — reavaliações automáticas não alterarão esta classificação."
          : "Card destravado — reavaliações automáticas liberadas novamente.",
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
    setShowRawEvidence(false);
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
      await Promise.all([fetchPending(), fetchAudits()]);
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao resolver classificação.");
    } finally {
      setResolvingDetail(false);
    }
  };

  const quickLineCards = [
    { key: "Semi", label: "Semi", count: dist.semi },
    { key: "Personnalité", label: "Personnalité", count: dist.personnalite },
    { key: "Ambos", label: "Ambos", count: dist.ambos },
    {
      key: "Não se aplica / Indefinido",
      label: "Não se aplica",
      count: dist.naoSeAplica,
    },
  ];

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  return (
    <div className="space-y-4 pb-6">
      {/* Faixa explicativa clara */}
      <div className="rounded-2xl border border-border bg-card p-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="h-9 w-9 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-extrabold text-foreground">
                Classificação Semi × Personnalité (Funil CWR)
              </h3>
              <span className="px-2 py-0.5 rounded-md border border-border bg-muted/40 text-[10px] font-bold text-muted-foreground">
                Visão Operacional · {aiPersonaName}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed max-w-3xl">
              Aqui você acompanha os dois campos personalizados do Funil CWR (
              <strong className="text-foreground">SEMI - PERSONNALITÉ</strong> e{" "}
              <strong className="text-foreground">MÁQUINA DE INTERESSE</strong>). O {aiPersonaName}{" "}
              preenche na aprovação da triagem e reavalia automaticamente somente quando mudar{" "}
              <em>valor</em>, <em>produtos</em>, <em>responsável</em> ou quando o card for{" "}
              <em>vendido</em>.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1 text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <HelpCircle className="h-3 w-3 text-primary" />
                <strong className="text-foreground">Catálogo (R$ 0):</strong> identificado direto
                sem gastar IA
              </span>
              <span>
                <strong className="text-foreground">IA ({aiPersonaName}):</strong> leu a conversa
                para confirmar
              </span>
              <span>
                <strong className="text-foreground">Cadeado:</strong> trava o card para a IA não
                alterar mais
              </span>
            </div>
          </div>
        </div>

        <SystemTooltip content="Ir para Configurações para ajustar confiança mínima e ligar/desligar os 4 gatilhos">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-muted/30 hover:bg-muted text-xs font-bold text-foreground transition cursor-pointer shrink-0"
          >
            <Settings2 className="h-3.5 w-3.5 text-primary" />
            <span>Configurar Gatilhos &amp; Confiança</span>
          </button>
        </SystemTooltip>
      </div>

      {/* Cards de filtro rápido por linha comercial */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {quickLineCards.map((card) => {
          const active = lineFilter === card.key;
          return (
            <SystemTooltip
              key={card.key}
              content={
                active
                  ? "Clique para limpar o filtro e mostrar todas as linhas"
                  : `Filtrar histórico abaixo para mostrar apenas cards "${card.label}"`
              }
            >
              <button
                type="button"
                onClick={() => {
                  setLineFilter((prev) => (prev === card.key ? "all" : card.key));
                  setOffset(0);
                }}
                className={`text-left rounded-xl border p-3 transition cursor-pointer ${
                  active
                    ? "border-primary bg-primary/10"
                    : "border-border bg-card hover:bg-muted/30 hover:border-primary/35"
                }`}
              >
                <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {card.label}
                </p>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <span className="text-lg font-extrabold text-foreground tabular-nums">
                    {card.count.toLocaleString("pt-BR")}
                  </span>
                  <span className="text-[10px] text-muted-foreground tabular-nums">
                    {dist.total > 0 ? `${((card.count / dist.total) * 100).toFixed(1)}%` : "0%"}
                  </span>
                </div>
              </button>
            </SystemTooltip>
          );
        })}
      </div>

      {/* 1. Fila de Revisão Pendente — EXCLUSIVA de Classificação CWR */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line bg-muted/20 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
              {pendingItems.length > 0 ? (
                <AlertTriangle className="h-3.5 w-3.5 text-warning" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
              )}
              <span>Aguardando sua revisão (Semi × Personnalité)</span>
              <span
                className={`ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums border ${
                  pendingItems.length > 0
                    ? "bg-warning/15 text-warning border-warning/35"
                    : "bg-muted text-muted-foreground border-border"
                }`}
              >
                {pendingItems.length}
              </span>
            </h4>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Sugestões com confiança abaixo do mínimo configurado — revise, ajuste se quiser e
              aprove para gravar no card.
            </p>
          </div>

          <SystemTooltip content="Recarregar fila de revisão CWR">
            <button
              type="button"
              onClick={() => void fetchPending()}
              disabled={loadingPending}
              className="p-1.5 rounded-xl border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingPending ? "animate-spin" : ""}`} />
            </button>
          </SystemTooltip>
        </div>

        <div className="p-4">
          {loadingPending ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>Verificando pendências...</span>
            </div>
          ) : pendingItems.length === 0 ? (
            <div className="py-5 flex items-center justify-center gap-2.5 text-center">
              <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />
              <p className="text-xs text-muted-foreground">
                <strong className="text-foreground">Tudo em dia!</strong> Nenhuma classificação CWR
                abaixo da confiança mínima aguardando revisão.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {pendingItems.map((item) => {
                const busy = Boolean(busyPendingIds[item.id]);
                const vertex = isVertexMethod(null, item.aiModel, item.evidence);
                const currentLine = lineOverrides[item.id] ?? item.newLine ?? "";
                const currentMachine = machineOverrides[item.id] ?? item.newMachine ?? "";

                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-warning/35 bg-muted/20 p-3.5 space-y-3"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded-md bg-warning/15 text-warning border border-warning/35 text-[10px] font-bold">
                          Aguardando Revisão
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-card border border-border text-[10px] font-semibold text-foreground">
                          {formatCwrTriggerLabel(item.triggerType)}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-muted border border-border text-[10px] font-semibold text-foreground">
                          <Cpu className="h-2.5 w-2.5 text-primary" />
                          {vertex ? `IA (${aiPersonaName})` : "Catálogo (R$ 0)"}
                        </span>
                        {item.confidence !== null && (
                          <span className="px-2 py-0.5 rounded-md bg-muted border border-border text-[10px] font-bold text-foreground tabular-nums">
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

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-muted-foreground">Estava:</span>
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${formatCwrLineBadgeClass(item.previousLine)}`}
                        >
                          {item.previousLine || "Vazio"}
                        </span>
                        <ArrowRight className="h-3 w-3 text-muted-foreground" />
                        <span className="text-muted-foreground">Sugestão:</span>
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${formatCwrLineBadgeClass(item.newLine)}`}
                        >
                          {item.newLine || "Vazio"}
                        </span>
                        {item.newMachine && (
                          <span className="font-semibold text-foreground">({item.newMachine})</span>
                        )}
                      </div>

                      {item.rationale && (
                        <p className="text-[11px] text-muted-foreground">
                          <strong className="text-foreground">Motivo:</strong> {item.rationale}
                        </p>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                          SEMI - PERSONNALITÉ
                        </label>
                        <Select
                          value={currentLine || "__none__"}
                          onValueChange={(val) =>
                            setLineOverrides((prev) => ({
                              ...prev,
                              [item.id]: val === "__none__" ? "" : val,
                            }))
                          }
                          disabled={!canManage || busy}
                        >
                          <SelectTrigger className="h-8 text-xs rounded-xl">
                            <SelectValue placeholder="Escolha a linha..." />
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
                          value={currentMachine}
                          onChange={(e) =>
                            setMachineOverrides((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          placeholder="Nome do equipamento..."
                          className="w-full h-8 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                          Observação (opcional)
                        </label>
                        <input
                          type="text"
                          disabled={!canManage || busy}
                          value={notesMap[item.id] || ""}
                          onChange={(e) =>
                            setNotesMap((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Motivo do ajuste..."
                          className="w-full h-8 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                        <Checkbox
                          checked={Boolean(lockAfterMap[item.id])}
                          onCheckedChange={(v) =>
                            setLockAfterMap((prev) => ({ ...prev, [item.id]: v === true }))
                          }
                          disabled={!canManage || busy}
                        />
                        <span className="inline-flex items-center gap-1 font-medium text-[11px]">
                          <Lock className="h-3 w-3 text-muted-foreground" />
                          Travar este card após aprovar (IA não altera mais)
                        </span>
                      </label>

                      <div className="flex items-center gap-2">
                        <SystemTooltip
                          content={
                            canManage
                              ? "Aprova a linha e a máquina escolhidas acima e grava no card do CRM"
                              : "Somente gestores autorizados podem aprovar"
                          }
                        >
                          <button
                            type="button"
                            disabled={!canManage || busy}
                            onClick={() => void handleResolvePending(item, "approve")}
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                          >
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            <span>Aprovar e Aplicar</span>
                          </button>
                        </SystemTooltip>

                        <SystemTooltip
                          content={
                            canManage
                              ? "Rejeita esta sugestão e mantém o card como está hoje"
                              : "Somente gestores autorizados podem rejeitar"
                          }
                        >
                          <button
                            type="button"
                            disabled={!canManage || busy}
                            onClick={() => void handleResolvePending(item, "reject")}
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive text-xs font-bold transition cursor-pointer disabled:opacity-50"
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

      {/* 2. Reavaliar um card específico agora */}
      <div className="rounded-2xl border border-border bg-card p-3.5 flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[240px]">
          <input
            type="text"
            disabled={!canManage || runningManualReeval}
            value={manualDealId}
            onChange={(e) => setManualDealId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleManualReevalSubmit();
            }}
            placeholder="Reavaliar um card específico agora: cole o ID da negociação (ex.: deal-...)"
            className="w-full h-8.5 rounded-xl border border-border bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
          />
        </div>

        <SystemTooltip content="Se marcado, reavalia mesmo que o card esteja com o cadeado de trava manual ativado">
          <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
            <Checkbox
              checked={manualForce}
              onCheckedChange={(v) => setManualForce(v === true)}
              disabled={!canManage || runningManualReeval}
            />
            <span className="text-[11px] font-semibold">Ignorar trava</span>
          </label>
        </SystemTooltip>

        <SystemTooltip
          content={
            canManage
              ? `Pede para o ${aiPersonaName} reanalisar este card agora (tenta catálogo primeiro e só chama IA se necessário)`
              : "Somente gestores autorizados podem disparar reavaliação manual"
          }
        >
          <button
            type="button"
            disabled={!canManage || runningManualReeval || !manualDealId.trim()}
            onClick={() => void handleManualReevalSubmit()}
            className="inline-flex items-center gap-1.5 h-8.5 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
          >
            {runningManualReeval ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>Reavaliar Card</span>
          </button>
        </SystemTooltip>
      </div>

      {/* 3. Histórico de Classificações CWR */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-2 bg-muted/20">
          <div>
            <h4 className="text-xs font-extrabold text-foreground">
              Histórico de Classificações no Funil CWR
              <span className="ml-1.5 text-[11px] font-bold text-muted-foreground tabular-nums">
                ({total.toLocaleString("pt-BR")})
              </span>
            </h4>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Todas as mudanças em SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE com justificativa e
              trava individual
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
                placeholder="Buscar card ou máquina..."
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
              <SelectTrigger className="h-8 w-40 text-xs rounded-xl">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">
                  Todos os status
                </SelectItem>
                <SelectItem value="applied" className="text-xs">
                  Aplicado
                </SelectItem>
                <SelectItem value="pending_review" className="text-xs">
                  Aguardando Revisão
                </SelectItem>
                <SelectItem value="approved" className="text-xs">
                  Aprovado
                </SelectItem>
                <SelectItem value="rejected" className="text-xs">
                  Rejeitado
                </SelectItem>
                <SelectItem value="skipped_locked" className="text-xs">
                  Travado (Mantido)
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
              <SelectTrigger className="h-8 w-44 text-xs rounded-xl">
                <SelectValue placeholder="Quando rodou" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">
                  Todos os gatilhos
                </SelectItem>
                <SelectItem value="hitl_auto" className="text-xs">
                  Triagem (Automático)
                </SelectItem>
                <SelectItem value="sdr_edit" className="text-xs">
                  Ajuste na Aprovação
                </SelectItem>
                <SelectItem value="value_changed" className="text-xs">
                  Valor Alterado
                </SelectItem>
                <SelectItem value="products_changed" className="text-xs">
                  Produtos Alterados
                </SelectItem>
                <SelectItem value="owner_changed" className="text-xs">
                  Responsável Alterado
                </SelectItem>
                <SelectItem value="deal_won" className="text-xs">
                  Negociação Vendida
                </SelectItem>
                <SelectItem value="backfill" className="text-xs">
                  Preenchimento do Passado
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
                  Todas as linhas
                </SelectItem>
                {CWR_LINE_OPTIONS.map((opt) => (
                  <SelectItem key={opt} value={opt} className="text-xs">
                    {opt}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <SystemTooltip content="Atualizar tabela de classificações">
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

        <div className="overflow-x-auto scrollbar-none">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>Carregando classificações CWR...</span>
            </div>
          ) : items.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              Nenhum registro encontrado com os filtros atuais.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                  <th className="px-3.5 py-2.5">Data / Hora</th>
                  <th className="px-3.5 py-2.5">Negociação</th>
                  <th className="px-3.5 py-2.5">Quando rodou</th>
                  <th className="px-3.5 py-2.5">Antes → Depois</th>
                  <th className="px-3.5 py-2.5">Como decidiu</th>
                  <th className="px-3.5 py-2.5">Conf.</th>
                  <th className="px-3.5 py-2.5">Status</th>
                  <th className="px-3.5 py-2.5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-xs">
                {items.map((row) => {
                  const st = formatCwrStatusMeta(row.status);
                  const vertex = isVertexMethod(null, row.aiModel, row.evidence);
                  const busy = Boolean(busyDealIds[row.dealId]);

                  return (
                    <tr key={row.id} className="hover:bg-muted/20 transition-colors">
                      <td className="px-3.5 py-2.5 whitespace-nowrap text-[11px] text-muted-foreground tabular-nums">
                        {formatDateTimeBr(row.createdAt)}
                      </td>
                      <td className="px-3.5 py-2.5 max-w-[230px]">
                        <p className="font-bold text-foreground truncate flex items-center gap-1">
                          {row.manualLocked && (
                            <SystemTooltip content="Este card está travado — gatilhos automáticos não alteram sua classificação">
                              <Lock className="h-3 w-3 text-warning shrink-0" />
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
                      <td className="px-3.5 py-2.5 whitespace-nowrap text-[11px] font-medium text-foreground">
                        {formatCwrTriggerLabel(row.triggerType)}
                      </td>
                      <td className="px-3.5 py-2.5 max-w-[300px]">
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
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-border bg-muted/40 text-foreground text-[10px] font-semibold">
                          <Cpu
                            className={`h-2.5 w-2.5 ${vertex ? "text-primary" : "text-muted-foreground"}`}
                          />
                          {vertex ? `IA (${aiPersonaName})` : "Catálogo (R$ 0)"}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap text-[11px] font-bold tabular-nums">
                        {formatConfidencePct(row.confidence)}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${st.className}`}
                        >
                          {st.label}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <SystemTooltip
                            content={
                              row.manualLocked
                                ? "Destravar este card (volta a permitir reavaliações automáticas)"
                                : "Travar classificação deste card (protege contra alterações automáticas futuras)"
                            }
                          >
                            <button
                              type="button"
                              disabled={!canManage || busy}
                              onClick={() => void handleToggleLock(row)}
                              className={`p-1.5 rounded-lg border transition cursor-pointer disabled:opacity-40 ${
                                row.manualLocked
                                  ? "border-warning/40 bg-warning/15 text-warning"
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

                          <SystemTooltip content="Ver justificativa completa e detalhes desta classificação">
                            <button
                              type="button"
                              onClick={() => openDetail(row)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border bg-card hover:bg-muted text-[11px] font-bold text-foreground transition cursor-pointer"
                            >
                              <Eye className="h-3 w-3 text-muted-foreground" />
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
                  {detailRow.dealTitle || detailRow.dealId}
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {formatCwrTriggerLabel(detailRow.triggerType)} ·{" "}
                  {formatDateTimeBr(detailRow.createdAt)} · Confiança{" "}
                  {formatConfidencePct(detailRow.confidence)}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 max-h-[65vh] overflow-y-auto scrollbar-none pr-0.5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-1">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">Antes</p>
                    <p className="font-bold text-foreground">
                      Linha: {detailRow.previousLine || "Vazio"}
                    </p>
                    <p className="text-muted-foreground">
                      Máquina: {detailRow.previousMachine || "Vazio"}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-1">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">
                      Depois / Proposto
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
                        ? `IA · ${detailRow.aiModel || "gemini-2.5-flash"}`
                        : "Catálogo determinístico · R$ 0"}
                      )
                    </p>
                    <p className="text-xs text-foreground leading-relaxed">{detailRow.rationale}</p>
                    {(detailRow.aiTokensIn || detailRow.aiTokensOut) && (
                      <p className="text-[10px] text-muted-foreground pt-1 font-mono">
                        Tokens: {detailRow.aiTokensIn ?? 0} entrada / {detailRow.aiTokensOut ?? 0}{" "}
                        saída
                      </p>
                    )}
                  </div>
                )}

                {detailRow.status === "pending_review" && canManage && (
                  <div className="rounded-xl border border-warning/35 bg-muted/25 p-3 space-y-2.5">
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
                          <SelectTrigger className="h-8 text-xs rounded-xl">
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
                          className="w-full h-8 rounded-xl border border-border bg-card px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                        />
                      </div>
                    </div>
                    <input
                      type="text"
                      value={detailNote}
                      onChange={(e) => setDetailNote(e.target.value)}
                      placeholder="Observação opcional..."
                      className="w-full h-8 rounded-xl border border-border bg-card px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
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

                {/* Evidências técnicas recolhíveis */}
                <div className="rounded-xl border border-border bg-muted/15 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowRawEvidence((prev) => !prev)}
                    className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-bold text-muted-foreground hover:text-foreground hover:bg-muted/30 transition cursor-pointer"
                  >
                    <span>Evidências técnicas (JSON)</span>
                    {showRawEvidence ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showRawEvidence && (
                    <div className="p-3 border-t border-line">
                      <pre className="text-[10px] font-mono whitespace-pre-wrap break-all text-muted-foreground">
                        {JSON.stringify(detailRow.evidence || {}, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              </div>

              <DialogFooter className="gap-2">
                {detailRow.status === "pending_review" && canManage && (
                  <>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleResolveDetail("approve")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Aprovar e Aplicar</span>
                    </button>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleResolveDetail("reject")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>Rejeitar</span>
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
