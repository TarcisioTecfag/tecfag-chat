import { and, desc, eq, ne } from "drizzle-orm";
import { db } from "../../db";
import {
  agentConfigs,
  crmDeals,
  crmPipelines,
  crmStages,
  marketingDealClassificationState,
  operators,
  sectors,
} from "../../db/schema";
import {
  isCommercialClassificationPipeline,
  normalizeCwrLineLabel,
  readDealCwrClassification,
  resolveCwrCustomFieldRefs,
  type CwrMachineLineLabel,
} from "../marketing/cwr-custom-fields";
import { normalizeTriageText } from "../triage/industrial-policy";
import { resolveReportPublicOrigin } from "./rodizio-transfers-report-service";

// ═══════════════════════════════════════════════════════════════════════════
// 🧹 N6 (Fila de Saneamento de Carteiras) + N1 (Cobertura de Classificação)
// 100% SOMENTE LEITURA (respeita decisão Item 23: sem mover cards automaticamente)
// 100% MULTI-TENANT (sempre filtrado por tenantId)
// ═══════════════════════════════════════════════════════════════════════════

export type CanonicalWalletSector =
  "MAQUINAS" | "PERSONNALITE" | "PECAS" | "POS_VENDA" | "SUPORTE" | "FINANCEIRO" | "SDR" | "OUTROS";

export const CANONICAL_WALLET_SECTOR_LABELS: Record<CanonicalWalletSector, string> = {
  MAQUINAS: "Máquinas (Semi)",
  PERSONNALITE: "Personnalité",
  PECAS: "Peças",
  POS_VENDA: "Pós-Venda",
  SUPORTE: "Suporte Técnico",
  FINANCEIRO: "Financeiro",
  SDR: "Pré-Vendas / SDR",
  OUTROS: "Outros",
};

export function normalizeCanonicalWalletSector(
  raw: string | null | undefined,
): CanonicalWalletSector | null {
  if (!raw) return null;
  const n = normalizeTriageText(String(raw));
  if (!n) return null;
  if (n.includes("personnalit") || n.includes("personalit")) return "PERSONNALITE";
  if (n.includes("peca")) return "PECAS";
  if (n.includes("pos venda") || n.includes("pos-venda") || n.includes("posvenda")) {
    return "POS_VENDA";
  }
  if (
    n.includes("suporte") ||
    n.includes("assistencia") ||
    n === "3 at" ||
    n.includes("atendimento tecnico")
  ) {
    return "SUPORTE";
  }
  if (n.includes("financeiro") || n.includes("cobranca") || n.includes("boleto")) {
    return "FINANCEIRO";
  }
  if (
    n === "sdr" ||
    n.includes("pre venda") ||
    n.includes("prevenda") ||
    n.includes("analise e revisao") ||
    n.includes("revisao humana") ||
    n.includes("triagem")
  ) {
    return "SDR";
  }
  if (n.includes("maquina") || n === "semi" || n.includes("semi industrial")) {
    return "MAQUINAS";
  }
  return null;
}

export function isTrashOrArchivePipelineName(name: string | null | undefined): boolean {
  const n = normalizeTriageText(name || "");
  if (!n) return false;
  return n.includes("lixeira") || n.includes("trash") || n.includes("descarte");
}

export interface OperatorSectorSource {
  id: string;
  name: string;
  operatorIds: string[];
}

export interface FlowOperatorSectorSource {
  id: string;
  area?: string | null;
  funnels?: string[] | null;
}

/**
 * Resolve o(s) setor(es) canônico(s) da carteira de um operador a partir de
 * `sectors.operatorIds` e das configurações do rodízio (`flowOperators`).
 */
export function resolveOperatorWalletSectors(
  operatorId: string,
  tenantSectors: ReadonlyArray<OperatorSectorSource>,
  flowOperators: ReadonlyArray<FlowOperatorSectorSource> = [],
): CanonicalWalletSector[] {
  const found = new Set<CanonicalWalletSector>();

  for (const sec of tenantSectors) {
    if (!Array.isArray(sec.operatorIds) || !sec.operatorIds.includes(operatorId)) continue;
    const cat = normalizeCanonicalWalletSector(sec.name);
    if (cat) found.add(cat);
  }

  const flowOp = flowOperators.find((f) => f.id === operatorId);
  if (flowOp) {
    if (flowOp.area) {
      const areaNorm = normalizeTriageText(flowOp.area);
      if (areaNorm === "personnalite" || areaNorm === "personalite") found.add("PERSONNALITE");
      else if (areaNorm === "maquinas" || areaNorm === "comercial") found.add("MAQUINAS");
      else if (areaNorm === "pecas") found.add("PECAS");
      else if (areaNorm === "suporte" || areaNorm === "assistencia") found.add("SUPORTE");
      else if (areaNorm === "pos venda" || areaNorm === "pos_venda") found.add("POS_VENDA");
      else if (areaNorm === "financeiro") found.add("FINANCEIRO");
      else if (areaNorm === "sdr") found.add("SDR");
    }
    for (const fn of Array.isArray(flowOp.funnels) ? flowOp.funnels : []) {
      const cat = normalizeCanonicalWalletSector(fn);
      if (cat) found.add(cat);
    }
  }

  return Array.from(found);
}

export interface DealWalletCoherenceInput {
  operatorWalletSectors: ReadonlyArray<CanonicalWalletSector>;
  classifiedLine: CwrMachineLineLabel | null;
  sectorCurrent?: string | null;
  pipelineName?: string | null;
}

export interface DealWalletCoherenceEvaluation {
  isMisaligned: boolean;
  walletSector: CanonicalWalletSector;
  walletSectorLabel: string;
  expectedSector: CanonicalWalletSector;
  expectedSectorLabel: string;
  mismatchReason: string | null;
}

/**
 * Regra pura N6: avalia se um card está parado no setor errado dentro da carteira
 * de um vendedor. Não altera nenhum dado — apenas diagnostica divergência.
 */
export function evaluateDealWalletCoherence(
  input: DealWalletCoherenceInput,
): DealWalletCoherenceEvaluation {
  const walletSet = new Set(input.operatorWalletSectors);
  const primaryWallet: CanonicalWalletSector = input.operatorWalletSectors[0] ?? "OUTROS";

  // Operadores sem setor definido ou multi-setor amplo (ex.: admins) não entram como desalinhados
  if (walletSet.size === 0) {
    return {
      isMisaligned: false,
      walletSector: "OUTROS",
      walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS.OUTROS,
      expectedSector: "OUTROS",
      expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS.OUTROS,
      mismatchReason: null,
    };
  }

  const sectorFromField = normalizeCanonicalWalletSector(input.sectorCurrent);
  const sectorFromPipeline = normalizeCanonicalWalletSector(input.pipelineName);
  const line = normalizeCwrLineLabel(input.classifiedLine);

  const nonCommercialSectors = new Set<CanonicalWalletSector>([
    "PECAS",
    "POS_VENDA",
    "SUPORTE",
    "FINANCEIRO",
    "SDR",
  ]);

  // 1. Sinal explícito de setor não-comercial (ex.: Peças, Pré-venda/SDR, Suporte, Pós-Venda, Financeiro)
  const explicitNonCommercial =
    (sectorFromField && nonCommercialSectors.has(sectorFromField) ? sectorFromField : null) ||
    (sectorFromPipeline && nonCommercialSectors.has(sectorFromPipeline)
      ? sectorFromPipeline
      : null);

  if (explicitNonCommercial) {
    if (walletSet.has(explicitNonCommercial)) {
      return {
        isMisaligned: false,
        walletSector: explicitNonCommercial,
        walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[explicitNonCommercial],
        expectedSector: explicitNonCommercial,
        expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[explicitNonCommercial],
        mismatchReason: null,
      };
    }
    // Pós-Venda e Suporte frequentemente compartilham operação; sinalizar desalinhamento real fora desses pares
    const isServicePair =
      (explicitNonCommercial === "POS_VENDA" && walletSet.has("SUPORTE")) ||
      (explicitNonCommercial === "SUPORTE" && walletSet.has("POS_VENDA"));
    if (!isServicePair) {
      return {
        isMisaligned: true,
        walletSector: primaryWallet,
        walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[primaryWallet],
        expectedSector: explicitNonCommercial,
        expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[explicitNonCommercial],
        mismatchReason: `Card de ${CANONICAL_WALLET_SECTOR_LABELS[explicitNonCommercial]} na carteira de ${CANONICAL_WALLET_SECTOR_LABELS[primaryWallet]}.`,
      };
    }
  }

  // 2. Classificação CWR explícita (`Semi`, `Personnalité`, `Ambos`)
  if (line === "Semi") {
    if (!walletSet.has("MAQUINAS")) {
      return {
        isMisaligned: true,
        walletSector: primaryWallet,
        walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[primaryWallet],
        expectedSector: "MAQUINAS",
        expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS.MAQUINAS,
        mismatchReason: `Lead classificado como linha Semi na carteira de ${CANONICAL_WALLET_SECTOR_LABELS[primaryWallet]}.`,
      };
    }
    return {
      isMisaligned: false,
      walletSector: "MAQUINAS",
      walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS.MAQUINAS,
      expectedSector: "MAQUINAS",
      expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS.MAQUINAS,
      mismatchReason: null,
    };
  }

  if (line === "Personnalité") {
    if (!walletSet.has("PERSONNALITE")) {
      return {
        isMisaligned: true,
        walletSector: primaryWallet,
        walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[primaryWallet],
        expectedSector: "PERSONNALITE",
        expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS.PERSONNALITE,
        mismatchReason: `Lead classificado como linha Personnalité na carteira de ${CANONICAL_WALLET_SECTOR_LABELS[primaryWallet]}.`,
      };
    }
    return {
      isMisaligned: false,
      walletSector: "PERSONNALITE",
      walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS.PERSONNALITE,
      expectedSector: "PERSONNALITE",
      expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS.PERSONNALITE,
      mismatchReason: null,
    };
  }

  if (line === "Ambos") {
    if (!walletSet.has("MAQUINAS") && !walletSet.has("PERSONNALITE")) {
      return {
        isMisaligned: true,
        walletSector: primaryWallet,
        walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[primaryWallet],
        expectedSector: "PERSONNALITE",
        expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS.PERSONNALITE,
        mismatchReason: `Lead comercial (linha Ambos) na carteira de ${CANONICAL_WALLET_SECTOR_LABELS[primaryWallet]}.`,
      };
    }
    return {
      isMisaligned: false,
      walletSector: walletSet.has("PERSONNALITE") ? "PERSONNALITE" : "MAQUINAS",
      walletSectorLabel:
        CANONICAL_WALLET_SECTOR_LABELS[walletSet.has("PERSONNALITE") ? "PERSONNALITE" : "MAQUINAS"],
      expectedSector: walletSet.has("PERSONNALITE") ? "PERSONNALITE" : "MAQUINAS",
      expectedSectorLabel:
        CANONICAL_WALLET_SECTOR_LABELS[walletSet.has("PERSONNALITE") ? "PERSONNALITE" : "MAQUINAS"],
      mismatchReason: null,
    };
  }

  // 3. Sem linha CWR definida: usa setor/funil comercial explícito (ex.: Máquinas na carteira de Peças ou Personnalité)
  const explicitCommercial =
    (sectorFromField === "MAQUINAS" || sectorFromField === "PERSONNALITE"
      ? sectorFromField
      : null) ||
    (sectorFromPipeline === "MAQUINAS" || sectorFromPipeline === "PERSONNALITE"
      ? sectorFromPipeline
      : null);

  if (explicitCommercial && !walletSet.has(explicitCommercial)) {
    return {
      isMisaligned: true,
      walletSector: primaryWallet,
      walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[primaryWallet],
      expectedSector: explicitCommercial,
      expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[explicitCommercial],
      mismatchReason: `Card em ${CANONICAL_WALLET_SECTOR_LABELS[explicitCommercial]} (setor/funil) na carteira de ${CANONICAL_WALLET_SECTOR_LABELS[primaryWallet]}.`,
    };
  }

  return {
    isMisaligned: false,
    walletSector: primaryWallet,
    walletSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[primaryWallet],
    expectedSector: primaryWallet,
    expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[primaryWallet],
    mismatchReason: null,
  };
}

export interface WalletSanitationFilters {
  status?: "open" | "lost" | "won" | "paused" | "all";
  operatorId?: string | null;
  walletSector?: CanonicalWalletSector | "all" | null;
  expectedSector?: CanonicalWalletSector | "all" | null;
  search?: string | null;
  limit?: number;
  offset?: number;
}

export interface WalletSanitationItem {
  dealId: string;
  title: string;
  status: string;
  value: number | null;
  operatorId: string;
  operatorName: string;
  walletSector: CanonicalWalletSector;
  walletSectorLabel: string;
  expectedSector: CanonicalWalletSector;
  expectedSectorLabel: string;
  pipelineId: string;
  pipelineName: string;
  stageName: string;
  sectorCurrent: string | null;
  classifiedLine: CwrMachineLineLabel | null;
  machineOfInterest: string | null;
  mismatchReason: string;
  createdAt: string;
  updatedAt: string;
  dealUrl: string;
}

export interface WalletSanitationOperatorSummary {
  operatorId: string;
  operatorName: string;
  walletSector: CanonicalWalletSector;
  walletSectorLabel: string;
  totalDeals: number;
  misalignedTotal: number;
  misalignedOpen: number;
  misalignedLost: number;
  misalignedWon: number;
  misalignedPaused: number;
  misalignedPct: number;
  breakdownByExpectedSector: Array<{
    expectedSector: CanonicalWalletSector;
    expectedSectorLabel: string;
    count: number;
    openCount: number;
  }>;
}

export interface WalletSanitationMatrixCell {
  walletSector: CanonicalWalletSector;
  walletSectorLabel: string;
  expectedSector: CanonicalWalletSector;
  expectedSectorLabel: string;
  count: number;
  openCount: number;
}

export interface WalletSanitationQueueResult {
  tenantId: string;
  generatedAt: string;
  readOnlyPolicyNotice: string;
  filters: {
    status: string;
    operatorId: string | null;
    walletSector: string | null;
    expectedSector: string | null;
    search: string | null;
    limit: number;
    offset: number;
  };
  summary: {
    totalDealsAnalyzed: number;
    totalMisaligned: number;
    misalignedOpen: number;
    misalignedLost: number;
    misalignedWon: number;
    misalignedPaused: number;
    affectedOperatorsCount: number;
  };
  byOperator: WalletSanitationOperatorSummary[];
  matrix: WalletSanitationMatrixCell[];
  totalFilteredItems: number;
  items: WalletSanitationItem[];
}

export async function buildWalletSanitationQueue(
  tenantId: string,
  filters: WalletSanitationFilters = {},
  options: { request?: Request } = {},
): Promise<WalletSanitationQueueResult> {
  const statusFilter = filters.status && filters.status !== "all" ? filters.status : "all";
  const limit = Math.min(Math.max(Number(filters.limit) || 100, 1), 500);
  const offset = Math.max(Number(filters.offset) || 0, 0);
  const searchNorm = normalizeTriageText(filters.search || "");

  const [
    cwrRefs,
    tenantOperators,
    tenantSectors,
    tenantPipelines,
    tenantStages,
    rodizioRow,
    classStates,
    dealRows,
  ] = await Promise.all([
    resolveCwrCustomFieldRefs(tenantId),
    db
      .select({ id: operators.id, name: operators.name, role: operators.role })
      .from(operators)
      .where(eq(operators.tenantId, tenantId)),
    db
      .select({ id: sectors.id, name: sectors.name, operatorIds: sectors.operatorIds })
      .from(sectors)
      .where(eq(sectors.tenantId, tenantId)),
    db
      .select({ id: crmPipelines.id, name: crmPipelines.name })
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId)),
    db
      .select({ id: crmStages.id, name: crmStages.name })
      .from(crmStages)
      .where(eq(crmStages.tenantId, tenantId)),
    db
      .select({ config: agentConfigs.config })
      .from(agentConfigs)
      .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.agentType, "rodizio")))
      .limit(1)
      .then((rows) => rows[0] || null),
    db
      .select({
        dealId: marketingDealClassificationState.dealId,
        currentLine: marketingDealClassificationState.currentLine,
        currentMachineOfInterest: marketingDealClassificationState.currentMachineOfInterest,
      })
      .from(marketingDealClassificationState)
      .where(eq(marketingDealClassificationState.tenantId, tenantId))
      .catch(() => []),
    db
      .select({
        id: crmDeals.id,
        title: crmDeals.title,
        status: crmDeals.status,
        value: crmDeals.value,
        operatorId: crmDeals.operatorId,
        pipelineId: crmDeals.pipelineId,
        stageId: crmDeals.stageId,
        sectorCurrent: crmDeals.sectorCurrent,
        customFields: crmDeals.customFields,
        createdAt: crmDeals.createdAt,
        updatedAt: crmDeals.updatedAt,
      })
      .from(crmDeals)
      .where(and(eq(crmDeals.tenantId, tenantId), ne(crmDeals.isTest, true)))
      .orderBy(desc(crmDeals.updatedAt)),
  ]);

  const appOrigin = resolveReportPublicOrigin(options.request, null);
  const opById = new Map(tenantOperators.map((o) => [o.id, o]));
  const pipelineById = new Map(tenantPipelines.map((p) => [p.id, p]));
  const stageById = new Map(tenantStages.map((s) => [s.id, s]));
  const classStateByDealId = new Map(classStates.map((c) => [c.dealId, c]));

  const rodizioConfig = (rodizioRow?.config as Record<string, unknown> | null) || {};
  const flowOps: FlowOperatorSectorSource[] = Array.isArray(rodizioConfig.flowOperators)
    ? (rodizioConfig.flowOperators as FlowOperatorSectorSource[])
    : [];

  const normalizedSectors: OperatorSectorSource[] = tenantSectors.map((s) => ({
    id: s.id,
    name: s.name,
    operatorIds: Array.isArray(s.operatorIds) ? s.operatorIds : [],
  }));

  const operatorWalletMap = new Map<string, CanonicalWalletSector[]>();
  for (const op of tenantOperators) {
    operatorWalletMap.set(op.id, resolveOperatorWalletSectors(op.id, normalizedSectors, flowOps));
  }

  const totalByOp = new Map<string, number>();
  const opSummaryMap = new Map<
    string,
    {
      operatorId: string;
      operatorName: string;
      walletSector: CanonicalWalletSector;
      walletSectorLabel: string;
      misalignedTotal: number;
      misalignedOpen: number;
      misalignedLost: number;
      misalignedWon: number;
      misalignedPaused: number;
      byExpected: Map<CanonicalWalletSector, { count: number; openCount: number }>;
    }
  >();
  const matrixMap = new Map<string, WalletSanitationMatrixCell>();

  const allMisaligned: WalletSanitationItem[] = [];
  let totalDealsAnalyzed = 0;
  let misalignedOpen = 0;
  let misalignedLost = 0;
  let misalignedWon = 0;
  let misalignedPaused = 0;

  for (const deal of dealRows) {
    const pipe = pipelineById.get(deal.pipelineId);
    if (isTrashOrArchivePipelineName(pipe?.name)) continue;
    if (!deal.operatorId) continue;

    const op = opById.get(deal.operatorId);
    if (!op) continue;
    const opWallets = operatorWalletMap.get(op.id) || [];
    if (opWallets.length === 0) continue;

    if (statusFilter !== "all" && deal.status !== statusFilter) continue;

    totalDealsAnalyzed += 1;
    totalByOp.set(op.id, (totalByOp.get(op.id) || 0) + 1);

    const state = classStateByDealId.get(deal.id);
    const readCwr = readDealCwrClassification(deal.customFields, cwrRefs);
    const classifiedLine =
      readCwr.line || normalizeCwrLineLabel(state?.currentLine || null) || null;
    const machineOfInterest = readCwr.machineOfInterest || state?.currentMachineOfInterest || null;

    const evalResult = evaluateDealWalletCoherence({
      operatorWalletSectors: opWallets,
      classifiedLine,
      sectorCurrent: deal.sectorCurrent,
      pipelineName: pipe?.name || null,
    });

    if (!evalResult.isMisaligned) continue;

    if (deal.status === "open") misalignedOpen += 1;
    else if (deal.status === "lost") misalignedLost += 1;
    else if (deal.status === "won") misalignedWon += 1;
    else if (deal.status === "paused") misalignedPaused += 1;

    // Acumular resumo por operador
    let opAgg = opSummaryMap.get(op.id);
    if (!opAgg) {
      opAgg = {
        operatorId: op.id,
        operatorName: op.name,
        walletSector: evalResult.walletSector,
        walletSectorLabel: evalResult.walletSectorLabel,
        misalignedTotal: 0,
        misalignedOpen: 0,
        misalignedLost: 0,
        misalignedWon: 0,
        misalignedPaused: 0,
        byExpected: new Map(),
      };
      opSummaryMap.set(op.id, opAgg);
    }
    opAgg.misalignedTotal += 1;
    if (deal.status === "open") opAgg.misalignedOpen += 1;
    else if (deal.status === "lost") opAgg.misalignedLost += 1;
    else if (deal.status === "won") opAgg.misalignedWon += 1;
    else if (deal.status === "paused") opAgg.misalignedPaused += 1;

    const expBucket = opAgg.byExpected.get(evalResult.expectedSector) || {
      count: 0,
      openCount: 0,
    };
    expBucket.count += 1;
    if (deal.status === "open") expBucket.openCount += 1;
    opAgg.byExpected.set(evalResult.expectedSector, expBucket);

    // Acumular matriz
    const mKey = `${evalResult.walletSector}::${evalResult.expectedSector}`;
    const cell = matrixMap.get(mKey) || {
      walletSector: evalResult.walletSector,
      walletSectorLabel: evalResult.walletSectorLabel,
      expectedSector: evalResult.expectedSector,
      expectedSectorLabel: evalResult.expectedSectorLabel,
      count: 0,
      openCount: 0,
    };
    cell.count += 1;
    if (deal.status === "open") cell.openCount += 1;
    matrixMap.set(mKey, cell);

    // Filtros específicos da lista de cards
    if (filters.operatorId && filters.operatorId !== "all" && op.id !== filters.operatorId) {
      continue;
    }
    if (
      filters.walletSector &&
      filters.walletSector !== "all" &&
      evalResult.walletSector !== filters.walletSector
    ) {
      continue;
    }
    if (
      filters.expectedSector &&
      filters.expectedSector !== "all" &&
      evalResult.expectedSector !== filters.expectedSector
    ) {
      continue;
    }
    if (searchNorm) {
      const hay = normalizeTriageText(
        `${deal.title} ${op.name} ${pipe?.name || ""} ${deal.sectorCurrent || ""} ${machineOfInterest || ""} ${deal.id}`,
      );
      if (!hay.includes(searchNorm)) continue;
    }

    const stage = stageById.get(deal.stageId);
    const numVal = deal.value !== null && deal.value !== undefined ? Number(deal.value) : null;

    allMisaligned.push({
      dealId: deal.id,
      title: deal.title,
      status: deal.status,
      value: numVal !== null && Number.isFinite(numVal) ? numVal : null,
      operatorId: op.id,
      operatorName: op.name,
      walletSector: evalResult.walletSector,
      walletSectorLabel: evalResult.walletSectorLabel,
      expectedSector: evalResult.expectedSector,
      expectedSectorLabel: evalResult.expectedSectorLabel,
      pipelineId: deal.pipelineId,
      pipelineName: pipe?.name || "—",
      stageName: stage?.name || "—",
      sectorCurrent: deal.sectorCurrent || null,
      classifiedLine,
      machineOfInterest,
      mismatchReason: evalResult.mismatchReason || "Setor divergente da carteira.",
      createdAt: deal.createdAt.toISOString(),
      updatedAt: deal.updatedAt.toISOString(),
      dealUrl: `${appOrigin}/crm/deals/${deal.id}`,
    });
  }

  const byOperator: WalletSanitationOperatorSummary[] = Array.from(opSummaryMap.values())
    .map((agg) => {
      const totalDeals = totalByOp.get(agg.operatorId) || agg.misalignedTotal;
      return {
        operatorId: agg.operatorId,
        operatorName: agg.operatorName,
        walletSector: agg.walletSector,
        walletSectorLabel: agg.walletSectorLabel,
        totalDeals,
        misalignedTotal: agg.misalignedTotal,
        misalignedOpen: agg.misalignedOpen,
        misalignedLost: agg.misalignedLost,
        misalignedWon: agg.misalignedWon,
        misalignedPaused: agg.misalignedPaused,
        misalignedPct:
          totalDeals > 0 ? Math.round((agg.misalignedTotal / totalDeals) * 1000) / 10 : 0,
        breakdownByExpectedSector: Array.from(agg.byExpected.entries())
          .map(([expectedSector, counts]) => ({
            expectedSector,
            expectedSectorLabel: CANONICAL_WALLET_SECTOR_LABELS[expectedSector],
            count: counts.count,
            openCount: counts.openCount,
          }))
          .sort((a, b) => b.count - a.count),
      };
    })
    .sort((a, b) => b.misalignedOpen - a.misalignedOpen || b.misalignedTotal - a.misalignedTotal);

  const matrix = Array.from(matrixMap.values()).sort(
    (a, b) => b.openCount - a.openCount || b.count - a.count,
  );

  return {
    tenantId,
    generatedAt: new Date().toISOString(),
    readOnlyPolicyNotice:
      "Fila somente leitura (decisão Item 23): nenhum card é movido automaticamente. Redistribuição em lote só ocorre mediante autorização expressa da gerência.",
    filters: {
      status: statusFilter,
      operatorId: filters.operatorId || null,
      walletSector: filters.walletSector || null,
      expectedSector: filters.expectedSector || null,
      search: filters.search || null,
      limit,
      offset,
    },
    summary: {
      totalDealsAnalyzed,
      totalMisaligned: misalignedOpen + misalignedLost + misalignedWon + misalignedPaused,
      misalignedOpen,
      misalignedLost,
      misalignedWon,
      misalignedPaused,
      affectedOperatorsCount: byOperator.length,
    },
    byOperator,
    matrix,
    totalFilteredItems: allMisaligned.length,
    items: allMisaligned.slice(offset, offset + limit),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 📊 N1 — INDICADOR DE COBERTURA DE CLASSIFICAÇÃO POR VENDEDOR
// ═══════════════════════════════════════════════════════════════════════════

export interface OperatorClassificationCoverageRow {
  operatorId: string | null;
  operatorName: string;
  walletSectorLabel: string;
  totalDeals: number;
  classifiedDeals: number;
  unclassifiedDeals: number;
  coveragePct: number;
  openTotalDeals: number;
  openClassifiedDeals: number;
  openUnclassifiedDeals: number;
  openCoveragePct: number;
  byLine: {
    semi: number;
    personnalite: number;
    ambos: number;
    indefinido: number;
  };
}

export interface ClassificationCoverageResult {
  tenantId: string;
  generatedAt: string;
  scope: "all" | "commercial";
  summary: {
    totalDeals: number;
    classifiedDeals: number;
    unclassifiedDeals: number;
    coveragePct: number;
    openTotalDeals: number;
    openClassifiedDeals: number;
    openUnclassifiedDeals: number;
    openCoveragePct: number;
    byLine: {
      semi: number;
      personnalite: number;
      ambos: number;
      indefinido: number;
    };
  };
  byOperator: OperatorClassificationCoverageRow[];
}

export async function buildClassificationCoverageByOperator(
  tenantId: string,
  options: { scope?: "all" | "commercial" } = {},
): Promise<ClassificationCoverageResult> {
  const scope = options.scope === "commercial" ? "commercial" : "all";

  const [
    cwrRefs,
    tenantOperators,
    tenantSectors,
    tenantPipelines,
    rodizioRow,
    classStates,
    dealRows,
  ] = await Promise.all([
    resolveCwrCustomFieldRefs(tenantId),
    db
      .select({ id: operators.id, name: operators.name })
      .from(operators)
      .where(eq(operators.tenantId, tenantId)),
    db
      .select({ id: sectors.id, name: sectors.name, operatorIds: sectors.operatorIds })
      .from(sectors)
      .where(eq(sectors.tenantId, tenantId)),
    db
      .select({ id: crmPipelines.id, name: crmPipelines.name })
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId)),
    db
      .select({ config: agentConfigs.config })
      .from(agentConfigs)
      .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.agentType, "rodizio")))
      .limit(1)
      .then((rows) => rows[0] || null),
    db
      .select({
        dealId: marketingDealClassificationState.dealId,
        currentLine: marketingDealClassificationState.currentLine,
      })
      .from(marketingDealClassificationState)
      .where(eq(marketingDealClassificationState.tenantId, tenantId))
      .catch(() => []),
    db
      .select({
        id: crmDeals.id,
        status: crmDeals.status,
        operatorId: crmDeals.operatorId,
        pipelineId: crmDeals.pipelineId,
        customFields: crmDeals.customFields,
      })
      .from(crmDeals)
      .where(and(eq(crmDeals.tenantId, tenantId), ne(crmDeals.isTest, true))),
  ]);

  const opNameById = new Map(tenantOperators.map((o) => [o.id, o.name]));
  const pipelineById = new Map(tenantPipelines.map((p) => [p.id, p]));
  const stateByDealId = new Map(classStates.map((s) => [s.dealId, s]));

  const rodizioConfig = (rodizioRow?.config as Record<string, unknown> | null) || {};
  const flowOps: FlowOperatorSectorSource[] = Array.isArray(rodizioConfig.flowOperators)
    ? (rodizioConfig.flowOperators as FlowOperatorSectorSource[])
    : [];
  const normalizedSectors: OperatorSectorSource[] = tenantSectors.map((s) => ({
    id: s.id,
    name: s.name,
    operatorIds: Array.isArray(s.operatorIds) ? s.operatorIds : [],
  }));

  const walletLabelByOp = new Map<string, string>();
  for (const op of tenantOperators) {
    const wallets = resolveOperatorWalletSectors(op.id, normalizedSectors, flowOps);
    walletLabelByOp.set(
      op.id,
      wallets.length > 0 ? CANONICAL_WALLET_SECTOR_LABELS[wallets[0]] : "Sem setor",
    );
  }

  const acc = new Map<string, OperatorClassificationCoverageRow>();
  let totalDeals = 0;
  let classifiedDeals = 0;
  let openTotalDeals = 0;
  let openClassifiedDeals = 0;
  const globalByLine = { semi: 0, personnalite: 0, ambos: 0, indefinido: 0 };

  for (const deal of dealRows) {
    const pipe = pipelineById.get(deal.pipelineId);
    if (isTrashOrArchivePipelineName(pipe?.name)) continue;
    if (scope === "commercial" && !isCommercialClassificationPipeline(deal.pipelineId, cwrRefs)) {
      continue;
    }

    const opKey = deal.operatorId || "__unassigned__";
    let row = acc.get(opKey);
    if (!row) {
      row = {
        operatorId: deal.operatorId || null,
        operatorName: deal.operatorId
          ? opNameById.get(deal.operatorId) || deal.operatorId
          : "Sem responsável",
        walletSectorLabel: deal.operatorId
          ? walletLabelByOp.get(deal.operatorId) || "Sem setor"
          : "—",
        totalDeals: 0,
        classifiedDeals: 0,
        unclassifiedDeals: 0,
        coveragePct: 0,
        openTotalDeals: 0,
        openClassifiedDeals: 0,
        openUnclassifiedDeals: 0,
        openCoveragePct: 0,
        byLine: { semi: 0, personnalite: 0, ambos: 0, indefinido: 0 },
      };
      acc.set(opKey, row);
    }

    const readCwr = readDealCwrClassification(deal.customFields, cwrRefs);
    const state = stateByDealId.get(deal.id);
    const line = readCwr.line || normalizeCwrLineLabel(state?.currentLine || null) || null;
    const isClassified = Boolean(line);
    const isOpen = deal.status === "open";

    totalDeals += 1;
    row.totalDeals += 1;
    if (isOpen) {
      openTotalDeals += 1;
      row.openTotalDeals += 1;
    }

    if (isClassified) {
      classifiedDeals += 1;
      row.classifiedDeals += 1;
      if (isOpen) {
        openClassifiedDeals += 1;
        row.openClassifiedDeals += 1;
      }
      if (line === "Semi") {
        row.byLine.semi += 1;
        globalByLine.semi += 1;
      } else if (line === "Personnalité") {
        row.byLine.personnalite += 1;
        globalByLine.personnalite += 1;
      } else if (line === "Ambos") {
        row.byLine.ambos += 1;
        globalByLine.ambos += 1;
      } else {
        row.byLine.indefinido += 1;
        globalByLine.indefinido += 1;
      }
    } else {
      row.unclassifiedDeals += 1;
      if (isOpen) row.openUnclassifiedDeals += 1;
    }
  }

  const byOperator = Array.from(acc.values())
    .map((r) => ({
      ...r,
      coveragePct:
        r.totalDeals > 0 ? Math.round((r.classifiedDeals / r.totalDeals) * 1000) / 10 : 0,
      openCoveragePct:
        r.openTotalDeals > 0
          ? Math.round((r.openClassifiedDeals / r.openTotalDeals) * 1000) / 10
          : 0,
    }))
    .sort(
      (a, b) =>
        b.openUnclassifiedDeals - a.openUnclassifiedDeals ||
        b.unclassifiedDeals - a.unclassifiedDeals,
    );

  return {
    tenantId,
    generatedAt: new Date().toISOString(),
    scope,
    summary: {
      totalDeals,
      classifiedDeals,
      unclassifiedDeals: totalDeals - classifiedDeals,
      coveragePct: totalDeals > 0 ? Math.round((classifiedDeals / totalDeals) * 1000) / 10 : 0,
      openTotalDeals,
      openClassifiedDeals,
      openUnclassifiedDeals: openTotalDeals - openClassifiedDeals,
      openCoveragePct:
        openTotalDeals > 0 ? Math.round((openClassifiedDeals / openTotalDeals) * 1000) / 10 : 0,
      byLine: globalByLine,
    },
    byOperator,
  };
}
