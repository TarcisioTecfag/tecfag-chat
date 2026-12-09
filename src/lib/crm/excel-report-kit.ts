import crypto from "node:crypto";
import type ExcelJS from "exceljs";
import { z } from "zod";
import { escapeCsvCell, sanitizeXlsxCell, type CrmReportExportFormat } from "./reports-service";

// ═══════════════════════════════════════════════════════════════════════════
// 📊 EXECUTIVE REPORT KIT — Motor Compartilhado ExcelJS, CSV, JSON & Tokens
// Multi-Tenant, Zero 'any', Links Clicáveis, Fórmulas Nativas & HMAC-SHA256.
// ═══════════════════════════════════════════════════════════════════════════

export const EXECUTIVE_REPORT_XLSX_MAX_ROWS = 50_000;
export const REPORT_DOWNLOAD_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutos

export type ExecutiveReportId =
  | "post_transfer_sla"
  | "triage_funnel_hitl"
  | "marketing_attribution_roi"
  | "quality_nps_recurrences"
  | "stalled_pipeline_followup";

export const EXECUTIVE_REPORT_IDS: readonly ExecutiveReportId[] = [
  "post_transfer_sla",
  "triage_funnel_hitl",
  "marketing_attribution_roi",
  "quality_nps_recurrences",
  "stalled_pipeline_followup",
] as const;

export function isExecutiveReportId(id: string): id is ExecutiveReportId {
  return (EXECUTIVE_REPORT_IDS as readonly string[]).includes(id);
}

export const executiveReportFilterSchema = z.object({
  dateFrom: z.string().trim().max(40).optional().nullable(),
  dateTo: z.string().trim().max(40).optional().nullable(),
  opDays: z.coerce.number().int().min(1).max(36500).optional().nullable(),
  transferScope: z
    .enum(["sdr_and_panel", "all_transfers"])
    .optional()
    .default("sdr_and_panel"),
  sectorKey: z.string().trim().max(120).optional().nullable(),
  operatorId: z.string().trim().max(120).optional().nullable(),
  pipelineId: z.string().trim().max(120).optional().nullable(),
  channel: z
    .enum(["all", "whatsapp_official", "whatsapp_baileys", "site"])
    .optional()
    .default("all"),
  source: z.string().trim().max(200).optional().nullable(),
  campaign: z.string().trim().max(200).optional().nullable(),
  minStalledDays: z.coerce.number().int().min(1).max(365).optional().default(7),
  search: z.string().trim().max(200).optional().nullable(),
  includeTestContacts: z.boolean().optional().default(false),
});

export type ExecutiveReportFilters = z.infer<typeof executiveReportFilterSchema>;

export const executiveReportExportRequestSchema = z.object({
  format: z.enum(["xlsx", "csv", "json"]).default("xlsx"),
  filters: executiveReportFilterSchema.default({}),
});

export type ExecutiveReportExportRequest = z.infer<typeof executiveReportExportRequestSchema>;

// ─── Contrato de Prévia Genérico para UI (<CrmExecutiveReportPanel />) ──────

export interface ExecutiveReportKpiCard {
  id: string;
  label: string;
  value: string;
  sublabel?: string;
  highlight?: boolean;
}

export interface ExecutiveReportTableColumn {
  key: string;
  label: string;
  align?: "left" | "center" | "right";
  mono?: boolean;
  bold?: boolean;
  isBadge?: boolean;
}

export interface ExecutiveReportSampleLink {
  label: string;
  url: string;
  kind: "deal" | "chat" | "triage";
}

export interface ExecutiveReportPreviewResult {
  reportId: ExecutiveReportId;
  tenantId: string;
  aiPersonaName: string;
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  totalRows: number;
  xlsxAllowed: boolean;
  xlsxMaxRows: number;
  kpis: ExecutiveReportKpiCard[];
  rankingTitle: string;
  rankingColumns: ExecutiveReportTableColumn[];
  rankingRows: Array<Record<string, string | number>>;
  sampleTitle: string;
  sampleColumns: ExecutiveReportTableColumn[];
  sampleRows: Array<{
    id: string;
    cells: Record<string, string | number>;
    links: ExecutiveReportSampleLink[];
  }>;
  availableSectors: Array<{ key: string; label: string }>;
  availableOperators: Array<{ id: string; name: string }>;
  availablePipelines: Array<{ id: string; name: string }>;
  availableSources: string[];
  availableCampaigns: string[];
  notes?: string[];
}

// ─── Helpers Puros de Formatação, Estatística e Horário Comercial BRT ───────

export function excelColLetter(col1Based: number): string {
  let n = col1Based;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || "A";
}

export function sanitizeSafeXlsxText(value: unknown): string {
  const clean = sanitizeXlsxCell(value);
  if (!clean) return "";
  if (/^[=@]/.test(clean) || /^[+-](?![0-9(\s])/.test(clean)) {
    return `'${clean}`;
  }
  return clean;
}

export function toPgNaiveUtcTimestampString(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso.replace("T", " ").replace("Z", "");
  }
  return parsed.toISOString().replace("T", " ").replace("Z", "");
}

export function parseTimestampSafeMs(raw: unknown): number | null {
  if (!raw) return null;
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  const normalized =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)
      ? `${s.replace(" ", "T")}Z`
      : s;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export function formatDurationPtBr(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "—";
  }
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  const remSec = total % 60;
  if (mins < 60) {
    return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hours < 24) {
    return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatBrlCurrency(value: number | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return "R$ 0,00";
  return num.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function computeMedian(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  if (clean.length % 2 === 1) return clean[mid];
  return (clean[mid - 1] + clean[mid]) / 2;
}

export function computePercentile(values: number[], percentile: number): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const idx = Math.min(clean.length - 1, Math.max(0, Math.ceil((percentile / 100) * clean.length) - 1));
  return clean[idx];
}

/**
 * Calcula segundos úteis em horário comercial BRT (America/Sao_Paulo = UTC-3, Seg–Sex 08:00–18:00)
 * entre dois timestamps UTC em milissegundos.
 */
export function computeBusinessSecondsBetween(startMs: number, endMs: number): number {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;

  const BRT_OFFSET_MS = -3 * 60 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const START_HOUR_MS = 8 * 60 * 60 * 1000;
  const END_HOUR_MS = 18 * 60 * 60 * 1000;

  const brtStart = startMs + BRT_OFFSET_MS;
  const brtEnd = endMs + BRT_OFFSET_MS;

  // Cap de segurança p/ períodos extremos (365 dias)
  const cappedEnd = Math.min(brtEnd, brtStart + 365 * DAY_MS);

  let dayStart = Math.floor(brtStart / DAY_MS) * DAY_MS;
  let totalBusinessMs = 0;

  while (dayStart <= cappedEnd) {
    const dow = new Date(dayStart).getUTCDay(); // 0=Dom, 1=Seg..5=Sex, 6=Sab
    if (dow >= 1 && dow <= 5) {
      const workStart = dayStart + START_HOUR_MS;
      const workEnd = dayStart + END_HOUR_MS;
      const overlapStart = Math.max(brtStart, workStart);
      const overlapEnd = Math.min(cappedEnd, workEnd);
      if (overlapEnd > overlapStart) {
        totalBusinessMs += overlapEnd - overlapStart;
      }
    }
    dayStart += DAY_MS;
  }

  return Math.round(totalBusinessMs / 1000);
}

export function buildExecutiveReportFilename(
  reportSlug: string,
  tenantId: string,
  format: CrmReportExportFormat,
  dateFrom?: string | null,
  dateTo?: string | null,
  now: Date = new Date(),
): string {
  const safeTenant = String(tenantId || "empresa")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  const safeSlug = reportSlug.toLowerCase().replace(/[^a-z0-9_-]/g, "_");
  const brtNow = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const hhmm = `${String(brtNow.getUTCHours()).padStart(2, "0")}${String(brtNow.getUTCMinutes()).padStart(2, "0")}`;
  const periodPart =
    dateFrom && dateTo
      ? dateFrom === dateTo
        ? dateFrom
        : `${dateFrom}_a_${dateTo}`
      : `${brtNow.getUTCFullYear()}-${String(brtNow.getUTCMonth() + 1).padStart(2, "0")}-${String(brtNow.getUTCDate()).padStart(2, "0")}`;
  return `relatorio_${safeSlug}_${safeTenant}_${periodPart}_${hhmm}.${format}`;
}

// ─── Token Assinado HMAC-SHA256 para Download 1-Clique (MCP / API) ──────────

export interface SignedReportDownloadPayload {
  v: 1;
  tenantId: string;
  reportId: string;
  format: CrmReportExportFormat;
  filters: Record<string, unknown>;
  actorName: string;
  iat: number; // unix seconds
  exp: number; // unix seconds
}

function getDownloadSigningSecret(): string {
  const raw =
    process.env.REPORT_DOWNLOAD_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.AUTH_SECRET ||
    process.env.DATABASE_URL ||
    "valem-tecfag-executive-report-signing-secret-v1";
  return crypto.createHash("sha256").update(`report-dl-v1:${raw}`).digest("hex");
}

export function signReportDownloadToken(params: {
  tenantId: string;
  reportId: string;
  format: CrmReportExportFormat;
  filters?: Record<string, unknown>;
  actorName?: string;
  ttlSeconds?: number;
  nowMs?: number;
}): { token: string; expiresAtIso: string; expiresInSeconds: number } {
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = Math.max(60, Math.min(3600, params.ttlSeconds ?? REPORT_DOWNLOAD_TOKEN_TTL_SECONDS));
  const payload: SignedReportDownloadPayload = {
    v: 1,
    tenantId: params.tenantId,
    reportId: params.reportId,
    format: params.format,
    filters: params.filters ?? {},
    actorName: params.actorName || "API / MCP",
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getDownloadSigningSecret())
    .update(encodedPayload)
    .digest("base64url");
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAtIso: new Date((nowSec + ttl) * 1000).toISOString(),
    expiresInSeconds: ttl,
  };
}

export function verifyReportDownloadToken(
  rawToken: string | null | undefined,
  nowMs: number = Date.now(),
): { valid: true; payload: SignedReportDownloadPayload } | { valid: false; reason: string } {
  const trimmed = String(rawToken || "").trim();
  if (!trimmed) return { valid: false, reason: "Token de download ausente." };

  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    return { valid: false, reason: "Token de download malformado." };
  }

  const encodedPayload = trimmed.slice(0, dotIdx);
  const providedSig = trimmed.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac("sha256", getDownloadSigningSecret())
    .update(encodedPayload)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: "Assinatura do token de download inválida." };
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as SignedReportDownloadPayload;
    if (decoded.v !== 1 || !decoded.tenantId || !decoded.reportId) {
      return { valid: false, reason: "Conteúdo do token inválido." };
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (!Number.isFinite(decoded.exp) || decoded.exp < nowSec) {
      return { valid: false, reason: "Link de download expirado. Gere um novo link pelo MCP." };
    }
    return { valid: true, payload: decoded };
  } catch {
    return { valid: false, reason: "Não foi possível decodificar o token de download." };
  }
}

// ─── Paleta & Construtor Declarativo de Workbook ExcelJS ────────────────────

export type BadgeTone =
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "purple"
  | "neutral"
  | "personalite"
  | "maquinas"
  | "pecas"
  | "pos_venda"
  | "suporte_tecnico"
  | "financeiro"
  | "sdr"
  | "projetos";

export const BADGE_PALETTE: Record<BadgeTone, { bg: string; fg: string }> = {
  success: { bg: "FFD1FAE5", fg: "FF065F46" },
  warning: { bg: "FFFEF3C7", fg: "FF92400E" },
  danger: { bg: "FFFEE2E2", fg: "FF991B1B" },
  info: { bg: "FFDBEAFE", fg: "FF1E40AF" },
  purple: { bg: "FFEDE9FE", fg: "FF5B21B6" },
  neutral: { bg: "FFF1F5F9", fg: "FF475569" },
  personalite: { bg: "FFFCE7F3", fg: "FF9D174D" },
  maquinas: { bg: "FFDBEAFE", fg: "FF1E40AF" },
  pecas: { bg: "FFFEE2E2", fg: "FF991B1B" },
  pos_venda: { bg: "FFFEF3C7", fg: "FF92400E" },
  suporte_tecnico: { bg: "FFE0F2FE", fg: "FF075985" },
  financeiro: { bg: "FFD1FAE5", fg: "FF065F46" },
  sdr: { bg: "FFEDE9FE", fg: "FF5B21B6" },
  projetos: { bg: "FFE0E7FF", fg: "FF3730A3" },
};

export function sectorKeyToBadgeTone(sectorKey: string): BadgeTone {
  switch (sectorKey) {
    case "personalite":
      return "personalite";
    case "maquinas":
      return "maquinas";
    case "pecas":
      return "pecas";
    case "pos venda":
    case "pos_venda":
      return "pos_venda";
    case "suporte_tecnico":
      return "suporte_tecnico";
    case "financeiro":
      return "financeiro";
    case "sdr":
      return "sdr";
    case "projetos":
      return "projetos";
    default:
      return "neutral";
  }
}

export type ExecutiveCellValue =
  | string
  | number
  | null
  | undefined
  | { text: string; hyperlink: string; tooltip?: string }
  | { formula: string }
  | { value: string | number; badge?: BadgeTone; bold?: boolean; numFmt?: string };

export interface ExecutiveTableColumnSpec {
  header: string;
  width: number;
  align?: "left" | "center" | "right";
  numFmt?: string;
  wrapText?: boolean;
  bold?: boolean;
  isMono?: boolean;
}

export interface ExecutiveTableSectionSpec {
  title?: string;
  headerBgArgb?: string;
  columns: ExecutiveTableColumnSpec[];
  rows: ExecutiveCellValue[][];
  totalRow?: ExecutiveCellValue[];
  averageRow?: ExecutiveCellValue[];
  enableAutoFilter?: boolean;
  emptyMessage?: string;
}

export interface ExecutiveKpiSpec {
  label: string;
  value: string | number;
  sublabel?: string;
  accentArgb?: string;
  numFmt?: string;
}

export interface ExecutiveSheetSpec {
  name: string;
  tabColorArgb: string;
  bannerTitle: string;
  bannerSubtitle: string;
  guideText?: string;
  kpis?: ExecutiveKpiSpec[];
  sections: ExecutiveTableSectionSpec[];
  freezeRows?: number;
  freezeCols?: number;
}

export interface ExecutiveWorkbookSpec {
  creator: string;
  sheets: ExecutiveSheetSpec[];
}

export async function buildExecutiveWorkbookBuffer(
  spec: ExecutiveWorkbookSpec,
): Promise<Buffer> {
  const ExcelJSImport = await import("exceljs");
  const ExcelJSModule = (
    "default" in ExcelJSImport && ExcelJSImport.default ? ExcelJSImport.default : ExcelJSImport
  ) as typeof ExcelJS;
  const wb = new ExcelJSModule.Workbook();
  wb.creator = spec.creator;
  wb.created = new Date();
  wb.modified = new Date();

  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: "thin", color: { argb: "FFE2E8F0" } },
    left: { style: "thin", color: { argb: "FFE2E8F0" } },
    bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
    right: { style: "thin", color: { argb: "FFE2E8F0" } },
  };
  const totalBorder: Partial<ExcelJS.Borders> = {
    top: { style: "medium", color: { argb: "FF1E3A5F" } },
    left: { style: "thin", color: { argb: "FFCBD5E1" } },
    bottom: { style: "double", color: { argb: "FF1E3A5F" } },
    right: { style: "thin", color: { argb: "FFCBD5E1" } },
  };

  for (const sheetSpec of spec.sheets) {
    const maxCols = Math.max(
      6,
      ...sheetSpec.sections.map((s) => s.columns.length),
      sheetSpec.kpis ? Math.min(6, sheetSpec.kpis.length) * 2 : 0,
    );
    const lastBannerCol = excelColLetter(maxCols);

    const ws = wb.addWorksheet(sheetSpec.name.slice(0, 31), {
      views: [
        {
          state: sheetSpec.freezeRows || sheetSpec.freezeCols ? "frozen" : "normal",
          ySplit: sheetSpec.freezeRows ?? 0,
          xSplit: sheetSpec.freezeCols ?? 0,
          showGridLines: true,
        },
      ],
      properties: { tabColor: { argb: sheetSpec.tabColorArgb } },
    });

    // Banner (Rows 1–2)
    ws.mergeCells(`A1:${lastBannerCol}1`);
    const titleCell = ws.getCell("A1");
    titleCell.value = sheetSpec.bannerTitle;
    titleCell.font = { name: "Calibri", size: 14, bold: true, color: { argb: "FFFFFFFF" } };
    titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
    titleCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(1).height = 30;

    ws.mergeCells(`A2:${lastBannerCol}2`);
    const subCell = ws.getCell("A2");
    subCell.value = sheetSpec.bannerSubtitle;
    subCell.font = { name: "Calibri", size: 9.5, italic: true, color: { argb: "FFCBD5E1" } };
    subCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    subCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(2).height = 20;

    let cursorRow = 3;

    // Optional explanatory guide callout ("Como ler esta aba")
    if (sheetSpec.guideText) {
      ws.mergeCells(`A${cursorRow}:${lastBannerCol}${cursorRow}`);
      const guideCell = ws.getCell(`A${cursorRow}`);
      guideCell.value = sheetSpec.guideText;
      guideCell.font = { name: "Calibri", size: 9.5, color: { argb: "FF065F46" } };
      guideCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFECFDF5" } };
      guideCell.alignment = { vertical: "middle", horizontal: "left", wrapText: true, indent: 1 };
      guideCell.border = {
        top: { style: "thin", color: { argb: "FFA7F3D0" } },
        left: { style: "thick", color: { argb: "FF059669" } },
        bottom: { style: "thin", color: { argb: "FFA7F3D0" } },
        right: { style: "thin", color: { argb: "FFA7F3D0" } },
      };
      ws.getRow(cursorRow).height = sheetSpec.guideText.length > 200 ? 40 : 28;
      cursorRow += 1;
    }

    ws.getRow(cursorRow).height = 8;
    cursorRow += 1;

    // Optional KPI Cards (rendered in rows of up to 6 cards, each card spanning 2 columns)
    if (sheetSpec.kpis && sheetSpec.kpis.length > 0) {
      const kpisPerRow = Math.min(6, Math.max(1, Math.floor(maxCols / 2)));
      for (let startIdx = 0; startIdx < sheetSpec.kpis.length; startIdx += kpisPerRow) {
        const chunk = sheetSpec.kpis.slice(startIdx, startIdx + kpisPerRow);
        const labelRow = cursorRow;
        const valRow = cursorRow + 1;
        const subRow = cursorRow + 2;
        ws.getRow(labelRow).height = 18;
        ws.getRow(valRow).height = 26;
        ws.getRow(subRow).height = 16;

        chunk.forEach((kpi, idx) => {
          const c1 = 1 + idx * 2;
          const c2 = c1 + 1;
          ws.mergeCells(labelRow, c1, labelRow, c2);
          ws.mergeCells(valRow, c1, valRow, c2);
          ws.mergeCells(subRow, c1, subRow, c2);

          const accent = kpi.accentArgb || "FF1E3A8A";
          const lblCell = ws.getRow(labelRow).getCell(c1);
          lblCell.value = kpi.label.toUpperCase();
          lblCell.font = { name: "Calibri", size: 8.5, bold: true, color: { argb: "FF64748B" } };
          lblCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
          lblCell.alignment = { vertical: "middle", horizontal: "center" };

          const vCell = ws.getRow(valRow).getCell(c1);
          vCell.value = typeof kpi.value === "string" ? sanitizeSafeXlsxText(kpi.value) : kpi.value;
          vCell.font = { name: "Calibri", size: 15, bold: true, color: { argb: accent } };
          vCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
          vCell.alignment = { vertical: "middle", horizontal: "center" };
          if (kpi.numFmt) vCell.numFmt = kpi.numFmt;

          const sCell = ws.getRow(subRow).getCell(c1);
          sCell.value = kpi.sublabel || "";
          sCell.font = { name: "Calibri", size: 8, italic: true, color: { argb: "FF64748B" } };
          sCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
          sCell.alignment = { vertical: "middle", horizontal: "center" };

          for (let r = labelRow; r <= subRow; r++) {
            for (let c = c1; c <= c2; c++) {
              ws.getRow(r).getCell(c).border = {
                top: r === labelRow ? { style: "medium", color: { argb: accent } } : undefined,
                bottom: r === subRow ? { style: "thin", color: { argb: "FFCBD5E1" } } : undefined,
                left: c === c1 ? { style: "thin", color: { argb: "FFCBD5E1" } } : undefined,
                right: c === c2 ? { style: "thin", color: { argb: "FFCBD5E1" } } : undefined,
              };
            }
          }
        });

        cursorRow += 3;
        ws.getRow(cursorRow).height = 10;
        cursorRow += 1;
      }
    }

    // Track best column width across all sections
    const colWidths: number[] = Array.from({ length: maxCols }, () => 14);

    // Render Sections
    for (const sec of sheetSpec.sections) {
      sec.columns.forEach((col, i) => {
        if (col.width > (colWidths[i] ?? 0)) colWidths[i] = col.width;
      });
      const secLastCol = excelColLetter(Math.max(1, sec.columns.length));

      if (sec.title) {
        ws.mergeCells(`A${cursorRow}:${secLastCol}${cursorRow}`);
        const secCell = ws.getCell(`A${cursorRow}`);
        secCell.value = sec.title;
        secCell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
        secCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: sec.headerBgArgb || "FF1E3A5F" },
        };
        secCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
        ws.getRow(cursorRow).height = 24;
        cursorRow += 1;
      }

      const headerRowIdx = cursorRow;
      const headerRow = ws.getRow(headerRowIdx);
      headerRow.values = sec.columns.map((c) => c.header);
      headerRow.height = 28;
      headerRow.eachCell((cell: ExcelJS.Cell, colNum: number) => {
        const colSpec = sec.columns[colNum - 1];
        cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FFFFFFFF" } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: sec.title ? "FF334155" : sec.headerBgArgb || "FF1E3A5F" },
        };
        cell.alignment = {
          vertical: "middle",
          horizontal: colSpec?.align || "left",
          wrapText: true,
        };
        cell.border = thinBorder;
      });
      cursorRow += 1;

      const writeCellPayload = (
        cell: ExcelJS.Cell,
        rawVal: ExecutiveCellValue,
        colSpec: ExecutiveTableColumnSpec | undefined,
        zebraArgb: string,
      ) => {
        cell.border = thinBorder;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: zebraArgb } };
        cell.font = {
          name: colSpec?.isMono ? "Consolas" : "Calibri",
          size: colSpec?.isMono ? 8.5 : 9.5,
          bold: Boolean(colSpec?.bold),
          color: { argb: colSpec?.isMono ? "FF64748B" : "FF0F172A" },
        };
        cell.alignment = {
          vertical: "middle",
          horizontal: colSpec?.align || "left",
          wrapText: Boolean(colSpec?.wrapText),
        };
        if (colSpec?.numFmt) cell.numFmt = colSpec.numFmt;

        if (rawVal === null || rawVal === undefined || rawVal === "") {
          cell.value = "—";
          return;
        }
        if (typeof rawVal === "number") {
          cell.value = rawVal;
          return;
        }
        if (typeof rawVal === "string") {
          cell.value = sanitizeSafeXlsxText(rawVal);
          return;
        }
        if ("hyperlink" in rawVal) {
          cell.value = {
            text: sanitizeXlsxCell(rawVal.text),
            hyperlink: rawVal.hyperlink,
            tooltip: rawVal.tooltip,
          };
          cell.font = {
            name: "Calibri",
            size: 9,
            color: { argb: "FF1D4ED8" },
            underline: true,
          };
          return;
        }
        if ("formula" in rawVal) {
          cell.value = { formula: rawVal.formula };
          return;
        }
        if ("value" in rawVal) {
          cell.value =
            typeof rawVal.value === "string"
              ? sanitizeSafeXlsxText(rawVal.value)
              : rawVal.value;
          if (rawVal.numFmt) cell.numFmt = rawVal.numFmt;
          if (rawVal.badge) {
            const palette = BADGE_PALETTE[rawVal.badge] || BADGE_PALETTE.neutral;
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: palette.bg } };
            cell.font = {
              name: "Calibri",
              size: 9,
              bold: true,
              color: { argb: palette.fg },
            };
          } else if (rawVal.bold) {
            cell.font = { ...cell.font, bold: true };
          }
        }
      };

      if (sec.rows.length === 0) {
        ws.mergeCells(`A${cursorRow}:${secLastCol}${cursorRow}`);
        const emptyCell = ws.getCell(`A${cursorRow}`);
        emptyCell.value = sec.emptyMessage || "Nenhum registro encontrado para os filtros aplicados.";
        emptyCell.font = { name: "Calibri", size: 9.5, italic: true, color: { argb: "FF64748B" } };
        emptyCell.alignment = { vertical: "middle", horizontal: "center" };
        ws.getRow(cursorRow).height = 24;
        cursorRow += 1;
      } else {
        const dataStartRow = cursorRow;
        sec.rows.forEach((rowCells, rIdx) => {
          const r = dataStartRow + rIdx;
          const row = ws.getRow(r);
          const zebra = rIdx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
          let needsTallRow = false;

          sec.columns.forEach((colSpec, cIdx) => {
            const cell = row.getCell(cIdx + 1);
            const rawVal = rowCells[cIdx];
            writeCellPayload(cell, rawVal, colSpec, zebra);
            if (colSpec.wrapText && typeof rawVal === "string" && rawVal.length > 55) {
              needsTallRow = true;
            }
          });
          row.height = needsTallRow ? 32 : 22;
        });

        const dataEndRow = dataStartRow + sec.rows.length - 1;
        cursorRow = dataEndRow + 1;

        if (sec.enableAutoFilter) {
          ws.autoFilter = {
            from: `A${headerRowIdx}`,
            to: `${secLastCol}${dataEndRow}`,
          };
        }

        if (sec.totalRow) {
          const totalRow = ws.getRow(cursorRow);
          totalRow.height = 24;
          sec.columns.forEach((colSpec, cIdx) => {
            const cell = totalRow.getCell(cIdx + 1);
            const rawVal = sec.totalRow![cIdx];
            writeCellPayload(cell, rawVal, colSpec, "FFE2E8F0");
            cell.border = totalBorder;
            cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FF0F172A" } };
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
          });
          cursorRow += 1;
        }

        if (sec.averageRow) {
          const avgRow = ws.getRow(cursorRow);
          avgRow.height = 21;
          sec.columns.forEach((colSpec, cIdx) => {
            const cell = avgRow.getCell(cIdx + 1);
            const rawVal = sec.averageRow![cIdx];
            writeCellPayload(cell, rawVal, colSpec, "FFF8FAFC");
            cell.font = { name: "Calibri", size: 9, italic: true, color: { argb: "FF475569" } };
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
          });
          cursorRow += 1;
        }
      }

      ws.getRow(cursorRow).height = 12;
      cursorRow += 1;
    }

    ws.columns = colWidths.map((width) => ({ width }));
  }

  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf as ArrayBuffer);
}

export function generateCsvStringFromTabular(
  headers: readonly string[],
  rows: Array<Array<string | number | null | undefined>>,
): string {
  const lines: string[] = [headers.map(escapeCsvCell).join(";")];
  for (const row of rows) {
    lines.push(row.map((v) => escapeCsvCell(v ?? "")).join(";"));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
