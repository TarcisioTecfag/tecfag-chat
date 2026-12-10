import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  ExternalLink,
  GitMerge,
  Info,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  Package,
  Phone,
  RefreshCw,
  Sparkles,
  Tag,
  Unlock,
  User,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildDealRoutePath } from "@/lib/app-routes";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DealDetailModal } from "@/components/crm/DealDetailModal";
import {
  buildReadableUtmList,
  formatCurrencyBrl,
  formatDealStatusLabel,
  formatTimeDeltaBr,
} from "./reason-formatter";
import {
  CWR_LINE_OPTIONS,
  formatAttributionDirectionLabel,
  formatAttributionStatusMeta,
  formatConfidencePct,
  formatCwrLineBadgeClass,
  formatCwrStatusMeta,
  formatCwrTriggerLabel,
  formatDateTimeBr,
  type AttributionInspectResponseDto,
  type ClassificationInspectResponseDto,
  type InspectChecklistItemDto,
  type InspectDealSummaryDto,
  type InspectMessageItemDto,
} from "./types";

interface AuditInvestigationModalProps {
  open: boolean;
  type: "attribution" | "classification";
  auditId: string | null;
  canManage: boolean;
  aiPersonaName: string;
  onClose: () => void;
  onResolved: () => void;
}

function ChecklistBlock({ items }: { items: InspectChecklistItemDto[] }) {
  if (items.length === 0) return null;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {items.map((item, idx) => {
        const Icon =
          item.state === "ok"
            ? CheckCircle2
            : item.state === "warn"
              ? AlertTriangle
              : item.state === "miss"
                ? XCircle
                : Info;
        const iconClass =
          item.state === "ok"
            ? "text-primary"
            : item.state === "warn"
              ? "text-warning"
              : item.state === "miss"
                ? "text-destructive"
                : "text-muted-foreground";
        return (
          <div
            key={`${item.label}-${idx}`}
            className="rounded-xl border border-border bg-muted/20 px-3 py-2 flex items-start gap-2"
          >
            <Icon className={`h-3.5 w-3.5 shrink-0 mt-0.5 ${iconClass}`} />
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-foreground leading-tight">{item.label}</p>
              <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">{item.detail}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function DealSummaryCard({
  label,
  deal,
  emptyText,
  onOpenDeal,
}: {
  label: string;
  deal: InspectDealSummaryDto | null;
  emptyText: string;
  onOpenDeal: (dealId: string) => void;
}) {
  if (!deal) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-muted/15 p-3 space-y-1">
        <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
          {label}
        </p>
        <p className="text-[11px] text-muted-foreground">{emptyText}</p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card p-3 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {label}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${
                deal.isArchived
                  ? "bg-muted text-muted-foreground border-border"
                  : deal.status === "won"
                    ? "bg-primary/12 text-primary border-primary/25"
                    : "bg-foreground/8 text-foreground border-border"
              }`}
            >
              {formatDealStatusLabel(deal.status, deal.isArchived)}
            </span>
          </div>
          <p className="text-xs font-extrabold text-foreground truncate mt-0.5">{deal.title}</p>
        </div>

        <SystemTooltip content="Abrir a ficha completa deste card do CRM sem sair da Auditoria MKT">
          <AppNavLink
            href={buildDealRoutePath(deal.id, { from: "crm" })}
            onNavigate={() => onOpenDeal(deal.id)}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-border bg-muted/30 hover:bg-muted text-[11px] font-bold text-foreground transition cursor-pointer shrink-0"
          >
            <span>Abrir Card</span>
            <ExternalLink className="h-3 w-3 text-primary" />
          </AppNavLink>
        </SystemTooltip>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <p className="text-muted-foreground truncate">
          Funil:{" "}
          <strong className="text-foreground">
            {deal.pipelineName || "—"}
            {deal.stageName ? ` · ${deal.stageName}` : ""}
          </strong>
        </p>
        <p className="text-muted-foreground truncate">
          Responsável:{" "}
          <strong className="text-foreground">{deal.operatorName || "Sem dono"}</strong>
        </p>
        <p className="text-muted-foreground truncate">
          Valor:{" "}
          <strong className="text-foreground tabular-nums">{formatCurrencyBrl(deal.value)}</strong>
        </p>
        <p className="text-muted-foreground truncate">
          Criado em: <strong className="text-foreground">{formatDateTimeBr(deal.createdAt)}</strong>
        </p>
      </div>

      {(deal.source || deal.campaign) && (
        <div className="pt-1.5 border-t border-line flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
          {deal.campaign && (
            <span>
              Campanha: <strong className="text-foreground">{deal.campaign}</strong>
            </span>
          )}
          {deal.source && (
            <span>
              Fonte: <strong className="text-foreground">{deal.source}</strong>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function ChatTranscriptPanel({
  messages,
  emptyLabel,
}: {
  messages: InspectMessageItemDto[];
  emptyLabel: string;
}) {
  const [showInternalNotes, setShowInternalNotes] = useState(false);

  const visibleMessages = useMemo(() => {
    if (showInternalNotes) return messages;
    return messages.filter((m) => !m.isInternalNote);
  }, [messages, showInternalNotes]);

  const internalNotesCount = useMemo(
    () => messages.filter((m) => m.isInternalNote).length,
    [messages],
  );

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden flex flex-col">
      <div className="px-3 py-2 border-b border-line bg-muted/20 flex items-center justify-between gap-2">
        <span className="text-[11px] font-extrabold text-foreground inline-flex items-center gap-1.5">
          <MessageSquare className="h-3.5 w-3.5 text-primary" />
          Conversa do Cliente ({visibleMessages.length})
        </span>
        {internalNotesCount > 0 && (
          <SystemTooltip content="Exibe também notas internas de triagem e movimentações registradas no chat">
            <label className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-muted-foreground cursor-pointer select-none">
              <Checkbox
                checked={showInternalNotes}
                onCheckedChange={(v) => setShowInternalNotes(v === true)}
              />
              <span>Notas internas ({internalNotesCount})</span>
            </label>
          </SystemTooltip>
        )}
      </div>

      <div className="p-3 space-y-2 max-h-[340px] overflow-y-auto scrollbar-none bg-background/40">
        {visibleMessages.length === 0 ? (
          <p className="text-[11px] text-muted-foreground text-center py-6">{emptyLabel}</p>
        ) : (
          visibleMessages.map((msg) => {
            const isClient = msg.senderType === "client";
            const isNote = msg.isInternalNote;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  isNote ? "items-stretch" : isClient ? "items-start" : "items-end"
                }`}
              >
                <div
                  className={`rounded-xl border px-3 py-2 text-[11px] max-w-[92%] space-y-1 ${
                    isNote
                      ? "bg-muted/35 border-border/80 text-muted-foreground max-w-full"
                      : msg.isCapturedPhrase
                        ? "bg-primary/10 border-primary/40 text-foreground"
                        : isClient
                          ? "bg-card border-border text-foreground"
                          : "bg-muted/50 border-border text-foreground"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                    <span className="font-bold text-foreground">
                      {isNote ? `Nota interna · ${msg.senderName}` : msg.senderName}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {msg.isCapturedPhrase && (
                        <span className="px-1.5 py-0.5 rounded bg-primary text-primary-foreground text-[9px] font-extrabold">
                          Frase capturada
                        </span>
                      )}
                      <span className="text-muted-foreground tabular-nums">
                        {formatDateTimeBr(msg.sentAt)}
                      </span>
                    </div>
                  </div>
                  <p className="whitespace-pre-wrap break-words leading-relaxed">{msg.content}</p>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export function AuditInvestigationModal({
  open,
  type,
  auditId,
  canManage,
  aiPersonaName,
  onClose,
  onResolved,
}: AuditInvestigationModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attrData, setAttrData] = useState<AttributionInspectResponseDto | null>(null);
  const [cwrData, setCwrData] = useState<ClassificationInspectResponseDto | null>(null);
  const [openDealModalId, setOpenDealModalId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  // Estados de resolução (Atribuição — Gustavo)
  const [decisionMode, setDecisionMode] = useState<"rd_match" | "phrase_campaign">("rd_match");
  const [selectedRdId, setSelectedRdId] = useState<string>("");
  const [selectedCampaign, setSelectedCampaign] = useState<string>("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Estados de resolução / ações (CWR — Letícia)
  const [cwrLine, setCwrLine] = useState("");
  const [cwrMachine, setCwrMachine] = useState("");
  const [cwrLockAfter, setCwrLockAfter] = useState(false);

  const loadInspect = useCallback(async () => {
    if (!open || !auditId) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ type, id: auditId });
      const res = await fetch(`/api/gestao/marketing-audit/inspect?${params.toString()}`, {
        credentials: "include",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || "Não foi possível carregar os detalhes deste caso.");
      }

      if (type === "attribution") {
        const payload = json as AttributionInspectResponseDto;
        setAttrData(payload);
        setCwrData(null);

        const defaultCand = payload.candidates[0]?.rdCaptureId || payload.audit.rdCaptureId || "";
        setSelectedRdId(defaultCand);
        setSelectedCampaign(payload.rule?.primaryCampaign || "");
        setDecisionMode(defaultCand ? "rd_match" : "phrase_campaign");
        setNote("");
      } else {
        const payload = json as ClassificationInspectResponseDto;
        setCwrData(payload);
        setAttrData(null);
        setCwrLine(payload.audit.newLine || payload.deal?.currentLine || "");
        setCwrMachine(payload.audit.newMachine || payload.deal?.currentMachine || "");
        setCwrLockAfter(false);
        setNote("");
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Erro ao carregar painel de investigação.",
      );
    } finally {
      setLoading(false);
    }
  }, [open, auditId, type]);

  useEffect(() => {
    if (open && auditId) {
      void loadInspect();
    } else {
      setAttrData(null);
      setCwrData(null);
      setOpenDealModalId(null);
      setError(null);
    }
  }, [open, auditId, loadInspect]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !openDealModalId) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, openDealModalId, onClose]);

  const handleCopyAuditId = async () => {
    if (!auditId) return;
    try {
      await navigator.clipboard.writeText(auditId);
      setCopiedId(true);
      toast.success("ID do registro copiado para suporte.");
      setTimeout(() => setCopiedId(false), 1800);
    } catch {
      toast.error("Não foi possível copiar o ID.");
    }
  };

  const handleResolveAttribution = async (action: "approve" | "apply_phrase_only" | "reject") => {
    if (!attrData || !canManage) return;
    if (action === "approve" && !selectedRdId) {
      toast.error("Selecione um lead do RD Marketing na lista antes de unificar.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/attribution", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          auditId: attrData.audit.id,
          action,
          ...(action === "approve" ? { selectedRdCaptureId: selectedRdId } : {}),
          ...(action === "apply_phrase_only" && selectedCampaign ? { selectedCampaign } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Não foi possível salvar esta decisão.");
        return;
      }
      toast.success(
        action === "approve"
          ? "Unificação concluída e atribuição aplicada!"
          : action === "apply_phrase_only"
            ? `Campanha "${selectedCampaign || attrData.rule?.primaryCampaign || "da frase"}" aplicada!`
            : "Alerta descartado.",
      );
      onResolved();
      onClose();
    } catch {
      toast.error("Erro de conexão ao salvar decisão.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolveCwr = async (decision: "approve" | "reject") => {
    if (!cwrData || !canManage) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "resolve",
          auditId: cwrData.audit.id,
          decision,
          ...(decision === "approve" && cwrLine ? { overrideLine: cwrLine } : {}),
          ...(decision === "approve"
            ? { overrideMachine: cwrMachine.trim() || null, lockAfter: cwrLockAfter }
            : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Não foi possível salvar a decisão CWR.");
        return;
      }
      toast.success(
        decision === "approve"
          ? "Classificação aplicada no card do CRM!"
          : "Sugestão rejeitada — valores atuais mantidos.",
      );
      onResolved();
      onClose();
    } catch {
      toast.error("Erro de conexão ao resolver classificação.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleCwrLock = async () => {
    if (!cwrData?.deal || !canManage) return;
    const nextLocked = !cwrData.deal.manualLocked;
    setSubmitting(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "lock",
          dealId: cwrData.deal.id,
          locked: nextLocked,
          reason: nextLocked
            ? "Travado manualmente no painel de investigação MKT"
            : "Destravado manualmente no painel de investigação MKT",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Erro ao alterar trava manual.");
        return;
      }
      toast.success(
        nextLocked
          ? "Classificação travada neste card."
          : "Classificação destravada — gatilhos liberados.",
      );
      await loadInspect();
      onResolved();
    } catch {
      toast.error("Erro de conexão ao atualizar trava.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReevalCwr = async () => {
    if (!cwrData?.deal || !canManage) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/gestao/marketing-audit/classification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "reeval",
          dealId: cwrData.deal.id,
          force: false,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Não foi possível reavaliar este card.");
        return;
      }
      toast.success("Reavaliação concluída!");
      await loadInspect();
      onResolved();
    } catch {
      toast.error("Erro de conexão ao reavaliar.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!open || !auditId) return null;

  const attrCampaignOptions = attrData?.rule
    ? Array.from(
        new Set(
          [attrData.rule.primaryCampaign, attrData.rule.secondaryCampaign].filter(
            (c): c is string => Boolean(c && c.trim()),
          ),
        ),
      )
    : [];

  const readableUtms = attrData ? buildReadableUtmList(attrData.rdContext.appliedAttribution) : [];

  return (
    <>
      <div
        className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-5 ui-modal-backdrop"
        onClick={(e) => {
          if (e.target === e.currentTarget && !openDealModalId) onClose();
        }}
      >
        <div className="w-full max-w-6xl max-h-[92vh] rounded-2xl border border-border bg-card shadow-card flex flex-col overflow-hidden ui-modal-panel">
          {/* Topo do Inspetor */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-line bg-muted/20 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-8 w-8 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
                {type === "attribution" ? (
                  <GitMerge className="h-4 w-4" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-extrabold text-foreground truncate">
                    {type === "attribution"
                      ? attrData?.whatsappContext.contact?.name ||
                        attrData?.whatsappContext.capture?.pushName ||
                        "Análise de Origem & Duplicidade"
                      : cwrData?.deal?.title || "Análise de Classificação Semi × Personnalité"}
                  </h3>
                  {attrData && (
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                        formatAttributionStatusMeta(attrData.audit.status).className
                      }`}
                    >
                      {formatAttributionStatusMeta(attrData.audit.status).label}
                    </span>
                  )}
                  {cwrData && (
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                        formatCwrStatusMeta(cwrData.audit.status).className
                      }`}
                    >
                      {formatCwrStatusMeta(cwrData.audit.status).label}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground truncate">
                  {attrData
                    ? `${formatAttributionDirectionLabel(attrData.audit.direction)} · ${formatDateTimeBr(attrData.audit.createdAt)}${attrData.audit.confidenceScore !== null ? ` · Confiança ${formatConfidencePct(attrData.audit.confidenceScore)}` : ""}`
                    : cwrData
                      ? `${formatCwrTriggerLabel(cwrData.audit.triggerType)} · ${formatDateTimeBr(cwrData.audit.createdAt)}${cwrData.audit.confidence !== null ? ` · Confiança ${formatConfidencePct(cwrData.audit.confidence)}` : ""}`
                      : "Carregando conversa, cards e justificativa..."}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <SystemTooltip content="Copiar identificador interno deste registro para suporte técnico">
                <button
                  type="button"
                  onClick={() => void handleCopyAuditId()}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-lg border border-border bg-card hover:bg-muted text-[10px] font-semibold text-muted-foreground hover:text-foreground transition cursor-pointer"
                >
                  {copiedId ? (
                    <Check className="h-3 w-3 text-primary" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span className="hidden sm:inline">Copiar ID</span>
                </button>
              </SystemTooltip>

              <SystemTooltip content="Recarregar dados atualizados deste caso">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadInspect()}
                  className="p-1.5 rounded-lg border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>
              </SystemTooltip>

              <SystemTooltip content="Fechar análise (Esc)">
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1.5 rounded-lg border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </SystemTooltip>
            </div>
          </div>

          {/* Corpo rolável */}
          <div className="flex-1 min-h-0 overflow-y-auto scrollbar-none p-4 sm:p-5 space-y-4">
            {loading && !attrData && !cwrData ? (
              <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-muted-foreground">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
                <p className="text-xs font-semibold">
                  Carregando conversa, cards do CRM e justificativa...
                </p>
              </div>
            ) : error ? (
              <div className="py-12 flex flex-col items-center justify-center gap-3 text-center">
                <AlertTriangle className="h-6 w-6 text-destructive" />
                <p className="text-xs font-bold text-foreground">{error}</p>
                <button
                  type="button"
                  onClick={() => void loadInspect()}
                  className="h-8 px-3.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold cursor-pointer"
                >
                  Tentar novamente
                </button>
              </div>
            ) : attrData ? (
              /* ══════════════════════════════════════════════════════════════════
                 MODO 1: CAMPANHAS & DUPLICIDADES (GUSTAVO — RD × WHATSAPP)
              ══════════════════════════════════════════════════════════════════ */
              <>
                {/* Bloco de Justificativa Clara */}
                <div className="rounded-2xl border border-border bg-muted/20 p-4 space-y-3">
                  <div className="space-y-1">
                    <p className="text-xs font-extrabold text-foreground">
                      {attrData.explanation.headline}
                    </p>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      {attrData.explanation.summary}
                    </p>
                    {attrData.audit.status === "pending_review" && (
                      <p className="text-[11px] text-foreground font-medium pt-0.5">
                        <strong className="text-primary">O que fazer:</strong>{" "}
                        {attrData.explanation.nextStepHint}
                      </p>
                    )}
                  </div>
                  <ChecklistBlock items={attrData.explanation.checklist} />
                </div>

                {/* Comparativo Lado a Lado: WhatsApp × RD Marketing */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                  {/* COLUNA ESQUERDA: WhatsApp + Card Atual + Conversa */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-[11px] font-extrabold uppercase tracking-wide text-muted-foreground">
                        1. Quem chamou no WhatsApp
                      </h4>
                      {attrData.whatsappContext.capture?.messageOccurredAt && (
                        <span className="text-[10px] text-muted-foreground inline-flex items-center gap-1 tabular-nums">
                          <Clock className="h-3 w-3" />
                          {formatDateTimeBr(attrData.whatsappContext.capture.messageOccurredAt)}
                        </span>
                      )}
                    </div>

                    {/* Dados do contato WhatsApp */}
                    {attrData.whatsappContext.contact && (
                      <div className="rounded-xl border border-border bg-card p-3 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-foreground inline-flex items-center gap-1.5 truncate">
                            <User className="h-3.5 w-3.5 text-primary shrink-0" />
                            <span className="truncate">
                              {attrData.whatsappContext.contact.name}
                            </span>
                          </span>
                          {attrData.whatsappContext.capture?.ddd && (
                            <span className="px-1.5 py-0.5 rounded bg-muted border border-border text-[10px] font-bold text-foreground shrink-0">
                              DDD {attrData.whatsappContext.capture.ddd}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                          {attrData.whatsappContext.contact.phone && (
                            <span className="inline-flex items-center gap-1 font-mono text-foreground">
                              <Phone className="h-3 w-3 text-muted-foreground" />
                              {attrData.whatsappContext.contact.phone}
                            </span>
                          )}
                          {attrData.whatsappContext.contact.email && (
                            <span className="inline-flex items-center gap-1">
                              <Mail className="h-3 w-3 text-muted-foreground" />
                              {attrData.whatsappContext.contact.email}
                            </span>
                          )}
                        </div>
                        {attrData.whatsappContext.contact.secondaryPhones.length > 0 && (
                          <div className="pt-1.5 border-t border-line flex flex-wrap items-center gap-1.5 text-[10px]">
                            <span className="text-muted-foreground font-semibold">
                              Telefones preservados:
                            </span>
                            {attrData.whatsappContext.contact.secondaryPhones.map((sp, i) => (
                              <span
                                key={`${sp.phone}-${i}`}
                                className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-foreground"
                              >
                                {sp.phone}
                                {sp.label ? ` (${sp.label})` : ""}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Card WhatsApp */}
                    <DealSummaryCard
                      label="Card Principal (WhatsApp / CRM)"
                      deal={attrData.whatsappContext.deal}
                      emptyText="Ainda não há negociação criada ou vinculada a esta conversa."
                      onOpenDeal={(id) => setOpenDealModalId(id)}
                    />

                    {/* Conversa real */}
                    <ChatTranscriptPanel
                      messages={attrData.whatsappContext.messages}
                      emptyLabel="Nenhuma mensagem encontrada para esta conversa."
                    />
                  </div>

                  {/* COLUNA DIREITA: RD Marketing / Candidatos ±2h / Escolha de Campanha */}
                  <div className="space-y-3">
                    <h4 className="text-[11px] font-extrabold uppercase tracking-wide text-muted-foreground">
                      2. Origem no RD Marketing &amp; Decisão
                    </h4>

                    {attrData.audit.status === "pending_review" && canManage ? (
                      <div className="space-y-3">
                        {/* Escolha do tipo de resolução */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <SystemTooltip content="Vincular a um formulário do RD Marketing para herdar UTMs completos e evitar duplicidade">
                            <button
                              type="button"
                              onClick={() => setDecisionMode("rd_match")}
                              className={`text-left rounded-xl border p-2.5 transition cursor-pointer ${
                                decisionMode === "rd_match"
                                  ? "border-primary bg-primary/10"
                                  : "border-border bg-card hover:bg-muted/30"
                              }`}
                            >
                              <p className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
                                <GitMerge className="h-3.5 w-3.5 text-primary" />
                                <span>Vincular a um lead do RD</span>
                              </p>
                              <p className="text-[10px] text-muted-foreground mt-0.5">
                                {attrData.candidates.length > 0
                                  ? `${attrData.candidates.length} lead(s) RD encontrados (±${attrData.windowConfig.nearbySearchHours}h)`
                                  : `Nenhum lead RD encontrado em ±${attrData.windowConfig.nearbySearchHours}h`}
                              </p>
                            </button>
                          </SystemTooltip>

                          <SystemTooltip content="Definir a campanha manualmente a partir das opções da frase do WhatsApp, sem mesclar com nenhum lead RD">
                            <button
                              type="button"
                              onClick={() => setDecisionMode("phrase_campaign")}
                              className={`text-left rounded-xl border p-2.5 transition cursor-pointer ${
                                decisionMode === "phrase_campaign"
                                  ? "border-primary bg-primary/10"
                                  : "border-border bg-card hover:bg-muted/30"
                              }`}
                            >
                              <p className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
                                <Tag className="h-3.5 w-3.5 text-primary" />
                                <span>Definir campanha da frase</span>
                              </p>
                              <p className="text-[10px] text-muted-foreground mt-0.5">
                                {attrCampaignOptions.length >= 2
                                  ? "Escolher entre as 2 campanhas possíveis"
                                  : "Aplicar campanha da regra sem unificar"}
                              </p>
                            </button>
                          </SystemTooltip>
                        </div>

                        {decisionMode === "rd_match" ? (
                          <div className="rounded-xl border border-border bg-card p-3 space-y-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-[11px] font-extrabold text-foreground">
                                Formulários RD compatíveis ou próximos (±
                                {attrData.windowConfig.nearbySearchHours}h)
                              </p>
                              <span className="text-[10px] text-muted-foreground">
                                Marque se for a mesma pessoa
                              </span>
                            </div>

                            {attrData.candidates.length === 0 ? (
                              <div className="py-6 px-3 text-center space-y-2 rounded-xl border border-dashed border-border bg-muted/15">
                                <p className="text-xs font-bold text-foreground">
                                  Nenhum formulário RD encontrado nesse horário ou DDD
                                </p>
                                <p className="text-[11px] text-muted-foreground">
                                  O cliente provavelmente clicou direto no botão de WhatsApp sem
                                  concluir o formulário. Troque para{" "}
                                  <strong className="text-foreground">
                                    &quot;Definir campanha da frase&quot;
                                  </strong>{" "}
                                  ao lado para escolher a campanha correta.
                                </p>
                              </div>
                            ) : (
                              <RadioGroup
                                value={selectedRdId}
                                onValueChange={setSelectedRdId}
                                className="space-y-2 max-h-[380px] overflow-y-auto scrollbar-none pr-0.5"
                              >
                                {attrData.candidates.map((cand) => {
                                  const rid = `inspect-rd-${cand.rdCaptureId}`;
                                  const checked = selectedRdId === cand.rdCaptureId;
                                  return (
                                    <label
                                      key={cand.rdCaptureId}
                                      htmlFor={rid}
                                      className={`block rounded-xl border p-3 transition cursor-pointer space-y-2 ${
                                        checked
                                          ? "border-primary bg-primary/8"
                                          : "border-border bg-muted/15 hover:bg-muted/35"
                                      }`}
                                    >
                                      <div className="flex items-start gap-2.5">
                                        <RadioGroupItem
                                          value={cand.rdCaptureId}
                                          id={rid}
                                          className="mt-0.5"
                                        />
                                        <div className="min-w-0 flex-1 space-y-1">
                                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                                            <p className="text-xs font-extrabold text-foreground truncate">
                                              {cand.leadName || "Lead sem nome"}
                                            </p>
                                            <div className="flex flex-wrap items-center gap-1">
                                              {cand.sameContact && (
                                                <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary border border-primary/25 text-[9px] font-bold">
                                                  Mesmo contato
                                                </span>
                                              )}
                                              {cand.withinStrictWindow ? (
                                                <span className="px-1.5 py-0.5 rounded bg-primary/12 text-primary border border-primary/25 text-[9px] font-bold">
                                                  Dentro dos 3 min
                                                </span>
                                              ) : (
                                                <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border text-[9px] font-bold">
                                                  {formatTimeDeltaBr(cand.deltaSeconds)}
                                                </span>
                                              )}
                                              {cand.sameDdd && (
                                                <span className="px-1.5 py-0.5 rounded bg-muted text-foreground border border-border text-[9px] font-bold">
                                                  DDD {cand.ddd}
                                                </span>
                                              )}
                                            </div>
                                          </div>

                                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                                            {cand.phone && (
                                              <span className="font-mono text-foreground">
                                                {cand.phone}
                                              </span>
                                            )}
                                            {cand.email && <span>{cand.email}</span>}
                                            {cand.nameSimilarity !== null && (
                                              <span className="tabular-nums">
                                                Nome: {Math.round(cand.nameSimilarity * 100)}%
                                              </span>
                                            )}
                                          </div>

                                          <p className="text-[11px] text-foreground font-semibold">
                                            {cand.campaign || cand.flowName || "Fluxo RD"}
                                            {cand.source ? (
                                              <span className="text-muted-foreground font-normal">
                                                {" "}
                                                · Fonte: {cand.source}
                                              </span>
                                            ) : null}
                                          </p>

                                          {cand.utmCampaign && (
                                            <p className="text-[10px] text-muted-foreground truncate">
                                              Anúncio: {cand.utmCampaign}
                                              {cand.utmContent ? ` (${cand.utmContent})` : ""}
                                            </p>
                                          )}

                                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                            <span className="text-[10px] text-muted-foreground tabular-nums">
                                              Conversão:{" "}
                                              {formatDateTimeBr(cand.conversionOccurredAt)}
                                            </span>
                                            {cand.deal && (
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.preventDefault();
                                                  e.stopPropagation();
                                                  setOpenDealModalId(cand.deal!.id);
                                                }}
                                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-border bg-card hover:bg-muted text-[10px] font-bold text-foreground cursor-pointer"
                                              >
                                                <span>Ver Card RD ({cand.deal.title})</span>
                                                <ExternalLink className="h-2.5 w-2.5 text-primary" />
                                              </button>
                                            )}
                                          </div>
                                        </div>
                                      </div>
                                    </label>
                                  );
                                })}
                              </RadioGroup>
                            )}
                          </div>
                        ) : (
                          <div className="rounded-xl border border-border bg-card p-3.5 space-y-3">
                            <div>
                              <p className="text-xs font-extrabold text-foreground">
                                Qual campanha deve ser aplicada neste contato/card?
                              </p>
                              <p className="text-[11px] text-muted-foreground mt-0.5">
                                Use a conversa à esquerda como referência. Nenhuma mesclagem de
                                contatos será feita nesta opção.
                              </p>
                            </div>

                            <RadioGroup
                              value={selectedCampaign}
                              onValueChange={setSelectedCampaign}
                              className="space-y-2"
                            >
                              {attrCampaignOptions.map((camp, idx) => {
                                const cid = `camp-opt-${idx}`;
                                const checked = selectedCampaign === camp;
                                return (
                                  <label
                                    key={camp}
                                    htmlFor={cid}
                                    className={`flex items-center gap-2.5 rounded-xl border p-3 transition cursor-pointer ${
                                      checked
                                        ? "border-primary bg-primary/10"
                                        : "border-border bg-muted/20 hover:bg-muted/40"
                                    }`}
                                  >
                                    <RadioGroupItem value={camp} id={cid} />
                                    <div className="min-w-0">
                                      <p className="text-xs font-bold text-foreground">{camp}</p>
                                      <p className="text-[10px] text-muted-foreground">
                                        {idx === 0
                                          ? "Campanha principal configurada nesta frase"
                                          : "Campanha alternativa configurada nesta frase"}
                                      </p>
                                    </div>
                                  </label>
                                );
                              })}
                            </RadioGroup>
                          </div>
                        )}
                      </div>
                    ) : (
                      /* Visualização já concluída / histórico */
                      <div className="space-y-3">
                        {/* Dados da captura RD se houver */}
                        {attrData.rdContext.capture && (
                          <div className="rounded-xl border border-border bg-card p-3 space-y-2 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                                Lead recebido no RD Marketing
                              </span>
                              <span className="text-[10px] text-muted-foreground tabular-nums">
                                {formatDateTimeBr(attrData.rdContext.capture.conversionOccurredAt)}
                              </span>
                            </div>
                            <p className="font-extrabold text-foreground">
                              {attrData.rdContext.capture.leadName || "Lead RD"}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                              {attrData.rdContext.capture.phone && (
                                <span className="font-mono text-foreground inline-flex items-center gap-1">
                                  <Phone className="h-3 w-3 text-muted-foreground" />
                                  {attrData.rdContext.capture.phone}
                                </span>
                              )}
                              {attrData.rdContext.capture.email && (
                                <span className="inline-flex items-center gap-1">
                                  <Mail className="h-3 w-3 text-muted-foreground" />
                                  {attrData.rdContext.capture.email}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 pt-1 text-[10px] text-muted-foreground">
                              {attrData.rdContext.capture.flowName && (
                                <span className="px-2 py-0.5 rounded bg-muted border border-border text-foreground font-semibold">
                                  Fluxo: {attrData.rdContext.capture.flowName}
                                </span>
                              )}
                              {attrData.rdContext.capture.deltaSeconds !== null && (
                                <span className="px-2 py-0.5 rounded bg-muted border border-border text-foreground font-semibold">
                                  {formatTimeDeltaBr(attrData.rdContext.capture.deltaSeconds)}
                                </span>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Card RD / Duplicado (se distinto do principal) */}
                        {attrData.rdContext.deal &&
                          attrData.rdContext.deal.id !== attrData.whatsappContext.deal?.id && (
                            <DealSummaryCard
                              label={
                                attrData.rdContext.deal.isArchived
                                  ? "Card Duplicado (Arquivado na Lixeira)"
                                  : "Card Criado pelo RD Marketing"
                              }
                              deal={attrData.rdContext.deal}
                              emptyText=""
                              onOpenDeal={(id) => setOpenDealModalId(id)}
                            />
                          )}

                        {/* Quadro legível de Origem, Campanha e UTMs (ZERO JSON) */}
                        <div className="rounded-xl border border-border bg-card overflow-hidden">
                          <div className="px-3 py-2 border-b border-line bg-muted/20">
                            <p className="text-[11px] font-extrabold text-foreground">
                              Origem, Campanha &amp; Rastreamento Aplicados
                            </p>
                          </div>
                          {readableUtms.length === 0 ? (
                            <p className="p-3 text-[11px] text-muted-foreground">
                              Nenhuma atribuição aplicada neste registro.
                            </p>
                          ) : (
                            <div className="divide-y divide-line text-[11px]">
                              {readableUtms.map((row) => (
                                <div
                                  key={row.label}
                                  className="px-3 py-2 flex items-start justify-between gap-3"
                                >
                                  <span className="text-muted-foreground font-semibold shrink-0">
                                    {row.label}
                                  </span>
                                  {row.isUrl ? (
                                    <a
                                      href={row.value}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-primary hover:underline font-semibold text-right break-all"
                                    >
                                      {row.value}
                                    </a>
                                  ) : (
                                    <span className="text-foreground font-bold text-right break-words">
                                      {row.value}
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {attrData.audit.reviewNote && (
                          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-0.5 text-[11px]">
                            <p className="text-[10px] font-bold uppercase text-muted-foreground">
                              Observação registrada
                              {attrData.audit.reviewedByName
                                ? ` · ${attrData.audit.reviewedByName}`
                                : ""}
                            </p>
                            <p className="text-foreground">{attrData.audit.reviewNote}</p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : cwrData ? (
              /* ══════════════════════════════════════════════════════════════════
                 MODO 2: SEMI × PERSONNALITÉ (LETÍCIA — FUNIL CWR)
              ══════════════════════════════════════════════════════════════════ */
              <>
                {/* Bloco de Justificativa + Antes -> Depois */}
                <div className="rounded-2xl border border-border bg-muted/20 p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 flex-1 min-w-[240px]">
                      <p className="text-xs font-extrabold text-foreground">
                        {cwrData.explanation.headline}
                      </p>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        {cwrData.explanation.summary}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border bg-card text-[11px] font-bold text-foreground">
                        <Cpu
                          className={`h-3 w-3 ${
                            cwrData.audit.method === "vertex_ai"
                              ? "text-primary"
                              : "text-muted-foreground"
                          }`}
                        />
                        {cwrData.audit.method === "vertex_ai"
                          ? `Análise IA (${aiPersonaName})`
                          : "Catálogo (R$ 0)"}
                      </span>
                    </div>
                  </div>

                  {/* Comparativo visual Antes → Depois */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="rounded-xl border border-border bg-card p-3 space-y-1">
                      <p className="text-[10px] font-bold uppercase text-muted-foreground">
                        Como estava antes
                      </p>
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${formatCwrLineBadgeClass(cwrData.audit.previousLine)}`}
                        >
                          {cwrData.audit.previousLine || "Vazio"}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Máquina:{" "}
                        <strong className="text-foreground">
                          {cwrData.audit.previousMachine || "Vazio"}
                        </strong>
                      </p>
                    </div>

                    <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 space-y-1">
                      <p className="text-[10px] font-bold uppercase text-primary flex items-center gap-1">
                        <ArrowRight className="h-3 w-3" />
                        {cwrData.audit.status === "pending_review"
                          ? "Sugestão proposta"
                          : "Como ficou depois"}
                      </p>
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${formatCwrLineBadgeClass(cwrData.audit.newLine)}`}
                        >
                          {cwrData.audit.newLine || "Vazio"}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Máquina:{" "}
                        <strong className="text-foreground">
                          {cwrData.audit.newMachine || "Vazio"}
                        </strong>
                      </p>
                    </div>
                  </div>

                  <ChecklistBlock items={cwrData.explanation.checklist} />
                </div>

                {/* Lado a lado: Conversa do Cliente × Card CRM + Produtos */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                  <div className="space-y-2.5">
                    <h4 className="text-[11px] font-extrabold uppercase tracking-wide text-muted-foreground">
                      1. O que o cliente pediu na conversa
                    </h4>
                    <ChatTranscriptPanel
                      messages={cwrData.messages}
                      emptyLabel="Nenhuma conversa vinculada encontrada para este card."
                    />
                  </div>

                  <div className="space-y-3">
                    <h4 className="text-[11px] font-extrabold uppercase tracking-wide text-muted-foreground">
                      2. Card no CRM &amp; Produtos
                    </h4>

                    <DealSummaryCard
                      label="Negociação no Funil CWR"
                      deal={cwrData.deal}
                      emptyText="Negociação não encontrada."
                      onOpenDeal={(id) => setOpenDealModalId(id)}
                    />

                    {/* Produtos do card */}
                    <div className="rounded-xl border border-border bg-card overflow-hidden">
                      <div className="px-3 py-2 border-b border-line bg-muted/20 flex items-center justify-between">
                        <span className="text-[11px] font-extrabold text-foreground inline-flex items-center gap-1.5">
                          <Package className="h-3.5 w-3.5 text-primary" />
                          Produtos Vinculados ({cwrData.deal?.products.length ?? 0})
                        </span>
                      </div>
                      {!cwrData.deal || cwrData.deal.products.length === 0 ? (
                        <p className="p-3 text-[11px] text-muted-foreground">
                          Nenhum produto formal vinculado ainda neste card.
                        </p>
                      ) : (
                        <div className="divide-y divide-line text-[11px]">
                          {cwrData.deal.products.map((prod) => (
                            <div
                              key={prod.id}
                              className="px-3 py-2 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-foreground truncate">{prod.name}</p>
                                <p className="text-[10px] text-muted-foreground">
                                  Qtd: {prod.quantity} · Unit.: {formatCurrencyBrl(prod.unitPrice)}
                                </p>
                              </div>
                              <span className="font-bold text-foreground tabular-nums shrink-0">
                                {formatCurrencyBrl(prod.totalPrice)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Box de decisão se pendente */}
                    {cwrData.audit.status === "pending_review" && canManage && (
                      <div className="rounded-xl border border-warning/35 bg-muted/20 p-3 space-y-2.5">
                        <p className="text-xs font-extrabold text-foreground">
                          Confirmar ou ajustar classificação
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold uppercase text-muted-foreground">
                              SEMI - PERSONNALITÉ
                            </label>
                            <Select
                              value={cwrLine || "__none__"}
                              onValueChange={(v) => setCwrLine(v === "__none__" ? "" : v)}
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
                            <label className="text-[10px] font-bold uppercase text-muted-foreground">
                              MÁQUINA DE INTERESSE
                            </label>
                            <input
                              type="text"
                              value={cwrMachine}
                              onChange={(e) => setCwrMachine(e.target.value)}
                              className="w-full h-8 rounded-xl border border-border bg-card px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                            />
                          </div>
                        </div>

                        <label className="inline-flex items-center gap-2 text-[11px] text-foreground cursor-pointer select-none">
                          <Checkbox
                            checked={cwrLockAfter}
                            onCheckedChange={(v) => setCwrLockAfter(v === true)}
                          />
                          <span>Travar este card após aprovar (IA não altera mais)</span>
                        </label>
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : null}
          </div>

          {/* Rodapé de Ações */}
          <div className="px-4 sm:px-5 py-3 border-t border-line bg-muted/20 flex flex-wrap items-center justify-between gap-2 shrink-0">
            {attrData && attrData.audit.status === "pending_review" && canManage ? (
              <>
                <input
                  type="text"
                  value={note}
                  disabled={submitting}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Observação opcional desta decisão..."
                  className="flex-1 min-w-[200px] h-8 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
                <div className="flex flex-wrap items-center gap-2">
                  {decisionMode === "rd_match" ? (
                    <SystemTooltip
                      content={
                        selectedRdId
                          ? "Unifica os contatos/cards preservando telefones e e-mails e carimba a campanha/UTMs do RD"
                          : "Selecione primeiro um lead do RD na lista acima"
                      }
                    >
                      <button
                        type="button"
                        disabled={submitting || !selectedRdId}
                        onClick={() => void handleResolveAttribution("approve")}
                        className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                      >
                        {submitting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        <span>Aprovar e Unificar com Lead RD</span>
                      </button>
                    </SystemTooltip>
                  ) : (
                    <SystemTooltip content="Aplica apenas a campanha selecionada acima no contato e no card, sem mesclar contatos">
                      <button
                        type="button"
                        disabled={submitting || !selectedCampaign}
                        onClick={() => void handleResolveAttribution("apply_phrase_only")}
                        className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                      >
                        {submitting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Tag className="h-3.5 w-3.5" />
                        )}
                        <span>Aplicar Campanha Escolhida</span>
                      </button>
                    </SystemTooltip>
                  )}

                  <SystemTooltip content="Encerrar este alerta sem alterar o contato nem o card">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleResolveAttribution("reject")}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive text-xs font-bold transition cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>Descartar</span>
                    </button>
                  </SystemTooltip>
                </div>
              </>
            ) : cwrData && cwrData.audit.status === "pending_review" && canManage ? (
              <>
                <input
                  type="text"
                  value={note}
                  disabled={submitting}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Observação opcional da revisão..."
                  className="flex-1 min-w-[200px] h-8 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleResolveCwr("approve")}
                    className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    {submitting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    <span>Aprovar e Aplicar no Card</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleResolveCwr("reject")}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:border-destructive/40 hover:bg-destructive/10 text-muted-foreground hover:text-destructive text-xs font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    <span>Rejeitar</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {cwrData?.deal && canManage && (
                    <>
                      <SystemTooltip
                        content={
                          cwrData.deal.manualLocked
                            ? "Destravar para permitir reavaliações automáticas"
                            : "Travar para impedir que a IA altere a classificação deste card"
                        }
                      >
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleToggleCwrLock()}
                          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                        >
                          {cwrData.deal.manualLocked ? (
                            <Unlock className="h-3.5 w-3.5 text-warning" />
                          ) : (
                            <Lock className="h-3.5 w-3.5 text-muted-foreground" />
                          )}
                          <span>
                            {cwrData.deal.manualLocked ? "Destravar Card" : "Travar Classificação"}
                          </span>
                        </button>
                      </SystemTooltip>

                      <SystemTooltip content="Rodar nova análise de classificação neste card agora">
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleReevalCwr()}
                          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold transition cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${submitting ? "animate-spin" : ""}`}
                          />
                          <span>Reavaliar Agora</span>
                        </button>
                      </SystemTooltip>
                    </>
                  )}
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  className="h-8 px-4 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground cursor-pointer ml-auto"
                >
                  Fechar
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Modal oficial de ficha do Card CRM sobreposto (sem sair da Auditoria MKT) */}
      {openDealModalId && (
        <div className="fixed inset-0 z-[95] bg-background overflow-hidden">
          <DealDetailModal
            dealId={openDealModalId}
            isOpen={Boolean(openDealModalId)}
            onClose={() => setOpenDealModalId(null)}
            onDealUpdated={() => void loadInspect()}
            onOpenDeal={(nextId) => setOpenDealModalId(nextId)}
            backLabel="Voltar para Análise MKT"
          />
        </div>
      )}
    </>
  );
}
