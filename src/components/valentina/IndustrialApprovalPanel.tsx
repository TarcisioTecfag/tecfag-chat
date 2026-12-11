import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  XCircle,
  UserCheck,
  Sparkles,
  Building2,
  Kanban,
  Layers,
  User,
  Users,
  Filter,
  Loader2,
  AlertTriangle,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  Smartphone,
  EyeOff,
  Tag,
  Search,
  Save,
  Cpu,
  Check,
  ArrowRightLeft,
} from "lucide-react";
import { toast } from "sonner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { motion, AnimatePresence } from "framer-motion";
import { SystemTooltip } from "@/components/ui/tooltip";
import type { SdrTriageSession } from "./SdrTab";
import { SdrApprovalOptionsSkeleton } from "./SdrSkeletons";
import {
  isInformativeClosureSession,
  isUnhiddenInformativeSession,
} from "./sdr-kanban-data";
import {
  filterApprovalOperatorsForSector,
  INDUSTRIAL_RODIZIO_UPDATED_EVENT,
  INDUSTRIAL_SETTINGS_UPDATED_EVENT,
  resolveLiveApprovalCrmDestination,
} from "@/lib/triage/industrial-approval-selection";
import {
  APPROVAL_DIVERGENCE_REASONS,
  MIN_DIVERGENCE_NOTE_LENGTH,
  classifyApprovalDestinationKind,
  evaluateIndustrialApprovalGovernance,
  resolveDestinationKeyFromCommercialLine,
  resolveGovernanceQuickReclassifyAction,
  validateApprovalDivergenceReason,
} from "@/lib/triage/industrial-approval-governance";
import { formatSitePartialWhatsappFallbackReason } from "@/lib/livechat/site-partial-rescue";

export interface ApprovalOptionsPayload {
  sectors: Array<{ id: string; name: string; operatorIds: string[] }>;
  operators: Array<{
    id: string;
    name: string;
    email: string;
    role: string;
    status: string;
    avatar: string | null;
    area?: string | null;
    funnels: string[];
    isParticipating: boolean;
    isOnLeave: boolean;
    leadsReceivedCount: number;
    compensation: number;
    activeChatsNow: number;
    dedicatedConnection?: {
      id: string;
      name: string;
      phone: string | null;
      status: string;
      isConnectedLive: boolean;
    } | null;
  }>;
  pipelines: Array<{ id: string; name: string; color?: string | null }>;
  stages: Array<{ id: string; name: string; pipelineId: string; orderIndex: number }>;
  destinations: Record<
    string,
    {
      key: string;
      label: string;
      sectorId: string | null;
      pipelineId: string | null;
      stageId: string | null;
    }
  >;
  sectorDestinations?: Record<
    string,
    {
      pipelineId: string;
      stageId: string;
    }
  >;
  commercialPipelineIds?: string[];
  cwrClassificationOptions?: string[];
  approvalDivergenceReasons?: Array<{ code: string; label: string }>;
  catalogMachines?: Array<{
    id: string;
    name: string;
    code: string | null;
    line: "Semi" | "Personnalité";
  }>;
}

const DEFAULT_CWR_CLASSIFICATION_OPTIONS = [
  "Semi",
  "Personnalité",
  "Ambos",
  "Não se aplica / Indefinido",
] as const;

function isCommercialPipelineNameClient(name: string | null | undefined): boolean {
  const n = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!n) return false;
  if (
    n.includes("teste") ||
    n.includes("arquivo") ||
    n.includes("historico") ||
    n.includes("peca") ||
    n.includes("suporte") ||
    n.includes("assistencia") ||
    n.includes("pos venda") ||
    n.includes("posvenda") ||
    n.includes("financeiro") ||
    n.includes("externo")
  ) {
    return false;
  }
  return (
    n.includes("cwr") ||
    n.includes("war room") ||
    n.includes("maquina") ||
    n.includes("personnalit") ||
    n.includes("personalit") ||
    n.includes("projeto") ||
    n.includes("sdr")
  );
}

function normalizeCwrLineDisplay(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.trim();
  if (!cleaned || cleaned === "Aguardando...") return "";
  const norm = cleaned
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (norm === "semi" || norm === "semi-industrial" || norm === "semi_industrial") return "Semi";
  if (norm === "personnalite" || norm === "personalite") return "Personnalité";
  if (norm === "ambos") return "Ambos";
  if (norm.includes("nao se aplica") || norm.includes("indefinido")) {
    return "Não se aplica / Indefinido";
  }
  return cleaned;
}

function readCollectedFieldValue(
  collectedData: SdrTriageSession["collectedData"] | undefined,
  keys: string[],
): string {
  if (!collectedData) return "";
  for (const key of keys) {
    const entry = collectedData[key];
    if (entry && entry.status === "filled" && entry.value && entry.value !== "Aguardando...") {
      return entry.value.trim();
    }
  }
  return "";
}

function resolveSuggestedCwrClassification(
  session: SdrTriageSession,
  pending: Record<string, unknown> | null,
): {
  semiPersonnalite: string;
  machineOfInterest: string;
  confidence: number | null;
  method: string | null;
} {
  const rawPendingSemi =
    typeof pending?.suggestedSemiPersonnalite === "string"
      ? pending.suggestedSemiPersonnalite
      : null;
  const collectedSemi = readCollectedFieldValue(session.collectedData, [
    "SEMI - PERSONNALITÉ",
    "SEMI - PERSONALITÉ",
    "SEMI - PERSONNALITE",
    "SEMI_PERSONNALITE",
    "LINHA COMERCIAL",
  ]);
  const machineLineFallback = session.monitoring?.machine?.line || null;
  const semiPersonnalite =
    normalizeCwrLineDisplay(rawPendingSemi) ||
    normalizeCwrLineDisplay(collectedSemi) ||
    normalizeCwrLineDisplay(machineLineFallback);

  const rawPendingMachine =
    typeof pending?.suggestedMachineOfInterest === "string"
      ? pending.suggestedMachineOfInterest.trim()
      : "";
  const collectedMachine = readCollectedFieldValue(session.collectedData, [
    "MÁQUINA DE INTERESSE",
    "MÁQUINA / PEÇA / INTERESSE",
  ]);
  const machineOfInterest = rawPendingMachine || collectedMachine;

  const confidence =
    typeof pending?.classificationConfidence === "number" &&
    Number.isFinite(pending.classificationConfidence)
      ? pending.classificationConfidence
      : null;
  const method =
    typeof pending?.classificationMethod === "string" ? pending.classificationMethod : null;

  return {
    semiPersonnalite,
    machineOfInterest,
    confidence,
    method,
  };
}

const optionsCacheByTenant = new Map<string, { data: ApprovalOptionsPayload; fetchedAt: number }>();
const OPTIONS_CACHE_TTL_MS = 180_000;

function invalidateApprovalOptionsCache(tenantId?: string) {
  if (tenantId) {
    optionsCacheByTenant.delete(tenantId);
  } else {
    optionsCacheByTenant.clear();
  }
}

export interface IndustrialApprovalPanelProps {
  tenantId: string;
  personaName: string;
  session: SdrTriageSession;
  onActionCompleted: (
    kind: "approved" | "dismissed" | "assumed" | "hidden",
    conversationId: string,
  ) => void;
  onClassificationUpdated?: (
    conversationId: string,
    values: { semiPersonnalite: string | null; machineOfInterest: string | null },
  ) => void;
  className?: string;
}

export const IndustrialApprovalPanel = React.memo(function IndustrialApprovalPanel({
  tenantId,
  personaName,
  session,
  onActionCompleted,
  onClassificationUpdated,
  className,
}: IndustrialApprovalPanelProps) {
  const isInformativeClosure = isInformativeClosureSession(session);
  const isUnhiddenInformative = isUnhiddenInformativeSession(session);
  const isAwaitingApproval =
    !isInformativeClosure &&
    (session.status === "awaiting_approval" || session.monitoring?.state === "awaiting_approval");
  const isAlreadyDone =
    !isInformativeClosure &&
    (session.status === "completed" ||
      session.status === "manual" ||
      session.monitoring?.state === "transferred" ||
      session.monitoring?.state === "closed");

  const [expanded, setExpanded] = useState(isAwaitingApproval);
  const [options, setOptions] = useState<ApprovalOptionsPayload | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [optionsReloadTick, setOptionsReloadTick] = useState(0);

  const pending = session.pendingApproval || session.monitoring?.pendingApproval || null;
  const isDirectOperatorRequest = pending?.reason === "direct_operator_requested";
  const isPartialSiteAbandonment = Boolean(
    pending?.partialAbandonment || pending?.reason === "site_partial_abandonment",
  );

  const [sectorId, setSectorId] = useState<string>(pending?.suggestedSectorId || "");
  const [operatorId, setOperatorId] = useState<string>(pending?.suggestedOperatorId || "");
  const [pipelineId, setPipelineId] = useState<string>(pending?.suggestedPipelineId || "");
  const [stageId, setStageId] = useState<string>(pending?.suggestedStageId || "");
  const [showAllOperators, setShowAllOperators] = useState(false);

  const initialCwr = useMemo(
    () =>
      resolveSuggestedCwrClassification(
        session,
        (pending as Record<string, unknown> | null) ?? null,
      ),
    [session, pending],
  );
  const [semiPersonnalite, setSemiPersonnalite] = useState<string>(initialCwr.semiPersonnalite);
  const [machineOfInterest, setMachineOfInterest] = useState<string>(initialCwr.machineOfInterest);
  const [savedClassification, setSavedClassification] = useState<{
    semi: string;
    machine: string;
  }>({
    semi: initialCwr.semiPersonnalite,
    machine: initialCwr.machineOfInterest,
  });
  const [classificationEditedBySdr, setClassificationEditedBySdr] = useState(false);
  const [savingClassification, setSavingClassification] = useState(false);
  const [catalogPickerOpen, setCatalogPickerOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [divergenceReasonCode, setDivergenceReasonCode] = useState("");
  const [divergenceNote, setDivergenceNote] = useState("");

  const userEditedCrmRef = useRef(false);
  const userEditedSectorRef = useRef(false);
  const userEditedOperatorRef = useRef(false);
  const userEditedClassificationRef = useRef(false);
  const autoSyncedLegacyConvRef = useRef<string | null>(null);
  const divergenceBoxRef = useRef<HTMLDivElement | null>(null);
  const frozenOriginalLineRef = useRef<{ conversationId: string; line: string | null }>({
    conversationId: "",
    line: null,
  });

  const [showDismissBox, setShowDismissBox] = useState(false);
  const [dismissReason, setDismissReason] = useState("");
  const [dismissFinishConv, setDismissFinishConv] = useState(true);
  const [dismissDealAction, setDismissDealAction] = useState<"keep" | "mark_lost">("mark_lost");

  const [submittingAction, setSubmittingAction] = useState<
    "approve" | "dismiss" | "assume" | "hide" | null
  >(null);

  useEffect(() => {
    setExpanded(isAwaitingApproval);
    setShowDismissBox(false);
    setDismissReason("");
    setShowAllOperators(false);
    userEditedCrmRef.current = false;
    userEditedSectorRef.current = false;
    userEditedOperatorRef.current = false;
    userEditedClassificationRef.current = false;
    autoSyncedLegacyConvRef.current = null;
    setClassificationEditedBySdr(false);
    setCatalogPickerOpen(false);
    setCatalogSearch("");
    setDivergenceReasonCode("");
    setDivergenceNote("");
  }, [session.conversationId, isAwaitingApproval]);

  useEffect(() => {
    if (userEditedClassificationRef.current) return;
    setSemiPersonnalite(initialCwr.semiPersonnalite);
    setMachineOfInterest(initialCwr.machineOfInterest);
    setSavedClassification({
      semi: initialCwr.semiPersonnalite,
      machine: initialCwr.machineOfInterest,
    });
  }, [
    session.conversationId,
    initialCwr.semiPersonnalite,
    initialCwr.machineOfInterest,
  ]);

  useEffect(() => {
    setSectorId(pending?.suggestedSectorId || "");
    setOperatorId(pending?.suggestedOperatorId || "");
    setPipelineId(pending?.suggestedPipelineId || "");
    setStageId(pending?.suggestedStageId || "");
    setShowAllOperators(false);
    userEditedCrmRef.current = false;
    userEditedSectorRef.current = false;
    userEditedOperatorRef.current = false;
  }, [
    session.conversationId,
    pending?.suggestedSectorId,
    pending?.suggestedOperatorId,
    pending?.suggestedPipelineId,
    pending?.suggestedStageId,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleExternalUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ tenantId?: string }>).detail;
      if (!detail?.tenantId || detail.tenantId === tenantId) {
        invalidateApprovalOptionsCache(tenantId);
        setOptionsReloadTick((prev) => prev + 1);
      }
    };
    window.addEventListener(INDUSTRIAL_SETTINGS_UPDATED_EVENT, handleExternalUpdate);
    window.addEventListener(INDUSTRIAL_RODIZIO_UPDATED_EVENT, handleExternalUpdate);
    return () => {
      window.removeEventListener(INDUSTRIAL_SETTINGS_UPDATED_EVENT, handleExternalUpdate);
      window.removeEventListener(INDUSTRIAL_RODIZIO_UPDATED_EVENT, handleExternalUpdate);
    };
  }, [tenantId]);

  useEffect(() => {
    if (isInformativeClosure || isAlreadyDone || (!expanded && !isAwaitingApproval)) return;
    const cached = optionsCacheByTenant.get(tenantId);
    if (cached && Date.now() - cached.fetchedAt < OPTIONS_CACHE_TTL_MS) {
      setOptions(cached.data);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15_000);
    setLoadingOptions(true);
    fetch("/api/valentina/triage-approval", {
      credentials: "include",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ApprovalOptionsPayload | null) => {
        if (cancelled || !data) return;
        optionsCacheByTenant.set(tenantId, { data, fetchedAt: Date.now() });
        setOptions(data);
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timeoutId);
        if (!cancelled) setLoadingOptions(false);
      });

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [tenantId, expanded, isAwaitingApproval, isAlreadyDone, isInformativeClosure, optionsReloadTick]);

  const stagesForSelectedPipeline = useMemo(() => {
    if (!options || !pipelineId) return [];
    return options.stages.filter((s) => s.pipelineId === pipelineId);
  }, [options, pipelineId]);

  const liveCrmDestination = useMemo(() => {
    if (!options) return null;
    return resolveLiveApprovalCrmDestination({
      sectorId,
      destinationKey: pending?.destinationKey || null,
      destinations: options.destinations,
      sectorDestinations: options.sectorDestinations,
      pipelines: options.pipelines,
      stages: options.stages,
      fallbackPipelineId: pending?.suggestedPipelineId || null,
      fallbackStageId: pending?.suggestedStageId || null,
    });
  }, [
    options,
    sectorId,
    pending?.destinationKey,
    pending?.suggestedPipelineId,
    pending?.suggestedStageId,
  ]);

  const operatorFilter = useMemo(() => {
    if (!options) {
      return {
        visibleItems: [],
        eligibleItems: [],
        eligibleCount: 0,
        totalOperatorsCount: 0,
        hiddenCount: 0,
        hasMappedFlowArea: false,
        isEmptyDueToNoFlow: false,
        recommendedOperatorId: "",
      };
    }
    return filterApprovalOperatorsForSector({
      sectorId,
      destinationKey: pending?.destinationKey || null,
      sectors: options.sectors,
      operators: options.operators,
      destinations: options.destinations,
      showAll: showAllOperators,
      suggestedOperatorId: pending?.suggestedOperatorId || null,
      isDirectOperatorRequest,
    });
  }, [
    options,
    sectorId,
    pending?.destinationKey,
    pending?.suggestedOperatorId,
    isDirectOperatorRequest,
    showAllOperators,
  ]);

  // Sincroniza Funil + Etapa ao vivo a partir de Fluxos mesmo para cards que já estavam em awaiting_approval
  useEffect(() => {
    if (!liveCrmDestination || userEditedCrmRef.current) return;
    if (
      liveCrmDestination.source === "live_destination" ||
      liveCrmDestination.source === "live_sector_destination"
    ) {
      if (liveCrmDestination.pipelineId && liveCrmDestination.pipelineId !== pipelineId) {
        setPipelineId(liveCrmDestination.pipelineId);
      }
      if (liveCrmDestination.stageId !== stageId) {
        setStageId(liveCrmDestination.stageId);
      }
    }
  }, [liveCrmDestination, pipelineId, stageId]);

  // Garante que o operador pré-selecionado esteja ativo no fluxo do setor (exceto pedido nominal direto)
  useEffect(() => {
    if (!options || userEditedOperatorRef.current) return;
    if (showAllOperators) return;
    const isCurrentVisible = operatorFilter.visibleItems.some((item) => item.operator.id === operatorId);
    if (!isCurrentVisible && operatorFilter.recommendedOperatorId !== operatorId) {
      setOperatorId(operatorFilter.recommendedOperatorId);
    }
  }, [options, operatorFilter, operatorId, showAllOperators]);

  const effectiveSuggestedOperatorName = useMemo(() => {
    if (!options) return pending?.suggestedOperatorName || null;
    if (operatorFilter.recommendedOperatorId) {
      const rec = options.operators.find((o) => o.id === operatorFilter.recommendedOperatorId);
      if (rec) return rec.name;
    }
    if (isDirectOperatorRequest && pending?.suggestedOperatorName) {
      return pending.suggestedOperatorName;
    }
    return null;
  }, [options, operatorFilter.recommendedOperatorId, isDirectOperatorRequest, pending?.suggestedOperatorName]);

  const isUsingLiveFlowDefault = Boolean(
    liveCrmDestination &&
      (liveCrmDestination.source === "live_destination" ||
        liveCrmDestination.source === "live_sector_destination") &&
      liveCrmDestination.pipelineId === pipelineId &&
      liveCrmDestination.stageId === stageId,
  );

  const cwrLineOptions = useMemo(
    () =>
      options?.cwrClassificationOptions && options.cwrClassificationOptions.length > 0
        ? options.cwrClassificationOptions
        : [...DEFAULT_CWR_CLASSIFICATION_OPTIONS],
    [options?.cwrClassificationOptions],
  );

  const filteredCatalogMachines = useMemo(() => {
    const all = options?.catalogMachines || [];
    const q = catalogSearch
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    if (!q) return all.slice(0, 60);
    const terms = q.split(/\s+/).filter(Boolean);
    const matched: typeof all = [];
    for (const m of all) {
      const hay = `${m.name} ${m.code || ""} ${m.line}`
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      if (terms.every((t) => hay.includes(t))) {
        matched.push(m);
        if (matched.length >= 60) break;
      }
    }
    return matched;
  }, [options?.catalogMachines, catalogSearch]);

  const isCommercialTargetPipeline = useMemo(() => {
    if (!pipelineId) return false;
    if (Array.isArray(options?.commercialPipelineIds) && options.commercialPipelineIds.length > 0) {
      return options.commercialPipelineIds.includes(pipelineId);
    }
    const selectedPipe = options?.pipelines.find((p) => p.id === pipelineId);
    return isCommercialPipelineNameClient(selectedPipe?.name);
  }, [pipelineId, options?.commercialPipelineIds, options?.pipelines]);

  const originalSuggestedLine = useMemo(() => {
    const rawOriginal =
      typeof (pending as Record<string, unknown> | null)?.originalSuggestedSemiPersonnalite ===
      "string"
        ? ((pending as Record<string, unknown>).originalSuggestedSemiPersonnalite as string)
        : null;
    const normalizedOriginal = normalizeCwrLineDisplay(rawOriginal);
    if (normalizedOriginal) {
      frozenOriginalLineRef.current = {
        conversationId: session.conversationId,
        line: normalizedOriginal,
      };
      return normalizedOriginal;
    }
    if (frozenOriginalLineRef.current.conversationId === session.conversationId) {
      return frozenOriginalLineRef.current.line;
    }
    const fallback = initialCwr.semiPersonnalite || null;
    frozenOriginalLineRef.current = {
      conversationId: session.conversationId,
      line: fallback,
    };
    return fallback;
  }, [pending, session.conversationId, initialCwr.semiPersonnalite]);

  const syncDestinationFromCommercialLine = useCallback(
    (nextLine: string, opts?: { forceSync?: boolean }) => {
      if (!options) return;
      if (isDirectOperatorRequest && !opts?.forceSync) return;

      const currentKind = classifyApprovalDestinationKind({
        sectorId,
        sectorName: options.sectors.find((s) => s.id === sectorId)?.name || null,
        destinations: options.destinations,
      });
      // Não sobrescreve destinos não-comerciais (Peças, Financeiro, Suporte) a menos que forçado
      if (!opts?.forceSync && currentKind === "NON_COMMERCIAL") {
        return;
      }

      const preferPersonnaliteForAmbos = Boolean(
        currentKind === "PERSONNALITE" ||
          pending?.destinationKey === "PERSONNALITE" ||
          pending?.highCapitalSocialAlert === true ||
          classifyApprovalDestinationKind({
            targetFunnel: pending?.targetFunnel || session.targetFunnel || null,
          }) === "PERSONNALITE",
      );

      const destKey = resolveDestinationKeyFromCommercialLine({
        line: nextLine,
        preferPersonnaliteForAmbos,
      });
      if (!destKey) return;

      const destOpt = options.destinations[destKey];
      const targetSectorId =
        destOpt?.sectorId ||
        options.sectors.find(
          (sec) =>
            classifyApprovalDestinationKind({
              sectorId: sec.id,
              sectorName: sec.name,
              destinations: options.destinations,
            }) === destKey,
        )?.id ||
        "";
      if (!targetSectorId) return;

      const targetSectorChanged = targetSectorId !== sectorId;
      if (targetSectorChanged) {
        setSectorId(targetSectorId);
        setShowAllOperators(false);
        userEditedCrmRef.current = false;
        userEditedOperatorRef.current = false;

        const nextDest = resolveLiveApprovalCrmDestination({
          sectorId: targetSectorId,
          destinationKey: destKey,
          destinations: options.destinations,
          sectorDestinations: options.sectorDestinations,
          pipelines: options.pipelines,
          stages: options.stages,
          fallbackPipelineId: null,
          fallbackStageId: null,
        });
        if (nextDest.pipelineId) {
          setPipelineId(nextDest.pipelineId);
          setStageId(nextDest.stageId);
        }

        const nextFilter = filterApprovalOperatorsForSector({
          sectorId: targetSectorId,
          destinationKey: destKey,
          sectors: options.sectors,
          operators: options.operators,
          destinations: options.destinations,
          showAll: false,
          suggestedOperatorId: pending?.suggestedOperatorId || null,
          isDirectOperatorRequest: false,
        });
        setOperatorId(nextFilter.recommendedOperatorId);
      }
    },
    [
      options,
      isDirectOperatorRequest,
      sectorId,
      pending?.destinationKey,
      pending?.highCapitalSocialAlert,
      pending?.targetFunnel,
      pending?.suggestedOperatorId,
      session.targetFunnel,
    ],
  );

  const governance = useMemo(() => {
    if (!options) {
      return {
        destinationKind: "OTHER" as const,
        operatorScope: "OTHER" as const,
        effectiveLine: null,
        originalLine: null,
        isNominalDirectBypass: false,
        blocked: false,
        blockCode: null,
        blockMessage: null,
        diverged: false,
        divergedFields: [] as Array<"sector" | "operator" | "line">,
        requiresDivergenceJustification: false,
      };
    }
    const selectedSector = options.sectors.find((s) => s.id === sectorId) || null;
    const selectedOperator = options.operators.find((o) => o.id === operatorId) || null;
    return evaluateIndustrialApprovalGovernance({
      suggestedSectorId: pending?.suggestedSectorId || null,
      suggestedSectorName: pending?.suggestedSectorName || null,
      suggestedTargetFunnel: pending?.targetFunnel || session.targetFunnel || null,
      suggestedDestinationKey: pending?.destinationKey || null,
      suggestedOperatorId: pending?.suggestedOperatorId || null,
      suggestedSemiPersonnalite: originalSuggestedLine,
      suggestedReason: pending?.reason || null,
      suggestedNeedsReview: pending?.needsReview === true,
      approvedSectorId: sectorId || null,
      approvedSectorName: selectedSector?.name || null,
      approvedTargetFunnel:
        selectedSector?.name || pending?.targetFunnel || session.targetFunnel || null,
      approvedOperator: selectedOperator,
      approvedSemiPersonnalite: isCommercialTargetPipeline ? semiPersonnalite || null : null,
      isCommercialTargetPipeline,
      sectors: options.sectors,
      destinations: options.destinations,
    });
  }, [
    options,
    sectorId,
    operatorId,
    pending?.suggestedSectorId,
    pending?.suggestedSectorName,
    pending?.targetFunnel,
    pending?.destinationKey,
    pending?.suggestedOperatorId,
    pending?.reason,
    pending?.needsReview,
    session.targetFunnel,
    originalSuggestedLine,
    semiPersonnalite,
    isCommercialTargetPipeline,
  ]);

  // R3: Corrige automaticamente cards legados que carregaram com destino contraditório à linha (ex.: Semi apontando para Personnalité)
  useEffect(() => {
    if (!options || !isAwaitingApproval) return;
    if (autoSyncedLegacyConvRef.current === session.conversationId) return;
    if (
      userEditedSectorRef.current ||
      userEditedOperatorRef.current ||
      userEditedClassificationRef.current ||
      isDirectOperatorRequest
    ) {
      return;
    }
    if (governance.blocked && semiPersonnalite) {
      autoSyncedLegacyConvRef.current = session.conversationId;
      syncDestinationFromCommercialLine(semiPersonnalite, { forceSync: true });
    }
  }, [
    options,
    isAwaitingApproval,
    session.conversationId,
    governance.blocked,
    semiPersonnalite,
    isDirectOperatorRequest,
    syncDestinationFromCommercialLine,
  ]);

  const quickReclassifyAction = useMemo(
    () => (isCommercialTargetPipeline ? resolveGovernanceQuickReclassifyAction(governance) : null),
    [isCommercialTargetPipeline, governance],
  );

  const handleQuickReclassifyLine = useCallback(
    (nextLine: "Semi" | "Personnalité" | "Ambos") => {
      userEditedClassificationRef.current = true;
      setSemiPersonnalite(nextLine);
      if (nextLine === "Semi" && governance.destinationKind !== "MAQUINAS") {
        syncDestinationFromCommercialLine("Semi");
      } else if (nextLine === "Personnalité" && governance.destinationKind !== "PERSONNALITE") {
        syncDestinationFromCommercialLine("Personnalité");
      }
      if (typeof window !== "undefined") {
        window.requestAnimationFrame(() => {
          divergenceBoxRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
      }
    },
    [governance.destinationKind, syncDestinationFromCommercialLine],
  );

  const divergenceReasonOptions = useMemo(
    () =>
      options?.approvalDivergenceReasons && options.approvalDivergenceReasons.length > 0
        ? options.approvalDivergenceReasons
        : [...APPROVAL_DIVERGENCE_REASONS],
    [options?.approvalDivergenceReasons],
  );

  const divergenceValidation = useMemo(
    () =>
      governance.requiresDivergenceJustification
        ? validateApprovalDivergenceReason({
            reasonCode: divergenceReasonCode,
            note: divergenceNote,
          })
        : null,
    [governance.requiresDivergenceJustification, divergenceReasonCode, divergenceNote],
  );

  const canApprove = Boolean(
    operatorId &&
      !governance.blocked &&
      (!governance.requiresDivergenceJustification || divergenceValidation?.ok),
  );

  const isClassificationDirty =
    isCommercialTargetPipeline &&
    (semiPersonnalite !== savedClassification.semi ||
      machineOfInterest.trim() !== savedClassification.machine.trim());

  const handleSaveClassification = async () => {
    setSavingClassification(true);
    try {
      const cleanSemi = semiPersonnalite.trim() || null;
      const cleanMachine = machineOfInterest.trim() || null;
      const res = await fetch("/api/valentina/triage-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "update_classification",
          conversationId: session.conversationId,
          semiPersonnalite: cleanSemi,
          machineOfInterest: cleanMachine,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível salvar a classificação CWR.");
        return;
      }
      setSavedClassification({
        semi: cleanSemi || "",
        machine: cleanMachine || "",
      });
      setClassificationEditedBySdr(true);
      onClassificationUpdated?.(session.conversationId, {
        semiPersonnalite: cleanSemi,
        machineOfInterest: cleanMachine,
      });
      toast.success("Classificação comercial CWR salva na triagem e no card.");
    } catch {
      toast.error("Erro de conexão ao salvar classificação CWR.");
    } finally {
      setSavingClassification(false);
    }
  };

  const handleHideInformative = async () => {
    setSubmittingAction("hide");
    try {
      const res = await fetch("/api/valentina/triage-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "hide",
          conversationId: session.conversationId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível ocultar o atendimento.");
        return;
      }
      toast.success("Atendimento informativo ocultado do painel SDR.");
      onActionCompleted("hidden", session.conversationId);
    } catch {
      toast.error("Erro de conexão ao ocultar o atendimento.");
    } finally {
      setSubmittingAction(null);
    }
  };

  if (isInformativeClosure) {
    if (!isUnhiddenInformative) return null;
    const upperSubflow = String(session.subflow || "").toUpperCase();
    const infoSubtitle =
      upperSubflow === "5B_CURRICULO"
        ? "Currículos direcionado ao Sólides · Não é lead"
        : upperSubflow === "3_AT_TERCEIROS"
          ? "Equipamento de terceiros · Manutenção exclusiva Tecfag · Não é lead"
          : "Fornecedores / Parcerias direcionado a adm@tecfag.com.br · Não é lead";
    return (
      <section
        className={`rounded-2xl border border-border bg-muted/30 p-3 sm:p-3.5 space-y-2.5 ${className ?? ""}`}
        aria-label="Atendimento informativo encerrado"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h4 className="text-xs font-extrabold text-foreground truncate">
              Atendimento Informativo Encerrado
            </h4>
            <p className="text-[10px] text-muted-foreground mt-0.5 leading-snug">
              {infoSubtitle}
            </p>
          </div>
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-slate-500/15 text-slate-700 dark:text-slate-300 border border-slate-500/25 shrink-0">
            Finalizado
          </span>
        </div>

        <SystemTooltip content="Ocultar este atendimento informativo do painel SDR ativo">
          <button
            type="button"
            disabled={submittingAction !== null}
            onClick={handleHideInformative}
            className="w-full py-2.5 sm:py-2 px-3 rounded-xl border border-border bg-card hover:bg-muted active:scale-[0.99] text-foreground text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-2xs transition cursor-pointer disabled:opacity-50"
          >
            {submittingAction === "hide" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" />
            )}
            <span>{submittingAction === "hide" ? "Ocultando..." : "Ocultar"}</span>
          </button>
        </SystemTooltip>
      </section>
    );
  }

  if (isAlreadyDone) return null;

  const handleSectorChange = (nextSectorId: string) => {
    userEditedSectorRef.current = true;
    setSectorId(nextSectorId);
    setShowAllOperators(false);
    userEditedCrmRef.current = false;
    userEditedOperatorRef.current = false;
    if (!options) return;

    // 1. Atualiza Funil + Etapa padrão configurados ao vivo em Fluxos (áreas oficiais ou setores extras como Projetos)
    const nextDest = resolveLiveApprovalCrmDestination({
      sectorId: nextSectorId,
      destinationKey: null,
      destinations: options.destinations,
      sectorDestinations: options.sectorDestinations,
      pipelines: options.pipelines,
      stages: options.stages,
      fallbackPipelineId: null,
      fallbackStageId: null,
    });
    if (nextDest.pipelineId) {
      setPipelineId(nextDest.pipelineId);
      setStageId(nextDest.stageId);
    }

    // 2. Filtra e auto-seleciona o próximo operador ativo no fluxo daquele setor
    const nextFilter = filterApprovalOperatorsForSector({
      sectorId: nextSectorId,
      destinationKey: null,
      sectors: options.sectors,
      operators: options.operators,
      destinations: options.destinations,
      showAll: false,
      suggestedOperatorId: pending?.suggestedOperatorId || null,
      isDirectOperatorRequest: false,
    });
    const stillEligible = nextFilter.eligibleItems.some((item) => item.operator.id === operatorId);
    if (!stillEligible) {
      setOperatorId(nextFilter.recommendedOperatorId);
    }
  };

  // Sincroniza o Setor de Destino apenas quando o aprovador escolhe (via "Mostrar todos")
  // um operador que NÃO pertence ao fluxo/setor atualmente selecionado.
  const handleOperatorChange = (nextOperatorId: string) => {
    userEditedOperatorRef.current = true;
    setOperatorId(nextOperatorId);
    if (!options) return;

    const eligibleInCurrent = operatorFilter.eligibleItems.some(
      (item) => item.operator.id === nextOperatorId,
    );
    const currentSector = options.sectors.find((s) => s.id === sectorId);
    if (eligibleInCurrent || (currentSector && currentSector.operatorIds.includes(nextOperatorId))) {
      return;
    }

    const operatorSectors = options.sectors.filter((s) => s.operatorIds.includes(nextOperatorId));
    if (operatorSectors.length === 1) {
      const targetSec = operatorSectors[0];
      setSectorId(targetSec.id);
      if (!userEditedCrmRef.current) {
        const nextDest = resolveLiveApprovalCrmDestination({
          sectorId: targetSec.id,
          destinationKey: null,
          destinations: options.destinations,
          sectorDestinations: options.sectorDestinations,
          pipelines: options.pipelines,
          stages: options.stages,
          fallbackPipelineId: null,
          fallbackStageId: null,
        });
        if (nextDest.pipelineId) {
          setPipelineId(nextDest.pipelineId);
          setStageId(nextDest.stageId);
        }
      }
    }
  };

  const handlePipelineChange = (nextPipelineId: string) => {
    userEditedCrmRef.current = true;
    setPipelineId(nextPipelineId);
    if (!options) return;
    const firstStage = options.stages.find((s) => s.pipelineId === nextPipelineId);
    setStageId(firstStage?.id || "");
  };

  const handleStageChange = (nextStageId: string) => {
    userEditedCrmRef.current = true;
    setStageId(nextStageId);
  };

  const handleApprove = async () => {
    if (!operatorId) {
      toast.error("Selecione o operador responsável antes de aprovar.");
      return;
    }
    if ((pipelineId && !stageId) || (!pipelineId && stageId)) {
      toast.error("Selecione tanto o Funil CRM quanto a Etapa de destino.");
      return;
    }
    if (governance.blocked) {
      toast.error(
        governance.blockMessage ||
          "Aprovação bloqueada por incompatibilidade entre linha comercial, setor e operador.",
      );
      return;
    }
    if (governance.requiresDivergenceJustification) {
      const check = validateApprovalDivergenceReason({
        reasonCode: divergenceReasonCode,
        note: divergenceNote,
      });
      if (!check.ok) {
        toast.error(check.error);
        return;
      }
    }

    setSubmittingAction("approve");
    try {
      const selectedSectorName = options?.sectors.find((s) => s.id === sectorId)?.name || null;
      const res = await fetch("/api/valentina/triage-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "approve",
          conversationId: session.conversationId,
          sectorId: sectorId || null,
          operatorId,
          pipelineId: pipelineId || null,
          stageId: stageId || null,
          targetFunnel: selectedSectorName || pending?.targetFunnel || session.targetFunnel || null,
          sendClientConfirmation: true,
          semiPersonnalite: isCommercialTargetPipeline ? semiPersonnalite.trim() || null : null,
          machineOfInterest: isCommercialTargetPipeline ? machineOfInterest.trim() || null : null,
          divergenceReasonCode: governance.requiresDivergenceJustification
            ? divergenceReasonCode.trim() || null
            : null,
          note: governance.requiresDivergenceJustification ? divergenceNote.trim() || null : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível aprovar e transferir.");
        return;
      }
      const opName = data?.operator?.name || "operador selecionado";
      const channelInfo = data?.targetConnectionName
        ? ` no WhatsApp dedicado (${data.targetConnectionName})`
        : "";
      if (data?.targetConnectionDisconnected) {
        toast.warning(
          `Triagem aprovada! Lead encaminhado para ${opName}${channelInfo} (atenção: celular desconectado no momento) e card movido no CRM.`,
        );
      } else {
        toast.success(`Triagem aprovada! Lead encaminhado para ${opName}${channelInfo} e card movido no CRM.`);
      }
      invalidateApprovalOptionsCache(tenantId);
      onActionCompleted("approved", session.conversationId);
    } catch {
      toast.error("Erro de conexão ao aprovar triagem.");
    } finally {
      setSubmittingAction(null);
    }
  };

  const handleDismiss = async () => {
    setSubmittingAction("dismiss");
    try {
      const res = await fetch("/api/valentina/triage-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "dismiss",
          conversationId: session.conversationId,
          reason: dismissReason.trim() || "Concluído sem transferência pelo SDR",
          finishConversation: dismissFinishConv,
          dealAction: dismissDealAction,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível concluir a triagem.");
        return;
      }
      toast.success("Triagem concluída sem transferência e ocultada do Kanban ativo.");
      setShowDismissBox(false);
      onActionCompleted("dismissed", session.conversationId);
    } catch {
      toast.error("Erro de conexão ao concluir triagem.");
    } finally {
      setSubmittingAction(null);
    }
  };

  const handleAssume = async () => {
    setSubmittingAction("assume");
    try {
      const res = await fetch("/api/valentina/triage-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "assume",
          conversationId: session.conversationId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Não foi possível assumir o atendimento.");
        return;
      }
      toast.success("Atendimento assumido! Agora está na sua aba Meus Atendimentos.");
      onActionCompleted("assumed", session.conversationId);
    } catch {
      toast.error("Erro de conexão ao assumir atendimento.");
    } finally {
      setSubmittingAction(null);
    }
  };

  return (
    <section
      className={`rounded-2xl border p-3 sm:p-3.5 space-y-3 transition ${
        isAwaitingApproval
          ? "border-amber-500/50 bg-amber-500/8 shadow-sm ring-1 ring-amber-500/20"
          : "border-border bg-card/80"
      } ${className ?? ""}`}
      aria-label="Aprovação Human-in-the-Loop SDR"
    >
      {/* Cabeçalho */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div
            className={`h-7 w-7 rounded-xl flex items-center justify-center shrink-0 ${
              isAwaitingApproval
                ? "bg-amber-500/20 text-amber-600 dark:text-amber-300"
                : "bg-primary/10 text-primary"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <h4 className="text-xs font-extrabold text-foreground truncate">
              {isAwaitingApproval ? "Aguardando Aprovação SDR" : "Decisão & Encaminhamento SDR"}
            </h4>
            <p className="text-[10px] text-muted-foreground truncate">
              {isAwaitingApproval
                ? isPartialSiteAbandonment
                  ? "Visitante abandonou o Site — resgate parcial"
                  : `${personaName} concluiu a triagem e aguarda seu OK`
                : "Você pode aprovar, concluir ou assumir agora"}
            </p>
          </div>
        </div>

        {!isAwaitingApproval && (
          <SystemTooltip content={expanded ? "Recolher controles de encaminhamento" : "Expandir controles de encaminhamento"}>
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
            >
              {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
          </SystemTooltip>
        )}
      </div>

      <AnimatePresence initial={false}>
      {expanded && (
        <motion.div
          key="approval-controls"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          className={isAwaitingApproval ? "overflow-visible" : "overflow-hidden"}
        >
        <div className="space-y-3 pt-1">
          {isPartialSiteAbandonment ? (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 p-2 text-[11px] text-amber-900 dark:text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
              <span>
                <strong>Abandono parcial no Site:</strong> o visitante saiu sem responder ao
                follow-up e{" "}
                {formatSitePartialWhatsappFallbackReason(pending?.whatsappFallbackReason)}. Confira
                os dados parciais antes de abordar ou direcionar.
              </span>
            </div>
          ) : (
            pending?.needsReview && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-800 dark:text-amber-200">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>
                  {personaName} sinalizou revisão humana para confirmar o setor/funil ideal antes do
                  envio.
                </span>
              </div>
            )
          )}

          {pending?.highCapitalSocialAlert && (
            <div className="flex items-start gap-2 rounded-xl border border-sky-500/35 bg-sky-500/10 p-2 text-[11px] text-sky-900 dark:text-sky-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-600 dark:text-sky-300" />
              <span>
                <strong>Porte elevado</strong>
                {typeof pending.capitalSocial === "number"
                  ? ` (Capital Social R$ ${pending.capitalSocial.toLocaleString("pt-BR")})`
                  : " (Capital Social ≥ R$ 350 mil)"}
                : sugestão mantida em <strong>{pending.targetFunnel || "Máquinas"}</strong> — avalie
                se há potencial para <strong>Personnalité</strong>.
              </span>
            </div>
          )}

          {pending?.modelSelectionPending && (
            <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2 text-[11px] text-emerald-900 dark:text-emerald-200">
              <Sparkles className="h-3.5 w-3.5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-300" />
              <span>
                Linha <strong>{pending.targetFunnel || "comercial"}</strong> confirmada no catálogo
                (múltiplos modelos compatíveis — modelo exato a validar pelo consultor).
              </span>
            </div>
          )}

          {loadingOptions && !options ? (
            <SdrApprovalOptionsSkeleton />
          ) : (
            <>
              {/* Seletores editáveis pré-preenchidos com a sugestão do Fagner */}
              <div className="space-y-2.5">
                {/* Setor */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center flex-wrap gap-x-1.5 gap-y-0.5">
                    <span className="inline-flex items-center gap-1">
                      <Building2 className="h-3 w-3 text-primary shrink-0" />
                      Setor de Destino
                    </span>
                    {pending?.suggestedSectorName && (
                      <span className="ml-auto text-[10px] sm:text-[9px] font-semibold text-amber-600 dark:text-amber-300 normal-case truncate max-w-full">
                        Sugestão: {pending.suggestedSectorName}
                      </span>
                    )}
                  </label>
                  <Select value={sectorId} onValueChange={handleSectorChange}>
                    <SelectTrigger className="h-10 sm:h-8.5 text-xs rounded-xl">
                      <SelectValue placeholder="Selecione o setor..." />
                    </SelectTrigger>
                    <SelectContent>
                      {(options?.sectors || []).map((sec) => (
                        <SelectItem key={sec.id} value={sec.id} className="text-xs py-2 sm:py-1.5">
                          {sec.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Operador */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-1.5 flex-wrap">
                    <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
                      <User className="h-3 w-3 text-primary shrink-0" />
                      Operador (Rodízio)
                    </label>
                    <div className="flex items-center gap-1.5 ml-auto min-w-0">
                      {effectiveSuggestedOperatorName && (
                        <span className="text-[10px] sm:text-[9px] font-semibold text-emerald-600 dark:text-emerald-400 truncate max-w-[155px]">
                          {isDirectOperatorRequest ? "Pedido:" : "Próx. Rodízio:"}{" "}
                          {effectiveSuggestedOperatorName}
                        </span>
                      )}
                      {options && options.operators.length > 0 && (
                        <SystemTooltip
                          content={
                            showAllOperators
                              ? "Voltar a exibir apenas operadores ativos configurados no fluxo deste setor"
                              : `Exibir todos os ${operatorFilter.totalOperatorsCount} operadores da empresa (incluindo ausentes e fora do fluxo) para exceções`
                          }
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setShowAllOperators((prev) => {
                                const next = !prev;
                                if (!next) {
                                  userEditedOperatorRef.current = false;
                                }
                                return next;
                              });
                            }}
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] font-bold border transition cursor-pointer shrink-0 ${
                              showAllOperators
                                ? "bg-primary/10 text-primary border-primary/30 hover:bg-primary/15"
                                : "bg-muted/60 text-muted-foreground border-border hover:text-foreground hover:bg-muted"
                            }`}
                          >
                            {showAllOperators ? (
                              <>
                                <Filter className="h-2.5 w-2.5" />
                                <span>Só do fluxo ({operatorFilter.eligibleCount})</span>
                              </>
                            ) : (
                              <>
                                <Users className="h-2.5 w-2.5" />
                                <span>Mostrar todos</span>
                              </>
                            )}
                          </button>
                        </SystemTooltip>
                      )}
                    </div>
                  </div>
                  <Select value={operatorId} onValueChange={handleOperatorChange}>
                    <SelectTrigger className="h-10 sm:h-8.5 text-xs rounded-xl">
                      <SelectValue
                        placeholder={
                          operatorFilter.isEmptyDueToNoFlow && !showAllOperators
                            ? "Nenhum operador ativo no fluxo deste setor"
                            : "Selecione o responsável..."
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {operatorFilter.visibleItems.map((item) => {
                        const op = item.operator;
                        const isRecommended =
                          Boolean(operatorFilter.recommendedOperatorId) &&
                          op.id === operatorFilter.recommendedOperatorId;
                        const badgeParts: string[] = [];
                        if (item.isDirectRequestMatch) badgeParts.push("Pedido direto");
                        else if (isRecommended) badgeParts.push("Sugerido");
                        if (op.isOnLeave || op.status?.toLowerCase() === "ausente") {
                          badgeParts.push("Ausente");
                        } else if (!op.isParticipating) {
                          badgeParts.push("Fora do fluxo");
                        } else if (showAllOperators && !item.isEligibleForSectorFlow && !item.inSector) {
                          badgeParts.push("Outro fluxo");
                        }
                        if (item.isActiveInFlow) {
                          badgeParts.push(`${op.activeChatsNow} chats`);
                        }
                        if (op.dedicatedConnection) {
                          badgeParts.push(
                            op.dedicatedConnection.isConnectedLive
                              ? "WhatsApp dedicado"
                              : "WhatsApp dedicado (off)",
                          );
                        }
                        return (
                          <SelectItem key={op.id} value={op.id} className="text-xs py-2 sm:py-1.5">
                            {op.name}
                            {badgeParts.length > 0 ? ` (${badgeParts.join(" · ")})` : ""}
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                  {operatorFilter.isEmptyDueToNoFlow && !showAllOperators && (
                    <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] text-amber-800 dark:text-amber-200">
                      <span className="leading-snug">
                        Nenhum operador ativo no fluxo deste setor.
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAllOperators(true)}
                        className="shrink-0 font-extrabold underline underline-offset-2 hover:opacity-80 cursor-pointer"
                      >
                        Mostrar todos
                      </button>
                    </div>
                  )}
                  {!operatorFilter.isEmptyDueToNoFlow && !showAllOperators && operatorFilter.hiddenCount > 0 && (
                    <p className="text-[9px] text-muted-foreground px-0.5">
                      Exibindo {operatorFilter.eligibleCount}{" "}
                      {operatorFilter.eligibleCount === 1 ? "operador ativo" : "operadores ativos"} no
                      fluxo deste setor.
                    </p>
                  )}
                  {(() => {
                    const selectedOpObj = options?.operators.find((o) => o.id === operatorId);
                    const dc = selectedOpObj?.dedicatedConnection;
                    if (!dc) return null;
                    return (
                      <div
                        className={`mt-1 flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10px] font-medium ${
                          dc.isConnectedLive
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                        }`}
                      >
                        <Smartphone className="h-3 w-3 shrink-0" />
                        <span className="truncate">
                          Cai direto no WhatsApp dedicado:{" "}
                          <strong className="font-bold">{dc.name}</strong>
                          {dc.isConnectedLive
                            ? " · Conectado"
                            : " · Desconectado (não cairá na Meta Oficial)"}
                        </span>
                      </div>
                    );
                  })()}
                </div>

                {/* Funil CRM */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center flex-wrap gap-x-1.5 gap-y-0.5">
                    <span className="inline-flex items-center gap-1">
                      <Kanban className="h-3 w-3 text-primary shrink-0" />
                      Mover Card para Funil CRM
                    </span>
                    {isUsingLiveFlowDefault && (
                      <span className="ml-auto text-[9px] font-semibold text-emerald-600 dark:text-emerald-400 normal-case">
                        Padrão do Fluxo
                      </span>
                    )}
                  </label>
                  <Select value={pipelineId} onValueChange={handlePipelineChange}>
                    <SelectTrigger className="h-10 sm:h-8.5 text-xs rounded-xl">
                      <SelectValue placeholder="Selecione o funil de destino..." />
                    </SelectTrigger>
                    <SelectContent>
                      {(options?.pipelines || []).map((pipe) => (
                        <SelectItem key={pipe.id} value={pipe.id} className="text-xs py-2 sm:py-1.5">
                          {pipe.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Etapa CRM */}
                {pipelineId && (
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                      <Layers className="h-3 w-3 text-primary shrink-0" />
                      Etapa de Entrada
                    </label>
                    <Select value={stageId} onValueChange={handleStageChange}>
                      <SelectTrigger className="h-10 sm:h-8.5 text-xs rounded-xl">
                        <SelectValue placeholder="Selecione a etapa..." />
                      </SelectTrigger>
                      <SelectContent>
                        {stagesForSelectedPipeline.map((st) => (
                          <SelectItem key={st.id} value={st.id} className="text-xs py-2 sm:py-1.5">
                            {st.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {/* Classificação Comercial (CWR) editável — exibida somente para funis comerciais */}
                {isCommercialTargetPipeline && (
                  <div className="rounded-xl border border-primary/25 bg-primary/[0.04] p-2.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-1.5 flex-wrap">
                    <span className="text-[10px] font-extrabold uppercase tracking-wide text-foreground inline-flex items-center gap-1">
                      <Tag className="h-3 w-3 text-primary shrink-0" />
                      Classificação Comercial (CWR)
                    </span>
                    {classificationEditedBySdr ||
                    semiPersonnalite !== initialCwr.semiPersonnalite ||
                    machineOfInterest.trim() !== initialCwr.machineOfInterest.trim() ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30 text-[9px] font-extrabold">
                        Editado pelo SDR
                      </span>
                    ) : initialCwr.semiPersonnalite || initialCwr.machineOfInterest ? (
                      <SystemTooltip
                        content={
                          initialCwr.confidence !== null
                            ? `Sugestão gerada com ${Math.round(
                                (initialCwr.confidence <= 1
                                  ? initialCwr.confidence * 100
                                  : initialCwr.confidence),
                              )}% de confiança`
                            : `Pré-preenchido automaticamente por ${personaName}`
                        }
                      >
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[9px] font-extrabold cursor-default">
                          <Sparkles className="h-2.5 w-2.5" />
                          Sugestão {personaName}
                        </span>
                      </SystemTooltip>
                    ) : null}
                  </div>

                  {/* SEMI - PERSONNALITÉ */}
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground block">
                      SEMI - PERSONNALITÉ
                    </label>
                    <Select
                      value={semiPersonnalite || "__empty__"}
                      onValueChange={(val) => {
                        const nextLine = val === "__empty__" ? "" : val;
                        userEditedClassificationRef.current = true;
                        setSemiPersonnalite(nextLine);
                        if (nextLine) {
                          syncDestinationFromCommercialLine(nextLine);
                        }
                      }}
                    >
                      <SelectTrigger className="h-9 sm:h-8 text-xs rounded-xl bg-card">
                        <SelectValue placeholder="Selecione a linha comercial..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__empty__" className="text-xs text-muted-foreground">
                          Sem classificação definida
                        </SelectItem>
                        {cwrLineOptions.map((opt) => (
                          <SelectItem key={opt} value={opt} className="text-xs">
                            {opt}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* MÁQUINA DE INTERESSE + Picker de Catálogo */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <label className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                        MÁQUINA DE INTERESSE
                      </label>
                      {(options?.catalogMachines?.length || 0) > 0 && (
                        <Popover open={catalogPickerOpen} onOpenChange={setCatalogPickerOpen}>
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-primary/30 bg-primary/10 hover:bg-primary/15 text-primary text-[9px] font-extrabold transition cursor-pointer"
                            >
                              <Cpu className="h-2.5 w-2.5" />
                              <span>
                                Catálogo ({options!.catalogMachines!.length.toLocaleString("pt-BR")})
                              </span>
                            </button>
                          </PopoverTrigger>
                          <PopoverContent
                            className="w-80 p-2.5 space-y-2"
                            align="end"
                            side="top"
                          >
                            <div className="relative">
                              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                              <input
                                type="text"
                                value={catalogSearch}
                                onChange={(e) => setCatalogSearch(e.target.value)}
                                placeholder="Buscar máquina, código ou linha..."
                                className="w-full h-8 pl-8 pr-2.5 rounded-lg border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
                              />
                            </div>
                            <div className="max-h-56 overflow-y-auto space-y-1 pr-0.5">
                              {filteredCatalogMachines.length === 0 ? (
                                <p className="py-4 text-center text-[11px] text-muted-foreground">
                                  Nenhuma máquina encontrada no catálogo. Você pode digitar texto
                                  livre no campo.
                                </p>
                              ) : (
                                filteredCatalogMachines.map((machine) => {
                                  const isSelected =
                                    machineOfInterest.trim().toLowerCase() ===
                                    machine.name.trim().toLowerCase();
                                  return (
                                    <button
                                      key={machine.id}
                                      type="button"
                                      onClick={() => {
                                        userEditedClassificationRef.current = true;
                                        setMachineOfInterest(machine.name);
                                        if (semiPersonnalite !== "Ambos") {
                                          setSemiPersonnalite(machine.line);
                                          syncDestinationFromCommercialLine(machine.line);
                                        }
                                        setCatalogPickerOpen(false);
                                      }}
                                      className={`w-full text-left px-2 py-1.5 rounded-lg border transition cursor-pointer flex items-start justify-between gap-2 ${
                                        isSelected
                                          ? "border-primary bg-primary/10"
                                          : "border-transparent hover:bg-muted"
                                      }`}
                                    >
                                      <div className="min-w-0 flex-1">
                                        <p className="text-[11px] font-bold text-foreground truncate">
                                          {machine.name}
                                        </p>
                                        {machine.code && (
                                          <p className="text-[9px] font-mono text-muted-foreground">
                                            Cód.: {machine.code}
                                          </p>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-1 shrink-0">
                                        <span
                                          className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold border ${
                                            machine.line === "Personnalité"
                                              ? "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30"
                                              : "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30"
                                          }`}
                                        >
                                          {machine.line}
                                        </span>
                                        {isSelected && <Check className="h-3 w-3 text-primary" />}
                                      </div>
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          </PopoverContent>
                        </Popover>
                      )}
                    </div>
                    <input
                      type="text"
                      value={machineOfInterest}
                      onChange={(e) => {
                        userEditedClassificationRef.current = true;
                        setMachineOfInterest(e.target.value);
                      }}
                      placeholder="Ex.: Seladora Contínua ou selecione do catálogo..."
                      className="w-full h-9 sm:h-8 rounded-xl border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                  </div>

                  {isClassificationDirty && (
                    <SystemTooltip content="Salva a classificação na triagem e no card CWR imediatamente antes da aprovação">
                      <button
                        type="button"
                        disabled={savingClassification || submittingAction !== null}
                        onClick={() => void handleSaveClassification()}
                        className="w-full py-1.5 px-2.5 rounded-lg border border-primary/35 bg-primary/10 hover:bg-primary/15 text-primary text-[11px] font-extrabold flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                      >
                        {savingClassification ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Save className="h-3 w-3" />
                        )}
                        <span>
                          {savingClassification
                            ? "Salvando classificação..."
                            : "Salvar classificação no card"}
                        </span>
                      </button>
                    </SystemTooltip>
                  )}
                  </div>
                )}
              </div>

              {/* Aviso de exceção nominal (R1) */}
              {governance.isNominalDirectBypass && (
                <div className="flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-900 dark:text-emerald-200">
                  <UserCheck className="h-3.5 w-3.5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-300" />
                  <span>
                    <strong>Pedido nominal do cliente:</strong> direcionamento direto para o
                    vendedor solicitado está autorizado mesmo divergindo da linha padrão.
                  </span>
                </div>
              )}

              {/* Trava R1 / R4b: bloqueio bidirecional entre linha, setor e operador */}
              {governance.blocked && governance.blockMessage && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-500/50 bg-rose-500/12 p-2.5 text-[11px] text-rose-900 dark:text-rose-200"
                >
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                  <div className="space-y-2 min-w-0 flex-1">
                    <div className="space-y-0.5">
                      <p className="font-extrabold">Encaminhamento bloqueado</p>
                      <p className="leading-snug">{governance.blockMessage}</p>
                    </div>
                    {quickReclassifyAction && (
                      <div className="space-y-1.5 pt-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <SystemTooltip
                            content={`Altera SEMI - PERSONNALITÉ para "${quickReclassifyAction.targetLine}" e abre a justificativa obrigatória abaixo`}
                          >
                            <button
                              type="button"
                              disabled={submittingAction !== null}
                              onClick={() => handleQuickReclassifyLine(quickReclassifyAction.targetLine)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 active:scale-[0.99] text-white text-[11px] font-extrabold shadow-2xs transition cursor-pointer disabled:opacity-50"
                            >
                              <ArrowRightLeft className="h-3 w-3 shrink-0" />
                              <span>{quickReclassifyAction.label}</span>
                            </button>
                          </SystemTooltip>
                          {quickReclassifyAction.allowAmbos && (
                            <SystemTooltip content='Altera SEMI - PERSONNALITÉ para "Ambos", mantém o setor escolhido e abre a justificativa obrigatória abaixo'>
                              <button
                                type="button"
                                disabled={submittingAction !== null}
                                onClick={() => handleQuickReclassifyLine("Ambos")}
                                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-rose-500/40 bg-card hover:bg-rose-500/10 text-rose-800 dark:text-rose-200 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                              >
                                <span>Usar &ldquo;Ambos&rdquo;</span>
                              </button>
                            </SystemTooltip>
                          )}
                        </div>
                        <p className="text-[10px] text-rose-900/80 dark:text-rose-200/80 leading-snug">
                          Ao reclassificar, o campo de justificativa obrigatória será liberado logo abaixo.
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* R2: Justificativa obrigatória ao divergir da sugestão do Fagner */}
              {!governance.blocked && governance.requiresDivergenceJustification && (
                <div
                  ref={divergenceBoxRef}
                  className="rounded-xl border border-amber-500/45 bg-amber-500/10 p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-1.5 flex-wrap">
                    <span className="text-[10px] font-extrabold uppercase tracking-wide text-amber-900 dark:text-amber-200 inline-flex items-center gap-1">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-300 shrink-0" />
                      Justificativa Obrigatória (Divergência)
                    </span>
                    <div className="flex items-center gap-1 flex-wrap">
                      {governance.divergedFields.map((field) => (
                        <span
                          key={field}
                          className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-900 dark:text-amber-100 border border-amber-500/35 text-[9px] font-bold"
                        >
                          {field === "sector"
                            ? "Setor"
                            : field === "operator"
                              ? "Operador"
                              : "Linha"}
                        </span>
                      ))}
                    </div>
                  </div>
                  <p className="text-[10px] text-amber-900/85 dark:text-amber-200/85 leading-snug">
                    Você alterou a sugestão original de {personaName}. Escolha o motivo na lista e
                    complemente por escrito para registrar o critério no card e na auditoria.
                  </p>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wide text-amber-900/90 dark:text-amber-200/90 block">
                      Motivo da divergência *
                    </label>
                    <Select value={divergenceReasonCode} onValueChange={setDivergenceReasonCode}>
                      <SelectTrigger className="h-9 sm:h-8 text-xs rounded-xl bg-card border-amber-500/40">
                        <SelectValue placeholder="Selecione o motivo da divergência..." />
                      </SelectTrigger>
                      <SelectContent>
                        {divergenceReasonOptions.map((item) => (
                          <SelectItem key={item.code} value={item.code} className="text-xs">
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <label className="text-[10px] font-bold uppercase tracking-wide text-amber-900/90 dark:text-amber-200/90">
                        Complemento escrito *
                      </label>
                      <span
                        className={`text-[9px] font-semibold ${
                          divergenceNote.trim().length >= MIN_DIVERGENCE_NOTE_LENGTH
                            ? "text-emerald-700 dark:text-emerald-300"
                            : "text-amber-800 dark:text-amber-300"
                        }`}
                      >
                        {divergenceNote.trim().length}/{MIN_DIVERGENCE_NOTE_LENGTH}+ caracteres
                      </span>
                    </div>
                    <textarea
                      value={divergenceNote}
                      onChange={(e) => setDivergenceNote(e.target.value)}
                      rows={2}
                      placeholder="Descreva o critério utilizado para divergir da sugestão da IA..."
                      className="w-full rounded-xl border border-amber-500/40 bg-card px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-amber-500/35 resize-none"
                    />
                  </div>
                </div>
              )}

              {/* Ação 1: Aprovar e Transferir */}
              <SystemTooltip
                content={
                  governance.blocked
                    ? governance.blockMessage || "Encaminhamento bloqueado pelas regras de governança"
                    : governance.requiresDivergenceJustification && !divergenceValidation?.ok
                      ? "Selecione o motivo da divergência e complemente por escrito antes de aprovar"
                      : "Consome a vez do rodízio, move o card do CWR para o funil escolhido, transfere o chat e oculta do Kanban ativo"
                }
              >
                <button
                  type="button"
                  disabled={submittingAction !== null || !canApprove}
                  onClick={handleApprove}
                  className="w-full py-3 sm:py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {submittingAction === "approve" ? (
                    <Loader2 className="h-4 w-4 sm:h-3.5 sm:w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                  )}
                  <span>
                    {submittingAction === "approve" ? "Aprovando..." : "Aprovar e Transferir"}
                  </span>
                </button>
              </SystemTooltip>

              {/* Ações 2 e 3: Concluir sem Transferir & Assumir Manualmente */}
              <div className="grid grid-cols-2 gap-2">
                <SystemTooltip content="Encerrar triagem para currículos, fornecedores ou desqualificados e ocultar do Kanban">
                  <button
                    type="button"
                    disabled={submittingAction !== null}
                    onClick={() => setShowDismissBox((prev) => !prev)}
                    className="py-2.5 sm:py-2 px-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/15 active:scale-[0.99] text-rose-700 dark:text-rose-300 text-[11px] font-bold flex items-center justify-center gap-1 transition cursor-pointer disabled:opacity-50"
                  >
                    <XCircle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Concluir s/ Enviar</span>
                  </button>
                </SystemTooltip>

                <SystemTooltip content="Assumir este atendimento diretamente na sua aba Meus Atendimentos">
                  <button
                    type="button"
                    disabled={submittingAction !== null}
                    onClick={handleAssume}
                    className="py-2.5 sm:py-2 px-2.5 rounded-xl border border-primary/30 bg-primary/10 hover:bg-primary/15 active:scale-[0.99] text-primary text-[11px] font-bold flex items-center justify-center gap-1 transition cursor-pointer disabled:opacity-50"
                  >
                    {submittingAction === "assume" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                    ) : (
                      <UserCheck className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">Assumir Chat</span>
                  </button>
                </SystemTooltip>
              </div>

              {/* Gaveta rápida: Concluir sem Transferir */}
              {showDismissBox && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 space-y-2.5">
                  <p className="text-[11px] font-bold text-foreground">
                    Concluir triagem sem transferir
                  </p>
                  <input
                    type="text"
                    value={dismissReason}
                    onChange={(e) => setDismissReason(e.target.value)}
                    placeholder="Motivo (ex.: Currículo, Fornecedor, Desqualificado)"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-card text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-rose-500/30"
                  />
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-muted-foreground">
                      Ação no card CWR
                    </label>
                    <Select
                      value={dismissDealAction}
                      onValueChange={(v) => setDismissDealAction(v as "keep" | "mark_lost")}
                    >
                      <SelectTrigger className="h-8 text-xs rounded-lg">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="mark_lost" className="text-xs">
                          Marcar card como perdido / desqualificado
                        </SelectItem>
                        <SelectItem value="keep" className="text-xs">
                          Manter card no CRM sem alterar
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <label className="flex items-center gap-2 text-[11px] text-foreground cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={dismissFinishConv}
                      onChange={(e) => setDismissFinishConv(e.target.checked)}
                      className="rounded border-border accent-rose-600"
                    />
                    Finalizar conversa no WhatsApp
                  </label>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={submittingAction !== null}
                      onClick={handleDismiss}
                      className="flex-1 py-1.5 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold flex items-center justify-center gap-1 transition cursor-pointer disabled:opacity-50"
                    >
                      {submittingAction === "dismiss" ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <XCircle className="h-3 w-3" />
                      )}
                      Confirmar Conclusão
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDismissBox(false)}
                      className="px-2.5 py-1.5 rounded-lg border border-border text-[11px] font-semibold text-muted-foreground hover:text-foreground transition cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
        </motion.div>
      )}
      </AnimatePresence>
    </section>
  );
});
