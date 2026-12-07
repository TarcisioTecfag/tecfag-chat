import { z } from "zod";
import type postgres from "postgres";
import { client as defaultSqlClient } from "../../db";
import { ensureAuditOriginSchema } from "../audit/audit-schema";
import { parseFlexibleDateBound } from "../marketing/crm-reporting-service";
import { parseJsonArray } from "./custom-fields";
import {
  CRM_REPORT_MAX_IDENTIFIERS,
  escapeCsvCell,
  formatUtcIsoToBrtParts,
  parseIdentifierFilterList,
  resolveConversationChannelLabel,
  sanitizeXlsxCell,
  type CrmReportExportFormat,
  type ReportSqlClient,
  type StreamCompletionStats,
} from "./reports-service";

// ═══════════════════════════════════════════════════════════════════════════
// 💼 RELATÓRIO COMPLETO DE NEGOCIAÇÕES DO CRM — Multi-Tenant & Streaming
// ═══════════════════════════════════════════════════════════════════════════

export const CRM_DEALS_REPORT_XLSX_MAX_DEALS = 15_000;
export const CRM_DEALS_REPORT_XLSX_MAX_TOTAL_ROWS = 120_000;
const DEALS_STREAM_BATCH_SIZE = 150;
const INTELIPOST_DEAL_QUOTES_AGENT_TYPE = "intelipost_deal_quotes";

type SqlFragment = postgres.PendingQuery<postgres.Row[]>;
type SqlRow = postgres.Row;

export type DealReportDateTarget = "created" | "updated" | "closed" | "last_activity";

export const dealReportFilterSchema = z.object({
  pipelineId: z.string().trim().max(120).optional().nullable(),
  stageId: z.string().trim().max(120).optional().nullable(),
  stageName: z.string().trim().max(180).optional().nullable(),
  statuses: z
    .array(z.enum(["open", "won", "lost", "paused"]))
    .max(4)
    .optional()
    .default([]),
  operatorId: z.string().trim().max(120).optional().nullable(),
  sectorOrigin: z.string().trim().max(120).optional().nullable(),
  sectorCurrent: z.string().trim().max(120).optional().nullable(),
  campaign: z.string().trim().max(240).optional().nullable(),
  source: z.string().trim().max(240).optional().nullable(),
  lossReason: z.string().trim().max(240).optional().nullable(),
  search: z.string().trim().max(200).optional().nullable(),

  dateTarget: z
    .enum(["created", "updated", "closed", "last_activity"])
    .optional()
    .default("created"),
  dateFrom: z.string().trim().max(40).optional().nullable(),
  dateTo: z.string().trim().max(40).optional().nullable(),

  includeLegacy: z.boolean().optional().default(true),
  includeTestDeals: z.boolean().optional().default(false),

  // Seções incluídas na extração (todas ativas por padrão = 100% completo)
  includeCustomFields: z.boolean().optional().default(true),
  includeNotes: z.boolean().optional().default(true),
  includeActivities: z.boolean().optional().default(true),
  includeFiles: z.boolean().optional().default(true),
  includeProductsAndProposals: z.boolean().optional().default(true),
  includeEmailsAndBriefings: z.boolean().optional().default(true),
  includeContactsAndConversations: z.boolean().optional().default(true),
  includeEventsHistory: z.boolean().optional().default(true),

  identifiers: z.array(z.string().max(160)).max(CRM_REPORT_MAX_IDENTIFIERS).optional().default([]),
});

export type DealReportFilters = z.infer<typeof dealReportFilterSchema>;

export const dealReportExportRequestSchema = z.object({
  format: z.enum(["xlsx", "csv", "json"]).default("xlsx"),
  filters: dealReportFilterSchema.default({}),
});

export type DealReportExportRequest = z.infer<typeof dealReportExportRequestSchema>;

// ─── Helpers Puros ──────────────────────────────────────────────────────────

export function formatDealStatusLabel(status: string | null | undefined): string {
  switch (
    String(status || "")
      .trim()
      .toLowerCase()
  ) {
    case "open":
      return "Em andamento";
    case "won":
      return "Ganha";
    case "lost":
      return "Perdida";
    case "paused":
      return "Pausada";
    default:
      return String(status || "");
  }
}

export function formatActivityTypeLabel(type: string | null | undefined): string {
  switch (
    String(type || "")
      .trim()
      .toLowerCase()
  ) {
    case "note":
      return "Anotação";
    case "task":
      return "Tarefa";
    case "call":
      return "Ligação";
    case "meeting":
      return "Reunião";
    case "system_event":
      return "Evento do Sistema";
    default:
      return String(type || "");
  }
}

export function formatActivityStatusLabel(status: string | null | undefined): string {
  switch (
    String(status || "")
      .trim()
      .toLowerCase()
  ) {
    case "pending":
      return "Pendente";
    case "completed":
      return "Concluída";
    case "cancelled":
      return "Cancelada";
    default:
      return String(status || "");
  }
}

export function formatDealEventTypeLabel(eventType: string | null | undefined): string {
  switch (
    String(eventType || "")
      .trim()
      .toLowerCase()
  ) {
    case "created":
      return "Negociação criada";
    case "stage_changed":
      return "Etapa alterada";
    case "status_changed":
      return "Status alterado";
    case "value_changed":
      return "Valor alterado";
    case "operator_changed":
      return "Responsável alterado";
    case "contact_linked":
      return "Contato vinculado";
    case "contact_unlinked":
      return "Contato desvinculado";
    case "conversation_linked":
      return "Conversa vinculada";
    case "conversation_unlinked":
      return "Conversa desvinculada";
    default:
      return String(eventType || "");
  }
}

export function formatProposalStatusLabel(status: string | null | undefined): string {
  switch (
    String(status || "")
      .trim()
      .toLowerCase()
  ) {
    case "draft":
      return "Rascunho";
    case "copied":
      return "Copiada";
    case "sent":
      return "Enviada";
    case "accepted":
      return "Aceita";
    case "rejected":
      return "Rejeitada";
    case "expired":
      return "Expirada";
    default:
      return String(status || "");
  }
}

export function formatContactRoleLabel(role: string | null | undefined): string {
  switch (
    String(role || "")
      .trim()
      .toLowerCase()
  ) {
    case "buyer":
      return "Comprador";
    case "technical":
      return "Técnico";
    case "decision_maker":
      return "Decisor";
    case "user":
      return "Usuário";
    case "other":
      return "Outro";
    default:
      return String(role || "");
  }
}

export function formatFileSizeReadable(bytes: number | null | undefined): string {
  const num = Number(bytes ?? 0);
  if (!Number.isFinite(num) || num <= 0) return "0 B";
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatCurrencyPtBr(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const num = Number(value);
  if (!Number.isFinite(num)) return "";
  return num.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function stripHtmlToText(html: string | null | undefined): string {
  if (!html) return "";
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function buildDealsReportFilename(
  tenantId: string,
  format: CrmReportExportFormat,
  now: Date = new Date(),
): string {
  const safeTenant = String(tenantId || "tenant")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  const parts = formatUtcIsoToBrtParts(now);
  const dateToken = parts.date
    ? parts.date.split("/").reverse().join("-")
    : now.toISOString().slice(0, 10);
  const timeToken = parts.time ? parts.time.replace(/:/g, "").slice(0, 4) : "0000";
  return `relatorio_negociacoes_${safeTenant}_${dateToken}_${timeToken}.${format}`;
}

// ─── Decodificação de Campos Personalizados ─────────────────────────────────

export interface DealCustomFieldDef {
  id: string;
  entityType: string;
  name: string;
  fieldType: string;
  options: Array<{ id: string; label: string }>;
  sortOrder: number;
  archivedAt: string | null;
}

function normalizeFieldKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function parseJsonObjectSafe(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
    return {};
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

export function decodeCustomFieldsMap(
  rawCustomFields: unknown,
  definitions: DealCustomFieldDef[],
): {
  decodedByName: Record<string, string>;
  extraByName: Record<string, string>;
  raw: Record<string, unknown>;
} {
  const raw = parseJsonObjectSafe(rawCustomFields);
  const defById = new Map<string, DealCustomFieldDef>();
  const defByNormName = new Map<string, DealCustomFieldDef>();
  for (const def of definitions) {
    defById.set(def.id, def);
    defByNormName.set(normalizeFieldKey(def.name), def);
  }

  const decodedByName: Record<string, string> = {};
  const extraByName: Record<string, string> = {};

  const formatValue = (def: DealCustomFieldDef | undefined, val: unknown): string => {
    if (val === null || val === undefined) return "";
    const optionLabelById = new Map((def?.options ?? []).map((o) => [o.id, o.label]));
    if (Array.isArray(val)) {
      const items = val
        .map((item) => {
          if (item === null || item === undefined) return "";
          if (typeof item === "string") return optionLabelById.get(item) || item.trim();
          if (typeof item === "object") {
            const obj = item as Record<string, unknown>;
            return String(obj.label ?? obj.name ?? JSON.stringify(obj));
          }
          return String(item);
        })
        .filter(Boolean);
      return items.join(", ");
    }
    if (typeof val === "boolean") return val ? "Sim" : "Não";
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (!trimmed) return "";
      return optionLabelById.get(trimmed) || trimmed;
    }
    if (typeof val === "number") return Number.isFinite(val) ? String(val) : "";
    if (typeof val === "object") {
      const obj = val as Record<string, unknown>;
      if (typeof obj.label === "string") return obj.label;
      if (typeof obj.name === "string") return obj.name;
      return JSON.stringify(obj);
    }
    return String(val);
  };

  for (const [key, value] of Object.entries(raw)) {
    const def = defById.get(key) || defByNormName.get(normalizeFieldKey(key));
    const formatted = formatValue(def, value);
    if (!formatted) continue;
    if (def) {
      decodedByName[def.name] = formatted;
    } else {
      extraByName[key] = formatted;
    }
  }

  return { decodedByName, extraByName, raw };
}

function formatAddressFlat(rawAddress: unknown): string {
  const addr = parseJsonObjectSafe(rawAddress);
  const street = String(addr.street ?? addr.logradouro ?? "").trim();
  const number = String(addr.number ?? addr.numero ?? "").trim();
  const complement = String(addr.complement ?? addr.complemento ?? "").trim();
  const neighborhood = String(addr.neighborhood ?? addr.bairro ?? "").trim();
  const city = String(addr.city ?? addr.cidade ?? "").trim();
  const state = String(addr.state ?? addr.uf ?? "").trim();
  const zip = String(addr.zipCode ?? addr.cep ?? "").trim();
  const parts = [
    street ? `${street}${number ? `, ${number}` : ""}${complement ? ` (${complement})` : ""}` : "",
    neighborhood,
    city && state ? `${city}/${state}` : city || state,
    zip ? `CEP ${zip}` : "",
  ].filter(Boolean);
  return parts.join(" — ");
}

// ─── Construtor SQL Multi-Tenant Seguro ─────────────────────────────────────

function joinSqlAnd(sql: ReportSqlClient, parts: SqlFragment[]): SqlFragment {
  return parts.reduce((acc, curr, idx) => (idx === 0 ? curr : sql`${acc} AND ${curr}`));
}

function joinSqlOr(sql: ReportSqlClient, parts: SqlFragment[]): SqlFragment {
  return parts.reduce((acc, curr, idx) => (idx === 0 ? curr : sql`${acc} OR ${curr}`));
}

function toPgNaiveUtcTimestampString(isoUtc: string): string {
  return new Date(isoUtc).toISOString().replace(/Z$/i, "");
}

function resolveDealDates(filters: DealReportFilters): {
  startIso: string | null;
  endIso: string | null;
} {
  const startIso = filters.dateFrom ? parseFlexibleDateBound(filters.dateFrom, "start") : null;
  const endIso = filters.dateTo ? parseFlexibleDateBound(filters.dateTo, "end") : null;
  if (filters.dateFrom && !startIso) {
    throw new Error("Data inicial inválida. Use o formato YYYY-MM-DD.");
  }
  if (filters.dateTo && !endIso) {
    throw new Error("Data final inválida. Use o formato YYYY-MM-DD.");
  }
  if (startIso && endIso && new Date(startIso).getTime() > new Date(endIso).getTime()) {
    throw new Error("A data inicial não pode ser posterior à data final.");
  }
  return { startIso, endIso };
}

function extractDocumentDigitsFromIdentifiers(rawIdentifiers: string[]): string[] {
  const set = new Set<string>();
  for (const item of rawIdentifiers) {
    const trimmed = String(item ?? "").trim();
    if (!trimmed) continue;
    const digits = trimmed.replace(/\D/g, "");
    if (digits.length === 11 || digits.length === 14) {
      set.add(digits);
    }
  }
  return Array.from(set);
}

function buildDealsFilterWhere(
  sql: ReportSqlClient,
  tenantId: string,
  filters: DealReportFilters,
  authorizedPipelineIds?: string[] | null,
): {
  where: SqlFragment;
  parsedIdentifiers: ReturnType<typeof parseIdentifierFilterList> & { documentDigits: string[] };
} {
  const dates = resolveDealDates(filters);
  const baseParsed = parseIdentifierFilterList(filters.identifiers);
  const documentDigits = extractDocumentDigitsFromIdentifiers(filters.identifiers);
  const parsedIdentifiers = {
    ...baseParsed,
    documentDigits,
    hasAnyValidMatcher: baseParsed.hasAnyValidMatcher || documentDigits.length > 0,
  };

  const conditions: SqlFragment[] = [sql`d.tenant_id = ${tenantId}`];

  // Restrição de funis autorizados da sessão (RBAC pipelineScope)
  if (Array.isArray(authorizedPipelineIds)) {
    if (authorizedPipelineIds.length === 0) {
      conditions.push(sql`1 = 0`);
    } else {
      conditions.push(sql`d.pipeline_id = ANY(${authorizedPipelineIds}::text[])`);
    }
  }

  if (!filters.includeTestDeals) {
    conditions.push(sql`COALESCE(d.is_test, false) = false`);
  }
  if (!filters.includeLegacy) {
    conditions.push(sql`COALESCE(d.is_legacy, false) = false`);
  }
  if (filters.pipelineId) {
    conditions.push(sql`d.pipeline_id = ${filters.pipelineId}`);
  }
  if (filters.stageId) {
    conditions.push(sql`d.stage_id = ${filters.stageId}`);
  }
  if (filters.stageName) {
    const upperStage = filters.stageName.trim().toUpperCase();
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM crm_stages st_f
        WHERE st_f.tenant_id = ${tenantId}
          AND st_f.id = d.stage_id
          AND UPPER(TRIM(st_f.name)) = ${upperStage}
      )`,
    );
  }
  if (filters.statuses.length > 0) {
    conditions.push(sql`d.status = ANY(${filters.statuses}::text[])`);
  }
  if (filters.operatorId) {
    if (filters.operatorId === "__unassigned__") {
      conditions.push(sql`d.operator_id IS NULL`);
    } else {
      conditions.push(sql`d.operator_id = ${filters.operatorId}`);
    }
  }
  if (filters.sectorOrigin) {
    conditions.push(sql`COALESCE(d.sector_origin, '') = ${filters.sectorOrigin}`);
  }
  if (filters.sectorCurrent) {
    conditions.push(sql`COALESCE(d.sector_current, '') = ${filters.sectorCurrent}`);
  }
  if (filters.campaign) {
    conditions.push(sql`COALESCE(d.campaign, '') ILIKE ${`%${filters.campaign}%`}`);
  }
  if (filters.source) {
    conditions.push(sql`COALESCE(d.source, '') ILIKE ${`%${filters.source}%`}`);
  }
  if (filters.lossReason) {
    conditions.push(sql`COALESCE(d.loss_reason, '') ILIKE ${`%${filters.lossReason}%`}`);
  }
  if (filters.search) {
    const pattern = `%${filters.search}%`;
    conditions.push(
      sql`(
        d.id ILIKE ${pattern}
        OR COALESCE(d.rd_deal_id, '') ILIKE ${pattern}
        OR COALESCE(d.title, '') ILIKE ${pattern}
        OR COALESCE(d.campaign, '') ILIKE ${pattern}
        OR COALESCE(d.source, '') ILIKE ${pattern}
        OR COALESCE(d.loss_reason, '') ILIKE ${pattern}
        OR EXISTS (
          SELECT 1 FROM crm_accounts acc_s
          WHERE acc_s.tenant_id = ${tenantId}
            AND acc_s.id = d.account_id
            AND (
              COALESCE(acc_s.name, '') ILIKE ${pattern}
              OR COALESCE(acc_s.trade_name, '') ILIKE ${pattern}
              OR COALESCE(acc_s.document, '') ILIKE ${pattern}
            )
        )
        OR EXISTS (
          SELECT 1 FROM crm_deal_contacts dc_s
          JOIN contacts c_s ON c_s.id = dc_s.contact_id AND c_s.tenant_id = dc_s.tenant_id
          WHERE dc_s.tenant_id = ${tenantId}
            AND dc_s.deal_id = d.id
            AND (
              COALESCE(c_s.name, '') ILIKE ${pattern}
              OR COALESCE(c_s.phone, '') ILIKE ${pattern}
              OR COALESCE(c_s.email, '') ILIKE ${pattern}
            )
        )
      )`,
    );
  }

  // Período conforme alvo selecionado
  if (dates.startIso || dates.endIso) {
    const startTs = dates.startIso ? toPgNaiveUtcTimestampString(dates.startIso) : null;
    const endTs = dates.endIso ? toPgNaiveUtcTimestampString(dates.endIso) : null;

    if (filters.dateTarget === "updated") {
      if (startTs) conditions.push(sql`d.updated_at >= ${startTs}::timestamp`);
      if (endTs) conditions.push(sql`d.updated_at <= ${endTs}::timestamp`);
    } else if (filters.dateTarget === "closed") {
      if (startTs) {
        conditions.push(sql`COALESCE(d.closed_at, d.won_at, d.lost_at) >= ${startTs}::timestamp`);
      }
      if (endTs) {
        conditions.push(sql`COALESCE(d.closed_at, d.won_at, d.lost_at) <= ${endTs}::timestamp`);
      }
    } else if (filters.dateTarget === "last_activity") {
      if (startTs) conditions.push(sql`d.last_activity_at >= ${startTs}::timestamp`);
      if (endTs) conditions.push(sql`d.last_activity_at <= ${endTs}::timestamp`);
    } else {
      if (startTs) conditions.push(sql`d.created_at >= ${startTs}::timestamp`);
      if (endTs) conditions.push(sql`d.created_at <= ${endTs}::timestamp`);
    }
  }

  // Lista externa de identificadores
  if (parsedIdentifiers.hasInput) {
    if (!parsedIdentifiers.hasAnyValidMatcher) {
      conditions.push(sql`1 = 0`);
    } else {
      const orParts: SqlFragment[] = [];
      if (parsedIdentifiers.dealIds.length > 0) {
        orParts.push(sql`d.id = ANY(${parsedIdentifiers.dealIds}::text[])`);
      }
      if (parsedIdentifiers.rdDealIds.length > 0) {
        orParts.push(
          sql`LOWER(COALESCE(d.rd_deal_id, '')) = ANY(${parsedIdentifiers.rdDealIds}::text[])`,
        );
      }
      if (parsedIdentifiers.conversationIds.length > 0) {
        orParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_conversation_deals cd_f
            WHERE cd_f.tenant_id = ${tenantId}
              AND cd_f.deal_id = d.id
              AND cd_f.conversation_id = ANY(${parsedIdentifiers.conversationIds}::text[])
          )`,
        );
      }
      if (parsedIdentifiers.contactIds.length > 0) {
        orParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_deal_contacts dc_f
            WHERE dc_f.tenant_id = ${tenantId}
              AND dc_f.deal_id = d.id
              AND dc_f.contact_id = ANY(${parsedIdentifiers.contactIds}::text[])
          )`,
        );
      }
      if (parsedIdentifiers.documentDigits.length > 0) {
        orParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_accounts acc_doc
            WHERE acc_doc.tenant_id = ${tenantId}
              AND acc_doc.id = d.account_id
              AND regexp_replace(COALESCE(acc_doc.document, ''), '[^0-9]', '', 'g') = ANY(${parsedIdentifiers.documentDigits}::text[])
          )`,
        );
        orParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_deal_contacts dc_doc
            JOIN contacts c_doc ON c_doc.id = dc_doc.contact_id AND c_doc.tenant_id = dc_doc.tenant_id
            WHERE dc_doc.tenant_id = ${tenantId}
              AND dc_doc.deal_id = d.id
              AND (
                regexp_replace(COALESCE(c_doc.cnpj, ''), '[^0-9]', '', 'g') = ANY(${parsedIdentifiers.documentDigits}::text[])
                OR regexp_replace(COALESCE(c_doc.cpf, ''), '[^0-9]', '', 'g') = ANY(${parsedIdentifiers.documentDigits}::text[])
              )
          )`,
        );
      }
      if (parsedIdentifiers.emails.length > 0) {
        orParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_accounts acc_em
            WHERE acc_em.tenant_id = ${tenantId}
              AND acc_em.id = d.account_id
              AND LOWER(TRIM(COALESCE(acc_em.email, ''))) = ANY(${parsedIdentifiers.emails}::text[])
          )`,
        );
        orParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_deal_contacts dc_em
            JOIN contacts c_em ON c_em.id = dc_em.contact_id AND c_em.tenant_id = dc_em.tenant_id
            WHERE dc_em.tenant_id = ${tenantId}
              AND dc_em.deal_id = d.id
              AND LOWER(TRIM(COALESCE(c_em.email, ''))) = ANY(${parsedIdentifiers.emails}::text[])
          )`,
        );
      }
      if (parsedIdentifiers.phoneTerms.length > 0) {
        orParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_deal_contacts dc_ph
            JOIN contacts c_ph ON c_ph.id = dc_ph.contact_id AND c_ph.tenant_id = dc_ph.tenant_id
            WHERE dc_ph.tenant_id = ${tenantId}
              AND dc_ph.deal_id = d.id
              AND (
                regexp_replace(COALESCE(c_ph.phone, ''), '[^0-9]', '', 'g') = ANY(${parsedIdentifiers.phoneTerms}::text[])
                OR EXISTS (
                  SELECT 1 FROM contact_phones cp_ph
                  WHERE cp_ph.tenant_id = ${tenantId}
                    AND cp_ph.contact_id = c_ph.id
                    AND (
                      cp_ph.phone_identity = ANY(${parsedIdentifiers.phoneTerms}::text[])
                      OR regexp_replace(COALESCE(cp_ph.phone, ''), '[^0-9]', '', 'g') = ANY(${parsedIdentifiers.phoneTerms}::text[])
                    )
                )
              )
          )`,
        );
        orParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_accounts acc_ph
            WHERE acc_ph.tenant_id = ${tenantId}
              AND acc_ph.id = d.account_id
              AND regexp_replace(COALESCE(acc_ph.phone, ''), '[^0-9]', '', 'g') = ANY(${parsedIdentifiers.phoneTerms}::text[])
          )`,
        );
      }
      conditions.push(sql`(${joinSqlOr(sql, orParts)})`);
    }
  }

  return {
    where: joinSqlAnd(sql, conditions),
    parsedIdentifiers,
  };
}

// ─── Carregamento de Metadados Compartilhados do Tenant ─────────────────────

interface TenantDealReportContext {
  dealCustomFieldDefs: DealCustomFieldDef[];
  accountCustomFieldDefs: DealCustomFieldDef[];
  contactCustomFieldDefs: DealCustomFieldDef[];
  operatorNameById: Map<string, string>;
  operatorEmailById: Map<string, string>;
  pipelineNameById: Map<string, string>;
  stageNameById: Map<string, string>;
}

async function loadTenantDealReportContext(
  sql: ReportSqlClient,
  tenantId: string,
): Promise<TenantDealReportContext> {
  const [cfRows, opRows, pipeRows, stageRows] = await Promise.all([
    sql`
      SELECT id, entity_type, name, field_type, options, sort_order, archived_at
      FROM crm_custom_field_definitions
      WHERE tenant_id = ${tenantId}
        AND entity_type IN ('deal', 'company', 'contact')
      ORDER BY sort_order ASC, name ASC
    `,
    sql`
      SELECT id, name, email
      FROM operators
      WHERE tenant_id = ${tenantId}
    `,
    sql`
      SELECT id, name
      FROM crm_pipelines
      WHERE tenant_id = ${tenantId}
    `,
    sql`
      SELECT id, name
      FROM crm_stages
      WHERE tenant_id = ${tenantId}
    `,
  ]);

  const toDef = (r: SqlRow): DealCustomFieldDef => ({
    id: String(r.id),
    entityType: String(r.entity_type || "deal"),
    name: String(r.name || ""),
    fieldType: String(r.field_type || "text"),
    options: parseJsonArray<{ id: string; label: string }>(r.options),
    sortOrder: Number(r.sort_order ?? 0),
    archivedAt: r.archived_at ? String(r.archived_at) : null,
  });

  const allDefs = cfRows.map(toDef);
  const dealCustomFieldDefs = allDefs.filter((d) => d.entityType === "deal");
  const accountCustomFieldDefs = allDefs.filter((d) => d.entityType === "company");
  const contactCustomFieldDefs = allDefs.filter((d) => d.entityType === "contact");

  const operatorNameById = new Map<string, string>();
  const operatorEmailById = new Map<string, string>();
  for (const r of opRows) {
    operatorNameById.set(String(r.id), String(r.name || ""));
    operatorEmailById.set(String(r.id), String(r.email || ""));
  }

  const pipelineNameById = new Map<string, string>();
  for (const r of pipeRows) pipelineNameById.set(String(r.id), String(r.name || ""));

  const stageNameById = new Map<string, string>();
  for (const r of stageRows) stageNameById.set(String(r.id), String(r.name || ""));

  return {
    dealCustomFieldDefs,
    accountCustomFieldDefs,
    contactCustomFieldDefs,
    operatorNameById,
    operatorEmailById,
    pipelineNameById,
    stageNameById,
  };
}

// ─── 1. Prévia & Contagens Exatas por Entidade ──────────────────────────────

export interface DealReportSampleRow {
  dealId: string;
  rdDealId: string;
  title: string;
  pipelineName: string;
  stageName: string;
  statusLabel: string;
  value: number;
  operatorName: string;
  accountName: string;
  createdAtBrt: string;
  notesCount: number;
  filesCount: number;
  customFieldsCount: number;
}

export interface DealReportPreviewResult {
  tenantId: string;
  totalDeals: number;
  totalValue: number;
  statusBreakdown: {
    open: number;
    won: number;
    lost: number;
    paused: number;
  };
  subEntityCounts: {
    notes: number;
    activities: number;
    files: number;
    products: number;
    proposals: number;
    emails: number;
    questionnaires: number;
    contacts: number;
    conversations: number;
    events: number;
  };
  customFieldDefinitionsCount: number;
  estimatedXlsxTotalRows: number;
  xlsxAllowed: boolean;
  xlsxMaxDeals: number;
  xlsxMaxTotalRows: number;
  recommendedFormat: CrmReportExportFormat;
  sampleRows: DealReportSampleRow[];
}

export async function previewDealsFullReport(
  tenantId: string,
  rawFilters: Partial<DealReportFilters>,
  sql: ReportSqlClient = defaultSqlClient,
  authorizedPipelineIds?: string[] | null,
): Promise<DealReportPreviewResult> {
  const filters = dealReportFilterSchema.parse(rawFilters);
  const { where } = buildDealsFilterWhere(sql, tenantId, filters, authorizedPipelineIds);

  const [dealStatsRow] = await sql`
    SELECT
      COUNT(*)::int AS total_deals,
      COALESCE(SUM(COALESCE(d.value::numeric, 0)), 0)::float8 AS total_value,
      COUNT(*) FILTER (WHERE d.status = 'open')::int AS open_count,
      COUNT(*) FILTER (WHERE d.status = 'won')::int AS won_count,
      COUNT(*) FILTER (WHERE d.status = 'lost')::int AS lost_count,
      COUNT(*) FILTER (WHERE d.status = 'paused')::int AS paused_count
    FROM crm_deals d
    WHERE ${where}
  `;

  const totalDeals = Number(dealStatsRow?.total_deals ?? 0);

  const [subCountsRow, cfCountRow, sampleRowsRaw] = await Promise.all([
    totalDeals > 0
      ? sql`
          WITH matched_deals AS (
            SELECT d.id FROM crm_deals d WHERE ${where}
          )
          SELECT
            (SELECT COUNT(*)::int FROM crm_deal_activities a JOIN matched_deals md ON md.id = a.deal_id WHERE a.tenant_id = ${tenantId} AND a.type = 'note') AS notes_count,
            (SELECT COUNT(*)::int FROM crm_deal_activities a JOIN matched_deals md ON md.id = a.deal_id WHERE a.tenant_id = ${tenantId} AND a.type <> 'note') AS activities_count,
            (SELECT COUNT(*)::int FROM crm_deal_files f JOIN matched_deals md ON md.id = f.deal_id WHERE f.tenant_id = ${tenantId}) AS files_count,
            (SELECT COUNT(*)::int FROM crm_deal_products dp JOIN matched_deals md ON md.id = dp.deal_id WHERE dp.tenant_id = ${tenantId}) AS products_count,
            (SELECT COUNT(*)::int FROM crm_proposals pr JOIN matched_deals md ON md.id = pr.deal_id WHERE pr.tenant_id = ${tenantId}) AS proposals_count,
            (SELECT COUNT(*)::int FROM crm_deal_emails em JOIN matched_deals md ON md.id = em.deal_id WHERE em.tenant_id = ${tenantId}) AS emails_count,
            (SELECT COUNT(*)::int FROM crm_deal_questionnaires q JOIN matched_deals md ON md.id = q.deal_id WHERE q.tenant_id = ${tenantId}) AS questionnaires_count,
            (SELECT COUNT(*)::int FROM crm_deal_contacts dc JOIN matched_deals md ON md.id = dc.deal_id WHERE dc.tenant_id = ${tenantId}) AS contacts_count,
            (SELECT COUNT(*)::int FROM crm_conversation_deals cd JOIN matched_deals md ON md.id = cd.deal_id WHERE cd.tenant_id = ${tenantId}) AS conversations_count,
            (SELECT COUNT(*)::int FROM crm_deal_events ev JOIN matched_deals md ON md.id = ev.deal_id WHERE ev.tenant_id = ${tenantId}) AS events_count
        `
      : Promise.resolve([{}]),
    sql`
      SELECT COUNT(*)::int AS cnt
      FROM crm_custom_field_definitions
      WHERE tenant_id = ${tenantId}
        AND entity_type = 'deal'
        AND archived_at IS NULL
    `,
    totalDeals > 0
      ? sql`
          SELECT
            d.id,
            d.rd_deal_id,
            d.title,
            d.status,
            COALESCE(d.value::numeric, 0)::float8 AS value_num,
            d.custom_fields,
            to_char(d.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
            p.name AS pipeline_name,
            st.name AS stage_name,
            op.name AS operator_name,
            COALESCE(acc.name, acc.trade_name, '') AS account_name,
            (SELECT COUNT(*)::int FROM crm_deal_activities a WHERE a.tenant_id = ${tenantId} AND a.deal_id = d.id AND a.type = 'note') AS notes_count,
            (SELECT COUNT(*)::int FROM crm_deal_files f WHERE f.tenant_id = ${tenantId} AND f.deal_id = d.id) AS files_count
          FROM crm_deals d
          LEFT JOIN crm_pipelines p ON p.id = d.pipeline_id AND p.tenant_id = d.tenant_id
          LEFT JOIN crm_stages st ON st.id = d.stage_id AND st.tenant_id = d.tenant_id
          LEFT JOIN operators op ON op.id = d.operator_id AND op.tenant_id = d.tenant_id
          LEFT JOIN crm_accounts acc ON acc.id = d.account_id AND acc.tenant_id = d.tenant_id
          WHERE ${where}
          ORDER BY d.updated_at DESC NULLS LAST, d.id ASC
          LIMIT 6
        `
      : Promise.resolve([]),
  ]);

  const sc = (subCountsRow[0] || {}) as SqlRow;
  const subEntityCounts = {
    notes: Number(sc.notes_count ?? 0),
    activities: Number(sc.activities_count ?? 0),
    files: Number(sc.files_count ?? 0),
    products: Number(sc.products_count ?? 0),
    proposals: Number(sc.proposals_count ?? 0),
    emails: Number(sc.emails_count ?? 0),
    questionnaires: Number(sc.questionnaires_count ?? 0),
    contacts: Number(sc.contacts_count ?? 0),
    conversations: Number(sc.conversations_count ?? 0),
    events: Number(sc.events_count ?? 0),
  };

  // Calcula total estimado de linhas somando apenas as abas habilitadas nos toggles
  const estimatedXlsxTotalRows =
    totalDeals +
    (filters.includeNotes ? subEntityCounts.notes : 0) +
    (filters.includeActivities ? subEntityCounts.activities : 0) +
    (filters.includeFiles ? subEntityCounts.files : 0) +
    (filters.includeProductsAndProposals
      ? subEntityCounts.products + subEntityCounts.proposals
      : 0) +
    (filters.includeEmailsAndBriefings
      ? subEntityCounts.emails + subEntityCounts.questionnaires
      : 0) +
    (filters.includeContactsAndConversations
      ? subEntityCounts.contacts + subEntityCounts.conversations
      : 0) +
    (filters.includeEventsHistory ? subEntityCounts.events : 0);

  const xlsxAllowed =
    totalDeals <= CRM_DEALS_REPORT_XLSX_MAX_DEALS &&
    estimatedXlsxTotalRows <= CRM_DEALS_REPORT_XLSX_MAX_TOTAL_ROWS;

  const sampleRows: DealReportSampleRow[] = sampleRowsRaw.map((row: SqlRow) => {
    const cfObj = parseJsonObjectSafe(row.custom_fields);
    const filledCf = Object.values(cfObj).filter(
      (v) => v !== null && v !== undefined && String(v).trim() !== "",
    ).length;
    return {
      dealId: String(row.id),
      rdDealId: String(row.rd_deal_id || ""),
      title: String(row.title || ""),
      pipelineName: String(row.pipeline_name || ""),
      stageName: String(row.stage_name || ""),
      statusLabel: formatDealStatusLabel(String(row.status || "")),
      value: Number(row.value_num ?? 0),
      operatorName: String(row.operator_name || ""),
      accountName: String(row.account_name || ""),
      createdAtBrt: formatUtcIsoToBrtParts(String(row.created_at_iso || "")).full,
      notesCount: Number(row.notes_count ?? 0),
      filesCount: Number(row.files_count ?? 0),
      customFieldsCount: filledCf,
    };
  });

  return {
    tenantId,
    totalDeals,
    totalValue: Number(dealStatsRow?.total_value ?? 0),
    statusBreakdown: {
      open: Number(dealStatsRow?.open_count ?? 0),
      won: Number(dealStatsRow?.won_count ?? 0),
      lost: Number(dealStatsRow?.lost_count ?? 0),
      paused: Number(dealStatsRow?.paused_count ?? 0),
    },
    subEntityCounts,
    customFieldDefinitionsCount: Number(cfCountRow[0]?.cnt ?? 0),
    estimatedXlsxTotalRows,
    xlsxAllowed,
    xlsxMaxDeals: CRM_DEALS_REPORT_XLSX_MAX_DEALS,
    xlsxMaxTotalRows: CRM_DEALS_REPORT_XLSX_MAX_TOTAL_ROWS,
    recommendedFormat: xlsxAllowed ? "xlsx" : "csv",
    sampleRows,
  };
}

// ─── 2. Estruturas Enriquecidas & Leitura em Lotes (Keyset Cursor) ──────────

export interface EnrichedDealRecord {
  dealId: string;
  rdDealId: string;
  rdDealUrl: string;
  title: string;
  status: string;
  statusLabel: string;
  value: number;
  currency: string;
  rating: number;
  pipelineId: string;
  pipelineName: string;
  originalPipelineId: string;
  originalPipelineName: string;
  stageId: string;
  stageName: string;
  sectorOrigin: string;
  sectorCurrent: string;
  operatorId: string;
  operatorName: string;
  operatorEmail: string;
  closedByOperatorName: string;
  lossReason: string;
  pausedReason: string;
  entryChannel: string;
  source: string;
  campaign: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  utmTerm: string;
  clickId: string;
  landingPage: string;
  aiPriorityScore: number | null;
  aiPriorityLevel: string;
  aiPriorityReason: string;
  isLegacy: boolean;
  isTest: boolean;
  createdAtIso: string;
  updatedAtIso: string;
  lastActivityAtIso: string;
  expectedCloseDateIso: string;
  wonAtIso: string;
  lostAtIso: string;
  closedAtIso: string;
  customFields: Record<string, string>;
  extraCustomFields: Record<string, string>;
  customFieldsRaw: Record<string, unknown>;
  account: {
    id: string;
    name: string;
    tradeName: string;
    type: string;
    segment: string;
    documentType: string;
    document: string;
    email: string;
    phone: string;
    website: string;
    notes: string;
    addressFormatted: string;
    addressRaw: Record<string, unknown>;
    customFields: Record<string, string>;
  } | null;
  contacts: Array<{
    contactId: string;
    isPrimary: boolean;
    role: string;
    roleLabel: string;
    name: string;
    phone: string;
    secondaryPhones: string[];
    email: string;
    cnpj: string;
    cpf: string;
    tags: string[];
    mainChannel: string;
    responsibleName: string;
    customFields: Record<string, string>;
  }>;
  conversations: Array<{
    conversationId: string;
    origin: string;
    isActive: boolean;
    channel: string;
    queueState: string;
    operatorName: string;
    lastMessageTimeIso: string;
    createdAtIso: string;
  }>;
  notes: Array<{
    id: string;
    title: string;
    description: string;
    isPinned: boolean;
    authorName: string;
    conversationId: string;
    editHistory: unknown[];
    createdAtIso: string;
    updatedAtIso: string;
  }>;
  activities: Array<{
    id: string;
    type: string;
    typeLabel: string;
    status: string;
    statusLabel: string;
    title: string;
    description: string;
    dueDateIso: string;
    completedAtIso: string;
    completionNote: string;
    authorName: string;
    assigneeNames: string[];
    conversationId: string;
    createdAtIso: string;
  }>;
  files: Array<{
    id: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
    fileSizeFormatted: string;
    uploadedByName: string;
    conversationId: string;
    storageProvider: string;
    storagePath: string;
    storageKey: string;
    downloadUrl: string;
    metadata: Record<string, unknown>;
    createdAtIso: string;
  }>;
  products: Array<{
    id: string;
    productId: string;
    name: string;
    sku: string;
    category: string;
    quantity: number;
    unit: string;
    unitPrice: number;
    discountPercent: number;
    totalPrice: number;
    notes: string;
    createdAtIso: string;
  }>;
  proposals: Array<{
    id: string;
    proposalNumber: string;
    title: string;
    status: string;
    statusLabel: string;
    subtotal: number;
    discount: number;
    total: number;
    paymentTerms: string;
    deliveryTerms: string;
    validityDays: number;
    items: unknown[];
    notes: string;
    createdByName: string;
    sentAtIso: string;
    acceptedAtIso: string;
    rejectedAtIso: string;
    createdAtIso: string;
  }>;
  emails: Array<{
    id: string;
    direction: string;
    fromAddress: string;
    toAddress: string;
    ccAddresses: string[];
    subject: string;
    bodyText: string;
    operatorName: string;
    sentAtIso: string;
  }>;
  questionnaires: Array<{
    id: string;
    formTitle: string;
    version: number;
    filledByName: string;
    answers: unknown[];
    createdAtIso: string;
  }>;
  freightQuotes: Array<{
    id: string;
    quoteId: string;
    source: string;
    carrierName: string;
    serviceName: string;
    deliveryMode: string;
    deliveryDays: number | null;
    finalShippingCost: number;
    destinationZip: string;
    destinationCity: string;
    destinationState: string;
    totalWeightKg: number | null;
    totalInvoiceValue: number | null;
    notes: string;
    createdByName: string;
    createdAtIso: string;
  }>;
  events: Array<{
    id: string;
    eventType: string;
    eventTypeLabel: string;
    fromStageName: string;
    toStageName: string;
    fromStatus: string;
    toStatus: string;
    actorName: string;
    actorType: string;
    sourceChannel: string;
    metadata: Record<string, unknown>;
    createdAtIso: string;
  }>;
}

async function fetchEnrichedDealsBatch(
  sql: ReportSqlClient,
  tenantId: string,
  where: SqlFragment,
  filters: DealReportFilters,
  ctx: TenantDealReportContext,
  lastDealId: string,
  batchSize: number,
): Promise<EnrichedDealRecord[]> {
  const dealRows = await sql`
    SELECT
      d.id,
      d.rd_deal_id,
      d.rd_deal_url,
      d.title,
      d.account_id,
      d.pipeline_id,
      d.original_pipeline_id,
      d.stage_id,
      d.status,
      COALESCE(d.value::numeric, 0)::float8 AS value_num,
      d.currency,
      d.rating,
      d.operator_id,
      d.closed_by_operator_id,
      d.sector_origin,
      d.sector_current,
      d.loss_reason,
      d.paused_reason,
      d.entry_channel,
      d.source,
      d.campaign,
      d.utm_source,
      d.utm_medium,
      d.utm_campaign,
      d.utm_content,
      d.utm_term,
      d.click_id,
      d.landing_page,
      d.custom_fields,
      d.ai_priority_score,
      d.ai_priority_level,
      d.ai_priority_reason,
      d.is_legacy,
      d.is_test,
      to_char(d.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
      to_char(d.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
      to_char(d.last_activity_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_activity_at_iso,
      to_char(d.expected_close_date, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expected_close_date_iso,
      to_char(d.won_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS won_at_iso,
      to_char(d.lost_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS lost_at_iso,
      to_char(d.closed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS closed_at_iso,
      acc.id AS acc_id,
      acc.name AS acc_name,
      acc.trade_name AS acc_trade_name,
      acc.type AS acc_type,
      acc.segment AS acc_segment,
      acc.document_type AS acc_doc_type,
      acc.document AS acc_document,
      acc.email AS acc_email,
      acc.phone AS acc_phone,
      acc.website AS acc_website,
      acc.notes AS acc_notes,
      acc.address AS acc_address,
      acc.custom_fields AS acc_custom_fields
    FROM crm_deals d
    LEFT JOIN crm_accounts acc ON acc.id = d.account_id AND acc.tenant_id = d.tenant_id
    WHERE ${where}
      ${lastDealId ? sql`AND d.id > ${lastDealId}` : sql``}
    ORDER BY d.id ASC
    LIMIT ${batchSize}
  `;

  if (!dealRows || dealRows.length === 0) return [];

  const dealIds = dealRows.map((r: SqlRow) => String(r.id));
  const freightRowIds = dealIds.map((id) => `ipquotes-${id}`);

  // Busca TODAS as sub-entidades habilitadas em paralelo (1 query por entidade por lote de 150 deals)
  const [
    contactRows,
    convRows,
    activityRows,
    fileRows,
    productRows,
    proposalRows,
    emailRows,
    questionnaireRows,
    freightConfigRows,
    eventRows,
  ] = await Promise.all([
    filters.includeContactsAndConversations
      ? sql`
          SELECT
            dc.deal_id,
            dc.contact_id,
            dc.role,
            dc.is_primary,
            c.name,
            c.phone,
            c.email,
            c.cnpj,
            c.cpf,
            c.tags,
            c.main_channel,
            c.responsible_name,
            c.custom_fields
          FROM crm_deal_contacts dc
          JOIN contacts c ON c.id = dc.contact_id AND c.tenant_id = dc.tenant_id
          WHERE dc.tenant_id = ${tenantId}
            AND dc.deal_id = ANY(${dealIds}::text[])
          ORDER BY dc.is_primary DESC, dc.created_at ASC
        `
      : Promise.resolve([]),
    filters.includeContactsAndConversations
      ? sql`
          SELECT
            cd.deal_id,
            cd.conversation_id,
            cd.origin,
            cd.is_active,
            conv.whatsapp_connection_id,
            conv.queue_state,
            conv.operator_id,
            c.main_channel,
            to_char(conv.last_message_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_message_time_iso,
            to_char(conv.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso
          FROM crm_conversation_deals cd
          JOIN conversations conv ON conv.id = cd.conversation_id AND conv.tenant_id = cd.tenant_id
          LEFT JOIN contacts c ON c.id = conv.contact_id AND c.tenant_id = conv.tenant_id
          WHERE cd.tenant_id = ${tenantId}
            AND cd.deal_id = ANY(${dealIds}::text[])
          ORDER BY cd.is_active DESC, conv.last_message_time DESC NULLS LAST
        `
      : Promise.resolve([]),
    filters.includeNotes || filters.includeActivities
      ? sql`
          SELECT
            a.id,
            a.deal_id,
            a.conversation_id,
            a.type,
            a.title,
            a.description,
            a.status,
            a.operator_id,
            a.assigned_to_operator_id,
            a.assigned_to_operator_ids,
            a.edit_history,
            a.is_pinned,
            a.completion_note,
            to_char(a.due_date, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS due_date_iso,
            to_char(a.completed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS completed_at_iso,
            to_char(a.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
            to_char(a.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso
          FROM crm_deal_activities a
          WHERE a.tenant_id = ${tenantId}
            AND a.deal_id = ANY(${dealIds}::text[])
          ORDER BY a.created_at ASC, a.id ASC
        `
      : Promise.resolve([]),
    filters.includeFiles
      ? sql`
          SELECT
            f.id,
            f.deal_id,
            f.conversation_id,
            f.uploaded_by_operator_id,
            f.file_name,
            f.file_size,
            f.mime_type,
            f.storage_path,
            f.storage_provider,
            f.storage_key,
            f.metadata,
            to_char(f.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso
          FROM crm_deal_files f
          WHERE f.tenant_id = ${tenantId}
            AND f.deal_id = ANY(${dealIds}::text[])
          ORDER BY f.created_at ASC, f.id ASC
        `
      : Promise.resolve([]),
    filters.includeProductsAndProposals
      ? sql`
          SELECT
            dp.id,
            dp.deal_id,
            dp.product_id,
            dp.name,
            dp.quantity::float8 AS quantity_num,
            dp.unit_price::float8 AS unit_price_num,
            dp.discount_percent::float8 AS discount_percent_num,
            dp.total_price::float8 AS total_price_num,
            dp.notes,
            to_char(dp.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
            prod.sku,
            prod.unit,
            prod.category
          FROM crm_deal_products dp
          LEFT JOIN crm_products prod ON prod.id = dp.product_id AND prod.tenant_id = dp.tenant_id
          WHERE dp.tenant_id = ${tenantId}
            AND dp.deal_id = ANY(${dealIds}::text[])
          ORDER BY dp.created_at ASC, dp.id ASC
        `
      : Promise.resolve([]),
    filters.includeProductsAndProposals
      ? sql`
          SELECT
            pr.id,
            pr.deal_id,
            pr.proposal_number,
            pr.title,
            pr.status,
            pr.subtotal::float8 AS subtotal_num,
            pr.discount::float8 AS discount_num,
            pr.total::float8 AS total_num,
            pr.payment_terms,
            pr.delivery_terms,
            pr.validity_days,
            pr.items,
            pr.notes,
            pr.created_operator_id,
            to_char(pr.sent_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS sent_at_iso,
            to_char(pr.accepted_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS accepted_at_iso,
            to_char(pr.rejected_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS rejected_at_iso,
            to_char(pr.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso
          FROM crm_proposals pr
          WHERE pr.tenant_id = ${tenantId}
            AND pr.deal_id = ANY(${dealIds}::text[])
          ORDER BY pr.created_at ASC, pr.id ASC
        `
      : Promise.resolve([]),
    filters.includeEmailsAndBriefings
      ? sql`
          SELECT
            em.id,
            em.deal_id,
            em.operator_id,
            em.direction,
            em.from_address,
            em.to_address,
            em.cc_addresses,
            em.subject,
            em.body_text,
            em.body_html,
            to_char(em.sent_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS sent_at_iso
          FROM crm_deal_emails em
          WHERE em.tenant_id = ${tenantId}
            AND em.deal_id = ANY(${dealIds}::text[])
          ORDER BY em.sent_at ASC, em.id ASC
        `
      : Promise.resolve([]),
    filters.includeEmailsAndBriefings
      ? sql`
          SELECT
            q.id,
            q.deal_id,
            q.form_title,
            q.version,
            q.answers,
            q.filled_by_operator_id,
            to_char(q.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso
          FROM crm_deal_questionnaires q
          WHERE q.tenant_id = ${tenantId}
            AND q.deal_id = ANY(${dealIds}::text[])
          ORDER BY q.created_at ASC, q.id ASC
        `
      : Promise.resolve([]),
    filters.includeEmailsAndBriefings
      ? sql`
          SELECT id, config
          FROM agent_configs
          WHERE tenant_id = ${tenantId}
            AND agent_type = ${INTELIPOST_DEAL_QUOTES_AGENT_TYPE}
            AND id = ANY(${freightRowIds}::text[])
        `
      : Promise.resolve([]),
    filters.includeEventsHistory
      ? sql`
          SELECT
            ev.id,
            ev.deal_id,
            ev.event_type,
            ev.from_stage_id,
            ev.to_stage_id,
            ev.from_status,
            ev.to_status,
            ev.metadata,
            ev.operator_id,
            ev.actor_type,
            ev.source_channel,
            ev.actor_name,
            to_char(ev.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso
          FROM crm_deal_events ev
          WHERE ev.tenant_id = ${tenantId}
            AND ev.deal_id = ANY(${dealIds}::text[])
          ORDER BY ev.created_at ASC, ev.id ASC
        `
      : Promise.resolve([]),
  ]);

  // Telefones secundários dos contatos do lote
  const batchContactIds = Array.from(new Set(contactRows.map((c: SqlRow) => String(c.contact_id))));
  const secondaryPhoneRows =
    filters.includeContactsAndConversations && batchContactIds.length > 0
      ? await sql`
          SELECT contact_id, phone
          FROM contact_phones
          WHERE tenant_id = ${tenantId}
            AND contact_id = ANY(${batchContactIds}::text[])
          ORDER BY is_primary DESC, position ASC
        `
      : [];

  const phonesByContact = new Map<string, string[]>();
  for (const r of secondaryPhoneRows) {
    const cid = String(r.contact_id);
    const ph = String(r.phone || "").trim();
    if (!ph) continue;
    if (!phonesByContact.has(cid)) phonesByContact.set(cid, []);
    const list = phonesByContact.get(cid)!;
    if (!list.includes(ph)) list.push(ph);
  }

  // Agrupamento O(N) por deal_id
  const contactsByDeal = new Map<string, EnrichedDealRecord["contacts"]>();
  for (const r of contactRows) {
    const did = String(r.deal_id);
    const cid = String(r.contact_id);
    if (!contactsByDeal.has(did)) contactsByDeal.set(did, []);
    const decodedContactCf = filters.includeCustomFields
      ? decodeCustomFieldsMap(r.custom_fields, ctx.contactCustomFieldDefs)
      : { decodedByName: {}, extraByName: {}, raw: {} };
    const primaryPhone = String(r.phone || "").trim();
    const secPhones = (phonesByContact.get(cid) || []).filter((p) => p !== primaryPhone);
    contactsByDeal.get(did)!.push({
      contactId: cid,
      isPrimary: Boolean(r.is_primary),
      role: String(r.role || "buyer"),
      roleLabel: formatContactRoleLabel(String(r.role || "buyer")),
      name: String(r.name || "").trim(),
      phone: primaryPhone,
      secondaryPhones: secPhones,
      email: String(r.email || "").trim(),
      cnpj: String(r.cnpj || "").trim(),
      cpf: String(r.cpf || "").trim(),
      tags: parseJsonArray<string>(r.tags),
      mainChannel: String(r.main_channel || "whatsapp"),
      responsibleName: String(r.responsible_name || ""),
      customFields: { ...decodedContactCf.decodedByName, ...decodedContactCf.extraByName },
    });
  }

  const convsByDeal = new Map<string, EnrichedDealRecord["conversations"]>();
  for (const r of convRows) {
    const did = String(r.deal_id);
    if (!convsByDeal.has(did)) convsByDeal.set(did, []);
    const convId = String(r.conversation_id);
    convsByDeal.get(did)!.push({
      conversationId: convId,
      origin: String(r.origin || "chat"),
      isActive: Boolean(r.is_active),
      channel: resolveConversationChannelLabel(
        convId,
        r.main_channel ? String(r.main_channel) : null,
        r.whatsapp_connection_id ? String(r.whatsapp_connection_id) : null,
      ),
      queueState: String(r.queue_state || ""),
      operatorName: r.operator_id ? ctx.operatorNameById.get(String(r.operator_id)) || "" : "",
      lastMessageTimeIso: String(r.last_message_time_iso || ""),
      createdAtIso: String(r.created_at_iso || ""),
    });
  }

  const notesByDeal = new Map<string, EnrichedDealRecord["notes"]>();
  const activitiesByDeal = new Map<string, EnrichedDealRecord["activities"]>();
  for (const r of activityRows) {
    const did = String(r.deal_id);
    const type = String(r.type || "task");
    const authorName = r.operator_id ? ctx.operatorNameById.get(String(r.operator_id)) || "" : "";

    if (type === "note") {
      if (!filters.includeNotes) continue;
      if (!notesByDeal.has(did)) notesByDeal.set(did, []);
      notesByDeal.get(did)!.push({
        id: String(r.id),
        title: String(r.title || ""),
        description: String(r.description || ""),
        isPinned: Boolean(r.is_pinned),
        authorName,
        conversationId: String(r.conversation_id || ""),
        editHistory: parseJsonArray<unknown>(r.edit_history),
        createdAtIso: String(r.created_at_iso || ""),
        updatedAtIso: String(r.updated_at_iso || ""),
      });
    } else {
      if (!filters.includeActivities) continue;
      if (!activitiesByDeal.has(did)) activitiesByDeal.set(did, []);
      const assigneeIds = new Set<string>();
      if (r.assigned_to_operator_id) assigneeIds.add(String(r.assigned_to_operator_id));
      for (const aid of parseJsonArray<string>(r.assigned_to_operator_ids)) {
        if (aid) assigneeIds.add(String(aid));
      }
      const assigneeNames = Array.from(assigneeIds)
        .map((id) => ctx.operatorNameById.get(id) || id)
        .filter(Boolean);

      activitiesByDeal.get(did)!.push({
        id: String(r.id),
        type,
        typeLabel: formatActivityTypeLabel(type),
        status: String(r.status || "pending"),
        statusLabel: formatActivityStatusLabel(String(r.status || "pending")),
        title: String(r.title || ""),
        description: String(r.description || ""),
        dueDateIso: String(r.due_date_iso || ""),
        completedAtIso: String(r.completed_at_iso || ""),
        completionNote: String(r.completion_note || ""),
        authorName,
        assigneeNames,
        conversationId: String(r.conversation_id || ""),
        createdAtIso: String(r.created_at_iso || ""),
      });
    }
  }

  const filesByDeal = new Map<string, EnrichedDealRecord["files"]>();
  for (const r of fileRows) {
    const did = String(r.deal_id);
    const fid = String(r.id);
    if (!filesByDeal.has(did)) filesByDeal.set(did, []);
    const size = Number(r.file_size ?? 0);
    filesByDeal.get(did)!.push({
      id: fid,
      fileName: String(r.file_name || ""),
      mimeType: String(r.mime_type || ""),
      fileSize: size,
      fileSizeFormatted: formatFileSizeReadable(size),
      uploadedByName: r.uploaded_by_operator_id
        ? ctx.operatorNameById.get(String(r.uploaded_by_operator_id)) || ""
        : "",
      conversationId: String(r.conversation_id || ""),
      storageProvider: String(r.storage_provider || ""),
      storagePath: String(r.storage_path || ""),
      storageKey: String(r.storage_key || ""),
      downloadUrl: `/api/crm/deals/${did}/files/${fid}`,
      metadata: parseJsonObjectSafe(r.metadata),
      createdAtIso: String(r.created_at_iso || ""),
    });
  }

  const productsByDeal = new Map<string, EnrichedDealRecord["products"]>();
  for (const r of productRows) {
    const did = String(r.deal_id);
    if (!productsByDeal.has(did)) productsByDeal.set(did, []);
    productsByDeal.get(did)!.push({
      id: String(r.id),
      productId: String(r.product_id || ""),
      name: String(r.name || ""),
      sku: String(r.sku || ""),
      category: String(r.category || ""),
      quantity: Number(r.quantity_num ?? 0),
      unit: String(r.unit || "UN"),
      unitPrice: Number(r.unit_price_num ?? 0),
      discountPercent: Number(r.discount_percent_num ?? 0),
      totalPrice: Number(r.total_price_num ?? 0),
      notes: String(r.notes || ""),
      createdAtIso: String(r.created_at_iso || ""),
    });
  }

  const proposalsByDeal = new Map<string, EnrichedDealRecord["proposals"]>();
  for (const r of proposalRows) {
    const did = String(r.deal_id);
    if (!proposalsByDeal.has(did)) proposalsByDeal.set(did, []);
    proposalsByDeal.get(did)!.push({
      id: String(r.id),
      proposalNumber: String(r.proposal_number || ""),
      title: String(r.title || ""),
      status: String(r.status || "draft"),
      statusLabel: formatProposalStatusLabel(String(r.status || "draft")),
      subtotal: Number(r.subtotal_num ?? 0),
      discount: Number(r.discount_num ?? 0),
      total: Number(r.total_num ?? 0),
      paymentTerms: String(r.payment_terms || ""),
      deliveryTerms: String(r.delivery_terms || ""),
      validityDays: Number(r.validity_days ?? 15),
      items: parseJsonArray<unknown>(r.items),
      notes: String(r.notes || ""),
      createdByName: r.created_operator_id
        ? ctx.operatorNameById.get(String(r.created_operator_id)) || ""
        : "",
      sentAtIso: String(r.sent_at_iso || ""),
      acceptedAtIso: String(r.accepted_at_iso || ""),
      rejectedAtIso: String(r.rejected_at_iso || ""),
      createdAtIso: String(r.created_at_iso || ""),
    });
  }

  const emailsByDeal = new Map<string, EnrichedDealRecord["emails"]>();
  for (const r of emailRows) {
    const did = String(r.deal_id);
    if (!emailsByDeal.has(did)) emailsByDeal.set(did, []);
    const bodyText = String(r.body_text || "").trim() || stripHtmlToText(String(r.body_html || ""));
    emailsByDeal.get(did)!.push({
      id: String(r.id),
      direction: String(r.direction || "outbound"),
      fromAddress: String(r.from_address || ""),
      toAddress: String(r.to_address || ""),
      ccAddresses: parseJsonArray<string>(r.cc_addresses),
      subject: String(r.subject || ""),
      bodyText,
      operatorName: r.operator_id ? ctx.operatorNameById.get(String(r.operator_id)) || "" : "",
      sentAtIso: String(r.sent_at_iso || ""),
    });
  }

  const questionnairesByDeal = new Map<string, EnrichedDealRecord["questionnaires"]>();
  for (const r of questionnaireRows) {
    const did = String(r.deal_id);
    if (!questionnairesByDeal.has(did)) questionnairesByDeal.set(did, []);
    questionnairesByDeal.get(did)!.push({
      id: String(r.id),
      formTitle: String(r.form_title || ""),
      version: Number(r.version ?? 1),
      filledByName: r.filled_by_operator_id
        ? ctx.operatorNameById.get(String(r.filled_by_operator_id)) || ""
        : "",
      answers: parseJsonArray<unknown>(r.answers),
      createdAtIso: String(r.created_at_iso || ""),
    });
  }

  const freightByDeal = new Map<string, EnrichedDealRecord["freightQuotes"]>();
  for (const r of freightConfigRows) {
    const cfgId = String(r.id || "");
    const did = cfgId.startsWith("ipquotes-") ? cfgId.slice("ipquotes-".length) : "";
    if (!did) continue;
    const cfg = parseJsonObjectSafe(r.config);
    const rawQuotes = Array.isArray(cfg.quotes) ? cfg.quotes : [];
    const list: EnrichedDealRecord["freightQuotes"] = [];
    for (const item of rawQuotes) {
      if (!item || typeof item !== "object") continue;
      const q = item as Record<string, unknown>;
      const dest = parseJsonObjectSafe(q.destination);
      const totals = parseJsonObjectSafe(q.totals);
      const selected = parseJsonObjectSafe(q.selectedOption);
      list.push({
        id: String(q.id || ""),
        quoteId: String(q.quoteId || ""),
        source: String(q.source || ""),
        carrierName: String(selected.carrierName || ""),
        serviceName: String(selected.serviceName || ""),
        deliveryMode: String(selected.deliveryMode || ""),
        deliveryDays:
          selected.deliveryEstimateBusinessDays !== undefined
            ? Number(selected.deliveryEstimateBusinessDays)
            : null,
        finalShippingCost: Number(selected.finalShippingCost ?? 0),
        destinationZip: String(dest.zipCode || ""),
        destinationCity: String(dest.city || ""),
        destinationState: String(dest.state || ""),
        totalWeightKg:
          totals.totalGrossWeightKg !== undefined ? Number(totals.totalGrossWeightKg) : null,
        totalInvoiceValue:
          totals.totalInvoiceValue !== undefined ? Number(totals.totalInvoiceValue) : null,
        notes: String(q.notes || ""),
        createdByName: String(q.createdByOperatorName || ""),
        createdAtIso: String(q.createdAt || ""),
      });
    }
    if (list.length > 0) freightByDeal.set(did, list);
  }

  const eventsByDeal = new Map<string, EnrichedDealRecord["events"]>();
  for (const r of eventRows) {
    const did = String(r.deal_id);
    if (!eventsByDeal.has(did)) eventsByDeal.set(did, []);
    const actorName =
      String(r.actor_name || "").trim() ||
      (r.operator_id ? ctx.operatorNameById.get(String(r.operator_id)) || "" : "");
    eventsByDeal.get(did)!.push({
      id: String(r.id),
      eventType: String(r.event_type || ""),
      eventTypeLabel: formatDealEventTypeLabel(String(r.event_type || "")),
      fromStageName: r.from_stage_id
        ? ctx.stageNameById.get(String(r.from_stage_id)) || String(r.from_stage_id)
        : "",
      toStageName: r.to_stage_id
        ? ctx.stageNameById.get(String(r.to_stage_id)) || String(r.to_stage_id)
        : "",
      fromStatus: String(r.from_status || ""),
      toStatus: String(r.to_status || ""),
      actorName,
      actorType: String(r.actor_type || ""),
      sourceChannel: String(r.source_channel || ""),
      metadata: parseJsonObjectSafe(r.metadata),
      createdAtIso: String(r.created_at_iso || ""),
    });
  }

  return dealRows.map((r: SqlRow) => {
    const dealId = String(r.id);
    const decodedDealCf = filters.includeCustomFields
      ? decodeCustomFieldsMap(r.custom_fields, ctx.dealCustomFieldDefs)
      : { decodedByName: {}, extraByName: {}, raw: {} };

    const account = r.acc_id
      ? (() => {
          const decodedAccCf = filters.includeCustomFields
            ? decodeCustomFieldsMap(r.acc_custom_fields, ctx.accountCustomFieldDefs)
            : { decodedByName: {}, extraByName: {}, raw: {} };
          const addressRaw = parseJsonObjectSafe(r.acc_address);
          return {
            id: String(r.acc_id),
            name: String(r.acc_name || "").trim(),
            tradeName: String(r.acc_trade_name || "").trim(),
            type: String(r.acc_type || ""),
            segment: String(r.acc_segment || "").trim(),
            documentType: String(r.acc_doc_type || ""),
            document: String(r.acc_document || "").trim(),
            email: String(r.acc_email || "").trim(),
            phone: String(r.acc_phone || "").trim(),
            website: String(r.acc_website || "").trim(),
            notes: String(r.acc_notes || "").trim(),
            addressFormatted: formatAddressFlat(addressRaw),
            addressRaw,
            customFields: { ...decodedAccCf.decodedByName, ...decodedAccCf.extraByName },
          };
        })()
      : null;

    const opId = r.operator_id ? String(r.operator_id) : "";
    const closedByOpId = r.closed_by_operator_id ? String(r.closed_by_operator_id) : "";
    const pipeId = String(r.pipeline_id || "");
    const origPipeId = String(r.original_pipeline_id || "");
    const stId = String(r.stage_id || "");

    return {
      dealId,
      rdDealId: String(r.rd_deal_id || ""),
      rdDealUrl: String(r.rd_deal_url || ""),
      title: String(r.title || ""),
      status: String(r.status || "open"),
      statusLabel: formatDealStatusLabel(String(r.status || "open")),
      value: Number(r.value_num ?? 0),
      currency: String(r.currency || "BRL"),
      rating: Number(r.rating ?? 0),
      pipelineId: pipeId,
      pipelineName: ctx.pipelineNameById.get(pipeId) || pipeId,
      originalPipelineId: origPipeId,
      originalPipelineName: origPipeId ? ctx.pipelineNameById.get(origPipeId) || origPipeId : "",
      stageId: stId,
      stageName: ctx.stageNameById.get(stId) || stId,
      sectorOrigin: String(r.sector_origin || ""),
      sectorCurrent: String(r.sector_current || ""),
      operatorId: opId,
      operatorName: opId ? ctx.operatorNameById.get(opId) || "" : "",
      operatorEmail: opId ? ctx.operatorEmailById.get(opId) || "" : "",
      closedByOperatorName: closedByOpId ? ctx.operatorNameById.get(closedByOpId) || "" : "",
      lossReason: String(r.loss_reason || ""),
      pausedReason: String(r.paused_reason || ""),
      entryChannel: String(r.entry_channel || ""),
      source: String(r.source || ""),
      campaign: String(r.campaign || ""),
      utmSource: String(r.utm_source || ""),
      utmMedium: String(r.utm_medium || ""),
      utmCampaign: String(r.utm_campaign || ""),
      utmContent: String(r.utm_content || ""),
      utmTerm: String(r.utm_term || ""),
      clickId: String(r.click_id || ""),
      landingPage: String(r.landing_page || ""),
      aiPriorityScore:
        r.ai_priority_score !== null && r.ai_priority_score !== undefined
          ? Number(r.ai_priority_score)
          : null,
      aiPriorityLevel: String(r.ai_priority_level || ""),
      aiPriorityReason: String(r.ai_priority_reason || ""),
      isLegacy: Boolean(r.is_legacy),
      isTest: Boolean(r.is_test),
      createdAtIso: String(r.created_at_iso || ""),
      updatedAtIso: String(r.updated_at_iso || ""),
      lastActivityAtIso: String(r.last_activity_at_iso || ""),
      expectedCloseDateIso: String(r.expected_close_date_iso || ""),
      wonAtIso: String(r.won_at_iso || ""),
      lostAtIso: String(r.lost_at_iso || ""),
      closedAtIso: String(r.closed_at_iso || ""),
      customFields: decodedDealCf.decodedByName,
      extraCustomFields: decodedDealCf.extraByName,
      customFieldsRaw: decodedDealCf.raw,
      account,
      contacts: contactsByDeal.get(dealId) || [],
      conversations: convsByDeal.get(dealId) || [],
      notes: notesByDeal.get(dealId) || [],
      activities: activitiesByDeal.get(dealId) || [],
      files: filesByDeal.get(dealId) || [],
      products: productsByDeal.get(dealId) || [],
      proposals: proposalsByDeal.get(dealId) || [],
      emails: emailsByDeal.get(dealId) || [],
      questionnaires: questionnairesByDeal.get(dealId) || [],
      freightQuotes: freightByDeal.get(dealId) || [],
      events: eventsByDeal.get(dealId) || [],
    };
  });
}

// ─── Formatadores Consolidados para Aba Principal / CSV ─────────────────────

function formatDealNotesConsolidated(deal: EnrichedDealRecord): string {
  if (deal.notes.length === 0) return "";
  return deal.notes
    .map((n) => {
      const ts = formatUtcIsoToBrtParts(n.createdAtIso).full;
      const pin = n.isPinned ? "[FIXADA] " : "";
      const author = n.authorName || "Sistema";
      const body = [n.title, n.description].filter(Boolean).join(" — ");
      return `${pin}[${ts} · ${author}] ${body}`;
    })
    .join("\n");
}

function formatDealActivitiesConsolidated(deal: EnrichedDealRecord): string {
  if (deal.activities.length === 0) return "";
  return deal.activities
    .map((a) => {
      const due = a.dueDateIso ? ` | Prazo: ${formatUtcIsoToBrtParts(a.dueDateIso).full}` : "";
      const done = a.completedAtIso
        ? ` | Concluída: ${formatUtcIsoToBrtParts(a.completedAtIso).full}`
        : "";
      const assignees = a.assigneeNames.length > 0 ? ` | Resp.: ${a.assigneeNames.join(", ")}` : "";
      const desc = a.description ? ` — ${a.description}` : "";
      const compNote = a.completionNote ? ` (Obs. conclusão: ${a.completionNote})` : "";
      return `[${a.typeLabel} · ${a.statusLabel}${due}${done}${assignees}] ${a.title}${desc}${compNote}`;
    })
    .join("\n");
}

function formatDealFilesConsolidated(deal: EnrichedDealRecord): string {
  if (deal.files.length === 0) return "";
  return deal.files
    .map((f) => {
      const ts = formatUtcIsoToBrtParts(f.createdAtIso).full;
      const by = f.uploadedByName ? ` · ${f.uploadedByName}` : "";
      return `${f.fileName} (${f.mimeType || "arquivo"}, ${f.fileSizeFormatted}, ${ts}${by}) [${f.downloadUrl}]`;
    })
    .join("\n");
}

function formatDealProductsConsolidated(deal: EnrichedDealRecord): string {
  if (deal.products.length === 0) return "";
  return deal.products
    .map((p) => {
      const sku = p.sku ? ` [SKU ${p.sku}]` : "";
      const disc = p.discountPercent > 0 ? ` (-${p.discountPercent}%)` : "";
      return `${p.quantity} ${p.unit} × ${p.name}${sku} = R$ ${formatCurrencyPtBr(p.totalPrice)}${disc}`;
    })
    .join("\n");
}

function formatDealProposalsConsolidated(deal: EnrichedDealRecord): string {
  if (deal.proposals.length === 0) return "";
  return deal.proposals
    .map((pr) => {
      return `${pr.proposalNumber} · ${pr.title} [${pr.statusLabel}] Total: R$ ${formatCurrencyPtBr(pr.total)}`;
    })
    .join("\n");
}

function formatDealEmailsConsolidated(deal: EnrichedDealRecord): string {
  if (deal.emails.length === 0) return "";
  return deal.emails
    .map((em) => {
      const ts = formatUtcIsoToBrtParts(em.sentAtIso).full;
      const dir = em.direction === "inbound" ? "Recebido" : "Enviado";
      return `[${ts} · ${dir}] ${em.fromAddress} → ${em.toAddress} | Assunto: ${em.subject}`;
    })
    .join("\n");
}

function formatDealQuestionnairesConsolidated(deal: EnrichedDealRecord): string {
  if (deal.questionnaires.length === 0) return "";
  return deal.questionnaires
    .map((q) => {
      const ts = formatUtcIsoToBrtParts(q.createdAtIso).full;
      const ansText = q.answers
        .map((a) => {
          if (a && typeof a === "object") {
            const obj = a as Record<string, unknown>;
            const label = String(obj.question ?? obj.label ?? obj.field ?? "");
            const val = String(obj.answer ?? obj.value ?? "");
            return label ? `${label}: ${val}` : JSON.stringify(obj);
          }
          return String(a);
        })
        .filter(Boolean)
        .join(" | ");
      return `[${ts}] ${q.formTitle} (v${q.version}): ${ansText}`;
    })
    .join("\n");
}

function formatDealFreightConsolidated(deal: EnrichedDealRecord): string {
  if (deal.freightQuotes.length === 0) return "";
  return deal.freightQuotes
    .map((fq) => {
      const days = fq.deliveryDays !== null ? `${fq.deliveryDays}d úteis` : "";
      const dest = [fq.destinationCity, fq.destinationState, fq.destinationZip]
        .filter(Boolean)
        .join("/");
      return `${fq.carrierName} (${fq.serviceName}) · R$ ${formatCurrencyPtBr(fq.finalShippingCost)} · ${days} · Destino: ${dest}`;
    })
    .join("\n");
}

function formatDealEventsConsolidated(deal: EnrichedDealRecord): string {
  if (deal.events.length === 0) return "";
  return deal.events
    .map((ev) => {
      const ts = formatUtcIsoToBrtParts(ev.createdAtIso).full;
      const transition =
        ev.fromStageName || ev.toStageName
          ? ` (${ev.fromStageName || "—"} → ${ev.toStageName || "—"})`
          : ev.fromStatus || ev.toStatus
            ? ` (${ev.fromStatus || "—"} → ${ev.toStatus || "—"})`
            : "";
      const actor = ev.actorName ? ` · ${ev.actorName}` : "";
      return `[${ts}${actor}] ${ev.eventTypeLabel}${transition}`;
    })
    .join("\n");
}

function formatKeyValueRecordFlat(rec: Record<string, string>): string {
  const entries = Object.entries(rec).filter(([, v]) => v !== "");
  if (entries.length === 0) return "";
  return entries.map(([k, v]) => `${k}: ${v}`).join(" | ");
}

function buildMainDealTabularHeaders(dealCustomFieldNames: string[]): string[] {
  return [
    "ID da Negociação",
    "ID RD Station",
    "URL RD Station",
    "Título da Negociação",
    "Status",
    "Valor (R$)",
    "Moeda",
    "Qualificação (Estrelas)",
    "Funil Atual",
    "Etapa Atual",
    "Funil de Origem",
    "Setor de Origem",
    "Setor Atual",
    "Responsável",
    "E-mail do Responsável",
    "Fechada por",
    "Motivo de Perda",
    "Motivo de Pausa",
    "Canal de Entrada",
    "Fonte",
    "Campanha",
    "UTM Source",
    "UTM Medium",
    "UTM Campaign",
    "UTM Content",
    "UTM Term",
    "Click ID",
    "Landing Page",
    "Score Prioridade IA",
    "Nível Prioridade IA",
    "Motivo Prioridade IA",
    "Data de Criação (BRT)",
    "Data de Criação (ISO)",
    "Última Atualização (BRT)",
    "Última Atividade (BRT)",
    "Previsão de Fechamento (BRT)",
    "Data de Ganho (BRT)",
    "Data de Perda (BRT)",
    "Data de Fechamento (BRT)",
    "Legado",
    "Teste",
    // Empresa
    "ID da Empresa",
    "Empresa (Razão Social)",
    "Empresa (Nome Fantasia)",
    "Tipo da Empresa",
    "Segmento da Empresa",
    "CNPJ / CPF da Empresa",
    "E-mail da Empresa",
    "Telefone da Empresa",
    "Site da Empresa",
    "Endereço da Empresa",
    "Observações da Empresa",
    "Campos Personalizados da Empresa",
    // Contatos e Conversas
    "Contato Principal",
    "Telefone Principal",
    "E-mail Principal",
    "Todos os Contatos Vinculados",
    "Qtd. Contatos",
    "Conversas Vinculadas (IDs)",
    "Qtd. Conversas",
    // Campos Personalizados dinâmicos da Negociação
    ...dealCustomFieldNames.map((name) => `Campo Personalizado: ${name}`),
    "Outros Campos Personalizados (Extra)",
    // Sub-entidades consolidadas + contagens
    "Qtd. Anotações",
    "Anotações Completas",
    "Qtd. Tarefas/Atividades",
    "Tarefas e Atividades",
    "Qtd. Arquivos",
    "Arquivos Anexados",
    "Qtd. Produtos",
    "Produtos",
    "Qtd. Propostas",
    "Propostas",
    "Qtd. E-mails",
    "E-mails",
    "Qtd. Questionários",
    "Questionários / Briefings",
    "Qtd. Cotações de Frete",
    "Cotações de Frete",
    "Qtd. Eventos no Histórico",
    "Histórico de Movimentações",
  ];
}

function buildMainDealTabularRow(
  deal: EnrichedDealRecord,
  dealCustomFieldNames: string[],
): string[] {
  const primaryContact = deal.contacts.find((c) => c.isPrimary) || deal.contacts[0] || null;
  const allContactsSummary = deal.contacts
    .map((c) => {
      const phones = [c.phone, ...c.secondaryPhones].filter(Boolean).join(" / ");
      const details = [c.roleLabel, phones, c.email].filter(Boolean).join(" · ");
      return `${c.isPrimary ? "[Principal] " : ""}${c.name}${details ? ` (${details})` : ""}`;
    })
    .join("\n");

  const convSummary = deal.conversations
    .map((c) => `${c.conversationId} (${c.channel}${c.isActive ? "" : ", inativo"})`)
    .join(" | ");

  return [
    deal.dealId,
    deal.rdDealId,
    deal.rdDealUrl,
    deal.title,
    deal.statusLabel,
    formatCurrencyPtBr(deal.value),
    deal.currency,
    deal.rating > 0 ? String(deal.rating) : "",
    deal.pipelineName,
    deal.stageName,
    deal.originalPipelineName,
    deal.sectorOrigin,
    deal.sectorCurrent,
    deal.operatorName,
    deal.operatorEmail,
    deal.closedByOperatorName,
    deal.lossReason,
    deal.pausedReason,
    deal.entryChannel,
    deal.source,
    deal.campaign,
    deal.utmSource,
    deal.utmMedium,
    deal.utmCampaign,
    deal.utmContent,
    deal.utmTerm,
    deal.clickId,
    deal.landingPage,
    deal.aiPriorityScore !== null ? String(deal.aiPriorityScore) : "",
    deal.aiPriorityLevel,
    deal.aiPriorityReason,
    formatUtcIsoToBrtParts(deal.createdAtIso).full,
    deal.createdAtIso,
    formatUtcIsoToBrtParts(deal.updatedAtIso).full,
    formatUtcIsoToBrtParts(deal.lastActivityAtIso).full,
    formatUtcIsoToBrtParts(deal.expectedCloseDateIso).date,
    formatUtcIsoToBrtParts(deal.wonAtIso).full,
    formatUtcIsoToBrtParts(deal.lostAtIso).full,
    formatUtcIsoToBrtParts(deal.closedAtIso).full,
    deal.isLegacy ? "Sim" : "Não",
    deal.isTest ? "Sim" : "Não",
    // Empresa
    deal.account?.id || "",
    deal.account?.name || "",
    deal.account?.tradeName || "",
    deal.account?.type || "",
    deal.account?.segment || "",
    deal.account?.document || "",
    deal.account?.email || "",
    deal.account?.phone || "",
    deal.account?.website || "",
    deal.account?.addressFormatted || "",
    deal.account?.notes || "",
    deal.account ? formatKeyValueRecordFlat(deal.account.customFields) : "",
    // Contatos & Conversas
    primaryContact?.name || "",
    primaryContact?.phone || "",
    primaryContact?.email || "",
    allContactsSummary,
    String(deal.contacts.length),
    convSummary,
    String(deal.conversations.length),
    // Campos Personalizados
    ...dealCustomFieldNames.map((name) => deal.customFields[name] || ""),
    formatKeyValueRecordFlat(deal.extraCustomFields),
    // Sub-entidades consolidadas
    String(deal.notes.length),
    formatDealNotesConsolidated(deal),
    String(deal.activities.length),
    formatDealActivitiesConsolidated(deal),
    String(deal.files.length),
    formatDealFilesConsolidated(deal),
    String(deal.products.length),
    formatDealProductsConsolidated(deal),
    String(deal.proposals.length),
    formatDealProposalsConsolidated(deal),
    String(deal.emails.length),
    formatDealEmailsConsolidated(deal),
    String(deal.questionnaires.length),
    formatDealQuestionnairesConsolidated(deal),
    String(deal.freightQuotes.length),
    formatDealFreightConsolidated(deal),
    String(deal.events.length),
    formatDealEventsConsolidated(deal),
  ];
}

// ─── 3. Exportação Streaming CSV (Ilimitado, UTF-8 BOM + ';') ───────────────

export function createDealsCsvStream(
  tenantId: string,
  rawFilters: Partial<DealReportFilters>,
  sql: ReportSqlClient = defaultSqlClient,
  authorizedPipelineIds?: string[] | null,
  onComplete?: (stats: StreamCompletionStats) => void | Promise<void>,
): ReadableStream<Uint8Array> {
  const filters = dealReportFilterSchema.parse(rawFilters);
  const { where } = buildDealsFilterWhere(sql, tenantId, filters, authorizedPipelineIds);
  const encoder = new TextEncoder();

  let cancelled = false;
  let exportedDealsCount = 0;
  let completionNotified = false;

  const notifyComplete = async (wasCancelled: boolean) => {
    if (completionNotified) return;
    completionNotified = true;
    try {
      await onComplete?.({
        totalConversations: exportedDealsCount,
        totalMessages: exportedDealsCount,
        cancelled: wasCancelled,
      });
    } catch (err) {
      console.warn("[CRM Deals Report CSV] Falha ao registrar conclusão:", err);
    }
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        if (sql === defaultSqlClient) {
          await ensureAuditOriginSchema().catch(() => {});
        }
        const ctx = await loadTenantDealReportContext(sql, tenantId);
        const dealCustomFieldNames = filters.includeCustomFields
          ? ctx.dealCustomFieldDefs.map((d) => d.name)
          : [];
        const headers = buildMainDealTabularHeaders(dealCustomFieldNames);

        controller.enqueue(encoder.encode(`\uFEFF${headers.map(escapeCsvCell).join(";")}\r\n`));

        let lastDealId = "";
        while (!cancelled) {
          const batch = await fetchEnrichedDealsBatch(
            sql,
            tenantId,
            where,
            filters,
            ctx,
            lastDealId,
            DEALS_STREAM_BATCH_SIZE,
          );
          if (batch.length === 0) break;

          const lines: string[] = [];
          for (const deal of batch) {
            const cells = buildMainDealTabularRow(deal, dealCustomFieldNames);
            lines.push(cells.map(escapeCsvCell).join(";"));
            exportedDealsCount += 1;
          }

          if (lines.length > 0 && !cancelled) {
            controller.enqueue(encoder.encode(`${lines.join("\r\n")}\r\n`));
          }

          lastDealId = batch[batch.length - 1].dealId;
          if (batch.length < DEALS_STREAM_BATCH_SIZE) break;
        }

        if (!cancelled) {
          await notifyComplete(false);
          controller.close();
        } else {
          await notifyComplete(true);
        }
      } catch (err) {
        if (!cancelled) controller.error(err);
      }
    },
    cancel() {
      cancelled = true;
      void notifyComplete(true);
    },
  });
}

// ─── 4. Exportação Streaming JSON (Árvore Relacional Completa, Memória O(1)) ─

export function createDealsJsonStream(
  tenantId: string,
  rawFilters: Partial<DealReportFilters>,
  sql: ReportSqlClient = defaultSqlClient,
  authorizedPipelineIds?: string[] | null,
  onComplete?: (stats: StreamCompletionStats) => void | Promise<void>,
): ReadableStream<Uint8Array> {
  const filters = dealReportFilterSchema.parse(rawFilters);
  const { where, parsedIdentifiers } = buildDealsFilterWhere(
    sql,
    tenantId,
    filters,
    authorizedPipelineIds,
  );
  const encoder = new TextEncoder();

  let cancelled = false;
  let exportedDealsCount = 0;
  let totalNotes = 0;
  let totalActivities = 0;
  let totalFiles = 0;
  let totalEvents = 0;
  let completionNotified = false;

  const notifyComplete = async (wasCancelled: boolean) => {
    if (completionNotified) return;
    completionNotified = true;
    try {
      await onComplete?.({
        totalConversations: exportedDealsCount,
        totalMessages: totalNotes + totalActivities + totalFiles + totalEvents,
        cancelled: wasCancelled,
      });
    } catch (err) {
      console.warn("[CRM Deals Report JSON] Falha ao registrar conclusão:", err);
    }
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        if (sql === defaultSqlClient) {
          await ensureAuditOriginSchema().catch(() => {});
        }
        const ctx = await loadTenantDealReportContext(sql, tenantId);
        const exportedAt = new Date().toISOString();

        const headerObj = JSON.stringify({
          report: "deals_full_export",
          tenantId,
          exportedAt,
          exportedAtBrt: formatUtcIsoToBrtParts(exportedAt).full,
          filters: {
            pipelineId: filters.pipelineId || null,
            stageId: filters.stageId || null,
            stageName: filters.stageName || null,
            statuses: filters.statuses,
            operatorId: filters.operatorId || null,
            campaign: filters.campaign || null,
            source: filters.source || null,
            lossReason: filters.lossReason || null,
            search: filters.search || null,
            dateTarget: filters.dateTarget,
            dateFrom: filters.dateFrom || null,
            dateTo: filters.dateTo || null,
            includeLegacy: filters.includeLegacy,
            includeTestDeals: filters.includeTestDeals,
            sections: {
              customFields: filters.includeCustomFields,
              notes: filters.includeNotes,
              activities: filters.includeActivities,
              files: filters.includeFiles,
              productsAndProposals: filters.includeProductsAndProposals,
              emailsAndBriefings: filters.includeEmailsAndBriefings,
              contactsAndConversations: filters.includeContactsAndConversations,
              eventsHistory: filters.includeEventsHistory,
            },
            identifiersSubmittedCount: parsedIdentifiers.submittedCount,
          },
        });

        controller.enqueue(encoder.encode(`${headerObj.slice(0, -1)},"deals":[`));

        let lastDealId = "";
        while (!cancelled) {
          const batch = await fetchEnrichedDealsBatch(
            sql,
            tenantId,
            where,
            filters,
            ctx,
            lastDealId,
            DEALS_STREAM_BATCH_SIZE,
          );
          if (batch.length === 0) break;

          let buffer = "";
          for (const deal of batch) {
            const prefix = exportedDealsCount > 0 ? "," : "";
            const serialized = JSON.stringify({
              dealId: deal.dealId,
              rdDealId: deal.rdDealId || null,
              rdDealUrl: deal.rdDealUrl || null,
              title: deal.title,
              status: deal.status,
              statusLabel: deal.statusLabel,
              value: deal.value,
              currency: deal.currency,
              rating: deal.rating,
              pipeline: { id: deal.pipelineId, name: deal.pipelineName },
              originalPipeline: deal.originalPipelineId
                ? { id: deal.originalPipelineId, name: deal.originalPipelineName }
                : null,
              stage: { id: deal.stageId, name: deal.stageName },
              sectorOrigin: deal.sectorOrigin || null,
              sectorCurrent: deal.sectorCurrent || null,
              operator: deal.operatorId
                ? {
                    id: deal.operatorId,
                    name: deal.operatorName,
                    email: deal.operatorEmail || null,
                  }
                : null,
              closedByOperatorName: deal.closedByOperatorName || null,
              lossReason: deal.lossReason || null,
              pausedReason: deal.pausedReason || null,
              attribution: {
                entryChannel: deal.entryChannel || null,
                source: deal.source || null,
                campaign: deal.campaign || null,
                utmSource: deal.utmSource || null,
                utmMedium: deal.utmMedium || null,
                utmCampaign: deal.utmCampaign || null,
                utmContent: deal.utmContent || null,
                utmTerm: deal.utmTerm || null,
                clickId: deal.clickId || null,
                landingPage: deal.landingPage || null,
              },
              aiPriority:
                deal.aiPriorityScore !== null || deal.aiPriorityLevel
                  ? {
                      score: deal.aiPriorityScore,
                      level: deal.aiPriorityLevel || null,
                      reason: deal.aiPriorityReason || null,
                    }
                  : null,
              isLegacy: deal.isLegacy,
              isTest: deal.isTest,
              dates: {
                createdAt: deal.createdAtIso || null,
                createdAtBrt: formatUtcIsoToBrtParts(deal.createdAtIso).full || null,
                updatedAt: deal.updatedAtIso || null,
                updatedAtBrt: formatUtcIsoToBrtParts(deal.updatedAtIso).full || null,
                lastActivityAt: deal.lastActivityAtIso || null,
                lastActivityAtBrt: formatUtcIsoToBrtParts(deal.lastActivityAtIso).full || null,
                expectedCloseDate: deal.expectedCloseDateIso || null,
                wonAt: deal.wonAtIso || null,
                lostAt: deal.lostAtIso || null,
                closedAt: deal.closedAtIso || null,
                closedAtBrt: formatUtcIsoToBrtParts(deal.closedAtIso).full || null,
              },
              customFields: { ...deal.customFields, ...deal.extraCustomFields },
              customFieldsRaw: deal.customFieldsRaw,
              account: deal.account,
              contacts: deal.contacts,
              conversations: deal.conversations.map((c) => ({
                ...c,
                lastMessageTimeBrt: formatUtcIsoToBrtParts(c.lastMessageTimeIso).full || null,
                createdAtBrt: formatUtcIsoToBrtParts(c.createdAtIso).full || null,
              })),
              notes: deal.notes.map((n) => ({
                ...n,
                createdAtBrt: formatUtcIsoToBrtParts(n.createdAtIso).full || null,
                updatedAtBrt: formatUtcIsoToBrtParts(n.updatedAtIso).full || null,
              })),
              activities: deal.activities.map((a) => ({
                ...a,
                dueDateBrt: formatUtcIsoToBrtParts(a.dueDateIso).full || null,
                completedAtBrt: formatUtcIsoToBrtParts(a.completedAtIso).full || null,
                createdAtBrt: formatUtcIsoToBrtParts(a.createdAtIso).full || null,
              })),
              files: deal.files.map((f) => ({
                ...f,
                createdAtBrt: formatUtcIsoToBrtParts(f.createdAtIso).full || null,
              })),
              products: deal.products.map((p) => ({
                ...p,
                createdAtBrt: formatUtcIsoToBrtParts(p.createdAtIso).full || null,
              })),
              proposals: deal.proposals.map((pr) => ({
                ...pr,
                sentAtBrt: formatUtcIsoToBrtParts(pr.sentAtIso).full || null,
                acceptedAtBrt: formatUtcIsoToBrtParts(pr.acceptedAtIso).full || null,
                rejectedAtBrt: formatUtcIsoToBrtParts(pr.rejectedAtIso).full || null,
                createdAtBrt: formatUtcIsoToBrtParts(pr.createdAtIso).full || null,
              })),
              emails: deal.emails.map((em) => ({
                ...em,
                sentAtBrt: formatUtcIsoToBrtParts(em.sentAtIso).full || null,
              })),
              questionnaires: deal.questionnaires.map((q) => ({
                ...q,
                createdAtBrt: formatUtcIsoToBrtParts(q.createdAtIso).full || null,
              })),
              freightQuotes: deal.freightQuotes.map((fq) => ({
                ...fq,
                createdAtBrt: formatUtcIsoToBrtParts(fq.createdAtIso).full || null,
              })),
              events: deal.events.map((ev) => ({
                ...ev,
                createdAtBrt: formatUtcIsoToBrtParts(ev.createdAtIso).full || null,
              })),
            });

            buffer += `${prefix}${serialized}`;
            exportedDealsCount += 1;
            totalNotes += deal.notes.length;
            totalActivities += deal.activities.length;
            totalFiles += deal.files.length;
            totalEvents += deal.events.length;
          }

          if (buffer.length > 0 && !cancelled) {
            controller.enqueue(encoder.encode(buffer));
          }

          lastDealId = batch[batch.length - 1].dealId;
          if (batch.length < DEALS_STREAM_BATCH_SIZE) break;
        }

        if (!cancelled) {
          controller.enqueue(
            encoder.encode(
              `],"summary":{"totalDealsExported":${exportedDealsCount},"totalNotesExported":${totalNotes},"totalActivitiesExported":${totalActivities},"totalFilesExported":${totalFiles},"totalEventsExported":${totalEvents}}}`,
            ),
          );
          await notifyComplete(false);
          controller.close();
        } else {
          await notifyComplete(true);
        }
      } catch (err) {
        if (!cancelled) controller.error(err);
      }
    },
    cancel() {
      cancelled = true;
      void notifyComplete(true);
    },
  });
}

// ─── 5. Exportação Excel Multi-Abas (.xlsx) com Proteção de Memória ─────────

export class CrmDealsReportLimitError extends Error {
  readonly code = "XLSX_DEALS_LIMIT_EXCEEDED";
  readonly statusCode = 422;
  readonly totalDeals: number;
  readonly estimatedRows: number;
  readonly maxDeals: number;
  readonly maxTotalRows: number;

  constructor(totalDeals: number, estimatedRows: number) {
    super(
      `O recorte possui ${totalDeals.toLocaleString("pt-BR")} negociações (${estimatedRows.toLocaleString("pt-BR")} linhas totais entre todas as abas), acima do limite seguro para .xlsx (${CRM_DEALS_REPORT_XLSX_MAX_DEALS.toLocaleString("pt-BR")} negociações / ${CRM_DEALS_REPORT_XLSX_MAX_TOTAL_ROWS.toLocaleString("pt-BR")} linhas). Use CSV para Excel (.csv) ou JSON Completo (.json) em streaming ilimitado, ou refine os filtros/seções.`,
    );
    this.totalDeals = totalDeals;
    this.estimatedRows = estimatedRows;
    this.maxDeals = CRM_DEALS_REPORT_XLSX_MAX_DEALS;
    this.maxTotalRows = CRM_DEALS_REPORT_XLSX_MAX_TOTAL_ROWS;
  }
}

export async function generateDealsXlsxBuffer(
  tenantId: string,
  rawFilters: Partial<DealReportFilters>,
  generatedByName: string,
  sql: ReportSqlClient = defaultSqlClient,
  authorizedPipelineIds?: string[] | null,
): Promise<{
  buffer: Buffer;
  totalDeals: number;
  totalSubRows: number;
  sheetNames: string[];
}> {
  const filters = dealReportFilterSchema.parse(rawFilters);
  if (sql === defaultSqlClient) {
    await ensureAuditOriginSchema().catch(() => {});
  }
  const preview = await previewDealsFullReport(tenantId, filters, sql, authorizedPipelineIds);

  if (!preview.xlsxAllowed) {
    throw new CrmDealsReportLimitError(preview.totalDeals, preview.estimatedXlsxTotalRows);
  }

  const { where, parsedIdentifiers } = buildDealsFilterWhere(
    sql,
    tenantId,
    filters,
    authorizedPipelineIds,
  );
  const ctx = await loadTenantDealReportContext(sql, tenantId);
  const dealCustomFieldNames = filters.includeCustomFields
    ? ctx.dealCustomFieldDefs.map((d) => d.name)
    : [];

  // Abas relacionais do Workbook
  const mainRows: string[][] = [buildMainDealTabularHeaders(dealCustomFieldNames)];

  const noteRows: string[][] = [
    [
      "ID da Negociação",
      "ID RD Station",
      "Título da Negociação",
      "Funil",
      "Etapa",
      "Status",
      "ID da Anotação",
      "Data/Hora (BRT)",
      "Autor",
      "Fixada",
      "Título da Anotação",
      "Texto da Anotação",
      "Qtd. Edições",
      "ID Conversa",
    ],
  ];

  const activityRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "Funil",
      "Etapa",
      "ID da Atividade",
      "Tipo",
      "Status",
      "Título",
      "Descrição",
      "Prazo (BRT)",
      "Concluída em (BRT)",
      "Nota de Conclusão",
      "Criador",
      "Responsáveis",
      "ID Conversa",
      "Criada em (BRT)",
    ],
  ];

  const fileRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "Funil",
      "Etapa",
      "ID do Arquivo",
      "Nome do Arquivo",
      "Tipo MIME",
      "Tamanho",
      "Tamanho (Bytes)",
      "Enviado por",
      "Data/Hora (BRT)",
      "ID Conversa",
      "Provedor",
      "Caminho / Chave",
      "URL Interna",
    ],
  ];

  const productRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "Funil",
      "Etapa",
      "ID do Item",
      "ID do Produto",
      "Produto / Serviço",
      "SKU",
      "Categoria",
      "Quantidade",
      "Unidade",
      "Preço Unitário (R$)",
      "Desconto (%)",
      "Total (R$)",
      "Observações",
      "Adicionado em (BRT)",
    ],
  ];

  const proposalRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "Nº Proposta",
      "Título da Proposta",
      "Status",
      "Subtotal (R$)",
      "Desconto (R$)",
      "Total (R$)",
      "Condições de Pagamento",
      "Prazo de Entrega",
      "Validade (dias)",
      "Criada por",
      "Enviada em (BRT)",
      "Aceita em (BRT)",
      "Rejeitada em (BRT)",
      "Observações",
      "Itens (JSON)",
    ],
  ];

  const emailRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "Direção",
      "De",
      "Para",
      "CC",
      "Assunto",
      "Operador",
      "Data/Hora (BRT)",
      "Corpo do E-mail",
    ],
  ];

  const questionnaireRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "Formulário",
      "Versão",
      "Preenchido por",
      "Data/Hora (BRT)",
      "Respostas",
    ],
  ];

  const freightRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "ID Cotação",
      "Origem Cálculo",
      "Transportadora",
      "Serviço",
      "Modalidade",
      "Prazo (dias úteis)",
      "Valor do Frete (R$)",
      "CEP Destino",
      "Cidade/UF",
      "Peso Bruto (kg)",
      "Valor NF (R$)",
      "Criada por",
      "Data/Hora (BRT)",
      "Observações",
    ],
  ];

  const contactRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "ID do Contato",
      "Principal",
      "Papel / Cargo",
      "Nome do Contato",
      "Telefone Principal",
      "Telefones Secundários",
      "E-mail",
      "CNPJ",
      "CPF",
      "Tags",
      "Canal Principal",
      "Responsável Carteira",
      "Campos Personalizados do Contato",
    ],
  ];

  const conversationRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "ID da Conversa",
      "Vínculo Ativo",
      "Origem do Vínculo",
      "Canal",
      "Fila",
      "Operador Atual",
      "Última Mensagem (BRT)",
      "Criada em (BRT)",
    ],
  ];

  const eventRows: string[][] = [
    [
      "ID da Negociação",
      "Título da Negociação",
      "Data/Hora (BRT)",
      "Evento",
      "Etapa Origem",
      "Etapa Destino",
      "Status Origem",
      "Status Destino",
      "Ator",
      "Tipo de Ator",
      "Canal de Origem",
      "Metadados (JSON)",
    ],
  ];

  let lastDealId = "";
  let totalDealsExported = 0;

  while (true) {
    const batch = await fetchEnrichedDealsBatch(
      sql,
      tenantId,
      where,
      filters,
      ctx,
      lastDealId,
      DEALS_STREAM_BATCH_SIZE,
    );
    if (batch.length === 0) break;

    for (const deal of batch) {
      totalDealsExported += 1;
      mainRows.push(buildMainDealTabularRow(deal, dealCustomFieldNames).map(sanitizeXlsxCell));

      if (filters.includeNotes) {
        for (const n of deal.notes) {
          noteRows.push(
            [
              deal.dealId,
              deal.rdDealId,
              deal.title,
              deal.pipelineName,
              deal.stageName,
              deal.statusLabel,
              n.id,
              formatUtcIsoToBrtParts(n.createdAtIso).full,
              n.authorName,
              n.isPinned ? "Sim" : "Não",
              n.title,
              n.description,
              String(n.editHistory.length),
              n.conversationId,
            ].map(sanitizeXlsxCell),
          );
        }
      }

      if (filters.includeActivities) {
        for (const a of deal.activities) {
          activityRows.push(
            [
              deal.dealId,
              deal.title,
              deal.pipelineName,
              deal.stageName,
              a.id,
              a.typeLabel,
              a.statusLabel,
              a.title,
              a.description,
              formatUtcIsoToBrtParts(a.dueDateIso).full,
              formatUtcIsoToBrtParts(a.completedAtIso).full,
              a.completionNote,
              a.authorName,
              a.assigneeNames.join(", "),
              a.conversationId,
              formatUtcIsoToBrtParts(a.createdAtIso).full,
            ].map(sanitizeXlsxCell),
          );
        }
      }

      if (filters.includeFiles) {
        for (const f of deal.files) {
          fileRows.push(
            [
              deal.dealId,
              deal.title,
              deal.pipelineName,
              deal.stageName,
              f.id,
              f.fileName,
              f.mimeType,
              f.fileSizeFormatted,
              String(f.fileSize),
              f.uploadedByName,
              formatUtcIsoToBrtParts(f.createdAtIso).full,
              f.conversationId,
              f.storageProvider,
              f.storageKey || f.storagePath,
              f.downloadUrl,
            ].map(sanitizeXlsxCell),
          );
        }
      }

      if (filters.includeProductsAndProposals) {
        for (const p of deal.products) {
          productRows.push(
            [
              deal.dealId,
              deal.title,
              deal.pipelineName,
              deal.stageName,
              p.id,
              p.productId,
              p.name,
              p.sku,
              p.category,
              String(p.quantity),
              p.unit,
              formatCurrencyPtBr(p.unitPrice),
              String(p.discountPercent),
              formatCurrencyPtBr(p.totalPrice),
              p.notes,
              formatUtcIsoToBrtParts(p.createdAtIso).full,
            ].map(sanitizeXlsxCell),
          );
        }
        for (const pr of deal.proposals) {
          proposalRows.push(
            [
              deal.dealId,
              deal.title,
              pr.proposalNumber,
              pr.title,
              pr.statusLabel,
              formatCurrencyPtBr(pr.subtotal),
              formatCurrencyPtBr(pr.discount),
              formatCurrencyPtBr(pr.total),
              pr.paymentTerms,
              pr.deliveryTerms,
              String(pr.validityDays),
              pr.createdByName,
              formatUtcIsoToBrtParts(pr.sentAtIso).full,
              formatUtcIsoToBrtParts(pr.acceptedAtIso).full,
              formatUtcIsoToBrtParts(pr.rejectedAtIso).full,
              pr.notes,
              pr.items.length > 0 ? JSON.stringify(pr.items) : "",
            ].map(sanitizeXlsxCell),
          );
        }
      }

      if (filters.includeEmailsAndBriefings) {
        for (const em of deal.emails) {
          emailRows.push(
            [
              deal.dealId,
              deal.title,
              em.direction === "inbound" ? "Recebido" : "Enviado",
              em.fromAddress,
              em.toAddress,
              em.ccAddresses.join(", "),
              em.subject,
              em.operatorName,
              formatUtcIsoToBrtParts(em.sentAtIso).full,
              em.bodyText,
            ].map(sanitizeXlsxCell),
          );
        }
        for (const q of deal.questionnaires) {
          questionnaireRows.push(
            [
              deal.dealId,
              deal.title,
              q.formTitle,
              String(q.version),
              q.filledByName,
              formatUtcIsoToBrtParts(q.createdAtIso).full,
              q.answers.length > 0 ? JSON.stringify(q.answers) : "",
            ].map(sanitizeXlsxCell),
          );
        }
        for (const fq of deal.freightQuotes) {
          freightRows.push(
            [
              deal.dealId,
              deal.title,
              fq.quoteId,
              fq.source,
              fq.carrierName,
              fq.serviceName,
              fq.deliveryMode,
              fq.deliveryDays !== null ? String(fq.deliveryDays) : "",
              formatCurrencyPtBr(fq.finalShippingCost),
              fq.destinationZip,
              [fq.destinationCity, fq.destinationState].filter(Boolean).join("/"),
              fq.totalWeightKg !== null ? String(fq.totalWeightKg) : "",
              fq.totalInvoiceValue !== null ? formatCurrencyPtBr(fq.totalInvoiceValue) : "",
              fq.createdByName,
              formatUtcIsoToBrtParts(fq.createdAtIso).full,
              fq.notes,
            ].map(sanitizeXlsxCell),
          );
        }
      }

      if (filters.includeContactsAndConversations) {
        for (const c of deal.contacts) {
          contactRows.push(
            [
              deal.dealId,
              deal.title,
              c.contactId,
              c.isPrimary ? "Sim" : "Não",
              c.roleLabel,
              c.name,
              c.phone,
              c.secondaryPhones.join(" | "),
              c.email,
              c.cnpj,
              c.cpf,
              c.tags.join(", "),
              c.mainChannel,
              c.responsibleName,
              formatKeyValueRecordFlat(c.customFields),
            ].map(sanitizeXlsxCell),
          );
        }
        for (const conv of deal.conversations) {
          conversationRows.push(
            [
              deal.dealId,
              deal.title,
              conv.conversationId,
              conv.isActive ? "Sim" : "Não",
              conv.origin,
              conv.channel,
              conv.queueState,
              conv.operatorName,
              formatUtcIsoToBrtParts(conv.lastMessageTimeIso).full,
              formatUtcIsoToBrtParts(conv.createdAtIso).full,
            ].map(sanitizeXlsxCell),
          );
        }
      }

      if (filters.includeEventsHistory) {
        for (const ev of deal.events) {
          eventRows.push(
            [
              deal.dealId,
              deal.title,
              formatUtcIsoToBrtParts(ev.createdAtIso).full,
              ev.eventTypeLabel,
              ev.fromStageName,
              ev.toStageName,
              ev.fromStatus,
              ev.toStatus,
              ev.actorName,
              ev.actorType,
              ev.sourceChannel,
              Object.keys(ev.metadata).length > 0 ? JSON.stringify(ev.metadata) : "",
            ].map(sanitizeXlsxCell),
          );
        }
      }
    }

    lastDealId = batch[batch.length - 1].dealId;
    if (batch.length < DEALS_STREAM_BATCH_SIZE) break;
  }

  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  const sheetNames: string[] = [];

  const appendStyledSheet = (name: string, data: string[][]) => {
    const ws = XLSX.utils.aoa_to_sheet(data);
    const headers = data[0] || [];
    ws["!cols"] = headers.map((h, idx) => {
      let maxLen = h.length;
      for (let r = 1; r < Math.min(data.length, 60); r++) {
        const val = String(data[r]?.[idx] ?? "");
        const firstLine = val.split("\n")[0] || "";
        if (firstLine.length > maxLen) maxLen = Math.min(firstLine.length, 55);
      }
      return { wch: Math.max(maxLen + 3, 14) };
    });
    XLSX.utils.book_append_sheet(wb, ws, name);
    sheetNames.push(name);
  };

  appendStyledSheet("Negociações", mainRows);
  if (filters.includeNotes) appendStyledSheet("Anotações", noteRows);
  if (filters.includeActivities) appendStyledSheet("Tarefas e Atividades", activityRows);
  if (filters.includeFiles) appendStyledSheet("Arquivos", fileRows);
  if (filters.includeProductsAndProposals) {
    appendStyledSheet("Produtos", productRows);
    appendStyledSheet("Propostas", proposalRows);
  }
  if (filters.includeEmailsAndBriefings) {
    appendStyledSheet("E-mails", emailRows);
    appendStyledSheet("Questionários", questionnaireRows);
    if (freightRows.length > 1) {
      appendStyledSheet("Cotações de Frete", freightRows);
    }
  }
  if (filters.includeContactsAndConversations) {
    appendStyledSheet("Contatos", contactRows);
    appendStyledSheet("Conversas", conversationRows);
  }
  if (filters.includeEventsHistory) appendStyledSheet("Histórico Eventos", eventRows);

  const summaryRows: Array<[string, string | number]> = [
    ["Relatório", "Extração Completa de Negociações do CRM"],
    ["Empresa / Tenant", tenantId],
    ["Gerado em (BRT)", formatUtcIsoToBrtParts(new Date()).full],
    ["Gerado por", generatedByName],
    ["Negociações exportadas", totalDealsExported],
    ["Valor total (R$)", formatCurrencyPtBr(preview.totalValue)],
    ["Status — Em andamento", preview.statusBreakdown.open],
    ["Status — Ganhas", preview.statusBreakdown.won],
    ["Status — Perdidas", preview.statusBreakdown.lost],
    ["Status — Pausadas", preview.statusBreakdown.paused],
    ["Campos personalizados da negociação", dealCustomFieldNames.length],
    ["Anotações exportadas", Math.max(0, noteRows.length - 1)],
    ["Tarefas/Atividades exportadas", Math.max(0, activityRows.length - 1)],
    ["Arquivos exportados", Math.max(0, fileRows.length - 1)],
    ["Produtos exportados", Math.max(0, productRows.length - 1)],
    ["Propostas exportadas", Math.max(0, proposalRows.length - 1)],
    ["E-mails exportados", Math.max(0, emailRows.length - 1)],
    ["Questionários exportados", Math.max(0, questionnaireRows.length - 1)],
    ["Cotações de frete exportadas", Math.max(0, freightRows.length - 1)],
    ["Contatos exportados", Math.max(0, contactRows.length - 1)],
    ["Conversas vinculadas exportadas", Math.max(0, conversationRows.length - 1)],
    ["Eventos de histórico exportados", Math.max(0, eventRows.length - 1)],
    ["Filtro — Período inicial", filters.dateFrom || "Todo o histórico"],
    ["Filtro — Período final", filters.dateTo || "Todo o histórico"],
    ["Filtro — Funil", filters.pipelineId || "Todos"],
    ["Filtro — Etapa", filters.stageName || filters.stageId || "Todas"],
    ["Filtro — Campanha", filters.campaign || "Todas"],
    ["Filtro — Fonte", filters.source || "Todas"],
    ["Filtro — Motivo de perda", filters.lossReason || "Todos"],
    [
      "Filtro — Lista externa",
      parsedIdentifiers.submittedCount > 0
        ? `${parsedIdentifiers.submittedCount} itens`
        : "Não aplicado",
    ],
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary["!cols"] = [{ wch: 36 }, { wch: 48 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, "Resumo");
  sheetNames.push("Resumo");

  const totalSubRows =
    Math.max(0, noteRows.length - 1) +
    Math.max(0, activityRows.length - 1) +
    Math.max(0, fileRows.length - 1) +
    Math.max(0, productRows.length - 1) +
    Math.max(0, proposalRows.length - 1) +
    Math.max(0, emailRows.length - 1) +
    Math.max(0, questionnaireRows.length - 1) +
    Math.max(0, freightRows.length - 1) +
    Math.max(0, contactRows.length - 1) +
    Math.max(0, conversationRows.length - 1) +
    Math.max(0, eventRows.length - 1);

  const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

  return {
    buffer,
    totalDeals: totalDealsExported,
    totalSubRows,
    sheetNames,
  };
}
