/**
 * OneOnOneDeckModal.tsx
 * ─────────────────────────────────────────────────────────────────────────────
 * Modal executivo de pré-revisão rápida e download do PDF 16:9 de Apresentação
 * Mensal da Equipe e Feedback Individual One-on-One.
 *
 * - Suporta 2 modos: Deck Completo da Equipe (11–16+ slides) e PDF Individual 1:1 (privado).
 * - Permite editar inline Ponto Forte, Ponto de Atenção, Foco e Prioridades do Próximo Ciclo
 *   antes de baixar, ou clicar direto em "Baixar PDF 16:9" em 1 clique.
 * - 100% componentes customizados do Design System (zero controles nativos).
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Award,
  Check,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  User,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SystemTooltip } from "@/components/ui/tooltip";
import { buildRecentMonthOptions } from "@/lib/gestao-period";
import { useEnhancedAvatarSrc } from "@/lib/avatar-image";
import { cn } from "@/lib/utils";
import type {
  DeckMode,
  OneOnOneDeckOverrides,
  OneOnOneDeckPayload,
} from "@/lib/one-on-one-deck-builder";

interface AvailableOp {
  id: string;
  name: string;
  sectorName: string | null;
  avatar?: string | null;
}

function getInitials(name: string): string {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "OP";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function DeckOperatorAvatar({
  name,
  avatar,
  size = "md",
  highlight = false,
}: {
  name: string;
  avatar?: string | null;
  size?: "xs" | "md" | "lg";
  highlight?: boolean;
}) {
  const resolved = useEnhancedAvatarSrc(avatar);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [avatar]);

  const sizeCls =
    size === "lg"
      ? "h-16 w-16 text-lg"
      : size === "md"
        ? "h-10 w-10 text-xs"
        : "h-5 w-5 text-[9px]";

  if (resolved && !imgError) {
    return (
      <img
        src={resolved}
        alt={name}
        decoding="async"
        onError={() => setImgError(true)}
        className={cn(
          sizeCls,
          "rounded-full object-cover shrink-0 border",
          highlight ? "border-primary/50 ring-2 ring-primary/15" : "border-border",
        )}
      />
    );
  }

  return (
    <div
      className={cn(
        sizeCls,
        "rounded-full shrink-0 flex items-center justify-center font-extrabold border",
        highlight
          ? "bg-primary/15 text-primary border-primary/40 ring-2 ring-primary/15"
          : "bg-muted text-muted-foreground border-border",
      )}
    >
      {getInitials(name)}
    </div>
  );
}

function formatSec(s: number | null | undefined): string {
  if (!s || s <= 0) return "–";
  const r = Math.round(s);
  if (r < 60) return `${r}s`;
  const m = Math.floor(r / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm > 0 ? `${h}h${String(rm).padStart(2, "0")}` : `${h}h`;
}

export function OneOnOneDeckModal({
  open,
  onOpenChange,
  tenant,
  scopeQueryString,
  defaultPeriod,
  initialOperatorId = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenant: string;
  scopeQueryString: string;
  defaultPeriod: string;
  initialOperatorId?: string | null;
}) {
  const recentMonths = useMemo(() => buildRecentMonthOptions(12), []);

  const [mode, setMode] = useState<DeckMode>(initialOperatorId ? "individual" : "team");
  const [period, setPeriod] = useState<string>(defaultPeriod || recentMonths[0]?.value || "month");
  const [targetOperatorId, setTargetOperatorId] = useState<string>(initialOperatorId || "");
  const [availableOperators, setAvailableOperators] = useState<AvailableOp[]>([]);

  const [deck, setDeck] = useState<OneOnOneDeckPayload | null>(null);
  const [overrides, setOverrides] = useState<OneOnOneDeckOverrides>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode(initialOperatorId ? "individual" : "team");
    setTargetOperatorId(initialOperatorId || "");
    setPeriod(
      defaultPeriod && defaultPeriod !== "all" ? defaultPeriod : recentMonths[0]?.value || "month",
    );
  }, [open, initialOperatorId, defaultPeriod, recentMonths]);

  const loadDeck = useCallback(
    async (forceRefresh = false) => {
      if (!open) return;
      setLoading(true);
      setLoadError(null);
      try {
        const params = new URLSearchParams(scopeQueryString);
        params.set("tenantId", tenant);
        params.set("mode", mode);
        params.set("period", period);
        if (mode === "individual" && targetOperatorId) {
          params.set("targetOperatorId", targetOperatorId);
        }
        if (forceRefresh) params.set("refresh", "1");

        const res = await fetch(`/api/gestao/one-on-one-deck?${params.toString()}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "Erro ao carregar prévia");
        setDeck(data.deck);
        setOverrides(data.overrides || {});
        setAvailableOperators(data.availableOperators || []);
        if (mode === "individual" && !targetOperatorId && data.deck?.targetOperatorId) {
          setTargetOperatorId(data.deck.targetOperatorId);
        }
        setDirty(false);
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : "Não foi possível carregar a prévia da apresentação.";
        setLoadError(msg);
        toast.error(msg);
      } finally {
        setLoading(false);
      }
    },
    [open, scopeQueryString, tenant, mode, period, targetOperatorId],
  );

  useEffect(() => {
    if (open) {
      void loadDeck(false);
    }
  }, [open, loadDeck]);

  const updateOperatorField = (
    operatorId: string,
    field: "strengths" | "attention" | "focus",
    value: string,
  ) => {
    setDirty(true);
    setOverrides((prev) => ({
      ...prev,
      operators: {
        ...(prev.operators || {}),
        [operatorId]: {
          ...(prev.operators?.[operatorId] || {}),
          [field]: value,
        },
      },
    }));
    setDeck((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        operators: prev.operators.map((op) =>
          op.operatorId === operatorId ? { ...op, [field]: value } : op,
        ),
      };
    });
  };

  const handleSaveOverrides = async () => {
    if (!deck || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/gestao/one-on-one-deck", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_overrides",
          deckId: deck.deckId,
          overrides,
        }),
      });
      if (!res.ok) throw new Error("Falha ao salvar rascunho.");
      setDirty(false);
      toast.success("Edições salvas para esta apresentação.");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erro ao salvar edições.");
    } finally {
      setSaving(false);
    }
  };

  const handleRegenerateAi = async () => {
    if (regenerating) return;
    setRegenerating(true);
    try {
      const params = new URLSearchParams(scopeQueryString);
      params.set("tenantId", tenant);
      const res = await fetch(`/api/gestao/one-on-one-deck?${params.toString()}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "regenerate_ai",
          mode,
          period,
          targetOperatorId: mode === "individual" ? targetOperatorId || null : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Erro ao regerar textos via IA");
      setDeck(data.deck);
      setOverrides(data.overrides || {});
      setDirty(false);
      toast.success("Síntese executiva regerada com Vertex AI.");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Falha ao regerar com IA.");
    } finally {
      setRegenerating(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const params = new URLSearchParams(scopeQueryString);
      params.set("tenantId", tenant);
      const res = await fetch(`/api/gestao/one-on-one-deck/export?${params.toString()}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          period,
          targetOperatorId: mode === "individual" ? targetOperatorId || null : null,
          overrides,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || "Erro ao gerar PDF");
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") || "";
      const fileMatch = cd.match(/filename="([^"]+)"/);
      const fileName = fileMatch?.[1] || `Feedback_1on1_${period}.pdf`;

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
      setDirty(false);
      toast.success(`PDF "${fileName}" baixado com sucesso!`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erro ao exportar PDF.");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[calc(100vw-1rem)] sm:max-w-4xl max-h-[90vh] flex flex-col overflow-hidden p-0">
        <DialogHeader className="px-4 sm:px-6 pt-4 sm:pt-5 pb-3 border-b border-line shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
            <div className="min-w-0">
              <DialogTitle className="text-sm sm:text-base font-extrabold flex items-center gap-2">
                <FileText className="h-4.5 w-4.5 text-primary shrink-0" />
                <span className="break-words">Apresentação Mensal &amp; PDF One-on-One (16:9)</span>
              </DialogTitle>
              <DialogDescription className="text-xs mt-0.5">
                Revise ou personalize os textos de feedback gerados pela IA antes de baixar o PDF no
                formato apresentação.
              </DialogDescription>
            </div>
          </div>

          {/* Controles de Modo, Período e Operador */}
          <div className="flex flex-wrap items-center gap-2 pt-3 min-w-0">
            <div className="flex flex-wrap sm:inline-flex w-full sm:w-auto rounded-xl border border-border bg-muted/40 p-0.5 gap-0.5">
              <button
                type="button"
                onClick={() => setMode("team")}
                className={cn(
                  "flex-1 sm:flex-initial min-h-10 md:min-h-8 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer",
                  mode === "team"
                    ? "bg-primary text-primary-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Users className="h-3.5 w-3.5 shrink-0" />
                <span>Deck Completo da Equipe</span>
              </button>
              <button
                type="button"
                onClick={() => setMode("individual")}
                className={cn(
                  "flex-1 sm:flex-initial min-h-10 md:min-h-8 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer",
                  mode === "individual"
                    ? "bg-primary text-primary-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <User className="h-3.5 w-3.5 shrink-0" />
                <span>PDF Individual 1:1 (Privado)</span>
              </button>
            </div>

            <div className="w-full sm:w-48">
              <Select value={period} onValueChange={setPeriod}>
                <SelectTrigger className="min-h-10 md:min-h-8 h-10 md:h-8 rounded-xl text-xs font-bold">
                  <SelectValue placeholder="Período" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="today" className="text-xs">
                    Hoje
                  </SelectItem>
                  <SelectItem value="this_week" className="text-xs">
                    Esta semana
                  </SelectItem>
                  <SelectItem value="last_week" className="text-xs">
                    Semana passada
                  </SelectItem>
                  <SelectItem value="7d" className="text-xs">
                    Últimos 7 dias
                  </SelectItem>
                  <SelectItem value="15d" className="text-xs">
                    Últimos 15 dias
                  </SelectItem>
                  <SelectItem value="30d" className="text-xs">
                    Últimos 30 dias
                  </SelectItem>
                  <SelectItem value="month" className="text-xs">
                    Este mês (MTD)
                  </SelectItem>
                  <SelectItem value="90d" className="text-xs">
                    Últimos 90 dias
                  </SelectItem>
                  {recentMonths.map((m) => (
                    <SelectItem key={m.value} value={m.value} className="text-xs">
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {mode === "individual" && availableOperators.length > 0 && (
              <div className="w-full sm:w-56">
                <Select value={targetOperatorId} onValueChange={setTargetOperatorId}>
                  <SelectTrigger className="min-h-10 md:min-h-8 h-10 md:h-8 rounded-xl text-xs font-bold">
                    <SelectValue placeholder="Escolha o operador..." />
                  </SelectTrigger>
                  <SelectContent>
                    {availableOperators.map((op) => (
                      <SelectItem key={op.id} value={op.id} className="text-xs">
                        <span className="inline-flex items-center gap-2">
                          <DeckOperatorAvatar name={op.name} avatar={op.avatar} size="xs" />
                          <span>
                            {op.name}
                            {op.sectorName ? ` · ${op.sectorName}` : ""}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
        </DialogHeader>

        {/* Corpo com pré-visualização e edição rápida */}
        <div className="flex-1 overflow-y-auto scrollbar-thin px-4 sm:px-6 py-4 space-y-4">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <span className="text-xs font-semibold">
                Consolidando métricas e sintetizando feedbacks com IA...
              </span>
            </div>
          ) : !deck ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-center">
              <p className="text-xs text-muted-foreground max-w-md">
                {loadError || "Não foi possível carregar os dados deste recorte."}
              </p>
              <button
                type="button"
                onClick={() => void loadDeck(true)}
                className="inline-flex items-center gap-1.5 min-h-10 rounded-xl border border-border bg-muted/40 hover:bg-muted px-3.5 py-2 text-xs font-bold text-foreground transition cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Tentar novamente</span>
              </button>
            </div>
          ) : (
            <>
              {/* Resumo Executivo (Slide 01) */}
              <div className="rounded-2xl border border-border bg-muted/20 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    {deck.mode === "individual" && deck.targetOperatorName && (
                      <DeckOperatorAvatar
                        name={deck.targetOperatorName}
                        avatar={deck.targetOperatorAvatar ?? deck.operators[0]?.operatorAvatar}
                        size="md"
                        highlight
                      />
                    )}
                    <div className="min-w-0">
                      <p className="text-[10px] font-extrabold uppercase tracking-wider text-primary">
                        {deck.companyName} / {deck.scopeLabel}
                      </p>
                      <h3 className="text-sm font-black text-foreground truncate">
                        {deck.mode === "individual" && deck.targetOperatorName
                          ? `Feedback Individual 1:1 — ${deck.targetOperatorName}`
                          : `Fechamento Mensal — ${deck.periodLabel}`}
                      </h3>
                    </div>
                  </div>
                  <span className="rounded-lg bg-background border border-border px-2.5 py-1 text-[10px] font-bold text-muted-foreground">
                    {deck.operators.length} operador(es) · {deck.recurrences.totalClassified}{" "}
                    recorrências · {deck.criticalCases.length} caso(s) críticos
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="rounded-xl bg-card border border-border p-3">
                    <span className="text-[10px] font-bold uppercase text-muted-foreground">
                      Atendimentos
                    </span>
                    <p className="text-xl font-black text-foreground tabular-nums">
                      {deck.executive.totalHandled}
                    </p>
                  </div>
                  <div className="rounded-xl bg-card border border-border p-3">
                    <span className="text-[10px] font-bold uppercase text-muted-foreground">
                      NPS IA
                    </span>
                    <p className="text-xl font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {deck.executive.npsIndex ?? "–"}
                    </p>
                  </div>
                  <div className="rounded-xl bg-card border border-border p-3">
                    <span className="text-[10px] font-bold uppercase text-muted-foreground">
                      Mediana Resp.
                    </span>
                    <p className="text-xl font-black text-foreground tabular-nums">
                      {formatSec(
                        deck.executive.overallMedianSeconds ?? deck.executive.overallAvgSeconds,
                      )}
                    </p>
                  </div>
                  <div className="rounded-xl bg-card border border-border p-3">
                    <span className="text-[10px] font-bold uppercase text-muted-foreground">
                      SLA Cumprido
                    </span>
                    <p className="text-xl font-black text-foreground tabular-nums">
                      {deck.executive.overallSlaPct !== null
                        ? `${deck.executive.overallSlaPct}%`
                        : "–"}
                    </p>
                  </div>
                </div>

                {deck.mode === "team" && (
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                      Texto Executivo da Capa (editável)
                    </label>
                    <textarea
                      rows={2}
                      value={deck.executive.summaryLine}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDirty(true);
                        setOverrides((prev) => ({ ...prev, summaryLine: val }));
                        setDeck((prev) =>
                          prev
                            ? { ...prev, executive: { ...prev.executive, summaryLine: val } }
                            : prev,
                        );
                      }}
                      className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground resize-none focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                  </div>
                )}
              </div>

              {/* Prévia do Slide 06 — Destaques do Período */}
              {deck.mode === "team" && deck.highlights.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <Award className="h-3.5 w-3.5 text-primary" />
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground">
                      Destaques do Período (Slide 06 do PDF)
                    </h4>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {deck.highlights.slice(0, 3).map((h, idx) => (
                      <div
                        key={`${h.title}-${idx}`}
                        className="relative overflow-hidden rounded-2xl border border-border bg-card p-4 pt-5 flex flex-col items-center text-center gap-2.5"
                      >
                        <div className="absolute inset-x-0 top-0 h-1 bg-primary" />
                        <span className="inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-primary">
                          {h.title}
                        </span>
                        <DeckOperatorAvatar
                          name={h.operatorName}
                          avatar={h.operatorAvatar}
                          size="lg"
                          highlight
                        />
                        <div className="min-w-0 w-full">
                          <p className="text-sm font-black text-foreground truncate">
                            {h.operatorName}
                          </p>
                          {h.sectorName && (
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground truncate">
                              {h.sectorName}
                            </p>
                          )}
                        </div>
                        <p className="mt-auto w-full rounded-xl border border-border bg-muted/30 px-3 py-2 text-xs font-semibold text-foreground leading-snug">
                          {h.detail}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Fichas Individuais Editáveis (1 por operador) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground">
                    Slides Individuais de Feedback 1:1 (editáveis antes de baixar)
                  </h4>
                  {deck.aiSynthesized && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-primary">
                      <Sparkles className="h-3 w-3" /> Pré-preenchido por IA ({deck.personaName})
                    </span>
                  )}
                </div>

                {deck.operators.length === 0 ? (
                  <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
                    Nenhum operador com movimentação registrada neste recorte.
                  </div>
                ) : (
                  deck.operators.map((op) => (
                    <div
                      key={op.operatorId}
                      className="rounded-2xl border border-border bg-card p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-line">
                        <div className="flex items-center gap-3 min-w-0">
                          <DeckOperatorAvatar
                            name={op.operatorName}
                            avatar={op.operatorAvatar}
                            size="md"
                            highlight
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-black text-foreground truncate">
                              {op.operatorName}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {op.sectorName} · <strong>{op.handledCurrent}</strong> atend. (
                              {op.completedCurrent} concl.) · Mediana{" "}
                              <strong>{formatSec(op.medianResponseSeconds)}</strong> · NPS{" "}
                              <strong>{op.npsIndex ?? "–"}</strong>
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                        <div className="space-y-1">
                          <label className="text-[10px] font-extrabold uppercase text-emerald-600 dark:text-emerald-400">
                            Ponto Forte
                          </label>
                          <textarea
                            rows={3}
                            value={op.strengths}
                            onChange={(e) =>
                              updateOperatorField(op.operatorId, "strengths", e.target.value)
                            }
                            className="w-full rounded-xl border border-border bg-background px-2.5 py-2 text-xs resize-none focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[10px] font-extrabold uppercase text-amber-600 dark:text-amber-400">
                            Ponto de Atenção
                          </label>
                          <textarea
                            rows={3}
                            value={op.attention}
                            onChange={(e) =>
                              updateOperatorField(op.operatorId, "attention", e.target.value)
                            }
                            className="w-full rounded-xl border border-border bg-background px-2.5 py-2 text-xs resize-none focus:outline-none focus:ring-2 focus:ring-amber-500/30"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[10px] font-extrabold uppercase text-primary">
                            Foco para o Próximo Ciclo
                          </label>
                          <textarea
                            rows={3}
                            value={op.focus}
                            onChange={(e) =>
                              updateOperatorField(op.operatorId, "focus", e.target.value)
                            }
                            className="w-full rounded-xl border border-border bg-background px-2.5 py-2 text-xs resize-none focus:outline-none focus:ring-2 focus:ring-primary/30"
                          />
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>

        {/* Rodapé de Ações */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-line bg-muted/20 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <SystemTooltip content="Recalcular métricas e refazer síntese narrativa com Vertex AI">
              <button
                type="button"
                disabled={loading || regenerating}
                onClick={() => void handleRegenerateAi()}
                className="flex-1 sm:flex-initial min-h-10 inline-flex items-center justify-center gap-1.5 rounded-xl border border-border bg-background hover:border-primary/40 px-3 py-2 text-xs font-bold text-foreground disabled:opacity-50 transition cursor-pointer"
              >
                {regenerating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5 text-primary" />
                )}
                <span>Regerar com IA</span>
              </button>
            </SystemTooltip>

            {dirty && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveOverrides()}
                className="flex-1 sm:flex-initial min-h-10 inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 px-3 py-2 text-xs font-bold disabled:opacity-50 transition cursor-pointer"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>Salvar rascunho</span>
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={loading || downloading || !deck}
            onClick={() => void handleDownloadPdf()}
            className="w-full sm:w-auto min-h-10 inline-flex items-center justify-center gap-2 rounded-xl bg-primary text-primary-foreground hover:opacity-90 px-4 py-2 text-xs font-extrabold shadow-soft disabled:opacity-50 transition cursor-pointer"
          >
            {downloading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            <span>
              {mode === "individual"
                ? "Baixar PDF Individual 1:1 (16:9)"
                : "Baixar Apresentação Completa PDF (16:9)"}
            </span>
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
