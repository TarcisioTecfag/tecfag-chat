import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Award,
  Bot,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Database,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Filter,
  Loader2,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  TrendingUp,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useChat } from "@/hooks/useChatState";
import { getAiPersona } from "@/lib/ai-persona";
import { SystemTooltip } from "@/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CrmDatePicker } from "./CrmDatePicker";
import { CrmDealsReportPanel } from "./CrmDealsReportPanel";
import { CrmRodizioTransfersReportPanel } from "./CrmRodizioTransfersReportPanel";
import { CrmExecutiveReportPanel } from "./CrmExecutiveReportPanel";
import type { ExecutiveReportId } from "@/lib/crm/excel-report-kit";
import type {
  ConversationReportChannelFilter,
  ConversationReportDateTarget,
  ConversationReportPreviewResult,
  CrmReportExportFormat,
  CrmReportId,
  CrmReportOptionsResponse,
} from "@/lib/crm/reports-service";

const EXECUTIVE_REPORT_ID_SET = new Set<string>([
  "post_transfer_sla",
  "triage_funnel_hitl",
  "marketing_attribution_roi",
  "quality_nps_recurrences",
  "stalled_pipeline_followup",
]);

function isExecutiveReport(id: CrmReportId): id is ExecutiveReportId {
  return EXECUTIVE_REPORT_ID_SET.has(id);
}

function renderReportIcon(reportId: CrmReportId) {
  switch (reportId) {
    case "deals_full_export":
      return <Briefcase className="h-4 w-4" />;
    case "rodizio_transfers":
      return <ArrowRightLeft className="h-4 w-4" />;
    case "post_transfer_sla":
      return <Clock className="h-4 w-4" />;
    case "triage_funnel_hitl":
      return <Bot className="h-4 w-4" />;
    case "marketing_attribution_roi":
      return <TrendingUp className="h-4 w-4" />;
    case "quality_nps_recurrences":
      return <Award className="h-4 w-4" />;
    case "stalled_pipeline_followup":
      return <AlertOctagon className="h-4 w-4" />;
    default:
      return <MessageSquareText className="h-4 w-4" />;
  }
}

const ALL_SENTINEL = "__all__";
const UNASSIGNED_SENTINEL = "__unassigned__";

type QueueStateKey = "automacao" | "fila" | "meus" | "finalizados";
type SenderTypeKey = "client" | "agent" | "bot" | "system";

const QUEUE_STATE_OPTIONS: Array<{ id: QueueStateKey; label: string }> = [
  { id: "automacao", label: "Automação (IA)" },
  { id: "fila", label: "Na Fila" },
  { id: "meus", label: "Em Atendimento" },
  { id: "finalizados", label: "Finalizados" },
];

const CHANNEL_OPTIONS: Array<{ id: ConversationReportChannelFilter; label: string }> = [
  { id: "all", label: "Todos os canais" },
  { id: "whatsapp_official", label: "WhatsApp Oficial" },
  { id: "whatsapp_baileys", label: "WhatsApp (Conexão Individual)" },
  { id: "site", label: "Site (Live Chat)" },
];

const DEAL_STATUS_OPTIONS: Array<{
  id: "all" | "open" | "won" | "lost" | "paused";
  label: string;
}> = [
  { id: "all", label: "Qualquer status" },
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

function parsePastedIdentifiers(rawText: string): string[] {
  if (!rawText.trim()) return [];
  const tokens = rawText
    .split(/[\r\n,;|\t]+/g)
    .map((item) => item.trim())
    .filter(Boolean);
  return Array.from(new Set(tokens));
}

function scoreIdentifierColumn(values: string[]): number {
  let score = 0;
  const sample = values.slice(0, 80);
  for (const val of sample) {
    const trimmed = val.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("conv-") || lower.startsWith("cont-") || lower.startsWith("deal-")) {
      score += 5;
    } else if (/^[0-9a-f]{24}$/i.test(trimmed)) {
      score += 3;
    } else if (trimmed.includes("@") && trimmed.includes(".")) {
      score += 2;
    } else {
      const digits = trimmed.replace(/\D/g, "");
      if (digits.length >= 10 && digits.length <= 15) {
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

export function CrmReportsModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { tenant } = useChat();
  const fallbackPersona = getAiPersona(tenant || "valem");

  const [selectedReportId, setSelectedReportId] = useState<CrmReportId>(
    "conversations_full_history",
  );
  const [dealsRefreshSignal, setDealsRefreshSignal] = useState(0);
  const [rodizioRefreshSignal, setRodizioRefreshSignal] = useState(0);
  const [executiveRefreshSignal, setExecutiveRefreshSignal] = useState(0);
  const [options, setOptions] = useState<CrmReportOptionsResponse | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [optionsError, setOptionsError] = useState("");

  // Formato escolhido
  const [format, setFormat] = useState<CrmReportExportFormat>("xlsx");

  // Filtros de CRM
  const [pipelineId, setPipelineId] = useState<string>(ALL_SENTINEL);
  const [stageSelection, setStageSelection] = useState<string>(ALL_SENTINEL);
  const [dealStatus, setDealStatus] = useState<"all" | "open" | "won" | "lost" | "paused">("all");
  const [campaign, setCampaign] = useState<string>(ALL_SENTINEL);
  const [source, setSource] = useState<string>(ALL_SENTINEL);
  const [dealQuery, setDealQuery] = useState<string>("");
  const [onlyWithDeals, setOnlyWithDeals] = useState<boolean>(false);

  // Filtros de conversa e período
  const [channel, setChannel] = useState<ConversationReportChannelFilter>("all");
  const [queueStates, setQueueStates] = useState<QueueStateKey[]>([]);
  const [operatorId, setOperatorId] = useState<string>(ALL_SENTINEL);
  const [sectorId, setSectorId] = useState<string>(ALL_SENTINEL);
  const [search, setSearch] = useState<string>("");
  const [dateTarget, setDateTarget] = useState<ConversationReportDateTarget>("message");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");

  // Conteúdo de mensagens
  const [selectedSenderTypes, setSelectedSenderTypes] = useState<SenderTypeKey[]>([
    "client",
    "agent",
    "bot",
    "system",
  ]);
  const [includeInternalNotes, setIncludeInternalNotes] = useState<boolean>(true);
  const [includeEmptyConversations, setIncludeEmptyConversations] = useState<boolean>(false);

  // Lista de leads para cruzar (colar ou importar arquivo)
  const [showListSection, setShowListSection] = useState<boolean>(false);
  const [pastedIdentifiersText, setPastedIdentifiersText] = useState<string>("");
  const [uploadedSheet, setUploadedSheet] = useState<UploadedSheetData | null>(null);
  const [parsingFile, setParsingFile] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Prévia e download
  const [preview, setPreview] = useState<ConversationReportPreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string>("");
  const [showSampleTable, setShowSampleTable] = useState<boolean>(false);
  const [previewStale, setPreviewStale] = useState<boolean>(false);

  const [exporting, setExporting] = useState<boolean>(false);
  const [downloadedBytes, setDownloadedBytes] = useState<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const aiPersonaName = options?.aiPersonaName || fallbackPersona.name;

  // Extrai lista consolidada de identificadores (planilha importada + texto colado)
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

  const maxIdentifiersLimit = options?.limits?.maxIdentifiers ?? 50_000;
  const xlsxMaxRows = options?.limits?.xlsxMaxRows ?? 100_000;

  // Monta payload de filtros para API
  const buildFilterPayload = useCallback(() => {
    const isAllPipelines = pipelineId === ALL_SENTINEL;
    const resolvedStageId =
      !isAllPipelines && stageSelection !== ALL_SENTINEL && !stageSelection.startsWith("name:")
        ? stageSelection
        : null;
    const resolvedStageName =
      isAllPipelines && stageSelection.startsWith("name:") ? stageSelection.slice(5) : null;

    const allSendersSelected = selectedSenderTypes.length === 4;
    const includeSystemMessages = selectedSenderTypes.includes("system");

    return {
      pipelineId: isAllPipelines ? null : pipelineId,
      stageId: resolvedStageId,
      stageName: resolvedStageName,
      dealStatus,
      campaign: campaign === ALL_SENTINEL ? null : campaign,
      source: source === ALL_SENTINEL ? null : source,
      dealQuery: dealQuery.trim() || null,
      onlyWithDeals,
      queueStates,
      channel,
      operatorId: operatorId === ALL_SENTINEL ? null : operatorId,
      sectorId: sectorId === ALL_SENTINEL ? null : sectorId,
      search: search.trim() || null,
      dateTarget,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      senderTypes: allSendersSelected ? [] : selectedSenderTypes,
      includeInternalNotes,
      includeSystemMessages,
      includeEmptyConversations,
      includeTestContacts: false,
      identifiers: combinedIdentifiers.slice(0, maxIdentifiersLimit),
    };
  }, [
    pipelineId,
    stageSelection,
    dealStatus,
    campaign,
    source,
    dealQuery,
    onlyWithDeals,
    queueStates,
    channel,
    operatorId,
    sectorId,
    search,
    dateTarget,
    dateFrom,
    dateTo,
    selectedSenderTypes,
    includeInternalNotes,
    includeEmptyConversations,
    combinedIdentifiers,
    maxIdentifiersLimit,
  ]);

  const loadOptions = useCallback(async (): Promise<CrmReportOptionsResponse | null> => {
    setLoadingOptions(true);
    setOptionsError("");
    try {
      const res = await fetch("/api/crm/reports/options", { credentials: "include" });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Não foi possível carregar as opções de relatórios.");
      }
      const data: CrmReportOptionsResponse = await res.json();
      setOptions(data);
      return data;
    } catch (err) {
      setOptionsError(
        err instanceof Error ? err.message : "Erro ao carregar opções de relatórios.",
      );
      return null;
    } finally {
      setLoadingOptions(false);
    }
  }, []);

  const runPreview = useCallback(
    async (overrideFilters?: ReturnType<typeof buildFilterPayload>) => {
      setLoadingPreview(true);
      setPreviewError("");
      try {
        const filtersPayload = overrideFilters ?? buildFilterPayload();
        const res = await fetch("/api/crm/reports/conversations/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ filters: filtersPayload }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Falha ao calcular prévia do relatório.");
        }
        const previewResult = data as ConversationReportPreviewResult;
        setPreview(previewResult);
        setPreviewStale(false);
      } catch (err) {
        setPreviewError(err instanceof Error ? err.message : "Não foi possível calcular a prévia.");
      } finally {
        setLoadingPreview(false);
      }
    },
    [buildFilterPayload],
  );

  // Carrega opções + prévia inicial respeitando permissões do catálogo ao abrir o modal
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void loadOptions().then((loaded) => {
      if (cancelled || !loaded) return;
      const allowed = loaded.allowedReportIds?.length
        ? loaded.allowedReportIds
        : loaded.reports.map((r) => r.id);
      let effectiveReportId = selectedReportId;
      if (allowed.length > 0 && !allowed.includes(effectiveReportId)) {
        effectiveReportId = allowed[0];
        setSelectedReportId(effectiveReportId);
      }
      if (effectiveReportId === "conversations_full_history") {
        void runPreview();
      } else if (effectiveReportId === "deals_full_export") {
        setDealsRefreshSignal((prev) => prev + 1);
      } else if (effectiveReportId === "rodizio_transfers") {
        setRodizioRefreshSignal((prev) => prev + 1);
      } else if (isExecutiveReport(effectiveReportId)) {
        setExecutiveRefreshSignal((prev) => prev + 1);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handleSelectReport = useCallback(
    (reportId: CrmReportId) => {
      setSelectedReportId(reportId);
      if (reportId === "conversations_full_history" && !preview && !loadingPreview) {
        void runPreview();
      }
    },
    [preview, loadingPreview, runPreview],
  );

  // Marca a prévia como desatualizada sempre que filtros mudarem
  useEffect(() => {
    if (preview) {
      setPreviewStale(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    pipelineId,
    stageSelection,
    dealStatus,
    campaign,
    source,
    dealQuery,
    onlyWithDeals,
    queueStates,
    channel,
    operatorId,
    sectorId,
    search,
    dateTarget,
    dateFrom,
    dateTo,
    selectedSenderTypes,
    includeInternalNotes,
    includeEmptyConversations,
    combinedIdentifiers,
  ]);

  // Cancela eventual download em andamento ao desmontar ou fechar
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Etapas disponíveis conforme o funil selecionado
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

  const handlePipelineChange = (nextPipeline: string) => {
    setPipelineId(nextPipeline);
    setStageSelection(ALL_SENTINEL);
  };

  const toggleQueueState = (state: QueueStateKey) => {
    setQueueStates((prev) =>
      prev.includes(state) ? prev.filter((item) => item !== state) : [...prev, state],
    );
  };

  const toggleSenderType = (sender: SenderTypeKey) => {
    setSelectedSenderTypes((prev) => {
      if (prev.includes(sender)) {
        if (prev.length === 1) {
          toast.info("Mantenha pelo menos um tipo de remetente selecionado.");
          return prev;
        }
        return prev.filter((item) => item !== sender);
      }
      return [...prev, sender];
    });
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
          toast.error("Nenhum telefone ou ID encontrado no arquivo de texto.");
          return;
        }
        setUploadedSheet({
          filename: file.name,
          headers: ["Identificador"],
          rows: tokens.map((t) => [t]),
          selectedColumnIndex: 0,
        });
        setShowListSection(true);
        toast.success(
          `${tokens.length.toLocaleString("pt-BR")} identificadores lidos de ${file.name}`,
        );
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
      // Detecta se a primeira linha é cabeçalho ou já é um dado
      const firstRowLooksLikeData = firstRow.some((cell) => {
        const lower = cell.toLowerCase();
        const digits = cell.replace(/\D/g, "");
        return (
          lower.startsWith("conv-") ||
          lower.startsWith("cont-") ||
          lower.startsWith("deal-") ||
          (digits.length >= 10 && digits.length <= 15)
        );
      });

      const headers = firstRowLooksLikeData
        ? Array.from({ length: maxCols }, (_, idx) => `Coluna ${idx + 1}`)
        : Array.from({ length: maxCols }, (_, idx) => firstRow[idx] || `Coluna ${idx + 1}`);
      const dataRows = firstRowLooksLikeData ? nonEmptyRows : nonEmptyRows.slice(1);

      if (dataRows.length === 0) {
        toast.error("A planilha contém apenas cabeçalho e nenhuma linha de dados.");
        return;
      }

      let bestColIdx = 0;
      let bestScore = -1;
      for (let colIdx = 0; colIdx < headers.length; colIdx++) {
        const headerLower = headers[colIdx].toLowerCase();
        let bonus = 0;
        if (/telefone|phone|whats|cel|fone|numero|número/.test(headerLower)) bonus += 15;
        if (/conversa|conversation/.test(headerLower)) bonus += 20;
        if (/id_rd|rd_deal|deal|contato|contact/.test(headerLower)) bonus += 10;
        const colValues = dataRows.map((row) => row[colIdx] || "");
        const colScore = scoreIdentifierColumn(colValues) + bonus;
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
      console.error("[CrmReportsModal] Erro ao ler arquivo de leads:", err);
      toast.error("Não foi possível ler o arquivo. Use .xlsx, .csv ou .txt.");
    } finally {
      setParsingFile(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const clearAllFilters = () => {
    setPipelineId(ALL_SENTINEL);
    setStageSelection(ALL_SENTINEL);
    setDealStatus("all");
    setCampaign(ALL_SENTINEL);
    setSource(ALL_SENTINEL);
    setDealQuery("");
    setOnlyWithDeals(false);
    setChannel("all");
    setQueueStates([]);
    setOperatorId(ALL_SENTINEL);
    setSectorId(ALL_SENTINEL);
    setSearch("");
    setDateTarget("message");
    setDateFrom("");
    setDateTo("");
    setSelectedSenderTypes(["client", "agent", "bot", "system"]);
    setIncludeInternalNotes(true);
    setIncludeEmptyConversations(false);
    setPastedIdentifiersText("");
    setUploadedSheet(null);
    toast.info("Filtros redefinidos.");
  };

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (pipelineId !== ALL_SENTINEL) count += 1;
    if (stageSelection !== ALL_SENTINEL) count += 1;
    if (dealStatus !== "all") count += 1;
    if (campaign !== ALL_SENTINEL) count += 1;
    if (source !== ALL_SENTINEL) count += 1;
    if (dealQuery.trim()) count += 1;
    if (onlyWithDeals) count += 1;
    if (channel !== "all") count += 1;
    if (queueStates.length > 0) count += 1;
    if (operatorId !== ALL_SENTINEL) count += 1;
    if (sectorId !== ALL_SENTINEL) count += 1;
    if (search.trim()) count += 1;
    if (dateFrom || dateTo) count += 1;
    if (selectedSenderTypes.length < 4) count += 1;
    if (!includeInternalNotes) count += 1;
    if (includeEmptyConversations) count += 1;
    if (combinedIdentifiers.length > 0) count += 1;
    return count;
  }, [
    pipelineId,
    stageSelection,
    dealStatus,
    campaign,
    source,
    dealQuery,
    onlyWithDeals,
    channel,
    queueStates,
    operatorId,
    sectorId,
    search,
    dateFrom,
    dateTo,
    selectedSenderTypes,
    includeInternalNotes,
    includeEmptyConversations,
    combinedIdentifiers.length,
  ]);

  const handleDownloadReport = async (overrideFormat?: CrmReportExportFormat) => {
    const targetFormat = overrideFormat ?? format;
    if (exporting) return;

    if (targetFormat === "xlsx" && preview && !previewStale && !preview.xlsxAllowed) {
      toast.warning(
        `Este recorte possui ${preview.totalExportRows.toLocaleString("pt-BR")} linhas (acima do limite seguro de ${xlsxMaxRows.toLocaleString("pt-BR")} para .xlsx). Use CSV para Excel (.csv) ou JSON (.json).`,
      );
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setExporting(true);
    setDownloadedBytes(0);

    try {
      const res = await fetch("/api/crm/reports/conversations/export", {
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
        if (errData.code === "XLSX_ROW_LIMIT_EXCEEDED") {
          setFormat("csv");
          toast.warning(
            errData.error || "Volume excede o limite de .xlsx. Alterado para CSV para Excel.",
          );
          return;
        }
        throw new Error(errData.error || "Falha ao exportar relatório.");
      }

      const fallbackName = `relatorio_conversas_${new Date().toISOString().slice(0, 10)}.${targetFormat}`;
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

  const handleCancelDownload = () => {
    abortControllerRef.current?.abort();
  };

  if (!isOpen) return null;

  const catalogReports = options?.reports ?? [
    {
      id: "conversations_full_history" as CrmReportId,
      title: "Histórico Completo de Conversas e Mensagens",
      shortTitle: "Histórico de Conversas",
      description: `Exportação direta do banco de dados sem o limite de 200 mensagens da API. Traz 100% das mensagens cronológicas de cada conversa com data/hora, quem mandou (Lead, Vendedor, ${aiPersonaName} ou Sistema), texto completo, ID da conversa, telefone e nome do lead.`,
      badge: "Sem limite de 200 msgs",
      supportedFormats: ["xlsx", "csv", "json"] as CrmReportExportFormat[],
    },
    {
      id: "deals_full_export" as CrmReportId,
      title: "Extração Completa de Negociações do CRM",
      shortTitle: "Negociações do CRM",
      description:
        "Extração integral de cada negociação do CRM: dados padrão, empresa, contatos, campos personalizados decodificados, todas as anotações, tarefas/atividades, arquivos anexados (com link interno), produtos, propostas, e-mails, questionários, cotações de frete, conversas vinculadas e histórico completo de movimentações.",
      badge: "Campos, Notas e Arquivos",
      supportedFormats: ["xlsx", "csv", "json"] as CrmReportExportFormat[],
    },
    {
      id: "rodizio_transfers" as CrmReportId,
      title: `Relatório Completo de Transferências do Rodízio & SDR (${aiPersonaName})`,
      shortTitle: "Transferências do Rodízio",
      description:
        "Auditoria completa e definitiva de todos os leads transferidos no período (não apenas os em atendimento atual): cliente, telefone, empresa, máquina de interesse, fonte e campanha do card CRM, operador destino, setor do operador, SDR que aprovou/transferiu, evolução diária por operador e links clicáveis do Card CRM, Conversa e Triagem em planilha Excel formatada com resumo executivo.",
      badge: "Excel Executivo + Links",
      supportedFormats: ["xlsx", "csv", "json"] as CrmReportExportFormat[],
    },
    {
      id: "post_transfer_sla" as CrmReportId,
      title: "SLA Pós-Transferência & Leads Sem Resposta (h=0)",
      shortTitle: "SLA Pós-Transf. & h=0",
      description:
        "Mede o tempo real de 1ª resposta humana (corrido e horário comercial 08h–18h) após cada transferência do rodízio, destaca a fila prioritária de leads no vácuo (h=0), alerta janelas Meta 24h expirando/expiradas e entrega ranking por operador/setor com links clicáveis.",
      badge: "Fila h=0 + Meta 24h",
      supportedFormats: ["xlsx", "csv", "json"] as CrmReportExportFormat[],
    },
    {
      id: "triage_funnel_hitl" as CrmReportId,
      title: `Funil de Triagem IA & Assertividade HITL (${aiPersonaName})`,
      shortTitle: "Funil Triagem IA & HITL",
      description:
        "Funil completo de triagens engajadas (WhatsApp + Site, separando outbound frio): conversão por desfecho, assertividade HITL (Setor, Linha e Operador sugeridos pela IA vs. aprovação do SDR), completude média, motivos de auto-descarte/abandono e ponte Site → WhatsApp.",
      badge: "IA × SDR + Funil Real",
      supportedFormats: ["xlsx", "csv", "json"] as CrmReportExportFormat[],
    },
    {
      id: "marketing_attribution_roi" as CrmReportId,
      title: "Atribuição de Marketing & ROI por Fonte / Campanha",
      shortTitle: "Marketing & ROI",
      description:
        "Funil ponta a ponta por Fonte × Campanha × UTM: leads gerados, classificação Semi × Personnalité, propostas emitidas, pipeline aberto, vendas ganhas (R$), ticket médio, máquina mais pedida e resumo de deduplicações RD × WhatsApp.",
      badge: "Fonte × Campanha × R$",
      supportedFormats: ["xlsx", "csv", "json"] as CrmReportExportFormat[],
    },
    {
      id: "quality_nps_recurrences" as CrmReportId,
      title: "Qualidade, NPS Implícito IA & Matriz Máquina × Recorrências",
      shortTitle: "Qualidade, NPS & Máquinas",
      description:
        "Planilha executiva manipulável em Excel complementar ao Deck 1:1: ranking de Índice NPS IA e Score QA por operador/setor, base completa de atendimentos auditados (com status Visto/Pendente e links), Matriz Máquina × Recorrência e consolidação de Peças Faltantes.",
      badge: "NPS + Matriz + Peças",
      supportedFormats: ["xlsx", "csv", "json"] as CrmReportExportFormat[],
    },
    {
      id: "stalled_pipeline_followup" as CrmReportId,
      title: "Carteira Parada & Disciplina de Follow-up",
      shortTitle: "Carteira Parada & Tarefas",
      description:
        "Auditoria completa da carteira aberta: cards parados há X+ dias sem atividade no CRM ou chat, valor em risco (R$), cards sem próxima tarefa agendada, ranking de tarefas atrasadas vs. concluídas por vendedor e gargalos por funil/etapa com links clicáveis.",
      badge: "Valor em Risco + Tarefas",
      supportedFormats: ["xlsx", "csv", "json"] as CrmReportExportFormat[],
    },
  ];

  const activeReport = catalogReports.find((r) => r.id === selectedReportId) ?? catalogReports[0];

  const isXlsxBlockedByPreview =
    format === "xlsx" && Boolean(preview) && !previewStale && !preview?.xlsxAllowed;

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col bg-background text-foreground animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="Relatórios do Sistema"
    >
      {/* HEADER NO PADRÃO DAS DEMAIS TELAS DE CONFIGURAÇÕES DO CRM */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4 py-3.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <SystemTooltip content="Voltar às Configurações do CRM">
            <button
              type="button"
              onClick={onClose}
              aria-label="Voltar às Configurações do CRM"
              className="shrink-0 rounded-lg p-2 text-primary hover:bg-primary/10 transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          </SystemTooltip>
          <div className="min-w-0">
            <p className="text-[10px] text-muted-foreground font-medium truncate">
              Configurações do CRM
            </p>
            <h2 className="text-base sm:text-lg font-bold text-foreground truncate">Relatórios</h2>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {options && (
            <div className="hidden lg:flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">
              <Database className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span>
                Base ativa:{" "}
                <strong className="text-foreground">
                  {options.totals.totalDeals.toLocaleString("pt-BR")}
                </strong>{" "}
                negociações ·{" "}
                <strong className="text-foreground">
                  {options.totals.totalConversations.toLocaleString("pt-BR")}
                </strong>{" "}
                conversas ·{" "}
                <strong className="text-foreground">
                  {options.totals.totalMessages.toLocaleString("pt-BR")}
                </strong>{" "}
                mensagens
              </span>
            </div>
          )}

          <SystemTooltip content="Recarregar opções e contagens do banco">
            <button
              type="button"
              onClick={() => {
                void loadOptions();
                if (selectedReportId === "conversations_full_history") {
                  void runPreview();
                } else if (selectedReportId === "deals_full_export") {
                  setDealsRefreshSignal((prev) => prev + 1);
                } else if (selectedReportId === "rodizio_transfers") {
                  setRodizioRefreshSignal((prev) => prev + 1);
                } else {
                  setExecutiveRefreshSignal((prev) => prev + 1);
                }
              }}
              disabled={
                loadingOptions ||
                (selectedReportId === "conversations_full_history" && loadingPreview)
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-xs font-semibold text-foreground hover:bg-muted transition disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  loadingOptions ||
                  (selectedReportId === "conversations_full_history" && loadingPreview)
                    ? "animate-spin text-primary"
                    : ""
                }`}
              />
              <span className="hidden sm:inline">Atualizar</span>
            </button>
          </SystemTooltip>

          <SystemTooltip content="Fechar central de relatórios">
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar"
              className="rounded-lg p-2 text-muted-foreground hover:bg-muted transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </SystemTooltip>
        </div>
      </header>

      {/* CORPO COM CATÁLOGO À ESQUERDA + CONFIGURAÇÃO E EXPORTAÇÃO À DIREITA */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* SIDEBAR DE CATÁLOGO DE RELATÓRIOS (EXTENSÍVEL) */}
        <aside className="hidden lg:flex lg:w-64 xl:w-72 shrink-0 flex-col border-r border-border bg-surface p-4 overflow-y-auto">
          <div className="mb-3 px-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Catálogo de Relatórios
            </span>
          </div>

          <div className="space-y-2">
            {catalogReports.map((report) => {
              const active = report.id === selectedReportId;
              return (
                <button
                  key={report.id}
                  type="button"
                  onClick={() => handleSelectReport(report.id)}
                  className={`w-full rounded-xl border p-3.5 text-left transition-all cursor-pointer ${
                    active
                      ? "border-primary/70 bg-primary/10 shadow-soft"
                      : "border-border bg-card hover:bg-muted/45 hover:border-border"
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <div
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                        active
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground border border-border/80"
                      }`}
                    >
                      {renderReportIcon(report.id)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-foreground leading-snug">
                        {report.shortTitle}
                      </p>
                      <span
                        className={`mt-1.5 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          active
                            ? "border-primary/25 bg-background/70 text-primary"
                            : "border-border bg-muted/70 text-muted-foreground"
                        }`}
                      >
                        {report.badge}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="mt-auto pt-6">
            <div className="rounded-xl border border-dashed border-border bg-muted/25 p-3.5 text-[11px] text-muted-foreground leading-relaxed">
              <div className="flex items-center gap-1.5 font-semibold text-foreground mb-1">
                <Sparkles className="h-3.5 w-3.5 text-primary" />
                Download via UI, API v1 e MCP
              </div>
              Todos os relatórios ficam disponíveis também em 1 chamada pela{" "}
              <strong className="text-foreground">REST API v1</strong> e pelo{" "}
              <strong className="text-foreground">MCP</strong>, com registro automático no{" "}
              <strong className="text-foreground">Histórico de ações</strong>.
            </div>
          </div>
        </aside>

        {/* ÁREA DE CONFIGURAÇÃO DO RELATÓRIO */}
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6 lg:px-8">
          <div className="w-full space-y-5 pb-8">
            {/* SELETOR RESPONSIVO + BASE ATIVA PARA TELAS MENORES QUE LG */}
            {(catalogReports.length > 1 || options) && (
              <div className="flex flex-col gap-3 lg:hidden">
                {catalogReports.length > 1 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                    {catalogReports.map((report) => {
                      const active = report.id === selectedReportId;
                      return (
                        <button
                          key={report.id}
                          type="button"
                          onClick={() => handleSelectReport(report.id)}
                          className={`flex items-center gap-2.5 rounded-xl border p-3 text-left transition cursor-pointer ${
                            active
                              ? "border-primary/70 bg-primary/10 shadow-soft"
                              : "border-border bg-card text-foreground hover:bg-muted/45"
                          }`}
                        >
                          <div
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                              active
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted text-muted-foreground border border-border/80"
                            }`}
                          >
                            {renderReportIcon(report.id)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold text-foreground truncate">
                              {report.shortTitle}
                            </p>
                            <span
                              className={`mt-0.5 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                active
                                  ? "border-primary/25 bg-background/70 text-primary"
                                  : "border-border bg-muted/70 text-muted-foreground"
                              }`}
                            >
                              {report.badge}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {options && (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-border bg-card px-3.5 py-2 text-[11px] text-muted-foreground">
                    <Database className="h-3.5 w-3.5 shrink-0 text-primary" />
                    <span>
                      Base ativa:{" "}
                      <strong className="text-foreground">
                        {options.totals.totalDeals.toLocaleString("pt-BR")}
                      </strong>{" "}
                      negociações ·{" "}
                      <strong className="text-foreground">
                        {options.totals.totalConversations.toLocaleString("pt-BR")}
                      </strong>{" "}
                      conversas ·{" "}
                      <strong className="text-foreground">
                        {options.totals.totalMessages.toLocaleString("pt-BR")}
                      </strong>{" "}
                      mensagens
                    </span>
                  </div>
                )}
              </div>
            )}

            {optionsError && (
              <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 text-xs text-destructive flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{optionsError}</span>
              </div>
            )}

            {selectedReportId === "deals_full_export" ? (
              <CrmDealsReportPanel
                options={options}
                reportMeta={activeReport}
                refreshSignal={dealsRefreshSignal}
              />
            ) : selectedReportId === "rodizio_transfers" ? (
              <CrmRodizioTransfersReportPanel
                options={options}
                reportMeta={activeReport}
                refreshSignal={rodizioRefreshSignal}
              />
            ) : isExecutiveReport(selectedReportId) ? (
              <CrmExecutiveReportPanel
                reportId={selectedReportId}
                options={options}
                reportMeta={activeReport}
                refreshSignal={executiveRefreshSignal}
              />
            ) : (
              <>
                {/* CABEÇALHO DO RELATÓRIO SELECIONADO */}
                <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                          <Database className="h-3 w-3" />
                          Exportação Direta do Banco
                        </span>
                        <span className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                          {activeReport.badge}
                        </span>
                      </div>
                      <h3 className="text-base sm:text-lg font-extrabold text-foreground">
                        {activeReport.title}
                      </h3>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {activeReport.description}
                      </p>
                    </div>
                  </div>
                </section>

                {/* 1. SELEÇÃO DE FORMATO */}
                <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-4">
                  <div className="flex items-start justify-between gap-2">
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
                        Escolha Excel nativo (
                        <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
                          .xlsx
                        </code>
                        ) ou streaming ilimitado para bases grandes (como 11.383+ leads).
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                    {/* XLSX */}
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
                            Planilha Excel (.xlsx)
                          </span>
                        </div>
                        {format === "xlsx" && (
                          <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />
                        )}
                      </div>
                      <p className="mt-2.5 text-[11px] text-muted-foreground leading-relaxed">
                        Planilha formatada com abas{" "}
                        <strong className="text-foreground/90">Mensagens</strong> +{" "}
                        <strong className="text-foreground/90">Resumo</strong>. Ideal até{" "}
                        {xlsxMaxRows.toLocaleString("pt-BR")} mensagens.
                      </p>
                    </button>

                    {/* CSV */}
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
                        {format === "csv" && (
                          <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />
                        )}
                      </div>
                      <p className="mt-2.5 text-[11px] text-muted-foreground leading-relaxed">
                        <strong className="text-foreground/90">Streaming ilimitado</strong> UTF-8
                        BOM (separador{" "}
                        <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
                          ;
                        </code>
                        ). Abre direto no Excel e suporta centenas de milhares de mensagens.
                      </p>
                    </button>

                    {/* JSON */}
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
                        {format === "json" && (
                          <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />
                        )}
                      </div>
                      <p className="mt-2.5 text-[11px] text-muted-foreground leading-relaxed">
                        <strong className="text-foreground/90">Streaming ilimitado</strong> agrupado
                        por conversa com histórico completo, telefone, nome e vínculos CRM. Ideal
                        para scripts/BI.
                      </p>
                    </button>
                  </div>
                </section>

                {/* 2. FILTROS DO RELATÓRIO */}
                <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-[10px] font-extrabold text-primary">
                        2
                      </span>
                      <Filter className="h-3.5 w-3.5 text-primary" />
                      <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
                        Recorte e Filtros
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

                  {/* BLOCO A: FILTROS DO CRM */}
                  <div className="space-y-3">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      Filtros por Negociação / CRM
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 min-[1800px]:grid-cols-6 gap-3.5">
                      <div className="min-w-0 space-y-1.5">
                        <label className="block text-[11px] font-semibold text-foreground/80">
                          Funil de vendas
                        </label>
                        <Select value={pipelineId} onValueChange={handlePipelineChange}>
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
                          Status da negociação
                        </label>
                        <Select
                          value={dealStatus}
                          onValueChange={(v) =>
                            setDealStatus(v as "all" | "open" | "won" | "lost" | "paused")
                          }
                        >
                          <SelectTrigger className="h-9 text-xs bg-background">
                            <SelectValue placeholder="Qualquer status" />
                          </SelectTrigger>
                          <SelectContent>
                            {DEAL_STATUS_OPTIONS.map((opt) => (
                              <SelectItem key={opt.id} value={opt.id} className="text-xs">
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="min-w-0 space-y-1.5">
                        <label className="block text-[11px] font-semibold text-foreground/80">
                          Campanha
                        </label>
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
                        <label className="block text-[11px] font-semibold text-foreground/80">
                          Fonte
                        </label>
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
                          Busca em negociação / campanha
                        </label>
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                          <input
                            type="text"
                            value={dealQuery}
                            onChange={(e) => setDealQuery(e.target.value)}
                            placeholder="Ex: RESGATE"
                            className="h-9 w-full rounded-xl border border-border bg-background pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground hover:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/30 transition-colors"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="border-t border-border/70" />

                  {/* BLOCO B: FILTROS DE CONVERSA E PERÍODO */}
                  <div className="space-y-3">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      Filtros de Conversa e Período
                    </p>

                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
                      <div className="min-w-0 space-y-1.5">
                        <label className="block text-[11px] font-semibold text-foreground/80">
                          Canal
                        </label>
                        <Select
                          value={channel}
                          onValueChange={(v) => setChannel(v as ConversationReportChannelFilter)}
                        >
                          <SelectTrigger className="h-9 text-xs bg-background">
                            <SelectValue placeholder="Todos os canais" />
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

                      <div className="min-w-0 space-y-1.5">
                        <label className="block text-[11px] font-semibold text-foreground/80">
                          Operador atual
                        </label>
                        <Select value={operatorId} onValueChange={setOperatorId}>
                          <SelectTrigger className="h-9 text-xs bg-background">
                            <SelectValue placeholder="Todos os operadores" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={ALL_SENTINEL} className="text-xs">
                              Todos os operadores
                            </SelectItem>
                            <SelectItem value={UNASSIGNED_SENTINEL} className="text-xs">
                              Sem operador atribuído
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
                          Setor
                        </label>
                        <Select value={sectorId} onValueChange={setSectorId}>
                          <SelectTrigger className="h-9 text-xs bg-background">
                            <SelectValue placeholder="Todos os setores" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={ALL_SENTINEL} className="text-xs">
                              Todos os setores
                            </SelectItem>
                            <SelectItem value={UNASSIGNED_SENTINEL} className="text-xs">
                              Sem setor
                            </SelectItem>
                            {(options?.sectors ?? []).map((sec) => (
                              <SelectItem key={sec.id} value={sec.id} className="text-xs">
                                {sec.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="min-w-0 space-y-1.5">
                        <label className="block text-[11px] font-semibold text-foreground/80">
                          Buscar lead / telefone / ID
                        </label>
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                          <input
                            type="text"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Nome, telefone, CNPJ ou conv-..."
                            className="h-9 w-full rounded-xl border border-border bg-background pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground hover:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/30 transition-colors"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Período com CrmDatePicker (Design System obrigatório) */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5 pt-1">
                      <div className="min-w-0 space-y-1.5">
                        <label className="block text-[11px] font-semibold text-foreground/80">
                          Aplicar período por
                        </label>
                        <Select
                          value={dateTarget}
                          onValueChange={(v) => setDateTarget(v as ConversationReportDateTarget)}
                        >
                          <SelectTrigger className="h-9 text-xs bg-background">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="message" className="text-xs">
                              Data de envio da mensagem
                            </SelectItem>
                            <SelectItem value="conversation" className="text-xs">
                              Última atividade da conversa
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
                          tooltipText="Selecionar data inicial do relatório"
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
                          tooltipText="Selecionar data final do relatório"
                          footerPrefix="Fim:"
                          className="h-9 rounded-xl bg-background"
                        />
                      </div>
                    </div>

                    {/* Fila / Status da Conversa */}
                    <div className="space-y-2 pt-1">
                      <label className="text-[11px] font-semibold text-foreground/80 block">
                        Fila / Status da conversa (deixe vazio para incluir todas)
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {QUEUE_STATE_OPTIONS.map((item) => {
                          const active = queueStates.includes(item.id);
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => toggleQueueState(item.id)}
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
                      </div>
                    </div>
                  </div>

                  <div className="border-t border-border/70" />

                  {/* BLOCO C: CRUZAR COM LISTA DE LEADS (EX: 11.383 LEADS DO RESGATE) */}
                  <div className="space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                          Cruzar com Base Externa / Lista de Leads (Opcional)
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">
                          Importe uma planilha (.xlsx, .csv, .txt) ou cole telefones, IDs de
                          conversa (
                          <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
                            conv-...
                          </code>
                          ), IDs do RD ou e-mails para exportar exatamente os leads da sua base.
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
                        <SystemTooltip content="Ler coluna de telefones ou IDs diretamente de uma planilha Excel/CSV">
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
                            identificador(es) carregado(s) para cruzamento
                            {uploadedSheet ? ` (${uploadedSheet.filename})` : ""}.
                          </span>
                          {combinedIdentifiers.length > maxIdentifiersLimit && (
                            <span className="text-warning font-semibold">
                              (Limite por consulta: {maxIdentifiersLimit.toLocaleString("pt-BR")})
                            </span>
                          )}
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
                                <SelectItem
                                  key={`${header}-${idx}`}
                                  value={String(idx)}
                                  className="text-xs"
                                >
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
                          Colar telefones, IDs de conversa, IDs de contato, IDs de negociação ou
                          e-mails (um por linha ou separados por vírgula/ponto-e-vírgula)
                        </label>
                        <textarea
                          rows={4}
                          value={pastedIdentifiersText}
                          onChange={(e) => setPastedIdentifiersText(e.target.value)}
                          placeholder={"5511999998888\n5514981227403\nconv-rdc-551897622258"}
                          className="w-full rounded-xl border border-border bg-background p-3 font-mono text-xs text-foreground placeholder:text-muted-foreground hover:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/30 resize-y transition-colors"
                        />
                      </div>
                    )}
                  </div>

                  <div className="border-t border-border/70" />

                  {/* BLOCO D: CONTEÚDO DAS MENSAGENS */}
                  <div className="space-y-3">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      Remetentes e Conteúdo Incluído
                    </p>

                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          { id: "client" as const, label: "Lead" },
                          { id: "agent" as const, label: "Vendedor" },
                          { id: "bot" as const, label: aiPersonaName },
                          { id: "system" as const, label: "Sistema" },
                        ] as const
                      ).map((item) => {
                        const active = selectedSenderTypes.includes(item.id);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => toggleSenderType(item.id)}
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
                        onClick={() => setIncludeInternalNotes((v) => !v)}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                          includeInternalNotes
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                        }`}
                      >
                        {includeInternalNotes && <Check className="h-3.5 w-3.5" />}
                        Incluir notas internas
                      </button>

                      <button
                        type="button"
                        onClick={() => setOnlyWithDeals((v) => !v)}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                          onlyWithDeals
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                        }`}
                      >
                        {onlyWithDeals && <Check className="h-3.5 w-3.5" />}
                        Apenas conversas com card no CRM
                      </button>

                      <button
                        type="button"
                        onClick={() => setIncludeEmptyConversations((v) => !v)}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                          includeEmptyConversations
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                        }`}
                      >
                        {includeEmptyConversations && <Check className="h-3.5 w-3.5" />}
                        Incluir conversas sem mensagens
                      </button>
                    </div>
                  </div>
                </section>

                {/* 3. PRÉVIA, VOLUME E DOWNLOAD */}
                <section className="w-full rounded-2xl border border-border bg-card p-4 sm:p-5 lg:p-6 shadow-soft space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-primary/15 text-[10px] font-extrabold text-primary">
                          3
                        </span>
                        <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
                          Prévia e Exportação
                        </h4>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Confira a quantidade exata de conversas e mensagens que serão baixadas com
                        os filtros atuais.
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
                      {/* KPIs do recorte */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
                        <div className="min-w-0 rounded-xl border border-border bg-background/70 p-4">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            Conversas encontradas
                          </span>
                          <p className="mt-1 text-xl font-extrabold text-foreground">
                            {preview.totalConversations.toLocaleString("pt-BR")}
                          </p>
                          <span className="text-[10px] text-muted-foreground">
                            {preview.conversationsWithMessages.toLocaleString("pt-BR")} com
                            mensagens
                          </span>
                        </div>

                        <div className="min-w-0 rounded-xl border border-border bg-background/70 p-4">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            Total de mensagens
                          </span>
                          <p className="mt-1 text-xl font-extrabold text-primary">
                            {preview.totalMessages.toLocaleString("pt-BR")}
                          </p>
                          <span className="text-[10px] text-muted-foreground">
                            Sem limite de 200 por conversa
                          </span>
                        </div>

                        <div className="min-w-0 rounded-xl border border-border bg-background/70 p-4">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            Lead · Vendedor
                          </span>
                          <p className="mt-1 text-sm font-bold text-foreground">
                            {preview.senderBreakdown.lead.toLocaleString("pt-BR")}{" "}
                            <span className="text-muted-foreground font-normal">·</span>{" "}
                            {preview.senderBreakdown.vendedor.toLocaleString("pt-BR")}
                          </p>
                          <span className="text-[10px] text-muted-foreground">
                            Mensagens humanas
                          </span>
                        </div>

                        <div className="min-w-0 rounded-xl border border-border bg-background/70 p-4">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            {aiPersonaName} · Sistema
                          </span>
                          <p className="mt-1 text-sm font-bold text-foreground">
                            {preview.senderBreakdown.ai.toLocaleString("pt-BR")}{" "}
                            <span className="text-muted-foreground font-normal">·</span>{" "}
                            {preview.senderBreakdown.sistema.toLocaleString("pt-BR")}
                          </p>
                          <span className="text-[10px] text-muted-foreground">
                            {preview.senderBreakdown.internalNotes.toLocaleString("pt-BR")} nota(s)
                            interna(s)
                          </span>
                        </div>
                      </div>

                      {/* Alerta quando recorte excede o teto seguro do .xlsx */}
                      {isXlsxBlockedByPreview && (
                        <div className="rounded-xl border border-warning/35 bg-warning/10 p-4 text-xs space-y-2.5">
                          <div className="flex items-start gap-2.5">
                            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-warning" />
                            <div className="min-w-0 space-y-1">
                              <p className="font-bold text-warning">
                                Volume acima do limite seguro para .xlsx (
                                {xlsxMaxRows.toLocaleString("pt-BR")} linhas)
                              </p>
                              <p className="leading-relaxed text-foreground/90">
                                Este recorte possui{" "}
                                <strong>{preview.totalExportRows.toLocaleString("pt-BR")}</strong>{" "}
                                linhas. Para baixar 100% do histórico sem corte e com máxima
                                estabilidade, use <strong>CSV para Excel (.csv)</strong> (abre
                                direto no Microsoft Excel) ou <strong>JSON (.json)</strong> em
                                streaming ilimitado.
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
                              Usar JSON Estruturado (.json)
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Amostra das primeiras linhas */}
                      {preview.sampleRows.length > 0 && (
                        <div className="w-full min-w-0 rounded-xl border border-border bg-background/50 overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setShowSampleTable((v) => !v)}
                            className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-xs font-bold text-foreground hover:bg-muted/40 transition cursor-pointer"
                          >
                            <span className="truncate">
                              Amostra das colunas exportadas ({preview.sampleRows.length} mensagens
                              recentes do recorte)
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
                                    <th className="px-3 py-2 font-bold">ID Conversa</th>
                                    <th className="px-3 py-2 font-bold">Lead</th>
                                    <th className="px-3 py-2 font-bold">Telefone</th>
                                    <th className="px-3 py-2 font-bold">Data/Hora (BRT)</th>
                                    <th className="px-3 py-2 font-bold">Quem Mandou</th>
                                    <th className="px-3 py-2 font-bold">Texto</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-border/60">
                                  {preview.sampleRows.map((row, idx) => (
                                    <tr
                                      key={`${row.conversationId}-${idx}`}
                                      className="hover:bg-muted/20"
                                    >
                                      <td className="px-3 py-2 font-mono text-[10px] whitespace-nowrap">
                                        {row.conversationId}
                                      </td>
                                      <td className="px-3 py-2 font-medium whitespace-nowrap">
                                        {row.leadName || "—"}
                                      </td>
                                      <td className="px-3 py-2 font-mono whitespace-nowrap">
                                        {row.leadPhone || "—"}
                                      </td>
                                      <td className="px-3 py-2 font-mono whitespace-nowrap">
                                        {row.sentAtBrt}
                                      </td>
                                      <td className="px-3 py-2 whitespace-nowrap">
                                        <span className="rounded-md bg-muted px-2 py-0.5 font-semibold text-foreground">
                                          {row.senderRoleLabel}
                                        </span>
                                        {row.isInternalNote && (
                                          <span className="ml-1 rounded-md border border-primary/20 bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                            Nota
                                          </span>
                                        )}
                                      </td>
                                      <td className="px-3 py-2 max-w-[260px] md:max-w-md xl:max-w-xl 2xl:max-w-3xl truncate text-muted-foreground">
                                        {row.text}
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

                  {/* RODAPÉ DE AÇÃO / DOWNLOAD */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-border pt-4">
                    <div className="min-w-0 flex-1 text-[11px] text-muted-foreground leading-relaxed">
                      {exporting ? (
                        <span className="inline-flex items-center gap-2 font-semibold text-primary">
                          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                          Gerando e baixando relatório ({format.toUpperCase()})...{" "}
                          {downloadedBytes > 0
                            ? `${formatBytes(downloadedBytes)} recebidos`
                            : "consultando banco"}
                        </span>
                      ) : (
                        <span>
                          Colunas: ID da Conversa, Nome do Lead, Telefone, Canal, Fila, Funil/Etapa,
                          Data/Hora (BRT e ISO), Quem Mandou (Lead, Vendedor, {aiPersonaName},
                          Sistema), Nota Interna e Texto completo.
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
                      {exporting && (
                        <button
                          type="button"
                          onClick={handleCancelDownload}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs font-bold text-destructive hover:bg-destructive/15 transition cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                          Cancelar
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleDownloadReport()}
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
                            ? "Baixar Planilha Excel (.xlsx)"
                            : format === "csv"
                              ? "Baixar CSV para Excel (.csv)"
                              : "Baixar JSON Completo (.json)"}
                      </button>
                    </div>
                  </div>
                </section>
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
