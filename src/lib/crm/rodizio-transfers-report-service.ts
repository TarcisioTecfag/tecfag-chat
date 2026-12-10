import { z } from "zod";
import type ExcelJS from "exceljs";
import type postgres from "postgres";
import { client as defaultSqlClient } from "../../db";
import { getAiPersona } from "../ai-persona";
import {
  buildSdrOperatorIdSet,
  isEligibleAttendanceTransferForRodizio,
  isEligibleCreatedDealForRodizio,
  isEligibleDealTransferForRodizio,
  isSdrPanelApprovalActorName,
  normalizeRodizioPolicyText,
  resolveFlowStateHandoffForRodizio,
} from "../valentina/rodizio-transfer-policy";
import {
  DEFAULT_TECFAG_FLOW_OPERATORS,
  getBrtTodayYmd,
  isOperatorOnLeaveToday,
  resolveRodizioOpTimeWindow,
  type FlowOperator,
  type RodizioOperatorConfig,
} from "../valentina/rodizio-types";
import {
  getOperatorSector,
  getPosVendaSubTeam,
  SECTOR_CONFIGS,
} from "../../components/valentina/rodizio-dashboard-data";
import {
  extractDealCwrProjection,
  type DealFieldDefLite,
} from "../marketing/crm-reporting-service";
import { getDefaultIndustrialCatalog } from "../triage/tecfag-default-catalog";
import {
  escapeCsvCell,
  formatUtcIsoToBrtParts,
  resolveConversationChannelLabel,
  sanitizeXlsxCell,
  type CrmReportExportFormat,
  type ReportSqlClient,
} from "./reports-service";
import { formatDealStatusLabel } from "./deals-report-service";

// ═══════════════════════════════════════════════════════════════════════════
// 📊 RELATÓRIO COMPLETO DE TRANSFERÊNCIAS DO RODÍZIO & SDR
// Multi-Tenant (valem / tecfag), sem truncamento artificial (LIMIT 2500),
// consolidação multi-fonte sem dupla contagem e exportação ExcelJS formatada.
// ═══════════════════════════════════════════════════════════════════════════

export const RODIZIO_TRANSFERS_XLSX_MAX_ROWS = 50_000;
const CONSOLIDATION_WINDOW_MS = 15 * 60 * 1000; // 15 min p/ unificar o mesmo evento entre Flow/CRM/Chat

type SqlRow = postgres.Row;

export type RodizioTransferScope = "sdr_and_panel" | "all_transfers";
export type RodizioTransferChannelFilter =
  | "all"
  | "whatsapp_official"
  | "whatsapp_baileys"
  | "site";

export type RodizioTransferSourceKind =
  | "sdr_panel_approval"
  | "sdr_chat_transfer"
  | "sdr_crm_transfer"
  | "sdr_crm_creation"
  | "automated_triage"
  | "other_transfer";

export const rodizioTransfersReportFilterSchema = z.object({
  dateFrom: z.string().trim().max(40).optional().nullable(),
  dateTo: z.string().trim().max(40).optional().nullable(),
  opDays: z.coerce.number().int().min(1).max(36500).optional().nullable(),
  transferScope: z
    .enum(["sdr_and_panel", "all_transfers"])
    .optional()
    .default("sdr_and_panel"),
  sectorKey: z.string().trim().max(120).optional().nullable(),
  operatorId: z.string().trim().max(120).optional().nullable(),
  approvedByOperatorId: z.string().trim().max(120).optional().nullable(),
  channel: z
    .enum(["all", "whatsapp_official", "whatsapp_baileys", "site"])
    .optional()
    .default("all"),
  search: z.string().trim().max(200).optional().nullable(),
  includeTestContacts: z.boolean().optional().default(false),
});

export type RodizioTransfersReportFilters = z.infer<typeof rodizioTransfersReportFilterSchema>;

export const rodizioTransfersReportExportRequestSchema = z.object({
  format: z.enum(["xlsx", "csv", "json"]).default("xlsx"),
  filters: rodizioTransfersReportFilterSchema.default({}),
});

export type RodizioTransfersReportExportRequest = z.infer<
  typeof rodizioTransfersReportExportRequestSchema
>;

export interface RodizioTransferRecord {
  id: string;
  transferredAtIso: string;
  transferredAtBrt: string;
  dateBrt: string;
  timeBrt: string;
  clientName: string;
  phone: string;
  phoneFormatted: string;
  companyName: string;
  document: string;
  machineOfInterest: string;
  machineLine: string;
  targetOperatorId: string;
  targetOperatorName: string;
  targetOperatorEmail: string;
  targetSectorKey: string;
  targetSectorLabel: string;
  targetFunnel: string;
  approvedByOperatorId: string;
  approvedByName: string;
  sourceKind: RodizioTransferSourceKind;
  sourceKindLabel: string;
  channel: "whatsapp_official" | "whatsapp_baileys" | "site";
  channelLabel: string;
  currentQueueState: string;
  currentQueueStateLabel: string;
  currentOperatorName: string;
  dealId: string;
  dealTitle: string;
  dealSource: string;
  dealCampaign: string;
  dealPipelineName: string;
  dealStageName: string;
  dealStatus: string;
  dealStatusLabel: string;
  dealUrl: string;
  conversationId: string;
  conversationUrl: string;
  triageUrl: string;
  contactId: string;
  flowId: string;
}

export interface RodizioTransferOperatorSummary {
  operatorId: string;
  operatorName: string;
  operatorEmail: string;
  sectorKey: string;
  sectorLabel: string;
  totalTransfers: number;
  uniqueLeads: number;
  sharePct: number;
  viaPanelApproval: number;
  viaDirectSdr: number;
  viaOther: number;
  currentlyInAttendance: number;
  currentlyFinalized: number;
  withDealCount: number;
  withMachineCount: number;
  rodizioStatus: string;
  compensation: number;
  isInCurrentFlow: boolean;
}

export interface RodizioTransferSectorSummary {
  sectorKey: string;
  sectorLabel: string;
  operatorsCount: number;
  totalTransfers: number;
  uniqueLeads: number;
  sharePct: number;
}

export interface RodizioTransferApproverSummary {
  approverId: string;
  approverName: string;
  totalTransfers: number;
  viaPanelApproval: number;
  viaDirectTransfer: number;
  uniqueLeads: number;
  sharePct: number;
  topSectorLabel: string;
  distinctTargetOperators: number;
}

export interface RodizioTransferDailyOperatorCount {
  operatorId: string;
  operatorName: string;
  sectorKey: string;
  sectorLabel: string;
  count: number;
}

export interface RodizioTransferDailySummary {
  dateBrt: string; // DD/MM/YYYY
  dateYmd: string; // YYYY-MM-DD
  weekdayPt: string;
  totalTransfers: number;
  uniqueLeads: number;
  viaPanelApproval: number;
  viaDirectSdr: number;
  viaOther: number;
  sectorsCount: number;
  operatorsCount: number;
  topOperatorLabel: string;
  topSectorLabel: string;
  byOperator: RodizioTransferDailyOperatorCount[];
  operatorsBreakdownText: string;
}

export interface RodizioTransfersReportDataset {
  tenantId: string;
  aiPersonaName: string;
  companyName: string;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  transferScope: RodizioTransferScope;
  strictSdrPolicy: boolean;
  appOrigin: string;
  generatedAtIso: string;
  generatedAtBrt: string;
  summary: {
    totalTransfers: number;
    uniqueLeads: number;
    distinctOperators: number;
    distinctSectors: number;
    distinctApprovers: number;
    viaPanelApproval: number;
    viaDirectSdr: number;
    viaOther: number;
    currentlyInAttendance: number;
    currentlyFinalized: number;
    currentlyQueueOrBot: number;
    withDealCount: number;
    withDealPct: number;
    withMachineCount: number;
    withMachinePct: number;
    withCompanyCount: number;
    xlsxAllowed: boolean;
    xlsxMaxRows: number;
  };
  byOperator: RodizioTransferOperatorSummary[];
  bySector: RodizioTransferSectorSummary[];
  byApprover: RodizioTransferApproverSummary[];
  byDay: RodizioTransferDailySummary[];
  transfers: RodizioTransferRecord[];
}

export interface RodizioTransfersPreviewResult {
  tenantId: string;
  aiPersonaName: string;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  transferScope: RodizioTransferScope;
  strictSdrPolicy: boolean;
  summary: RodizioTransfersReportDataset["summary"];
  byOperator: RodizioTransferOperatorSummary[];
  bySector: RodizioTransferSectorSummary[];
  byApprover: RodizioTransferApproverSummary[];
  sampleTransfers: RodizioTransferRecord[];
  availableSectors: Array<{ key: string; label: string }>;
  availableApprovers: Array<{ id: string; name: string }>;
}

// ─── Helpers Puros ──────────────────────────────────────────────────────────

function toPgNaiveUtcTimestampString(isoUtc: string): string {
  const parsed = new Date(isoUtc);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Data/hora inválida: ${isoUtc}`);
  }
  return parsed.toISOString().replace("T", " ").replace("Z", "");
}

function normalizeOpName(rawName: string = ""): string {
  return String(rawName || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s*-\s*\d+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function cleanPlaceholderText(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return "";
  if (/^(aguardando\.{0,3}|nao informado|não informado|empresa nao informada|empresa não informada|n\/a|null|undefined|-)$/i.test(s)) {
    return "";
  }
  return s;
}

function extractCollectedFieldValue(collected: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const entry = collected[key];
    if (!entry) continue;
    if (typeof entry === "string") {
      const cleaned = cleanPlaceholderText(entry);
      if (cleaned) return cleaned;
    } else if (typeof entry === "object") {
      const rec = entry as Record<string, unknown>;
      if (rec.status && rec.status !== "filled") continue;
      const cleaned = cleanPlaceholderText(rec.value);
      if (cleaned) return cleaned;
    }
  }
  return "";
}

function sanitizeSafeXlsxText(value: unknown): string {
  const clean = sanitizeXlsxCell(value);
  if (!clean) return "";
  if (/^[=@]/.test(clean) || /^[+-](?![0-9(\s])/.test(clean)) {
    return `'${clean}`;
  }
  return clean;
}

export function cleanApprovalActorName(rawActorName: string | null | undefined): string {
  const raw = String(rawActorName || "").trim();
  if (!raw) return "";
  return raw
    .replace(/\s*\((?:Aprova[cç][aã]o\s+[^)]+|Painel\s+SDR)\)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatPhoneBrReadable(rawPhone: string | null | undefined): string {
  const raw = String(rawPhone || "").trim();
  if (!raw) return "";
  const digits = raw.replace(/\D/g, "");
  if (!digits) return raw;
  if (digits.startsWith("55") && digits.length === 13) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  if (digits.startsWith("55") && digits.length === 12) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `+${digits}`;
}

export function formatQueueStatePtBr(queueState: string | null | undefined): string {
  switch (String(queueState || "").trim().toLowerCase()) {
    case "meus":
      return "Em Atendimento";
    case "finalizados":
      return "Finalizado";
    case "fila":
      return "Na Fila";
    case "automacao":
      return "Em Automação (IA)";
    default:
      return queueState ? String(queueState) : "Não identificado";
  }
}

export function formatSourceKindLabel(kind: RodizioTransferSourceKind): string {
  switch (kind) {
    case "sdr_panel_approval":
      return "Aprovação Painel SDR";
    case "sdr_chat_transfer":
      return "Transferência SDR (Chat)";
    case "sdr_crm_transfer":
      return "Transferência SDR (CRM)";
    case "sdr_crm_creation":
      return "Card Criado por SDR";
    case "automated_triage":
      return "Rodízio Automático (IA)";
    case "other_transfer":
      return "Transferência Manual / Outros";
  }
}

export function resolveReportPublicOrigin(
  request?: Request,
  tenantPublicBaseUrl?: string | null,
): string {
  const normalizeBase = (raw: string | null | undefined): string => {
    const s = String(raw || "").trim();
    if (!s) return "";
    try {
      const u = new URL(s);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return u.origin.replace(/\/+$/, "");
    } catch {
      return "";
    }
  };

  if (request) {
    const fwdHost = (request.headers.get("x-forwarded-host") || "").split(",")[0]?.trim();
    const rawHost = fwdHost || (request.headers.get("host") || "").split(",")[0]?.trim();
    const fwdProto = (request.headers.get("x-forwarded-proto") || "")
      .split(",")[0]
      ?.trim()
      .toLowerCase();

    if (rawHost && !/[\s/\\@]/.test(rawHost)) {
      const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(rawHost);
      const proto =
        fwdProto === "https" || fwdProto === "http"
          ? fwdProto
          : isLocal
            ? "http"
            : "https";
      const candidate = normalizeBase(`${proto}://${rawHost}`);
      if (candidate) {
        // Se estamos em produção atrás de proxy ou domínio real, usa direto o host da requisição.
        if (!isLocal) return candidate;
        // Em dev local, prefere publicBaseUrl do tenant se configurado para links externos, ou usa localhost.
        const fromSetting = normalizeBase(tenantPublicBaseUrl);
        return fromSetting || candidate;
      }
    }

    const fromOriginHeader = normalizeBase(request.headers.get("origin"));
    if (fromOriginHeader) return fromOriginHeader;

    try {
      const fromUrl = normalizeBase(new URL(request.url).origin);
      if (fromUrl) return fromUrl;
    } catch {
      // ignora
    }
  }

  const fromSetting = normalizeBase(tenantPublicBaseUrl);
  if (fromSetting) return fromSetting;

  const fromEnv =
    normalizeBase(process.env.PUBLIC_APP_URL) ||
    normalizeBase(process.env.APP_URL) ||
    normalizeBase(
      process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "",
    );
  return fromEnv || "";
}

export function buildRodizioTransfersReportFilename(
  tenantId: string,
  format: CrmReportExportFormat,
  dateFrom?: string | null,
  dateTo?: string | null,
  now: Date = new Date(),
): string {
  const safeTenant = String(tenantId || "tenant")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  const parts = formatUtcIsoToBrtParts(now);
  const todayToken = parts.date
    ? parts.date.split("/").reverse().join("-")
    : now.toISOString().slice(0, 10);
  const timeToken = parts.time ? parts.time.replace(/:/g, "").slice(0, 4) : "0000";

  const cleanDate = (raw?: string | null): string => {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(raw || "").trim());
    return m ? m[1] : "";
  };
  const fromTok = cleanDate(dateFrom);
  const toTok = cleanDate(dateTo);

  const periodToken =
    fromTok && toTok
      ? fromTok === toTok
        ? fromTok
        : `${fromTok}_a_${toTok}`
      : fromTok
        ? fromTok
        : `ate_${todayToken}`;

  return `relatorio_transferencias_rodizio_${safeTenant}_${periodToken}_${timeToken}.${format}`;
}

function formatYmdBr(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  if (!m) return ymd;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function getWeekdayPtBr(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00.000-03:00`);
  if (Number.isNaN(d.getTime())) return "";
  const names = [
    "Domingo",
    "Segunda-feira",
    "Terça-feira",
    "Quarta-feira",
    "Quinta-feira",
    "Sexta-feira",
    "Sábado",
  ];
  return names[d.getUTCDay()] || "";
}

export function resolveReportTimeWindow(
  filters: Pick<RodizioTransfersReportFilters, "dateFrom" | "dateTo" | "opDays">,
  now: Date = new Date(),
): {
  startMs: number | null;
  endMs: number | null;
  startDate: Date | null;
  endDate: Date | null;
  dateFromYmd: string | null;
  dateToYmd: string | null;
  periodLabel: string;
} {
  const cleanYmd = (raw?: string | null): string | undefined => {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return undefined;
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
    return m ? m[1] : undefined;
  };

  let dateFrom = cleanYmd(filters.dateFrom);
  let dateTo = cleanYmd(filters.dateTo);

  if (dateFrom && dateTo && dateFrom > dateTo) {
    [dateFrom, dateTo] = [dateTo, dateFrom];
  }

  if (dateFrom && dateTo) {
    const win = resolveRodizioOpTimeWindow({ dateFrom, dateTo }, now);
    return {
      ...win,
      dateFromYmd: dateFrom,
      dateToYmd: dateTo,
      periodLabel:
        dateFrom === dateTo
          ? formatYmdBr(dateFrom)
          : `${formatYmdBr(dateFrom)} a ${formatYmdBr(dateTo)}`,
    };
  }

  if (dateFrom && !dateTo) {
    const win = resolveRodizioOpTimeWindow({ dateFrom }, now);
    return {
      ...win,
      dateFromYmd: dateFrom,
      dateToYmd: dateFrom,
      periodLabel: formatYmdBr(dateFrom),
    };
  }

  if (!dateFrom && dateTo) {
    const endDate = new Date(`${dateTo}T23:59:59.999-03:00`);
    const endMs = Number.isFinite(endDate.getTime()) ? endDate.getTime() : null;
    return {
      startMs: null,
      endMs,
      startDate: null,
      endDate: endMs !== null ? endDate : null,
      dateFromYmd: null,
      dateToYmd: dateTo,
      periodLabel: `Até ${formatYmdBr(dateTo)}`,
    };
  }

  const opDays =
    typeof filters.opDays === "number" && Number.isFinite(filters.opDays) && filters.opDays > 0
      ? filters.opDays
      : 30;

  if (opDays >= 3650) {
    return {
      startMs: null,
      endMs: null,
      startDate: null,
      endDate: null,
      dateFromYmd: null,
      dateToYmd: null,
      periodLabel: "Todo o histórico",
    };
  }

  const win = resolveRodizioOpTimeWindow({ opDays }, now);
  const startYmd = win.startDate ? getBrtTodayYmd(win.startDate) : null;
  const endYmd = win.endDate ? getBrtTodayYmd(win.endDate) : null;
  const periodLabel =
    opDays === 1 && startYmd
      ? `Hoje (${formatYmdBr(startYmd)})`
      : startYmd && endYmd
        ? `Últimos ${opDays} dias (${formatYmdBr(startYmd)} a ${formatYmdBr(endYmd)})`
        : `Últimos ${opDays} dias`;

  return {
    ...win,
    dateFromYmd: startYmd,
    dateToYmd: endYmd,
    periodLabel,
  };
}

/**
 * Classifica o setor de exibição completo do operador (diferenciando Pós-Venda vs Suporte Técnico
 * e preservando setores reais cadastrados no banco como Projetos / Administrativo).
 */
export function resolveOperatorDisplaySector(params: {
  name: string;
  dbSectorName?: string | null;
  rawArea?: string | null;
  allowedSubflows?: string[] | null;
}): { key: string; label: string } {
  const { name, dbSectorName, rawArea, allowedSubflows } = params;
  const normDbSec = normalizeRodizioPolicyText(dbSectorName);
  const normRawArea = normalizeRodizioPolicyText(rawArea);

  if (normRawArea.includes("projeto") || (!rawArea && normDbSec.includes("projeto"))) {
    return { key: "projetos", label: "Projetos" };
  }

  // Se não está em nenhuma área do fluxo industrial, mas tem setor real específico no banco (ex.: Administrativo/Marketing)
  if (!rawArea && normDbSec) {
    if (normDbSec.includes("admin")) return { key: "administradores", label: dbSectorName!.trim() };
    if (normDbSec.includes("marketing")) return { key: "marketing", label: dbSectorName!.trim() };
  }

  const isSdr =
    !rawArea &&
    Boolean(normDbSec && (normDbSec === "sdr" || /\bsdr\b/.test(normDbSec) || normDbSec.includes("triagem")));

  const secKey = getOperatorSector({
    name,
    sector: dbSectorName || null,
    rawArea: rawArea || null,
    allowed_subflows: allowedSubflows || null,
    is_sdr: isSdr,
  });

  if (secKey === "pos venda") {
    const subTeam = getPosVendaSubTeam({
      name,
      sector: dbSectorName || null,
      rawArea: rawArea || null,
      allowed_subflows: allowedSubflows || null,
    });
    if (subTeam === "suporte_tecnico") {
      return { key: "suporte_tecnico", label: "Suporte Técnico" };
    }
    return { key: "pos venda", label: "Pós-Venda" };
  }

  const cfg = SECTOR_CONFIGS[secKey];
  if (cfg) {
    return { key: secKey, label: cfg.label };
  }

  return {
    key: secKey || "outros",
    label: dbSectorName?.trim() || "Outros",
  };
}

// ─── Consolidação Multi-Fonte Sem Dupla Contagem ────────────────────────────

export interface RawTransferCandidate {
  sourcePriority: number; // menor = maior prioridade
  sourceKind: RodizioTransferSourceKind;
  transferredAtMs: number;
  transferredAtIso: string;
  targetOperatorId: string;
  approvedByOperatorId: string;
  approvedByName: string;
  dealId: string;
  conversationId: string;
  extraConversationId: string;
  contactId: string;
  flowId: string;
  clientName: string;
  phone: string;
  companyName: string;
  document: string;
  machineOfInterest: string;
  machineLine: string;
  targetFunnel: string;
}

const SOURCE_PRIORITY: Record<RodizioTransferSourceKind, number> = {
  sdr_panel_approval: 1,
  sdr_crm_transfer: 2,
  sdr_chat_transfer: 3,
  sdr_crm_creation: 4,
  automated_triage: 5,
  other_transfer: 6,
};

function mergeCandidateInto(
  target: RawTransferCandidate,
  incoming: RawTransferCandidate,
): void {
  // Se o incoming tem prioridade melhor (ex.: sdr_panel_approval), promove tipo e timestamp canônico
  if (incoming.sourcePriority < target.sourcePriority) {
    target.sourcePriority = incoming.sourcePriority;
    target.sourceKind = incoming.sourceKind;
    if (incoming.transferredAtIso) {
      target.transferredAtIso = incoming.transferredAtIso;
      target.transferredAtMs = incoming.transferredAtMs;
    }
  } else if (incoming.sourcePriority === target.sourcePriority && incoming.transferredAtMs < target.transferredAtMs) {
    target.transferredAtMs = incoming.transferredAtMs;
    target.transferredAtIso = incoming.transferredAtIso;
  }

  if (!target.dealId && incoming.dealId) target.dealId = incoming.dealId;
  // Prefere deal não-RD somente se target ainda não tiver deal; se ambos existirem mantém o principal
  if (!target.conversationId && incoming.conversationId) {
    target.conversationId = incoming.conversationId;
  }
  if (!target.extraConversationId && incoming.extraConversationId) {
    target.extraConversationId = incoming.extraConversationId;
  }
  if (!target.contactId && incoming.contactId) target.contactId = incoming.contactId;
  if (!target.flowId && incoming.flowId) target.flowId = incoming.flowId;
  if (!target.approvedByOperatorId && incoming.approvedByOperatorId) {
    target.approvedByOperatorId = incoming.approvedByOperatorId;
  }
  if (!target.approvedByName && incoming.approvedByName) {
    target.approvedByName = incoming.approvedByName;
  }
  if (!target.clientName && incoming.clientName) target.clientName = incoming.clientName;
  if (!target.phone && incoming.phone) target.phone = incoming.phone;
  if (!target.companyName && incoming.companyName) target.companyName = incoming.companyName;
  if (!target.document && incoming.document) target.document = incoming.document;
  if (!target.machineOfInterest && incoming.machineOfInterest) {
    target.machineOfInterest = incoming.machineOfInterest;
  }
  if (!target.machineLine && incoming.machineLine) {
    target.machineLine = incoming.machineLine;
  }
  if (!target.targetFunnel && incoming.targetFunnel) {
    target.targetFunnel = incoming.targetFunnel;
  }
}

/**
 * Unifica registros da MESMA ação de transferência capturados em tabelas diferentes
 * (`agent_flow_states`, `crm_deal_events`, `attendance_events`, `crm_deals`),
 * evitando dupla contagem enquanto preserva múltiplas transferências reais em momentos distintos.
 */
export function consolidateTransferCandidates(
  rawCandidates: RawTransferCandidate[],
  windowMs: number = CONSOLIDATION_WINDOW_MS,
): RawTransferCandidate[] {
  const sorted = [...rawCandidates].sort(
    (a, b) => a.sourcePriority - b.sourcePriority || a.transferredAtMs - b.transferredAtMs,
  );

  const merged: RawTransferCandidate[] = [];

  for (const cand of sorted) {
    if (!cand.targetOperatorId || !Number.isFinite(cand.transferredAtMs)) continue;

    const candConvIds = new Set(
      [cand.conversationId, cand.extraConversationId].filter(Boolean),
    );

    let matchedTarget: RawTransferCandidate | null = null;
    for (const existing of merged) {
      if (existing.targetOperatorId !== cand.targetOperatorId) continue;
      if (Math.abs(existing.transferredAtMs - cand.transferredAtMs) > windowMs) continue;

      const sameDeal = Boolean(existing.dealId && cand.dealId && existing.dealId === cand.dealId);
      const sameConv =
        (existing.conversationId && candConvIds.has(existing.conversationId)) ||
        (existing.extraConversationId && candConvIds.has(existing.extraConversationId));
      const sameContact = Boolean(
        existing.contactId && cand.contactId && existing.contactId === cand.contactId,
      );

      if (sameDeal || sameConv || sameContact) {
        matchedTarget = existing;
        break;
      }
    }

    if (matchedTarget) {
      mergeCandidateInto(matchedTarget, cand);
    } else {
      merged.push({ ...cand });
    }
  }

  return merged.sort((a, b) => b.transferredAtMs - a.transferredAtMs);
}

// ─── Motor Principal de Consulta Multi-Tenant ───────────────────────────────

export class RodizioTransfersReportLimitError extends Error {
  readonly code = "XLSX_ROW_LIMIT_EXCEEDED";
  readonly statusCode = 422;
  readonly totalRows: number;
  readonly maxRows: number;

  constructor(totalRows: number, maxRows: number) {
    super(
      `O recorte selecionado possui ${totalRows.toLocaleString("pt-BR")} transferências, acima do limite seguro de ${maxRows.toLocaleString("pt-BR")} linhas para planilha .xlsx formatada. Utilize CSV (.csv) ou JSON (.json), ou reduza o período.`,
    );
    this.totalRows = totalRows;
    this.maxRows = maxRows;
  }
}

interface CanonicalOperatorMeta {
  id: string;
  name: string;
  email: string;
  dbSectorName: string | null;
  rawArea: string | null;
  allowedSubflows: string[] | null;
  sectorKey: string;
  sectorLabel: string;
  compensation: number;
  isParticipating: boolean;
  isOnLeave: boolean;
  isPenalized: boolean;
  isInFlow: boolean;
  rodizioStatus: string;
}

export async function buildRodizioTransfersReportDataset(
  tenantId: string,
  rawFilters: Partial<RodizioTransfersReportFilters>,
  options: {
    sql?: ReportSqlClient;
    request?: Request;
    now?: Date;
  } = {},
): Promise<RodizioTransfersReportDataset> {
  const sql = options.sql ?? defaultSqlClient;
  const now = options.now ?? new Date();
  const filters = rodizioTransfersReportFilterSchema.parse(rawFilters || {});
  const persona = getAiPersona(tenantId);
  const strictSdrOnly = persona.triagePolicy === "industrial";
  const applyStrictSdrFilter = strictSdrOnly && filters.transferScope === "sdr_and_panel";

  const timeWindow = resolveReportTimeWindow(filters, now);
  const startIso = timeWindow.startDate ? timeWindow.startDate.toISOString() : null;
  const endIso = timeWindow.endDate ? timeWindow.endDate.toISOString() : null;
  const startTs = startIso ? toPgNaiveUtcTimestampString(startIso) : null;
  const endTs = endIso ? toPgNaiveUtcTimestampString(endIso) : null;

  const isWithinWindow = (ms: number): boolean => {
    if (!Number.isFinite(ms)) return false;
    if (timeWindow.startMs !== null && ms < timeWindow.startMs) return false;
    if (timeWindow.endMs !== null && ms > timeWindow.endMs) return false;
    return true;
  };

  // 1. Carregar metadados do tenant em paralelo (100% isolado por tenant_id)
  const [
    dbOps,
    dbSectors,
    dbAccessGroups,
    rodizioCfgRows,
    sdrCfgRows,
    dealCustomFieldRows,
    mktSettingsRows,
    rdSyncRows,
  ] = await Promise.all([
    sql`
      SELECT id, name, email, status, group_id
      FROM operators
      WHERE tenant_id = ${tenantId}
      ORDER BY name ASC
    `,
    sql`
      SELECT id, name, operator_ids
      FROM sectors
      WHERE tenant_id = ${tenantId}
      ORDER BY name ASC
    `,
    sql`
      SELECT id, name
      FROM access_groups
      WHERE tenant_id = ${tenantId}
    `,
    sql`
      SELECT config
      FROM agent_configs
      WHERE tenant_id = ${tenantId} AND agent_type = 'rodizio'
      LIMIT 1
    `,
    sql`
      SELECT config
      FROM agent_configs
      WHERE tenant_id = ${tenantId} AND agent_type = 'sdr'
      LIMIT 1
    `,
    sql`
      SELECT id, name, options
      FROM crm_custom_field_definitions
      WHERE tenant_id = ${tenantId} AND entity_type = 'deal'
    `.catch(() => [] as SqlRow[]),
    sql`
      SELECT semi_personnalite_field_id, machine_interest_field_id
      FROM marketing_audit_settings
      WHERE tenant_id = ${tenantId}
      LIMIT 1
    `.catch(() => [] as SqlRow[]),
    sql`
      SELECT public_base_url
      FROM rd_marketing_sync_settings
      WHERE tenant_id = ${tenantId}
      LIMIT 1
    `.catch(() => [] as SqlRow[]),
  ]);

  const appOrigin = resolveReportPublicOrigin(
    options.request,
    rdSyncRows[0]?.public_base_url ? String(rdSyncRows[0].public_base_url) : null,
  );

  const rodizioConfig = parseJsonObject(rodizioCfgRows[0]?.config);
  const flowOps: FlowOperator[] = Array.isArray(rodizioConfig.flowOperators)
    ? (rodizioConfig.flowOperators as FlowOperator[])
    : [];
  const storedOpsMap: Record<string, RodizioOperatorConfig> = rodizioConfig.operatorsMap || {};
  const compensations: Record<string, number> = rodizioConfig.compensations || {};
  const todayBrt = getBrtTodayYmd(now);

  // Mapa de catálogo industrial para traduzir machineDecision.machineId -> nome legível
  const catalogNameById = new Map<string, string>();
  const sdrConfig = parseJsonObject(sdrCfgRows[0]?.config);
  const sdrCatalogEntries = Array.isArray(sdrConfig?.industrialSettings?.catalog)
    ? sdrConfig.industrialSettings.catalog
    : Array.isArray(sdrConfig?.catalog)
      ? sdrConfig.catalog
      : [];
  if (strictSdrOnly) {
    for (const item of getDefaultIndustrialCatalog()) {
      if (item?.id && item?.name) {
        catalogNameById.set(String(item.id), String(item.name));
      }
    }
  }
  for (const item of sdrCatalogEntries) {
    if (item?.id && (item?.name || item?.model)) {
      catalogNameById.set(String(item.id), String(item.name || item.model));
    }
  }

  // Mapa de setor do banco por operador (priorizando setores operacionais reais sobre Administradores)
  const dbSectorByOpId = new Map<string, string>();
  const sortedSectors = [...dbSectors].sort((a, b) => {
    const aAdm = normalizeRodizioPolicyText(String(a.name || "")).includes("admin") ? 1 : 0;
    const bAdm = normalizeRodizioPolicyText(String(b.name || "")).includes("admin") ? 1 : 0;
    return aAdm - bAdm;
  });
  for (const sec of sortedSectors) {
    const ids = Array.isArray(sec.operator_ids) ? sec.operator_ids : [];
    for (const id of ids) {
      if (typeof id === "string" && id.trim() && !dbSectorByOpId.has(id)) {
        dbSectorByOpId.set(id, String(sec.name || "").trim());
      }
    }
  }

  // Mapa canônico de operadores (TODOS do banco + escala do rodízio, sem apagar histórico!)
  const aliasToCanonicalId = new Map<string, string>();
  const canonicalOpsMap = new Map<string, CanonicalOperatorMeta>();

  for (const op of dbOps) {
    const id = String(op.id);
    const name = String(op.name || "Operador").trim();
    const email = String(op.email || "").trim();
    const dbSectorName = dbSectorByOpId.get(id) || null;
    const saved = storedOpsMap[id];
    const resolvedSec = resolveOperatorDisplaySector({
      name,
      dbSectorName,
      rawArea: null,
      allowedSubflows: null,
    });
    aliasToCanonicalId.set(id, id);
    canonicalOpsMap.set(id, {
      id,
      name,
      email,
      dbSectorName,
      rawArea: null,
      allowedSubflows: null,
      sectorKey: resolvedSec.key,
      sectorLabel: resolvedSec.label,
      compensation: compensations[id] ?? 0,
      isParticipating: saved?.isParticipating ?? false,
      isOnLeave: saved?.isOnLeave ?? false,
      isPenalized: saved?.isPenalized ?? false,
      isInFlow: false,
      rodizioStatus: "Fora da Escala Atual",
    });
  }

  for (const fOp of flowOps) {
    if (!fOp?.id) continue;
    const normFName = normalizeOpName(fOp.name);
    const matchedDb = dbOps.find(
      (o) =>
        String(o.id) === fOp.id ||
        (o.email &&
          fOp.email &&
          String(o.email).toLowerCase().trim() === fOp.email.toLowerCase().trim()) ||
        (normFName && normalizeOpName(String(o.name || "")) === normFName),
    );
    const canonicalId = matchedDb ? String(matchedDb.id) : fOp.id;
    aliasToCanonicalId.set(fOp.id, canonicalId);
    if (matchedDb) aliasToCanonicalId.set(String(matchedDb.id), canonicalId);

    const existing = canonicalOpsMap.get(canonicalId);
    const saved = storedOpsMap[canonicalId] || storedOpsMap[fOp.id];
    const name = existing?.name || fOp.name || "Operador";
    const email = existing?.email || fOp.email || "";
    const dbSectorName = existing?.dbSectorName || dbSectorByOpId.get(canonicalId) || null;
    const rawArea = fOp.area || existing?.rawArea || null;
    const allowedSubflows =
      Array.isArray(fOp.funnels) && fOp.funnels.length > 0
        ? fOp.funnels
        : existing?.allowedSubflows || null;
    const resolvedSec = resolveOperatorDisplaySector({
      name,
      dbSectorName,
      rawArea,
      allowedSubflows,
    });
    const isOnLeave = isOperatorOnLeaveToday(fOp, todayBrt);
    const isPenalized = Boolean(fOp.isPenalized ?? saved?.isPenalized ?? false);
    const isParticipating = Boolean(fOp.isParticipating ?? saved?.isParticipating ?? true);
    const comp =
      fOp.compensation !== undefined
        ? fOp.compensation
        : compensations[canonicalId] ?? compensations[fOp.id] ?? existing?.compensation ?? 0;

    canonicalOpsMap.set(canonicalId, {
      id: canonicalId,
      name,
      email,
      dbSectorName,
      rawArea,
      allowedSubflows,
      sectorKey: resolvedSec.key,
      sectorLabel: resolvedSec.label,
      compensation: comp,
      isParticipating,
      isOnLeave,
      isPenalized,
      isInFlow: true,
      rodizioStatus: isOnLeave
        ? "Em Folga"
        : isPenalized
          ? "Penalizado"
          : isParticipating
            ? "Participando"
            : "Inativo na Escala",
    });
  }

  for (const defOp of DEFAULT_TECFAG_FLOW_OPERATORS) {
    if (!aliasToCanonicalId.has(defOp.id)) {
      const normDef = normalizeOpName(defOp.name);
      const matched = Array.from(canonicalOpsMap.values()).find(
        (c) =>
          (c.email &&
            defOp.email &&
            c.email.toLowerCase().trim() === defOp.email.toLowerCase().trim()) ||
          (normDef && normalizeOpName(c.name) === normDef),
      );
      if (matched) aliasToCanonicalId.set(defOp.id, matched.id);
    }
  }

  const resolveOpId = (rawId: string | null | undefined): string => {
    if (!rawId) return "";
    const trimmed = String(rawId).trim();
    return aliasToCanonicalId.get(trimmed) || trimmed;
  };

  const opSectorForPolicy = new Map<string, string>();
  for (const op of canonicalOpsMap.values()) {
    opSectorForPolicy.set(
      op.id,
      op.sectorKey === "suporte_tecnico" ? "pos venda" : op.sectorKey,
    );
  }

  const sdrOperatorIds = buildSdrOperatorIdSet({
    dbOps: dbOps.map((o) => ({
      id: String(o.id),
      groupId: o.group_id ? String(o.group_id) : null,
    })),
    dbSectors: dbSectors.map((s) => ({
      name: s.name ? String(s.name) : null,
      operatorIds: s.operator_ids,
    })),
    dbAccessGroups: dbAccessGroups.map((g) => ({
      id: String(g.id),
      name: g.name ? String(g.name) : null,
    })),
    flowOps,
    opSectorById: opSectorForPolicy,
    resolveOpId,
  });

  // Incluir também aliases originais de IDs SDR para pushdown SQL
  const sdrSqlIdSet = new Set<string>(sdrOperatorIds);
  for (const [alias, canonical] of aliasToCanonicalId.entries()) {
    if (sdrOperatorIds.has(canonical)) sdrSqlIdSet.add(alias);
  }
  const sdrSqlIds = Array.from(sdrSqlIdSet);

  // 2. Buscar TODAS as 4 fontes reais do período SEM truncamento artificial (LIMIT 2500 eliminado!)
  const [flowRows, dealTransferRows, attendanceTransferRows, createdDealRows] = await Promise.all([
    // 2A. Sessões de triagem (agent_flow_states) — aprovações Painel SDR (e automáticas se escopo amplo)
    sql`
      SELECT
        fs.id AS flow_id,
        fs.conversation_id,
        fs.collected_data,
        fs.metadata,
        fs.started_at,
        fs.last_interaction_at,
        fs.completed_at,
        fs.outcome,
        conv.operator_id AS conv_operator_id,
        conv.contact_id,
        ct.name AS contact_name,
        ct.phone AS contact_phone,
        ct.cnpj AS contact_cnpj,
        ct.cpf AS contact_cpf,
        ct.cnpj_details AS contact_cnpj_details
      FROM agent_flow_states fs
      LEFT JOIN conversations conv
        ON conv.tenant_id = fs.tenant_id AND conv.id = fs.conversation_id
      LEFT JOIN contacts ct
        ON ct.tenant_id = fs.tenant_id AND ct.id = conv.contact_id
      WHERE fs.tenant_id = ${tenantId}
        AND COALESCE(fs.metadata->>'handoffStatus', '') <> 'superseded'
        AND ${
          applyStrictSdrFilter
            ? sql`(
                jsonb_typeof(fs.metadata->'approvedBy') = 'object'
                OR jsonb_typeof(fs.metadata->'triageAccuracy'->'approvedOutcome') = 'object'
              )`
            : sql`(
                jsonb_typeof(fs.metadata->'approvedBy') = 'object'
                OR jsonb_typeof(fs.metadata->'triageAccuracy'->'approvedOutcome') = 'object'
                OR COALESCE(fs.metadata->'handoffReceipt'->'result'->'operator'->>'id', '') <> ''
                OR COALESCE(fs.metadata->>'allocatedOperatorId', '') <> ''
                OR (fs.outcome = 'transferred' AND COALESCE(conv.operator_id, '') <> '')
              )`
        }
        ${
          startTs && endTs
            ? sql`AND (
                (
                  CASE
                    WHEN COALESCE(fs.metadata->'approvedBy'->>'approvedAt', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                    THEN (fs.metadata->'approvedBy'->>'approvedAt')::timestamptz
                    ELSE NULL
                  END
                ) BETWEEN ${startIso!}::timestamptz AND ${endIso!}::timestamptz
                OR (
                  CASE
                    WHEN COALESCE(fs.metadata->'handoffReceipt'->>'committedAt', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                    THEN (fs.metadata->'handoffReceipt'->>'committedAt')::timestamptz
                    ELSE NULL
                  END
                ) BETWEEN ${startIso!}::timestamptz AND ${endIso!}::timestamptz
                OR (
                  CASE
                    WHEN COALESCE(fs.metadata->'triageAccuracy'->>'recordedAt', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                    THEN (fs.metadata->'triageAccuracy'->>'recordedAt')::timestamptz
                    ELSE NULL
                  END
                ) BETWEEN ${startIso!}::timestamptz AND ${endIso!}::timestamptz
                OR (
                  COALESCE(fs.completed_at, fs.last_interaction_at, fs.started_at) >= ${startTs}::timestamp
                  AND COALESCE(fs.completed_at, fs.last_interaction_at, fs.started_at) <= ${endTs}::timestamp
                )
              )`
            : startTs
              ? sql`AND (
                  (
                    CASE
                      WHEN COALESCE(fs.metadata->'approvedBy'->>'approvedAt', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                      THEN (fs.metadata->'approvedBy'->>'approvedAt')::timestamptz
                      ELSE NULL
                    END
                  ) >= ${startIso!}::timestamptz
                  OR (
                    CASE
                      WHEN COALESCE(fs.metadata->'handoffReceipt'->>'committedAt', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                      THEN (fs.metadata->'handoffReceipt'->>'committedAt')::timestamptz
                      ELSE NULL
                    END
                  ) >= ${startIso!}::timestamptz
                  OR COALESCE(fs.completed_at, fs.last_interaction_at, fs.started_at) >= ${startTs}::timestamp
                )`
              : endTs
                ? sql`AND (
                    (
                      CASE
                        WHEN COALESCE(fs.metadata->'approvedBy'->>'approvedAt', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                        THEN (fs.metadata->'approvedBy'->>'approvedAt')::timestamptz
                        ELSE NULL
                      END
                    ) <= ${endIso!}::timestamptz
                    OR (
                      CASE
                        WHEN COALESCE(fs.metadata->'handoffReceipt'->>'committedAt', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                        THEN (fs.metadata->'handoffReceipt'->>'committedAt')::timestamptz
                        ELSE NULL
                      END
                    ) <= ${endIso!}::timestamptz
                    OR COALESCE(fs.completed_at, fs.last_interaction_at, fs.started_at) <= ${endTs}::timestamp
                  )`
                : sql``
        }
      ORDER BY COALESCE(fs.completed_at, fs.last_interaction_at, fs.started_at) DESC
    `,

    // 2B. Transferências de negociações no CRM (INCLUI transferências feitas por SDR/Painel SDR em cards deal-rd-*!)
    // Exclui apenas eventos de importação (`source_channel = 'import'`)
    sql`
      SELECT
        ev.id AS event_id,
        ev.deal_id,
        ev.operator_id AS actor_operator_id,
        ev.actor_name AS event_actor_name,
        ev.source_channel,
        ev.metadata->>'fromOperatorId' AS from_operator_id,
        ev.metadata->>'toOperatorId' AS to_operator_id,
        ev.metadata->>'origin' AS event_origin,
        ev.metadata->>'approvedByOperatorName' AS approved_by_name,
        ev.metadata->>'conversationId' AS event_conversation_id,
        ev.created_at AS allocated_at,
        d.title AS deal_title,
        p.name AS funnel_name,
        acc.name AS account_name,
        acc.trade_name AS account_trade_name,
        acc.document AS account_doc,
        acc.phone AS account_phone,
        conv_link.conversation_id AS linked_conversation_id,
        ct.id AS contact_id,
        ct.name AS contact_name,
        ct.phone AS contact_phone,
        ct.cnpj AS contact_cnpj,
        ct.cpf AS contact_cpf,
        ct.cnpj_details AS contact_cnpj_details
      FROM crm_deal_events ev
      INNER JOIN crm_deals d
        ON d.tenant_id = ev.tenant_id AND d.id = ev.deal_id
      LEFT JOIN crm_pipelines p
        ON p.tenant_id = d.tenant_id AND p.id = d.pipeline_id
      LEFT JOIN crm_accounts acc
        ON acc.tenant_id = d.tenant_id AND acc.id = d.account_id
      LEFT JOIN LATERAL (
        SELECT cd.conversation_id
        FROM crm_conversation_deals cd
        WHERE cd.tenant_id = d.tenant_id AND cd.deal_id = d.id AND cd.is_active = true
        ORDER BY cd.created_at DESC
        LIMIT 1
      ) conv_link ON true
      LEFT JOIN conversations conv
        ON conv.tenant_id = d.tenant_id
        AND conv.id = COALESCE(NULLIF(ev.metadata->>'conversationId', ''), conv_link.conversation_id)
      LEFT JOIN LATERAL (
        SELECT dc.contact_id
        FROM crm_deal_contacts dc
        WHERE dc.tenant_id = d.tenant_id AND dc.deal_id = d.id
        ORDER BY dc.is_primary DESC, dc.created_at ASC
        LIMIT 1
      ) deal_ct ON true
      LEFT JOIN contacts ct
        ON ct.tenant_id = d.tenant_id AND ct.id = COALESCE(conv.contact_id, deal_ct.contact_id)
      WHERE ev.tenant_id = ${tenantId}
        AND ev.event_type IN ('owner_changed', 'operator_changed')
        AND COALESCE(ev.source_channel, '') <> 'import'
        AND COALESCE(ev.metadata->>'toOperatorId', '') <> ''
        ${
          applyStrictSdrFilter
            ? sdrSqlIds.length > 0
              ? sql`AND (
                  LOWER(COALESCE(ev.metadata->>'origin', '')) = 'sdr_human_approval'
                  OR (ev.operator_id = ANY(${sdrSqlIds}::text[]) AND COALESCE(ev.operator_id, '') <> COALESCE(ev.metadata->>'toOperatorId', ''))
                )`
              : sql`AND LOWER(COALESCE(ev.metadata->>'origin', '')) = 'sdr_human_approval'`
            : sql`AND (
                LOWER(COALESCE(ev.metadata->>'origin', '')) = 'sdr_human_approval'
                OR COALESCE(ev.operator_id, ev.metadata->>'fromOperatorId', '') <> COALESCE(ev.metadata->>'toOperatorId', '')
              )`
        }
        ${startTs ? sql`AND ev.created_at >= ${startTs}::timestamp` : sql``}
        ${endTs ? sql`AND ev.created_at <= ${endTs}::timestamp` : sql``}
      ORDER BY ev.created_at DESC
    `,

    // 2C. Transferências de conversa no Chat (attendance_events) — pushdown SDR/aprovação no SQL!
    sql`
      SELECT
        ae.id AS event_id,
        ae.event_type,
        ae.actor_name,
        ae.conversation_id,
        ae.operator_id AS actor_operator_id,
        ae.metadata->>'operatorId' AS to_operator_id,
        ae.metadata->>'queueState' AS event_queue_state,
        ae.deal_id AS event_deal_id,
        ae.created_at AS transferred_at,
        conv.contact_id,
        ct.name AS contact_name,
        ct.phone AS contact_phone,
        ct.cnpj AS contact_cnpj,
        ct.cpf AS contact_cpf,
        ct.cnpj_details AS contact_cnpj_details,
        sec.name AS sector_name,
        ctx.current_deal_id
      FROM attendance_events ae
      INNER JOIN conversations conv
        ON conv.tenant_id = ae.tenant_id AND conv.id = ae.conversation_id
      LEFT JOIN contacts ct
        ON ct.tenant_id = conv.tenant_id AND ct.id = conv.contact_id
      LEFT JOIN sectors sec
        ON sec.tenant_id = ae.tenant_id
        AND sec.id = COALESCE(NULLIF(ae.metadata->>'sectorId', ''), conv.sector_id)
      LEFT JOIN conversation_deal_contexts ctx
        ON ctx.tenant_id = ae.tenant_id AND ctx.conversation_id = ae.conversation_id
      WHERE ae.tenant_id = ${tenantId}
        AND COALESCE(ae.metadata->>'operatorId', '') <> ''
        AND COALESCE(NULLIF(ae.metadata->>'queueState', ''), 'meus') = 'meus'
        ${
          applyStrictSdrFilter
            ? sdrSqlIds.length > 0
              ? sql`AND ae.event_type IN ('attendance.transferred', 'attendance.started', 'attendance.reopened', 'attendance.created')
                AND (
                  COALESCE(ae.actor_name, '') ILIKE '%(Aprovação %'
                  OR COALESCE(ae.actor_name, '') ILIKE '%(Aprovacao %'
                  OR (ae.operator_id = ANY(${sdrSqlIds}::text[]) AND COALESCE(ae.operator_id, '') <> COALESCE(ae.metadata->>'operatorId', ''))
                )`
              : sql`AND ae.event_type IN ('attendance.transferred', 'attendance.started', 'attendance.reopened', 'attendance.created')
                AND (
                  COALESCE(ae.actor_name, '') ILIKE '%(Aprovação %'
                  OR COALESCE(ae.actor_name, '') ILIKE '%(Aprovacao %'
                )`
            : sql`AND (
                ae.event_type = 'attendance.transferred'
                OR COALESCE(ae.actor_name, '') ILIKE '%(Aprovação %'
                OR COALESCE(ae.actor_name, '') ILIKE '%(Aprovacao %'
              )
              AND (
                COALESCE(ae.operator_id, '') <> COALESCE(ae.metadata->>'operatorId', '')
                OR COALESCE(ae.actor_name, '') ILIKE '%(Aprovação %'
                OR COALESCE(ae.actor_name, '') ILIKE '%(Aprovacao %'
              )`
        }
        ${startTs ? sql`AND ae.created_at >= ${startTs}::timestamp` : sql``}
        ${endTs ? sql`AND ae.created_at <= ${endTs}::timestamp` : sql``}
      ORDER BY ae.created_at DESC
    `,

    // 2D. Negociações criadas manualmente por um SDR já atribuídas a outro operador (nunca deal-rd-*)
    sdrSqlIds.length > 0
      ? sql`
          SELECT
            d.id AS deal_id,
            d.title AS deal_title,
            d.operator_id AS current_deal_operator_id,
            d.source,
            d.created_at AS deal_created_at,
            p.name AS funnel_name,
            acc.name AS account_name,
            acc.trade_name AS account_trade_name,
            acc.document AS account_doc,
            acc.phone AS account_phone,
            conv_link.conversation_id,
            conv_link.origin AS conv_deal_origin,
            conv_link.created_by_operator_id AS conv_deal_creator_id,
            conv.operator_id AS conv_operator_id,
            ct.id AS contact_id,
            ct.name AS contact_name,
            ct.phone AS contact_phone,
            ct.cnpj AS contact_cnpj,
            ct.cpf AS contact_cpf,
            ct.cnpj_details AS contact_cnpj_details,
            created_ev.operator_id AS created_event_operator_id,
            created_ev.actor_name AS created_actor_name,
            created_ev.metadata->>'actorType' AS created_actor_type,
            created_ev.metadata->>'excludeFromRodizio' AS created_exclude_from_rodizio,
            created_ev.metadata->>'origin' AS created_origin,
            first_tr.from_op AS first_transfer_from_op
          FROM crm_deals d
          INNER JOIN LATERAL (
            SELECT ev.operator_id, ev.actor_name, ev.metadata
            FROM crm_deal_events ev
            WHERE ev.tenant_id = d.tenant_id AND ev.deal_id = d.id AND ev.event_type = 'created'
            ORDER BY ev.created_at ASC
            LIMIT 1
          ) created_ev ON created_ev.operator_id = ANY(${sdrSqlIds}::text[])
          LEFT JOIN crm_pipelines p
            ON p.tenant_id = d.tenant_id AND p.id = d.pipeline_id
          LEFT JOIN crm_accounts acc
            ON acc.tenant_id = d.tenant_id AND acc.id = d.account_id
          LEFT JOIN LATERAL (
            SELECT cd.conversation_id, cd.origin, cd.created_by_operator_id
            FROM crm_conversation_deals cd
            WHERE cd.tenant_id = d.tenant_id AND cd.deal_id = d.id AND cd.is_active = true
            ORDER BY cd.created_at DESC
            LIMIT 1
          ) conv_link ON true
          LEFT JOIN conversations conv
            ON conv.tenant_id = d.tenant_id AND conv.id = conv_link.conversation_id
          LEFT JOIN LATERAL (
            SELECT dc.contact_id
            FROM crm_deal_contacts dc
            WHERE dc.tenant_id = d.tenant_id AND dc.deal_id = d.id
            ORDER BY dc.is_primary DESC, dc.created_at ASC
            LIMIT 1
          ) deal_ct ON true
          LEFT JOIN contacts ct
            ON ct.tenant_id = d.tenant_id AND ct.id = COALESCE(conv.contact_id, deal_ct.contact_id)
          LEFT JOIN LATERAL (
            SELECT ev.metadata->>'fromOperatorId' AS from_op
            FROM crm_deal_events ev
            WHERE ev.tenant_id = d.tenant_id AND ev.deal_id = d.id
              AND ev.event_type IN ('owner_changed', 'operator_changed')
            ORDER BY ev.created_at ASC
            LIMIT 1
          ) first_tr ON true
          WHERE d.tenant_id = ${tenantId}
            AND d.id NOT LIKE 'deal-rd-%'
            ${startTs ? sql`AND d.created_at >= ${startTs}::timestamp` : sql``}
            ${endTs ? sql`AND d.created_at <= ${endTs}::timestamp` : sql``}
          ORDER BY d.created_at DESC
        `
      : Promise.resolve([] as SqlRow[]),
  ]);

  const rawCandidates: RawTransferCandidate[] = [];

  const parseTimestampMs = (val: unknown): { ms: number; iso: string } | null => {
    if (!val) return null;
    if (val instanceof Date) {
      const ms = val.getTime();
      return Number.isFinite(ms) ? { ms, iso: val.toISOString() } : null;
    }
    const raw = String(val).trim();
    if (!raw) return null;
    const normalized = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)
      ? `${raw.replace(" ", "T")}Z`
      : raw;
    const d = new Date(normalized);
    const ms = d.getTime();
    return Number.isFinite(ms) ? { ms, iso: d.toISOString() } : null;
  };

  // 3A. Normalizar candidatos de agent_flow_states
  for (const row of flowRows) {
    const meta = parseJsonObject(row.metadata);
    const collected = parseJsonObject(row.collected_data);
    const resolved = resolveFlowStateHandoffForRodizio({
      strictSdrOnly: applyStrictSdrFilter,
      outcome: row.outcome ? String(row.outcome) : null,
      convOperatorId: row.conv_operator_id ? String(row.conv_operator_id) : null,
      metadata: meta,
    });
    if (!resolved.eligible) continue;

    const targetOpId = resolveOpId(resolved.operatorId);
    if (!targetOpId) continue;

    const ts =
      parseTimestampMs(resolved.approvedAtIso) ||
      parseTimestampMs(row.completed_at) ||
      parseTimestampMs(row.last_interaction_at) ||
      parseTimestampMs(row.started_at);
    if (!ts || !isWithinWindow(ts.ms)) continue;

    const approvedByObj = parseJsonObject(meta.approvedBy);
    const approvedOutcomeObj = parseJsonObject(meta.triageAccuracy?.approvedOutcome);
    const pendingObj = parseJsonObject(meta.pendingApproval);
    const machineDecObj = parseJsonObject(meta.machineDecision);

    const hasExplicitPanelApproval = Boolean(
      approvedByObj.operatorId ||
        approvedByObj.operatorName ||
        approvedByObj.approvedAt ||
        approvedOutcomeObj.operatorId,
    );

    const approverId = resolveOpId(
      approvedByObj.operatorId || approvedOutcomeObj.approvedByOperatorId || "",
    );
    const approverName =
      cleanApprovalActorName(
        approvedByObj.operatorName ||
          approvedOutcomeObj.approvedByOperatorName ||
          (approverId ? canonicalOpsMap.get(approverId)?.name : ""),
      ) || (!hasExplicitPanelApproval ? `${persona.name} (Automático)` : "");

    const dealId = String(
      meta.localCrmDealId ||
        meta.handoffReceipt?.result?.deal?.dealId ||
        meta.dealId ||
        "",
    ).trim();

    const baseConvId = String(row.conversation_id || "").trim();
    const targetConvId = String(resolved.targetConversationId || "").trim();
    const primaryConvId = targetConvId || baseConvId;

    const catalogMachineId = String(machineDecObj.machineId || "").trim();
    const catalogMachineName = catalogMachineId ? catalogNameById.get(catalogMachineId) || "" : "";

    const machineOfInterest =
      cleanPlaceholderText(approvedOutcomeObj.machineOfInterest) ||
      cleanPlaceholderText(pendingObj.suggestedMachineOfInterest) ||
      extractCollectedFieldValue(collected, [
        "MÁQUINA / PEÇA / INTERESSE",
        "MAQUINA / PECA / INTERESSE",
        "MÁQUINA DE INTERESSE",
        "maquina",
      ]) ||
      catalogMachineName;

    const rawLine =
      cleanPlaceholderText(approvedOutcomeObj.semiPersonnalite) ||
      cleanPlaceholderText(machineDecObj.line);
    const machineLine =
      rawLine === "SEMI-INDUSTRIAL"
        ? "Semi"
        : rawLine === "PERSONNALITE"
          ? "Personnalité"
          : rawLine;

    const cnpjDetails = parseJsonObject(row.contact_cnpj_details);
    const receita = parseJsonObject(collected._RECEITA_FEDERAL);
    const companyName =
      extractCollectedFieldValue(collected, ["EMPRESA", "empresa"]) ||
      cleanPlaceholderText(receita.razaoSocial) ||
      cleanPlaceholderText(cnpjDetails.razaoSocial) ||
      cleanPlaceholderText(cnpjDetails.nomeFantasia);

    const clientName =
      extractCollectedFieldValue(collected, ["NOME COMPLETO", "nome"]) ||
      cleanPlaceholderText(row.contact_name);

    const document =
      extractCollectedFieldValue(collected, ["CNPJ OU CPF", "CNPJ", "CPF"]) ||
      cleanPlaceholderText(row.contact_cnpj) ||
      cleanPlaceholderText(row.contact_cpf);

    const phone =
      cleanPlaceholderText(row.contact_phone) ||
      extractCollectedFieldValue(collected, ["TELEFONE", "telefone"]);

    const targetFunnel =
      cleanPlaceholderText(approvedOutcomeObj.targetFunnel) ||
      cleanPlaceholderText(meta.targetFunnel) ||
      extractCollectedFieldValue(collected, ["SETOR / FUNIL DE DESTINO"]);

    const sourceKind: RodizioTransferSourceKind = hasExplicitPanelApproval
      ? "sdr_panel_approval"
      : "automated_triage";

    rawCandidates.push({
      sourcePriority: SOURCE_PRIORITY[sourceKind],
      sourceKind,
      transferredAtMs: ts.ms,
      transferredAtIso: ts.iso,
      targetOperatorId: targetOpId,
      approvedByOperatorId: approverId,
      approvedByName: approverName,
      dealId,
      conversationId: primaryConvId,
      extraConversationId: targetConvId && baseConvId !== targetConvId ? baseConvId : "",
      contactId: row.contact_id ? String(row.contact_id) : "",
      flowId: String(row.flow_id || ""),
      clientName,
      phone,
      companyName,
      document,
      machineOfInterest,
      machineLine,
      targetFunnel,
    });
  }

  // 3B. Normalizar candidatos de crm_deal_events (INCLUINDO deal-rd-* quando transferido por SDR / Painel SDR!)
  for (const row of dealTransferRows) {
    const dealId = String(row.deal_id || "").trim();
    if (!dealId) continue;

    const targetOpId = resolveOpId(row.to_operator_id ? String(row.to_operator_id) : "");
    const actorOpId = resolveOpId(row.actor_operator_id ? String(row.actor_operator_id) : "");
    const fromOpId = resolveOpId(row.from_operator_id ? String(row.from_operator_id) : "");
    if (!targetOpId) continue;

    const normOrigin = normalizeRodizioPolicyText(row.event_origin ? String(row.event_origin) : "");
    const viaPanel = normOrigin === "sdr_human_approval";
    const bySdr = Boolean(actorOpId && actorOpId !== targetOpId && sdrOperatorIds.has(actorOpId));

    // Validação via política oficial (mas permitindo deal-rd-* quando o evento de transferência em si é real)
    const policyCheck = isEligibleDealTransferForRodizio({
      strictSdrOnly: applyStrictSdrFilter,
      dealId: dealId.startsWith("deal-rd-") ? `deal-real-transfer-${dealId}` : dealId,
      toOperatorId: targetOpId,
      actorOperatorId: actorOpId,
      fromOperatorId: fromOpId,
      eventOrigin: row.event_origin ? String(row.event_origin) : null,
      sdrOperatorIds,
    });
    if (!policyCheck.eligible) continue;

    const ts = parseTimestampMs(row.allocated_at);
    if (!ts || !isWithinWindow(ts.ms)) continue;

    const sourceKind: RodizioTransferSourceKind = viaPanel
      ? "sdr_panel_approval"
      : bySdr
        ? "sdr_crm_transfer"
        : "other_transfer";

    const approverName = cleanApprovalActorName(
      row.approved_by_name ||
        row.event_actor_name ||
        (actorOpId ? canonicalOpsMap.get(actorOpId)?.name : ""),
    );

    const cnpjDetails = parseJsonObject(row.contact_cnpj_details);
    const companyName =
      cleanPlaceholderText(row.account_name) ||
      cleanPlaceholderText(row.account_trade_name) ||
      cleanPlaceholderText(cnpjDetails.razaoSocial) ||
      cleanPlaceholderText(cnpjDetails.nomeFantasia);

    const convId = String(row.event_conversation_id || row.linked_conversation_id || "").trim();

    rawCandidates.push({
      sourcePriority: SOURCE_PRIORITY[sourceKind],
      sourceKind,
      transferredAtMs: ts.ms,
      transferredAtIso: ts.iso,
      targetOperatorId: targetOpId,
      approvedByOperatorId: actorOpId,
      approvedByName: approverName,
      dealId,
      conversationId: convId,
      extraConversationId: "",
      contactId: row.contact_id ? String(row.contact_id) : "",
      flowId: "",
      clientName: cleanPlaceholderText(row.contact_name) || cleanPlaceholderText(row.deal_title),
      phone: cleanPlaceholderText(row.contact_phone) || cleanPlaceholderText(row.account_phone),
      companyName,
      document:
        cleanPlaceholderText(row.account_doc) ||
        cleanPlaceholderText(row.contact_cnpj) ||
        cleanPlaceholderText(row.contact_cpf),
      machineOfInterest: "",
      machineLine: "",
      targetFunnel: cleanPlaceholderText(row.funnel_name),
    });
  }

  // 3C. Normalizar candidatos de attendance_events
  for (const row of attendanceTransferRows) {
    const convId = String(row.conversation_id || "").trim();
    if (!convId) continue;

    const targetOpId = resolveOpId(row.to_operator_id ? String(row.to_operator_id) : "");
    const actorOpId = resolveOpId(row.actor_operator_id ? String(row.actor_operator_id) : "");
    if (!targetOpId) continue;

    const check = isEligibleAttendanceTransferForRodizio({
      strictSdrOnly: applyStrictSdrFilter,
      eventType: row.event_type ? String(row.event_type) : null,
      queueState: row.event_queue_state ? String(row.event_queue_state) : null,
      toOperatorId: targetOpId,
      actorOperatorId: actorOpId,
      actorName: row.actor_name ? String(row.actor_name) : null,
      sdrOperatorIds,
    });
    if (!check.eligible) continue;

    const ts = parseTimestampMs(row.transferred_at);
    if (!ts || !isWithinWindow(ts.ms)) continue;

    const viaPanel =
      check.viaSdrPanelApproval || isSdrPanelApprovalActorName(row.actor_name ? String(row.actor_name) : "");
    const bySdr = Boolean(actorOpId && actorOpId !== targetOpId && sdrOperatorIds.has(actorOpId));
    const sourceKind: RodizioTransferSourceKind = viaPanel
      ? "sdr_panel_approval"
      : bySdr
        ? "sdr_chat_transfer"
        : "other_transfer";

    const approverName = cleanApprovalActorName(
      row.actor_name || (actorOpId ? canonicalOpsMap.get(actorOpId)?.name : ""),
    );

    const dealId = String(row.event_deal_id || row.current_deal_id || "").trim();
    const cnpjDetails = parseJsonObject(row.contact_cnpj_details);

    rawCandidates.push({
      sourcePriority: SOURCE_PRIORITY[sourceKind],
      sourceKind,
      transferredAtMs: ts.ms,
      transferredAtIso: ts.iso,
      targetOperatorId: targetOpId,
      approvedByOperatorId: actorOpId,
      approvedByName: approverName,
      dealId,
      conversationId: convId,
      extraConversationId: "",
      contactId: row.contact_id ? String(row.contact_id) : "",
      flowId: "",
      clientName: cleanPlaceholderText(row.contact_name),
      phone: cleanPlaceholderText(row.contact_phone),
      companyName:
        cleanPlaceholderText(cnpjDetails.razaoSocial) ||
        cleanPlaceholderText(cnpjDetails.nomeFantasia),
      document:
        cleanPlaceholderText(row.contact_cnpj) || cleanPlaceholderText(row.contact_cpf),
      machineOfInterest: "",
      machineLine: "",
      targetFunnel: cleanPlaceholderText(row.sector_name),
    });
  }

  // 3D. Normalizar candidatos de crm_deals criados por SDR para outro operador
  for (const row of createdDealRows) {
    const dealId = String(row.deal_id || "").trim();
    if (!dealId || dealId.startsWith("deal-rd-")) continue;

    const initialOwnerOpId = resolveOpId(
      String(row.first_transfer_from_op || row.current_deal_operator_id || row.conv_operator_id || ""),
    );
    const creatorOpId = resolveOpId(
      String(row.created_event_operator_id || row.conv_deal_creator_id || ""),
    );
    const normActorType = String(row.created_actor_type || "").trim().toLowerCase();
    const createdOrigin = String(row.created_origin || "").trim().toLowerCase();
    const isExcludedFromRodizio =
      String(row.created_exclude_from_rodizio || "").trim().toLowerCase() === "true" ||
      createdOrigin === "rd_webhook_returning_client";
    const normSource = String(row.source || "").trim().toLowerCase();
    const isAutomatedInbound =
      !isExcludedFromRodizio &&
      (normSource.startsWith("whatsapp sdr") ||
        row.conv_deal_origin === "auto_sdr" ||
        ["rd_marketing", "system", "ai", "webhook", "rodizio"].includes(normActorType));

    if (
      !isEligibleCreatedDealForRodizio({
        strictSdrOnly: true,
        dealId,
        creatorOperatorId: creatorOpId,
        initialOwnerOperatorId: initialOwnerOpId,
        isAutomatedInbound,
        sdrOperatorIds,
        excludeFromRodizio: isExcludedFromRodizio,
        createdOrigin,
      })
    ) {
      continue;
    }

    const ts = parseTimestampMs(row.deal_created_at);
    if (!ts || !isWithinWindow(ts.ms)) continue;

    const cnpjDetails = parseJsonObject(row.contact_cnpj_details);
    const approverName = cleanApprovalActorName(
      row.created_actor_name || (creatorOpId ? canonicalOpsMap.get(creatorOpId)?.name : ""),
    );

    rawCandidates.push({
      sourcePriority: SOURCE_PRIORITY.sdr_crm_creation,
      sourceKind: "sdr_crm_creation",
      transferredAtMs: ts.ms,
      transferredAtIso: ts.iso,
      targetOperatorId: initialOwnerOpId,
      approvedByOperatorId: creatorOpId,
      approvedByName: approverName,
      dealId,
      conversationId: row.conversation_id ? String(row.conversation_id) : "",
      extraConversationId: "",
      contactId: row.contact_id ? String(row.contact_id) : "",
      flowId: "",
      clientName: cleanPlaceholderText(row.contact_name) || cleanPlaceholderText(row.deal_title),
      phone: cleanPlaceholderText(row.contact_phone) || cleanPlaceholderText(row.account_phone),
      companyName:
        cleanPlaceholderText(row.account_name) ||
        cleanPlaceholderText(row.account_trade_name) ||
        cleanPlaceholderText(cnpjDetails.razaoSocial) ||
        cleanPlaceholderText(cnpjDetails.nomeFantasia),
      document:
        cleanPlaceholderText(row.account_doc) ||
        cleanPlaceholderText(row.contact_cnpj) ||
        cleanPlaceholderText(row.contact_cpf),
      machineOfInterest: "",
      machineLine: "",
      targetFunnel: cleanPlaceholderText(row.funnel_name),
    });
  }

  // 4. Consolidar candidatos duplicados da mesma transferência entre Flow / CRM / Chat
  const consolidated = consolidateTransferCandidates(rawCandidates);

  // 5. Enriquecimento em lote: resolver deals faltantes, custom fields (Máquina de Interesse!),
  //    produtos do card, empresas (crm_accounts), status atual da conversa, canal e triagem associada.
  const allConvIds = Array.from(
    new Set(
      consolidated
        .flatMap((c) => [c.conversationId, c.extraConversationId])
        .filter(Boolean),
    ),
  );
  const initialDealIds = new Set(consolidated.map((c) => c.dealId).filter(Boolean));
  const convIdsMissingDeal = Array.from(
    new Set(consolidated.filter((c) => c.conversationId && !c.dealId).map((c) => c.conversationId)),
  );
  const contactIdsMissingDeal = Array.from(
    new Set(
      consolidated
        .filter((c) => !c.dealId && !c.conversationId && c.contactId)
        .map((c) => c.contactId),
    ),
  );

  // 5A. Buscar vínculos conversa -> deal e contato -> deal para preencher 100% dos links de card possíveis
  const [convDealLinkRows, convCtxRows, contactDealLinkRows] = await Promise.all([
    convIdsMissingDeal.length > 0
      ? sql`
          SELECT DISTINCT ON (cd.conversation_id)
            cd.conversation_id,
            cd.deal_id
          FROM crm_conversation_deals cd
          INNER JOIN crm_deals d ON d.tenant_id = cd.tenant_id AND d.id = cd.deal_id
          WHERE cd.tenant_id = ${tenantId}
            AND cd.conversation_id = ANY(${convIdsMissingDeal}::text[])
            AND COALESCE(d.is_test, false) = false
          ORDER BY cd.conversation_id, cd.is_active DESC, cd.created_at DESC
        `
      : Promise.resolve([] as SqlRow[]),
    convIdsMissingDeal.length > 0
      ? sql`
          SELECT conversation_id, current_deal_id
          FROM conversation_deal_contexts
          WHERE tenant_id = ${tenantId}
            AND conversation_id = ANY(${convIdsMissingDeal}::text[])
            AND COALESCE(current_deal_id, '') <> ''
        `
      : Promise.resolve([] as SqlRow[]),
    contactIdsMissingDeal.length > 0
      ? sql`
          SELECT DISTINCT ON (dc.contact_id)
            dc.contact_id,
            dc.deal_id
          FROM crm_deal_contacts dc
          INNER JOIN crm_deals d ON d.tenant_id = dc.tenant_id AND d.id = dc.deal_id
          WHERE dc.tenant_id = ${tenantId}
            AND dc.contact_id = ANY(${contactIdsMissingDeal}::text[])
            AND COALESCE(d.is_test, false) = false
          ORDER BY dc.contact_id, d.created_at DESC
        `
      : Promise.resolve([] as SqlRow[]),
  ]);

  const dealIdByConvFallback = new Map<string, string>();
  for (const r of convCtxRows) {
    if (r.conversation_id && r.current_deal_id) {
      dealIdByConvFallback.set(String(r.conversation_id), String(r.current_deal_id));
    }
  }
  for (const r of convDealLinkRows) {
    if (r.conversation_id && r.deal_id && !dealIdByConvFallback.has(String(r.conversation_id))) {
      dealIdByConvFallback.set(String(r.conversation_id), String(r.deal_id));
    }
  }
  const dealIdByContactFallback = new Map<string, string>();
  for (const r of contactDealLinkRows) {
    if (r.contact_id && r.deal_id) {
      dealIdByContactFallback.set(String(r.contact_id), String(r.deal_id));
    }
  }

  for (const c of consolidated) {
    if (!c.dealId) {
      c.dealId =
        (c.conversationId ? dealIdByConvFallback.get(c.conversationId) : "") ||
        (c.extraConversationId ? dealIdByConvFallback.get(c.extraConversationId) : "") ||
        (c.contactId ? dealIdByContactFallback.get(c.contactId) : "") ||
        "";
    }
    if (c.dealId) initialDealIds.add(c.dealId);
  }

  const allDealIds = Array.from(initialDealIds);

  // 5B. Carregar detalhes completos em lote de deals, produtos, conversas, contatos e triagens associadas
  const [dealDetailRows, dealProductRows, convDetailRows, latestFlowByConvRows] = await Promise.all([
    allDealIds.length > 0
      ? sql`
          SELECT
            d.id,
            d.title,
            d.status,
            d.operator_id,
            d.source AS deal_source,
            d.campaign AS deal_campaign,
            d.utm_source AS deal_utm_source,
            d.utm_campaign AS deal_utm_campaign,
            d.custom_fields,
            d.is_test,
            p.name AS pipeline_name,
            st.name AS stage_name,
            acc.name AS account_name,
            acc.trade_name AS account_trade_name,
            acc.document AS account_doc,
            acc.phone AS account_phone,
            conv_link.conversation_id AS active_conv_id
          FROM crm_deals d
          LEFT JOIN crm_pipelines p ON p.tenant_id = d.tenant_id AND p.id = d.pipeline_id
          LEFT JOIN crm_stages st ON st.tenant_id = d.tenant_id AND st.id = d.stage_id
          LEFT JOIN crm_accounts acc ON acc.tenant_id = d.tenant_id AND acc.id = d.account_id
          LEFT JOIN LATERAL (
            SELECT cd.conversation_id
            FROM crm_conversation_deals cd
            WHERE cd.tenant_id = d.tenant_id AND cd.deal_id = d.id AND cd.is_active = true
            ORDER BY cd.created_at DESC
            LIMIT 1
          ) conv_link ON true
          WHERE d.tenant_id = ${tenantId}
            AND d.id = ANY(${allDealIds}::text[])
        `
      : Promise.resolve([] as SqlRow[]),
    allDealIds.length > 0
      ? sql`
          SELECT deal_id, name
          FROM crm_deal_products
          WHERE tenant_id = ${tenantId}
            AND deal_id = ANY(${allDealIds}::text[])
          ORDER BY created_at ASC
        `
      : Promise.resolve([] as SqlRow[]),
    allConvIds.length > 0
      ? sql`
          SELECT
            conv.id,
            conv.queue_state,
            conv.operator_id,
            conv.whatsapp_connection_id,
            conv.contact_phone,
            conv.contact_id,
            ct.name AS contact_name,
            ct.phone AS contact_phone_primary,
            ct.cnpj AS contact_cnpj,
            ct.cpf AS contact_cpf,
            ct.cnpj_details AS contact_cnpj_details,
            ct.is_test AS contact_is_test,
            acc.name AS contact_account_name,
            acc.trade_name AS contact_account_trade_name,
            acc.document AS contact_account_doc
          FROM conversations conv
          LEFT JOIN contacts ct ON ct.tenant_id = conv.tenant_id AND ct.id = conv.contact_id
          LEFT JOIN crm_accounts acc ON acc.tenant_id = ct.tenant_id AND acc.id = ct.account_id
          WHERE conv.tenant_id = ${tenantId}
            AND conv.id = ANY(${allConvIds}::text[])
        `
      : Promise.resolve([] as SqlRow[]),
    allConvIds.length > 0
      ? sql`
          SELECT DISTINCT ON (fs.conversation_id)
            fs.conversation_id,
            fs.id AS flow_id,
            fs.collected_data,
            fs.metadata
          FROM agent_flow_states fs
          WHERE fs.tenant_id = ${tenantId}
            AND fs.conversation_id = ANY(${allConvIds}::text[])
          ORDER BY fs.conversation_id, fs.last_interaction_at DESC
        `
      : Promise.resolve([] as SqlRow[]),
  ]);

  const dealById = new Map<string, SqlRow>();
  for (const r of dealDetailRows) {
    dealById.set(String(r.id), r);
  }

  const productsByDealId = new Map<string, string[]>();
  for (const r of dealProductRows) {
    const did = String(r.deal_id || "");
    const pname = String(r.name || "").trim();
    if (!did || !pname) continue;
    const list = productsByDealId.get(did) || [];
    if (!list.includes(pname)) list.push(pname);
    productsByDealId.set(did, list);
  }

  const convById = new Map<string, SqlRow>();
  for (const r of convDetailRows) {
    convById.set(String(r.id), r);
  }

  const latestFlowByConvId = new Map<string, SqlRow>();
  for (const r of latestFlowByConvRows) {
    latestFlowByConvId.set(String(r.conversation_id), r);
  }

  const cwrFieldDefs: DealFieldDefLite[] = dealCustomFieldRows.map((r) => ({
    id: String(r.id),
    name: String(r.name || ""),
    options: r.options,
  }));
  const mktSettings = mktSettingsRows[0]
    ? {
        semi_personnalite_field_id: mktSettingsRows[0].semi_personnalite_field_id
          ? String(mktSettingsRows[0].semi_personnalite_field_id)
          : null,
        machine_interest_field_id: mktSettingsRows[0].machine_interest_field_id
          ? String(mktSettingsRows[0].machine_interest_field_id)
          : null,
      }
    : null;

  // 6. Construir registros finais enriquecidos e aplicar filtros solicitados
  const normalizedSearch = normalizeRodizioPolicyText(filters.search || "");
  const filterSectorNorm = normalizeRodizioPolicyText(filters.sectorKey || "");
  const filterOperatorId = filters.operatorId ? resolveOpId(filters.operatorId) : "";
  const filterApproverId = filters.approvedByOperatorId
    ? resolveOpId(filters.approvedByOperatorId)
    : "";

  const transfers: RodizioTransferRecord[] = [];
  const allSectorsSeen = new Map<string, string>();
  const allApproversSeen = new Map<string, string>();

  for (const c of consolidated) {
    const deal = c.dealId ? dealById.get(c.dealId) : undefined;
    const effectiveConvId =
      c.conversationId ||
      c.extraConversationId ||
      (deal?.active_conv_id ? String(deal.active_conv_id) : "");
    const conv = effectiveConvId ? convById.get(effectiveConvId) : undefined;
    const fallbackFlow = effectiveConvId ? latestFlowByConvId.get(effectiveConvId) : undefined;

    // Filtrar contatos/negociações de teste quando includeTestContacts === false
    if (!filters.includeTestContacts) {
      if (deal?.is_test === true || conv?.contact_is_test === true) {
        continue;
      }
    }

    const targetOpMeta = canonicalOpsMap.get(c.targetOperatorId);
    const targetOperatorName = targetOpMeta?.name || "Operador";
    const targetOperatorEmail = targetOpMeta?.email || "";
    const targetSectorKey = targetOpMeta?.sectorKey || "outros";
    const targetSectorLabel = targetOpMeta?.sectorLabel || "Outros";

    const approverId = c.approvedByOperatorId || "";
    const approverName =
      cleanApprovalActorName(c.approvedByName) ||
      (approverId ? canonicalOpsMap.get(approverId)?.name || "" : "") ||
      (c.sourceKind === "automated_triage" ? `${persona.name} (Automático)` : "Não identificado");

    allSectorsSeen.set(targetSectorKey, targetSectorLabel);
    if (approverId || approverName) {
      allApproversSeen.set(approverId || `name:${approverName}`, approverName);
    }

    // Canal da conversa
    const channelInfo = resolveConversationChannelLabel(
      effectiveConvId || null,
      conv?.whatsapp_connection_id ? String(conv.whatsapp_connection_id) : null,
    );

    // Extrair Máquina de Interesse + Linha (cascata: Triagem -> Campo CWR do Card -> Catálogo -> Produtos do Card)
    const dealCustomFields = parseJsonObject(deal?.custom_fields);
    const cwrProjection = deal
      ? extractDealCwrProjection(dealCustomFields, cwrFieldDefs, mktSettings)
      : { machine_line: null, machine_of_interest: null };

    let flowMachine = c.machineOfInterest;
    let flowLine = c.machineLine;
    let flowCompany = c.companyName;
    let flowClient = c.clientName;
    let flowDoc = c.document;
    let flowFunnel = c.targetFunnel;

    if (fallbackFlow) {
      const fbCollected = parseJsonObject(fallbackFlow.collected_data);
      const fbMeta = parseJsonObject(fallbackFlow.metadata);
      const fbApproved = parseJsonObject(fbMeta.triageAccuracy?.approvedOutcome);
      const fbMachineDec = parseJsonObject(fbMeta.machineDecision);
      if (!flowMachine) {
        const catId = String(fbMachineDec.machineId || "").trim();
        flowMachine =
          cleanPlaceholderText(fbApproved.machineOfInterest) ||
          extractCollectedFieldValue(fbCollected, [
            "MÁQUINA / PEÇA / INTERESSE",
            "MAQUINA / PECA / INTERESSE",
            "MÁQUINA DE INTERESSE",
            "maquina",
          ]) ||
          (catId ? catalogNameById.get(catId) || "" : "");
      }
      if (!flowLine) {
        const rawFbLine =
          cleanPlaceholderText(fbApproved.semiPersonnalite) ||
          cleanPlaceholderText(fbMachineDec.line);
        flowLine =
          rawFbLine === "SEMI-INDUSTRIAL"
            ? "Semi"
            : rawFbLine === "PERSONNALITE"
              ? "Personnalité"
              : rawFbLine;
      }
      if (!flowCompany) {
        const fbReceita = parseJsonObject(fbCollected._RECEITA_FEDERAL);
        flowCompany =
          extractCollectedFieldValue(fbCollected, ["EMPRESA", "empresa"]) ||
          cleanPlaceholderText(fbReceita.razaoSocial);
      }
      if (!flowClient) {
        flowClient = extractCollectedFieldValue(fbCollected, ["NOME COMPLETO", "nome"]);
      }
      if (!flowDoc) {
        flowDoc = extractCollectedFieldValue(fbCollected, ["CNPJ OU CPF", "CNPJ", "CPF"]);
      }
      if (!flowFunnel) {
        flowFunnel =
          cleanPlaceholderText(fbApproved.targetFunnel) ||
          cleanPlaceholderText(fbMeta.targetFunnel) ||
          extractCollectedFieldValue(fbCollected, ["SETOR / FUNIL DE DESTINO"]);
      }
    }

    const dealProductsText = c.dealId ? (productsByDealId.get(c.dealId) || []).join(", ") : "";
    const machineOfInterest =
      cleanPlaceholderText(flowMachine) ||
      cleanPlaceholderText(cwrProjection.machine_of_interest) ||
      cleanPlaceholderText(dealProductsText);

    const machineLine =
      cleanPlaceholderText(cwrProjection.machine_line) || cleanPlaceholderText(flowLine);

    const convCnpjDetails = parseJsonObject(conv?.contact_cnpj_details);
    const companyName =
      cleanPlaceholderText(deal?.account_name) ||
      cleanPlaceholderText(deal?.account_trade_name) ||
      cleanPlaceholderText(conv?.contact_account_name) ||
      cleanPlaceholderText(conv?.contact_account_trade_name) ||
      cleanPlaceholderText(flowCompany) ||
      cleanPlaceholderText(convCnpjDetails.razaoSocial) ||
      cleanPlaceholderText(convCnpjDetails.nomeFantasia);

    const clientName =
      cleanPlaceholderText(flowClient) ||
      cleanPlaceholderText(conv?.contact_name) ||
      cleanPlaceholderText(deal?.title) ||
      "Cliente";

    const phoneRaw =
      cleanPlaceholderText(c.phone) ||
      cleanPlaceholderText(conv?.contact_phone_primary) ||
      cleanPlaceholderText(conv?.contact_phone) ||
      cleanPlaceholderText(deal?.account_phone);

    const document =
      cleanPlaceholderText(deal?.account_doc) ||
      cleanPlaceholderText(conv?.contact_account_doc) ||
      cleanPlaceholderText(conv?.contact_cnpj) ||
      cleanPlaceholderText(conv?.contact_cpf) ||
      cleanPlaceholderText(flowDoc);

    const dealTitle = cleanPlaceholderText(deal?.title);
    const dealSource =
      cleanPlaceholderText(deal?.deal_source) || cleanPlaceholderText(deal?.deal_utm_source);
    const dealCampaign =
      cleanPlaceholderText(deal?.deal_campaign) || cleanPlaceholderText(deal?.deal_utm_campaign);
    const dealPipelineName = cleanPlaceholderText(deal?.pipeline_name);
    const dealStageName = cleanPlaceholderText(deal?.stage_name);
    const dealStatus = deal?.status ? String(deal.status) : "";
    const dealStatusLabel = dealStatus ? formatDealStatusLabel(dealStatus) : "";

    const currentQueueState = conv?.queue_state ? String(conv.queue_state) : "";
    const currentQueueStateLabel = formatQueueStatePtBr(currentQueueState);
    const currentConvOpId = conv?.operator_id ? resolveOpId(String(conv.operator_id)) : "";
    const currentOperatorName = currentConvOpId
      ? canonicalOpsMap.get(currentConvOpId)?.name || ""
      : "";

    const dealPath = c.dealId
      ? `/crm/deals/${encodeURIComponent(c.dealId)}?from=valentina`
      : "";
    const convPath = effectiveConvId ? `/chat/${encodeURIComponent(effectiveConvId)}` : "";
    const triagePath = effectiveConvId
      ? `/ia/sdr?conversationId=${encodeURIComponent(effectiveConvId)}`
      : "";

    const dealUrl = dealPath ? (appOrigin ? `${appOrigin}${dealPath}` : dealPath) : "";
    const conversationUrl = convPath ? (appOrigin ? `${appOrigin}${convPath}` : convPath) : "";
    const triageUrl = triagePath ? (appOrigin ? `${appOrigin}${triagePath}` : triagePath) : "";

    const brt = formatUtcIsoToBrtParts(c.transferredAtIso);
    const record: RodizioTransferRecord = {
      id: `${c.targetOperatorId}:${effectiveConvId || c.dealId || c.contactId}:${c.transferredAtMs}`,
      transferredAtIso: c.transferredAtIso,
      transferredAtBrt: brt.full,
      dateBrt: brt.date,
      timeBrt: brt.time,
      clientName,
      phone: phoneRaw,
      phoneFormatted: formatPhoneBrReadable(phoneRaw),
      companyName,
      document,
      machineOfInterest,
      machineLine,
      targetOperatorId: c.targetOperatorId,
      targetOperatorName,
      targetOperatorEmail,
      targetSectorKey,
      targetSectorLabel,
      targetFunnel: cleanPlaceholderText(flowFunnel) || dealPipelineName || targetSectorLabel,
      approvedByOperatorId: approverId,
      approvedByName: approverName,
      sourceKind: c.sourceKind,
      sourceKindLabel: formatSourceKindLabel(c.sourceKind),
      channel: channelInfo.code,
      channelLabel: channelInfo.label,
      currentQueueState,
      currentQueueStateLabel,
      currentOperatorName,
      dealId: c.dealId,
      dealTitle,
      dealSource,
      dealCampaign,
      dealPipelineName,
      dealStageName,
      dealStatus,
      dealStatusLabel,
      dealUrl,
      conversationId: effectiveConvId,
      conversationUrl,
      triageUrl,
      contactId: c.contactId || (conv?.contact_id ? String(conv.contact_id) : ""),
      flowId: c.flowId || (fallbackFlow?.flow_id ? String(fallbackFlow.flow_id) : ""),
    };

    // Aplicar filtros finos (Setor, Operador Destino, SDR Aprovador, Canal, Busca)
    if (filterSectorNorm) {
      const recSecKeyNorm = normalizeRodizioPolicyText(record.targetSectorKey);
      const recSecLabelNorm = normalizeRodizioPolicyText(record.targetSectorLabel);
      if (recSecKeyNorm !== filterSectorNorm && recSecLabelNorm !== filterSectorNorm) {
        continue;
      }
    }
    if (filterOperatorId && record.targetOperatorId !== filterOperatorId) {
      continue;
    }
    if (filterApproverId && record.approvedByOperatorId !== filterApproverId) {
      continue;
    }
    if (filters.channel && filters.channel !== "all" && record.channel !== filters.channel) {
      continue;
    }
    if (normalizedSearch) {
      const haystack = normalizeRodizioPolicyText(
        [
          record.clientName,
          record.phone,
          record.phoneFormatted,
          record.companyName,
          record.document,
          record.machineOfInterest,
          record.machineLine,
          record.targetOperatorName,
          record.targetSectorLabel,
          record.approvedByName,
          record.dealSource,
          record.dealCampaign,
          record.dealTitle,
          record.dealId,
          record.conversationId,
        ].join(" "),
      );
      if (!haystack.includes(normalizedSearch)) continue;
    }

    transfers.push(record);
  }

  // 7. Agregações definitivas (Por Operador, Por Setor, Por SDR Aprovador, Por Dia)
  const leadIdentityKey = (r: RodizioTransferRecord): string =>
    r.contactId || r.conversationId || r.dealId || `${r.phone || r.clientName}`;

  const totalTransfers = transfers.length;
  const globalUniqueLeads = new Set(transfers.map(leadIdentityKey));

  // 7A. Por Operador (inclui TODOS que receberam transferências no período + operadores ativos do rodízio quando sem filtro específico)
  const opAggMap = new Map<
    string,
    {
      meta: CanonicalOperatorMeta;
      totalTransfers: number;
      uniqueLeads: Set<string>;
      viaPanelApproval: number;
      viaDirectSdr: number;
      viaOther: number;
      currentlyInAttendance: number;
      currentlyFinalized: number;
      withDealCount: number;
      withMachineCount: number;
    }
  >();

  // Semear operadores ativos no rodízio (para aparecerem com 0 no resumo executivo se estiverem dentro dos filtros)
  for (const op of canonicalOpsMap.values()) {
    if (!op.isInFlow) continue;
    if (filterOperatorId && op.id !== filterOperatorId) continue;
    if (
      filterSectorNorm &&
      normalizeRodizioPolicyText(op.sectorKey) !== filterSectorNorm &&
      normalizeRodizioPolicyText(op.sectorLabel) !== filterSectorNorm
    ) {
      continue;
    }
    opAggMap.set(op.id, {
      meta: op,
      totalTransfers: 0,
      uniqueLeads: new Set<string>(),
      viaPanelApproval: 0,
      viaDirectSdr: 0,
      viaOther: 0,
      currentlyInAttendance: 0,
      currentlyFinalized: 0,
      withDealCount: 0,
      withMachineCount: 0,
    });
  }

  for (const t of transfers) {
    let agg = opAggMap.get(t.targetOperatorId);
    if (!agg) {
      const meta: CanonicalOperatorMeta = canonicalOpsMap.get(t.targetOperatorId) || {
        id: t.targetOperatorId,
        name: t.targetOperatorName,
        email: t.targetOperatorEmail,
        dbSectorName: t.targetSectorLabel,
        rawArea: null,
        allowedSubflows: null,
        sectorKey: t.targetSectorKey,
        sectorLabel: t.targetSectorLabel,
        compensation: 0,
        isParticipating: false,
        isOnLeave: false,
        isPenalized: false,
        isInFlow: false,
        rodizioStatus: "Fora da Escala Atual",
      };
      agg = {
        meta,
        totalTransfers: 0,
        uniqueLeads: new Set<string>(),
        viaPanelApproval: 0,
        viaDirectSdr: 0,
        viaOther: 0,
        currentlyInAttendance: 0,
        currentlyFinalized: 0,
        withDealCount: 0,
        withMachineCount: 0,
      };
      opAggMap.set(t.targetOperatorId, agg);
    }

    agg.totalTransfers += 1;
    agg.uniqueLeads.add(leadIdentityKey(t));
    if (t.sourceKind === "sdr_panel_approval") agg.viaPanelApproval += 1;
    else if (
      t.sourceKind === "sdr_chat_transfer" ||
      t.sourceKind === "sdr_crm_transfer" ||
      t.sourceKind === "sdr_crm_creation"
    ) {
      agg.viaDirectSdr += 1;
    } else {
      agg.viaOther += 1;
    }

    if (t.currentQueueState === "meus") agg.currentlyInAttendance += 1;
    else if (t.currentQueueState === "finalizados") agg.currentlyFinalized += 1;

    if (t.dealId) agg.withDealCount += 1;
    if (t.machineOfInterest) agg.withMachineCount += 1;
  }

  const byOperator: RodizioTransferOperatorSummary[] = Array.from(opAggMap.values())
    .map((agg) => ({
      operatorId: agg.meta.id,
      operatorName: agg.meta.name,
      operatorEmail: agg.meta.email,
      sectorKey: agg.meta.sectorKey,
      sectorLabel: agg.meta.sectorLabel,
      totalTransfers: agg.totalTransfers,
      uniqueLeads: agg.uniqueLeads.size,
      sharePct:
        totalTransfers > 0 ? Number(((agg.totalTransfers / totalTransfers) * 100).toFixed(1)) : 0,
      viaPanelApproval: agg.viaPanelApproval,
      viaDirectSdr: agg.viaDirectSdr,
      viaOther: agg.viaOther,
      currentlyInAttendance: agg.currentlyInAttendance,
      currentlyFinalized: agg.currentlyFinalized,
      withDealCount: agg.withDealCount,
      withMachineCount: agg.withMachineCount,
      rodizioStatus: agg.meta.rodizioStatus,
      compensation: agg.meta.compensation,
      isInCurrentFlow: agg.meta.isInFlow,
    }))
    .sort(
      (a, b) =>
        b.totalTransfers - a.totalTransfers ||
        a.sectorLabel.localeCompare(b.sectorLabel, "pt-BR") ||
        a.operatorName.localeCompare(b.operatorName, "pt-BR"),
    );

  // 7B. Por Setor
  const sectorAggMap = new Map<
    string,
    {
      sectorKey: string;
      sectorLabel: string;
      operators: Set<string>;
      totalTransfers: number;
      uniqueLeads: Set<string>;
    }
  >();
  for (const t of transfers) {
    let sec = sectorAggMap.get(t.targetSectorKey);
    if (!sec) {
      sec = {
        sectorKey: t.targetSectorKey,
        sectorLabel: t.targetSectorLabel,
        operators: new Set<string>(),
        totalTransfers: 0,
        uniqueLeads: new Set<string>(),
      };
      sectorAggMap.set(t.targetSectorKey, sec);
    }
    sec.operators.add(t.targetOperatorId);
    sec.totalTransfers += 1;
    sec.uniqueLeads.add(leadIdentityKey(t));
  }
  const bySector: RodizioTransferSectorSummary[] = Array.from(sectorAggMap.values())
    .map((s) => ({
      sectorKey: s.sectorKey,
      sectorLabel: s.sectorLabel,
      operatorsCount: s.operators.size,
      totalTransfers: s.totalTransfers,
      uniqueLeads: s.uniqueLeads.size,
      sharePct:
        totalTransfers > 0 ? Number(((s.totalTransfers / totalTransfers) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.totalTransfers - a.totalTransfers || a.sectorLabel.localeCompare(b.sectorLabel, "pt-BR"));

  // 7C. Por SDR Aprovador
  const approverAggMap = new Map<
    string,
    {
      approverId: string;
      approverName: string;
      totalTransfers: number;
      viaPanelApproval: number;
      viaDirectTransfer: number;
      uniqueLeads: Set<string>;
      sectorCounts: Map<string, number>;
      targetOperators: Set<string>;
    }
  >();
  for (const t of transfers) {
    const key = t.approvedByOperatorId || `name:${t.approvedByName}`;
    let ap = approverAggMap.get(key);
    if (!ap) {
      ap = {
        approverId: t.approvedByOperatorId,
        approverName: t.approvedByName,
        totalTransfers: 0,
        viaPanelApproval: 0,
        viaDirectTransfer: 0,
        uniqueLeads: new Set<string>(),
        sectorCounts: new Map<string, number>(),
        targetOperators: new Set<string>(),
      };
      approverAggMap.set(key, ap);
    }
    ap.totalTransfers += 1;
    if (t.sourceKind === "sdr_panel_approval") ap.viaPanelApproval += 1;
    else ap.viaDirectTransfer += 1;
    ap.uniqueLeads.add(leadIdentityKey(t));
    ap.sectorCounts.set(t.targetSectorLabel, (ap.sectorCounts.get(t.targetSectorLabel) || 0) + 1);
    ap.targetOperators.add(t.targetOperatorId);
  }
  const byApprover: RodizioTransferApproverSummary[] = Array.from(approverAggMap.values())
    .map((a) => {
      let topSectorLabel = "—";
      let topCount = -1;
      for (const [secLabel, cnt] of a.sectorCounts.entries()) {
        if (cnt > topCount) {
          topCount = cnt;
          topSectorLabel = secLabel;
        }
      }
      return {
        approverId: a.approverId,
        approverName: a.approverName,
        totalTransfers: a.totalTransfers,
        viaPanelApproval: a.viaPanelApproval,
        viaDirectTransfer: a.viaDirectTransfer,
        uniqueLeads: a.uniqueLeads.size,
        sharePct:
          totalTransfers > 0 ? Number(((a.totalTransfers / totalTransfers) * 100).toFixed(1)) : 0,
        topSectorLabel,
        distinctTargetOperators: a.targetOperators.size,
      };
    })
    .sort((a, b) => b.totalTransfers - a.totalTransfers || a.approverName.localeCompare(b.approverName, "pt-BR"));

  // 7D. Evolução Diária (consolidada + detalhamento completo por Operador e Setor)
  const dayAggMap = new Map<
    string,
    {
      dateBrt: string;
      dateYmd: string;
      totalTransfers: number;
      uniqueLeads: Set<string>;
      viaPanelApproval: number;
      viaDirectSdr: number;
      viaOther: number;
      sectors: Map<string, { label: string; count: number }>;
      operators: Map<string, RodizioTransferDailyOperatorCount>;
    }
  >();
  for (const t of transfers) {
    const ymd = t.dateBrt ? t.dateBrt.split("/").reverse().join("-") : "0000-00-00";
    let d = dayAggMap.get(ymd);
    if (!d) {
      d = {
        dateBrt: t.dateBrt || ymd,
        dateYmd: ymd,
        totalTransfers: 0,
        uniqueLeads: new Set<string>(),
        viaPanelApproval: 0,
        viaDirectSdr: 0,
        viaOther: 0,
        sectors: new Map<string, { label: string; count: number }>(),
        operators: new Map<string, RodizioTransferDailyOperatorCount>(),
      };
      dayAggMap.set(ymd, d);
    }
    d.totalTransfers += 1;
    d.uniqueLeads.add(leadIdentityKey(t));
    if (t.sourceKind === "sdr_panel_approval") d.viaPanelApproval += 1;
    else if (
      t.sourceKind === "sdr_chat_transfer" ||
      t.sourceKind === "sdr_crm_transfer" ||
      t.sourceKind === "sdr_crm_creation"
    ) {
      d.viaDirectSdr += 1;
    } else {
      d.viaOther += 1;
    }

    const secEntry = d.sectors.get(t.targetSectorKey);
    if (secEntry) secEntry.count += 1;
    else d.sectors.set(t.targetSectorKey, { label: t.targetSectorLabel, count: 1 });

    const opEntry = d.operators.get(t.targetOperatorId);
    if (opEntry) {
      opEntry.count += 1;
    } else {
      d.operators.set(t.targetOperatorId, {
        operatorId: t.targetOperatorId,
        operatorName: t.targetOperatorName,
        sectorKey: t.targetSectorKey,
        sectorLabel: t.targetSectorLabel,
        count: 1,
      });
    }
  }
  const byDay: RodizioTransferDailySummary[] = Array.from(dayAggMap.values())
    .sort((a, b) => a.dateYmd.localeCompare(b.dateYmd))
    .map((d) => {
      const dayOps = Array.from(d.operators.values()).sort(
        (a, b) => b.count - a.count || a.operatorName.localeCompare(b.operatorName, "pt-BR"),
      );
      const daySectors = Array.from(d.sectors.values()).sort(
        (a, b) => b.count - a.count || a.label.localeCompare(b.label, "pt-BR"),
      );
      const topOp = dayOps[0];
      const topSec = daySectors[0];
      return {
        dateBrt: d.dateBrt,
        dateYmd: d.dateYmd,
        weekdayPt: getWeekdayPtBr(d.dateYmd),
        totalTransfers: d.totalTransfers,
        uniqueLeads: d.uniqueLeads.size,
        viaPanelApproval: d.viaPanelApproval,
        viaDirectSdr: d.viaDirectSdr,
        viaOther: d.viaOther,
        sectorsCount: d.sectors.size,
        operatorsCount: dayOps.length,
        topOperatorLabel: topOp ? `${topOp.operatorName} (${topOp.count})` : "—",
        topSectorLabel: topSec ? `${topSec.label} (${topSec.count})` : "—",
        byOperator: dayOps,
        operatorsBreakdownText: dayOps.map((o) => `${o.operatorName} (${o.count})`).join(" · ") || "—",
      };
    });

  // 7E. KPIs Globais
  let viaPanelApproval = 0;
  let viaDirectSdr = 0;
  let viaOther = 0;
  let currentlyInAttendance = 0;
  let currentlyFinalized = 0;
  let currentlyQueueOrBot = 0;
  let withDealCount = 0;
  let withMachineCount = 0;
  let withCompanyCount = 0;

  for (const t of transfers) {
    if (t.sourceKind === "sdr_panel_approval") viaPanelApproval += 1;
    else if (
      t.sourceKind === "sdr_chat_transfer" ||
      t.sourceKind === "sdr_crm_transfer" ||
      t.sourceKind === "sdr_crm_creation"
    ) {
      viaDirectSdr += 1;
    } else {
      viaOther += 1;
    }

    if (t.currentQueueState === "meus") currentlyInAttendance += 1;
    else if (t.currentQueueState === "finalizados") currentlyFinalized += 1;
    else currentlyQueueOrBot += 1;

    if (t.dealId) withDealCount += 1;
    if (t.machineOfInterest) withMachineCount += 1;
    if (t.companyName) withCompanyCount += 1;
  }

  const distinctOperatorsWithTransfers = byOperator.filter((o) => o.totalTransfers > 0).length;

  return {
    tenantId,
    aiPersonaName: persona.name,
    companyName: persona.company,
    periodLabel: timeWindow.periodLabel,
    dateFrom: timeWindow.dateFromYmd,
    dateTo: timeWindow.dateToYmd,
    transferScope: filters.transferScope,
    strictSdrPolicy: strictSdrOnly,
    appOrigin,
    generatedAtIso: now.toISOString(),
    generatedAtBrt: formatUtcIsoToBrtParts(now).full,
    summary: {
      totalTransfers,
      uniqueLeads: globalUniqueLeads.size,
      distinctOperators: distinctOperatorsWithTransfers,
      distinctSectors: bySector.length,
      distinctApprovers: byApprover.length,
      viaPanelApproval,
      viaDirectSdr,
      viaOther,
      currentlyInAttendance,
      currentlyFinalized,
      currentlyQueueOrBot,
      withDealCount,
      withDealPct: totalTransfers > 0 ? Number(((withDealCount / totalTransfers) * 100).toFixed(1)) : 0,
      withMachineCount,
      withMachinePct:
        totalTransfers > 0 ? Number(((withMachineCount / totalTransfers) * 100).toFixed(1)) : 0,
      withCompanyCount,
      xlsxAllowed: totalTransfers <= RODIZIO_TRANSFERS_XLSX_MAX_ROWS,
      xlsxMaxRows: RODIZIO_TRANSFERS_XLSX_MAX_ROWS,
    },
    byOperator,
    bySector,
    byApprover,
    byDay,
    transfers,
  };
}

export async function previewRodizioTransfersReport(
  tenantId: string,
  rawFilters: Partial<RodizioTransfersReportFilters>,
  options: { sql?: ReportSqlClient; request?: Request; now?: Date } = {},
): Promise<RodizioTransfersPreviewResult> {
  const dataset = await buildRodizioTransfersReportDataset(tenantId, rawFilters, options);

  const sectorOptionsMap = new Map<string, string>();
  for (const op of dataset.byOperator) {
    sectorOptionsMap.set(op.sectorKey, op.sectorLabel);
  }
  for (const sec of dataset.bySector) {
    sectorOptionsMap.set(sec.sectorKey, sec.sectorLabel);
  }

  const approverOptionsMap = new Map<string, string>();
  for (const ap of dataset.byApprover) {
    if (ap.approverId) approverOptionsMap.set(ap.approverId, ap.approverName);
  }

  return {
    tenantId: dataset.tenantId,
    aiPersonaName: dataset.aiPersonaName,
    periodLabel: dataset.periodLabel,
    dateFrom: dataset.dateFrom,
    dateTo: dataset.dateTo,
    transferScope: dataset.transferScope,
    strictSdrPolicy: dataset.strictSdrPolicy,
    summary: dataset.summary,
    byOperator: dataset.byOperator,
    bySector: dataset.bySector,
    byApprover: dataset.byApprover,
    sampleTransfers: dataset.transfers.slice(0, 25),
    availableSectors: Array.from(sectorOptionsMap.entries())
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "pt-BR")),
    availableApprovers: Array.from(approverOptionsMap.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
  };
}

// ─── Exportação ExcelJS Executiva (.xlsx) ───────────────────────────────────

const SECTOR_BADGE_COLORS: Record<string, { bg: string; fg: string }> = {
  personalite: { bg: "FFFCE7F3", fg: "FF9D174D" },
  maquinas: { bg: "FFDBEAFE", fg: "FF1E40AF" },
  pecas: { bg: "FFFEE2E2", fg: "FF991B1B" },
  "pos venda": { bg: "FFFEF3C7", fg: "FF92400E" },
  suporte_tecnico: { bg: "FFE0F2FE", fg: "FF075985" },
  financeiro: { bg: "FFD1FAE5", fg: "FF065F46" },
  sdr: { bg: "FFEDE9FE", fg: "FF5B21B6" },
  projetos: { bg: "FFE0E7FF", fg: "FF3730A3" },
};

function getSectorBadgeColors(sectorKey: string): { bg: string; fg: string } {
  return SECTOR_BADGE_COLORS[sectorKey] || { bg: "FFF1F5F9", fg: "FF334155" };
}

function getQueueStateColors(queueState: string): { bg: string; fg: string } {
  switch (queueState) {
    case "meus":
      return { bg: "FFD1FAE5", fg: "FF065F46" };
    case "finalizados":
      return { bg: "FFF1F5F9", fg: "FF475569" };
    case "fila":
      return { bg: "FFFEF3C7", fg: "FF92400E" };
    case "automacao":
      return { bg: "FFEDE9FE", fg: "FF5B21B6" };
    default:
      return { bg: "FFF8FAFC", fg: "FF64748B" };
  }
}

function getDealStatusColors(status: string): { bg: string; fg: string } {
  switch (status) {
    case "won":
      return { bg: "FFD1FAE5", fg: "FF065F46" };
    case "lost":
      return { bg: "FFFEE2E2", fg: "FF991B1B" };
    case "paused":
      return { bg: "FFFEF3C7", fg: "FF92400E" };
    case "open":
      return { bg: "FFDBEAFE", fg: "FF1E40AF" };
    default:
      return { bg: "FFF8FAFC", fg: "FF64748B" };
  }
}

export async function generateRodizioTransfersXlsxBuffer(
  dataset: RodizioTransfersReportDataset,
  generatedByName: string,
): Promise<Buffer> {
  if (!dataset.summary.xlsxAllowed) {
    throw new RodizioTransfersReportLimitError(
      dataset.summary.totalTransfers,
      dataset.summary.xlsxMaxRows,
    );
  }

  const ExcelJSImport = await import("exceljs");
  const ExcelJSModule = (
    "default" in ExcelJSImport && ExcelJSImport.default ? ExcelJSImport.default : ExcelJSImport
  ) as typeof ExcelJS;
  const wb = new ExcelJSModule.Workbook();
  wb.creator = `${dataset.companyName} — ${dataset.aiPersonaName}`;
  wb.created = new Date();
  wb.modified = new Date();

  const thinBorder = {
    top: { style: "thin" as const, color: { argb: "FFE2E8F0" } },
    left: { style: "thin" as const, color: { argb: "FFE2E8F0" } },
    bottom: { style: "thin" as const, color: { argb: "FFE2E8F0" } },
    right: { style: "thin" as const, color: { argb: "FFE2E8F0" } },
  };
  const totalBorder = {
    top: { style: "medium" as const, color: { argb: "FF1E3A5F" } },
    left: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    bottom: { style: "double" as const, color: { argb: "FF1E3A5F" } },
    right: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
  };

  const scopeLabel =
    dataset.transferScope === "sdr_and_panel"
      ? "Transferências SDR e Aprovações do Painel SDR"
      : "Todas as Transferências (SDR, Painel e Operação)";

  const styleBanner = (
    ws: ExcelJS.Worksheet,
    lastColLetter: string,
    title: string,
    subtitle: string,
  ) => {
    ws.mergeCells(`A1:${lastColLetter}1`);
    const titleCell = ws.getCell("A1");
    titleCell.value = title;
    titleCell.font = { name: "Calibri", size: 15, bold: true, color: { argb: "FFFFFFFF" } };
    titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
    titleCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(1).height = 34;

    ws.mergeCells(`A2:${lastColLetter}2`);
    const subCell = ws.getCell("A2");
    subCell.value = subtitle;
    subCell.font = { name: "Calibri", size: 10, italic: true, color: { argb: "FFCBD5E1" } };
    subCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    subCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(2).height = 22;
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // ABA 1: RESUMO EXECUTIVO
  // ═══════════════════════════════════════════════════════════════════════════
  const wsSummary = wb.addWorksheet("Resumo Executivo", {
    views: [{ state: "frozen", ySplit: 2, showGridLines: true }],
    properties: { tabColor: { argb: "FF1E3A5F" } },
  });

  styleBanner(
    wsSummary,
    "M",
    `RELATÓRIO DE TRANSFERÊNCIAS DO RODÍZIO — ${dataset.companyName.toUpperCase()} (${dataset.aiPersonaName})`,
    `Período: ${dataset.periodLabel}  •  Escopo: ${scopeLabel}  •  Gerado em ${dataset.generatedAtBrt} (BRT) por ${generatedByName}`,
  );

  wsSummary.getRow(3).height = 10;

  // Faixa de 6 Cards KPI (linhas 4 e 5)
  const kpiCards: Array<{
    startCol: string;
    endCol: string;
    label: string;
    value: string | number;
    accent: string;
    bg: string;
    fg: string;
  }> = [
    {
      startCol: "A",
      endCol: "B",
      label: "TRANSFERÊNCIAS NO PERÍODO",
      value: dataset.summary.totalTransfers,
      accent: "FF2563EB",
      bg: "FFEFF6FF",
      fg: "FF1E3A8A",
    },
    {
      startCol: "C",
      endCol: "D",
      label: "LEADS ÚNICOS TRANSFERIDOS",
      value: dataset.summary.uniqueLeads,
      accent: "FF7C3AED",
      bg: "FFF5F3FF",
      fg: "FF4C1D95",
    },
    {
      startCol: "E",
      endCol: "F",
      label: "VIA PAINEL SDR (APROVADAS)",
      value: dataset.summary.viaPanelApproval,
      accent: "FF059669",
      bg: "FFECFDF5",
      fg: "FF065F46",
    },
    {
      startCol: "G",
      endCol: "H",
      label: "TRANSF. DIRETA SDR",
      value: dataset.summary.viaDirectSdr,
      accent: "FFD97706",
      bg: "FFFFFBEB",
      fg: "FF92400E",
    },
    {
      startCol: "I",
      endCol: "J",
      label: "OPERADORES / SETORES",
      value: `${dataset.summary.distinctOperators} ops · ${dataset.summary.distinctSectors} set.`,
      accent: "FFDB2777",
      bg: "FFFDF2F8",
      fg: "FF831843",
    },
    {
      startCol: "K",
      endCol: "M",
      label: "COBERTURA CRM · MÁQUINA",
      value: `${dataset.summary.withDealPct}% CRM · ${dataset.summary.withMachinePct}% Máq.`,
      accent: "FF0284C7",
      bg: "FFF0F9FF",
      fg: "FF0C4A6E",
    },
  ];

  wsSummary.getRow(4).height = 20;
  wsSummary.getRow(5).height = 30;

  for (const card of kpiCards) {
    wsSummary.mergeCells(`${card.startCol}4:${card.endCol}4`);
    wsSummary.mergeCells(`${card.startCol}5:${card.endCol}5`);

    const labelCell = wsSummary.getCell(`${card.startCol}4`);
    labelCell.value = card.label;
    labelCell.font = { name: "Calibri", size: 8.5, bold: true, color: { argb: card.fg } };
    labelCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: card.bg } };
    labelCell.alignment = { vertical: "middle", horizontal: "center" };
    labelCell.border = {
      top: { style: "thick", color: { argb: card.accent } },
      left: { style: "thin", color: { argb: "FFE2E8F0" } },
      right: { style: "thin", color: { argb: "FFE2E8F0" } },
    };

    const valCell = wsSummary.getCell(`${card.startCol}5`);
    valCell.value = card.value;
    valCell.font = { name: "Calibri", size: 15, bold: true, color: { argb: card.fg } };
    valCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: card.bg } };
    valCell.alignment = { vertical: "middle", horizontal: "center" };
    if (typeof card.value === "number") valCell.numFmt = "#,##0";
    valCell.border = {
      bottom: { style: "thin", color: { argb: "FFCBD5E1" } },
      left: { style: "thin", color: { argb: "FFE2E8F0" } },
      right: { style: "thin", color: { argb: "FFE2E8F0" } },
    };
  }

  wsSummary.getRow(6).height = 12;

  // Nota explicativa de transparência (Linha 7)
  wsSummary.mergeCells("A7:M7");
  const infoNoteCell = wsSummary.getCell("A7");
  infoNoteCell.value =
    "Nota Metodológica: Contabiliza definitivamente todas as transferências efetivadas no período (incluindo atendimentos já finalizados, cards importados do RD transferidos no período e operadores que saíram da escala), sem deduplicação destrutiva. As colunas 'Em Atendimento Atual' e 'Finalizados' mostram o status atual apenas como referência.";
  infoNoteCell.font = { name: "Calibri", size: 9, italic: true, color: { argb: "FF475569" } };
  infoNoteCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
  infoNoteCell.alignment = { vertical: "middle", horizontal: "left", wrapText: true, indent: 1 };
  infoNoteCell.border = thinBorder;
  wsSummary.getRow(7).height = 28;

  wsSummary.getRow(8).height = 10;

  // Seção 1: Ranking Definitivo por Operador
  wsSummary.mergeCells("A9:M9");
  const sec1Cell = wsSummary.getCell("A9");
  sec1Cell.value = "1. TRANSFERÊNCIAS POR OPERADOR (TOTAL DEFINITIVO NO PERÍODO)";
  sec1Cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  sec1Cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
  sec1Cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  wsSummary.getRow(9).height = 25;

  const opHeaders = [
    "Setor do Operador",
    "Operador Destino",
    "Transferências no Período",
    "Leads Únicos",
    "% do Total",
    "Via Painel SDR",
    "Transf. Direta SDR",
    "Outras Origens",
    "Em Atendimento Atual",
    "Finalizados",
    "Com Card CRM",
    "Com Máquina",
    "Status no Rodízio",
  ];
  const opHeaderRow = wsSummary.getRow(10);
  opHeaderRow.values = opHeaders;
  opHeaderRow.height = 28;
  opHeaderRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF334155" } };
    cell.alignment = {
      vertical: "middle",
      horizontal: colNum <= 2 || colNum === 13 ? "left" : "center",
      wrapText: true,
    };
    cell.border = thinBorder;
  });

  const opStartRow = 11;
  dataset.byOperator.forEach((op, idx) => {
    const r = opStartRow + idx;
    const row = wsSummary.getRow(r);
    row.values = [
      sanitizeXlsxCell(op.sectorLabel),
      sanitizeXlsxCell(op.operatorName),
      op.totalTransfers,
      op.uniqueLeads,
      op.sharePct / 100,
      op.viaPanelApproval,
      op.viaDirectSdr,
      op.viaOther,
      op.currentlyInAttendance,
      op.currentlyFinalized,
      op.withDealCount,
      op.withMachineCount,
      sanitizeXlsxCell(op.rodizioStatus),
    ];
    row.height = 22;
    const isEven = idx % 2 === 1;
    const zebraFill = isEven ? "FFF8FAFC" : "FFFFFFFF";
    const secColors = getSectorBadgeColors(op.sectorKey);

    row.eachCell((cell: ExcelJS.Cell, colNum: number) => {
      cell.border = thinBorder;
      cell.font = {
        name: "Calibri",
        size: 10,
        bold: colNum === 2 || colNum === 3,
        color: { argb: colNum === 3 && op.totalTransfers > 0 ? "FF1E3A8A" : "FF0F172A" },
      };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebraFill } };
      cell.alignment = {
        vertical: "middle",
        horizontal: colNum <= 2 || colNum === 13 ? "left" : "center",
      };

      if (colNum === 1) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: secColors.bg } };
        cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: secColors.fg } };
      } else if (colNum === 5) {
        cell.numFmt = "0.0%";
      } else if (colNum >= 3 && colNum <= 12) {
        cell.numFmt = "#,##0";
      } else if (colNum === 13) {
        cell.font = {
          name: "Calibri",
          size: 9,
          italic: !op.isInCurrentFlow,
          color: { argb: op.isInCurrentFlow ? "FF065F46" : "FF64748B" },
        };
      }
    });
  });

  const opEndRow = Math.max(opStartRow, opStartRow + dataset.byOperator.length - 1);
  const opTotalRowIdx = opStartRow + dataset.byOperator.length;
  const opTotalRow = wsSummary.getRow(opTotalRowIdx);
  opTotalRow.values = [
    "TOTAL GERAL",
    `${dataset.byOperator.length} operador(es)`,
    dataset.byOperator.length > 0 ? { formula: `SUM(C${opStartRow}:C${opEndRow})` } : 0,
    dataset.summary.uniqueLeads,
    dataset.summary.totalTransfers > 0 ? 1 : 0,
    dataset.byOperator.length > 0 ? { formula: `SUM(F${opStartRow}:F${opEndRow})` } : 0,
    dataset.byOperator.length > 0 ? { formula: `SUM(G${opStartRow}:G${opEndRow})` } : 0,
    dataset.byOperator.length > 0 ? { formula: `SUM(H${opStartRow}:H${opEndRow})` } : 0,
    dataset.byOperator.length > 0 ? { formula: `SUM(I${opStartRow}:I${opEndRow})` } : 0,
    dataset.byOperator.length > 0 ? { formula: `SUM(J${opStartRow}:J${opEndRow})` } : 0,
    dataset.byOperator.length > 0 ? { formula: `SUM(K${opStartRow}:K${opEndRow})` } : 0,
    dataset.byOperator.length > 0 ? { formula: `SUM(L${opStartRow}:L${opEndRow})` } : 0,
    "",
  ];
  opTotalRow.height = 25;
  opTotalRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF0F172A" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
    cell.border = totalBorder;
    cell.alignment = {
      vertical: "middle",
      horizontal: colNum <= 2 ? "left" : "center",
    };
    if (colNum === 5) cell.numFmt = "0.0%";
    else if (colNum >= 3 && colNum <= 12) cell.numFmt = "#,##0";
  });

  // Seção 2: Distribuição por Setor
  const sec2TitleRow = opTotalRowIdx + 2;
  wsSummary.mergeCells(`A${sec2TitleRow}:F${sec2TitleRow}`);
  const sec2Cell = wsSummary.getCell(`A${sec2TitleRow}`);
  sec2Cell.value = "2. DISTRIBUIÇÃO POR SETOR DE DESTINO";
  sec2Cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  sec2Cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
  sec2Cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  wsSummary.getRow(sec2TitleRow).height = 24;

  const sec2HeaderRowIdx = sec2TitleRow + 1;
  const sec2HeaderRow = wsSummary.getRow(sec2HeaderRowIdx);
  sec2HeaderRow.values = [
    "Setor",
    "Operadores Atendidos",
    "Total Transferências",
    "Leads Únicos",
    "% do Total",
    "Média por Operador",
  ];
  sec2HeaderRow.height = 24;
  sec2HeaderRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF334155" } };
    cell.alignment = { vertical: "middle", horizontal: colNum === 1 ? "left" : "center" };
    cell.border = thinBorder;
  });

  const sec2StartRow = sec2HeaderRowIdx + 1;
  dataset.bySector.forEach((sec, idx) => {
    const row = wsSummary.getRow(sec2StartRow + idx);
    const avg = sec.operatorsCount > 0 ? Number((sec.totalTransfers / sec.operatorsCount).toFixed(1)) : 0;
    row.values = [
      sanitizeXlsxCell(sec.sectorLabel),
      sec.operatorsCount,
      sec.totalTransfers,
      sec.uniqueLeads,
      sec.sharePct / 100,
      avg,
    ];
    row.height = 21;
    const secColors = getSectorBadgeColors(sec.sectorKey);
    const zebra = idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
    row.eachCell((cell: ExcelJS.Cell, colNum: number) => {
      cell.border = thinBorder;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: colNum === 1 ? secColors.bg : zebra } };
      cell.font = {
        name: "Calibri",
        size: 10,
        bold: colNum === 1 || colNum === 3,
        color: { argb: colNum === 1 ? secColors.fg : "FF0F172A" },
      };
      cell.alignment = { vertical: "middle", horizontal: colNum === 1 ? "left" : "center" };
      if (colNum === 5) cell.numFmt = "0.0%";
      else if (colNum === 6) cell.numFmt = "0.0";
      else if (colNum >= 2 && colNum <= 4) cell.numFmt = "#,##0";
    });
  });

  wsSummary.columns = [
    { width: 22 },
    { width: 28 },
    { width: 17 },
    { width: 14 },
    { width: 12 },
    { width: 15 },
    { width: 16 },
    { width: 14 },
    { width: 17 },
    { width: 13 },
    { width: 14 },
    { width: 14 },
    { width: 22 },
  ];

  // ═══════════════════════════════════════════════════════════════════════════
  // ABA 2: TRANSFERÊNCIAS DETALHADAS (BASE COMPLETA LINHA A LINHA COM LINKS!)
  // ═══════════════════════════════════════════════════════════════════════════
  const wsDetail = wb.addWorksheet("Transferências Detalhadas", {
    views: [{ state: "frozen", ySplit: 4, xSplit: 3, showGridLines: true }],
    properties: { tabColor: { argb: "FF2563EB" } },
  });

  styleBanner(
    wsDetail,
    "AB",
    `TRANSFERÊNCIAS DETALHADAS (${dataset.summary.totalTransfers.toLocaleString("pt-BR")} registros) — ${dataset.periodLabel}`,
    `Cada linha representa uma transferência efetiva no período • Inclui Fonte e Campanha do card CRM e links clicáveis`,
  );

  wsDetail.getRow(3).height = 8;

  const detailHeaders = [
    "#",
    "Data/Hora Transf. (BRT)",
    "Cliente",
    "Telefone",
    "Empresa",
    "CNPJ / CPF",
    "Máquina de Interesse",
    "Linha",
    "Operador Destino",
    "Setor do Operador",
    "SDR que Aprovou / Transferiu",
    "Fonte",
    "Campanha",
    "Origem da Transferência",
    "Funil / Destino",
    "Canal",
    "Status Atual Conversa",
    "Operador Atual Conversa",
    "Título do Card CRM",
    "Funil CRM",
    "Etapa CRM",
    "Status do Card",
    "Link do Card",
    "Link da Conversa",
    "Link da Triagem",
    "Data (BRT)",
    "ID Card CRM",
    "ID Conversa",
  ];

  const detailHeaderRow = wsDetail.getRow(4);
  detailHeaderRow.values = detailHeaders;
  detailHeaderRow.height = 28;
  detailHeaderRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
    cell.alignment = {
      vertical: "middle",
      horizontal: colNum === 1 || colNum === 2 || colNum === 26 ? "center" : "left",
      wrapText: true,
    };
    cell.border = thinBorder;
  });

  dataset.transfers.forEach((t, idx) => {
    const r = 5 + idx;
    const row = wsDetail.getRow(r);
    row.values = [
      idx + 1,
      sanitizeXlsxCell(t.transferredAtBrt),
      sanitizeSafeXlsxText(t.clientName),
      sanitizeXlsxCell(t.phoneFormatted || t.phone),
      sanitizeSafeXlsxText(t.companyName || "—"),
      sanitizeXlsxCell(t.document || "—"),
      sanitizeSafeXlsxText(t.machineOfInterest || "—"),
      sanitizeXlsxCell(t.machineLine || "—"),
      sanitizeXlsxCell(t.targetOperatorName),
      sanitizeXlsxCell(t.targetSectorLabel),
      sanitizeXlsxCell(t.approvedByName),
      sanitizeSafeXlsxText(t.dealSource || "—"),
      sanitizeSafeXlsxText(t.dealCampaign || "—"),
      sanitizeXlsxCell(t.sourceKindLabel),
      sanitizeXlsxCell(t.targetFunnel || "—"),
      sanitizeXlsxCell(t.channelLabel),
      sanitizeXlsxCell(t.currentQueueStateLabel),
      sanitizeXlsxCell(t.currentOperatorName || "—"),
      sanitizeSafeXlsxText(t.dealTitle || "—"),
      sanitizeXlsxCell(t.dealPipelineName || "—"),
      sanitizeXlsxCell(t.dealStageName || "—"),
      sanitizeXlsxCell(t.dealStatusLabel || "—"),
      t.dealUrl ? { text: t.dealUrl, hyperlink: t.dealUrl, tooltip: "Abrir Card no CRM" } : "—",
      t.conversationUrl
        ? { text: t.conversationUrl, hyperlink: t.conversationUrl, tooltip: "Abrir Conversa no Chat" }
        : "—",
      t.triageUrl
        ? { text: t.triageUrl, hyperlink: t.triageUrl, tooltip: "Abrir Triagem SDR" }
        : "—",
      sanitizeXlsxCell(t.dateBrt),
      sanitizeXlsxCell(t.dealId || "—"),
      sanitizeXlsxCell(t.conversationId || "—"),
    ];
    row.height = 22;

    const zebra = idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
    const secColors = getSectorBadgeColors(t.targetSectorKey);
    const queueColors = getQueueStateColors(t.currentQueueState);
    const dealColors = getDealStatusColors(t.dealStatus);

    row.eachCell((cell: ExcelJS.Cell, colNum: number) => {
      cell.border = thinBorder;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } };
      cell.font = {
        name: "Calibri",
        size: 9.5,
        bold: colNum === 3 || colNum === 9,
        color: { argb: "FF0F172A" },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal:
          colNum === 1 || colNum === 2 || colNum === 8 || colNum === 17 || colNum === 22 || colNum === 26
            ? "center"
            : "left",
        wrapText: colNum === 5 || colNum === 7 || colNum === 12 || colNum === 13,
      };

      if (colNum === 10) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: secColors.bg } };
        cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: secColors.fg } };
      } else if (colNum === 17) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: queueColors.bg } };
        cell.font = { name: "Calibri", size: 9, bold: true, color: { argb: queueColors.fg } };
      } else if (colNum === 22 && t.dealStatus) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: dealColors.bg } };
        cell.font = { name: "Calibri", size: 9, bold: true, color: { argb: dealColors.fg } };
      } else if (
        (colNum === 23 && t.dealUrl) ||
        (colNum === 24 && t.conversationUrl) ||
        (colNum === 25 && t.triageUrl)
      ) {
        cell.font = {
          name: "Calibri",
          size: 9,
          color: { argb: "FF1D4ED8" },
          underline: true,
        };
      } else if (colNum === 1) {
        cell.numFmt = "#,##0";
        cell.font = { name: "Calibri", size: 9, color: { argb: "FF64748B" } };
      } else if (colNum >= 27) {
        cell.font = { name: "Consolas", size: 8.5, color: { argb: "FF64748B" } };
      }
    });
  });

  wsDetail.autoFilter = {
    from: "A4",
    to: `AB${Math.max(4, 4 + dataset.transfers.length)}`,
  };

  wsDetail.columns = [
    { width: 6 },  // #
    { width: 20 }, // Data/Hora
    { width: 26 }, // Cliente
    { width: 20 }, // Telefone
    { width: 32 }, // Empresa
    { width: 20 }, // CNPJ/CPF
    { width: 38 }, // Máquina de Interesse
    { width: 15 }, // Linha
    { width: 24 }, // Operador Destino
    { width: 20 }, // Setor do Operador
    { width: 24 }, // SDR que Aprovou
    { width: 28 }, // Fonte (Card CRM)
    { width: 30 }, // Campanha (Card CRM)
    { width: 24 }, // Origem
    { width: 20 }, // Funil / Destino
    { width: 20 }, // Canal
    { width: 18 }, // Status Atual Conversa
    { width: 22 }, // Operador Atual Conversa
    { width: 30 }, // Título Card CRM
    { width: 20 }, // Funil CRM
    { width: 20 }, // Etapa CRM
    { width: 15 }, // Status Card
    { width: 44 }, // Link do Card
    { width: 44 }, // Link da Conversa
    { width: 42 }, // Link da Triagem
    { width: 13 }, // Data (BRT)
    { width: 28 }, // ID Card
    { width: 32 }, // ID Conversa
  ];

  // ═══════════════════════════════════════════════════════════════════════════
  // ABA 3: POR SDR APROVADOR
  // ═══════════════════════════════════════════════════════════════════════════
  const wsApprovers = wb.addWorksheet("Por SDR Aprovador", {
    views: [{ state: "frozen", ySplit: 4, showGridLines: true }],
    properties: { tabColor: { argb: "FF7C3AED" } },
  });

  styleBanner(
    wsApprovers,
    "H",
    `PRODUTIVIDADE POR SDR / APROVADOR — ${dataset.periodLabel}`,
    `Total de aprovações no Painel SDR e transferências diretas por responsável`,
  );
  wsApprovers.getRow(3).height = 8;

  const appHeaders = [
    "SDR / Aprovador",
    "Total Transferências",
    "Via Painel SDR",
    "Transf. Direta / Outras",
    "Leads Únicos",
    "% do Total",
    "Principal Setor Destino",
    "Operadores Atendidos",
  ];
  const appHeaderRow = wsApprovers.getRow(4);
  appHeaderRow.values = appHeaders;
  appHeaderRow.height = 26;
  appHeaderRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4C1D95" } };
    cell.alignment = {
      vertical: "middle",
      horizontal: colNum === 1 || colNum === 7 ? "left" : "center",
    };
    cell.border = thinBorder;
  });

  dataset.byApprover.forEach((ap, idx) => {
    const row = wsApprovers.getRow(5 + idx);
    row.values = [
      sanitizeXlsxCell(ap.approverName),
      ap.totalTransfers,
      ap.viaPanelApproval,
      ap.viaDirectTransfer,
      ap.uniqueLeads,
      ap.sharePct / 100,
      sanitizeXlsxCell(ap.topSectorLabel),
      ap.distinctTargetOperators,
    ];
    row.height = 22;
    const zebra = idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
    row.eachCell((cell: ExcelJS.Cell, colNum: number) => {
      cell.border = thinBorder;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } };
      cell.font = {
        name: "Calibri",
        size: 10,
        bold: colNum === 1 || colNum === 2,
        color: { argb: "FF0F172A" },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal: colNum === 1 || colNum === 7 ? "left" : "center",
      };
      if (colNum === 6) cell.numFmt = "0.0%";
      else if (colNum >= 2 && colNum <= 8 && colNum !== 7) cell.numFmt = "#,##0";
    });
  });

  const appTotalIdx = 5 + dataset.byApprover.length;
  const appTotalRow = wsApprovers.getRow(appTotalIdx);
  const appEndRow = Math.max(5, 5 + dataset.byApprover.length - 1);
  appTotalRow.values = [
    "TOTAL GERAL",
    dataset.byApprover.length > 0 ? { formula: `SUM(B5:B${appEndRow})` } : 0,
    dataset.byApprover.length > 0 ? { formula: `SUM(C5:C${appEndRow})` } : 0,
    dataset.byApprover.length > 0 ? { formula: `SUM(D5:D${appEndRow})` } : 0,
    dataset.summary.uniqueLeads,
    dataset.summary.totalTransfers > 0 ? 1 : 0,
    "—",
    dataset.summary.distinctOperators,
  ];
  appTotalRow.height = 24;
  appTotalRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF0F172A" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
    cell.border = totalBorder;
    cell.alignment = { vertical: "middle", horizontal: colNum === 1 ? "left" : "center" };
    if (colNum === 6) cell.numFmt = "0.0%";
    else if (colNum >= 2 && colNum <= 8 && colNum !== 7) cell.numFmt = "#,##0";
  });

  wsApprovers.columns = [
    { width: 28 },
    { width: 20 },
    { width: 16 },
    { width: 22 },
    { width: 15 },
    { width: 13 },
    { width: 24 },
    { width: 20 },
  ];

  // ═══════════════════════════════════════════════════════════════════════════
  // ABA 4: EVOLUÇÃO DIÁRIA POR OPERADOR (MATRIZ DIA × OPERADOR + RESUMO EXPLICATIVO)
  // ═══════════════════════════════════════════════════════════════════════════
  const excelColLetter = (col1Based: number): string => {
    let n = col1Based;
    let out = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out || "A";
  };

  const sectorSortOrder: Record<string, number> = {
    personalite: 1,
    maquinas: 2,
    pecas: 3,
    "pos venda": 4,
    suporte_tecnico: 5,
    financeiro: 6,
    sdr: 7,
    projetos: 8,
  };

  // Operadores que efetivamente receberam transferências no período, agrupados por setor
  const matrixOps = [...dataset.byOperator]
    .filter((op) => op.totalTransfers > 0)
    .sort((a, b) => {
      const secA = sectorSortOrder[a.sectorKey] ?? 99;
      const secB = sectorSortOrder[b.sectorKey] ?? 99;
      if (secA !== secB) return secA - secB;
      if (a.sectorLabel !== b.sectorLabel) {
        return a.sectorLabel.localeCompare(b.sectorLabel, "pt-BR");
      }
      if (b.totalTransfers !== a.totalTransfers) return b.totalTransfers - a.totalTransfers;
      return a.operatorName.localeCompare(b.operatorName, "pt-BR");
    });

  const matrixTotalCols = 3 + matrixOps.length;
  const dailyBannerCols = Math.max(10, matrixTotalCols);
  const dailyBannerLastCol = excelColLetter(dailyBannerCols);
  const matrixLastColLetter = excelColLetter(Math.max(3, matrixTotalCols));

  const wsDaily = wb.addWorksheet("Evolução Diária", {
    views: [{ state: "frozen", ySplit: 7, xSplit: 3, showGridLines: true }],
    properties: { tabColor: { argb: "FF059669" } },
  });

  styleBanner(
    wsDaily,
    dailyBannerLastCol,
    `EVOLUÇÃO DIÁRIA POR OPERADOR — ${dataset.periodLabel}`,
    `Acompanhamento dia a dia (horário de Brasília) de quantos leads cada operador recebeu no período`,
  );

  // Linha 3: Quadro Explicativo ("Como ler esta aba")
  wsDaily.mergeCells(`A3:${dailyBannerLastCol}3`);
  const guideCell = wsDaily.getCell("A3");
  guideCell.value =
    "Como ler esta aba: cada linha corresponde a um dia (BRT) e contabiliza todos os leads efetivamente transferidos naquela data — estejam ainda em atendimento ou já finalizados. Bloco 1 (Matriz Dia × Operador): mostra quantos leads cada operador recebeu em cada dia, agrupados por setor (traço '—' = 0 no dia; células azuis destacam dias com recebimento). Bloco 2 (Resumo Consolidado): traz a origem das transferências do dia (Painel SDR vs. Direta), o operador e o setor destaque de cada data.";
  guideCell.font = { name: "Calibri", size: 9.5, italic: false, color: { argb: "FF065F46" } };
  guideCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFECFDF5" } };
  guideCell.alignment = { vertical: "middle", horizontal: "left", wrapText: true, indent: 1 };
  guideCell.border = {
    top: { style: "thin", color: { argb: "FFA7F3D0" } },
    left: { style: "thick", color: { argb: "FF059669" } },
    bottom: { style: "thin", color: { argb: "FFA7F3D0" } },
    right: { style: "thin", color: { argb: "FFA7F3D0" } },
  };
  wsDaily.getRow(3).height = 38;
  wsDaily.getRow(4).height = 8;

  // ── BLOCO 1: MATRIZ DIA × OPERADOR (AGRUPADA POR SETOR) ───────────────────
  wsDaily.mergeCells(`A5:${matrixLastColLetter}5`);
  const matSecCell = wsDaily.getCell("A5");
  matSecCell.value = `1. MATRIZ DIÁRIA POR OPERADOR DESTINO (${matrixOps.length} operador(es) com recebimento · ${dataset.byDay.length} dia(s) ativos)`;
  matSecCell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  matSecCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF065F46" } };
  matSecCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  wsDaily.getRow(5).height = 24;

  // Linha 6: Agrupamento por Setor (células mescladas por setor contíguo)
  wsDaily.mergeCells("A6:C6");
  const periodGroupCell = wsDaily.getCell("A6");
  periodGroupCell.value = "PERÍODO & TOTAL DO DIA";
  periodGroupCell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FFFFFFFF" } };
  periodGroupCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
  periodGroupCell.alignment = { vertical: "middle", horizontal: "center" };
  periodGroupCell.border = thinBorder;
  wsDaily.getRow(6).height = 22;

  if (matrixOps.length > 0) {
    let groupStart = 0;
    while (groupStart < matrixOps.length) {
      const currentSecKey = matrixOps[groupStart].sectorKey;
      const currentSecLabel = matrixOps[groupStart].sectorLabel;
      let groupEnd = groupStart;
      while (
        groupEnd + 1 < matrixOps.length &&
        matrixOps[groupEnd + 1].sectorLabel === currentSecLabel
      ) {
        groupEnd += 1;
      }
      const startColIdx = 4 + groupStart;
      const endColIdx = 4 + groupEnd;
      if (endColIdx > startColIdx) {
        wsDaily.mergeCells(6, startColIdx, 6, endColIdx);
      }
      const secColors = getSectorBadgeColors(currentSecKey);
      const secHeaderCell = wsDaily.getRow(6).getCell(startColIdx);
      secHeaderCell.value = sanitizeXlsxCell(currentSecLabel.toUpperCase());
      secHeaderCell.font = { name: "Calibri", size: 9, bold: true, color: { argb: secColors.fg } };
      secHeaderCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: secColors.bg } };
      secHeaderCell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      for (let c = startColIdx; c <= endColIdx; c++) {
        wsDaily.getRow(6).getCell(c).border = thinBorder;
      }
      groupStart = groupEnd + 1;
    }
  }

  // Linha 7: Cabeçalho com Data, Dia da Semana, Total do Dia e cada Operador
  const matrixHeaderRow = wsDaily.getRow(7);
  matrixHeaderRow.values = [
    "Data (BRT)",
    "Dia da Semana",
    "Total do Dia",
    ...matrixOps.map((op) => sanitizeXlsxCell(op.operatorName)),
  ];
  matrixHeaderRow.height = 30;
  matrixHeaderRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
    cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: colNum === 3 ? "FF1E3A5F" : "FF334155" },
    };
    cell.alignment = {
      vertical: "middle",
      horizontal: colNum === 2 ? "left" : "center",
      wrapText: true,
    };
    cell.border = thinBorder;
  });

  const matrixStartRow = 8;
  let matrixAfterBlockRow = matrixStartRow;

  if (dataset.byDay.length === 0) {
    wsDaily.mergeCells(`A${matrixStartRow}:${matrixLastColLetter}${matrixStartRow}`);
    const emptyCell = wsDaily.getCell(`A${matrixStartRow}`);
    emptyCell.value = "Nenhuma transferência encontrada no período selecionado.";
    emptyCell.font = { name: "Calibri", size: 10, italic: true, color: { argb: "FF64748B" } };
    emptyCell.alignment = { vertical: "middle", horizontal: "center" };
    wsDaily.getRow(matrixStartRow).height = 24;
    matrixAfterBlockRow = matrixStartRow + 1;
  } else {
    const lastOpColLetter = excelColLetter(3 + matrixOps.length);

    dataset.byDay.forEach((d, idx) => {
      const r = matrixStartRow + idx;
      const row = wsDaily.getRow(r);
      const countByOpId = new Map<string, number>();
      for (const item of d.byOperator) {
        countByOpId.set(item.operatorId, item.count);
      }

      const opCounts = matrixOps.map((op) => countByOpId.get(op.operatorId) ?? 0);
      const isWeekend =
        d.weekdayPt.toLowerCase().startsWith("sáb") ||
        d.weekdayPt.toLowerCase().startsWith("dom");

      row.values = [
        d.dateBrt,
        d.weekdayPt,
        matrixOps.length > 0 ? { formula: `SUM(D${r}:${lastOpColLetter}${r})` } : d.totalTransfers,
        ...opCounts,
      ];
      row.height = 22;

      const zebra = isWeekend ? "FFFFFBEB" : idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
      row.eachCell((cell: ExcelJS.Cell, colNum: number) => {
        cell.border = thinBorder;
        if (colNum === 1) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } };
          cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FF0F172A" } };
          cell.alignment = { vertical: "middle", horizontal: "center" };
        } else if (colNum === 2) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } };
          cell.font = {
            name: "Calibri",
            size: 9.5,
            italic: isWeekend,
            color: { argb: isWeekend ? "FF92400E" : "FF334155" },
          };
          cell.alignment = { vertical: "middle", horizontal: "left" };
        } else if (colNum === 3) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFF6FF" } };
          cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF1E3A8A" } };
          cell.alignment = { vertical: "middle", horizontal: "center" };
          cell.numFmt = "#,##0";
        } else {
          const val = opCounts[colNum - 4] ?? 0;
          cell.alignment = { vertical: "middle", horizontal: "center" };
          cell.numFmt = '#,##0;-#,##0;"—"';
          if (val >= 3) {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDBEAFE" } };
            cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF1E3A8A" } };
          } else if (val > 0) {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF0F9FF" } };
            cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FF0369A1" } };
          } else {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } };
            cell.font = { name: "Calibri", size: 9, color: { argb: "FFCBD5E1" } };
          }
        }
      });
    });

    const matrixEndRow = matrixStartRow + dataset.byDay.length - 1;
    const matrixTotalRowIdx = matrixEndRow + 1;
    const matrixTotalRow = wsDaily.getRow(matrixTotalRowIdx);
    matrixTotalRow.values = [
      "TOTAL DO PERÍODO",
      `${dataset.byDay.length} dia(s) com transferência`,
      { formula: `SUM(C${matrixStartRow}:C${matrixEndRow})` },
      ...matrixOps.map((_, idx) => {
        const colL = excelColLetter(4 + idx);
        return { formula: `SUM(${colL}${matrixStartRow}:${colL}${matrixEndRow})` };
      }),
    ];
    matrixTotalRow.height = 25;
    matrixTotalRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
      cell.font = {
        name: "Calibri",
        size: 10,
        bold: true,
        color: { argb: colNum === 3 ? "FF1E3A8A" : "FF0F172A" },
      };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
      cell.border = totalBorder;
      cell.alignment = { vertical: "middle", horizontal: colNum === 2 ? "left" : "center" };
      if (colNum >= 3) cell.numFmt = "#,##0";
    });

    const matrixAvgRowIdx = matrixEndRow + 2;
    const matrixAvgRow = wsDaily.getRow(matrixAvgRowIdx);
    matrixAvgRow.values = [
      "MÉDIA / DIA ATIVO",
      "Média nos dias com registro",
      { formula: `AVERAGE(C${matrixStartRow}:C${matrixEndRow})` },
      ...matrixOps.map((_, idx) => {
        const colL = excelColLetter(4 + idx);
        return { formula: `AVERAGE(${colL}${matrixStartRow}:${colL}${matrixEndRow})` };
      }),
    ];
    matrixAvgRow.height = 22;
    matrixAvgRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
      cell.font = { name: "Calibri", size: 9.5, italic: true, color: { argb: "FF475569" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
      cell.border = thinBorder;
      cell.alignment = { vertical: "middle", horizontal: colNum === 2 ? "left" : "center" };
      if (colNum >= 3) cell.numFmt = "0.0";
    });

    matrixAfterBlockRow = matrixAvgRowIdx + 1;
  }

  // ── BLOCO 2: RESUMO CONSOLIDADO POR DIA — ORIGEM E DESTAQUES ──────────────
  const sumSecTitleRow = matrixAfterBlockRow + 1;
  const sumLastColLetter = excelColLetter(dailyBannerCols);
  wsDaily.mergeCells(`A${sumSecTitleRow}:${sumLastColLetter}${sumSecTitleRow}`);
  const sumSecCell = wsDaily.getCell(`A${sumSecTitleRow}`);
  sumSecCell.value = "2. RESUMO CONSOLIDADO POR DIA — ORIGEM DAS TRANSFERÊNCIAS E DESTAQUES";
  sumSecCell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
  sumSecCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
  sumSecCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  wsDaily.getRow(sumSecTitleRow).height = 24;

  const sumHeaderRowIdx = sumSecTitleRow + 1;
  const sumHeaderRow = wsDaily.getRow(sumHeaderRowIdx);
  const sumHeaders = [
    "Data (BRT)",
    "Dia da Semana",
    "Total Transferências",
    "Leads Únicos",
    "Via Painel SDR",
    "Transf. Direta SDR",
    "Outras Transf.",
    "Operador Destaque do Dia",
    "Setor Destaque",
    "Distribuição por Operador no Dia",
  ];
  sumHeaderRow.values = sumHeaders;
  sumHeaderRow.height = 28;
  if (dailyBannerCols > 10) {
    wsDaily.mergeCells(sumHeaderRowIdx, 10, sumHeaderRowIdx, dailyBannerCols);
  }
  for (let colNum = 1; colNum <= dailyBannerCols; colNum++) {
    const cell = sumHeaderRow.getCell(colNum);
    cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF334155" } };
    cell.alignment = {
      vertical: "middle",
      horizontal: colNum === 2 || colNum >= 8 ? "left" : "center",
      wrapText: true,
    };
    cell.border = thinBorder;
  }

  const sumStartRow = sumHeaderRowIdx + 1;
  dataset.byDay.forEach((d, idx) => {
    const r = sumStartRow + idx;
    const row = wsDaily.getRow(r);
    row.values = [
      d.dateBrt,
      d.weekdayPt,
      d.totalTransfers,
      d.uniqueLeads,
      d.viaPanelApproval,
      d.viaDirectSdr,
      d.viaOther,
      sanitizeXlsxCell(d.topOperatorLabel),
      sanitizeXlsxCell(d.topSectorLabel),
      sanitizeXlsxCell(d.operatorsBreakdownText),
    ];
    if (dailyBannerCols > 10) {
      wsDaily.mergeCells(r, 10, r, dailyBannerCols);
    }
    row.height = d.operatorsBreakdownText.length > 75 ? 30 : 22;
    const zebra = idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
    for (let colNum = 1; colNum <= dailyBannerCols; colNum++) {
      const cell = row.getCell(colNum);
      cell.border = thinBorder;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebra } };
      cell.font = {
        name: "Calibri",
        size: 9.5,
        bold: colNum === 1 || colNum === 3 || colNum === 8,
        color: { argb: colNum === 3 ? "FF1E3A8A" : colNum === 10 ? "FF334155" : "FF0F172A" },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal: colNum === 2 || colNum >= 8 ? "left" : "center",
        wrapText: colNum >= 8,
      };
      if (colNum >= 3 && colNum <= 7) cell.numFmt = "#,##0";
    }
  });

  if (dataset.byDay.length > 0) {
    const sumEndRow = sumStartRow + dataset.byDay.length - 1;
    const sumTotalRowIdx = sumEndRow + 1;
    const sumTotalRow = wsDaily.getRow(sumTotalRowIdx);
    sumTotalRow.values = [
      "TOTAL GERAL",
      `${dataset.byDay.length} dia(s) com registro`,
      { formula: `SUM(C${sumStartRow}:C${sumEndRow})` },
      dataset.summary.uniqueLeads,
      { formula: `SUM(E${sumStartRow}:E${sumEndRow})` },
      { formula: `SUM(F${sumStartRow}:F${sumEndRow})` },
      { formula: `SUM(G${sumStartRow}:G${sumEndRow})` },
      `${dataset.summary.distinctOperators} operador(es)`,
      `${dataset.summary.distinctSectors} setor(es)`,
      `Média de ${(dataset.summary.totalTransfers / dataset.byDay.length).toFixed(1)} transferências por dia ativo`,
    ];
    if (dailyBannerCols > 10) {
      wsDaily.mergeCells(sumTotalRowIdx, 10, sumTotalRowIdx, dailyBannerCols);
    }
    sumTotalRow.height = 24;
    for (let colNum = 1; colNum <= dailyBannerCols; colNum++) {
      const cell = sumTotalRow.getCell(colNum);
      cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FF0F172A" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
      cell.border = totalBorder;
      cell.alignment = {
        vertical: "middle",
        horizontal: colNum === 2 || colNum >= 8 ? "left" : "center",
      };
      if (colNum >= 3 && colNum <= 7) cell.numFmt = "#,##0";
    }
  }

  // Larguras harmônicas atendendo tanto a Matriz (Bloco 1) quanto o Resumo (Bloco 2)
  const dailyColWidths: Array<{ width: number }> = [
    { width: 16 }, // A: Data (BRT)
    { width: 22 }, // B: Dia da Semana
    { width: 18 }, // C: Total do Dia
  ];
  for (let c = 4; c <= dailyBannerCols; c++) {
    if (c === 8 || c === 9) {
      dailyColWidths.push({ width: 22 });
    } else if (c === 10 && dailyBannerCols === 10) {
      dailyColWidths.push({ width: 46 });
    } else {
      dailyColWidths.push({ width: 16 });
    }
  }
  wsDaily.columns = dailyColWidths;

  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf as ArrayBuffer);
}

// ─── Exportação CSV (UTF-8 BOM + ';') e JSON ────────────────────────────────

export const RODIZIO_TRANSFERS_CSV_HEADERS = [
  "Data/Hora Transf. (BRT)",
  "Data (BRT)",
  "Hora (BRT)",
  "Cliente",
  "Telefone",
  "Empresa",
  "CNPJ / CPF",
  "Máquina de Interesse",
  "Linha",
  "Operador Destino",
  "Setor do Operador",
  "SDR que Aprovou / Transferiu",
  "Fonte",
  "Campanha",
  "Origem da Transferência",
  "Funil / Destino",
  "Canal",
  "Status Atual Conversa",
  "Operador Atual Conversa",
  "Título do Card CRM",
  "Funil CRM",
  "Etapa CRM",
  "Status do Card",
  "Link do Card",
  "Link da Conversa",
  "Link da Triagem",
  "ID Card CRM",
  "ID Conversa",
] as const;

export function generateRodizioTransfersCsvString(
  dataset: RodizioTransfersReportDataset,
): string {
  const lines: string[] = [
    RODIZIO_TRANSFERS_CSV_HEADERS.map(escapeCsvCell).join(";"),
  ];

  for (const t of dataset.transfers) {
    lines.push(
      [
        t.transferredAtBrt,
        t.dateBrt,
        t.timeBrt,
        t.clientName,
        t.phoneFormatted || t.phone,
        t.companyName,
        t.document,
        t.machineOfInterest,
        t.machineLine,
        t.targetOperatorName,
        t.targetSectorLabel,
        t.approvedByName,
        t.dealSource,
        t.dealCampaign,
        t.sourceKindLabel,
        t.targetFunnel,
        t.channelLabel,
        t.currentQueueStateLabel,
        t.currentOperatorName,
        t.dealTitle,
        t.dealPipelineName,
        t.dealStageName,
        t.dealStatusLabel,
        t.dealUrl,
        t.conversationUrl,
        t.triageUrl,
        t.dealId,
        t.conversationId,
      ]
        .map(escapeCsvCell)
        .join(";"),
    );
  }

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function generateRodizioTransfersJsonString(
  dataset: RodizioTransfersReportDataset,
  generatedByName: string,
): string {
  return JSON.stringify(
    {
      report: "rodizio_transfers",
      reportTitle: "Relatório Completo de Transferências do Rodízio & SDR",
      tenantId: dataset.tenantId,
      companyName: dataset.companyName,
      aiPersonaName: dataset.aiPersonaName,
      periodLabel: dataset.periodLabel,
      dateFrom: dataset.dateFrom,
      dateTo: dataset.dateTo,
      transferScope: dataset.transferScope,
      generatedAtIso: dataset.generatedAtIso,
      generatedAtBrt: dataset.generatedAtBrt,
      generatedBy: generatedByName,
      summary: dataset.summary,
      byOperator: dataset.byOperator,
      bySector: dataset.bySector,
      byApprover: dataset.byApprover,
      byDay: dataset.byDay,
      transfers: dataset.transfers,
    },
    null,
    2,
  );
}
