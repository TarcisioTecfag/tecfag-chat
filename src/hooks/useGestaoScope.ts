import { useCallback, useEffect, useMemo, useState } from "react";
import { useChat } from "@/hooks/useChatState";

export type GestaoScopeMode = "managed" | "sectors" | "all";

export type GestaoAnalyticsPeriod =
  | "today"
  | "this_week"
  | "last_week"
  | "7d"
  | "15d"
  | "30d"
  | "month"
  | "90d"
  | "all"
  | `month:${string}`;

export type SectorReportProfile = "comercial" | "pos_venda" | "pecas" | "financeiro" | "geral";
export type ScopeReportProfile = "comercial" | "pos_venda" | "financeiro" | "misto";

export interface GestaoManagerPreset {
  managerId: string;
  managerName: string;
  managerFirstName: string;
  managerAvatar: string | null;
  sectorIds: string[];
  sectorNames: string[];
  operatorCount: number;
  onlineCount: number;
  scopeKey: string;
}

export interface ScopedSectorSummary {
  id: string;
  name: string;
  operatorIds: string[];
  managerIds: string[];
  pipelineIds?: string[];
  pipelineNames?: string[];
  reportProfile?: SectorReportProfile;
  totalOperators: number;
  onlineOperators: number;
}

export interface ScopedOperatorSummary {
  id: string;
  name: string;
  avatar: string | null;
  status: string;
  isOnline: boolean;
  sectorId: string | null;
  sectorName: string | null;
}

export interface GestaoScopeCatalog {
  tenantId: string;
  viewerOperatorId: string;
  viewerOperatorName: string;
  isManager: boolean;
  isLocked: boolean;
  managedSectorIds: string[];
  scopeReportProfile?: ScopeReportProfile;
  linkedPipelineIds?: string[];
  linkedPipelineNames?: string[];
  sectors: ScopedSectorSummary[];
  operators: ScopedOperatorSummary[];
  managerPresets: GestaoManagerPreset[];
}

export interface GestaoScopeSelection {
  mode: GestaoScopeMode;
  sectorIds: string[];
  presetManagerId: string | null;
  operatorId: string;
  includeUnassigned: boolean;
  hideInactive: boolean;
  period: GestaoAnalyticsPeriod;
}

const DEFAULT_SELECTION: GestaoScopeSelection = {
  mode: "all",
  sectorIds: [],
  presetManagerId: null,
  operatorId: "",
  includeUnassigned: false,
  hideInactive: false,
  period: "7d",
};

function storageKey(tenant: string, operatorId: string) {
  return `gestao_scope_v1:${tenant || "default"}:${operatorId || "anon"}`;
}

function catalogStorageKey(tenant: string, operatorId: string) {
  return `gestao_scope_catalog_v2:${tenant || "default"}:${operatorId || "anon"}`;
}

function inferClientSectorProfile(sec: ScopedSectorSummary): SectorReportProfile {
  if (
    sec.reportProfile === "comercial" ||
    sec.reportProfile === "pos_venda" ||
    sec.reportProfile === "pecas" ||
    sec.reportProfile === "financeiro" ||
    sec.reportProfile === "geral"
  ) {
    return sec.reportProfile;
  }
  const normalized = (sec.name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (/(pecas|reposicao|insumos?)/.test(normalized)) {
    return "pecas";
  }
  if (
    /(suporte|pos[\s-]?venda|assistencia|tecnic|recepcao|administrativ|manutencao)/.test(normalized)
  ) {
    return "pos_venda";
  }
  if (/(financ|cobranca|faturamento|fiscal|contab|boleto)/.test(normalized)) {
    return "financeiro";
  }
  return "comercial";
}

function resolveClientScopeReportProfile(
  catalog: GestaoScopeCatalog | null,
  selection: GestaoScopeSelection,
): ScopeReportProfile {
  if (!catalog || selection.mode === "all" || selection.sectorIds.length === 0) {
    return "comercial";
  }
  const selectedSet = new Set(selection.sectorIds);
  const selectedSectors = catalog.sectors.filter((s) => selectedSet.has(s.id));
  if (selectedSectors.length === 0) return "comercial";

  let posVendaCount = 0;
  let financeiroCount = 0;
  let comercialCount = 0;
  for (const s of selectedSectors) {
    const p = inferClientSectorProfile(s);
    if (p === "pos_venda" || p === "pecas") posVendaCount++;
    else if (p === "financeiro") financeiroCount++;
    else if (p === "comercial") comercialCount++;
  }

  if (posVendaCount > 0 && posVendaCount > comercialCount && posVendaCount >= financeiroCount) {
    return "pos_venda";
  }
  if (financeiroCount > 0 && financeiroCount > comercialCount && financeiroCount > posVendaCount) {
    return "financeiro";
  }
  if (comercialCount > 0 && comercialCount > posVendaCount && comercialCount > financeiroCount) {
    return "comercial";
  }
  return "misto";
}

function resolveSelectionFromCatalog(
  data: GestaoScopeCatalog,
  restored: Partial<GestaoScopeSelection> | null,
  prev: GestaoScopeSelection,
  defaultPeriod: GestaoAnalyticsPeriod,
): GestaoScopeSelection {
  const validSectorIds = new Set((data.sectors || []).map((s) => s.id));
  const managedIds = (data.managedSectorIds || []).filter((id) => validSectorIds.has(id));
  const managedSet = new Set(managedIds);
  const basePeriod = restored?.period || prev.period || defaultPeriod;
  const baseHideInactive =
    typeof restored?.hideInactive === "boolean" ? restored.hideInactive : prev.hideInactive;

  if (data.isLocked && managedIds.length > 0) {
    const restoredSectors = Array.isArray(restored?.sectorIds)
      ? restored.sectorIds.filter((id) => managedSet.has(id))
      : [];
    const finalSectors = restoredSectors.length > 0 ? restoredSectors : managedIds;
    const isAllManaged = sameStringSet(finalSectors, managedIds);
    return {
      mode: isAllManaged ? "managed" : "sectors",
      sectorIds: finalSectors,
      presetManagerId: isAllManaged ? data.viewerOperatorId : null,
      operatorId:
        typeof restored?.operatorId === "string" &&
        data.operators.some((o) => o.id === restored.operatorId)
          ? restored.operatorId
          : "",
      includeUnassigned: false,
      hideInactive: baseHideInactive,
      period: basePeriod,
    };
  }

  if (restored && restored.mode) {
    if (restored.mode === "managed" && data.isManager && managedIds.length > 0) {
      return {
        mode: "managed",
        sectorIds: managedIds,
        presetManagerId: data.viewerOperatorId,
        operatorId:
          typeof restored.operatorId === "string" &&
          data.operators.some((o) => o.id === restored.operatorId)
            ? restored.operatorId
            : "",
        includeUnassigned: false,
        hideInactive: baseHideInactive,
        period: basePeriod,
      };
    }
    if (restored.mode === "all") {
      return {
        mode: "all",
        sectorIds: [],
        presetManagerId: null,
        operatorId:
          typeof restored.operatorId === "string" &&
          data.operators.some((o) => o.id === restored.operatorId)
            ? restored.operatorId
            : "",
        includeUnassigned: true,
        hideInactive: baseHideInactive,
        period: basePeriod,
      };
    }
    const cleaned = Array.isArray(restored.sectorIds)
      ? restored.sectorIds.filter((id) => validSectorIds.has(id))
      : [];
    if (cleaned.length > 0) {
      return {
        mode: data.isManager && sameStringSet(cleaned, managedIds) ? "managed" : "sectors",
        sectorIds: cleaned,
        presetManagerId:
          typeof restored.presetManagerId === "string" ? restored.presetManagerId : null,
        operatorId:
          typeof restored.operatorId === "string" &&
          data.operators.some((o) => o.id === restored.operatorId)
            ? restored.operatorId
            : "",
        includeUnassigned: Boolean(restored.includeUnassigned),
        hideInactive: baseHideInactive,
        period: basePeriod,
      };
    }
  }

  if (data.isManager && managedIds.length > 0) {
    return {
      mode: "managed",
      sectorIds: managedIds,
      presetManagerId: data.viewerOperatorId,
      operatorId: "",
      includeUnassigned: false,
      hideInactive: baseHideInactive,
      period: basePeriod,
    };
  }

  return {
    mode: "all",
    sectorIds: [],
    presetManagerId: null,
    operatorId: "",
    includeUnassigned: true,
    hideInactive: baseHideInactive,
    period: basePeriod,
  };
}

function readScopeFromUrl(): Partial<GestaoScopeSelection> | null {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const scopeParam = params.get("scope");
    if (scopeParam !== "all" && scopeParam !== "managed" && scopeParam !== "sectors") {
      return null;
    }
    const rawSectors = params.get("scopeSectors") || "";
    const sectorIds = rawSectors
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const presetManagerId = params.get("scopeManager") || null;
    return {
      mode: scopeParam,
      sectorIds,
      presetManagerId,
      includeUnassigned: scopeParam === "all",
    };
  } catch {
    return null;
  }
}

function readRestoredSelection(
  tenant: string,
  operatorId: string,
): Partial<GestaoScopeSelection> | null {
  if (typeof window === "undefined") return null;
  const fromUrl = readScopeFromUrl();
  if (fromUrl) return fromUrl;
  try {
    const raw = window.sessionStorage.getItem(storageKey(tenant, operatorId));
    return raw ? (JSON.parse(raw) as Partial<GestaoScopeSelection>) : null;
  } catch {
    return null;
  }
}

function readCachedCatalog(tenant: string, operatorId: string): GestaoScopeCatalog | null {
  if (typeof window === "undefined" || !tenant) return null;
  try {
    const raw = window.sessionStorage.getItem(catalogStorageKey(tenant, operatorId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { storedAt: number; data: GestaoScopeCatalog };
    // Catálogo válido por até 10 min para reidratação imediata (sempre revalidado em background)
    if (!parsed || !parsed.data || Date.now() - Number(parsed.storedAt || 0) > 10 * 60_000) {
      return null;
    }
    if (parsed.data.tenantId !== tenant) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeCachedCatalog(tenant: string, operatorId: string, data: GestaoScopeCatalog): void {
  if (typeof window === "undefined" || !tenant) return;
  try {
    window.sessionStorage.setItem(
      catalogStorageKey(tenant, operatorId),
      JSON.stringify({ storedAt: Date.now(), data }),
    );
  } catch {
    // Ignora
  }
}

function sameStringSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((x) => setB.has(x));
}

export function buildGestaoScopeKey(sectorIds: string[]): string {
  const sorted = Array.from(new Set(sectorIds.filter(Boolean))).sort();
  return sorted.length === 0 ? "all" : `sectors:${sorted.join(",")}`;
}

export function useGestaoScope(options?: { defaultPeriod?: GestaoAnalyticsPeriod }) {
  const { tenant, currentOperatorId, sectors: liveSectors } = useChat();
  const defaultPeriod = options?.defaultPeriod ?? "7d";

  const initialHydrated = useMemo(() => {
    if (!tenant) return null;
    const cached = readCachedCatalog(tenant, currentOperatorId || "");
    if (!cached) return null;
    const restored = readRestoredSelection(
      cached.tenantId || tenant,
      cached.viewerOperatorId || currentOperatorId || "",
    );
    const baseSel: GestaoScopeSelection = { ...DEFAULT_SELECTION, period: defaultPeriod };
    return {
      catalog: cached,
      selection: resolveSelectionFromCatalog(cached, restored, baseSel, defaultPeriod),
    };
  }, [tenant, currentOperatorId, defaultPeriod]);

  const [catalog, setCatalog] = useState<GestaoScopeCatalog | null>(
    () => initialHydrated?.catalog ?? null,
  );
  const [loading, setLoading] = useState(() => !initialHydrated);
  const [initialized, setInitialized] = useState(() => Boolean(initialHydrated));

  const [selection, setSelection] = useState<GestaoScopeSelection>(
    () =>
      initialHydrated?.selection ?? {
        ...DEFAULT_SELECTION,
        period: defaultPeriod,
      },
  );

  const persistSelection = useCallback(
    (next: GestaoScopeSelection, activeTenant: string, activeOpId: string) => {
      if (typeof window === "undefined") return;
      try {
        window.sessionStorage.setItem(storageKey(activeTenant, activeOpId), JSON.stringify(next));
      } catch {
        // Ignora indisponibilidade de sessionStorage
      }
    },
    [],
  );

  const fetchCatalog = useCallback(async () => {
    if (!tenant) return;
    try {
      const res = await fetch("/api/gestao/scope", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as GestaoScopeCatalog;
      setCatalog(data);
      writeCachedCatalog(data.tenantId || tenant, currentOperatorId || "", data);
      if (data.viewerOperatorId && data.viewerOperatorId !== currentOperatorId) {
        writeCachedCatalog(data.tenantId || tenant, data.viewerOperatorId, data);
      }

      const restored = readRestoredSelection(
        data.tenantId || tenant,
        data.viewerOperatorId || currentOperatorId || "",
      );

      setSelection((prev) => {
        const next = resolveSelectionFromCatalog(data, restored, prev, defaultPeriod);
        // Evita re-render e disparo de fetches duplicados quando o escopo revalidado é idêntico
        if (
          prev.mode === next.mode &&
          prev.presetManagerId === next.presetManagerId &&
          prev.operatorId === next.operatorId &&
          prev.includeUnassigned === next.includeUnassigned &&
          prev.hideInactive === next.hideInactive &&
          prev.period === next.period &&
          sameStringSet(prev.sectorIds, next.sectorIds)
        ) {
          return prev;
        }
        return next;
      });
    } catch (err) {
      console.warn("[useGestaoScope] Falha ao carregar catálogo de escopo:", err);
    } finally {
      setLoading(false);
      setInitialized(true);
    }
  }, [tenant, currentOperatorId, defaultPeriod]);

  // Reidrata catálogo em cache ao trocar tenant/operador e revalida em segundo plano sem zerar initialized
  useEffect(() => {
    if (!tenant) return;
    const cached = readCachedCatalog(tenant, currentOperatorId || "");
    if (cached) {
      const restored = readRestoredSelection(
        cached.tenantId || tenant,
        cached.viewerOperatorId || currentOperatorId || "",
      );
      setCatalog(cached);
      setSelection((prev) => {
        const next = resolveSelectionFromCatalog(cached, restored, prev, defaultPeriod);
        if (
          prev.mode === next.mode &&
          prev.presetManagerId === next.presetManagerId &&
          prev.operatorId === next.operatorId &&
          prev.includeUnassigned === next.includeUnassigned &&
          prev.hideInactive === next.hideInactive &&
          prev.period === next.period &&
          sameStringSet(prev.sectorIds, next.sectorIds)
        ) {
          return prev;
        }
        return next;
      });
      setLoading(false);
      setInitialized(true);
    } else {
      setInitialized(false);
      setLoading(true);
    }
    void fetchCatalog();
  }, [tenant, currentOperatorId, defaultPeriod, fetchCatalog]);

  // Se setores forem atualizados em tempo real via websocket, revalida silenciosamente sem desmontar a tela
  useEffect(() => {
    if (!tenant || liveSectors.length === 0) return;
    void fetchCatalog();
  }, [tenant, liveSectors.length, fetchCatalog]);

  const updateSelection = useCallback(
    (updater: (prev: GestaoScopeSelection) => GestaoScopeSelection) => {
      setSelection((prev) => {
        const next = updater(prev);
        if (catalog) {
          persistSelection(next, catalog.tenantId, catalog.viewerOperatorId);
        }
        return next;
      });
    },
    [catalog, persistSelection],
  );

  // Operadores em cascata: apenas os pertencentes aos setores selecionados (+ próprio gestor em Minha Gestão / preset)
  const cascadedOperators = useMemo<ScopedOperatorSummary[]>(() => {
    if (!catalog) return [];
    if (selection.mode === "all" || selection.sectorIds.length === 0) {
      return catalog.operators;
    }
    const selectedSet = new Set(selection.sectorIds);
    const allowedOpIds = new Set<string>();
    for (const sec of catalog.sectors) {
      if (selectedSet.has(sec.id)) {
        for (const oid of sec.operatorIds) allowedOpIds.add(oid);
      }
    }
    if (selection.mode === "managed" && catalog.viewerOperatorId) {
      allowedOpIds.add(catalog.viewerOperatorId);
    }
    if (selection.presetManagerId) {
      allowedOpIds.add(selection.presetManagerId);
    }
    return catalog.operators.filter((op) => allowedOpIds.has(op.id));
  }, [catalog, selection.mode, selection.sectorIds, selection.presetManagerId]);

  // Se o operador selecionado saiu do escopo ao trocar setores, limpa automaticamente
  useEffect(() => {
    if (!selection.operatorId || !catalog) return;
    if (!cascadedOperators.some((op) => op.id === selection.operatorId)) {
      updateSelection((prev) => ({ ...prev, operatorId: "" }));
    }
  }, [cascadedOperators, selection.operatorId, catalog, updateSelection]);

  const selectManaged = useCallback(() => {
    if (!catalog || !catalog.isManager || catalog.managedSectorIds.length === 0) return;
    updateSelection((prev) => ({
      ...prev,
      mode: "managed",
      sectorIds: [...catalog.managedSectorIds],
      presetManagerId: catalog.viewerOperatorId,
      operatorId: "",
      includeUnassigned: false,
    }));
  }, [catalog, updateSelection]);

  const selectAll = useCallback(() => {
    if (!catalog || catalog.isLocked) return;
    updateSelection((prev) => ({
      ...prev,
      mode: "all",
      sectorIds: [],
      presetManagerId: null,
      operatorId: "",
      includeUnassigned: true,
    }));
  }, [catalog, updateSelection]);

  const selectManagerPreset = useCallback(
    (preset: GestaoManagerPreset) => {
      if (!catalog) return;
      if (catalog.isLocked && preset.managerId !== catalog.viewerOperatorId) return;
      const isOwnManaged =
        catalog.isManager &&
        preset.managerId === catalog.viewerOperatorId &&
        sameStringSet(preset.sectorIds, catalog.managedSectorIds);
      updateSelection((prev) => ({
        ...prev,
        mode: isOwnManaged ? "managed" : "sectors",
        sectorIds: [...preset.sectorIds],
        presetManagerId: preset.managerId,
        operatorId: "",
        includeUnassigned: false,
      }));
    },
    [catalog, updateSelection],
  );

  const toggleSector = useCallback(
    (sectorId: string) => {
      if (!catalog) return;
      if (catalog.isLocked && !catalog.managedSectorIds.includes(sectorId)) return;
      updateSelection((prev) => {
        const current = prev.mode === "all" ? [] : prev.sectorIds;
        const exists = current.includes(sectorId);
        let nextIds = exists ? current.filter((id) => id !== sectorId) : [...current, sectorId];

        if (nextIds.length === 0) {
          if (catalog.isLocked) {
            nextIds = [...catalog.managedSectorIds];
          } else {
            return {
              ...prev,
              mode: "all",
              sectorIds: [],
              presetManagerId: null,
              operatorId: "",
              includeUnassigned: true,
            };
          }
        }

        const isOwnManaged = catalog.isManager && sameStringSet(nextIds, catalog.managedSectorIds);
        return {
          ...prev,
          mode: isOwnManaged ? "managed" : "sectors",
          sectorIds: nextIds,
          presetManagerId: isOwnManaged ? catalog.viewerOperatorId : null,
          includeUnassigned: catalog.isLocked ? false : prev.includeUnassigned,
        };
      });
    },
    [catalog, updateSelection],
  );

  const selectSingleSector = useCallback(
    (sectorId: string) => {
      if (!catalog) return;
      if (catalog.isLocked && !catalog.managedSectorIds.includes(sectorId)) return;
      const isOwnManaged = catalog.isManager && sameStringSet([sectorId], catalog.managedSectorIds);
      updateSelection((prev) => ({
        ...prev,
        mode: isOwnManaged ? "managed" : "sectors",
        sectorIds: [sectorId],
        presetManagerId: isOwnManaged ? catalog.viewerOperatorId : null,
        operatorId: "",
        includeUnassigned: false,
      }));
    },
    [catalog, updateSelection],
  );

  const setOperatorId = useCallback(
    (operatorId: string) => {
      updateSelection((prev) => ({ ...prev, operatorId }));
    },
    [updateSelection],
  );

  const setIncludeUnassigned = useCallback(
    (val: boolean) => {
      if (catalog?.isLocked) return;
      updateSelection((prev) => ({ ...prev, includeUnassigned: val }));
    },
    [catalog?.isLocked, updateSelection],
  );

  const setHideInactive = useCallback(
    (val: boolean) => {
      updateSelection((prev) => ({ ...prev, hideInactive: val }));
    },
    [updateSelection],
  );

  const setPeriod = useCallback(
    (period: GestaoAnalyticsPeriod) => {
      updateSelection((prev) => ({ ...prev, period }));
    },
    [updateSelection],
  );

  // Query string padronizada para TODAS as APIs /api/gestao/*
  const queryParams = useMemo(() => {
    const params = new URLSearchParams();
    params.set("scope", selection.mode);
    if (selection.sectorIds.length > 0 && selection.mode !== "all") {
      params.set("sectorIds", selection.sectorIds.join(","));
    }
    if (selection.presetManagerId && selection.mode !== "all") {
      params.set("presetManagerId", selection.presetManagerId);
    }
    if (selection.operatorId) {
      params.set("operatorId", selection.operatorId);
    }
    if (selection.mode !== "all") {
      params.set("includeUnassigned", selection.includeUnassigned ? "1" : "0");
    }
    return params;
  }, [
    selection.mode,
    selection.sectorIds,
    selection.presetManagerId,
    selection.operatorId,
    selection.includeUnassigned,
  ]);

  const queryString = useMemo(() => queryParams.toString(), [queryParams]);

  const scopeKey = useMemo(
    () => (selection.mode === "all" ? "all" : buildGestaoScopeKey(selection.sectorIds)),
    [selection.mode, selection.sectorIds],
  );

  const scopeLabel = useMemo(() => {
    if (!catalog) return "Carregando escopo...";
    if (selection.mode === "all" || selection.sectorIds.length === 0) return "Toda a empresa";
    const secNames = selection.sectorIds
      .map((id) => catalog.sectors.find((s) => s.id === id)?.name)
      .filter((n): n is string => Boolean(n));
    const joined =
      secNames.length <= 2
        ? secNames.join(", ")
        : `${secNames.slice(0, 2).join(", ")} +${secNames.length - 2}`;
    if (selection.mode === "managed") return `Minha Gestão (${joined})`;
    if (selection.presetManagerId) {
      const preset = catalog.managerPresets.find((p) => p.managerId === selection.presetManagerId);
      if (preset) return `Gestão ${preset.managerFirstName} (${joined})`;
    }
    return joined || "Setores selecionados";
  }, [catalog, selection.mode, selection.sectorIds, selection.presetManagerId]);

  const activeReportProfile = useMemo<ScopeReportProfile>(
    () => resolveClientScopeReportProfile(catalog, selection),
    [catalog, selection],
  );

  const activeLinkedPipelineNames = useMemo<string[]>(() => {
    if (!catalog || selection.mode === "all" || selection.sectorIds.length === 0) return [];
    const selectedSet = new Set(selection.sectorIds);
    const names = new Set<string>();
    for (const sec of catalog.sectors) {
      if (!selectedSet.has(sec.id)) continue;
      if (Array.isArray(sec.pipelineNames)) {
        for (const n of sec.pipelineNames) {
          if (n && n.trim()) names.add(n.trim());
        }
      }
    }
    return Array.from(names);
  }, [catalog, selection.mode, selection.sectorIds]);

  return {
    loading,
    initialized,
    catalog,
    selection,
    cascadedOperators,
    queryParams,
    queryString,
    scopeKey,
    scopeLabel,
    activeReportProfile,
    activeLinkedPipelineNames,
    refreshCatalog: fetchCatalog,
    selectManaged,
    selectAll,
    selectManagerPreset,
    toggleSector,
    selectSingleSector,
    setOperatorId,
    setIncludeUnassigned,
    setHideInactive,
    setPeriod,
  };
}

export type UseGestaoScopeReturn = ReturnType<typeof useGestaoScope>;
