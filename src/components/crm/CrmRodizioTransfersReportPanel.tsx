import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  ExternalLink,
  FileJson,
  FileSpreadsheet,
  FileText,
  Filter,
  Loader2,
  MessageCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Users,
  Wrench,
  X,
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
import { CrmDatePicker } from "./CrmDatePicker";
import type {
  CrmReportCatalogItem,
  CrmReportExportFormat,
  CrmReportOptionsResponse,
} from "@/lib/crm/reports-service";
import type {
  RodizioTransferChannelFilter,
  RodizioTransferScope,
  RodizioTransfersPreviewResult,
} from "@/lib/crm/rodizio-transfers-report-service";

const ALL_SENTINEL = "__all__";

const CHANNEL_OPTIONS: Array<{ id: RodizioTransferChannelFilter; label: string }> = [
  { id: "all", label: "Todos os canais" },
  { id: "whatsapp_official", label: "WhatsApp Oficial" },
  { id: "whatsapp_baileys", label: "WhatsApp (Conexão Individual)" },
  { id: "site", label: "Site (Live Chat)" },
];

type QuickPeriodId = "today" | "3d" | "7d" | "15d" | "30d" | "this_month" | "last_month" | "all";

function toLocalYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function extractFilenameFromDisposition(headerValue: string | null, fallback: string): string {
  if (!headerValue) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(headerValue);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const simpleMatch = /filename="([^"]+)"/i.exec(headerValue);
  if (simpleMatch?.[1]) return simpleMatch[1];
  return fallback;
}

function getSectorPillClass(sectorKey: string): string {
  switch (sectorKey) {
    case "personalite":
    case "maquinas":
    case "sdr":
      return "bg-primary/10 text-primary border-primary/25";
    case "pecas":
    case "pos venda":
    case "suporte_tecnico":
    case "financeiro":
      return "bg-muted/80 text-foreground border-border";
    default:
      return "bg-muted text-muted-foreground border-border";
  }
}

export function CrmRodizioTransfersReportPanel({
  options,
  reportMeta,
  refreshSignal,
}: {
  options: CrmReportOptionsResponse | null;
  reportMeta: CrmReportCatalogItem;
  refreshSignal: number;
}) {
  const [format, setFormat] = useState<CrmReportExportFormat>("xlsx");

  // Filtros de período (inicia em "Este mês" por padrão)
  const [activePreset, setActivePreset] = useState<QuickPeriodId | "custom">("this_month");
  const [dateFrom, setDateFrom] = useState<string>(() => {
    const now = new Date();
    return toLocalYmd(new Date(now.getFullYear(), now.getMonth(), 1));
  });
  const [dateTo, setDateTo] = useState<string>(() => toLocalYmd(new Date()));
  const [opDays, setOpDays] = useState<number | null>(null);

  // Filtros adicionais
  const [transferScope, setTransferScope] = useState<RodizioTransferScope>("sdr_and_panel");
  const [sectorKey, setSectorKey] = useState<string>(ALL_SENTINEL);
  const [operatorId, setOperatorId] = useState<string>(ALL_SENTINEL);
  const [approvedByOperatorId, setApprovedByOperatorId] = useState<string>(ALL_SENTINEL);
  const [channel, setChannel] = useState<RodizioTransferChannelFilter>("all");
  const [search, setSearch] = useState<string>("");

  // Prévia & Exportação
  const [preview, setPreview] = useState<RodizioTransfersPreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string>("");
  const [previewStale, setPreviewStale] = useState<boolean>(false);
  const [showOperatorRanking, setShowOperatorRanking] = useState<boolean>(true);
  const [showSampleTable, setShowSampleTable] = useState<boolean>(false);

  const [exporting, setExporting] = useState<boolean>(false);
  const [downloadedBytes, setDownloadedBytes] = useState<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const xlsxMaxRows = options?.limits?.xlsxMaxRodizioTransfers ?? 50_000;

  const applyQuickPeriod = (preset: QuickPeriodId) => {
    const now = new Date();
    setActivePreset(preset);
    if (preset === "all") {
      setDateFrom("");
      setDateTo("");
      setOpDays(3650);
      return;
    }
    setOpDays(null);
    if (preset === "today") {
      const ymd = toLocalYmd(now);
      setDateFrom(ymd);
      setDateTo(ymd);
    } else if (preset === "3d") {
      const start = new Date(now);
      start.setDate(now.getDate() - 2);
      setDateFrom(toLocalYmd(start));
      setDateTo(toLocalYmd(now));
    } else if (preset === "7d") {
      const start = new Date(now);
      start.setDate(now.getDate() - 6);
      setDateFrom(toLocalYmd(start));
      setDateTo(toLocalYmd(now));
    } else if (preset === "15d") {
      const start = new Date(now);
      start.setDate(now.getDate() - 14);
      setDateFrom(toLocalYmd(start));
      setDateTo(toLocalYmd(now));
    } else if (preset === "30d") {
      const start = new Date(now);
      start.setDate(now.getDate() - 29);
      setDateFrom(toLocalYmd(start));
      setDateTo(toLocalYmd(now));
    } else if (preset === "this_month") {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      setDateFrom(toLocalYmd(start));
      setDateTo(toLocalYmd(now));
    } else if (preset === "last_month") {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 0);
      setDateFrom(toLocalYmd(start));
      setDateTo(toLocalYmd(end));
    }
  };

  const buildFilterPayload = useCallback(() => {
    return {
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      opDays: !dateFrom && !dateTo ? (opDays ?? 3650) : null,
      transferScope,
      sectorKey: sectorKey === ALL_SENTINEL ? null : sectorKey,
      operatorId: operatorId === ALL_SENTINEL ? null : operatorId,
      approvedByOperatorId: approvedByOperatorId === ALL_SENTINEL ? null : approvedByOperatorId,
      channel,
      search: search.trim() || null,
      includeTestContacts: false,
    };
  }, [
    dateFrom,
    dateTo,
    opDays,
    transferScope,
    sectorKey,
    operatorId,
    approvedByOperatorId,
    channel,
    search,
  ]);

  const runPreview = useCallback(
    async (overrideFilters?: ReturnType<typeof buildFilterPayload>) => {
      setLoadingPreview(true);
      setPreviewError("");
      try {
        const filtersPayload = overrideFilters ?? buildFilterPayload();
        const res = await fetch("/api/crm/reports/rodizio-transfers/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ filters: filtersPayload }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Falha ao calcular prévia das transferências.");
        }
        setPreview(data as RodizioTransfersPreviewResult);
        setPreviewStale(false);
      } catch (err) {
        setPreviewError(
          err instanceof Error ? err.message : "Erro ao calcular prévia do relatório.",
        );
      } finally {
        setLoadingPreview(false);
      }
    },
    [buildFilterPayload],
  );

  // Carrega prévia inicial ao montar ou quando o usuário clica em "Atualizar" no topo do modal
  useEffect(() => {
    void runPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  // Marca prévia como desatualizada quando filtros mudam
  useEffect(() => {
    setPreviewStale(true);
  }, [
    dateFrom,
    dateTo,
    opDays,
    transferScope,
    sectorKey,
    operatorId,
    approvedByOperatorId,
    channel,
    search,
  ]);

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (transferScope !== "sdr_and_panel") count += 1;
    if (sectorKey !== ALL_SENTINEL) count += 1;
    if (operatorId !== ALL_SENTINEL) count += 1;
    if (approvedByOperatorId !== ALL_SENTINEL) count += 1;
    if (channel !== "all") count += 1;
    if (search.trim()) count += 1;
    return count;
  }, [transferScope, sectorKey, operatorId, approvedByOperatorId, channel, search]);

  const clearFilters = () => {
    applyQuickPeriod("this_month");
    setTransferScope("sdr_and_panel");
    setSectorKey(ALL_SENTINEL);
    setOperatorId(ALL_SENTINEL);
    setApprovedByOperatorId(ALL_SENTINEL);
    setChannel("all");
    setSearch("");
  };

  const handleExport = async () => {
    if (exporting) return;
    if (format === "xlsx" && preview && !previewStale && !preview.summary.xlsxAllowed) {
      toast.error(
        `Este recorte possui ${preview.summary.totalTransfers.toLocaleString("pt-BR")} transferências (acima do limite de ${xlsxMaxRows.toLocaleString("pt-BR")} para .xlsx). Escolha CSV ou JSON.`,
      );
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setExporting(true);
    setDownloadedBytes(0);

    try {
      const filtersPayload = buildFilterPayload();
      const res = await fetch("/api/crm/reports/rodizio-transfers/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        signal: controller.signal,
        body: JSON.stringify({ format, filters: filtersPayload }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Não foi possível gerar o relatório de transferências.");
      }

      const fallbackFilename = `relatorio_transferencias_rodizio.${format}`;
      const filename = extractFilenameFromDisposition(
        res.headers.get("Content-Disposition"),
        res.headers.get("X-Report-Filename") || fallbackFilename,
      );
      const transfersCountHeader = res.headers.get("X-Report-Transfers");
      const blob = await res.blob();
      setDownloadedBytes(blob.size);

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

      const countSuffix = transfersCountHeader
        ? ` · ${Number(transfersCountHeader).toLocaleString("pt-BR")} transferência(s)`
        : "";
      toast.success(`Relatório "${filename}" baixado (${formatBytes(blob.size)}${countSuffix}).`);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        toast.info("Download cancelado.");
      } else {
        toast.error(err instanceof Error ? err.message : "Erro ao baixar o relatório.");
      }
    } finally {
      setExporting(false);
      abortControllerRef.current = null;
    }
  };

  const sectorOptions = useMemo(() => {
    const map = new Map<string, string>([
      ["personalite", "Personnalité"],
      ["maquinas", "Máquinas"],
      ["pecas", "Peças"],
      ["pos venda", "Pós-Venda"],
      ["suporte_tecnico", "Suporte Técnico"],
      ["financeiro", "Financeiro"],
      ["sdr", "SDR / Análise"],
    ]);
    for (const s of preview?.availableSectors ?? []) {
      map.set(s.key, s.label);
    }
    return Array.from(map.entries())
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  }, [preview?.availableSectors]);

  const approverOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const ap of preview?.availableApprovers ?? []) {
      map.set(ap.id, ap.name);
    }
    for (const op of options?.operators ?? []) {
      if (!map.has(op.id)) map.set(op.id, op.name);
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }, [preview?.availableApprovers, options?.operators]);

  const isXlsxBlocked =
    format === "xlsx" && Boolean(preview) && !previewStale && !preview?.summary.xlsxAllowed;

  return (
    <div className="space-y-5">
      {/* CABEÇALHO DO RELATÓRIO */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                <ArrowRightLeft className="h-3 w-3" />
                Rodízio &amp; Transferências SDR
              </span>
              <span className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {reportMeta.badge}
              </span>
            </div>
            <h3 className="text-base sm:text-lg font-extrabold text-foreground">
              {reportMeta.title}
            </h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {reportMeta.description}
            </p>
          </div>
        </div>
      </section>

      {/* 1. SELEÇÃO DE FORMATO */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-[10px] font-extrabold text-primary">
              1
            </span>
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
              Formato da Exportação
            </h4>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Planilha Excel formatada com 4 abas executivas, cores por setor, totais automáticos e
            links clicáveis para Card CRM e Conversa.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <button
            type="button"
            onClick={() => setFormat("xlsx")}
            className={`group flex h-full w-full min-w-0 flex-col justify-between rounded-xl border p-4 text-left transition-all cursor-pointer ${
              format === "xlsx"
                ? "border-primary/80 bg-primary/[0.07] ring-1 ring-primary/25 shadow-soft"
                : "border-border bg-background/60 hover:bg-muted/40 hover:border-primary/30"
            }`}
          >
            <div className="flex items-center justify-between gap-2.5 min-w-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                    format === "xlsx"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground border border-border group-hover:text-foreground group-hover:border-primary/30"
                  }`}
                >
                  <FileSpreadsheet className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold text-foreground truncate">
                  Excel Formatado (.xlsx)
                </span>
              </div>
              {format === "xlsx" && <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />}
            </div>
            <p className="mt-2.5 text-[11px] text-muted-foreground leading-relaxed">
              <strong className="text-foreground/90">Recomendado</strong> — 4 abas (Resumo
              Executivo + KPIs, Transferências Detalhadas com links clicáveis, Por SDR Aprovador e
              Evolução Diária).
            </p>
          </button>

          <button
            type="button"
            onClick={() => setFormat("csv")}
            className={`group flex h-full w-full min-w-0 flex-col justify-between rounded-xl border p-4 text-left transition-all cursor-pointer ${
              format === "csv"
                ? "border-primary/80 bg-primary/[0.07] ring-1 ring-primary/25 shadow-soft"
                : "border-border bg-background/60 hover:bg-muted/40 hover:border-primary/30"
            }`}
          >
            <div className="flex items-center justify-between gap-2.5 min-w-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                    format === "csv"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground border border-border group-hover:text-foreground group-hover:border-primary/30"
                  }`}
                >
                  <FileText className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold text-foreground truncate">
                  CSV Detalhado (.csv)
                </span>
              </div>
              {format === "csv" && <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />}
            </div>
            <p className="mt-2.5 text-[11px] text-muted-foreground leading-relaxed">
              UTF-8 BOM (
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
                ;
              </code>
              ) compatível com Excel e Power BI. Uma linha por transferência com todas as colunas e
              URLs completas.
            </p>
          </button>

          <button
            type="button"
            onClick={() => setFormat("json")}
            className={`group flex h-full w-full min-w-0 flex-col justify-between rounded-xl border p-4 text-left transition-all cursor-pointer ${
              format === "json"
                ? "border-primary/80 bg-primary/[0.07] ring-1 ring-primary/25 shadow-soft"
                : "border-border bg-background/60 hover:bg-muted/40 hover:border-primary/30"
            }`}
          >
            <div className="flex items-center justify-between gap-2.5 min-w-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                    format === "json"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground border border-border group-hover:text-foreground group-hover:border-primary/30"
                  }`}
                >
                  <FileJson className="h-4 w-4" />
                </div>
                <span className="text-xs font-bold text-foreground truncate">
                  JSON Estruturado (.json)
                </span>
              </div>
              {format === "json" && <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />}
            </div>
            <p className="mt-2.5 text-[11px] text-muted-foreground leading-relaxed">
              Estrutura completa com resumo por operador, setor, SDR aprovador, série diária e lista
              integral de transferências para auditoria ou BI.
            </p>
          </button>
        </div>
      </section>

      {/* 2. PERÍODO E FILTROS */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-[10px] font-extrabold text-primary">
              2
            </span>
            <Filter className="h-3.5 w-3.5 text-primary" />
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
              Período e Recorte das Transferências
            </h4>
            {activeFiltersCount > 0 && (
              <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                {activeFiltersCount} filtro(s)
              </span>
            )}
          </div>

          {activeFiltersCount > 0 && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-semibold text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Restaurar padrão
            </button>
          )}
        </div>

        {/* Atalhos Rápidos de Período */}
        <div className="space-y-2">
          <label className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground/80">
            <Calendar className="h-3.5 w-3.5 text-primary" />
            Atalhos de Período (Brasília)
          </label>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: "today", label: "Hoje" },
                { id: "3d", label: "3 dias" },
                { id: "7d", label: "7 dias" },
                { id: "15d", label: "15 dias" },
                { id: "30d", label: "30 dias" },
                { id: "this_month", label: "Este mês" },
                { id: "last_month", label: "Mês anterior" },
                { id: "all", label: "Todo o histórico" },
              ] as Array<{ id: QuickPeriodId; label: string }>
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyQuickPeriod(preset.id)}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition cursor-pointer ${
                  activePreset === preset.id
                    ? "border-primary bg-primary text-primary-foreground shadow-xs"
                    : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Datas + Filtros Estruturados */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Data inicial (BRT)
            </label>
            <CrmDatePicker
              value={dateFrom || null}
              onChange={(val) => {
                setDateFrom(val || "");
                setOpDays(null);
                setActivePreset("custom");
              }}
              placeholder="Selecionar início..."
              tooltipText="Data inicial do período de transferências"
              allowFuture={false}
              footerPrefix="Início:"
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Data final (BRT)
            </label>
            <CrmDatePicker
              value={dateTo || null}
              onChange={(val) => {
                setDateTo(val || "");
                setOpDays(null);
                setActivePreset("custom");
              }}
              placeholder="Selecionar fim..."
              tooltipText="Data final do período de transferências"
              allowFuture={false}
              footerPrefix="Fim:"
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Escopo contabilizado
            </label>
            <Select
              value={transferScope}
              onValueChange={(v) => setTransferScope(v as RodizioTransferScope)}
            >
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="sdr_and_panel" className="text-xs">
                  SDR + Aprovações do Painel SDR (Padrão)
                </SelectItem>
                <SelectItem value="all_transfers" className="text-xs">
                  Todas as Transferências (Inclui repasses internos)
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Setor do Operador Destino
            </label>
            <Select value={sectorKey} onValueChange={setSectorKey}>
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue placeholder="Todos os setores" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SENTINEL} className="text-xs">
                  Todos os setores
                </SelectItem>
                {sectorOptions.map((s) => (
                  <SelectItem key={s.key} value={s.key} className="text-xs">
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Operador Destino
            </label>
            <Select value={operatorId} onValueChange={setOperatorId}>
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue placeholder="Todos os operadores" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SENTINEL} className="text-xs">
                  Todos os operadores
                </SelectItem>
                {(options?.operators ?? []).map((op) => (
                  <SelectItem key={op.id} value={op.id} className="text-xs">
                    {op.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              SDR que Aprovou / Transferiu
            </label>
            <Select value={approvedByOperatorId} onValueChange={setApprovedByOperatorId}>
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue placeholder="Todos os SDRs / aprovadores" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SENTINEL} className="text-xs">
                  Todos os SDRs / aprovadores
                </SelectItem>
                {approverOptions.map((ap) => (
                  <SelectItem key={ap.id} value={ap.id} className="text-xs">
                    {ap.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">Canal</label>
            <Select
              value={channel}
              onValueChange={(v) => setChannel(v as RodizioTransferChannelFilter)}
            >
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CHANNEL_OPTIONS.map((opt) => (
                  <SelectItem key={opt.id} value={opt.id} className="text-xs">
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 sm:col-span-2 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Busca rápida (cliente, empresa, telefone, máquina, fonte, campanha ou operador)
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Ex.: Diana, Empacotadora, Meta Ads, Black Friday..."
                className="h-9 w-full rounded-lg border border-border bg-background pl-9 pr-8 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary transition"
              />
              {search && (
                <SystemTooltip content="Limpar busca">
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </SystemTooltip>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 3. PRÉVIA AO VIVO E EXPORTAÇÃO */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-[10px] font-extrabold text-primary">
              3
            </span>
            <Database className="h-3.5 w-3.5 text-primary" />
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
              Prévia Consolidada &amp; Download
            </h4>
            {preview?.periodLabel && !previewStale && (
              <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {preview.periodLabel}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <SystemTooltip content="Recalcular totais e prévia com os filtros atuais">
              <button
                type="button"
                onClick={() => void runPreview()}
                disabled={loadingPreview}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                  previewStale
                    ? "border-primary/60 bg-primary/10 text-primary hover:bg-primary/15"
                    : "border-border bg-background text-foreground hover:bg-muted"
                }`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingPreview ? "animate-spin" : ""}`} />
                {previewStale ? "Aplicar filtros e calcular" : "Recalcular prévia"}
              </button>
            </SystemTooltip>

            {exporting ? (
              <button
                type="button"
                onClick={() => abortControllerRef.current?.abort()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2 text-xs font-bold text-destructive hover:bg-destructive/15 transition cursor-pointer"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Gerando... ({formatBytes(downloadedBytes)}) · Cancelar
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={isXlsxBlocked}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground hover:opacity-90 transition shadow-soft cursor-pointer disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                Baixar {format.toUpperCase()}
                {format === "xlsx" ? " Formatado" : ""}
              </button>
            )}
          </div>
        </div>

        {previewError && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{previewError}</span>
          </div>
        )}

        {loadingPreview && !preview ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            Calculando transferências reais do período...
          </div>
        ) : preview ? (
          <div className="space-y-4">
            {/* Grid de 6 KPIs */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <div className="rounded-xl border border-border bg-background/70 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Transferências
                </p>
                <p className="mt-1 text-xl font-black text-foreground">
                  {preview.summary.totalTransfers.toLocaleString("pt-BR")}
                </p>
                <p className="text-[10px] text-muted-foreground">definitivo no período</p>
              </div>

              <div className="rounded-xl border border-border bg-background/70 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Leads Únicos
                </p>
                <p className="mt-1 text-xl font-black text-foreground">
                  {preview.summary.uniqueLeads.toLocaleString("pt-BR")}
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {preview.summary.distinctOperators} op. · {preview.summary.distinctSectors} set.
                </p>
              </div>

              <div className="rounded-xl border border-border bg-background/70 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Via Painel SDR
                </p>
                <p className="mt-1 text-xl font-black text-foreground">
                  {preview.summary.viaPanelApproval.toLocaleString("pt-BR")}
                </p>
                <p className="text-[10px] text-muted-foreground">aprovações HITL</p>
              </div>

              <div className="rounded-xl border border-border bg-background/70 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Direta SDR
                </p>
                <p className="mt-1 text-xl font-black text-foreground">
                  {preview.summary.viaDirectSdr.toLocaleString("pt-BR")}
                </p>
                <p className="text-[10px] text-muted-foreground">chat / CRM por SDR</p>
              </div>

              <div className="rounded-xl border border-border bg-background/70 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Status Atual
                </p>
                <p className="mt-1 text-sm font-extrabold text-foreground">
                  {preview.summary.currentlyInAttendance} atend. ·{" "}
                  {preview.summary.currentlyFinalized} fin.
                </p>
                <p className="text-[10px] text-muted-foreground">todos contabilizados</p>
              </div>

              <div className="rounded-xl border border-border bg-background/70 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Cobertura
                </p>
                <p className="mt-1 text-sm font-extrabold text-foreground">
                  {preview.summary.withDealPct}% CRM · {preview.summary.withMachinePct}% Máq.
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {preview.summary.withDealCount} cards vinculados
                </p>
              </div>
            </div>

            {/* Resumo por Operador */}
            <div className="rounded-xl border border-border bg-background/50 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowOperatorRanking((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-muted/40 transition cursor-pointer"
              >
                <span className="flex items-center gap-2 text-xs font-bold text-foreground">
                  <Users className="h-3.5 w-3.5 text-primary" />
                  Resumo por Operador e Setor ({preview.byOperator.length})
                </span>
                {showOperatorRanking ? (
                  <ChevronUp className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                )}
              </button>

              {showOperatorRanking && (
                <div className="overflow-x-auto border-t border-border">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-muted/50 text-[10px] uppercase tracking-wider text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-bold">Setor</th>
                        <th className="px-3 py-2 font-bold">Operador</th>
                        <th className="px-3 py-2 font-bold text-center">Transferidos</th>
                        <th className="px-3 py-2 font-bold text-center">Únicos</th>
                        <th className="px-3 py-2 font-bold text-center">%</th>
                        <th className="px-3 py-2 font-bold text-center">Painel SDR</th>
                        <th className="px-3 py-2 font-bold text-center">Direta SDR</th>
                        <th className="px-3 py-2 font-bold text-center">Em Atend.</th>
                        <th className="px-3 py-2 font-bold text-center">Finalizados</th>
                        <th className="px-3 py-2 font-bold">Status Rodízio</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {preview.byOperator.map((op) => (
                        <tr key={op.operatorId} className="hover:bg-muted/30 transition">
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${getSectorPillClass(op.sectorKey)}`}
                            >
                              {op.sectorLabel}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-semibold text-foreground whitespace-nowrap">
                            {op.operatorName}
                          </td>
                          <td className="px-3 py-2 text-center font-black text-primary font-mono">
                            {op.totalTransfers}
                          </td>
                          <td className="px-3 py-2 text-center font-mono text-foreground">
                            {op.uniqueLeads}
                          </td>
                          <td className="px-3 py-2 text-center font-mono text-muted-foreground">
                            {op.sharePct.toFixed(1)}%
                          </td>
                          <td className="px-3 py-2 text-center font-mono text-foreground">
                            {op.viaPanelApproval}
                          </td>
                          <td className="px-3 py-2 text-center font-mono text-foreground">
                            {op.viaDirectSdr}
                          </td>
                          <td className="px-3 py-2 text-center font-mono text-muted-foreground">
                            {op.currentlyInAttendance}
                          </td>
                          <td className="px-3 py-2 text-center font-mono text-muted-foreground">
                            {op.currentlyFinalized}
                          </td>
                          <td className="px-3 py-2 text-[10px] text-muted-foreground whitespace-nowrap">
                            {op.rodizioStatus}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Amostra das Transferências com Links */}
            <div className="rounded-xl border border-border bg-background/50 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowSampleTable((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-muted/40 transition cursor-pointer"
              >
                <span className="flex items-center gap-2 text-xs font-bold text-foreground">
                  <Wrench className="h-3.5 w-3.5 text-primary" />
                  Amostra Detalhada ({preview.sampleTransfers.length} mais recentes de{" "}
                  {preview.summary.totalTransfers.toLocaleString("pt-BR")})
                </span>
                {showSampleTable ? (
                  <ChevronUp className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                )}
              </button>

              {showSampleTable && (
                <div className="overflow-x-auto border-t border-border">
                  {preview.sampleTransfers.length === 0 ? (
                    <div className="p-6 text-center text-xs text-muted-foreground italic">
                      Nenhuma transferência encontrada para os filtros selecionados.
                    </div>
                  ) : (
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-muted/50 text-[10px] uppercase tracking-wider text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-bold">Data/Hora</th>
                          <th className="px-3 py-2 font-bold">Cliente / Empresa</th>
                          <th className="px-3 py-2 font-bold">Telefone</th>
                          <th className="px-3 py-2 font-bold">Máquina de Interesse</th>
                          <th className="px-3 py-2 font-bold">Fonte / Campanha</th>
                          <th className="px-3 py-2 font-bold">Operador / Setor</th>
                          <th className="px-3 py-2 font-bold">SDR Aprovador</th>
                          <th className="px-3 py-2 font-bold text-right">Links</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {preview.sampleTransfers.map((t) => (
                          <tr key={t.id} className="hover:bg-muted/30 transition">
                            <td className="px-3 py-2 whitespace-nowrap font-mono text-[10px] text-muted-foreground">
                              {t.transferredAtBrt}
                            </td>
                            <td className="px-3 py-2 max-w-[220px]">
                              <p className="font-bold text-foreground truncate">{t.clientName}</p>
                              {t.companyName && (
                                <p className="text-[10px] text-muted-foreground truncate flex items-center gap-1">
                                  <Building2 className="h-2.5 w-2.5 shrink-0" />
                                  {t.companyName}
                                </p>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap font-mono text-[10px] text-foreground">
                              {t.phoneFormatted || t.phone || "—"}
                            </td>
                            <td className="px-3 py-2 max-w-[240px]">
                              <p className="text-foreground truncate">
                                {t.machineOfInterest || "—"}
                              </p>
                              {t.machineLine && (
                                <span className="text-[9px] font-semibold text-muted-foreground">
                                  Linha: {t.machineLine}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 max-w-[210px]">
                              <p className="text-foreground truncate font-medium">
                                {t.dealSource || "—"}
                              </p>
                              {t.dealCampaign && (
                                <p className="text-[9px] text-muted-foreground truncate">
                                  Campanha: {t.dealCampaign}
                                </p>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <p className="font-semibold text-foreground">{t.targetOperatorName}</p>
                              <span
                                className={`mt-0.5 inline-flex items-center rounded-full border px-1.5 py-0.2 text-[9px] font-bold ${getSectorPillClass(t.targetSectorKey)}`}
                              >
                                {t.targetSectorLabel}
                              </span>
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <p className="font-medium text-foreground">{t.approvedByName}</p>
                              <p className="text-[9px] text-muted-foreground">{t.sourceKindLabel}</p>
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap text-right">
                              <div className="inline-flex items-center gap-1.5">
                                {t.dealUrl && (
                                  <SystemTooltip content="Abrir Card no CRM em nova aba">
                                    <a
                                      href={t.dealUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-[10px] font-bold text-primary hover:bg-primary hover:text-primary-foreground transition"
                                    >
                                      <ExternalLink className="h-2.5 w-2.5" />
                                      Card
                                    </a>
                                  </SystemTooltip>
                                )}
                                {t.conversationUrl && (
                                  <SystemTooltip content="Abrir Conversa no Chat em nova aba">
                                    <a
                                      href={t.conversationUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-1 text-[10px] font-bold text-foreground hover:bg-muted transition"
                                    >
                                      <MessageCircle className="h-2.5 w-2.5" />
                                      Chat
                                    </a>
                                  </SystemTooltip>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
