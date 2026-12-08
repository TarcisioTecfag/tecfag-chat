import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Filter,
  Loader2,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Search,
  StickyNote,
  Upload,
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
import type { DealReportDateTarget, DealReportPreviewResult } from "@/lib/crm/deals-report-service";

const ALL_SENTINEL = "__all__";
const UNASSIGNED_SENTINEL = "__unassigned__";

type DealStatusKey = "open" | "won" | "lost" | "paused";

const DEAL_STATUS_CHIPS: Array<{ id: DealStatusKey; label: string }> = [
  { id: "open", label: "Em andamento" },
  { id: "won", label: "Ganhas" },
  { id: "lost", label: "Perdidas" },
  { id: "paused", label: "Pausadas" },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatMoneyBrl(value: number): string {
  return (Number(value) || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function parsePastedIdentifiers(rawText: string): string[] {
  if (!rawText.trim()) return [];
  const tokens = rawText
    .split(/[\r\n,;|\t]+/g)
    .map((item) => item.trim())
    .filter(Boolean);
  return Array.from(new Set(tokens));
}

function scoreDealIdentifierColumn(values: string[]): number {
  let score = 0;
  const sample = values.slice(0, 80);
  for (const val of sample) {
    const trimmed = val.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("deal-") || /^[0-9a-f]{24}$/i.test(trimmed)) {
      score += 6;
    } else if (lower.startsWith("conv-") || lower.startsWith("cont-")) {
      score += 4;
    } else if (trimmed.includes("@") && trimmed.includes(".")) {
      score += 2;
    } else {
      const digits = trimmed.replace(/\D/g, "");
      if (
        digits.length === 14 ||
        digits.length === 11 ||
        (digits.length >= 10 && digits.length <= 15)
      ) {
        score += 4;
      }
    }
  }
  return score;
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

interface UploadedSheetData {
  filename: string;
  headers: string[];
  rows: string[][];
  selectedColumnIndex: number;
}

export function CrmDealsReportPanel({
  options,
  reportMeta,
  refreshSignal,
}: {
  options: CrmReportOptionsResponse | null;
  reportMeta: CrmReportCatalogItem;
  refreshSignal: number;
}) {
  const [format, setFormat] = useState<CrmReportExportFormat>("xlsx");

  // Filtros
  const [pipelineId, setPipelineId] = useState<string>(ALL_SENTINEL);
  const [stageSelection, setStageSelection] = useState<string>(ALL_SENTINEL);
  const [statuses, setStatuses] = useState<DealStatusKey[]>([]);
  const [operatorId, setOperatorId] = useState<string>(ALL_SENTINEL);
  const [campaign, setCampaign] = useState<string>(ALL_SENTINEL);
  const [source, setSource] = useState<string>(ALL_SENTINEL);
  const [lossReason, setLossReason] = useState<string>(ALL_SENTINEL);
  const [search, setSearch] = useState<string>("");
  const [dateTarget, setDateTarget] = useState<DealReportDateTarget>("created");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [includeLegacy, setIncludeLegacy] = useState<boolean>(true);
  const [includeTestDeals, setIncludeTestDeals] = useState<boolean>(false);

  // Seções incluídas na extração (todas ligadas por padrão)
  const [includeCustomFields, setIncludeCustomFields] = useState<boolean>(true);
  const [includeNotes, setIncludeNotes] = useState<boolean>(true);
  const [includeActivities, setIncludeActivities] = useState<boolean>(true);
  const [includeFiles, setIncludeFiles] = useState<boolean>(true);
  const [includeProductsAndProposals, setIncludeProductsAndProposals] = useState<boolean>(true);
  const [includeEmailsAndBriefings, setIncludeEmailsAndBriefings] = useState<boolean>(true);
  const [includeContactsAndConversations, setIncludeContactsAndConversations] =
    useState<boolean>(true);
  const [includeEventsHistory, setIncludeEventsHistory] = useState<boolean>(true);

  // Cruzamento com lista externa
  const [showListSection, setShowListSection] = useState<boolean>(false);
  const [pastedIdentifiersText, setPastedIdentifiersText] = useState<string>("");
  const [uploadedSheet, setUploadedSheet] = useState<UploadedSheetData | null>(null);
  const [parsingFile, setParsingFile] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Prévia & Exportação
  const [preview, setPreview] = useState<DealReportPreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string>("");
  const [previewStale, setPreviewStale] = useState<boolean>(false);
  const [showSampleTable, setShowSampleTable] = useState<boolean>(false);

  const [exporting, setExporting] = useState<boolean>(false);
  const [downloadedBytes, setDownloadedBytes] = useState<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const maxIdentifiersLimit = options?.limits?.maxIdentifiers ?? 50_000;
  const xlsxMaxDeals = options?.limits?.xlsxMaxDeals ?? 15_000;
  const xlsxMaxTotalRows = options?.limits?.xlsxMaxDealTotalRows ?? 120_000;

  const combinedIdentifiers = useMemo(() => {
    const set = new Set<string>();
    if (uploadedSheet) {
      const colIdx = uploadedSheet.selectedColumnIndex;
      for (const row of uploadedSheet.rows) {
        const raw = String(row[colIdx] ?? "").trim();
        if (raw) set.add(raw);
      }
    }
    for (const token of parsePastedIdentifiers(pastedIdentifiersText)) {
      set.add(token);
    }
    return Array.from(set);
  }, [uploadedSheet, pastedIdentifiersText]);

  const buildFilterPayload = useCallback(() => {
    const isAllPipelines = pipelineId === ALL_SENTINEL;
    const resolvedStageId =
      !isAllPipelines && stageSelection !== ALL_SENTINEL && !stageSelection.startsWith("name:")
        ? stageSelection
        : null;
    const resolvedStageName =
      isAllPipelines && stageSelection.startsWith("name:") ? stageSelection.slice(5) : null;

    return {
      pipelineId: isAllPipelines ? null : pipelineId,
      stageId: resolvedStageId,
      stageName: resolvedStageName,
      statuses,
      operatorId: operatorId === ALL_SENTINEL ? null : operatorId,
      campaign: campaign === ALL_SENTINEL ? null : campaign,
      source: source === ALL_SENTINEL ? null : source,
      lossReason: lossReason === ALL_SENTINEL ? null : lossReason,
      search: search.trim() || null,
      dateTarget,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      includeLegacy,
      includeTestDeals,
      includeCustomFields,
      includeNotes,
      includeActivities,
      includeFiles,
      includeProductsAndProposals,
      includeEmailsAndBriefings,
      includeContactsAndConversations,
      includeEventsHistory,
      identifiers: combinedIdentifiers.slice(0, maxIdentifiersLimit),
    };
  }, [
    pipelineId,
    stageSelection,
    statuses,
    operatorId,
    campaign,
    source,
    lossReason,
    search,
    dateTarget,
    dateFrom,
    dateTo,
    includeLegacy,
    includeTestDeals,
    includeCustomFields,
    includeNotes,
    includeActivities,
    includeFiles,
    includeProductsAndProposals,
    includeEmailsAndBriefings,
    includeContactsAndConversations,
    includeEventsHistory,
    combinedIdentifiers,
    maxIdentifiersLimit,
  ]);

  const runPreview = useCallback(async () => {
    setLoadingPreview(true);
    setPreviewError("");
    try {
      const res = await fetch("/api/crm/reports/deals/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ filters: buildFilterPayload() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Falha ao calcular prévia das negociações.");
      }
      setPreview(data as DealReportPreviewResult);
      setPreviewStale(false);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "Não foi possível calcular a prévia.");
    } finally {
      setLoadingPreview(false);
    }
  }, [buildFilterPayload]);

  useEffect(() => {
    void runPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  useEffect(() => {
    if (preview) {
      setPreviewStale(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    pipelineId,
    stageSelection,
    statuses,
    operatorId,
    campaign,
    source,
    lossReason,
    search,
    dateTarget,
    dateFrom,
    dateTo,
    includeLegacy,
    includeTestDeals,
    includeCustomFields,
    includeNotes,
    includeActivities,
    includeFiles,
    includeProductsAndProposals,
    includeEmailsAndBriefings,
    includeContactsAndConversations,
    includeEventsHistory,
    combinedIdentifiers,
  ]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const availableStages = useMemo(() => {
    if (!options) return [];
    if (pipelineId === ALL_SENTINEL) {
      return options.distinctStageNames.map((st) => ({
        value: `name:${st.name}`,
        label: `${st.name} (${st.dealsCount.toLocaleString("pt-BR")} em todos os funis)`,
      }));
    }
    const found = options.pipelines.find((p) => p.id === pipelineId);
    if (!found) return [];
    return found.stages.map((st) => ({
      value: st.id,
      label: `${st.name} (${st.dealsCount.toLocaleString("pt-BR")})`,
    }));
  }, [options, pipelineId]);

  const toggleStatus = (statusKey: DealStatusKey) => {
    setStatuses((prev) =>
      prev.includes(statusKey) ? prev.filter((item) => item !== statusKey) : [...prev, statusKey],
    );
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setParsingFile(true);
    try {
      const ext = file.name.split(".").pop()?.toLowerCase() || "";
      if (ext === "txt") {
        const text = await file.text();
        const tokens = parsePastedIdentifiers(text);
        if (tokens.length === 0) {
          toast.error("Nenhum identificador encontrado no arquivo de texto.");
          return;
        }
        setUploadedSheet({
          filename: file.name,
          headers: ["Identificador"],
          rows: tokens.map((t) => [t]),
          selectedColumnIndex: 0,
        });
        setShowListSection(true);
        toast.success(`${tokens.length.toLocaleString("pt-BR")} itens lidos de ${file.name}`);
        return;
      }

      const XLSX = await import("xlsx");
      const arrayBuffer = await file.arrayBuffer();
      const workbook = XLSX.read(arrayBuffer, { type: "array" });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        toast.error("A planilha enviada está vazia.");
        return;
      }
      const worksheet = workbook.Sheets[firstSheetName];
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
        header: 1,
        raw: false,
        defval: "",
      });

      const nonEmptyRows = matrix
        .map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? "").trim()) : []))
        .filter((row) => row.some((cell) => cell.length > 0));

      if (nonEmptyRows.length === 0) {
        toast.error("Nenhuma linha preenchida encontrada na planilha.");
        return;
      }

      const maxCols = nonEmptyRows.reduce((max, row) => Math.max(max, row.length), 0);
      const firstRow = nonEmptyRows[0];
      const firstRowLooksLikeData = firstRow.some((cell) => {
        const lower = cell.toLowerCase();
        const digits = cell.replace(/\D/g, "");
        return (
          lower.startsWith("deal-") ||
          /^[0-9a-f]{24}$/i.test(cell) ||
          digits.length === 14 ||
          (digits.length >= 10 && digits.length <= 15)
        );
      });

      const headers = firstRowLooksLikeData
        ? Array.from({ length: maxCols }, (_, idx) => `Coluna ${idx + 1}`)
        : Array.from({ length: maxCols }, (_, idx) => firstRow[idx] || `Coluna ${idx + 1}`);
      const dataRows = firstRowLooksLikeData ? nonEmptyRows : nonEmptyRows.slice(1);

      if (dataRows.length === 0) {
        toast.error("A planilha contém apenas cabeçalho.");
        return;
      }

      let bestColIdx = 0;
      let bestScore = -1;
      for (let colIdx = 0; colIdx < headers.length; colIdx++) {
        const headerLower = headers[colIdx].toLowerCase();
        let bonus = 0;
        if (/id_rd|rd_deal|deal|negocia/.test(headerLower)) bonus += 20;
        if (/cnpj|cpf|documento/.test(headerLower)) bonus += 16;
        if (/telefone|phone|whats|cel/.test(headerLower)) bonus += 12;
        const colValues = dataRows.map((row) => row[colIdx] || "");
        const colScore = scoreDealIdentifierColumn(colValues) + bonus;
        if (colScore > bestScore) {
          bestScore = colScore;
          bestColIdx = colIdx;
        }
      }

      setUploadedSheet({
        filename: file.name,
        headers,
        rows: dataRows,
        selectedColumnIndex: bestColIdx,
      });
      setShowListSection(true);
      toast.success(
        `Planilha "${file.name}" carregada (${dataRows.length.toLocaleString("pt-BR")} linhas, coluna "${headers[bestColIdx]}").`,
      );
    } catch (err) {
      console.error("[CrmDealsReportPanel] Erro ao ler arquivo:", err);
      toast.error("Não foi possível ler o arquivo. Use .xlsx, .csv ou .txt.");
    } finally {
      setParsingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const clearAllFilters = () => {
    setPipelineId(ALL_SENTINEL);
    setStageSelection(ALL_SENTINEL);
    setStatuses([]);
    setOperatorId(ALL_SENTINEL);
    setCampaign(ALL_SENTINEL);
    setSource(ALL_SENTINEL);
    setLossReason(ALL_SENTINEL);
    setSearch("");
    setDateTarget("created");
    setDateFrom("");
    setDateTo("");
    setIncludeLegacy(true);
    setIncludeTestDeals(false);
    setIncludeCustomFields(true);
    setIncludeNotes(true);
    setIncludeActivities(true);
    setIncludeFiles(true);
    setIncludeProductsAndProposals(true);
    setIncludeEmailsAndBriefings(true);
    setIncludeContactsAndConversations(true);
    setIncludeEventsHistory(true);
    setPastedIdentifiersText("");
    setUploadedSheet(null);
    toast.info("Filtros de negociações redefinidos.");
  };

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (pipelineId !== ALL_SENTINEL) count += 1;
    if (stageSelection !== ALL_SENTINEL) count += 1;
    if (statuses.length > 0) count += 1;
    if (operatorId !== ALL_SENTINEL) count += 1;
    if (campaign !== ALL_SENTINEL) count += 1;
    if (source !== ALL_SENTINEL) count += 1;
    if (lossReason !== ALL_SENTINEL) count += 1;
    if (search.trim()) count += 1;
    if (dateFrom || dateTo) count += 1;
    if (!includeLegacy) count += 1;
    if (includeTestDeals) count += 1;
    if (combinedIdentifiers.length > 0) count += 1;
    return count;
  }, [
    pipelineId,
    stageSelection,
    statuses.length,
    operatorId,
    campaign,
    source,
    lossReason,
    search,
    dateFrom,
    dateTo,
    includeLegacy,
    includeTestDeals,
    combinedIdentifiers.length,
  ]);

  const handleDownload = async (overrideFormat?: CrmReportExportFormat) => {
    const targetFormat = overrideFormat ?? format;
    if (exporting) return;

    if (targetFormat === "xlsx" && preview && !previewStale && !preview.xlsxAllowed) {
      toast.warning(
        `Este recorte possui ${preview.totalDeals.toLocaleString("pt-BR")} negociações (${preview.estimatedXlsxTotalRows.toLocaleString("pt-BR")} linhas totais entre abas). Use CSV para Excel (.csv) ou JSON Completo (.json), ou filtre por funil/período.`,
      );
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setExporting(true);
    setDownloadedBytes(0);

    try {
      const res = await fetch("/api/crm/reports/deals/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        signal: controller.signal,
        body: JSON.stringify({
          format: targetFormat,
          filters: buildFilterPayload(),
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        if (errData.code === "XLSX_DEALS_LIMIT_EXCEEDED") {
          setFormat("csv");
          toast.warning(
            errData.error ||
              "Volume excede o limite seguro para .xlsx. Alterado para CSV para Excel.",
          );
          return;
        }
        throw new Error(errData.error || "Falha ao exportar relatório de negociações.");
      }

      const fallbackName = `relatorio_negociacoes_${new Date().toISOString().slice(0, 10)}.${targetFormat}`;
      const filename =
        res.headers.get("X-Report-Filename") ||
        extractFilenameFromDisposition(res.headers.get("Content-Disposition"), fallbackName);

      const contentType =
        res.headers.get("Content-Type") ||
        (targetFormat === "xlsx"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : targetFormat === "json"
            ? "application/json; charset=utf-8"
            : "text/csv; charset=utf-8");

      let blob: Blob;
      if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const chunks: BlobPart[] = [];
        let totalReceived = 0;
        let lastUiUpdate = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            totalReceived += value.byteLength;
            const now = performance.now();
            if (now - lastUiUpdate > 120) {
              setDownloadedBytes(totalReceived);
              lastUiUpdate = now;
            }
          }
        }
        setDownloadedBytes(totalReceived);
        blob = new Blob(chunks, { type: contentType });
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
        toast.error(err instanceof Error ? err.message : "Erro ao baixar o relatório.");
      }
    } finally {
      setExporting(false);
      abortControllerRef.current = null;
    }
  };

  const isXlsxBlockedByPreview =
    format === "xlsx" && Boolean(preview) && !previewStale && !preview?.xlsxAllowed;

  const sectionToggles: Array<{
    key: string;
    label: string;
    checked: boolean;
    onToggle: () => void;
    tooltip: string;
  }> = [
    {
      key: "cf",
      label: "Campos personalizados",
      checked: includeCustomFields,
      onToggle: () => setIncludeCustomFields((v) => !v),
      tooltip:
        "Inclui todos os campos personalizados da negociação, empresa e contatos já decodificados",
    },
    {
      key: "notes",
      label: "Anotações",
      checked: includeNotes,
      onToggle: () => setIncludeNotes((v) => !v),
      tooltip:
        "Inclui todas as anotações dos cards com autor, data/hora e conteúdo integral (aba dedicada no .xlsx)",
    },
    {
      key: "activities",
      label: "Tarefas e atividades",
      checked: includeActivities,
      onToggle: () => setIncludeActivities((v) => !v),
      tooltip: "Inclui tarefas, reuniões, ligações, prazos, responsáveis e notas de conclusão",
    },
    {
      key: "files",
      label: "Arquivos anexados",
      checked: includeFiles,
      onToggle: () => setIncludeFiles((v) => !v),
      tooltip:
        "Inclui todos os arquivos anexados nos cards com nome, tipo, tamanho, autor, data e link interno",
    },
    {
      key: "products",
      label: "Produtos e propostas",
      checked: includeProductsAndProposals,
      onToggle: () => setIncludeProductsAndProposals((v) => !v),
      tooltip: "Inclui itens/produtos comerciais e propostas geradas na negociação",
    },
    {
      key: "emails",
      label: "E-mails, questionários e frete",
      checked: includeEmailsAndBriefings,
      onToggle: () => setIncludeEmailsAndBriefings((v) => !v),
      tooltip:
        "Inclui histórico de e-mails, questionários/briefings preenchidos e cotações de frete salvas",
    },
    {
      key: "contacts",
      label: "Contatos e conversas",
      checked: includeContactsAndConversations,
      onToggle: () => setIncludeContactsAndConversations((v) => !v),
      tooltip:
        "Inclui todos os contatos participantes (com telefones secundários e cargos) e conversas vinculadas",
    },
    {
      key: "events",
      label: "Histórico de movimentações",
      checked: includeEventsHistory,
      onToggle: () => setIncludeEventsHistory((v) => !v),
      tooltip: "Inclui toda a auditoria imutável de mudanças de etapa, status, valor e responsável",
    },
  ];

  return (
    <div className="w-full space-y-5">
      {/* CABEÇALHO DO RELATÓRIO */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
              <Briefcase className="h-3 w-3" />
              CRM Completo — Dados & Anexos
            </span>
            <span className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
              {reportMeta.badge}
            </span>
          </div>
          <h3 className="text-base sm:text-lg font-extrabold text-foreground">
            {reportMeta.title}
          </h3>
          <p className="text-xs text-muted-foreground leading-relaxed">{reportMeta.description}</p>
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
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            No formato Excel (
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
              .xlsx
            </code>
            ), cada entidade (Negociações, Anotações, Tarefas, Arquivos, Produtos, Propostas,
            E-mails, Questionários, Contatos, Conversas e Histórico) é organizada em sua própria aba
            além de consolidada na aba principal.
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
                  Excel Multi-Abas (.xlsx)
                </span>
              </div>
              {format === "xlsx" && <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />}
            </div>
            <p className="mt-2.5 text-[11px] text-muted-foreground leading-relaxed">
              Planilha relacional com até 12 abas (Negociações + Campos Personalizados, Anotações,
              Tarefas, Arquivos, Produtos, Propostas, E-mails, Contatos, Histórico e Resumo). Ideal
              até {xlsxMaxDeals.toLocaleString("pt-BR")} cards.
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
                  CSV para Excel (.csv)
                </span>
              </div>
              {format === "csv" && <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />}
            </div>
            <p className="mt-2.5 text-[11px] text-muted-foreground leading-relaxed">
              <strong className="text-foreground/90">Streaming ilimitado</strong> UTF-8 BOM (
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
                ;
              </code>
              ). Uma linha por negociação com todas as colunas de campos personalizados, anotações,
              tarefas, arquivos, produtos e histórico consolidados.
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
                  JSON Completo (.json)
                </span>
              </div>
              {format === "json" && <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />}
            </div>
            <p className="mt-2.5 text-[11px] text-muted-foreground leading-relaxed">
              <strong className="text-foreground/90">Streaming ilimitado</strong> com a árvore
              integral de cada negociação (campos personalizados, anotações, atividades, arquivos,
              produtos, propostas, e-mails e eventos). Ideal para BI e backup completo.
            </p>
          </button>
        </div>
      </section>

      {/* 2. FILTROS */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-[10px] font-extrabold text-primary">
              2
            </span>
            <Filter className="h-3.5 w-3.5 text-primary" />
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
              Recorte e Filtros das Negociações
            </h4>
            {activeFiltersCount > 0 && (
              <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                {activeFiltersCount} ativo(s)
              </span>
            )}
          </div>

          {activeFiltersCount > 0 && (
            <button
              type="button"
              onClick={clearAllFilters}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-semibold text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Limpar filtros
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 min-[1800px]:grid-cols-6 gap-3.5">
          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Funil de vendas
            </label>
            <Select
              value={pipelineId}
              onValueChange={(val) => {
                setPipelineId(val);
                setStageSelection(ALL_SENTINEL);
              }}
            >
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue placeholder="Todos os funis" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SENTINEL} className="text-xs">
                  Todos os funis
                </SelectItem>
                {(options?.pipelines ?? []).map((p) => (
                  <SelectItem key={p.id} value={p.id} className="text-xs">
                    {p.name} ({p.dealsCount.toLocaleString("pt-BR")})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Etapa do funil
            </label>
            <Select value={stageSelection} onValueChange={setStageSelection}>
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue placeholder="Todas as etapas" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SENTINEL} className="text-xs">
                  Todas as etapas
                </SelectItem>
                {availableStages.map((st) => (
                  <SelectItem key={st.value} value={st.value} className="text-xs">
                    {st.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Responsável
            </label>
            <Select value={operatorId} onValueChange={setOperatorId}>
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue placeholder="Todos os responsáveis" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SENTINEL} className="text-xs">
                  Todos os responsáveis
                </SelectItem>
                <SelectItem value={UNASSIGNED_SENTINEL} className="text-xs">
                  Sem responsável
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
            <label className="block text-[11px] font-semibold text-foreground/80">Campanha</label>
            <Select value={campaign} onValueChange={setCampaign}>
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue placeholder="Todas as campanhas" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SENTINEL} className="text-xs">
                  Todas as campanhas
                </SelectItem>
                {(options?.campaigns ?? []).map((c) => (
                  <SelectItem key={c} value={c} className="text-xs">
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">Fonte</label>
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue placeholder="Todas as fontes" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SENTINEL} className="text-xs">
                  Todas as fontes
                </SelectItem>
                {(options?.sources ?? []).map((s) => (
                  <SelectItem key={s} value={s} className="text-xs">
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Motivo de perda
            </label>
            <Select value={lossReason} onValueChange={setLossReason}>
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue placeholder="Todos os motivos" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SENTINEL} className="text-xs">
                  Todos os motivos
                </SelectItem>
                {(options?.lossReasons ?? []).map((reason) => (
                  <SelectItem key={reason} value={reason} className="text-xs">
                    {reason}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Busca + Período */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Buscar negociação / empresa / CNPJ
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Título, empresa, CNPJ, telefone ou id_rd"
                className="h-9 w-full rounded-xl border border-border bg-background pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground hover:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/30 transition-colors"
              />
            </div>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Aplicar período por
            </label>
            <Select
              value={dateTarget}
              onValueChange={(v) => setDateTarget(v as DealReportDateTarget)}
            >
              <SelectTrigger className="h-9 text-xs bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="created" className="text-xs">
                  Data de criação
                </SelectItem>
                <SelectItem value="updated" className="text-xs">
                  Última atualização
                </SelectItem>
                <SelectItem value="closed" className="text-xs">
                  Data de fechamento / ganho / perda
                </SelectItem>
                <SelectItem value="last_activity" className="text-xs">
                  Última atividade
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Data inicial (BRT)
            </label>
            <CrmDatePicker
              value={dateFrom || null}
              onChange={(val) => setDateFrom(val || "")}
              placeholder="Desde o início"
              tooltipText="Selecionar data inicial"
              footerPrefix="Início:"
              className="h-9 rounded-xl bg-background"
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <label className="block text-[11px] font-semibold text-foreground/80">
              Data final (BRT)
            </label>
            <CrmDatePicker
              value={dateTo || null}
              onChange={(val) => setDateTo(val || "")}
              placeholder="Até hoje"
              tooltipText="Selecionar data final"
              footerPrefix="Fim:"
              className="h-9 rounded-xl bg-background"
            />
          </div>
        </div>

        {/* Status chips + Legado/Teste */}
        <div className="space-y-2">
          <label className="text-[11px] font-semibold text-foreground/80 block">
            Status da negociação (deixe vazio para incluir todos)
          </label>
          <div className="flex flex-wrap gap-2">
            {DEAL_STATUS_CHIPS.map((item) => {
              const active = statuses.includes(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => toggleStatus(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    active
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  }`}
                >
                  {active && <Check className="h-3.5 w-3.5" />}
                  {item.label}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setIncludeLegacy((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                includeLegacy
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              }`}
            >
              {includeLegacy && <Check className="h-3.5 w-3.5" />}
              Incluir histórico legado (RD)
            </button>

            <button
              type="button"
              onClick={() => setIncludeTestDeals((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                includeTestDeals
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              }`}
            >
              {includeTestDeals && <Check className="h-3.5 w-3.5" />}
              Incluir cards de teste
            </button>
          </div>
        </div>

        <div className="border-t border-border/70" />

        {/* SEÇÕES INCLUÍDAS NA EXTRAÇÃO */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Informações e Abas Incluídas na Extração
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">
                Todas as seções vêm ativadas por padrão para garantir extração 100% completa dos
                dados da negociação.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setIncludeCustomFields(true);
                setIncludeNotes(true);
                setIncludeActivities(true);
                setIncludeFiles(true);
                setIncludeProductsAndProposals(true);
                setIncludeEmailsAndBriefings(true);
                setIncludeContactsAndConversations(true);
                setIncludeEventsHistory(true);
              }}
              className="shrink-0 text-[11px] font-bold text-primary hover:underline cursor-pointer"
            >
              Marcar todas
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {sectionToggles.map((sec) => (
              <SystemTooltip key={sec.key} content={sec.tooltip}>
                <button
                  type="button"
                  onClick={sec.onToggle}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    sec.checked
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  }`}
                >
                  {sec.checked && <Check className="h-3.5 w-3.5" />}
                  {sec.label}
                </button>
              </SystemTooltip>
            ))}
          </div>
        </div>

        <div className="border-t border-border/70" />

        {/* CRUZAMENTO COM BASE EXTERNA */}
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Cruzar com Lista / Planilha Externa (Opcional)
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">
                Importe uma planilha ou cole IDs de negociação (
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
                  deal-...
                </code>
                ), IDs do RD (
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
                  id_rd
                </code>
                ), CNPJs/CPFs, telefones, IDs de conversa ou e-mails.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv,.txt"
                onChange={handleFileUpload}
                className="hidden"
              />
              <SystemTooltip content="Importar coluna de IDs, CNPJs ou telefones de uma planilha">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={parsingFile}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-primary/35 bg-primary/10 px-3 py-1.5 text-xs font-bold text-primary hover:bg-primary/15 transition cursor-pointer disabled:opacity-50"
                >
                  {parsingFile ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  Importar planilha (.xlsx / .csv)
                </button>
              </SystemTooltip>
              <button
                type="button"
                onClick={() => setShowListSection((v) => !v)}
                className="inline-flex items-center gap-1 rounded-xl border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer"
              >
                {showListSection ? "Ocultar" : "Colar lista"}
                {showListSection ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>

          {combinedIdentifiers.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />
                <span>
                  <strong className="text-foreground">
                    {combinedIdentifiers.length.toLocaleString("pt-BR")}
                  </strong>{" "}
                  identificador(es) carregado(s)
                  {uploadedSheet ? ` (${uploadedSheet.filename})` : ""}.
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setUploadedSheet(null);
                  setPastedIdentifiersText("");
                }}
                className="text-[11px] font-bold text-destructive hover:underline cursor-pointer shrink-0"
              >
                Limpar lista
              </button>
            </div>
          )}

          {uploadedSheet && uploadedSheet.headers.length > 1 && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5">
              <span className="text-xs font-semibold text-foreground">
                Coluna da planilha usada para cruzamento:
              </span>
              <div className="w-full sm:w-72 min-w-0">
                <Select
                  value={String(uploadedSheet.selectedColumnIndex)}
                  onValueChange={(val) =>
                    setUploadedSheet((prev) =>
                      prev ? { ...prev, selectedColumnIndex: Number(val) } : null,
                    )
                  }
                >
                  <SelectTrigger className="h-8 text-xs bg-background">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {uploadedSheet.headers.map((header, idx) => (
                      <SelectItem key={`${header}-${idx}`} value={String(idx)} className="text-xs">
                        {header}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {showListSection && (
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-foreground/80 block">
                Colar IDs de negociação, id_rd, CNPJs/CPFs, telefones ou e-mails (um por linha ou
                separados por vírgula/ponto-e-vírgula)
              </label>
              <textarea
                rows={4}
                value={pastedIdentifiersText}
                onChange={(e) => setPastedIdentifiersText(e.target.value)}
                placeholder={
                  "deal-1796044395725-c16250\n6a5e78fd9ff4d2001d8ac4fb\n14.050.364/0001-90"
                }
                className="w-full rounded-xl border border-border bg-background p-3 font-mono text-xs text-foreground placeholder:text-muted-foreground hover:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/30 resize-y transition-colors"
              />
            </div>
          )}
        </div>
      </section>

      {/* 3. PRÉVIA E DOWNLOAD */}
      <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-[10px] font-extrabold text-primary">
                3
              </span>
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
                Prévia, Contagens e Exportação
              </h4>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Veja exatamente quantas negociações, campos personalizados, anotações, arquivos e
              eventos serão extraídos.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void runPreview()}
            disabled={loadingPreview}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
              previewStale
                ? "border-primary bg-primary/10 text-primary hover:bg-primary/15"
                : "border-border bg-background text-foreground hover:bg-muted"
            }`}
          >
            {loadingPreview ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {previewStale ? "Recalcular prévia" : "Atualizar prévia"}
          </button>
        </div>

        {previewError && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{previewError}</span>
          </div>
        )}

        {preview && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
              <div className="min-w-0 rounded-xl border border-border bg-background/70 p-4">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Negociações
                </span>
                <p className="mt-1 text-xl font-extrabold text-primary">
                  {preview.totalDeals.toLocaleString("pt-BR")}
                </p>
                <span className="text-[10px] text-muted-foreground">
                  {preview.statusBreakdown.open.toLocaleString("pt-BR")} abertas ·{" "}
                  {preview.statusBreakdown.won.toLocaleString("pt-BR")} ganhas ·{" "}
                  {preview.statusBreakdown.lost.toLocaleString("pt-BR")} perdidas
                </span>
              </div>

              <div className="min-w-0 rounded-xl border border-border bg-background/70 p-4">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Valor Total
                </span>
                <p className="mt-1 text-base font-extrabold text-foreground truncate">
                  {formatMoneyBrl(preview.totalValue)}
                </p>
                <span className="text-[10px] text-muted-foreground">
                  {preview.customFieldDefinitionsCount} campo(s) personalizado(s) ativo(s)
                </span>
              </div>

              <div className="min-w-0 rounded-xl border border-border bg-background/70 p-4">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Anotações · Tarefas · Arquivos
                </span>
                <p className="mt-1 text-sm font-bold text-foreground">
                  {preview.subEntityCounts.notes.toLocaleString("pt-BR")}{" "}
                  <span className="text-muted-foreground font-normal">·</span>{" "}
                  {preview.subEntityCounts.activities.toLocaleString("pt-BR")}{" "}
                  <span className="text-muted-foreground font-normal">·</span>{" "}
                  {preview.subEntityCounts.files.toLocaleString("pt-BR")}
                </p>
                <span className="text-[10px] text-muted-foreground">
                  {preview.subEntityCounts.contacts.toLocaleString("pt-BR")} contatos ·{" "}
                  {preview.subEntityCounts.conversations.toLocaleString("pt-BR")} conversas
                </span>
              </div>

              <div className="min-w-0 rounded-xl border border-border bg-background/70 p-4">
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Produtos · Propostas · Eventos
                </span>
                <p className="mt-1 text-sm font-bold text-foreground">
                  {preview.subEntityCounts.products.toLocaleString("pt-BR")}{" "}
                  <span className="text-muted-foreground font-normal">·</span>{" "}
                  {preview.subEntityCounts.proposals.toLocaleString("pt-BR")}{" "}
                  <span className="text-muted-foreground font-normal">·</span>{" "}
                  {preview.subEntityCounts.events.toLocaleString("pt-BR")}
                </p>
                <span className="text-[10px] text-muted-foreground">
                  {preview.subEntityCounts.emails.toLocaleString("pt-BR")} e-mails ·{" "}
                  {preview.subEntityCounts.questionnaires.toLocaleString("pt-BR")} briefings
                </span>
              </div>
            </div>

            {isXlsxBlockedByPreview && (
              <div className="rounded-xl border border-warning/35 bg-warning/10 p-4 text-xs space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-warning" />
                  <div className="min-w-0 space-y-1">
                    <p className="font-bold text-warning">
                      Volume acima do limite seguro para Excel multi-abas (.xlsx)
                    </p>
                    <p className="leading-relaxed text-foreground/90">
                      Este recorte soma{" "}
                      <strong>{preview.totalDeals.toLocaleString("pt-BR")}</strong> negociações e{" "}
                      <strong>{preview.estimatedXlsxTotalRows.toLocaleString("pt-BR")}</strong>{" "}
                      linhas entre todas as abas (limite seguro .xlsx:{" "}
                      {xlsxMaxDeals.toLocaleString("pt-BR")} cards /{" "}
                      {xlsxMaxTotalRows.toLocaleString("pt-BR")} linhas). Use{" "}
                      <strong>CSV para Excel (.csv)</strong> ou{" "}
                      <strong>JSON Completo (.json)</strong> em streaming ilimitado, ou filtre por
                      um funil/período específico para baixar em{" "}
                      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
                        .xlsx
                      </code>
                      .
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pl-6">
                  <button
                    type="button"
                    onClick={() => setFormat("csv")}
                    className="rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer"
                  >
                    Usar CSV para Excel (.csv)
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormat("json")}
                    className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted transition cursor-pointer"
                  >
                    Usar JSON Completo (.json)
                  </button>
                </div>
              </div>
            )}

            {preview.sampleRows.length > 0 && (
              <div className="w-full min-w-0 rounded-xl border border-border bg-background/50 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowSampleTable((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-xs font-bold text-foreground hover:bg-muted/40 transition cursor-pointer"
                >
                  <span className="truncate">
                    Amostra das negociações no recorte ({preview.sampleRows.length} mais recentes)
                  </span>
                  {showSampleTable ? (
                    <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                  )}
                </button>

                {showSampleTable && (
                  <div className="w-full overflow-x-auto border-t border-border">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-muted/50 text-muted-foreground uppercase text-[10px]">
                        <tr>
                          <th className="px-3 py-2 font-bold">Negociação</th>
                          <th className="px-3 py-2 font-bold">Funil / Etapa</th>
                          <th className="px-3 py-2 font-bold">Status</th>
                          <th className="px-3 py-2 font-bold">Valor</th>
                          <th className="px-3 py-2 font-bold">Responsável</th>
                          <th className="px-3 py-2 font-bold">Dados Vinculados</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {preview.sampleRows.map((row) => (
                          <tr key={row.dealId} className="hover:bg-muted/20">
                            <td className="px-3 py-2">
                              <div className="font-semibold text-foreground max-w-[220px] lg:max-w-xs xl:max-w-md 2xl:max-w-lg truncate">
                                {row.title}
                              </div>
                              <div className="font-mono text-[10px] text-muted-foreground">
                                {row.accountName || row.dealId}
                              </div>
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <div className="font-medium text-foreground">{row.pipelineName}</div>
                              <div className="text-[10px] text-muted-foreground">
                                {row.stageName}
                              </div>
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span className="rounded-md bg-muted px-2 py-0.5 font-semibold text-foreground">
                                {row.statusLabel}
                              </span>
                            </td>
                            <td className="px-3 py-2 font-mono whitespace-nowrap">
                              {formatMoneyBrl(row.value)}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                              {row.operatorName || "—"}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                                <span className="inline-flex items-center gap-0.5">
                                  <Database className="h-3 w-3" /> {row.customFieldsCount} campos
                                </span>
                                <span className="inline-flex items-center gap-0.5">
                                  <StickyNote className="h-3 w-3" /> {row.notesCount} notas
                                </span>
                                <span className="inline-flex items-center gap-0.5">
                                  <Paperclip className="h-3 w-3" /> {row.filesCount} arqs
                                </span>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* RODAPÉ DE EXPORTAÇÃO */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-border pt-4">
          <div className="min-w-0 flex-1 text-[11px] text-muted-foreground leading-relaxed">
            {exporting ? (
              <span className="inline-flex items-center gap-2 font-semibold text-primary">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                Extraindo negociações completas ({format.toUpperCase()})...{" "}
                {downloadedBytes > 0
                  ? `${formatBytes(downloadedBytes)} recebidos`
                  : "consultando banco"}
              </span>
            ) : (
              <span>
                Inclui todos os campos padrão, campos personalizados decodificados, empresa,
                contatos, anotações, tarefas, arquivos, produtos, propostas, e-mails, briefings,
                frete, conversas e histórico de eventos.
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
            {exporting && (
              <button
                type="button"
                onClick={() => abortControllerRef.current?.abort()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs font-bold text-destructive hover:bg-destructive/15 transition cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                Cancelar
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleDownload()}
              disabled={exporting || isXlsxBlockedByPreview}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-xs font-bold text-primary-foreground shadow-soft hover:opacity-90 transition cursor-pointer disabled:opacity-50"
            >
              {exporting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              {exporting
                ? "Exportando..."
                : format === "xlsx"
                  ? "Baixar Excel Multi-Abas (.xlsx)"
                  : format === "csv"
                    ? "Baixar CSV para Excel (.csv)"
                    : "Baixar JSON Completo (.json)"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
