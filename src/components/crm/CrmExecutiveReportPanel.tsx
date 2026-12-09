import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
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
  Sparkles,
  Table2,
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
  ExecutiveReportId,
  ExecutiveReportPreviewResult,
} from "@/lib/crm/excel-report-kit";

const ALL_SENTINEL = "__all__";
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

const REPORT_CAPABILITIES: Record<
  ExecutiveReportId,
  {
    showScope?: boolean;
    showSector?: boolean;
    showOperator?: boolean;
    showPipeline?: boolean;
    showChannel?: boolean;
    showSourceCampaign?: boolean;
    showStalledDays?: boolean;
    searchPlaceholder: string;
    xlsxDescription: string;
  }
> = {
  post_transfer_sla: {
    showScope: true,
    showSector: true,
    showOperator: true,
    showChannel: true,
    searchPlaceholder: "Ex.: Diana, Keicy, empresa, máquina ou telefone...",
    xlsxDescription: "4 abas: Resumo SLA, Fila Prioritária h=0, Todos os Transferidos e Evolução Diária.",
  },
  triage_funnel_hitl: {
    showChannel: true,
    showOperator: true,
    searchPlaceholder: "Ex.: cliente, empresa, máquina, motivo de descarte ou SDR...",
    xlsxDescription: "4 abas: Funil Consolidado, Assertividade HITL (IA × SDR), Sessões Detalhadas e Descartes.",
  },
  marketing_attribution_roi: {
    showPipeline: true,
    showSourceCampaign: true,
    showOperator: true,
    searchPlaceholder: "Ex.: Meta Ads, Google, LP Personnalité, cliente ou máquina...",
    xlsxDescription: "4 abas: Resumo por Fonte, Funil Fonte × Campanha, Base de Leads c/ UTMs e Auditoria MKT.",
  },
  quality_nps_recurrences: {
    showSector: true,
    showOperator: true,
    searchPlaceholder: "Ex.: operador, máquina, categoria de recorrência ou cliente...",
    xlsxDescription: "4 abas: Ranking NPS/QA, Base Auditada com links, Matriz Máquina × Recorrência e Peças Faltantes.",
  },
  stalled_pipeline_followup: {
    showStalledDays: true,
    showPipeline: true,
    showOperator: true,
    searchPlaceholder: "Ex.: card, empresa, vendedor, etapa ou campanha...",
    xlsxDescription: "4 abas: Saúde da Carteira, Cards Parados (ação imediata), Tarefas Atrasadas e Gargalos por Etapa.",
  },
};

export function CrmExecutiveReportPanel({
  reportId,
  options,
  reportMeta,
  refreshSignal,
}: {
  reportId: ExecutiveReportId;
  options: CrmReportOptionsResponse | null;
  reportMeta: CrmReportCatalogItem;
  refreshSignal: number;
}) {
  const caps = REPORT_CAPABILITIES[reportId];

  const [format, setFormat] = useState<CrmReportExportFormat>("xlsx");
  const [activePreset, setActivePreset] = useState<QuickPeriodId | "custom">("this_month");
  const [dateFrom, setDateFrom] = useState<string>(() => {
    const now = new Date();
    return toLocalYmd(new Date(now.getFullYear(), now.getMonth(), 1));
  });
  const [dateTo, setDateTo] = useState<string>(() => toLocalYmd(new Date()));
  const [opDays, setOpDays] = useState<number | null>(null);

  const [transferScope, setTransferScope] = useState<"sdr_and_panel" | "all_transfers">(
    "sdr_and_panel",
  );
  const [sectorKey, setSectorKey] = useState<string>(ALL_SENTINEL);
  const [operatorId, setOperatorId] = useState<string>(ALL_SENTINEL);
  const [pipelineId, setPipelineId] = useState<string>(ALL_SENTINEL);
  const [channel, setChannel] = useState<"all" | "whatsapp_official" | "whatsapp_baileys" | "site">(
    "all",
  );
  const [source, setSource] = useState<string>(ALL_SENTINEL);
  const [campaign, setCampaign] = useState<string>(ALL_SENTINEL);
  const [minStalledDays, setMinStalledDays] = useState<number>(7);
  const [search, setSearch] = useState<string>("");

  const [preview, setPreview] = useState<ExecutiveReportPreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string>("");
  const [previewStale, setPreviewStale] = useState<boolean>(false);
  const [showRanking, setShowRanking] = useState<boolean>(true);
  const [showSample, setShowSample] = useState<boolean>(false);

  const [exporting, setExporting] = useState<boolean>(false);
  const [downloadedBytes, setDownloadedBytes] = useState<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Reseta filtros específicos ao trocar de relatório executivo no catálogo
  useEffect(() => {
    setSectorKey(ALL_SENTINEL);
    setOperatorId(ALL_SENTINEL);
    setPipelineId(ALL_SENTINEL);
    setChannel("all");
    setSource(ALL_SENTINEL);
    setCampaign(ALL_SENTINEL);
    setSearch("");
    setPreview(null);
    setPreviewError("");
    setShowSample(false);
  }, [reportId]);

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
    } else if (preset === "3d" || preset === "7d" || preset === "15d" || preset === "30d") {
      const delta = preset === "3d" ? 2 : preset === "7d" ? 6 : preset === "15d" ? 14 : 29;
      const start = new Date(now);
      start.setDate(now.getDate() - delta);
      setDateFrom(toLocalYmd(start));
      setDateTo(toLocalYmd(now));
    } else if (preset === "this_month") {
      setDateFrom(toLocalYmd(new Date(now.getFullYear(), now.getMonth(), 1)));
      setDateTo(toLocalYmd(now));
    } else if (preset === "last_month") {
      setDateFrom(toLocalYmd(new Date(now.getFullYear(), now.getMonth() - 1, 1)));
      setDateTo(toLocalYmd(new Date(now.getFullYear(), now.getMonth(), 0)));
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
      pipelineId: pipelineId === ALL_SENTINEL ? null : pipelineId,
      channel,
      source: source === ALL_SENTINEL ? null : source,
      campaign: campaign === ALL_SENTINEL ? null : campaign,
      minStalledDays,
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
    pipelineId,
    channel,
    source,
    campaign,
    minStalledDays,
    search,
  ]);

  const runPreview = useCallback(
    async (overrideFilters?: ReturnType<typeof buildFilterPayload>) => {
      setLoadingPreview(true);
      setPreviewError("");
      try {
        const res = await fetch(`/api/crm/reports/executive/${reportId}/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ filters: overrideFilters ?? buildFilterPayload() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Falha ao calcular prévia do relatório.");
        }
        setPreview(data as ExecutiveReportPreviewResult);
        setPreviewStale(false);
      } catch (err) {
        setPreviewError(err instanceof Error ? err.message : "Erro ao carregar prévia.");
      } finally {
        setLoadingPreview(false);
      }
    },
    [reportId, buildFilterPayload],
  );

  useEffect(() => {
    void runPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportId, refreshSignal]);

  useEffect(() => {
    setPreviewStale(true);
  }, [
    dateFrom,
    dateTo,
    opDays,
    transferScope,
    sectorKey,
    operatorId,
    pipelineId,
    channel,
    source,
    campaign,
    minStalledDays,
    search,
  ]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleResetFilters = () => {
    const now = new Date();
    const startYmd = toLocalYmd(new Date(now.getFullYear(), now.getMonth(), 1));
    const endYmd = toLocalYmd(now);
    setActivePreset("this_month");
    setDateFrom(startYmd);
    setDateTo(endYmd);
    setOpDays(null);
    setTransferScope("sdr_and_panel");
    setSectorKey(ALL_SENTINEL);
    setOperatorId(ALL_SENTINEL);
    setPipelineId(ALL_SENTINEL);
    setChannel("all");
    setSource(ALL_SENTINEL);
    setCampaign(ALL_SENTINEL);
    setMinStalledDays(7);
    setSearch("");

    void runPreview({
      dateFrom: startYmd,
      dateTo: endYmd,
      opDays: null,
      transferScope: "sdr_and_panel",
      sectorKey: null,
      operatorId: null,
      pipelineId: null,
      channel: "all",
      source: null,
      campaign: null,
      minStalledDays: 7,
      search: null,
      includeTestContacts: false,
    });
  };

  const handleDownload = async () => {
    if (exporting) return;
    setExporting(true);
    setDownloadedBytes(0);
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const res = await fetch(`/api/crm/reports/executive/${reportId}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        signal: controller.signal,
        body: JSON.stringify({
          format,
          filters: buildFilterPayload(),
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Erro ao exportar relatório (${res.status}).`);
      }

      const filename = extractFilenameFromDisposition(
        res.headers.get("Content-Disposition"),
        `relatorio_${reportId}.${format}`,
      );

      let blob: Blob;
      if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const chunks: BlobPart[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            setDownloadedBytes(received);
          }
        }
        blob = new Blob(chunks, {
          type: res.headers.get("Content-Type") || "application/octet-stream",
        });
      } else {
        blob = await res.blob();
        setDownloadedBytes(blob.size);
      }

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

      toast.success(`Relatório "${filename}" baixado com sucesso (${formatBytes(blob.size)}).`);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        toast.info("Download cancelado.");
      } else {
        toast.error(err instanceof Error ? err.message : "Erro ao gerar relatório.");
      }
    } finally {
      setExporting(false);
      abortControllerRef.current = null;
    }
  };

  const availableOperators =
    preview?.availableOperators && preview.availableOperators.length > 0
      ? preview.availableOperators
      : (options?.operators ?? []).map((o) => ({ id: o.id, name: o.name }));

  const availableSectors =
    preview?.availableSectors && preview.availableSectors.length > 0
      ? preview.availableSectors
      : (options?.sectors ?? []).map((s) => ({ key: s.id, label: s.name }));

  const availablePipelines =
    preview?.availablePipelines && preview.availablePipelines.length > 0
      ? preview.availablePipelines
      : (options?.pipelines ?? []).map((p) => ({ id: p.id, name: p.name }));

  const availableSources = preview?.availableSources ?? options?.sources ?? [];
  const availableCampaigns = preview?.availableCampaigns ?? options?.campaigns ?? [];

  return (
    <div className="w-full space-y-5">
      {/* CABEÇALHO DO RELATÓRIO */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                <Sparkles className="h-3 w-3" />
                Relatório Executivo
              </span>
              <span className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {reportMeta.badge}
              </span>
              <SystemTooltip content="Também disponível para download em 1 clique via REST API v1 (/api/v1/reports) e ferramenta MCP export_system_report">
                <span className="inline-flex items-center rounded-full border border-border bg-background px-2.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  API / MCP: {reportId}
                </span>
              </SystemTooltip>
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

      {/* 1. FORMATO */}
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
          <p className="text-[11px] text-muted-foreground">{caps.xlsxDescription}</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {(
            [
              {
                id: "xlsx" as const,
                icon: FileSpreadsheet,
                title: "Excel Executivo (.xlsx)",
                tag: "Recomendado",
                desc: "4 abas formatadas, KPIs, AutoFilter, fórmulas e links clicáveis.",
              },
              {
                id: "csv" as const,
                icon: FileText,
                title: "CSV Detalhado (.csv)",
                tag: "UTF-8 + ';'",
                desc: "Base tabular linha a linha pronta para Power BI ou Excel.",
              },
              {
                id: "json" as const,
                icon: FileJson,
                title: "JSON Estruturado (.json)",
                tag: "BI / Automação",
                desc: "Resumo, rankings e registros completos para scripts e integrações.",
              },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = format === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setFormat(item.id)}
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition cursor-pointer ${
                  active
                    ? "border-primary bg-primary/10 shadow-soft"
                    : "border-border bg-background hover:bg-muted/40"
                }`}
              >
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground border border-border"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold text-foreground">{item.title}</span>
                    <span className="rounded-full border border-border bg-muted px-1.5 py-0.2 text-[9px] font-semibold text-muted-foreground">
                      {item.tag}
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-snug">{item.desc}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. PERÍODO E FILTROS */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-[10px] font-extrabold text-primary">
              2
            </span>
            <Filter className="h-3.5 w-3.5 text-primary" />
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
              Período &amp; Filtros
            </h4>
          </div>

          <SystemTooltip content="Restaurar período padrão e limpar todos os filtros">
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Limpar filtros
            </button>
          </SystemTooltip>
        </div>

        {/* Atalhos Rápidos de Período */}
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground/80">
            <Calendar className="h-3.5 w-3.5 text-primary" />
            <span>Atalhos rápidos de período (horário de Brasília)</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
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
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyQuickPeriod(p.id)}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition cursor-pointer ${
                  activePreset === p.id
                    ? "border-primary bg-primary text-primary-foreground shadow-xs"
                    : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/60"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Grade de Filtros */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">Data inicial</label>
            <CrmDatePicker
              value={dateFrom}
              onChange={(val) => {
                setDateFrom(val);
                setOpDays(null);
                setActivePreset("custom");
              }}
              placeholder="Início"
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">Data final</label>
            <CrmDatePicker
              value={dateTo}
              onChange={(val) => {
                setDateTo(val);
                setOpDays(null);
                setActivePreset("custom");
              }}
              placeholder="Fim"
            />
          </div>

          {caps.showScope && (
            <div className="min-w-0 space-y-1.5">
              <label className="block text-[11px] font-semibold text-foreground/80">
                Escopo das transferências
              </label>
              <Select
                value={transferScope}
                onValueChange={(v) => setTransferScope(v as "sdr_and_panel" | "all_transfers")}
              >
                <SelectTrigger className="h-9 w-full bg-background text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="sdr_and_panel">Apenas SDR + Painel SDR</SelectItem>
                  <SelectItem value="all_transfers">Todas as transferências</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {caps.showStalledDays && (
            <div className="min-w-0 space-y-1.5">
              <label className="block text-[11px] font-semibold text-foreground/80">
                Considerar parado a partir de
              </label>
              <Select
                value={String(minStalledDays)}
                onValueChange={(v) => setMinStalledDays(Number(v) || 7)}
              >
                <SelectTrigger className="h-9 w-full bg-background text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="3">≥ 3 dias sem atividade</SelectItem>
                  <SelectItem value="7">≥ 7 dias sem atividade</SelectItem>
                  <SelectItem value="15">≥ 15 dias sem atividade</SelectItem>
                  <SelectItem value="30">≥ 30 dias sem atividade</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {caps.showSector && (
            <div className="min-w-0 space-y-1.5">
              <label className="block text-[11px] font-semibold text-foreground/80">Setor</label>
              <Select value={sectorKey} onValueChange={setSectorKey}>
                <SelectTrigger className="h-9 w-full bg-background text-xs">
                  <SelectValue placeholder="Todos os setores" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_SENTINEL}>Todos os setores</SelectItem>
                  {availableSectors.map((sec) => (
                    <SelectItem key={sec.key} value={sec.key}>
                      {sec.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {caps.showPipeline && (
            <div className="min-w-0 space-y-1.5">
              <label className="block text-[11px] font-semibold text-foreground/80">Funil CRM</label>
              <Select value={pipelineId} onValueChange={setPipelineId}>
                <SelectTrigger className="h-9 w-full bg-background text-xs">
                  <SelectValue placeholder="Todos os funis" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_SENTINEL}>Todos os funis</SelectItem>
                  {availablePipelines.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {caps.showOperator && (
            <div className="min-w-0 space-y-1.5">
              <label className="block text-[11px] font-semibold text-foreground/80">Operador</label>
              <Select value={operatorId} onValueChange={setOperatorId}>
                <SelectTrigger className="h-9 w-full bg-background text-xs">
                  <SelectValue placeholder="Todos os operadores" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_SENTINEL}>Todos os operadores</SelectItem>
                  {availableOperators.map((op) => (
                    <SelectItem key={op.id} value={op.id}>
                      {op.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {caps.showChannel && (
            <div className="min-w-0 space-y-1.5">
              <label className="block text-[11px] font-semibold text-foreground/80">Canal</label>
              <Select
                value={channel}
                onValueChange={(v) =>
                  setChannel(v as "all" | "whatsapp_official" | "whatsapp_baileys" | "site")
                }
              >
                <SelectTrigger className="h-9 w-full bg-background text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos os canais</SelectItem>
                  <SelectItem value="whatsapp_official">WhatsApp Oficial</SelectItem>
                  <SelectItem value="whatsapp_baileys">WhatsApp (Individual)</SelectItem>
                  <SelectItem value="site">Site (Live Chat)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {caps.showSourceCampaign && (
            <>
              <div className="min-w-0 space-y-1.5">
                <label className="block text-[11px] font-semibold text-foreground/80">Fonte</label>
                <Select value={source} onValueChange={setSource}>
                  <SelectTrigger className="h-9 w-full bg-background text-xs">
                    <SelectValue placeholder="Todas as fontes" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_SENTINEL}>Todas as fontes</SelectItem>
                    {availableSources.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <label className="block text-[11px] font-semibold text-foreground/80">Campanha</label>
                <Select value={campaign} onValueChange={setCampaign}>
                  <SelectTrigger className="h-9 w-full bg-background text-xs">
                    <SelectValue placeholder="Todas as campanhas" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_SENTINEL}>Todas as campanhas</SelectItem>
                    {availableCampaigns.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}

          <div className="min-w-0 sm:col-span-2 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">Busca rápida</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={caps.searchPlaceholder}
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

      {/* 3. PRÉVIA CONSOLIDADA & DOWNLOAD */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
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
            <SystemTooltip content="Recalcular prévia com os filtros atuais">
              <button
                type="button"
                onClick={() => void runPreview()}
                disabled={loadingPreview}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-3 py-2 text-xs font-semibold text-foreground hover:bg-muted transition disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingPreview ? "animate-spin text-primary" : ""}`} />
                {previewStale ? "Aplicar filtros" : "Atualizar prévia"}
              </button>
            </SystemTooltip>

            {exporting ? (
              <button
                type="button"
                onClick={() => abortControllerRef.current?.abort()}
                className="inline-flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2 text-xs font-bold text-destructive hover:bg-destructive/15 transition cursor-pointer"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>
                  Gerando... {downloadedBytes > 0 ? `(${formatBytes(downloadedBytes)})` : ""}
                </span>
                <span className="underline ml-1">Cancelar</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleDownload()}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground shadow-soft hover:opacity-95 transition cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Baixar {format.toUpperCase()}</span>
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
            <span>Calculando métricas diretamente do banco de dados...</span>
          </div>
        ) : preview ? (
          <div className="space-y-4">
            {/* KPIs */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
              {preview.kpis.map((kpi) => (
                <div
                  key={kpi.id}
                  className={`rounded-xl border p-3 ${
                    kpi.highlight
                      ? "border-primary/30 bg-primary/5"
                      : "border-border bg-background/70"
                  }`}
                >
                  <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground truncate">
                    {kpi.label}
                  </p>
                  <p
                    className={`mt-1 text-lg font-black truncate ${
                      kpi.highlight ? "text-primary" : "text-foreground"
                    }`}
                  >
                    {kpi.value}
                  </p>
                  {kpi.sublabel && (
                    <p className="text-[10px] text-muted-foreground truncate">{kpi.sublabel}</p>
                  )}
                </div>
              ))}
            </div>

            {/* Ranking Consolidado */}
            {preview.rankingRows.length > 0 && (
              <div className="rounded-xl border border-border bg-background/50 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowRanking((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-muted/40 transition cursor-pointer"
                >
                  <span className="flex items-center gap-2 text-xs font-bold text-foreground">
                    <Table2 className="h-3.5 w-3.5 text-primary" />
                    {preview.rankingTitle}
                  </span>
                  {showRanking ? (
                    <ChevronUp className="h-4 w-4 text-muted-foreground" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-muted-foreground" />
                  )}
                </button>

                {showRanking && (
                  <div className="overflow-x-auto border-t border-border">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-muted/50 text-[10px] uppercase tracking-wider text-muted-foreground">
                        <tr>
                          {preview.rankingColumns.map((col) => (
                            <th
                              key={col.key}
                              className={`px-3 py-2 font-bold ${
                                col.align === "center"
                                  ? "text-center"
                                  : col.align === "right"
                                    ? "text-right"
                                    : "text-left"
                              }`}
                            >
                              {col.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {preview.rankingRows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-muted/30 transition">
                            {preview.rankingColumns.map((col) => (
                              <td
                                key={col.key}
                                className={`px-3 py-2 whitespace-nowrap ${
                                  col.align === "center"
                                    ? "text-center"
                                    : col.align === "right"
                                      ? "text-right"
                                      : "text-left"
                                } ${col.mono ? "font-mono" : ""} ${
                                  col.bold ? "font-bold text-foreground" : "text-foreground/90"
                                }`}
                              >
                                {col.isBadge ? (
                                  <span className="inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                                    {row[col.key]}
                                  </span>
                                ) : (
                                  row[col.key]
                                )}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Amostra Detalhada com Links */}
            <div className="rounded-xl border border-border bg-background/50 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowSample((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-muted/40 transition cursor-pointer"
              >
                <span className="flex items-center gap-2 text-xs font-bold text-foreground">
                  <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
                  {preview.sampleTitle}
                </span>
                {showSample ? (
                  <ChevronUp className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                )}
              </button>

              {showSample && (
                <div className="overflow-x-auto border-t border-border">
                  {preview.sampleRows.length === 0 ? (
                    <div className="p-6 text-center text-xs text-muted-foreground italic">
                      Nenhum registro encontrado para os filtros selecionados.
                    </div>
                  ) : (
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-muted/50 text-[10px] uppercase tracking-wider text-muted-foreground">
                        <tr>
                          {preview.sampleColumns.map((col) => (
                            <th
                              key={col.key}
                              className={`px-3 py-2 font-bold ${
                                col.align === "center"
                                  ? "text-center"
                                  : col.align === "right"
                                    ? "text-right"
                                    : "text-left"
                              }`}
                            >
                              {col.label}
                            </th>
                          ))}
                          <th className="px-3 py-2 font-bold text-right">Links</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {preview.sampleRows.map((row) => (
                          <tr key={row.id} className="hover:bg-muted/30 transition">
                            {preview.sampleColumns.map((col) => (
                              <td
                                key={col.key}
                                className={`px-3 py-2 max-w-[240px] truncate ${
                                  col.align === "center"
                                    ? "text-center"
                                    : col.align === "right"
                                      ? "text-right"
                                      : "text-left"
                                } ${col.mono ? "font-mono text-[10px]" : ""} ${
                                  col.bold ? "font-bold text-foreground" : "text-foreground/90"
                                }`}
                              >
                                {col.isBadge ? (
                                  <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold text-foreground">
                                    {row.cells[col.key]}
                                  </span>
                                ) : (
                                  row.cells[col.key]
                                )}
                              </td>
                            ))}
                            <td className="px-3 py-2 whitespace-nowrap text-right">
                              <div className="inline-flex items-center gap-1.5">
                                {row.links.map((lnk) => (
                                  <SystemTooltip key={lnk.label} content={`Abrir ${lnk.label} em nova aba`}>
                                    <a
                                      href={lnk.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-bold transition ${
                                        lnk.kind === "deal"
                                          ? "border-primary/30 bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground"
                                          : "border-border bg-muted/60 text-foreground hover:bg-muted"
                                      }`}
                                    >
                                      {lnk.kind === "chat" ? (
                                        <MessageCircle className="h-2.5 w-2.5" />
                                      ) : (
                                        <ExternalLink className="h-2.5 w-2.5" />
                                      )}
                                      {lnk.label}
                                    </a>
                                  </SystemTooltip>
                                ))}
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
