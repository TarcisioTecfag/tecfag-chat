import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  GitMerge,
  HelpCircle,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  Tag,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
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
  formatAttributionDirectionLabel,
  formatAttributionStatusMeta,
  formatConfidencePct,
  formatDateTimeBr,
  type AttributionAuditItemDto,
  type AttributionCandidateCapture,
} from "./types";

interface AttributionAndDeparaSubtabProps {
  canManage: boolean;
  onRefreshOverview: () => void;
  onOpenSettings: () => void;
}

const AUDIT_PAGE_SIZE = 25;

function extractCandidateId(cand: AttributionCandidateCapture, index: number): string {
  return String(cand.rdCaptureId || cand.captureId || cand.id || `cand-${index}`);
}

export function AttributionAndDeparaSubtab({
  canManage,
  onRefreshOverview,
  onOpenSettings,
}: AttributionAndDeparaSubtabProps) {
  // ── 1. Fila de Revisão Pendente (somente RD × WhatsApp) ─────────────────────
  const [pendingItems, setPendingItems] = useState<AttributionAuditItemDto[]>([]);
  const [loadingPending, setLoadingPending] = useState(true);
  const [selectedRdByAudit, setSelectedRdByAudit] = useState<Record<string, string>>({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});

  // ── 2. Histórico Completo de Auditoria RD × WhatsApp ────────────────────────
  const [audits, setAudits] = useState<AttributionAuditItemDto[]>([]);
  const [auditsTotal, setAuditsTotal] = useState(0);
  const [loadingAudits, setLoadingAudits] = useState(true);
  const [auditStatus, setAuditStatus] = useState("all");
  const [auditDirection, setAuditDirection] = useState("all");
  const [auditSearch, setAuditSearch] = useState("");
  const [auditOffset, setAuditOffset] = useState(0);

  // Modal de detalhes
  const [detailAudit, setDetailAudit] = useState<AttributionAuditItemDto | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [resolvingDetail, setResolvingDetail] = useState(false);

  const fetchPending = useCallback(async () => {
    setLoadingPending(true);
    try {
      const res = await fetch(
        "/api/gestao/marketing-audit/attribution?status=pending_review&limit=50&offset=0",
        { credentials: "include" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      const list: AttributionAuditItemDto[] = Array.isArray(data?.items) ? data.items : [];
      setPendingItems(list);
      setSelectedRdByAudit((prev) => {
        const next = { ...prev };
        for (const item of list) {
          if (!next[item.id]) {
            const first = item.candidateCaptures?.[0];
            if (first) next[item.id] = extractCandidateId(first, 0);
            else if (item.rdCaptureId) next[item.id] = item.rdCaptureId;
          }
        }
        return next;
      });
    } catch {
      // Silencioso; tabela principal exibirá erro se offline
    } finally {
      setLoadingPending(false);
    }
  }, []);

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
        toast.error(data?.error || "Não foi possível carregar o histórico de atribuição.");
        return;
      }
      setAudits(Array.isArray(data?.items) ? data.items : []);
      setAuditsTotal(Number(data?.total || 0));
    } catch {
      toast.error("Erro de conexão ao carregar o histórico de atribuição.");
    } finally {
      setLoadingAudits(false);
    }
  }, [auditStatus, auditDirection, auditSearch, auditOffset]);

  useEffect(() => {
    void fetchPending();
  }, [fetchPending]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchAudits();
    }, 180);
    return () => clearTimeout(timer);
  }, [fetchAudits]);

  const handleResolvePending = async (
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
          ...(reviewNotes[item.id]?.trim() ? { note: reviewNotes[item.id].trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível resolver esta pendência.");
        return;
      }
      toast.success(
        action === "approve"
          ? "Correspondência aprovada e contatos/cards unificados!"
          : action === "apply_phrase_only"
            ? "Campanha da frase aplicada sem mesclar contatos."
            : "Pendência descartada.",
      );
      setPendingItems((prev) => prev.filter((x) => x.id !== item.id));
      await fetchAudits();
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao resolver pendência.");
    } finally {
      setBusyIds((prev) => ({ ...prev, [item.id]: false }));
    }
  };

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
      await Promise.all([fetchPending(), fetchAudits()]);
      onRefreshOverview();
    } catch {
      toast.error("Erro de conexão ao resolver auditoria.");
    } finally {
      setResolvingDetail(false);
    }
  };

  const openDetailModal = (row: AttributionAuditItemDto) => {
    setDetailAudit(row);
    setShowRawJson(false);
  };

  const totalPages = Math.max(1, Math.ceil(auditsTotal / AUDIT_PAGE_SIZE));
  const currentPage = Math.floor(auditOffset / AUDIT_PAGE_SIZE) + 1;

  return (
    <div className="space-y-4 pb-6">
      {/* Faixa explicativa clara */}
      <div className="rounded-2xl border border-border bg-card p-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="h-9 w-9 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
            <GitMerge className="h-4 w-4" />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-extrabold text-foreground">
                Campanhas &amp; Duplicidades (RD Marketing × WhatsApp)
              </h3>
              <span className="px-2 py-0.5 rounded-md border border-border bg-muted/40 text-[10px] font-bold text-muted-foreground">
                Visão Operacional
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed max-w-3xl">
              Aqui você acompanha automaticamente os leads que preencheram um formulário no RD
              Marketing e chamaram no WhatsApp (mesmo trocando de número). Quando o sistema encontra
              exatamente 1 lead no mesmo DDD dentro da janela de tempo, ele unifica os telefones e
              carimba a campanha sozinho. Só aparece na fila abaixo quando há mais de um candidato
              ou frase ambígua para você escolher.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1 text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <HelpCircle className="h-3 w-3 text-primary" />
                <strong className="text-foreground">Unificado (Auto):</strong> mesclou contato/card
                + UTMs
              </span>
              <span>
                <strong className="text-foreground">Fonte Fixa:</strong> regra direta (Meta/Google)
                sem RD
              </span>
              <span>
                <strong className="text-foreground">Campanha da Frase:</strong> carimbou pela frase
                do WhatsApp
              </span>
            </div>
          </div>
        </div>

        <SystemTooltip content="Ir para a aba Configurações para editar janelas de tempo, auto-merge, simulador e tabela De-Para">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-muted/30 hover:bg-muted text-xs font-bold text-foreground transition cursor-pointer shrink-0"
          >
            <Settings2 className="h-3.5 w-3.5 text-primary" />
            <span>Configurar Regras &amp; De-Para</span>
          </button>
        </SystemTooltip>
      </div>

      {/* 1. Fila de Revisão Pendente — EXCLUSIVA de Campanhas & Duplicidades */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line bg-muted/20 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
              {pendingItems.length > 0 ? (
                <AlertTriangle className="h-3.5 w-3.5 text-warning" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
              )}
              <span>Aguardando sua revisão (RD × WhatsApp)</span>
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
              Escolha o lead correto do RD para unificar, aplique apenas a campanha da frase ou
              descarte o alerta.
            </p>
          </div>

          <SystemTooltip content="Recarregar fila de revisão RD × WhatsApp">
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
                <strong className="text-foreground">Tudo em dia!</strong> Nenhuma correspondência
                ambígua aguardando decisão humana nesta frente.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {pendingItems.map((item) => {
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
                    className="rounded-xl border border-warning/35 bg-muted/20 p-3.5 space-y-3"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded-md bg-warning/15 text-warning border border-warning/35 text-[10px] font-bold">
                          Aguardando Revisão
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-card border border-border text-[10px] font-semibold text-foreground">
                          {formatAttributionDirectionLabel(item.direction)}
                        </span>
                        {item.confidenceScore !== null && (
                          <span className="px-2 py-0.5 rounded-md bg-muted border border-border text-[10px] font-bold text-foreground tabular-nums">
                            Confiança {formatConfidencePct(item.confidenceScore)}
                          </span>
                        )}
                        <span className="text-[10px] text-muted-foreground">
                          {formatDateTimeBr(item.createdAt)}
                        </span>
                      </div>

                      <p className="text-xs font-extrabold text-foreground">
                        {item.winnerContactName || item.waPushName || "Contato WhatsApp"}
                        {item.winnerContactPhone || item.waPhone ? (
                          <span className="font-mono text-[11px] font-normal text-muted-foreground ml-1.5">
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
                          <strong className="text-foreground">Frase recebida:</strong>{" "}
                          {item.waRawText || item.rulePhrase}
                        </p>
                      )}
                      {signalReason && (
                        <p className="text-[11px] text-warning">
                          <strong>Por que veio para revisão:</strong> {signalReason}
                        </p>
                      )}
                    </div>

                    {candidates.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                          Leads do RD encontrados na janela ({candidates.length}) — marque o
                          correto:
                        </p>
                        <RadioGroup
                          value={selectedCandId}
                          onValueChange={(val) =>
                            setSelectedRdByAudit((prev) => ({ ...prev, [item.id]: val }))
                          }
                          disabled={!canManage || busy}
                          className="grid grid-cols-1 md:grid-cols-2 gap-2"
                        >
                          {candidates.map((cand, idx) => {
                            const cid = extractCandidateId(cand, idx);
                            const radioId = `cand-${item.id}-${cid}`;
                            const checked = selectedCandId === cid;
                            return (
                              <label
                                key={cid}
                                htmlFor={radioId}
                                className={`flex items-start gap-2.5 rounded-xl border p-2.5 transition cursor-pointer ${
                                  checked
                                    ? "border-primary bg-primary/8"
                                    : "border-border bg-card hover:bg-muted/40"
                                } ${!canManage || busy ? "opacity-60 cursor-not-allowed" : ""}`}
                              >
                                <RadioGroupItem value={cid} id={radioId} className="mt-0.5" />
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
                                        Conversão:{" "}
                                        {formatDateTimeBr(String(cand.conversionOccurredAt))}
                                      </span>
                                    )}
                                    {typeof cand.deltaSeconds === "number" && (
                                      <span className="tabular-nums">
                                        Diferença: {Math.round(cand.deltaSeconds)}s
                                      </span>
                                    )}
                                    {typeof cand.nameSimilarity === "number" && (
                                      <span className="tabular-nums">
                                        Nome: {Math.round(cand.nameSimilarity * 100)}%
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </label>
                            );
                          })}
                        </RadioGroup>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        disabled={!canManage || busy}
                        value={reviewNotes[item.id] || ""}
                        onChange={(e) =>
                          setReviewNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        placeholder="Observação opcional desta decisão..."
                        className="flex-1 min-w-[200px] h-8 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
                      />

                      <SystemTooltip
                        content={
                          canManage
                            ? "Confirma o lead RD selecionado, mescla os dois contatos preservando telefones/e-mails e carimba campanha/fonte"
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
                          <span>Aprovar e Unificar</span>
                        </button>
                      </SystemTooltip>

                      <SystemTooltip
                        content={
                          canManage
                            ? "Aplica apenas a campanha mapeada pela frase do WhatsApp, sem mesclar com nenhum lead do RD"
                            : "Somente gestores autorizados podem executar esta ação"
                        }
                      >
                        <button
                          type="button"
                          disabled={!canManage || busy}
                          onClick={() => void handleResolvePending(item, "apply_phrase_only")}
                          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                        >
                          <Tag className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>Só Campanha da Frase</span>
                        </button>
                      </SystemTooltip>

                      <SystemTooltip
                        content={
                          canManage
                            ? "Descarta esta sugestão e remove da fila sem alterar o contato"
                            : "Somente gestores autorizados podem descartar"
                        }
                      >
                        <button
                          type="button"
                          disabled={!canManage || busy}
                          onClick={() => void handleResolvePending(item, "reject")}
                          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive text-xs font-bold transition cursor-pointer disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>Descartar</span>
                        </button>
                      </SystemTooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 2. Histórico Completo de Atribuições & Unificações */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line flex flex-wrap items-center justify-between gap-2 bg-muted/20">
          <div>
            <h4 className="text-xs font-extrabold text-foreground">
              Histórico de Atribuições &amp; Unificações
              <span className="ml-1.5 text-[11px] font-bold text-muted-foreground tabular-nums">
                ({auditsTotal.toLocaleString("pt-BR")})
              </span>
            </h4>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Clique em &quot;Detalhes&quot; em qualquer linha para ver o que mudou antes e depois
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
                placeholder="Buscar contato, telefone, campanha..."
                className="h-8 pl-8 pr-3 w-52 rounded-xl border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>

            <Select
              value={auditStatus}
              onValueChange={(v) => {
                setAuditStatus(v);
                setAuditOffset(0);
              }}
            >
              <SelectTrigger className="h-8 w-44 text-xs rounded-xl">
                <SelectValue placeholder="Filtrar status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">
                  Todos os status
                </SelectItem>
                <SelectItem value="auto_merged" className="text-xs">
                  Unificado (Auto)
                </SelectItem>
                <SelectItem value="fixed_source_applied" className="text-xs">
                  Fonte Fixa
                </SelectItem>
                <SelectItem value="phrase_only_applied" className="text-xs">
                  Campanha da Frase
                </SelectItem>
                <SelectItem value="pending_review" className="text-xs">
                  Aguardando Revisão
                </SelectItem>
                <SelectItem value="approved" className="text-xs">
                  Aprovado
                </SelectItem>
                <SelectItem value="rejected" className="text-xs">
                  Descartado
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
              <SelectTrigger className="h-8 w-44 text-xs rounded-xl">
                <SelectValue placeholder="Filtrar origem" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">
                  Todas as direções
                </SelectItem>
                <SelectItem value="wa_to_rd" className="text-xs">
                  WhatsApp → RD
                </SelectItem>
                <SelectItem value="rd_to_wa" className="text-xs">
                  RD Atrasado → WhatsApp
                </SelectItem>
                <SelectItem value="fixed_rule" className="text-xs">
                  Regra de Fonte Fixa
                </SelectItem>
                <SelectItem value="backfill" className="text-xs">
                  Retroativo
                </SelectItem>
              </SelectContent>
            </Select>

            <SystemTooltip content="Atualizar tabela de histórico">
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

        <div className="overflow-x-auto scrollbar-none">
          {loadingAudits ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>Carregando histórico de atribuição...</span>
            </div>
          ) : audits.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              Nenhum registro encontrado com os filtros atuais.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wide text-muted-foreground">
                  <th className="px-3.5 py-2.5">Data / Hora</th>
                  <th className="px-3.5 py-2.5">Resultado</th>
                  <th className="px-3.5 py-2.5">Como chegou</th>
                  <th className="px-3.5 py-2.5">Contato / Card</th>
                  <th className="px-3.5 py-2.5">Campanha &amp; Fonte Aplicadas</th>
                  <th className="px-3.5 py-2.5">Confiança</th>
                  <th className="px-3.5 py-2.5 text-right">Ação</th>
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
                      <td className="px-3.5 py-2.5 whitespace-nowrap text-[11px] text-muted-foreground tabular-nums">
                        {formatDateTimeBr(row.createdAt)}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${st.className}`}
                        >
                          {st.label}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap text-[11px] font-medium text-foreground">
                        {formatAttributionDirectionLabel(row.direction)}
                      </td>
                      <td className="px-3.5 py-2.5 max-w-[260px]">
                        <p className="font-bold text-foreground truncate">
                          {row.winnerContactName || row.waPushName || row.winnerContactId || "—"}
                        </p>
                        <p className="text-[10px] text-muted-foreground truncate">
                          {row.winnerDealTitle || row.winnerDealId || "Sem card vinculado"}
                          {row.loserDealId ? " · Duplicata unificada" : ""}
                        </p>
                      </td>
                      <td className="px-3.5 py-2.5 max-w-[260px]">
                        <p className="font-semibold text-foreground truncate">{appliedCampaign}</p>
                        {appliedSource && (
                          <p className="text-[10px] text-muted-foreground truncate">
                            Fonte: {appliedSource}
                          </p>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap font-bold tabular-nums text-[11px]">
                        {formatConfidencePct(row.confidenceScore)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                        <SystemTooltip content="Abrir resumo completo do que foi identificado e aplicado">
                          <button
                            type="button"
                            onClick={() => openDetailModal(row)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-[11px] font-bold text-foreground transition cursor-pointer"
                          >
                            <Eye className="h-3 w-3 text-muted-foreground" />
                            <span>Detalhes</span>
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

      {/* Modal Legível de Detalhes */}
      <Dialog open={Boolean(detailAudit)} onOpenChange={(open) => !open && setDetailAudit(null)}>
        <DialogContent className="max-w-2xl rounded-2xl">
          {detailAudit && (
            <>
              <DialogHeader>
                <DialogTitle className="text-sm font-extrabold flex items-center gap-2">
                  <GitMerge className="h-4 w-4 text-primary" />
                  <span>
                    {detailAudit.winnerContactName ||
                      detailAudit.waPushName ||
                      "Detalhes da Atribuição"}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {formatAttributionDirectionLabel(detailAudit.direction)} ·{" "}
                  {formatDateTimeBr(detailAudit.createdAt)} · Confiança{" "}
                  {formatConfidencePct(detailAudit.confidenceScore)}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 max-h-[65vh] overflow-y-auto scrollbar-none pr-0.5 text-xs">
                {/* Resumo humano */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                      Contato &amp; Card Mantidos
                    </p>
                    <p className="font-bold text-foreground">
                      {detailAudit.winnerContactName || detailAudit.waPushName || "—"}
                    </p>
                    {(detailAudit.winnerContactPhone || detailAudit.waPhone) && (
                      <p className="text-[11px] font-mono text-muted-foreground">
                        {detailAudit.winnerContactPhone || detailAudit.waPhone}
                      </p>
                    )}
                    <p className="text-[11px] text-muted-foreground">
                      Card:{" "}
                      {detailAudit.winnerDealTitle ||
                        detailAudit.winnerDealId ||
                        "Ainda não vinculado"}
                    </p>
                    {detailAudit.loserContactId && (
                      <p className="text-[11px] text-primary font-semibold">
                        Unificou duplicata:{" "}
                        {detailAudit.loserContactName || detailAudit.loserContactId}
                      </p>
                    )}
                  </div>

                  <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                      Campanha &amp; Fonte Aplicadas
                    </p>
                    <p className="font-bold text-foreground">
                      {String(
                        detailAudit.appliedAttribution?.campaign ||
                          detailAudit.appliedAttribution?.utmCampaign ||
                          detailAudit.rulePrimaryCampaign ||
                          "—",
                      )}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Fonte:{" "}
                      <strong className="text-foreground">
                        {String(
                          detailAudit.appliedAttribution?.source ||
                            detailAudit.appliedAttribution?.utmSource ||
                            "—",
                        )}
                      </strong>
                    </p>
                    {detailAudit.rdFlowName && (
                      <p className="text-[11px] text-muted-foreground">
                        Fluxo RD: {detailAudit.rdFlowName}
                      </p>
                    )}
                  </div>
                </div>

                {(detailAudit.waRawText || detailAudit.rulePhrase) && (
                  <div className="rounded-xl border border-border bg-card p-3 space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                      Mensagem inicial capturada no WhatsApp
                    </p>
                    <p className="text-xs text-foreground leading-relaxed">
                      {detailAudit.waRawText || detailAudit.rulePhrase}
                    </p>
                  </div>
                )}

                {detailAudit.reviewNote && (
                  <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                      Observação da Revisão
                    </p>
                    <p className="text-xs text-foreground">{detailAudit.reviewNote}</p>
                  </div>
                )}

                {/* Bloco técnico recolhível */}
                <div className="rounded-xl border border-border bg-muted/15 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowRawJson((prev) => !prev)}
                    className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-bold text-muted-foreground hover:text-foreground hover:bg-muted/30 transition cursor-pointer"
                  >
                    <span>Detalhes técnicos (sinais de match e snapshots antes/depois)</span>
                    {showRawJson ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showRawJson && (
                    <div className="p-3 border-t border-line space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="rounded-lg border border-border bg-card p-2.5 space-y-1">
                          <p className="text-[10px] font-bold uppercase text-muted-foreground">
                            Sinais de Match
                          </p>
                          <pre className="text-[10px] font-mono whitespace-pre-wrap break-all text-foreground">
                            {JSON.stringify(detailAudit.matchSignals || {}, null, 2)}
                          </pre>
                        </div>
                        <div className="rounded-lg border border-border bg-card p-2.5 space-y-1">
                          <p className="text-[10px] font-bold uppercase text-muted-foreground">
                            Atribuição Aplicada
                          </p>
                          <pre className="text-[10px] font-mono whitespace-pre-wrap break-all text-foreground">
                            {JSON.stringify(detailAudit.appliedAttribution || {}, null, 2)}
                          </pre>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="rounded-lg border border-border bg-card p-2.5 space-y-1">
                          <p className="text-[10px] font-bold uppercase text-muted-foreground">
                            Antes
                          </p>
                          <pre className="text-[10px] font-mono whitespace-pre-wrap break-all text-muted-foreground">
                            {JSON.stringify(detailAudit.beforeSnapshot || {}, null, 2)}
                          </pre>
                        </div>
                        <div className="rounded-lg border border-border bg-card p-2.5 space-y-1">
                          <p className="text-[10px] font-bold uppercase text-muted-foreground">
                            Depois
                          </p>
                          <pre className="text-[10px] font-mono whitespace-pre-wrap break-all text-foreground">
                            {JSON.stringify(detailAudit.afterSnapshot || {}, null, 2)}
                          </pre>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <DialogFooter className="gap-2">
                {detailAudit.status === "pending_review" && canManage && (
                  <>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleDetailResolve("approve")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Aprovar e Unificar</span>
                    </button>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleDetailResolve("apply_phrase_only")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <span>Só Frase</span>
                    </button>
                    <button
                      type="button"
                      disabled={resolvingDetail}
                      onClick={() => void handleDetailResolve("reject")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <span>Descartar</span>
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
