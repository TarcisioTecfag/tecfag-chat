import { useCallback, useEffect, useMemo, useState } from "react";
import { useChat } from "@/hooks/useChatState";

export type GestaoScopeMode = "managed" | "sectors" | "all";

export type GestaoAnalyticsPeriod = "today" | "7d" | "15d" | "30d" | "month" | "90d" | "all";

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
  const [catalog, setCatalog] = useState<GestaoScopeCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);

  const [selection, setSelection] = useState<GestaoScopeSelection>({
    ...DEFAULT_SELECTION,
    period: options?.defaultPeriod ?? "7d",
  });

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

      const validSectorIds = new Set((data.sectors || []).map((s) => s.id));
      const managedIds = (data.managedSectorIds || []).filter((id) => validSectorIds.has(id));
      const managedSet = new Set(managedIds);

      // Tentar restaurar escolha da sessão atual mantendo as travas server-side
      let restored: Partial<GestaoScopeSelection> | null = null;
      if (typeof window !== "undefined") {
        try {
          const raw = window.sessionStorage.getItem(
            storageKey(data.tenantId || tenant, data.viewerOperatorId || currentOperatorId || ""),
          );
          if (raw) restored = JSON.parse(raw);
        } catch {
          // Ignora storage corrompido ou indisponível
        }
      }

      setSelection((prev) => {
        const basePeriod = restored?.period || prev.period || options?.defaultPeriod || "7d";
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

        // Primeiro acesso: se é gestor, entra automaticamente em "Minha Gestão"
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
      });
    } catch (err) {
      console.warn("[useGestaoScope] Falha ao carregar catálogo de escopo:", err);
    } finally {
      setLoading(false);
      setInitialized(true);
    }
  }, [tenant, currentOperatorId, options?.defaultPeriod]);

  useEffect(() => {
    setInitialized(false);
    setLoading(true);
    void fetchCatalog();
  }, [fetchCatalog, liveSectors.length]);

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
