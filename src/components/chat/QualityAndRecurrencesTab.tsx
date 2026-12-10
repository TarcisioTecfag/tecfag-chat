/**
 * QualityAndRecurrencesTab.tsx
 * ─────────────────────────────────────────────────────────────────────────────
 * Aba unificada "Qualidade & Recorrências" em Estatísticas.
 * Reúne em 3 sub-abas limpas, 100% plugadas na GestaoScopeBar (Individual, Setor,
 * Minha Gestão travada e Período Macro Comparativo):
 *   1. NPS IA (Satisfação Implícita 0–10, índice -100..+100, evolução, ranking e detratores)
 *   2. Recorrências (Eixo 1: Categorias configuráveis + Eixo 2: Máquina × Problema + drill-down)
 *   3. Peças & Insumos Faltantes (Demanda sem pronta entrega, evidência literal, status e XLSX/CSV)
 *
 * REGRAS:
 * - Zero controles nativos de navegador (sem <select>, <option>, title=, <input type="date">).
 * - Persona via getAiPersona(tenant); zero hardcoding de tenant.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  Frown,
  Gauge,
  Layers,
  Loader2,
  Meh,
  PackageX,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Smile,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  Cell,
  ReferenceLine,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
} from "recharts";
import { toast } from "sonner";
import { useChat } from "@/hooks/useChatState";
import { useEnhancedAvatarSrc } from "@/lib/avatar-image";
import { SystemTooltip } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { getAiPersona } from "@/lib/ai-persona";
import {
  clearGestaoClientCacheForTenant,
  readGestaoClientCache,
  writeGestaoClientCache,
} from "@/lib/gestao-client-cache";
import { cn } from "@/lib/utils";
import { AppNavLink } from "@/components/ui/AppNavLink";
import {
  buildAppRoutePath,
  buildChatRoutePath,
  buildUrlWithSearchParams,
  readUrlSearchParam,
  useSyncSearchParamWithState,
} from "@/lib/app-routes";

type QualitySubTab = "nps" | "recurrences" | "missing_parts";
type NpsBandKey = "promoter" | "passive" | "detractor";

interface NpsBandCaseItem {
  auditId: string;
  conversationId: string;
  contactName: string;
  operatorId: string | null;
  operatorName: string;
  operatorAvatar: string | null;
  sectorName: string;
  npsScore: number | null;
  performanceScore: number | null;
  clientSentiment: string | null;
  issueResolved: boolean | null;
  recurrenceCategoryLabel: string | null;
  machineModel: string | null;
  hadLongResponseGap: boolean;
  summary: string | null;
  weaknesses: string | null;
  actionableInsight: string | null;
  attendanceAt: string;
  auditedAt: string;
  isSeen: boolean;
  seenAt: string | null;
  seenByOperatorId: string | null;
  seenByOperatorName: string | null;
}

const NPS_BAND_META: Record<
  NpsBandKey,
  {
    label: string;
    rangeLabel: string;
    description: string;
    badgeClass: string;
    accentTextClass: string;
    pillActiveClass: string;
  }
> = {
  promoter: {
    label: "Promotores",
    rangeLabel: "Nota 9–10",
    description: "Atendimentos em que o cliente saiu claramente satisfeito e bem atendido.",
    badgeClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/25",
    accentTextClass: "text-emerald-700 dark:text-emerald-400",
    pillActiveClass: "bg-emerald-600 text-white",
  },
  passive: {
    label: "Neutros",
    rangeLabel: "Nota 7–8",
    description: "Atendimentos adequados/corretos, mas sem encantamento ou com pequeno atrito.",
    badgeClass: "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/25",
    accentTextClass: "text-amber-700 dark:text-amber-400",
    pillActiveClass: "bg-amber-500 text-zinc-950",
  },
  detractor: {
    label: "Detratores",
    rangeLabel: "Nota 0–6",
    description: "Atendimentos com atrito relevante, demora, frustração ou problema sem solução.",
    badgeClass: "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/25",
    accentTextClass: "text-rose-700 dark:text-rose-400",
    pillActiveClass: "bg-rose-600 text-white",
  },
};

interface RecurrenceCategoryItem {
  id: string;
  key: string;
  label: string;
  description: string | null;
  color: string | null;
  isActive: boolean;
}

interface QualityAnalyticsPayload {
  period: {
    periodKey: string;
    currentLabel: string;
    previousLabel: string | null;
    comparisonBadge: string | null;
  };
  coverage: {
    auditedCount: number;
    withStructuredNpsCount: number;
    legacyExcludedCount?: number;
    eligiblePendingCount: number;
    pendingInQueueCount: number;
  };
  nps: {
    sampleCount: number;
    promoters: number;
    passives: number;
    detractors: number;
    promotersPct: number;
    passivesPct: number;
    detractorsPct: number;
    npsIndex: number | null;
    previousNpsIndex: number | null;
    npsDeltaPoints: number | null;
    avgNps10: number | null;
    zone: "excelencia" | "qualidade" | "aperfeicoamento" | "critico" | "sem_dados";
    avgScore100: number | null;
    prevAvgScore100: number | null;
    scoreDelta: number | null;
    frictionFactors: {
      longResponseGap: number;
      missedObjection: number;
      rudeLanguage: number;
      noFollowUp: number;
      unresolved: number;
      frustratedClient: number;
    };
    trend: Array<{
      dateStr: string;
      label: string;
      npsIndex: number | null;
      avgNps10: number | null;
      promoters: number;
      passives: number;
      detractors: number;
      sampleCount: number;
    }>;
    byOperator: Array<{
      operatorId: string;
      operatorName: string;
      operatorAvatar: string | null;
      sectorName: string;
      auditedCount: number;
      npsIndex: number | null;
      prevNpsIndex: number | null;
      npsDeltaPoints: number | null;
      avgNps10: number | null;
      avgScore100: number | null;
      promoters: number;
      passives: number;
      detractors: number;
      frustratedCount: number;
      longGapCount: number;
      resolutionRatePct: number | null;
    }>;
    bySector: Array<{
      sectorId: string | null;
      sectorName: string;
      auditedCount: number;
      npsIndex: number | null;
      avgNps10: number | null;
      promotersPct: number;
      detractorsPct: number;
    }>;
    detractorSummary?: {
      total: number;
      pending: number;
      seen: number;
    };
    detractorCases: Array<{
      auditId: string;
      conversationId: string;
      contactName: string;
      operatorId: string | null;
      operatorName: string;
      operatorAvatar?: string | null;
      sectorName: string;
      npsScore: number | null;
      performanceScore: number | null;
      clientSentiment: string | null;
      recurrenceCategoryLabel: string | null;
      machineModel: string | null;
      hadLongResponseGap: boolean;
      summary: string | null;
      weaknesses: string | null;
      actionableInsight: string | null;
      auditedAt: string;
      isSeen?: boolean;
      seenAt?: string | null;
      seenByOperatorId?: string | null;
      seenByOperatorName?: string | null;
    }>;
  };
  recurrences: {
    totalClassified: number;
    previousClassified: number;
    deltaPct: number | null;
    resolutionRatePct: number | null;
    byCategory: Array<{
      key: string;
      label: string;
      color: string;
      count: number;
      prevCount: number;
      delta: number | null;
      deltaPct: number | null;
      sharePct: number;
      npsIndex: number | null;
      resolutionRatePct: number | null;
    }>;
    byMachine: Array<{
      machineModel: string;
      count: number;
      prevCount: number;
      delta: number | null;
      deltaPct: number | null;
      sharePct: number;
      npsIndex: number | null;
      topProblems: Array<{ key: string; label: string; count: number }>;
    }>;
    topSubthemes: Array<{
      subtheme: string;
      categoryKey: string | null;
      categoryLabel: string | null;
      count: number;
    }>;
    recentCases: Array<{
      auditId: string;
      conversationId: string;
      contactName: string;
      operatorName: string;
      sectorName: string;
      categoryKey: string | null;
      categoryLabel: string | null;
      subtheme: string | null;
      machineModel: string | null;
      issueResolved: boolean | null;
      npsScore: number | null;
      performanceScore: number | null;
      clientSentiment: string | null;
      summary: string | null;
      auditedAt: string;
    }>;
  };
  missingPartsSummary: {
    totalSignals: number;
    openSignals: number;
    distinctParts: number;
  };
  categories: RecurrenceCategoryItem[];
}

interface MissingPartsPayload {
  period: {
    periodKey: string;
    currentLabel: string;
    previousLabel: string | null;
    comparisonBadge: string | null;
  };
  kpis: {
    totalSignals: number;
    prevTotalSignals: number;
    deltaPct: number | null;
    distinctParts: number;
    openCount: number;
    sentToPurchasingCount: number;
    restockedCount: number;
    falsePositiveCount: number;
    topAffectedMachine: string | null;
  };
  groupedRanking: Array<{
    key: string;
    partNameDisplay: string;
    partNameNormalized: string;
    partType: string;
    machineModel: string | null;
    count: number;
    prevCount: number;
    delta: number | null;
    deltaPct: number | null;
    distinctContactsCount: number;
    operators: string[];
    openCount: number;
    sentToPurchasingCount: number;
    restockedCount: number;
    dominantStatus: string;
    latestDetectedAt: string;
    sampleQuote: string;
    signalIds: string[];
  }>;
  signals: Array<{
    id: string;
    conversationId: string;
    operatorName: string;
    sectorName: string;
    contactName: string;
    partNameRaw: string;
    partType: string;
    machineModel: string | null;
    evidenceQuote: string;
    confidence: number;
    status: string;
    statusNote: string | null;
    detectedAt: string;
  }>;
}

const NPS_ZONE_META: Record<
  QualityAnalyticsPayload["nps"]["zone"],
  { label: string; colorClass: string; badgeClass: string }
> = {
  excelencia: {
    label: "Zona de Excelência",
    colorClass: "text-emerald-600 dark:text-emerald-400",
    badgeClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  },
  qualidade: {
    label: "Zona de Qualidade",
    colorClass: "text-blue-600 dark:text-blue-400",
    badgeClass: "bg-blue-500/12 text-blue-700 dark:text-blue-400 border-blue-500/30",
  },
  aperfeicoamento: {
    label: "Zona de Aperfeiçoamento",
    colorClass: "text-amber-600 dark:text-amber-400",
    badgeClass: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/30",
  },
  critico: {
    label: "Zona Crítica",
    colorClass: "text-rose-600 dark:text-rose-400",
    badgeClass: "bg-rose-500/12 text-rose-700 dark:text-rose-400 border-rose-500/30",
  },
  sem_dados: {
    label: "Aguardando Amostra",
    colorClass: "text-muted-foreground",
    badgeClass: "bg-muted text-muted-foreground border-border",
  },
};

const MISSING_PART_STATUS_META: Record<string, { label: string; badgeClass: string }> = {
  open: {
    label: "Pendente",
    badgeClass: "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30",
  },
  sent_to_purchasing: {
    label: "Enviado a Compras",
    badgeClass: "bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30",
  },
  restocked: {
    label: "Estoque Reposto",
    badgeClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  },
  false_positive: {
    label: "Falso Positivo",
    badgeClass: "bg-muted text-muted-foreground border-border",
  },
};

const CATEGORY_COLORS = [
  "#dc2626",
  "#2563eb",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#e11d48",
  "#059669",
  "#475569",
];

function DeltaPill({
  value,
  suffix = "%",
  invertGood = false,
  tooltip,
}: {
  value: number | null | undefined;
  suffix?: string;
  invertGood?: boolean;
  tooltip?: string;
}) {
  if (value === null || value === undefined) return null;
  const isPositive = value > 0;
  const isZero = value === 0;
  const isGood = invertGood ? value < 0 : value > 0;
  const cls = isZero
    ? "bg-muted text-muted-foreground border-border"
    : isGood
      ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25"
      : "bg-rose-500/12 text-rose-700 dark:text-rose-400 border-rose-500/25";
  const content = (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-[10px] font-bold tabular-nums",
        cls,
      )}
    >
      {!isZero &&
        (isPositive ? (
          <ArrowUpRight className="h-3 w-3" />
        ) : (
          <ArrowDownRight className="h-3 w-3" />
        ))}
      {isPositive ? `+${value}` : value}
      {suffix}
    </span>
  );
  return tooltip ? <SystemTooltip content={tooltip}>{content}</SystemTooltip> : content;
}

function formatShortSeenAt(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getFirstName(fullName: string | null | undefined): string {
  const cleaned = (fullName || "").trim();
  if (!cleaned) return "Gestor";
  return cleaned.split(/\s+/)[0] || "Gestor";
}

function QualityOperatorAvatar({
  name,
  avatar,
  size = "md",
}: {
  name: string;
  avatar?: string | null;
  size?: "sm" | "md";
}) {
  const resolved = useEnhancedAvatarSrc(avatar);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [avatar]);

  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  const initials =
    parts.length === 0
      ? "OP"
      : parts.length === 1
        ? parts[0].slice(0, 2).toUpperCase()
        : `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();

  const sizeCls = size === "sm" ? "h-5 w-5 text-[9px]" : "h-8 w-8 text-[11px]";

  if (resolved && !imgError) {
    return (
      <img
        src={resolved}
        alt={name}
        decoding="async"
        onError={() => setImgError(true)}
        className={`${sizeCls} rounded-full object-cover shrink-0 border border-border`}
      />
    );
  }
  return (
    <div
      className={`${sizeCls} rounded-full shrink-0 flex items-center justify-center font-extrabold bg-muted text-muted-foreground border border-border`}
    >
      {initials}
    </div>
  );
}

export function QualityAndRecurrencesTab({
  tenant,
  scopeQueryString,
  globalPeriod,
  scopeInitialized,
  refreshTrigger = 0,
  onOpenOneOnOneDeck,
}: {
  tenant: string;
  scopeQueryString: string;
  globalPeriod: string;
  scopeInitialized: boolean;
  refreshTrigger?: number;
  onOpenOneOnOneDeck?: (operatorId?: string | null) => void;
}) {
  const { openConversationInChat } = useChat();
  const persona = getAiPersona(tenant);

  const QUALITY_SUB_TABS: readonly QualitySubTab[] = ["nps", "recurrences", "missing_parts"];
  const [subTab, setSubTab] = useState<QualitySubTab>(
    () =>
      readUrlSearchParam<QualitySubTab>("subtab", {
        allowed: QUALITY_SUB_TABS,
        fallback: "nps",
      }) || "nps",
  );
  useSyncSearchParamWithState<QualitySubTab>("subtab", subTab, setSubTab, {
    defaultValue: "nps",
    allowed: QUALITY_SUB_TABS,
  });
  const [qualityData, setQualityData] = useState<QualityAnalyticsPayload | null>(null);
  const [missingData, setMissingData] = useState<MissingPartsPayload | null>(null);
  const [loadingQuality, setLoadingQuality] = useState(false);
  const [loadingMissing, setLoadingMissing] = useState(false);
  const [qualityError, setQualityError] = useState<string | null>(null);
  const [missingError, setMissingError] = useState<string | null>(null);
  const [enqueuingBackfill, setEnqueuingBackfill] = useState(false);

  // Drill-down em Recorrências
  const [selectedCategoryKey, setSelectedCategoryKey] = useState<string | null>(null);
  const [selectedMachineModel, setSelectedMachineModel] = useState<string | null>(null);
  const [recurrenceAxis, setRecurrenceAxis] = useState<"both" | "category" | "machine">("both");

  // Modal de gerenciamento de categorias
  const [categoriesModalOpen, setCategoriesModalOpen] = useState(false);
  const [newCatLabel, setNewCatLabel] = useState("");
  const [newCatDesc, setNewCatDesc] = useState("");
  const [newCatColor, setNewCatColor] = useState("#2563eb");
  const [savingCategory, setSavingCategory] = useState(false);

  // Filtros de Peças Faltantes
  const [mpStatusFilter, setMpStatusFilter] = useState<string>("active");
  const [mpSearch, setMpSearch] = useState("");
  const [updatingSignalId, setUpdatingSignalId] = useState<string | null>(null);

  // Fila de revisão de atendimentos detratores (Visto / Pendentes / Todos)
  const [detractorView, setDetractorView] = useState<"pending" | "seen" | "all">("pending");
  const [visibleDetractorCount, setVisibleDetractorCount] = useState<number>(15);
  const [acknowledgingAuditIds, setAcknowledgingAuditIds] = useState<Set<string>>(() => new Set());

  // Métrica exibida no gráfico de evolução do NPS
  const [trendMetric, setTrendMetric] = useState<"avgNps10" | "npsIndex">("avgNps10");

  // Modal de drill-down dos KPIs Promotores / Neutros / Detratores
  const [npsModalBand, setNpsModalBand] = useState<NpsBandKey | null>(null);
  const [npsModalLoading, setNpsModalLoading] = useState(false);
  const [npsModalError, setNpsModalError] = useState<string | null>(null);
  const [npsModalItems, setNpsModalItems] = useState<NpsBandCaseItem[]>([]);
  const [npsModalTotalCount, setNpsModalTotalCount] = useState(0);
  const [npsModalSearch, setNpsModalSearch] = useState("");
  const [npsModalOperatorFilter, setNpsModalOperatorFilter] = useState("__all__");
  const [npsModalVisibleCount, setNpsModalVisibleCount] = useState(30);

  useEffect(() => {
    setVisibleDetractorCount(15);
  }, [scopeQueryString, globalPeriod, detractorView]);

  useEffect(() => {
    setNpsModalVisibleCount(30);
  }, [npsModalBand, npsModalSearch, npsModalOperatorFilter]);

  const fetchQuality = useCallback(
    async (force = false) => {
      if (!scopeInitialized) return;
      const params = new URLSearchParams(scopeQueryString);
      params.set("tenantId", tenant);
      params.set("period", globalPeriod);
      if (selectedCategoryKey) params.set("categoryKey", selectedCategoryKey);
      if (selectedMachineModel) params.set("machineModel", selectedMachineModel);
      const cacheKey = params.toString();

      const cached = !force
        ? readGestaoClientCache<QualityAnalyticsPayload>(
            tenant,
            "quality-analytics",
            cacheKey,
            60_000,
          )
        : null;
      if (cached) {
        setQualityData(cached);
      } else {
        setLoadingQuality(true);
      }

      try {
        if (force) params.set("fresh", "1");
        const res = await fetch(`/api/gestao/quality-analytics?${params.toString()}`);
        if (res.ok) {
          const data: QualityAnalyticsPayload = await res.json();
          setQualityData(data);
          setQualityError(null);
          writeGestaoClientCache(tenant, "quality-analytics", cacheKey, data);
        } else {
          const errJson = await res.json().catch(() => ({}));
          setQualityError(
            errJson?.error ||
              "Não foi possível carregar os indicadores de qualidade e recorrências.",
          );
        }
      } catch (err) {
        console.error("[QualityAndRecurrencesTab] Erro ao buscar quality-analytics:", err);
        setQualityError("Falha de conexão ao carregar indicadores de qualidade.");
      } finally {
        setLoadingQuality(false);
      }
    },
    [
      tenant,
      scopeQueryString,
      globalPeriod,
      scopeInitialized,
      selectedCategoryKey,
      selectedMachineModel,
    ],
  );

  const fetchMissingParts = useCallback(
    async (force = false) => {
      if (!scopeInitialized) return;
      const params = new URLSearchParams(scopeQueryString);
      params.set("tenantId", tenant);
      params.set("period", globalPeriod);
      params.set("status", mpStatusFilter);
      if (mpSearch.trim()) params.set("search", mpSearch.trim());
      const cacheKey = params.toString();

      const cached = !force
        ? readGestaoClientCache<MissingPartsPayload>(tenant, "missing-parts", cacheKey, 60_000)
        : null;
      if (cached) {
        setMissingData(cached);
      } else {
        setLoadingMissing(true);
      }

      try {
        if (force) params.set("fresh", "1");
        const res = await fetch(`/api/gestao/missing-parts?${params.toString()}`);
        if (res.ok) {
          const data: MissingPartsPayload = await res.json();
          setMissingData(data);
          setMissingError(null);
          writeGestaoClientCache(tenant, "missing-parts", cacheKey, data);
        } else {
          const errJson = await res.json().catch(() => ({}));
          setMissingError(
            errJson?.error || "Não foi possível carregar o monitoramento de peças faltantes.",
          );
        }
      } catch (err) {
        console.error("[QualityAndRecurrencesTab] Erro ao buscar missing-parts:", err);
        setMissingError("Falha de conexão ao carregar peças faltantes.");
      } finally {
        setLoadingMissing(false);
      }
    },
    [tenant, scopeQueryString, globalPeriod, scopeInitialized, mpStatusFilter, mpSearch],
  );

  useEffect(() => {
    void fetchQuality(refreshTrigger > 0);
  }, [fetchQuality, refreshTrigger]);

  useEffect(() => {
    if (subTab === "missing_parts") {
      void fetchMissingParts(refreshTrigger > 0);
    }
  }, [subTab, fetchMissingParts, refreshTrigger]);

  // Auto-refresh leve enquanto houver auditorias pendentes na fila
  useEffect(() => {
    const pending = qualityData?.coverage?.pendingInQueueCount ?? 0;
    if (pending <= 0) return;
    const timer = setInterval(() => {
      void fetchQuality(true);
      if (subTab === "missing_parts") void fetchMissingParts(true);
    }, 6000);
    return () => clearInterval(timer);
  }, [qualityData?.coverage?.pendingInQueueCount, fetchQuality, fetchMissingParts, subTab]);

  const handleTriggerPeriodBackfill = async () => {
    if (enqueuingBackfill) return;
    setEnqueuingBackfill(true);
    try {
      const params = new URLSearchParams(scopeQueryString);
      params.set("tenantId", tenant);
      params.set("period", globalPeriod);
      const res = await fetch(`/api/gestao/quality-analytics?${params.toString()}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "backfill_period", period: globalPeriod, limit: 35 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Falha ao enfileirar análises");
      clearGestaoClientCacheForTenant(tenant);
      toast.success(
        data.enqueuedCount > 0
          ? `${data.enqueuedCount} atendimento(s) enfileirados para análise IA (${persona.name}). Atualizando em segundo plano.`
          : "Nenhum novo atendimento elegível pendente neste período.",
      );
      await fetchQuality(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erro ao iniciar análise do período.");
    } finally {
      setEnqueuingBackfill(false);
    }
  };

  const handleCreateCategory = async () => {
    if (!newCatLabel.trim() || savingCategory) return;
    setSavingCategory(true);
    try {
      const res = await fetch("/api/gestao/recurrence-categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: newCatLabel.trim(),
          description: newCatDesc.trim(),
          color: newCatColor,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Erro ao criar categoria");
      setNewCatLabel("");
      setNewCatDesc("");
      clearGestaoClientCacheForTenant(tenant);
      toast.success(`Categoria "${data.category.label}" adicionada à taxonomia.`);
      await fetchQuality(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Falha ao criar categoria.");
    } finally {
      setSavingCategory(false);
    }
  };

  const handleToggleCategory = async (cat: RecurrenceCategoryItem) => {
    try {
      const res = await fetch("/api/gestao/recurrence-categories", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: cat.id, isActive: !cat.isActive }),
      });
      if (!res.ok) throw new Error("Falha ao atualizar categoria.");
      clearGestaoClientCacheForTenant(tenant);
      await fetchQuality(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erro ao atualizar categoria.");
    }
  };

  const handleUpdateMissingStatus = async (ids: string[], nextStatus: string) => {
    const key = ids[0] || "";
    setUpdatingSignalId(key);
    try {
      const res = await fetch("/api/gestao/missing-parts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Erro ao atualizar status");
      clearGestaoClientCacheForTenant(tenant);
      toast.success(
        `Status atualizado para "${MISSING_PART_STATUS_META[nextStatus]?.label || nextStatus}".`,
      );
      await Promise.all([fetchMissingParts(true), fetchQuality(true)]);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Falha ao salvar status.");
    } finally {
      setUpdatingSignalId(null);
    }
  };

  const handleExportMissingParts = (format: "xlsx" | "csv") => {
    const params = new URLSearchParams(scopeQueryString);
    params.set("tenantId", tenant);
    params.set("period", globalPeriod);
    params.set("status", mpStatusFilter);
    if (mpSearch.trim()) params.set("search", mpSearch.trim());
    params.set("format", format);
    window.open(`/api/gestao/missing-parts?${params.toString()}`, "_blank");
  };

  const handleOpenConversation = (conversationId: string) => {
    if (typeof openConversationInChat === "function") {
      void openConversationInChat(conversationId);
    } else {
      window.location.href = `/chat/${encodeURIComponent(conversationId)}`;
    }
  };

  const fetchNpsBandCases = useCallback(
    async (band: NpsBandKey, force = false) => {
      if (!scopeInitialized) return;
      setNpsModalLoading(true);
      setNpsModalError(null);
      try {
        const params = new URLSearchParams(scopeQueryString);
        params.set("tenantId", tenant);
        params.set("period", globalPeriod);
        params.set("npsBand", band);
        if (force) params.set("fresh", "1");
        const res = await fetch(`/api/gestao/quality-analytics?${params.toString()}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "Erro ao carregar atendimentos da faixa NPS.");
        setNpsModalItems(Array.isArray(data?.items) ? data.items : []);
        setNpsModalTotalCount(
          typeof data?.totalCount === "number"
            ? data.totalCount
            : Array.isArray(data?.items)
              ? data.items.length
              : 0,
        );
      } catch (err: unknown) {
        setNpsModalError(err instanceof Error ? err.message : "Falha ao carregar atendimentos.");
        setNpsModalItems([]);
        setNpsModalTotalCount(0);
      } finally {
        setNpsModalLoading(false);
      }
    },
    [globalPeriod, scopeInitialized, scopeQueryString, tenant],
  );

  const handleOpenNpsBandModal = (band: NpsBandKey) => {
    setNpsModalBand(band);
    setNpsModalSearch("");
    setNpsModalOperatorFilter("__all__");
    setNpsModalVisibleCount(30);
    void fetchNpsBandCases(band);
  };

  async function handleToggleDetractorAck(auditIds: string[], seen: boolean) {
    const uniqueIds = Array.from(new Set(auditIds.filter(Boolean)));
    if (uniqueIds.length === 0) return;

    const idSet = new Set(uniqueIds);
    const optimisticSeenAt = seen ? new Date().toISOString() : null;

    setAcknowledgingAuditIds((prev) => {
      const next = new Set(prev);
      for (const id of uniqueIds) next.add(id);
      return next;
    });

    setQualityData((prev) => {
      if (!prev?.nps?.detractorCases) return prev;
      const nextCases = prev.nps.detractorCases.map((item) =>
        idSet.has(item.auditId)
          ? {
              ...item,
              isSeen: seen,
              seenAt: optimisticSeenAt,
              seenByOperatorId: seen ? (item.seenByOperatorId ?? null) : null,
              seenByOperatorName: seen ? (item.seenByOperatorName ?? "Você") : null,
            }
          : item,
      );
      const seenCount = nextCases.filter((item) => Boolean(item.isSeen)).length;
      return {
        ...prev,
        nps: {
          ...prev.nps,
          detractorCases: nextCases,
          detractorSummary: {
            total: nextCases.length,
            pending: nextCases.length - seenCount,
            seen: seenCount,
          },
        },
      };
    });

    setNpsModalItems((prev) =>
      prev.map((item) =>
        idSet.has(item.auditId)
          ? {
              ...item,
              isSeen: seen,
              seenAt: optimisticSeenAt,
              seenByOperatorId: seen ? (item.seenByOperatorId ?? null) : null,
              seenByOperatorName: seen ? (item.seenByOperatorName ?? "Você") : null,
            }
          : item,
      ),
    );

    try {
      const params = new URLSearchParams(scopeQueryString);
      params.set("tenantId", tenant);
      const res = await fetch(`/api/gestao/quality-analytics?${params.toString()}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_detractor_ack",
          auditIds: uniqueIds,
          seen,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Falha ao atualizar status de revisão.");

      const updatedIds: string[] =
        Array.isArray(data?.updatedIds) && data.updatedIds.length > 0 ? data.updatedIds : uniqueIds;
      const updatedSet = new Set<string>(updatedIds);
      const serverAck = data?.managerAck as
        | { seenAt?: string; seenByOperatorId?: string; seenByOperatorName?: string }
        | null
        | undefined;

      setQualityData((prev) => {
        if (!prev?.nps?.detractorCases) return prev;
        const nextCases = prev.nps.detractorCases.map((item) =>
          updatedSet.has(item.auditId)
            ? {
                ...item,
                isSeen: seen,
                seenAt: seen ? (serverAck?.seenAt ?? optimisticSeenAt) : null,
                seenByOperatorId: seen ? (serverAck?.seenByOperatorId ?? null) : null,
                seenByOperatorName: seen ? (serverAck?.seenByOperatorName ?? null) : null,
              }
            : item,
        );
        const seenCount = nextCases.filter((item) => Boolean(item.isSeen)).length;
        return {
          ...prev,
          nps: {
            ...prev.nps,
            detractorCases: nextCases,
            detractorSummary: {
              total: nextCases.length,
              pending: nextCases.length - seenCount,
              seen: seenCount,
            },
          },
        };
      });

      setNpsModalItems((prev) =>
        prev.map((item) =>
          updatedSet.has(item.auditId)
            ? {
                ...item,
                isSeen: seen,
                seenAt: seen ? (serverAck?.seenAt ?? optimisticSeenAt) : null,
                seenByOperatorId: seen ? (serverAck?.seenByOperatorId ?? null) : null,
                seenByOperatorName: seen ? (serverAck?.seenByOperatorName ?? null) : null,
              }
            : item,
        ),
      );

      clearGestaoClientCacheForTenant(tenant);

      const count = updatedSet.size;
      toast.success(
        seen
          ? count === 1
            ? "Atendimento marcado como visto."
            : `${count} atendimentos marcados como vistos.`
          : count === 1
            ? "Atendimento devolvido para pendentes."
            : `${count} atendimentos devolvidos para pendentes.`,
        {
          action: {
            label: "Desfazer",
            onClick: () => {
              void handleToggleDetractorAck(updatedIds, !seen);
            },
          },
        },
      );
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erro ao salvar marcação.");
      await fetchQuality(true);
    } finally {
      setAcknowledgingAuditIds((prev) => {
        const next = new Set(prev);
        for (const id of uniqueIds) next.delete(id);
        return next;
      });
    }
  }

  const npsZone = NPS_ZONE_META[qualityData?.nps?.zone ?? "sem_dados"];
  const pendingInQueue = qualityData?.coverage?.pendingInQueueCount ?? 0;
  const eligiblePending = qualityData?.coverage?.eligiblePendingCount ?? 0;

  const detractorCasesAll = useMemo(
    () => qualityData?.nps?.detractorCases ?? [],
    [qualityData?.nps?.detractorCases],
  );

  const detractorStats = useMemo(() => {
    const total = detractorCasesAll.length;
    const seen = detractorCasesAll.filter((item) => Boolean(item.isSeen)).length;
    return {
      total,
      seen,
      pending: Math.max(0, total - seen),
    };
  }, [detractorCasesAll]);

  const filteredDetractorCases = useMemo(() => {
    if (detractorView === "pending") {
      return detractorCasesAll.filter((item) => !item.isSeen);
    }
    if (detractorView === "seen") {
      return detractorCasesAll.filter((item) => Boolean(item.isSeen));
    }
    return detractorCasesAll;
  }, [detractorCasesAll, detractorView]);

  const visibleDetractorCases = useMemo(
    () => filteredDetractorCases.slice(0, visibleDetractorCount),
    [filteredDetractorCases, visibleDetractorCount],
  );

  const remainingDetractorCount = Math.max(
    0,
    filteredDetractorCases.length - visibleDetractorCases.length,
  );

  const npsTrendPopulatedDays = useMemo(
    () => (qualityData?.nps?.trend ?? []).filter((t) => t.sampleCount > 0).length,
    [qualityData?.nps?.trend],
  );

  const npsModalOperatorOptions = useMemo(() => {
    const map = new Map<string, { key: string; name: string; count: number }>();
    for (const item of npsModalItems) {
      const key = item.operatorId ?? "__none__";
      const cur = map.get(key);
      if (cur) cur.count++;
      else map.set(key, { key, name: item.operatorName || "Sem operador", count: 1 });
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    );
  }, [npsModalItems]);

  const filteredNpsModalItems = useMemo(() => {
    const q = npsModalSearch.trim().toLowerCase();
    return npsModalItems.filter((item) => {
      if (npsModalOperatorFilter !== "__all__") {
        const opKey = item.operatorId ?? "__none__";
        if (opKey !== npsModalOperatorFilter) return false;
      }
      if (!q) return true;
      const haystack = [
        item.contactName,
        item.operatorName,
        item.sectorName,
        item.recurrenceCategoryLabel,
        item.machineModel,
        item.summary,
        item.weaknesses,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [npsModalItems, npsModalOperatorFilter, npsModalSearch]);

  const visibleNpsModalItems = useMemo(
    () => filteredNpsModalItems.slice(0, npsModalVisibleCount),
    [filteredNpsModalItems, npsModalVisibleCount],
  );

  const remainingNpsModalCount = Math.max(
    0,
    filteredNpsModalItems.length - visibleNpsModalItems.length,
  );

  const frictionList = useMemo(() => {
    const f = qualityData?.nps?.frictionFactors;
    if (!f) return [];
    return [
      { label: "Demora / Quebra de SLA", count: f.longResponseGap, color: "bg-rose-500" },
      { label: "Cliente Frustrado", count: f.frustratedClient, color: "bg-red-600" },
      { label: "Problema em Aberto / Não Resolvido", count: f.unresolved, color: "bg-amber-500" },
      { label: "Dúvida / Objeção Ignorada", count: f.missedObjection, color: "bg-orange-500" },
      { label: "Sem Próximo Passo / Follow-up", count: f.noFollowUp, color: "bg-yellow-500" },
      { label: "Tom / Postura Inadequada", count: f.rudeLanguage, color: "bg-purple-500" },
    ].sort((a, b) => b.count - a.count);
  }, [qualityData?.nps?.frictionFactors]);

  return (
    <div className="flex flex-col gap-4 pb-6 w-full max-w-full min-w-0">
      {/* Cabeçalho + Seletor de Sub-abas + Ações */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3 sm:p-3.5 shadow-soft min-w-0 max-w-full">
        <div className="flex items-center gap-1.5 w-full sm:w-auto max-w-full min-w-0 overflow-x-auto scrollbar-none">
          {(
            [
              {
                id: "nps" as QualitySubTab,
                label: "NPS IA (Satisfação)",
                icon: Gauge,
                badge:
                  qualityData?.nps?.npsIndex !== null && qualityData?.nps?.npsIndex !== undefined
                    ? `${qualityData.nps.npsIndex}`
                    : null,
              },
              {
                id: "recurrences" as QualitySubTab,
                label: "Recorrências (Motivos & Máquinas)",
                icon: Layers,
                badge:
                  (qualityData?.recurrences?.totalClassified ?? 0) > 0
                    ? String(qualityData?.recurrences?.totalClassified)
                    : null,
              },
              {
                id: "missing_parts" as QualitySubTab,
                label: "Peças & Insumos Faltantes",
                icon: PackageX,
                badge:
                  (qualityData?.missingPartsSummary?.openSignals ?? 0) > 0
                    ? String(qualityData?.missingPartsSummary?.openSignals)
                    : null,
                highlightBadge: (qualityData?.missingPartsSummary?.openSignals ?? 0) > 0,
              },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <AppNavLink
                key={item.id}
                isActive={active}
                href={buildUrlWithSearchParams(
                  buildAppRoutePath("analytics", { tabId: "quality" }),
                  { subtab: item.id === "nps" ? null : item.id },
                )}
                onNavigate={() => setSubTab(item.id)}
                className={cn(
                  "shrink-0 whitespace-nowrap min-h-10 md:min-h-8 inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 md:py-1.5 text-xs font-bold transition cursor-pointer border",
                  active
                    ? "bg-primary text-primary-foreground border-primary shadow-soft"
                    : "bg-muted/40 text-muted-foreground border-transparent hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{item.label}</span>
                {item.badge !== null && (
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.2 text-[10px] font-extrabold tabular-nums",
                      active
                        ? "bg-primary-foreground/20 text-primary-foreground"
                        : "highlightBadge" in item && item.highlightBadge
                          ? "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                          : "bg-background text-foreground border border-border",
                    )}
                  >
                    {item.badge}
                  </span>
                )}
              </AppNavLink>
            );
          })}
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          {qualityData?.period?.comparisonBadge && (
            <span className="hidden sm:inline-flex items-center gap-1 rounded-lg bg-muted/60 px-2.5 py-1 text-[11px] font-semibold text-muted-foreground border border-border/60">
              {qualityData.period.currentLabel} · {qualityData.period.comparisonBadge}
            </span>
          )}
          {onOpenOneOnOneDeck && (
            <SystemTooltip content="Abrir prévia e exportar PDF executivo 16:9 de Apresentação Mensal / One-on-One">
              <AppNavLink
                href={buildUrlWithSearchParams(
                  buildAppRoutePath("analytics", { tabId: "quality" }),
                  { deck: "all" },
                )}
                onNavigate={() => onOpenOneOnOneDeck(null)}
                className="w-full sm:w-auto min-h-10 md:min-h-8 inline-flex items-center justify-center gap-1.5 rounded-xl bg-primary/10 text-primary hover:bg-primary/20 border border-primary/25 px-3 py-1.5 text-xs font-bold transition cursor-pointer"
              >
                <FileText className="h-3.5 w-3.5 shrink-0" />
                <span>PDF 1:1 / Apresentação</span>
              </AppNavLink>
            </SystemTooltip>
          )}
        </div>
      </div>

      {/* Banner de Erro Visível (evita exibir estado vazio silencioso) */}
      {((subTab !== "missing_parts" && qualityError) ||
        (subTab === "missing_parts" && missingError)) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-300"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="font-semibold">
              {subTab === "missing_parts" ? missingError : qualityError}
            </span>
          </div>
          <button
            type="button"
            onClick={() =>
              void (subTab === "missing_parts" ? fetchMissingParts(true) : fetchQuality(true))
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-background/80 hover:bg-background px-3 py-1.5 text-[11px] font-bold text-foreground transition cursor-pointer shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Tentar novamente</span>
          </button>
        </div>
      )}

      {/* Banner de Cobertura / Fila Automática do Período */}
      {(eligiblePending > 0 || pendingInQueue > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/5 px-4 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-xl bg-primary/15 text-primary grid place-items-center shrink-0">
              {pendingInQueue > 0 ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-foreground">
                {pendingInQueue > 0
                  ? `${persona.name} está analisando ${pendingInQueue} atendimento(s) em segundo plano...`
                  : `${eligiblePending} atendimento(s) encerrado(s)/inativo(s) aguardando o próximo ciclo automático.`}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {pendingInQueue > 0
                  ? "Processamento automático contínuo em lotes controlados; os indicadores atualizam sozinhos."
                  : "Atendimentos finalizados e conversas inativas há 24h entram automaticamente a cada 15 min — não é necessário clicar."}
              </p>
            </div>
          </div>
          {eligiblePending > 0 && pendingInQueue === 0 && (
            <SystemTooltip content="Opcional: antecipa imediatamente até 35 atendimentos encerrados/inativos deste período em vez de aguardar o ciclo automático de 15 min">
              <button
                type="button"
                disabled={enqueuingBackfill}
                onClick={() => void handleTriggerPeriodBackfill()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-primary/30 bg-background/80 hover:bg-primary/10 text-primary px-3 py-1.5 text-[11px] font-bold disabled:opacity-50 transition cursor-pointer shrink-0"
              >
                {enqueuingBackfill ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>Antecipar agora</span>
              </button>
            </SystemTooltip>
          )}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SUB-ABA 1: NPS IMPLÍCITO (IA)                                          */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {subTab === "nps" && (
        <div className="flex flex-col gap-4">
          {loadingQuality && !qualityData ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground gap-2">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              <span className="text-sm font-medium">Calculando NPS Implícito IA...</span>
            </div>
          ) : (
            <>
              {/* Linha de KPIs principais */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="rounded-2xl border border-border bg-card p-5 shadow-soft flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
                      NPS Implícito (IA)
                    </span>
                    <DeltaPill
                      value={qualityData?.nps?.npsDeltaPoints}
                      suffix=" pts"
                      tooltip={`Comparado a ${qualityData?.period?.previousLabel || "período anterior"}`}
                    />
                  </div>
                  <div className="mt-3 flex items-baseline gap-2.5">
                    <span className={cn("text-4xl font-black tabular-nums", npsZone.colorClass)}>
                      {qualityData?.nps?.npsIndex !== null &&
                      qualityData?.nps?.npsIndex !== undefined
                        ? qualityData.nps.npsIndex
                        : "–"}
                    </span>
                    <span className="text-xs font-semibold text-muted-foreground">
                      (-100 a +100)
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        "inline-flex items-center rounded-lg border px-2 py-0.5 text-[10px] font-bold",
                        npsZone.badgeClass,
                      )}
                    >
                      {npsZone.label}
                    </span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      Nota média:{" "}
                      <strong className="text-foreground">
                        {qualityData?.nps?.avgNps10 !== null &&
                        qualityData?.nps?.avgNps10 !== undefined
                          ? `${qualityData.nps.avgNps10}/10`
                          : "–"}
                      </strong>
                    </span>
                  </div>
                  <div className="mt-2.5 pt-2 border-t border-line/70 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                    <SystemTooltip content="Fórmula oficial NPS: % Promotores (9–10) menos % Detratores (0–6). Atendimentos Neutros (7–8) entram na Nota Média, mas não pontuam no índice NPS.">
                      <span className="cursor-help underline decoration-dotted underline-offset-2 tabular-nums">
                        {qualityData?.nps?.promotersPct ?? 0}% Prom. −{" "}
                        {qualityData?.nps?.detractorsPct ?? 0}% Detr.
                      </span>
                    </SystemTooltip>
                    <span>Neutros não pontuam</span>
                  </div>
                </div>

                {/* Distribuição Promotores / Neutros / Detratores */}
                <div className="rounded-2xl border border-border bg-card p-5 shadow-soft md:col-span-2 flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
                      Distribuição NPS ({qualityData?.nps?.sampleCount ?? 0} atendimentos avaliados)
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      Avaliado automaticamente por {persona.name}
                    </span>
                  </div>

                  {/* Barra empilhada */}
                  <div className="mt-4 h-4 w-full rounded-full bg-muted overflow-hidden flex">
                    {(qualityData?.nps?.promotersPct ?? 0) > 0 && (
                      <SystemTooltip
                        content={`Promotores (nota 9–10): ${qualityData?.nps?.promoters} (${qualityData?.nps?.promotersPct}%) — Clique para ver os atendimentos`}
                      >
                        <button
                          type="button"
                          onClick={() => handleOpenNpsBandModal("promoter")}
                          aria-label="Ver atendimentos Promotores"
                          className="h-full bg-emerald-500 hover:brightness-110 transition-all cursor-pointer"
                          style={{ width: `${qualityData?.nps?.promotersPct ?? 0}%` }}
                        />
                      </SystemTooltip>
                    )}
                    {(qualityData?.nps?.passivesPct ?? 0) > 0 && (
                      <SystemTooltip
                        content={`Neutros (nota 7–8): ${qualityData?.nps?.passives} (${qualityData?.nps?.passivesPct}%) — Clique para ver os atendimentos`}
                      >
                        <button
                          type="button"
                          onClick={() => handleOpenNpsBandModal("passive")}
                          aria-label="Ver atendimentos Neutros"
                          className="h-full bg-amber-400 hover:brightness-110 transition-all cursor-pointer"
                          style={{ width: `${qualityData?.nps?.passivesPct ?? 0}%` }}
                        />
                      </SystemTooltip>
                    )}
                    {(qualityData?.nps?.detractorsPct ?? 0) > 0 && (
                      <SystemTooltip
                        content={`Detratores (nota 0–6): ${qualityData?.nps?.detractors} (${qualityData?.nps?.detractorsPct}%) — Clique para ver os atendimentos`}
                      >
                        <button
                          type="button"
                          onClick={() => handleOpenNpsBandModal("detractor")}
                          aria-label="Ver atendimentos Detratores"
                          className="h-full bg-rose-500 hover:brightness-110 transition-all cursor-pointer"
                          style={{ width: `${qualityData?.nps?.detractorsPct ?? 0}%` }}
                        />
                      </SystemTooltip>
                    )}
                  </div>

                  <div className="mt-4 grid grid-cols-3 gap-2">
                    <SystemTooltip content="Clique para listar todos os atendimentos Promotores (nota 9–10) e seus operadores">
                      <button
                        type="button"
                        onClick={() => handleOpenNpsBandModal("promoter")}
                        className="group rounded-xl bg-emerald-500/8 hover:bg-emerald-500/14 border border-emerald-500/20 hover:border-emerald-500/45 p-2.5 text-left transition cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                            <Smile className="h-3.5 w-3.5" /> Promotores (9–10)
                          </span>
                          <ExternalLink className="h-3 w-3 text-emerald-600/60 group-hover:text-emerald-600 dark:text-emerald-400/60 dark:group-hover:text-emerald-400 transition shrink-0" />
                        </div>
                        <p className="mt-1 text-lg font-black text-foreground tabular-nums">
                          {qualityData?.nps?.promotersPct ?? 0}%{" "}
                          <span className="text-xs font-semibold text-muted-foreground">
                            ({qualityData?.nps?.promoters ?? 0})
                          </span>
                        </p>
                      </button>
                    </SystemTooltip>
                    <SystemTooltip content="Clique para listar todos os atendimentos Neutros (nota 7–8) e seus operadores">
                      <button
                        type="button"
                        onClick={() => handleOpenNpsBandModal("passive")}
                        className="group rounded-xl bg-amber-500/8 hover:bg-amber-500/14 border border-amber-500/20 hover:border-amber-500/45 p-2.5 text-left transition cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-400">
                            <Meh className="h-3.5 w-3.5" /> Neutros (7–8)
                          </span>
                          <ExternalLink className="h-3 w-3 text-amber-600/60 group-hover:text-amber-600 dark:text-amber-400/60 dark:group-hover:text-amber-400 transition shrink-0" />
                        </div>
                        <p className="mt-1 text-lg font-black text-foreground tabular-nums">
                          {qualityData?.nps?.passivesPct ?? 0}%{" "}
                          <span className="text-xs font-semibold text-muted-foreground">
                            ({qualityData?.nps?.passives ?? 0})
                          </span>
                        </p>
                      </button>
                    </SystemTooltip>
                    <SystemTooltip content="Clique para listar todos os atendimentos Detratores (nota 0–6) e seus operadores">
                      <button
                        type="button"
                        onClick={() => handleOpenNpsBandModal("detractor")}
                        className="group rounded-xl bg-rose-500/8 hover:bg-rose-500/14 border border-rose-500/20 hover:border-rose-500/45 p-2.5 text-left transition cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="flex items-center gap-1 text-[10px] font-bold text-rose-700 dark:text-rose-400">
                            <Frown className="h-3.5 w-3.5" /> Detratores (0–6)
                          </span>
                          <ExternalLink className="h-3 w-3 text-rose-600/60 group-hover:text-rose-600 dark:text-rose-400/60 dark:group-hover:text-rose-400 transition shrink-0" />
                        </div>
                        <p className="mt-1 text-lg font-black text-foreground tabular-nums">
                          {qualityData?.nps?.detractorsPct ?? 0}%{" "}
                          <span className="text-xs font-semibold text-muted-foreground">
                            ({qualityData?.nps?.detractors ?? 0})
                          </span>
                        </p>
                      </button>
                    </SystemTooltip>
                  </div>
                </div>

                {/* Score QA + Taxa de Resolução */}
                <div className="rounded-2xl border border-border bg-card p-5 shadow-soft flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
                      Score QA &amp; Resolução
                    </span>
                    <DeltaPill value={qualityData?.nps?.scoreDelta} suffix=" pts" />
                  </div>
                  <div className="mt-3">
                    <p className="text-3xl font-black text-foreground tabular-nums">
                      {qualityData?.nps?.avgScore100 !== null &&
                      qualityData?.nps?.avgScore100 !== undefined
                        ? `${qualityData.nps.avgScore100}/100`
                        : "–"}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      Desempenho técnico do operador (separado do NPS do cliente)
                    </p>
                  </div>
                  <div className="mt-3 pt-3 border-t border-line flex items-center justify-between text-xs">
                    <span className="text-muted-foreground font-medium">Taxa de Resolução IA</span>
                    <span className="font-extrabold text-foreground tabular-nums">
                      {qualityData?.recurrences?.resolutionRatePct !== null &&
                      qualityData?.recurrences?.resolutionRatePct !== undefined
                        ? `${qualityData.recurrences.resolutionRatePct}%`
                        : "–"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Evolução do NPS + Fatores de Atrito */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="lg:col-span-2 rounded-2xl border border-border bg-card p-5 shadow-soft">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div>
                      <h3 className="text-sm font-extrabold text-foreground">
                        Evolução do NPS Implícito no Período
                      </h3>
                      <p className="text-[11px] text-muted-foreground">
                        {trendMetric === "avgNps10"
                          ? "Acompanhamento diário da nota média (0–10) por data real do atendimento"
                          : "Acompanhamento diário do índice NPS (-100 a +100) por data real do atendimento"}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {npsTrendPopulatedDays === 1 && (
                        <span className="rounded-lg border border-border bg-muted/50 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                          1 dia com avaliações
                        </span>
                      )}
                      <div className="inline-flex items-center rounded-xl border border-border bg-background/80 p-0.5 gap-0.5">
                        <button
                          type="button"
                          onClick={() => setTrendMetric("avgNps10")}
                          className={cn(
                            "min-h-9 md:min-h-7 inline-flex items-center rounded-lg px-3 md:px-2.5 py-1 text-[10px] font-bold transition cursor-pointer",
                            trendMetric === "avgNps10"
                              ? "bg-foreground text-background"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          Nota 0–10
                        </button>
                        <button
                          type="button"
                          onClick={() => setTrendMetric("npsIndex")}
                          className={cn(
                            "min-h-9 md:min-h-7 inline-flex items-center rounded-lg px-3 md:px-2.5 py-1 text-[10px] font-bold transition cursor-pointer",
                            trendMetric === "npsIndex"
                              ? "bg-foreground text-background"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          Índice NPS
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="h-56">
                    {npsTrendPopulatedDays > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart
                          data={qualityData?.nps?.trend || []}
                          margin={{ top: 10, right: 14, left: -14, bottom: 0 }}
                        >
                          <defs>
                            <linearGradient id="npsAreaGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="var(--primary)" stopOpacity={0.35} />
                              <stop offset="95%" stopColor="var(--primary)" stopOpacity={0.03} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid
                            strokeDasharray="3 3"
                            vertical={false}
                            stroke="var(--border)"
                          />
                          <XAxis
                            dataKey="label"
                            stroke="var(--muted-foreground)"
                            fontSize={10}
                            tickLine={false}
                          />
                          <YAxis
                            domain={trendMetric === "avgNps10" ? [0, 10] : [-100, 100]}
                            stroke="var(--muted-foreground)"
                            fontSize={10}
                            tickLine={false}
                          />
                          {trendMetric === "npsIndex" && (
                            <ReferenceLine
                              y={0}
                              stroke="var(--muted-foreground)"
                              strokeDasharray="4 4"
                              strokeOpacity={0.55}
                            />
                          )}
                          <RechartsTooltip
                            content={({ active, payload }) => {
                              if (!active || !payload || payload.length === 0) return null;
                              const row = payload[0]?.payload as
                                QualityAnalyticsPayload["nps"]["trend"][number] | undefined;
                              if (!row) return null;
                              return (
                                <div className="rounded-xl border border-border bg-card px-3 py-2 shadow-lg text-[11px] space-y-1">
                                  <p className="font-extrabold text-foreground">
                                    Dia {row.label}{" "}
                                    <span className="font-semibold text-muted-foreground">
                                      ({row.sampleCount} avaliaç
                                      {row.sampleCount === 1 ? "ão" : "ões"})
                                    </span>
                                  </p>
                                  {row.sampleCount > 0 ? (
                                    <>
                                      <div className="flex items-center justify-between gap-4 tabular-nums">
                                        <span className="text-muted-foreground">Nota Média:</span>
                                        <strong className="text-foreground">
                                          {row.avgNps10 !== null ? `${row.avgNps10}/10` : "–"}
                                        </strong>
                                      </div>
                                      <div className="flex items-center justify-between gap-4 tabular-nums">
                                        <span className="text-muted-foreground">Índice NPS:</span>
                                        <strong className="text-foreground">
                                          {row.npsIndex !== null
                                            ? row.npsIndex > 0
                                              ? `+${row.npsIndex}`
                                              : row.npsIndex
                                            : "–"}
                                        </strong>
                                      </div>
                                      <div className="pt-1 border-t border-line flex items-center gap-2.5 text-[10px] font-bold tabular-nums">
                                        <span className="text-emerald-600 dark:text-emerald-400">
                                          {row.promoters} Prom.
                                        </span>
                                        <span className="text-amber-600 dark:text-amber-400">
                                          {row.passives} Neut.
                                        </span>
                                        <span className="text-rose-600 dark:text-rose-400">
                                          {row.detractors} Detr.
                                        </span>
                                      </div>
                                    </>
                                  ) : (
                                    <p className="text-muted-foreground">
                                      Sem avaliações neste dia.
                                    </p>
                                  )}
                                </div>
                              );
                            }}
                          />
                          <Area
                            type="monotone"
                            dataKey={trendMetric}
                            stroke="var(--primary)"
                            strokeWidth={2.5}
                            fill="url(#npsAreaGrad)"
                            dot={{
                              r: 4,
                              fill: "var(--primary)",
                              stroke: "var(--card)",
                              strokeWidth: 2,
                            }}
                            activeDot={{
                              r: 6,
                              fill: "var(--primary)",
                              stroke: "var(--card)",
                              strokeWidth: 2,
                            }}
                            connectNulls
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="h-full flex flex-col items-center justify-center text-muted-foreground gap-2">
                        <Activity className="h-6 w-6 opacity-40" />
                        <span className="text-xs">
                          Sem avaliações concluídas neste período ainda.
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-2xl border border-border bg-card p-5 shadow-soft flex flex-col">
                  <h3 className="text-sm font-extrabold text-foreground">
                    Principais Fatores de Atrito
                  </h3>
                  <p className="text-[11px] text-muted-foreground mb-4">
                    O que mais derrubou a experiência do cliente no período
                  </p>
                  <div className="space-y-3 flex-1">
                    {frictionList.map((item) => {
                      const total = Math.max(1, qualityData?.nps?.sampleCount ?? 1);
                      const pct = Math.round((item.count / total) * 100);
                      return (
                        <div key={item.label} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-foreground truncate pr-2">
                              {item.label}
                            </span>
                            <span className="font-extrabold text-foreground tabular-nums shrink-0">
                              {item.count}{" "}
                              <span className="text-[10px] font-medium text-muted-foreground">
                                ({pct}%)
                              </span>
                            </span>
                          </div>
                          <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                            <div
                              className={cn("h-full rounded-full", item.color)}
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Ranking NPS por Operador */}
              <div className="rounded-2xl border border-border bg-card shadow-soft overflow-hidden min-w-0 max-w-full">
                <div className="px-4 sm:px-5 py-3.5 border-b border-line flex items-center justify-between">
                  <div className="min-w-0">
                    <h3 className="text-sm font-extrabold text-foreground">
                      NPS Implícito &amp; Qualidade por Operador
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      Comparação macro de satisfação, resolução e atritos por integrante do escopo
                    </p>
                  </div>
                </div>

                {/* Versão Mobile em Cards (375px) */}
                <div className="md:hidden divide-y divide-line">
                  {(qualityData?.nps?.byOperator?.length ?? 0) === 0 ? (
                    <div className="py-10 px-4 text-center text-xs text-muted-foreground">
                      Nenhum operador com atendimentos avaliados neste recorte.
                    </div>
                  ) : (
                    qualityData?.nps?.byOperator.map((op) => (
                      <div key={op.operatorId} className="p-4 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <QualityOperatorAvatar
                              name={op.operatorName}
                              avatar={op.operatorAvatar}
                              size="md"
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-foreground truncate">
                                {op.operatorName}
                              </p>
                              <p className="text-[11px] text-muted-foreground truncate">
                                {op.sectorName} · {op.auditedCount} aval.
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={cn(
                                "inline-flex items-center rounded-lg border px-2 py-0.5 text-xs font-black tabular-nums",
                                (op.npsIndex ?? 0) >= 50
                                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                                  : (op.npsIndex ?? 0) >= 0
                                    ? "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                                    : "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400",
                              )}
                            >
                              NPS {op.npsIndex ?? "–"}
                            </span>
                            <DeltaPill value={op.npsDeltaPoints} suffix=" pts" />
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2 text-xs">
                          <div className="rounded-xl bg-muted/30 border border-line px-2.5 py-1.5">
                            <span className="text-[10px] text-muted-foreground block">Nota 0–10</span>
                            <span className="font-bold text-foreground tabular-nums">
                              {op.avgNps10 !== null ? op.avgNps10 : "–"}
                            </span>
                          </div>
                          <div className="rounded-xl bg-muted/30 border border-line px-2.5 py-1.5">
                            <span className="text-[10px] text-muted-foreground block">Score QA</span>
                            <span className="font-bold text-foreground tabular-nums">
                              {op.avgScore100 !== null ? `${op.avgScore100}/100` : "–"}
                            </span>
                          </div>
                          <div className="rounded-xl bg-muted/30 border border-line px-2.5 py-1.5">
                            <span className="text-[10px] text-muted-foreground block">Resolução</span>
                            <span className="font-bold text-foreground tabular-nums">
                              {op.resolutionRatePct !== null ? `${op.resolutionRatePct}%` : "–"}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <div className="text-xs tabular-nums">
                            <span className="text-[10px] font-semibold text-muted-foreground mr-1.5">
                              P / N / D:
                            </span>
                            <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                              {op.promoters}
                            </span>
                            <span className="text-muted-foreground"> / </span>
                            <span className="text-amber-600 dark:text-amber-400 font-bold">
                              {op.passives}
                            </span>
                            <span className="text-muted-foreground"> / </span>
                            <span className="text-rose-600 dark:text-rose-400 font-bold">
                              {op.detractors}
                            </span>
                          </div>

                          {onOpenOneOnOneDeck && (
                            <AppNavLink
                              href={buildUrlWithSearchParams(
                                buildAppRoutePath("analytics", { tabId: "quality" }),
                                { deck: op.operatorId },
                              )}
                              onNavigate={() => onOpenOneOnOneDeck(op.operatorId)}
                              className="min-h-9 inline-flex items-center gap-1.5 rounded-xl border border-border bg-muted/40 hover:border-primary/40 hover:text-primary px-3 py-1.5 text-xs font-bold transition cursor-pointer"
                            >
                              <FileText className="h-3.5 w-3.5" /> PDF 1:1
                            </AppNavLink>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Versão Desktop em Tabela */}
                <div className="hidden md:block w-full max-w-full min-w-0 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                        <th className="text-left px-4 py-2.5">Operador</th>
                        <th className="text-left px-3 py-2.5">Setor</th>
                        <th className="text-right px-3 py-2.5">Avaliados</th>
                        <th className="text-right px-3 py-2.5">NPS IA</th>
                        <th className="text-right px-3 py-2.5">Variação</th>
                        <th className="text-right px-3 py-2.5">Nota 0–10</th>
                        <th className="text-right px-3 py-2.5">Score QA</th>
                        <th className="text-right px-3 py-2.5">Resolução</th>
                        <th className="text-center px-3 py-2.5">P / N / D</th>
                        {onOpenOneOnOneDeck && <th className="text-right px-4 py-2.5">1:1</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {(qualityData?.nps?.byOperator?.length ?? 0) === 0 ? (
                        <tr>
                          <td
                            colSpan={onOpenOneOnOneDeck ? 10 : 9}
                            className="py-10 text-center text-muted-foreground"
                          >
                            Nenhum operador com atendimentos avaliados neste recorte.
                          </td>
                        </tr>
                      ) : (
                        qualityData?.nps?.byOperator.map((op) => (
                          <tr key={op.operatorId} className="hover:bg-muted/30 transition">
                            <td className="px-4 py-2.5 font-bold text-foreground">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <QualityOperatorAvatar
                                  name={op.operatorName}
                                  avatar={op.operatorAvatar}
                                  size="md"
                                />
                                <span className="truncate">{op.operatorName}</span>
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-muted-foreground">{op.sectorName}</td>
                            <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                              {op.auditedCount}
                            </td>
                            <td className="px-3 py-2.5 text-right font-black tabular-nums">
                              <span
                                className={
                                  (op.npsIndex ?? 0) >= 50
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : (op.npsIndex ?? 0) >= 0
                                      ? "text-amber-600 dark:text-amber-400"
                                      : "text-rose-600 dark:text-rose-400"
                                }
                              >
                                {op.npsIndex ?? "–"}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <DeltaPill value={op.npsDeltaPoints} suffix=" pts" />
                            </td>
                            <td className="px-3 py-2.5 text-right font-bold tabular-nums">
                              {op.avgNps10 !== null ? `${op.avgNps10}` : "–"}
                            </td>
                            <td className="px-3 py-2.5 text-right font-bold tabular-nums">
                              {op.avgScore100 !== null ? `${op.avgScore100}/100` : "–"}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums">
                              {op.resolutionRatePct !== null ? `${op.resolutionRatePct}%` : "–"}
                            </td>
                            <td className="px-3 py-2.5 text-center tabular-nums">
                              <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                                {op.promoters}
                              </span>
                              <span className="text-muted-foreground"> / </span>
                              <span className="text-amber-600 dark:text-amber-400 font-bold">
                                {op.passives}
                              </span>
                              <span className="text-muted-foreground"> / </span>
                              <span className="text-rose-600 dark:text-rose-400 font-bold">
                                {op.detractors}
                              </span>
                            </td>
                            {onOpenOneOnOneDeck && (
                              <td className="px-4 py-2.5 text-right">
                                <SystemTooltip
                                  content={`Gerar PDF Individual 1:1 de ${op.operatorName}`}
                                >
                                  <AppNavLink
                                    href={buildUrlWithSearchParams(
                                      buildAppRoutePath("analytics", { tabId: "quality" }),
                                      { deck: op.operatorId },
                                    )}
                                    onNavigate={() => onOpenOneOnOneDeck(op.operatorId)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/40 hover:border-primary/40 hover:text-primary px-2 py-1 text-[10px] font-bold transition cursor-pointer"
                                  >
                                    <FileText className="h-3 w-3" /> PDF 1:1
                                  </AppNavLink>
                                </SystemTooltip>
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Lista de Atendimentos Detratores / Frustrados */}
              {detractorStats.total > 0 && (
                <div className="rounded-2xl border border-rose-500/25 bg-card shadow-soft overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-line bg-rose-500/5 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <AlertTriangle className="h-4 w-4 text-rose-500" />
                      <h3 className="text-sm font-extrabold text-foreground">
                        Atendimentos Detratores / Clientes Frustrados
                      </h3>
                      {detractorStats.pending > 0 ? (
                        <span className="inline-flex items-center rounded-full bg-rose-500/15 border border-rose-500/25 px-2 py-0.5 text-[10px] font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                          {detractorStats.pending} pendente
                          {detractorStats.pending === 1 ? "" : "s"}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/25 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 dark:text-emerald-400">
                          <Check className="h-3 w-3" />
                          Tudo visto
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex items-center rounded-xl border border-border bg-background/80 p-0.5 gap-0.5">
                        {(
                          [
                            { key: "pending", label: "Pendentes", count: detractorStats.pending },
                            { key: "seen", label: "Vistos", count: detractorStats.seen },
                            { key: "all", label: "Todos", count: detractorStats.total },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.key}
                            type="button"
                            onClick={() => setDetractorView(opt.key)}
                            className={cn(
                              "min-h-9 md:min-h-7 inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition cursor-pointer tabular-nums",
                              detractorView === opt.key
                                ? "bg-foreground text-background shadow-xs"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            <span>{opt.label}</span>
                            <span
                              className={cn(
                                "text-[10px]",
                                detractorView === opt.key ? "opacity-80" : "opacity-65",
                              )}
                            >
                              ({opt.count})
                            </span>
                          </button>
                        ))}
                      </div>

                      {detractorView === "pending" && visibleDetractorCases.length >= 2 && (
                        <SystemTooltip content="Marca como vistos todos os atendimentos exibidos agora para ocultar da fila de pendentes">
                          <button
                            type="button"
                            disabled={visibleDetractorCases.some((c) =>
                              acknowledgingAuditIds.has(c.auditId),
                            )}
                            onClick={() =>
                              void handleToggleDetractorAck(
                                visibleDetractorCases.map((c) => c.auditId),
                                true,
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 px-2.5 py-1 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>Marcar {visibleDetractorCases.length} vistos</span>
                          </button>
                        </SystemTooltip>
                      )}
                    </div>
                  </div>

                  {filteredDetractorCases.length === 0 ? (
                    <div className="px-5 py-8 text-center flex flex-col items-center gap-2.5">
                      {detractorView === "pending" ? (
                        <>
                          <div className="h-10 w-10 rounded-full bg-emerald-500/12 border border-emerald-500/25 flex items-center justify-center">
                            <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                          </div>
                          <div className="space-y-1 max-w-md">
                            <p className="text-sm font-extrabold text-foreground">
                              Tudo revisado neste período!
                            </p>
                            <p className="text-xs text-muted-foreground">
                              Todos os {detractorStats.total} atendimentos detratores/frustrados já
                              foram marcados como vistos. Se um cliente enviar novas mensagens após
                              a revisão, o caso volta automaticamente para Pendentes.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setDetractorView("seen")}
                            className="mt-1 inline-flex items-center gap-1.5 rounded-xl border border-border bg-background hover:border-primary/40 hover:text-primary px-3 py-1.5 text-xs font-bold transition cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Ver vistos ({detractorStats.seen})</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <p className="text-xs font-semibold text-muted-foreground">
                            Nenhum atendimento marcado como visto neste período ainda.
                          </p>
                          <button
                            type="button"
                            onClick={() => setDetractorView("pending")}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background hover:border-primary/40 hover:text-primary px-3 py-1.5 text-xs font-bold transition cursor-pointer"
                          >
                            <span>Voltar para pendentes ({detractorStats.pending})</span>
                          </button>
                        </>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="divide-y divide-line">
                        {visibleDetractorCases.map((item) => {
                          const isAckLoading = acknowledgingAuditIds.has(item.auditId);
                          const isSeen = Boolean(item.isSeen);
                          const seenDateLabel = formatShortSeenAt(item.seenAt);
                          return (
                            <div
                              key={item.auditId}
                              className={cn(
                                "px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-muted/30 transition",
                                isSeen && "bg-muted/15 opacity-85 hover:opacity-100",
                              )}
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={cn(
                                      "inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-black tabular-nums",
                                      item.npsScore !== null && item.npsScore >= 7
                                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                                        : "bg-rose-500/15 text-rose-600 dark:text-rose-400",
                                    )}
                                  >
                                    {item.npsScore !== null
                                      ? item.npsScore <= 6
                                        ? `NPS ${item.npsScore}/10 · Detrator`
                                        : `NPS ${item.npsScore}/10 · Atrito`
                                      : "Frustrado"}
                                  </span>
                                  <span className="text-xs font-extrabold text-foreground">
                                    {item.contactName}
                                  </span>
                                  <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                    <span>·</span>
                                    <QualityOperatorAvatar
                                      name={item.operatorName}
                                      avatar={item.operatorAvatar}
                                      size="sm"
                                    />
                                    <span>
                                      {item.operatorName} ({item.sectorName})
                                    </span>
                                  </span>
                                  {item.recurrenceCategoryLabel && (
                                    <span className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-semibold text-foreground">
                                      {item.recurrenceCategoryLabel}
                                    </span>
                                  )}
                                  {item.machineModel && (
                                    <span className="rounded-md bg-primary/10 text-primary px-2 py-0.5 text-[10px] font-bold">
                                      {item.machineModel}
                                    </span>
                                  )}
                                  {isSeen && (
                                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/12 border border-emerald-500/25 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                                      <Check className="h-3 w-3" />
                                      <span>
                                        Visto por {getFirstName(item.seenByOperatorName)}
                                        {seenDateLabel ? ` · ${seenDateLabel}` : ""}
                                      </span>
                                    </span>
                                  )}
                                </div>
                                {item.weaknesses && (
                                  <p className="text-xs text-muted-foreground line-clamp-2">
                                    <strong className="text-foreground">Motivo:</strong>{" "}
                                    {item.weaknesses}
                                  </p>
                                )}
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                {!isSeen ? (
                                  <SystemTooltip content="Marcar como visto e ocultar da fila de pendentes">
                                    <button
                                      type="button"
                                      disabled={isAckLoading}
                                      onClick={() =>
                                        void handleToggleDetractorAck([item.auditId], true)
                                      }
                                      className="min-h-9 md:min-h-7 inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 px-3 py-1.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                                    >
                                      {isAckLoading ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <Check className="h-3.5 w-3.5" />
                                      )}
                                      <span>Visto</span>
                                    </button>
                                  </SystemTooltip>
                                ) : (
                                  <SystemTooltip content="Desmarcar visto e devolver este atendimento para Pendentes">
                                    <button
                                      type="button"
                                      disabled={isAckLoading}
                                      onClick={() =>
                                        void handleToggleDetractorAck([item.auditId], false)
                                      }
                                      className="min-h-9 md:min-h-7 inline-flex items-center gap-1.5 rounded-xl border border-border bg-background hover:border-amber-500/40 hover:text-amber-600 dark:hover:text-amber-400 px-3 py-1.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                                    >
                                      {isAckLoading ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <RotateCcw className="h-3 w-3" />
                                      )}
                                      <span>Desmarcar</span>
                                    </button>
                                  </SystemTooltip>
                                )}
                                <SystemTooltip content="Abrir esta conversa diretamente no módulo de Chat">
                                  <AppNavLink
                                    href={buildChatRoutePath(item.conversationId)}
                                    onNavigate={() => handleOpenConversation(item.conversationId)}
                                    className="min-h-9 md:min-h-7 inline-flex items-center gap-1.5 rounded-xl border border-border bg-background hover:border-primary/40 hover:text-primary px-3 py-1.5 text-[11px] font-bold transition cursor-pointer"
                                  >
                                    <span>Abrir conversa</span>
                                    <ExternalLink className="h-3 w-3" />
                                  </AppNavLink>
                                </SystemTooltip>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {remainingDetractorCount > 0 && (
                        <div className="px-5 py-3 border-t border-line bg-muted/20 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            Exibindo{" "}
                            <strong className="text-foreground">
                              {visibleDetractorCases.length}
                            </strong>{" "}
                            de{" "}
                            <strong className="text-foreground">
                              {filteredDetractorCases.length}
                            </strong>{" "}
                            {detractorView === "pending"
                              ? "pendentes"
                              : detractorView === "seen"
                                ? "vistos"
                                : "atendimentos"}
                          </span>
                          <button
                            type="button"
                            onClick={() => setVisibleDetractorCount((prev) => prev + 15)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background hover:border-primary/40 hover:text-primary px-3.5 py-1.5 text-[11px] font-bold transition cursor-pointer"
                          >
                            <span>
                              Mostrar mais (+{Math.min(15, remainingDetractorCount)} de{" "}
                              {remainingDetractorCount} restantes)
                            </span>
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SUB-ABA 2: RECORRÊNCIAS (CATEGORIAS + MÁQUINAS × PROBLEMAS)            */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {subTab === "recurrences" && (
        <div className="flex flex-col gap-4">
          {/* Barra de controles de Recorrências */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "both", label: "Visão Combinada (Motivos + Máquinas)" },
                  { id: "category", label: "Apenas por Motivo" },
                  { id: "machine", label: "Apenas por Máquina" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRecurrenceAxis(opt.id)}
                  className={cn(
                    "min-h-9 md:min-h-8 inline-flex items-center rounded-xl px-3 py-1.5 text-xs font-bold border transition cursor-pointer",
                    recurrenceAxis === opt.id
                      ? "bg-foreground text-background border-foreground"
                      : "bg-card text-muted-foreground border-border hover:text-foreground",
                  )}
                >
                  {opt.label}
                </button>
              ))}
              {(selectedCategoryKey || selectedMachineModel) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCategoryKey(null);
                    setSelectedMachineModel(null);
                  }}
                  className="min-h-9 md:min-h-8 inline-flex items-center gap-1 rounded-xl bg-primary/10 text-primary border border-primary/25 px-2.5 py-1.5 text-xs font-bold cursor-pointer"
                >
                  <X className="h-3 w-3" />
                  Limpar filtro
                  {selectedCategoryKey ? ` (${selectedCategoryKey})` : ""}
                  {selectedMachineModel ? ` (${selectedMachineModel})` : ""}
                </button>
              )}
            </div>

            <SystemTooltip content="Adicionar, renomear ou desativar categorias padronizadas de recorrência">
              <button
                type="button"
                onClick={() => setCategoriesModalOpen(true)}
                className="min-h-9 md:min-h-8 inline-flex items-center gap-1.5 rounded-xl border border-border bg-card hover:border-primary/40 hover:text-primary px-3 py-1.5 text-xs font-bold transition cursor-pointer"
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span>Gerenciar Categorias</span>
              </button>
            </SystemTooltip>
          </div>

          {/* 2 Eixos: Categorias & Máquinas */}
          <div
            className={cn(
              "grid gap-4",
              recurrenceAxis === "both" ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1",
            )}
          >
            {/* Eixo 1: Por Categoria / Motivo */}
            {recurrenceAxis !== "machine" && (
              <div className="rounded-2xl border border-border bg-card p-5 shadow-soft flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-extrabold text-foreground">
                      Maiores Recorrências por Motivo
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      Clique em uma categoria para filtrar as conversas abaixo
                    </p>
                  </div>
                  <DeltaPill value={qualityData?.recurrences?.deltaPct} />
                </div>

                {(qualityData?.recurrences?.byCategory?.length ?? 0) === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">
                    Nenhuma recorrência classificada neste período ainda.
                  </div>
                ) : (
                  <>
                    <div className="h-52">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={qualityData?.recurrences?.byCategory.slice(0, 8) || []}
                          layout="vertical"
                          margin={{ top: 4, right: 16, left: 8, bottom: 4 }}
                        >
                          <CartesianGrid
                            strokeDasharray="3 3"
                            horizontal={false}
                            stroke="var(--border)"
                          />
                          <XAxis type="number" fontSize={10} stroke="var(--muted-foreground)" />
                          <YAxis
                            type="category"
                            dataKey="label"
                            width={150}
                            fontSize={10}
                            stroke="var(--muted-foreground)"
                          />
                          <RechartsTooltip
                            contentStyle={{
                              backgroundColor: "var(--card)",
                              borderColor: "var(--border)",
                              borderRadius: "12px",
                              fontSize: "11px",
                            }}
                          />
                          <Bar
                            dataKey="count"
                            name="Atendimentos"
                            radius={[0, 6, 6, 0]}
                            barSize={16}
                          >
                            {(qualityData?.recurrences?.byCategory.slice(0, 8) || []).map(
                              (entry) => (
                                <Cell key={entry.key} fill={entry.color || "var(--primary)"} />
                              ),
                            )}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>

                    <div className="divide-y divide-line border-t border-line">
                      {qualityData?.recurrences?.byCategory.map((cat) => {
                        const active = selectedCategoryKey === cat.key;
                        return (
                          <button
                            key={cat.key}
                            type="button"
                            onClick={() =>
                              setSelectedCategoryKey((prev) => (prev === cat.key ? null : cat.key))
                            }
                            className={cn(
                              "w-full flex items-center justify-between gap-3 py-2.5 px-2 text-left rounded-lg transition cursor-pointer",
                              active ? "bg-primary/10" : "hover:bg-muted/40",
                            )}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="h-2.5 w-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: cat.color }}
                              />
                              <span className="text-xs font-bold text-foreground truncate">
                                {cat.label}
                              </span>
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0 tabular-nums text-xs">
                              <span className="font-black text-foreground">{cat.count}</span>
                              <span className="text-[11px] text-muted-foreground w-11 text-right">
                                {cat.sharePct}%
                              </span>
                              <DeltaPill value={cat.deltaPct} invertGood />
                              {cat.npsIndex !== null && (
                                <span className="text-[10px] font-bold text-muted-foreground w-14 text-right">
                                  NPS {cat.npsIndex}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Eixo 2: Por Máquina / Modelo (cruzando Máquina × Top Problemas) */}
            {recurrenceAxis !== "category" && (
              <div className="rounded-2xl border border-border bg-card p-5 shadow-soft flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-extrabold text-foreground flex items-center gap-1.5">
                      <Wrench className="h-4 w-4 text-primary" />
                      Recorrências por Máquina / Modelo
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      Quais equipamentos geram mais chamados e seus principais motivos
                    </p>
                  </div>
                </div>

                {(qualityData?.recurrences?.byMachine?.length ?? 0) === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">
                    Nenhuma máquina/modelo identificado nos atendimentos deste período ainda.
                  </div>
                ) : (
                  <div className="divide-y divide-line">
                    {qualityData?.recurrences?.byMachine.map((m) => {
                      const active = selectedMachineModel === m.machineModel;
                      return (
                        <button
                          key={m.machineModel}
                          type="button"
                          onClick={() =>
                            setSelectedMachineModel((prev) =>
                              prev === m.machineModel ? null : m.machineModel,
                            )
                          }
                          className={cn(
                            "w-full py-3 px-2.5 text-left rounded-xl transition cursor-pointer flex flex-col gap-1.5",
                            active ? "bg-primary/10" : "hover:bg-muted/40",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-black text-foreground">
                              {m.machineModel}
                            </span>
                            <div className="flex items-center gap-2 tabular-nums text-xs">
                              <span className="font-black text-primary">{m.count} chamados</span>
                              <span className="text-[11px] text-muted-foreground">
                                ({m.sharePct}%)
                              </span>
                              <DeltaPill value={m.deltaPct} invertGood />
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {m.topProblems.map((p) => (
                              <span
                                key={p.key}
                                className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground"
                              >
                                {p.label}: <strong className="text-foreground">{p.count}</strong>
                              </span>
                            ))}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Drill-down: Conversas reais da Recorrência */}
          <div className="rounded-2xl border border-border bg-card shadow-soft overflow-hidden">
            <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-foreground">
                Atendimentos Classificados ({qualityData?.recurrences?.recentCases?.length ?? 0})
              </h3>
              <span className="text-[11px] text-muted-foreground">
                Evidências reais rastreáveis até o chat
              </span>
            </div>
            <div className="divide-y divide-line">
              {(qualityData?.recurrences?.recentCases?.length ?? 0) === 0 ? (
                <div className="py-10 text-center text-xs text-muted-foreground">
                  Nenhum atendimento encontrado para os filtros selecionados.
                </div>
              ) : (
                qualityData?.recurrences?.recentCases.slice(0, 25).map((c) => (
                  <div
                    key={c.auditId}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-muted/30 transition"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-extrabold text-foreground">
                          {c.contactName}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          · {c.operatorName} ({c.sectorName})
                        </span>
                        {c.categoryLabel && (
                          <span className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-bold text-foreground">
                            {c.categoryLabel}
                          </span>
                        )}
                        {c.machineModel && (
                          <span className="rounded-md bg-primary/10 text-primary px-2 py-0.5 text-[10px] font-bold">
                            {c.machineModel}
                          </span>
                        )}
                        {c.npsScore !== null && (
                          <span
                            className={cn(
                              "rounded-md px-2 py-0.5 text-[10px] font-bold tabular-nums",
                              c.npsScore >= 9
                                ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                                : c.npsScore >= 7
                                  ? "bg-amber-500/12 text-amber-700 dark:text-amber-400"
                                  : "bg-rose-500/12 text-rose-700 dark:text-rose-400",
                            )}
                          >
                            NPS {c.npsScore}/10
                          </span>
                        )}
                      </div>
                      {c.subtheme && (
                        <p className="text-xs font-semibold text-foreground">{c.subtheme}</p>
                      )}
                      {c.summary && (
                        <p className="text-[11px] text-muted-foreground line-clamp-2">
                          {c.summary}
                        </p>
                      )}
                    </div>
                    <AppNavLink
                      href={buildChatRoutePath(c.conversationId)}
                      onNavigate={() => handleOpenConversation(c.conversationId)}
                      className="inline-flex items-center gap-1 rounded-xl border border-border bg-background hover:border-primary/40 hover:text-primary px-3 py-1.5 text-[11px] font-bold transition cursor-pointer shrink-0"
                    >
                      <span>Abrir chat</span>
                      <ExternalLink className="h-3 w-3" />
                    </AppNavLink>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SUB-ABA 3: PEÇAS & INSUMOS FALTANTES (DEMANDA NÃO ATENDIDA)            */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {subTab === "missing_parts" && (
        <div className="flex flex-col gap-4">
          {/* KPIs Peças Faltantes */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="rounded-2xl border border-border bg-card p-4 shadow-soft">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                  Demandas sem Estoque
                </span>
                <DeltaPill value={missingData?.kpis?.deltaPct} invertGood />
              </div>
              <p className="mt-2 text-2xl font-black text-foreground tabular-nums">
                {missingData?.kpis?.totalSignals ?? 0}
              </p>
            </div>
            <div className="rounded-2xl border border-border bg-card p-4 shadow-soft">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                Peças/Insumos Distintos
              </span>
              <p className="mt-2 text-2xl font-black text-foreground tabular-nums">
                {missingData?.kpis?.distinctParts ?? 0}
              </p>
            </div>
            <div className="rounded-2xl border border-amber-500/25 bg-card p-4 shadow-soft">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                Pendentes de Compras
              </span>
              <p className="mt-2 text-2xl font-black text-foreground tabular-nums">
                {missingData?.kpis?.openCount ?? 0}
              </p>
            </div>
            <div className="rounded-2xl border border-emerald-500/25 bg-card p-4 shadow-soft">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                Já Repostas / Compras
              </span>
              <p className="mt-2 text-2xl font-black text-foreground tabular-nums">
                {(missingData?.kpis?.sentToPurchasingCount ?? 0) +
                  (missingData?.kpis?.restockedCount ?? 0)}
              </p>
            </div>
            <div className="rounded-2xl border border-border bg-card p-4 shadow-soft col-span-2 lg:col-span-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                Máquina + Impactada
              </span>
              <p className="mt-2 text-base font-black text-primary truncate">
                {missingData?.kpis?.topAffectedMachine || "–"}
              </p>
            </div>
          </div>

          {/* Filtros + Exportação XLSX / CSV */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card p-3 shadow-soft min-w-0 max-w-full">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0 w-full sm:w-auto">
              <div className="relative flex-1 min-w-0 w-full sm:max-w-xs">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={mpSearch}
                  onChange={(e) => setMpSearch(e.target.value)}
                  placeholder="Buscar peça, insumo, máquina ou cliente..."
                  className="w-full min-h-10 md:min-h-8 h-10 md:h-8 pl-8 pr-3 rounded-xl border border-border bg-background text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </div>

              <div className="w-full sm:w-48">
                <Select value={mpStatusFilter} onValueChange={setMpStatusFilter}>
                  <SelectTrigger className="min-h-10 md:min-h-8 h-10 md:h-8 rounded-xl text-xs font-bold">
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active" className="text-xs">
                      Todos válidos (sem falsos +)
                    </SelectItem>
                    <SelectItem value="open" className="text-xs">
                      Pendentes
                    </SelectItem>
                    <SelectItem value="sent_to_purchasing" className="text-xs">
                      Enviados a Compras
                    </SelectItem>
                    <SelectItem value="restocked" className="text-xs">
                      Estoque Reposto
                    </SelectItem>
                    <SelectItem value="false_positive" className="text-xs">
                      Falsos Positivos
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <SystemTooltip content="Baixar planilha Excel (.xlsx) com 2 abas pronta para enviar ao setor de Compras">
                <button
                  type="button"
                  onClick={() => handleExportMissingParts("xlsx")}
                  className="min-h-10 md:min-h-8 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold transition cursor-pointer"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  <span>Exportar Excel</span>
                </button>
              </SystemTooltip>
              <SystemTooltip content="Baixar CSV (; UTF-8) com o ranking consolidado">
                <button
                  type="button"
                  onClick={() => handleExportMissingParts("csv")}
                  className="min-h-10 md:min-h-8 inline-flex items-center gap-1.5 rounded-xl border border-border bg-background hover:border-primary/40 px-3 py-1.5 text-xs font-bold transition cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>CSV</span>
                </button>
              </SystemTooltip>
            </div>
          </div>

          {loadingMissing && !missingData ? (
            <div className="flex items-center justify-center py-14 text-muted-foreground gap-2">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              <span className="text-xs font-medium">Carregando ranking de peças faltantes...</span>
            </div>
          ) : (
            <>
              {/* Ranking Consolidado de Peças Mais Demandadas sem Pronta Entrega */}
              <div className="rounded-2xl border border-border bg-card shadow-soft overflow-hidden min-w-0 max-w-full">
                <div className="px-4 sm:px-5 py-3.5 border-b border-line flex items-center justify-between">
                  <div className="min-w-0">
                    <h3 className="text-sm font-extrabold text-foreground">
                      Ranking de Peças &amp; Insumos Mais Procurados sem Pronta Entrega
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      Agrupado automaticamente pela IA ({persona.name}) a partir das falas dos
                      operadores
                    </p>
                  </div>
                </div>
                <div className="w-full max-w-full min-w-0 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-line bg-muted/30 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                        <th className="text-left px-4 py-2.5">Peça / Insumo</th>
                        <th className="text-left px-3 py-2.5">Máquina</th>
                        <th className="text-right px-3 py-2.5">Demandas</th>
                        <th className="text-right px-3 py-2.5">Variação</th>
                        <th className="text-right px-3 py-2.5">Clientes</th>
                        <th className="text-left px-3 py-2.5">Status</th>
                        <th className="text-right px-4 py-2.5">Ação em Lote</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {(missingData?.groupedRanking?.length ?? 0) === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-10 text-center text-muted-foreground">
                            Nenhuma falta de peça/insumo detectada pela IA neste período e escopo.
                          </td>
                        </tr>
                      ) : (
                        missingData?.groupedRanking.map((g) => {
                          const stMeta =
                            MISSING_PART_STATUS_META[g.dominantStatus] ||
                            MISSING_PART_STATUS_META.open;
                          return (
                            <tr key={g.key} className="hover:bg-muted/30 transition">
                              <td className="px-4 py-3">
                                <p className="font-extrabold text-foreground">
                                  {g.partNameDisplay}
                                </p>
                                <p className="text-[11px] text-muted-foreground italic line-clamp-1 mt-0.5">
                                  &ldquo;{g.sampleQuote}&rdquo;
                                </p>
                              </td>
                              <td className="px-3 py-3 font-semibold text-foreground">
                                {g.machineModel || "Não informada"}
                              </td>
                              <td className="px-3 py-3 text-right font-black text-primary tabular-nums">
                                {g.count}
                              </td>
                              <td className="px-3 py-3 text-right">
                                <DeltaPill value={g.deltaPct} invertGood />
                              </td>
                              <td className="px-3 py-3 text-right font-semibold tabular-nums">
                                {g.distinctContactsCount}
                              </td>
                              <td className="px-3 py-3">
                                <span
                                  className={cn(
                                    "inline-flex items-center rounded-lg border px-2 py-0.5 text-[10px] font-bold",
                                    stMeta.badgeClass,
                                  )}
                                >
                                  {stMeta.label}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right">
                                <div className="inline-flex items-center gap-1">
                                  <SystemTooltip content="Marcar todas as ocorrências desta peça como Enviado a Compras">
                                    <button
                                      type="button"
                                      disabled={updatingSignalId === g.signalIds[0]}
                                      onClick={() =>
                                        void handleUpdateMissingStatus(
                                          g.signalIds,
                                          "sent_to_purchasing",
                                        )
                                      }
                                      className="rounded-lg border border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400 hover:bg-blue-500/20 px-2 py-1 text-[10px] font-bold transition cursor-pointer"
                                    >
                                      Compras
                                    </button>
                                  </SystemTooltip>
                                  <SystemTooltip content="Marcar estoque como reposto">
                                    <button
                                      type="button"
                                      disabled={updatingSignalId === g.signalIds[0]}
                                      onClick={() =>
                                        void handleUpdateMissingStatus(g.signalIds, "restocked")
                                      }
                                      className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 px-2 py-1 text-[10px] font-bold transition cursor-pointer"
                                    >
                                      Reposto
                                    </button>
                                  </SystemTooltip>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Evidências Individuais (com link direto para a conversa e controle de status) */}
              <div className="rounded-2xl border border-border bg-card shadow-soft overflow-hidden">
                <div className="px-5 py-3.5 border-b border-line">
                  <h3 className="text-sm font-extrabold text-foreground">
                    Ocorrências &amp; Evidências Literais ({missingData?.signals?.length ?? 0})
                  </h3>
                </div>
                <div className="divide-y divide-line">
                  {(missingData?.signals?.length ?? 0) === 0 ? (
                    <div className="py-10 text-center text-xs text-muted-foreground">
                      Nenhuma ocorrência registrada para este filtro.
                    </div>
                  ) : (
                    missingData?.signals.map((sig) => (
                      <div
                        key={sig.id}
                        className="px-5 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-muted/25 transition"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-extrabold text-foreground">
                              {sig.partNameRaw}
                            </span>
                            {sig.machineModel && (
                              <span className="rounded-md bg-primary/10 text-primary px-2 py-0.5 text-[10px] font-bold">
                                {sig.machineModel}
                              </span>
                            )}
                            <span className="text-[11px] text-muted-foreground">
                              Cliente:{" "}
                              <strong className="text-foreground">{sig.contactName}</strong> ·{" "}
                              {sig.operatorName} ({sig.sectorName})
                            </span>
                            <span className="text-[10px] text-muted-foreground tabular-nums">
                              {new Date(sig.detectedAt).toLocaleDateString("pt-BR")}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground italic">
                            &ldquo;{sig.evidenceQuote}&rdquo;
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <div className="w-40">
                            <Select
                              value={sig.status}
                              onValueChange={(val) => void handleUpdateMissingStatus([sig.id], val)}
                            >
                              <SelectTrigger className="h-8 rounded-xl text-[11px] font-bold">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="open" className="text-xs">
                                  Pendente
                                </SelectItem>
                                <SelectItem value="sent_to_purchasing" className="text-xs">
                                  Enviado a Compras
                                </SelectItem>
                                <SelectItem value="restocked" className="text-xs">
                                  Estoque Reposto
                                </SelectItem>
                                <SelectItem value="false_positive" className="text-xs">
                                  Falso Positivo
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>

                          <SystemTooltip content="Abrir conversa original no Chat">
                            <AppNavLink
                              href={buildChatRoutePath(sig.conversationId)}
                              onNavigate={() => handleOpenConversation(sig.conversationId)}
                              className="inline-flex items-center gap-1 rounded-xl border border-border bg-background hover:border-primary/40 hover:text-primary px-2.5 py-1.5 text-[11px] font-bold transition cursor-pointer"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </AppNavLink>
                          </SystemTooltip>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Modal de Drill-Down: Atendimentos por Faixa NPS (Promotores / Neutros / Detratores) */}
      <Dialog
        open={npsModalBand !== null}
        onOpenChange={(open) => {
          if (!open) setNpsModalBand(null);
        }}
      >
        <DialogContent className="max-w-4xl max-h-[86vh] flex flex-col overflow-hidden p-0 gap-0">
          {npsModalBand && (
            <>
              <div className="px-6 pt-5 pb-4 border-b border-line bg-muted/20 space-y-3">
                <DialogHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
                    <DialogTitle className="text-base font-extrabold flex items-center gap-2">
                      {npsModalBand === "promoter" && (
                        <Smile className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
                      )}
                      {npsModalBand === "passive" && (
                        <Meh className="h-4.5 w-4.5 text-amber-600 dark:text-amber-400" />
                      )}
                      {npsModalBand === "detractor" && (
                        <Frown className="h-4.5 w-4.5 text-rose-600 dark:text-rose-400" />
                      )}
                      <span>
                        Atendimentos {NPS_BAND_META[npsModalBand].label} (
                        {NPS_BAND_META[npsModalBand].rangeLabel})
                      </span>
                      <span
                        className={cn(
                          "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-black tabular-nums",
                          NPS_BAND_META[npsModalBand].badgeClass,
                        )}
                      >
                        {npsModalLoading ? "..." : npsModalTotalCount}
                      </span>
                    </DialogTitle>
                    {qualityData?.period?.currentLabel && (
                      <span className="rounded-lg border border-border bg-background px-2.5 py-1 text-[10px] font-bold text-muted-foreground">
                        {qualityData.period.currentLabel}
                      </span>
                    )}
                  </div>
                  <DialogDescription className="text-xs">
                    {NPS_BAND_META[npsModalBand].description}
                  </DialogDescription>
                </DialogHeader>

                {/* Troca rápida entre Promotores / Neutros / Detratores */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="inline-flex items-center rounded-xl border border-border bg-background p-0.5 gap-0.5">
                    {(
                      [
                        {
                          key: "promoter" as NpsBandKey,
                          label: "Promotores",
                          count: qualityData?.nps?.promoters ?? 0,
                        },
                        {
                          key: "passive" as NpsBandKey,
                          label: "Neutros",
                          count: qualityData?.nps?.passives ?? 0,
                        },
                        {
                          key: "detractor" as NpsBandKey,
                          label: "Detratores",
                          count: qualityData?.nps?.detractors ?? 0,
                        },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => handleOpenNpsBandModal(tab.key)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition cursor-pointer tabular-nums",
                          npsModalBand === tab.key
                            ? NPS_BAND_META[tab.key].pillActiveClass
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span>{tab.label}</span>
                        <span className="opacity-80">({tab.count})</span>
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[260px]">
                    <div className="relative flex-1 min-w-[180px] max-w-xs">
                      <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={npsModalSearch}
                        onChange={(e) => setNpsModalSearch(e.target.value)}
                        placeholder="Buscar cliente, operador, máquina..."
                        className="w-full h-8 pl-8 pr-7 rounded-xl border border-border bg-background text-xs focus:outline-none focus:ring-2 focus:ring-primary/30"
                      />
                      {npsModalSearch && (
                        <button
                          type="button"
                          onClick={() => setNpsModalSearch("")}
                          aria-label="Limpar busca"
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="w-52">
                      <Select
                        value={npsModalOperatorFilter}
                        onValueChange={setNpsModalOperatorFilter}
                      >
                        <SelectTrigger className="h-8 rounded-xl text-[11px] font-bold">
                          <SelectValue placeholder="Filtrar operador" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__all__" className="text-xs">
                            Todos os operadores ({npsModalItems.length})
                          </SelectItem>
                          {npsModalOperatorOptions.map((op) => (
                            <SelectItem key={op.key} value={op.key} className="text-xs">
                              {op.name} ({op.count})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto min-h-[260px]">
                {npsModalLoading ? (
                  <div className="py-16 flex flex-col items-center justify-center gap-2.5 text-muted-foreground">
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                    <span className="text-xs font-medium">
                      Carregando atendimentos {NPS_BAND_META[npsModalBand].label.toLowerCase()}...
                    </span>
                  </div>
                ) : npsModalError ? (
                  <div className="py-12 px-6 text-center space-y-2">
                    <p className="text-xs font-bold text-rose-600 dark:text-rose-400">
                      {npsModalError}
                    </p>
                    <button
                      type="button"
                      onClick={() => void fetchNpsBandCases(npsModalBand, true)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-3 py-1.5 text-xs font-bold hover:border-primary/40 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Tentar novamente</span>
                    </button>
                  </div>
                ) : filteredNpsModalItems.length === 0 ? (
                  <div className="py-14 px-6 text-center text-muted-foreground space-y-2">
                    <p className="text-xs font-semibold">
                      Nenhum atendimento encontrado para este filtro.
                    </p>
                    {(npsModalSearch || npsModalOperatorFilter !== "__all__") && (
                      <button
                        type="button"
                        onClick={() => {
                          setNpsModalSearch("");
                          setNpsModalOperatorFilter("__all__");
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground hover:border-primary/40 cursor-pointer"
                      >
                        <span>Limpar filtros</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="divide-y divide-line">
                      {visibleNpsModalItems.map((item) => {
                        const isAckLoading = acknowledgingAuditIds.has(item.auditId);
                        const attendanceLabel = formatShortSeenAt(item.attendanceAt);
                        const seenDateLabel = formatShortSeenAt(item.seenAt);
                        return (
                          <div
                            key={item.auditId}
                            className={cn(
                              "px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-muted/25 transition",
                              item.isSeen &&
                                npsModalBand === "detractor" &&
                                "bg-muted/15 opacity-85",
                            )}
                          >
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={cn(
                                    "inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-black tabular-nums",
                                    NPS_BAND_META[npsModalBand].badgeClass,
                                  )}
                                >
                                  NPS {item.npsScore ?? "–"}/10
                                </span>
                                {item.performanceScore !== null && (
                                  <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-[10px] font-bold text-muted-foreground tabular-nums">
                                    QA {item.performanceScore}/100
                                  </span>
                                )}
                                <span className="text-xs font-extrabold text-foreground">
                                  {item.contactName}
                                </span>
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-muted/60 border border-border/70 px-2 py-0.5 text-[11px] font-semibold text-foreground">
                                  <QualityOperatorAvatar
                                    name={item.operatorName}
                                    avatar={item.operatorAvatar}
                                    size="sm"
                                  />
                                  <span>{item.operatorName}</span>
                                  <span className="text-[10px] font-medium text-muted-foreground">
                                    ({item.sectorName})
                                  </span>
                                </span>
                                {attendanceLabel && (
                                  <span className="text-[10px] font-medium text-muted-foreground tabular-nums">
                                    {attendanceLabel}
                                  </span>
                                )}
                                {item.recurrenceCategoryLabel && (
                                  <span className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-semibold text-foreground">
                                    {item.recurrenceCategoryLabel}
                                  </span>
                                )}
                                {item.machineModel && (
                                  <span className="rounded-md bg-primary/10 text-primary px-2 py-0.5 text-[10px] font-bold">
                                    {item.machineModel}
                                  </span>
                                )}
                                {item.isSeen && (
                                  <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/12 border border-emerald-500/25 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                                    <Check className="h-3 w-3" />
                                    <span>
                                      Visto por {getFirstName(item.seenByOperatorName)}
                                      {seenDateLabel ? ` · ${seenDateLabel}` : ""}
                                    </span>
                                  </span>
                                )}
                              </div>

                              {npsModalBand === "detractor" ? (
                                (item.weaknesses || item.summary) && (
                                  <p className="text-xs text-muted-foreground line-clamp-2">
                                    <strong className="text-foreground">Motivo:</strong>{" "}
                                    {item.weaknesses || item.summary}
                                  </p>
                                )
                              ) : (
                                <>
                                  {item.summary && (
                                    <p className="text-xs text-muted-foreground line-clamp-2">
                                      <strong className="text-foreground">Resumo:</strong>{" "}
                                      {item.summary}
                                    </p>
                                  )}
                                  {npsModalBand === "passive" && item.weaknesses && (
                                    <p className="text-[11px] text-amber-700/90 dark:text-amber-400/90 line-clamp-1">
                                      <strong>Ponto de atenção:</strong> {item.weaknesses}
                                    </p>
                                  )}
                                </>
                              )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {npsModalBand === "detractor" &&
                                (!item.isSeen ? (
                                  <SystemTooltip content="Marcar como visto e ocultar da fila de pendentes">
                                    <button
                                      type="button"
                                      disabled={isAckLoading}
                                      onClick={() =>
                                        void handleToggleDetractorAck([item.auditId], true)
                                      }
                                      className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 px-2.5 py-1.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                                    >
                                      {isAckLoading ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <Check className="h-3.5 w-3.5" />
                                      )}
                                      <span>Visto</span>
                                    </button>
                                  </SystemTooltip>
                                ) : (
                                  <SystemTooltip content="Desmarcar visto e devolver para Pendentes">
                                    <button
                                      type="button"
                                      disabled={isAckLoading}
                                      onClick={() =>
                                        void handleToggleDetractorAck([item.auditId], false)
                                      }
                                      className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background hover:border-amber-500/40 hover:text-amber-600 dark:hover:text-amber-400 px-2.5 py-1.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                                    >
                                      {isAckLoading ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <RotateCcw className="h-3 w-3" />
                                      )}
                                      <span>Desmarcar</span>
                                    </button>
                                  </SystemTooltip>
                                ))}

                              <SystemTooltip content="Abrir esta conversa diretamente no módulo de Chat">
                                <AppNavLink
                                  href={buildChatRoutePath(item.conversationId)}
                                  onNavigate={() => {
                                    setNpsModalBand(null);
                                    handleOpenConversation(item.conversationId);
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background hover:border-primary/40 hover:text-primary px-3 py-1.5 text-[11px] font-bold transition cursor-pointer"
                                >
                                  <span>Abrir conversa</span>
                                  <ExternalLink className="h-3 w-3" />
                                </AppNavLink>
                              </SystemTooltip>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {remainingNpsModalCount > 0 && (
                      <div className="px-6 py-3 border-t border-line bg-muted/20 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          Exibindo{" "}
                          <strong className="text-foreground">{visibleNpsModalItems.length}</strong>{" "}
                          de{" "}
                          <strong className="text-foreground">
                            {filteredNpsModalItems.length}
                          </strong>{" "}
                          atendimentos
                        </span>
                        <button
                          type="button"
                          onClick={() => setNpsModalVisibleCount((prev) => prev + 30)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background hover:border-primary/40 hover:text-primary px-3.5 py-1.5 text-[11px] font-bold transition cursor-pointer"
                        >
                          <span>
                            Mostrar mais (+{Math.min(30, remainingNpsModalCount)} de{" "}
                            {remainingNpsModalCount} restantes)
                          </span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="px-6 py-3 border-t border-line bg-muted/20 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="tabular-nums">
                  {filteredNpsModalItems.length} de {npsModalTotalCount} atendimento
                  {npsModalTotalCount === 1 ? "" : "s"} na faixa{" "}
                  <strong className={NPS_BAND_META[npsModalBand].accentTextClass}>
                    {NPS_BAND_META[npsModalBand].label}
                  </strong>
                  {npsModalTotalCount > npsModalItems.length
                    ? ` (exibindo os ${npsModalItems.length} principais)`
                    : ""}
                </span>
                <button
                  type="button"
                  onClick={() => setNpsModalBand(null)}
                  className="rounded-xl border border-border bg-background hover:bg-muted px-3 py-1.5 text-xs font-bold text-foreground transition cursor-pointer"
                >
                  Fechar
                </button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Modal de Gerenciamento da Taxonomia de Recorrências */}
      <Dialog open={categoriesModalOpen} onOpenChange={setCategoriesModalOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="text-base font-extrabold">
              Categorias de Recorrência (IA)
            </DialogTitle>
            <DialogDescription className="text-xs">
              Personalize as categorias que a IA ({persona.name}) usa para classificar cada
              atendimento de Pós-Venda, Suporte Técnico, Administrativo e Peças.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 mt-2">
            <div className="rounded-xl border border-border bg-muted/25 p-3 space-y-2.5">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
                Adicionar Nova Categoria
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={newCatLabel}
                  onChange={(e) => setNewCatLabel(e.target.value)}
                  placeholder="Ex.: Avaria no Transporte"
                  className="h-9 px-3 rounded-xl border border-border bg-background text-xs"
                />
                <div className="flex items-center gap-1.5">
                  {CATEGORY_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setNewCatColor(c)}
                      className={cn(
                        "h-6 w-6 rounded-full transition cursor-pointer border-2",
                        newCatColor === c ? "border-foreground scale-110" : "border-transparent",
                      )}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
              <input
                type="text"
                value={newCatDesc}
                onChange={(e) => setNewCatDesc(e.target.value)}
                placeholder="Descrição curta para orientar a IA (ex.: Danos ocorridos durante entrega/transportadora)"
                className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs"
              />
              <button
                type="button"
                disabled={savingCategory || newCatLabel.trim().length < 2}
                onClick={() => void handleCreateCategory()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-primary text-primary-foreground px-3.5 py-2 text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {savingCategory ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                <span>Adicionar Categoria</span>
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto divide-y divide-line border border-border rounded-xl">
              {(qualityData?.categories || []).map((cat) => (
                <div
                  key={cat.id}
                  className="px-3 py-2.5 flex items-center justify-between gap-3 bg-card"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="h-3 w-3 rounded-full shrink-0"
                      style={{ backgroundColor: cat.color || "#2563eb" }}
                    />
                    <div className="min-w-0">
                      <p
                        className={cn(
                          "text-xs font-bold truncate",
                          cat.isActive ? "text-foreground" : "text-muted-foreground line-through",
                        )}
                      >
                        {cat.label}
                      </p>
                      {cat.description && (
                        <p className="text-[10px] text-muted-foreground truncate">
                          {cat.description}
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleCategory(cat)}
                    className={cn(
                      "rounded-lg border px-2.5 py-1 text-[10px] font-bold transition cursor-pointer shrink-0",
                      cat.isActive
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                        : "border-border bg-muted text-muted-foreground",
                    )}
                  >
                    {cat.isActive ? "Ativa" : "Inativa"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
