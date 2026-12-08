/**
 * gestao-scope.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Motor central e autoritativo de escopo de gestão (Monitoramento, Estatísticas
 * e Relatórios IA) com isolamento multi-tenant rigoroso.
 *
 * Regras arquiteturais consolidadas:
 *  1. `tenantId` vem EXCLUSIVAMENTE de `session.tenantId`.
 *  2. Modelo híbrido configurável por operador:
 *     - Todo gestor (`sectors.managerIds` inclui `session.operator.id`) entra por
 *       padrão no modo "managed" ("Minha Gestão").
 *     - Se `restrictGestaoToManagedSectors === true`, o backend impõe trava
 *       rígida: nunca permite `scope=all` nem setores fora de `managedSectorIds`,
 *       e oculta fila órfã sem setor.
 *     - Se `restrictGestaoToManagedSectors === false`, o gestor entra focado em
 *       "Minha Gestão", mas pode expandir para outros setores ou "Todos".
 *  3. Em "Minha Gestão" (ou preset de um gestor), os atendimentos/alertas/deals
 *     atribuídos ao próprio gestor entram automaticamente (mesmo quando ele está
 *     cadastrado em `Administradores`).
 *  4. Fila órfã (sem operador e sem setor/carteira/deal) fica oculta por padrão
 *     em visões filtradas por setor, podendo ser incluída via `includeUnassigned=1`
 *     quando o usuário não está travado.
 *  5. Retrocompatibilidade 100% preservada: se um tenant ainda não tem nenhum
 *     gestor configurado nos setores e nenhum filtro explícito foi passado,
 *     expõe `legacyComercialOperatorIds` para endpoints legados (`alerts`,
 *     `overview`, `tasks`) preservando operação sem interrupção.
 */

import { asc, eq } from "drizzle-orm";
import { db } from "../db";
import { crmPipelines, operators, sectors } from "../db/schema";
import { computeOperatorPresenceSnapshot } from "./operator-presence";
import type { AuthSessionContext } from "./auth-session";

export type GestaoScopeMode = "managed" | "sectors" | "all";
export type SectorReportProfile = "comercial" | "pos_venda" | "pecas" | "financeiro" | "geral";
export type ScopeReportProfile = "comercial" | "pos_venda" | "financeiro" | "misto";

export function inferSectorReportProfile(
  sectorName: string,
  explicit?: string | null,
): SectorReportProfile {
  if (
    explicit === "comercial" ||
    explicit === "pos_venda" ||
    explicit === "pecas" ||
    explicit === "financeiro" ||
    explicit === "geral"
  ) {
    return explicit;
  }
  const n = (sectorName || "").toLowerCase();
  if (/(pe[cç]as|reposi[cç][aã]o|insumos?)/.test(n)) {
    return "pecas";
  }
  if (
    /(suporte|p[oó]s[\s-]*venda|assist[eê]ncia|atendimento\s+t[eé]cnico|recep[cç][aã]o|administrativo)/.test(
      n,
    )
  ) {
    return "pos_venda";
  }
  if (/(financeiro|cobran[cç]a|faturamento|contas\s+a)/.test(n)) {
    return "financeiro";
  }
  return "comercial";
}

export function resolveScopeReportProfile(
  sectorsList: Array<{ id: string; name: string; reportProfile?: string | null }>,
  selectedSectorIds: string[],
): ScopeReportProfile {
  const target =
    selectedSectorIds.length > 0 ? sectorsList.filter((s) => selectedSectorIds.includes(s.id)) : [];
  if (target.length === 0) return "comercial";

  let posVendaCount = 0;
  let financeiroCount = 0;
  let comercialCount = 0;

  for (const s of target) {
    const p = inferSectorReportProfile(s.name, s.reportProfile);
    if (p === "pos_venda" || p === "pecas") posVendaCount++;
    else if (p === "financeiro") financeiroCount++;
    else if (p === "comercial") comercialCount++;
  }

  // Maioria estrita prevalece (ex.: Gestão Patrícia com Suporte + Pós-Venda + Administrativo/Peças -> pos_venda)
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

export interface RawScopeSector {
  id: string;
  name: string;
  operatorIds: string[];
  managerIds: string[];
  pipelineIds?: string[];
  reportProfile?: SectorReportProfile | string | null;
}

export interface RawScopeOperator {
  id: string;
  name: string;
  email?: string | null;
  role?: string | null;
  avatar?: string | null;
  status?: string | null;
  groupId?: string | null;
  isOnline?: boolean;
  lastSeenAt?: Date | string | null;
  usageDate?: string | null;
  usageSecondsToday?: number | null;
  restrictGestaoToManagedSectors?: boolean | null;
}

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

export interface ScopedOperatorSummary {
  id: string;
  name: string;
  avatar: string | null;
  status: string;
  isOnline: boolean;
  sectorId: string | null;
  sectorName: string | null;
}

export interface ScopedSectorSummary {
  id: string;
  name: string;
  operatorIds: string[];
  managerIds: string[];
  pipelineIds: string[];
  pipelineNames?: string[];
  reportProfile: SectorReportProfile;
  totalOperators: number;
  onlineOperators: number;
}

export interface ResolvedGestaoScope {
  tenantId: string;
  viewerOperatorId: string;
  viewerOperatorName: string;

  /** Se o operador logado gerencia ao menos 1 setor neste tenant */
  isManager: boolean;
  /** Se o operador logado está travado server-side apenas aos seus setores gerenciados */
  isLocked: boolean;
  /** Modo efetivo após aplicar preferências + travas do servidor */
  mode: GestaoScopeMode;
  /** True quando há recorte por setor(es) ativo (mode !== 'all') */
  isFiltered: boolean;
  /** True quando fila órfã (sem operador/setor/carteira/deal) deve aparecer */
  includeUnassigned: boolean;

  /** Todos os setores gerenciados pelo operador logado */
  managedSectorIds: string[];
  /** Setores efetivamente selecionados (vazio somente quando mode === 'all') */
  selectedSectorIds: string[];
  /** Preset de gestor selecionado (ex: Admin clicando em "Gestão Patrícia") */
  presetManagerId: string | null;
  /** Operador específico filtrado em cascata (dentro do escopo permitido) */
  requestedOperatorId: string | null;

  /** Conjunto de setores ativos no filtro */
  allowedSectorIds: Set<string>;
  /** Operadores pertencentes aos setores selecionados (+ próprio gestor em managed/preset). Null = sem restrição */
  allowedOperatorIds: Set<string> | null;
  /** Conjunto final de operadores após aplicar também `requestedOperatorId`. Null = sem restrição */
  effectiveOperatorIds: Set<string> | null;
  /** Operadores que pertencem a ALGUM setor cadastrado (usado para detectar setor explícito) */
  operatorSectorMap: Map<string, { sectorId: string; sectorName: string }>;

  /** Chave determinística para cache e Relatórios IA (`all` ou `sectors:id1,id2`) */
  scopeKey: string;
  /** Rótulo legível do escopo atual */
  scopeLabel: string;
  /** Perfil analítico predominante dos setores selecionados ('comercial' | 'pos_venda' | 'financeiro' | 'misto') */
  scopeReportProfile: ScopeReportProfile;
  /** Funis CRM vinculados aos setores selecionados (interseção híbrida Funil ∩ Equipe do Setor) */
  linkedPipelineIds: string[];
  linkedPipelineIdSet: Set<string>;
  linkedPipelineNames: string[];

  /** Retrocompatibilidade para tenants sem gestores cadastrados que possuem setor "Comercial" */
  tenantHasAnyManagers: boolean;
  legacyComercialOperatorIds: string[] | null;

  /** Catálogos visíveis ao usuário (já filtrados se isLocked) */
  visibleSectors: ScopedSectorSummary[];
  visibleOperators: ScopedOperatorSummary[];
  managerPresets: GestaoManagerPreset[];
}

export interface ResolveGestaoScopeInput {
  tenantId: string;
  viewerOperatorId: string;
  viewerOperatorName: string;
  viewerRestrictFlag?: boolean;
  sectors: RawScopeSector[];
  operators: RawScopeOperator[];
  pipelines?: Array<{ id: string; name: string }>;
  searchParams?: URLSearchParams | Record<string, string | null | undefined> | null;
  /** Quando true, respeita fallback legado de setor "Comercial" caso o tenant não tenha gestores configurados e não haja filtro explícito */
  allowLegacyComercialFallback?: boolean;
}

function getParam(
  params: URLSearchParams | Record<string, string | null | undefined> | null | undefined,
  key: string,
): string | null {
  if (!params) return null;
  if (params instanceof URLSearchParams) {
    return params.get(key);
  }
  const val = params[key];
  return typeof val === "string" ? val : null;
}

function sameStringSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((x) => setB.has(x));
}

export function buildScopeKey(selectedSectorIds: string[]): string {
  const uniqueSorted = Array.from(
    new Set(selectedSectorIds.filter((s) => typeof s === "string" && s.trim().length > 0)),
  ).sort();
  if (uniqueSorted.length === 0) return "all";
  return `sectors:${uniqueSorted.join(",")}`;
}

export function buildScopeLabel(
  sectorList: Array<{ id: string; name: string }>,
  selectedSectorIds: string[],
  managerName?: string | null,
): string {
  const uniqueIds = Array.from(new Set(selectedSectorIds.filter(Boolean)));
  if (uniqueIds.length === 0) return "Toda a empresa";
  const byId = new Map(sectorList.map((s) => [s.id, s.name]));
  const names = uniqueIds.map((id) => byId.get(id)).filter((n): n is string => Boolean(n));
  if (names.length === 0) return "Setores selecionados";
  const sectorsSummary =
    names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
  if (managerName) {
    const first = managerName.trim().split(/\s+/)[0] || managerName;
    return `Gestão ${first} (${sectorsSummary})`;
  }
  return sectorsSummary;
}

/**
 * Núcleo puro de resolução de escopo (100% testável sem banco de dados).
 */
export function resolveGestaoScopeFromData(input: ResolveGestaoScopeInput): ResolvedGestaoScope {
  const {
    tenantId,
    viewerOperatorId,
    viewerOperatorName,
    searchParams,
    allowLegacyComercialFallback = false,
  } = input;

  const validOpMap = new Map(input.operators.map((op) => [op.id, op]));
  const validPipelineMap = Array.isArray(input.pipelines)
    ? new Map(input.pipelines.map((p) => [p.id, p.name]))
    : null;

  const cleanSectors: Array<RawScopeSector & { pipelineIds: string[] }> = input.sectors
    .map((sec) => ({
      id: sec.id,
      name: sec.name,
      operatorIds: Array.from(
        new Set(
          (Array.isArray(sec.operatorIds) ? sec.operatorIds : []).filter((id) =>
            validOpMap.has(id),
          ),
        ),
      ),
      managerIds: Array.from(
        new Set(
          (Array.isArray(sec.managerIds) ? sec.managerIds : []).filter((id) => validOpMap.has(id)),
        ),
      ),
      pipelineIds: Array.from(
        new Set(
          (Array.isArray(sec.pipelineIds) ? sec.pipelineIds : []).filter(
            (id): id is string =>
              typeof id === "string" &&
              id.trim().length > 0 &&
              (!validPipelineMap || validPipelineMap.has(id)),
          ),
        ),
      ),
      reportProfile: inferSectorReportProfile(sec.name, sec.reportProfile),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

  const validSectorMap = new Map(cleanSectors.map((s) => [s.id, s]));
  const operatorSectorMap = new Map<string, { sectorId: string; sectorName: string }>();
  for (const sec of cleanSectors) {
    for (const opId of sec.operatorIds) {
      if (!operatorSectorMap.has(opId)) {
        operatorSectorMap.set(opId, { sectorId: sec.id, sectorName: sec.name });
      }
    }
  }

  const tenantHasAnyManagers = cleanSectors.some((s) => s.managerIds.length > 0);

  // Setores gerenciados pelo usuário logado
  const managedSectorIds = cleanSectors
    .filter((s) => s.managerIds.includes(viewerOperatorId))
    .map((s) => s.id);
  const managedSectorSet = new Set(managedSectorIds);
  const isManager = managedSectorIds.length > 0;

  const viewerOpRow = validOpMap.get(viewerOperatorId);
  const restrictFlag =
    typeof input.viewerRestrictFlag === "boolean"
      ? input.viewerRestrictFlag
      : Boolean(viewerOpRow?.restrictGestaoToManagedSectors);
  const isLocked = isManager && restrictFlag;

  // Ler parâmetros de query (suporta sectorIds=a,b e legado sectorId=a)
  const rawScope = (getParam(searchParams, "scope") || "").trim().toLowerCase();
  const rawSectorIdsParam = (getParam(searchParams, "sectorIds") || "").trim();
  const rawLegacySectorId = (getParam(searchParams, "sectorId") || "").trim();
  const rawPresetManagerId = (getParam(searchParams, "presetManagerId") || "").trim();
  const rawOperatorId = (
    getParam(searchParams, "operatorId") ||
    getParam(searchParams, "opId") ||
    ""
  ).trim();
  const rawIncludeUnassigned = (getParam(searchParams, "includeUnassigned") || "")
    .trim()
    .toLowerCase();

  const parsedRequestedSectorIds: string[] = [];
  if (rawSectorIdsParam) {
    for (const part of rawSectorIdsParam.split(",")) {
      const id = part.trim();
      if (id && validSectorMap.has(id) && !parsedRequestedSectorIds.includes(id)) {
        parsedRequestedSectorIds.push(id);
      }
    }
  } else if (
    rawLegacySectorId &&
    rawLegacySectorId !== "all" &&
    !rawLegacySectorId.startsWith("division:") &&
    validSectorMap.has(rawLegacySectorId)
  ) {
    parsedRequestedSectorIds.push(rawLegacySectorId);
  }

  let mode: GestaoScopeMode = "all";
  let selectedSectorIds: string[] = [];
  let presetManagerId: string | null = null;
  let includeSelfOperator = false;

  if (isLocked) {
    // Trava autoritativa server-side: somente setores gerenciados pelo operador logado
    const intersected = parsedRequestedSectorIds.filter((id) => managedSectorSet.has(id));
    selectedSectorIds = intersected.length > 0 ? intersected : [...managedSectorIds];
    mode = sameStringSet(selectedSectorIds, managedSectorIds) ? "managed" : "sectors";
    includeSelfOperator = true;
    presetManagerId = mode === "managed" ? viewerOperatorId : null;
  } else if (rawScope === "all" && parsedRequestedSectorIds.length === 0) {
    mode = "all";
    selectedSectorIds = [];
  } else if (rawPresetManagerId && validOpMap.has(rawPresetManagerId)) {
    const presetSectors = cleanSectors
      .filter((s) => s.managerIds.includes(rawPresetManagerId))
      .map((s) => s.id);
    if (presetSectors.length > 0) {
      selectedSectorIds =
        parsedRequestedSectorIds.length > 0 ? parsedRequestedSectorIds : presetSectors;
      presetManagerId = rawPresetManagerId;
      mode =
        rawPresetManagerId === viewerOperatorId &&
        sameStringSet(selectedSectorIds, managedSectorIds)
          ? "managed"
          : "sectors";
      includeSelfOperator = rawPresetManagerId === viewerOperatorId;
    } else if (parsedRequestedSectorIds.length > 0) {
      selectedSectorIds = parsedRequestedSectorIds;
      mode = "sectors";
    }
  } else if (parsedRequestedSectorIds.length > 0) {
    selectedSectorIds = parsedRequestedSectorIds;
    if (isManager && sameStringSet(selectedSectorIds, managedSectorIds)) {
      mode = "managed";
      includeSelfOperator = true;
      presetManagerId = viewerOperatorId;
    } else {
      mode = "sectors";
    }
  } else if (rawScope === "managed" && isManager) {
    mode = "managed";
    selectedSectorIds = [...managedSectorIds];
    includeSelfOperator = true;
    presetManagerId = viewerOperatorId;
  } else if (!rawScope && isManager) {
    // Auto-default: gestor entra automaticamente filtrado em "Minha Gestão"
    mode = "managed";
    selectedSectorIds = [...managedSectorIds];
    includeSelfOperator = true;
    presetManagerId = viewerOperatorId;
  } else {
    mode = "all";
    selectedSectorIds = [];
  }

  const isFiltered = mode !== "all" && selectedSectorIds.length > 0;
  const allowedSectorIds = new Set(selectedSectorIds);

  // Include unassigned (fila órfã):
  // - Em modo "all": sempre true
  // - Quando isLocked: sempre false (não vaza fila de outros departamentos)
  // - Quando filtrado e desbloqueado: false por padrão, true só se explicitamente pedido
  const includeUnassigned = !isFiltered
    ? true
    : isLocked
      ? false
      : rawIncludeUnassigned === "1" || rawIncludeUnassigned === "true";

  // Retrocompatibilidade para tenants sem gestores cadastrados que possuem setor "Comercial" (ex: Valem)
  let legacyComercialOperatorIds: string[] | null = null;
  if (allowLegacyComercialFallback && !isFiltered && rawScope !== "all" && !tenantHasAnyManagers) {
    const comercialSectors = cleanSectors.filter((s) => s.name.toLowerCase().includes("comercial"));
    if (comercialSectors.length > 0) {
      legacyComercialOperatorIds = Array.from(
        new Set(comercialSectors.flatMap((s) => s.operatorIds)),
      );
    }
  }

  // Montar conjunto de operadores permitidos pelo recorte de setores
  let allowedOperatorIds: Set<string> | null = null;
  if (isFiltered) {
    allowedOperatorIds = new Set<string>();
    for (const secId of selectedSectorIds) {
      const sec = validSectorMap.get(secId);
      if (!sec) continue;
      for (const opId of sec.operatorIds) {
        allowedOperatorIds.add(opId);
      }
    }
    // Decisão 7: em "Minha Gestão", incluir automaticamente o próprio gestor
    if (includeSelfOperator) {
      allowedOperatorIds.add(viewerOperatorId);
    }
    // Se Admin selecionou o preset de um gestor específico, incluir também o próprio gestor daquele preset
    if (presetManagerId && validOpMap.has(presetManagerId)) {
      const managesSelected = selectedSectorIds.some((secId) =>
        validSectorMap.get(secId)?.managerIds.includes(presetManagerId!),
      );
      if (managesSelected) {
        allowedOperatorIds.add(presetManagerId);
      }
    }
  } else if (legacyComercialOperatorIds !== null) {
    allowedOperatorIds = new Set(legacyComercialOperatorIds);
  }

  // Validar operador específico solicitado (filtro em cascata)
  let requestedOperatorId: string | null = null;
  if (rawOperatorId && rawOperatorId !== "all" && validOpMap.has(rawOperatorId)) {
    if (allowedOperatorIds === null || allowedOperatorIds.has(rawOperatorId)) {
      requestedOperatorId = rawOperatorId;
    }
  }

  const effectiveOperatorIds: Set<string> | null = requestedOperatorId
    ? new Set([requestedOperatorId])
    : allowedOperatorIds;

  // Catálogo de presets de gestão (derivado automaticamente de sectors.managerIds)
  const sectorsByManager = new Map<string, RawScopeSector[]>();
  for (const sec of cleanSectors) {
    for (const mgrId of sec.managerIds) {
      const list = sectorsByManager.get(mgrId) ?? [];
      list.push(sec);
      sectorsByManager.set(mgrId, list);
    }
  }

  const allManagerPresets: GestaoManagerPreset[] = [];
  for (const [mgrId, mgrSectors] of sectorsByManager.entries()) {
    const mgrOp = validOpMap.get(mgrId);
    if (!mgrOp) continue;
    const presetOpIds = new Set<string>(mgrSectors.flatMap((s) => s.operatorIds));
    presetOpIds.add(mgrId);
    let onlineCount = 0;
    for (const oid of presetOpIds) {
      if (validOpMap.get(oid)?.isOnline) onlineCount++;
    }
    const secIds = mgrSectors.map((s) => s.id);
    allManagerPresets.push({
      managerId: mgrId,
      managerName: mgrOp.name,
      managerFirstName: mgrOp.name.trim().split(/\s+/)[0] || mgrOp.name,
      managerAvatar: mgrOp.avatar ?? null,
      sectorIds: secIds,
      sectorNames: mgrSectors.map((s) => s.name),
      operatorCount: presetOpIds.size,
      onlineCount,
      scopeKey: buildScopeKey(secIds),
    });
  }
  allManagerPresets.sort((a, b) => {
    if (a.managerId === viewerOperatorId) return -1;
    if (b.managerId === viewerOperatorId) return 1;
    return a.managerName.localeCompare(b.managerName, "pt-BR");
  });

  const managerPresets = isLocked
    ? allManagerPresets.filter((p) => p.managerId === viewerOperatorId)
    : allManagerPresets;

  // Setores e operadores visíveis nos seletores de UI
  const visibleSectorRows = isLocked
    ? cleanSectors.filter((s) => managedSectorSet.has(s.id))
    : cleanSectors;

  const visibleSectors: ScopedSectorSummary[] = visibleSectorRows.map((s) => ({
    id: s.id,
    name: s.name,
    operatorIds: s.operatorIds,
    managerIds: s.managerIds,
    pipelineIds: s.pipelineIds,
    pipelineNames: validPipelineMap
      ? s.pipelineIds.map((pid) => validPipelineMap.get(pid)).filter((n): n is string => Boolean(n))
      : undefined,
    reportProfile: inferSectorReportProfile(s.name, s.reportProfile),
    totalOperators: s.operatorIds.length,
    onlineOperators: s.operatorIds.filter((id) => validOpMap.get(id)?.isOnline).length,
  }));

  const lockedAllowedOps = isLocked
    ? new Set<string>([viewerOperatorId, ...visibleSectorRows.flatMap((s) => s.operatorIds)])
    : null;

  const visibleOperators: ScopedOperatorSummary[] = input.operators
    .filter((op) => !lockedAllowedOps || lockedAllowedOps.has(op.id))
    .map((op) => {
      const secInfo = operatorSectorMap.get(op.id) ?? null;
      return {
        id: op.id,
        name: op.name,
        avatar: op.avatar ?? null,
        status: op.status || "disponivel",
        isOnline: Boolean(op.isOnline),
        sectorId: secInfo?.sectorId ?? null,
        sectorName: secInfo?.sectorName ?? null,
      };
    })
    .sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      return a.name.localeCompare(b.name, "pt-BR");
    });

  const presetMgrName = presetManagerId ? (validOpMap.get(presetManagerId)?.name ?? null) : null;
  const scopeKey = buildScopeKey(selectedSectorIds);
  const scopeLabel = buildScopeLabel(cleanSectors, selectedSectorIds, presetMgrName);
  const scopeReportProfile = resolveScopeReportProfile(cleanSectors, selectedSectorIds);

  const linkedPipelineIdSet = new Set<string>();
  if (isFiltered) {
    for (const secId of selectedSectorIds) {
      const sec = validSectorMap.get(secId);
      if (!sec) continue;
      for (const pid of sec.pipelineIds) {
        linkedPipelineIdSet.add(pid);
      }
    }
  }
  const linkedPipelineIds = Array.from(linkedPipelineIdSet).sort();
  const linkedPipelineNames = validPipelineMap
    ? linkedPipelineIds
        .map((pid) => validPipelineMap.get(pid))
        .filter((n): n is string => Boolean(n))
    : [];

  return {
    tenantId,
    viewerOperatorId,
    viewerOperatorName,
    isManager,
    isLocked,
    mode,
    isFiltered,
    includeUnassigned,
    managedSectorIds,
    selectedSectorIds,
    presetManagerId,
    requestedOperatorId,
    allowedSectorIds,
    allowedOperatorIds,
    effectiveOperatorIds,
    operatorSectorMap,
    scopeKey,
    scopeLabel,
    scopeReportProfile,
    linkedPipelineIds,
    linkedPipelineIdSet,
    linkedPipelineNames,
    tenantHasAnyManagers,
    legacyComercialOperatorIds,
    visibleSectors,
    visibleOperators,
    managerPresets,
  };
}

/**
 * Resolve o escopo completo de gestão diretamente do PostgreSQL usando a sessão autenticada.
 */
export async function resolveGestaoScope(
  session: AuthSessionContext,
  searchParams?: URLSearchParams | null,
  options?: { allowLegacyComercialFallback?: boolean },
): Promise<ResolvedGestaoScope> {
  const tenantId = session.tenantId;
  const [sectorRows, operatorRows, pipelineRows] = await Promise.all([
    db
      .select({
        id: sectors.id,
        name: sectors.name,
        operatorIds: sectors.operatorIds,
        managerIds: sectors.managerIds,
        pipelineIds: sectors.pipelineIds,
        reportProfile: sectors.reportProfile,
      })
      .from(sectors)
      .where(eq(sectors.tenantId, tenantId))
      .orderBy(asc(sectors.name)),
    db
      .select({
        id: operators.id,
        name: operators.name,
        email: operators.email,
        role: operators.role,
        avatar: operators.avatar,
        status: operators.status,
        groupId: operators.groupId,
        isOnline: operators.isOnline,
        lastSeenAt: operators.lastSeenAt,
        usageDate: operators.usageDate,
        usageSecondsToday: operators.usageSecondsToday,
        restrictGestaoToManagedSectors: operators.restrictGestaoToManagedSectors,
      })
      .from(operators)
      .where(eq(operators.tenantId, tenantId)),
    db
      .select({
        id: crmPipelines.id,
        name: crmPipelines.name,
      })
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId))
      .orderBy(asc(crmPipelines.orderIndex)),
  ]);

  const enrichedOperators: RawScopeOperator[] = operatorRows.map((op) => {
    const presence = computeOperatorPresenceSnapshot(op, tenantId, session.operator.id);
    return {
      ...op,
      isOnline: presence.isOnline,
      lastSeenAt: presence.lastSeenAt,
    };
  });

  return resolveGestaoScopeFromData({
    tenantId,
    viewerOperatorId: session.operator.id,
    viewerOperatorName: session.operator.name,
    sectors: sectorRows.map((s) => ({
      id: s.id,
      name: s.name,
      operatorIds: Array.isArray(s.operatorIds) ? s.operatorIds : [],
      managerIds: Array.isArray(s.managerIds) ? s.managerIds : [],
      pipelineIds: Array.isArray(s.pipelineIds) ? s.pipelineIds : [],
      reportProfile: inferSectorReportProfile(s.name, s.reportProfile),
    })),
    operators: enrichedOperators,
    pipelines: pipelineRows,
    searchParams,
    allowLegacyComercialFallback: options?.allowLegacyComercialFallback,
  });
}

/**
 * Avalia se uma conversa pertence ao escopo de gestão resolvido.
 */
export function matchesScopedConversation(
  scope: ResolvedGestaoScope,
  conv: {
    operatorId?: string | null;
    sectorId?: string | null;
    queueState?: string | null;
    walletOperatorId?: string | null;
    dealOperatorId?: string | null;
  },
): boolean {
  const opId = conv.operatorId || null;
  const secId = conv.sectorId || null;

  // Filtro de operador específico em cascata
  if (scope.requestedOperatorId) {
    if (opId) return opId === scope.requestedOperatorId;
    if (conv.dealOperatorId === scope.requestedOperatorId) return true;
    if (conv.walletOperatorId === scope.requestedOperatorId) return true;
    return false;
  }

  // Sem filtro por setor ativo
  if (!scope.isFiltered) {
    // Retrocompatibilidade legada (ex: setor Comercial em tenant sem gestores)
    if (scope.legacyComercialOperatorIds !== null) {
      if (!opId && conv.queueState === "fila") return true;
      if (opId) return scope.allowedOperatorIds?.has(opId) ?? true;
      return true;
    }
    return true;
  }

  const allowedOps = scope.allowedOperatorIds ?? new Set<string>();

  // 1. Conversa com operador atribuído
  if (opId) {
    if (allowedOps.has(opId)) return true;
    // Se o operador pertence a outro setor conhecido, respeita o setor do operador (evita vazamento de sectorId antigo pós-transferência)
    if (scope.operatorSectorMap.has(opId)) return false;
    // Se operador não tem setor cadastrado, cai para sectorId explícito da conversa
    return Boolean(secId && scope.allowedSectorIds.has(secId));
  }

  // 2. Conversa na fila/automação SEM operador atribuído
  if (secId) {
    return scope.allowedSectorIds.has(secId);
  }
  if (conv.dealOperatorId && allowedOps.has(conv.dealOperatorId)) {
    return true;
  }
  if (conv.walletOperatorId && allowedOps.has(conv.walletOperatorId)) {
    return true;
  }

  // 3. Conversa totalmente órfã (sem operador, sem setor, sem deal/carteira no escopo)
  return scope.includeUnassigned;
}

/**
 * Avalia se um operador pertence ao escopo efetivo (setores + eventual operador selecionado).
 */
export function matchesScopedOperator(
  scope: ResolvedGestaoScope,
  operatorId: string | null | undefined,
): boolean {
  if (scope.effectiveOperatorIds === null) return true;
  if (!operatorId) return scope.includeUnassigned && !scope.requestedOperatorId;
  return scope.effectiveOperatorIds.has(operatorId);
}

/**
 * Avalia se um deal ou tarefa pertence ao escopo efetivo (suporta funis compartilhados como FUNIL CWR).
 */
export function matchesScopedDealOrTask(
  scope: ResolvedGestaoScope,
  entity: {
    operatorId?: string | null;
    assignedOperatorId?: string | null;
    assignedOperatorIds?: string[] | null;
    creatorOperatorId?: string | null;
    sectorId?: string | null;
    pipelineId?: string | null;
  },
): boolean {
  if (scope.effectiveOperatorIds === null && !scope.isFiltered) return true;

  // Modelo híbrido: quando o(s) setor(es) possuem funil(is) CRM vinculado(s) e o registro possui pipelineId,
  // exige interseção (card precisa pertencer ao funil vinculado E à equipe do setor).
  if (
    entity.pipelineId &&
    scope.isFiltered &&
    scope.linkedPipelineIdSet.size > 0 &&
    !scope.linkedPipelineIdSet.has(entity.pipelineId)
  ) {
    return false;
  }

  const candidateOpIds: string[] = [];
  if (Array.isArray(entity.assignedOperatorIds)) {
    for (const id of entity.assignedOperatorIds) {
      if (id) candidateOpIds.push(id);
    }
  }
  if (entity.assignedOperatorId) candidateOpIds.push(entity.assignedOperatorId);
  if (entity.operatorId) candidateOpIds.push(entity.operatorId);
  if (candidateOpIds.length === 0 && entity.creatorOperatorId) {
    candidateOpIds.push(entity.creatorOperatorId);
  }

  if (candidateOpIds.length > 0) {
    if (!scope.effectiveOperatorIds) return true;
    return candidateOpIds.some((id) => scope.effectiveOperatorIds!.has(id));
  }

  if (entity.sectorId && scope.isFiltered && !scope.requestedOperatorId) {
    return scope.allowedSectorIds.has(entity.sectorId);
  }

  return scope.includeUnassigned && !scope.requestedOperatorId;
}

/**
 * Retorna os conjuntos únicos de gestão configurados no tenant (para compilação no cron de Relatórios IA).
 */
export async function getUniqueManagementScopesForTenant(tenantId: string): Promise<
  Array<{
    scopeKey: string;
    scopeLabel: string;
    sectorIds: string[];
    operatorIds: string[];
    managerIds: string[];
    pipelineIds: string[];
    reportProfile: ScopeReportProfile;
  }>
> {
  const [sectorRows, opRows] = await Promise.all([
    db
      .select({
        id: sectors.id,
        name: sectors.name,
        operatorIds: sectors.operatorIds,
        managerIds: sectors.managerIds,
        pipelineIds: sectors.pipelineIds,
        reportProfile: sectors.reportProfile,
      })
      .from(sectors)
      .where(eq(sectors.tenantId, tenantId))
      .orderBy(asc(sectors.name)),
    db
      .select({ id: operators.id, name: operators.name })
      .from(operators)
      .where(eq(operators.tenantId, tenantId)),
  ]);

  const opNameMap = new Map(opRows.map((o) => [o.id, o.name]));
  const sectorsByManager = new Map<string, typeof sectorRows>();

  for (const sec of sectorRows) {
    const mgrs = Array.isArray(sec.managerIds) ? sec.managerIds : [];
    for (const mgrId of mgrs) {
      if (!opNameMap.has(mgrId)) continue;
      const list = sectorsByManager.get(mgrId) ?? [];
      list.push(sec);
      sectorsByManager.set(mgrId, list);
    }
  }

  const dedupedByKey = new Map<
    string,
    {
      scopeKey: string;
      scopeLabel: string;
      sectorIds: string[];
      operatorIds: Set<string>;
      managerIds: Set<string>;
      pipelineIds: Set<string>;
    }
  >();

  for (const [mgrId, mgrSectors] of sectorsByManager.entries()) {
    const secIds = mgrSectors.map((s) => s.id).sort();
    const scopeKey = buildScopeKey(secIds);
    const existing = dedupedByKey.get(scopeKey);
    const opIds = mgrSectors.flatMap((s) => (Array.isArray(s.operatorIds) ? s.operatorIds : []));
    const pipeIds = mgrSectors.flatMap((s) => (Array.isArray(s.pipelineIds) ? s.pipelineIds : []));
    if (existing) {
      existing.managerIds.add(mgrId);
      existing.operatorIds.add(mgrId);
      for (const oid of opIds) existing.operatorIds.add(oid);
      for (const pid of pipeIds) existing.pipelineIds.add(pid);
    } else {
      const opSet = new Set<string>([...opIds, mgrId]);
      dedupedByKey.set(scopeKey, {
        scopeKey,
        scopeLabel: buildScopeLabel(sectorRows, secIds, opNameMap.get(mgrId) ?? null),
        sectorIds: secIds,
        operatorIds: opSet,
        managerIds: new Set([mgrId]),
        pipelineIds: new Set<string>(pipeIds),
      });
    }
  }

  return Array.from(dedupedByKey.values()).map((entry) => ({
    scopeKey: entry.scopeKey,
    scopeLabel: entry.scopeLabel,
    sectorIds: entry.sectorIds,
    operatorIds: Array.from(entry.operatorIds),
    managerIds: Array.from(entry.managerIds),
    pipelineIds: Array.from(entry.pipelineIds).sort(),
    reportProfile: resolveScopeReportProfile(sectorRows, entry.sectorIds),
  }));
}

export function serializeGestaoScopeMeta(scope: ResolvedGestaoScope) {
  return {
    mode: scope.mode,
    isManager: scope.isManager,
    isLocked: scope.isLocked,
    isFiltered: scope.isFiltered,
    includeUnassigned: scope.includeUnassigned,
    managedSectorIds: scope.managedSectorIds,
    selectedSectorIds: scope.selectedSectorIds,
    presetManagerId: scope.presetManagerId,
    requestedOperatorId: scope.requestedOperatorId,
    scopeKey: scope.scopeKey,
    scopeLabel: scope.scopeLabel,
    scopeReportProfile: scope.scopeReportProfile,
    linkedPipelineIds: scope.linkedPipelineIds,
    linkedPipelineNames: scope.linkedPipelineNames,
  };
}

/**
 * Resolve o setor e perfil de auditoria/NPS IA para uma conversa/operador dentro do tenant.
 * Nunca mistura tenants e preserva fallback "comercial" para retrocompatibilidade.
 */
export async function resolveConversationAuditProfile(
  tenantId: string,
  operatorId: string | null,
  conversationSectorId: string | null,
): Promise<{
  sectorId: string | null;
  sectorName: string | null;
  auditProfile: SectorReportProfile;
}> {
  const sectorRows = await db
    .select({
      id: sectors.id,
      name: sectors.name,
      operatorIds: sectors.operatorIds,
      reportProfile: sectors.reportProfile,
    })
    .from(sectors)
    .where(eq(sectors.tenantId, tenantId));

  if (conversationSectorId) {
    const byConv = sectorRows.find((s) => s.id === conversationSectorId);
    if (byConv) {
      return {
        sectorId: byConv.id,
        sectorName: byConv.name,
        auditProfile: inferSectorReportProfile(byConv.name, byConv.reportProfile),
      };
    }
  }

  if (operatorId) {
    const byOp = sectorRows.find(
      (s) => Array.isArray(s.operatorIds) && s.operatorIds.includes(operatorId),
    );
    if (byOp) {
      return {
        sectorId: byOp.id,
        sectorName: byOp.name,
        auditProfile: inferSectorReportProfile(byOp.name, byOp.reportProfile),
      };
    }
  }

  return { sectorId: null, sectorName: null, auditProfile: "comercial" };
}
