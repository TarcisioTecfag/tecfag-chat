import fs from "fs";
import path from "path";
import { eq, ne, and, or, ilike, desc, asc, sql, inArray, gte, lte, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../../db";
import {
  crmAccounts,
  crmContactAccountHistory,
  crmAccountConversations,
  crmPipelines,
  crmStages,
  crmStageSettings,
  crmDeals,
  crmDealContacts,
  crmConversationDeals,
  crmDealActivities,
  crmActivityMessages,
  crmDealEvents,
  crmActionHistory,
  crmProducts,
  crmDealProducts,
  crmProposals,
  crmDealFiles,
  crmDealQuestionnaires,
  crmDealEmails,
  crmCustomFieldDefinitions,
  accessGroups,
  contacts,
  conversations,
  operators,
  messages,
  rdMarketingConnections,
  rdMarketingJourneyLinks,
  rdMarketingJourneyPages,
  attendanceEvents,
  conversationDealContexts,
  agentFlowStates,
  commercialEvidence,
  whatsappConnectionContacts,
  contactChannelIdentities,
} from "../../db/schema";
import { getDealContext } from "./conversation-deal-context";
import { recordCrmAction } from "./action-history";
import { prepareMediaFileStorage, type PreparedMediaFileStorage } from "../object-storage";
import {
  extractAuditOriginFromStoredRecord,
  formatAuditTimestampBrt,
  getAuditContext,
  resolveAuditOrigin,
} from "../audit/audit-context";
import {
  classifyDealActivityAuthor,
  resolveDealEventAuthor,
} from "./timeline-authorship";
import { ensureAuditOriginSchema } from "../audit/audit-schema";
import { normalizeLossReasonInput, resolveRequiredLossReason } from "./loss-reason-policy";
import {
  isManualTransferReasonRequired,
  validateManualTransferReason,
  type ValidatedManualTransferReason,
} from "./manual-transfer-reason";
import {
  computeInitialSlaDueAt,
  computeSlaTransitionPatch,
  isRetentionOutcome,
  isServicePipeline,
  normalizePipelineMode,
  normalizeServiceConfig,
  normalizeServicePriority,
  resolveSlaDurationHours,
  type PipelineMode,
  type PipelineServiceConfig,
  type ServicePriority,
} from "./service-pipeline-policy";
import { resolveServiceDealInitializationInTx } from "./service-deal-initializer";
import {
  DealClosedAtValidationError,
  formatDateKeySaoPaulo,
  parseDealClosedAtInput,
  resolveDealClosureTimestamps,
} from "./closed-at-policy";
import {
  findContactByAnyPhone,
  getContactPhonesMap,
  normalizeContactPhonesInput,
  syncContactPhones,
  type ContactPhoneItem,
} from "./contact-phones";
import { shouldIgnoreJid } from "../baileys/jid-validator";
import { buildPhoneQueryPlan } from "../utils";
import {
  buildContactPhonesExistsSearchSql,
  buildPhoneColumnSearchSql,
} from "../phone-search-sql";
import { buildContactSecondaryEmailSearchSql } from "./contact-emails";
import {
  buildDefaultDealFileCachePath,
  persistDealFileBinaryChunks,
  resolveDealFileMimeType,
} from "./deal-file-storage";
import type {
  CrmAccount,
  CrmPipeline,
  CrmStage,
  CrmDeal,
  CrmDealContact,
  CrmConversationDeal,
  CrmDealActivity,
  CrmNoteEditEntry,
  CrmActivityMessage,
  CrmDealEvent,
  CrmProduct,
  CrmDealProduct,
  CrmProposal,
  CrmDealFile,
  CrmDealQuestionnaire,
  CrmDealEmail,
} from "../../db/schema";
import { vertexAi } from "../vertex-ai";
import { getAiPersona } from "../ai-persona";
import { getContactDealRows, getContactsDealRows } from "./contact-deals-query";
import { isAccountEligibleForCrossContactPropagation } from "./generic-account-guard";
import type { DealTransaction } from "./deal-associations";
import {
  diffCustomFieldValues,
  formatCustomFieldLabel,
  isFilled,
  listCustomFields,
  missingStageFields,
  stripUnchangedNonActiveCustomFields,
  validateFieldValues,
  type CustomFieldDefinition,
  type CustomFieldValues,
  type StageContext,
} from "./custom-fields";
import { CatalogValidationError, ensureCatalogOption, getCatalogPolicy, validateCatalogChoice } from "./catalogs";
import { validateAccountDocument } from "./account-validation";
import {
  syncAccountDealContacts,
  syncConversationDeals,
  lockContactDeals,
  linkContactToDeal,
  clearUnconfirmedContactAccountIfOrphaned,
  DealRequiredError,
  assertDealsCanBeRemoved,
} from "./deal-associations";
import { enqueueRdCommercial } from "../rd-marketing/commercial-outbox";
import { isCommercialWinStage } from "../commercial/metrics";
import {
  computeLockedSectorOrigin,
  isEffectiveCommercialWin,
  isTestEntityTitle,
  loadDealSectorResolutionContext,
  normalizeRdDealSource,
  resolveDealCurrentSector,
  resolveInheritedMarketingAttribution,
} from "../marketing/crm-attribution";

/**
 * Garante que nenhum campo de negócio com `isUnique: true` tenha valor duplicado
 * em outra negociação ativa no mesmo tenant.
 */
export async function assertDealCustomFieldsUnique(
  tenantId: string,
  definitions: CustomFieldDefinition[],
  customFields: Record<string, unknown>,
  excludeDealId?: string | null,
  tx: any = db,
): Promise<void> {
  const uniqueDefs = definitions.filter((def) => def.isUnique);
  if (!uniqueDefs.length) return;

  for (const def of uniqueDefs) {
    const rawVal = customFields[def.id] ?? customFields[def.name];
    if (!isFilled(rawVal)) continue;

    const normalizedVal = String(rawVal).trim();
    if (!normalizedVal) continue;

    const conditions = [
      eq(crmDeals.tenantId, tenantId),
      or(
        sql`jsonb_extract_path_text(${crmDeals.customFields}, ${def.id}) = ${normalizedVal}`,
        sql`jsonb_extract_path_text(${crmDeals.customFields}, ${def.name}) = ${normalizedVal}`,
      ),
    ];

    if (excludeDealId) {
      conditions.push(ne(crmDeals.id, excludeDealId));
    }

    const [existing] = await tx
      .select({ id: crmDeals.id, title: crmDeals.title })
      .from(crmDeals)
      .where(and(...conditions))
      .limit(1);

    if (existing) {
      throw new CrmValidationError(
        `O campo '${def.name}' deve ser único. Já existe outra negociação com o valor '${normalizedVal}'.`,
        "DUPLICATE_CUSTOM_FIELD_VALUE",
      );
    }
  }
}

/**
 * Normaliza documento (CPF ou CNPJ) mantendo estritamente dígitos.
 */
export function normalizeDocument(doc?: string | null): string {
  if (!doc) return "";
  return doc.replace(/\D/g, "");
}

/**
 * Identifica o tipo de documento baseado no tamanho de dígitos.
 */
export function detectDocumentType(docDigits: string): "cpf" | "cnpj" | "other" {
  if (docDigits.length === 11) return "cpf";
  if (docDigits.length === 14) return "cnpj";
  return "other";
}

/**
 * Valida obrigatoriedade e formato de documento por tipo selecionado ('person' -> CPF 11 dígitos, 'company' -> CNPJ 14 dígitos),
 * bloqueando CPF em PJ e CNPJ em PF.
 */
export function validateDocument(type: "person" | "company", docDigits?: string | null): void {
  const result = validateAccountDocument(type, docDigits);
  if (!result.valid && result.error) {
    throw new CrmValidationError(result.error, "INVALID_DOCUMENT_FORMAT");
  }
}

/**
 * Converte valor monetário flexível (formato pt-BR com vírgula ou decimal padrão com ponto) em number.
 */
export function parseMoneyValue(val: string | number): number {
  if (typeof val === "number") return val;
  const str = String(val).trim();
  if (!str) return NaN;
  if (str.includes(",")) {
    return parseFloat(str.replace(/\./g, "").replace(",", "."));
  }
  return parseFloat(str);
}

/**
 * Classes de erro customizadas do CRM para respostas HTTP semânticas precisas.
 */
export class CrmError extends Error {
  constructor(message: string, public code: string, public statusCode: number = 400) {
    super(message);
    this.name = "CrmError";
  }
}

export class CrmValidationError extends CrmError {
  constructor(message: string, code: string = "BAD_REQUEST") {
    super(message, code, 400);
    this.name = "CrmValidationError";
  }
}

export class CrmNotFoundError extends CrmError {
  constructor(message: string) {
    super(message, "NOT_FOUND", 404);
    this.name = "CrmNotFoundError";
  }
}

export class CrmCrossTenantError extends CrmError {
  constructor(message: string = "Entidade não encontrada ou pertence a outro tenant.") {
    super(message, "TENANT_MISMATCH", 403);
    this.name = "CrmCrossTenantError";
  }
}

export class CrmConcurrencyError extends CrmError {
  constructor(message: string = "Conflito de versão concorrente.") {
    super(message, "CONCURRENCY_CONFLICT", 409);
    this.name = "CrmConcurrencyError";
  }
}

export const DEAL_CREATION_CONTACT_REQUIRED_MESSAGE =
  "Toda negociação precisa ter pelo menos um contato vinculado. Selecione um contato existente ou cadastre um novo contato.";

export const DEAL_CONTACT_REQUIRED_MESSAGE =
  "Esta negociação não possui contato vinculado. Vincule ou cadastre um contato para liberar alterações no card.";

export const DEAL_LAST_CONTACT_REMOVAL_MESSAGE =
  "Não é possível desvincular o único contato desta negociação. Vincule outro contato antes de remover este.";

export class CrmDealContactRequiredError extends CrmError {
  constructor(message: string = DEAL_CONTACT_REQUIRED_MESSAGE) {
    super(message, "CONTACT_REQUIRED", 409);
    this.name = "CrmDealContactRequiredError";
  }
}

export async function assertDealHasLinkedContact(
  executor: Pick<typeof db, "select">,
  tenantId: string,
  dealId: string,
): Promise<void> {
  const [participant] = await executor
    .select({ id: crmDealContacts.id })
    .from(crmDealContacts)
    .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, dealId)))
    .limit(1);

  if (!participant) {
    throw new CrmDealContactRequiredError();
  }
}

export async function assertAllDealsHaveLinkedContact(
  executor: Pick<typeof db, "select">,
  tenantId: string,
  dealIds: string[],
): Promise<void> {
  if (dealIds.length === 0) return;
  const uniqueIds = [...new Set(dealIds)];
  const withContactSet = new Set<string>();
  for (let i = 0; i < uniqueIds.length; i += 500) {
    const chunk = uniqueIds.slice(i, i + 500);
    const rows = await executor
      .select({ dealId: crmDealContacts.dealId })
      .from(crmDealContacts)
      .where(and(eq(crmDealContacts.tenantId, tenantId), inArray(crmDealContacts.dealId, chunk)));
    for (const r of rows) withContactSet.add(r.dealId);
  }
  const missingCount = uniqueIds.filter((id) => !withContactSet.has(id)).length;
  if (missingCount > 0) {
    throw new CrmDealContactRequiredError(
      missingCount === 1
        ? "A negociação selecionada não possui contato vinculado. Abra o card e vincule um contato antes de alterá-la."
        : `${missingCount} negociações selecionadas não possuem contato vinculado. Vincule um contato nos respectivos cards antes de alterá-las em massa.`,
    );
  }
}

export function handleCrmError(err: any, corsHeaders: Record<string, string> = {}): Response {
  if (err instanceof DealRequiredError) {
    return Response.json(
      {
        error: err.message,
        code: err.code,
        ...(err.blockingDeals ? { blockingDeals: err.blockingDeals } : {}),
        ...(err.allTargetDealIds ? { allTargetDealIds: err.allTargetDealIds } : {}),
      },
      { status: err.statusCode, headers: corsHeaders },
    );
  }
  if (err?.constraint === "crm_accounts_tenant_document_identity" || err?.constraint === "idx_crm_accounts_tenant_doc_uniq") {
    return new Response(JSON.stringify({ error: "Já existe uma empresa ou cliente com este documento.", code: "DUPLICATE_DOCUMENT" }), {
      status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  if (err?.statusCode && err?.code) {
    return new Response(JSON.stringify({ error: err.message, code: err.code }), {
      status: err.statusCode,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  if (err instanceof CrmError) {
    return new Response(JSON.stringify({ error: err.message, code: err.code }), {
      status: err.statusCode,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  const msg = String(err?.message || "Erro interno");
  let status = 500;
  let code = "INTERNAL_ERROR";
  if (msg.includes("CONCURRENCY_CONFLICT")) {
    status = 409;
    code = "CONCURRENCY_CONFLICT";
  } else if (
    msg.includes("não encontrada") ||
    msg.includes("não encontrado") ||
    msg.includes("NOT_FOUND")
  ) {
    status = 404;
    code = "NOT_FOUND";
  } else if (msg.includes("TENANT_MISMATCH") || msg.includes("outro tenant") || msg.includes("não pertence")) {
    status = 403;
    code = "TENANT_MISMATCH";
  } else if (msg.includes("obrigatório") || msg.includes("inválid") || msg.includes("não pertence ao funil")) {
    status = 400;
    code = "BAD_REQUEST";
  }
  return new Response(JSON.stringify({ error: msg, code }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export interface CrmDealFilters {
  pipelineId?: string;
  allowedPipelineIds?: string[];
  allowedStageIdsByPipeline?: Record<string, string[]>;
  stageId?: string;
  stageIds?: string[];
  status?: "open" | "won" | "lost" | "paused" | "not_paused" | "all";
  operatorId?: string;
  operatorIds?: string[];
  accountId?: string;
  contactId?: string;
  search?: string;
  dealSearch?: string;
  minValue?: number;
  maxValue?: number;
  createdAfter?: string | Date;
  createdBefore?: string | Date;
  hasOverdueTask?: boolean;
  coolingOnly?: boolean;
  coolingDays?: number;
  servicePriority?: ServicePriority | string;
  slaState?: "overdue" | "warning" | "ok" | "paused" | string;
  withoutTask?: boolean;
  rdStationOnly?: boolean;
  emptyFields?: string[];
  title?: string;
  rating?: number;
  companyId?: string;
  campaign?: string;
  source?: string;
  productId?: string;
  lastContactFrom?: string;
  lastContactTo?: string;
  nextTaskFrom?: string;
  nextTaskTo?: string;
  closedFrom?: string;
  closedTo?: string;
  expectedCloseFrom?: string;
  expectedCloseTo?: string;
  perStageLimit?: number;
}

export function parseExtraDealFilters(params: URLSearchParams): Pick<CrmDealFilters,
  "withoutTask" | "rdStationOnly" | "emptyFields" | "title" | "dealSearch" | "rating" | "companyId" |
  "contactId" | "campaign" | "source" | "productId" | "lastContactFrom" | "lastContactTo" |
  "nextTaskFrom" | "nextTaskTo" | "closedFrom" | "closedTo" |
  "expectedCloseFrom" | "expectedCloseTo" | "servicePriority" | "slaState"> {
  const date = (key: string) => {
    const value = params.get(key);
    return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
  };
  const ratingValue = params.get("rating");
  const rating = ratingValue !== null && /^[0-5]$/.test(ratingValue) ? Number(ratingValue) : undefined;
  const rawPriority = params.get("servicePriority");
  const servicePriority =
    rawPriority === "baixa" || rawPriority === "normal" || rawPriority === "alta" || rawPriority === "critica"
      ? rawPriority
      : undefined;
  const rawSlaState = params.get("slaState");
  const slaState =
    rawSlaState === "overdue" || rawSlaState === "warning" || rawSlaState === "ok" || rawSlaState === "paused"
      ? rawSlaState
      : undefined;
  return {
    withoutTask: params.get("withoutTask") === "true" || undefined,
    rdStationOnly: params.get("rdStationOnly") === "true" || undefined,
    emptyFields: params.get("emptyFields")?.split(",").filter(Boolean),
    title: params.get("title")?.slice(0, 200) || undefined,
    dealSearch: params.get("dealSearch")?.slice(0, 200) || undefined,
    rating,
    servicePriority,
    slaState,
    companyId: params.get("companyId") || undefined,
    contactId: params.get("contactId")?.trim() || undefined,
    campaign: params.get("campaign") || undefined,
    source: params.get("source") || undefined,
    productId: params.get("productId") || undefined,
    lastContactFrom: date("lastContactFrom"), lastContactTo: date("lastContactTo"),
    nextTaskFrom: date("nextTaskFrom"), nextTaskTo: date("nextTaskTo"),
    closedFrom: date("closedFrom"), closedTo: date("closedTo"),
    expectedCloseFrom: date("expectedCloseFrom"), expectedCloseTo: date("expectedCloseTo"),
  };
}

/**
 * Constrói condições unificadas de filtro para negociações sem duplicar joins (usa subqueries correlacionadas EXISTS).
 */
export function buildDealFilterConditions(tenantId: string, filters: CrmDealFilters | Record<string, any>) {
  const conditions = [eq(crmDeals.tenantId, tenantId)];
  const nextTaskDate = sql`(SELECT MIN(act.due_date) FROM crm_deal_activities act WHERE act.deal_id = ${crmDeals.id} AND act.tenant_id = ${tenantId} AND act.status = 'pending' AND act.type != 'note')`;
  const effectiveLastContact = sql`COALESCE(${crmDeals.lastActivityAt}, ${crmDeals.updatedAt}, ${crmDeals.createdAt})`;
  const dateFields = {
    lastContact: effectiveLastContact,
    nextTask: nextTaskDate,
    closed: crmDeals.closedAt,
    expectedClose: crmDeals.expectedCloseDate,
  };
  for (const [key, column] of Object.entries(dateFields)) {
    const from = filters[`${key}From` as keyof CrmDealFilters];
    const to = filters[`${key}To` as keyof CrmDealFilters];
    if (typeof from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(from.trim()))
      conditions.push(sql`(${column} AT TIME ZONE 'America/Sao_Paulo')::date >= ${from.trim()}::date`);
    if (typeof to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(to.trim()))
      conditions.push(sql`(${column} AT TIME ZONE 'America/Sao_Paulo')::date <= ${to.trim()}::date`);
  }

  if (typeof filters.title === "string" && filters.title.trim()) {
    conditions.push(ilike(crmDeals.title, `%${filters.title.trim()}%`));
  }

  if (typeof filters.dealSearch === "string" && filters.dealSearch.trim()) {
    const cleanDealSearch = filters.dealSearch.trim().replace(/[\\%_]/g, "\\$&");
    const dealPattern = `%${cleanDealSearch}%`;
    conditions.push(
      or(
        ilike(crmDeals.title, dealPattern),
        ilike(crmDeals.id, dealPattern),
      )!,
    );
  }

  const ratingNum = filters.rating !== undefined && filters.rating !== null && filters.rating !== ""
    ? Number(filters.rating)
    : undefined;
  if (ratingNum !== undefined && Number.isInteger(ratingNum) && ratingNum >= 0 && ratingNum <= 5) {
    conditions.push(eq(crmDeals.rating, ratingNum));
  }

  if (typeof filters.companyId === "string" && filters.companyId.trim()) {
    conditions.push(eq(crmDeals.accountId, filters.companyId.trim()));
  }
  if (typeof filters.campaign === "string" && filters.campaign.trim()) {
    const campaignVal = filters.campaign.trim();
    if (campaignVal === "__any__") {
      conditions.push(sql`NULLIF(TRIM(${crmDeals.campaign}), '') IS NOT NULL`);
    } else {
      conditions.push(
        or(
          eq(crmDeals.campaign, campaignVal),
          sql`TRIM(${crmDeals.campaign}) = ${campaignVal}`,
        )!,
      );
    }
  }
  if (typeof filters.source === "string" && filters.source.trim()) {
    const sourceVal = filters.source.trim();
    if (sourceVal === "__any__") {
      conditions.push(sql`NULLIF(TRIM(${crmDeals.source}), '') IS NOT NULL`);
    } else {
      conditions.push(
        or(
          eq(crmDeals.source, sourceVal),
          sql`TRIM(${crmDeals.source}) = ${sourceVal}`,
        )!,
      );
    }
  }
  if (typeof filters.productId === "string" && filters.productId.trim()) {
    conditions.push(sql`EXISTS (SELECT 1 FROM crm_deal_products dp WHERE dp.deal_id = ${crmDeals.id} AND dp.tenant_id = ${tenantId} AND dp.product_id = ${filters.productId.trim()})`);
  }

  const isRdStationOnly = filters.rdStationOnly === true || filters.rdStationOnly === "true";
  if (isRdStationOnly) {
    conditions.push(sql`${crmDeals.rdDealId} IS NOT NULL`);
  }

  const isWithoutTask = filters.withoutTask === true || filters.withoutTask === "true";
  if (isWithoutTask) {
    conditions.push(sql`NOT EXISTS (SELECT 1 FROM crm_deal_activities act WHERE act.deal_id = ${crmDeals.id} AND act.tenant_id = ${tenantId} AND act.status = 'pending' AND act.type != 'note')`);
  }

  const emptyFieldConditions: Record<string, ReturnType<typeof sql>> = {
    value: sql`(${crmDeals.value} IS NULL OR ${crmDeals.value} = 0)`,
    rating: sql`(${crmDeals.rating} = 0 OR ${crmDeals.rating} IS NULL)`,
    company: sql`${crmDeals.accountId} IS NULL`,
    campaign: sql`NULLIF(TRIM(${crmDeals.campaign}), '') IS NULL`,
    source: sql`NULLIF(TRIM(${crmDeals.source}), '') IS NULL`,
    expectedClose: sql`${crmDeals.expectedCloseDate} IS NULL`,
    lastContact: sql`${crmDeals.lastActivityAt} IS NULL`,
    nextTask: sql`${nextTaskDate} IS NULL`,
    products: sql`NOT EXISTS (SELECT 1 FROM crm_deal_products dp WHERE dp.deal_id = ${crmDeals.id} AND dp.tenant_id = ${tenantId})`,
  };

  const emptyFieldsList = Array.isArray(filters.emptyFields)
    ? filters.emptyFields.map((f: any) => String(f).trim()).filter(Boolean)
    : typeof filters.emptyFields === "string"
      ? filters.emptyFields.split(",").map((f: string) => f.trim()).filter(Boolean)
      : [];

  if (emptyFieldsList.length > 0) {
    const selected = emptyFieldsList.map((field) => emptyFieldConditions[field]).filter(Boolean);
    if (selected.length) conditions.push(or(...selected)!);
  }

  if (typeof filters.pipelineId === "string" && filters.pipelineId.trim()) {
    conditions.push(eq(crmDeals.pipelineId, filters.pipelineId.trim()));
  }

  if (Array.isArray(filters.allowedPipelineIds)) {
    const cleanAllowed = filters.allowedPipelineIds
      .map((id: any) => String(id).trim())
      .filter(Boolean);
    if (cleanAllowed.length === 0) {
      conditions.push(sql`1 = 0`);
    } else if (cleanAllowed.length === 1) {
      conditions.push(eq(crmDeals.pipelineId, cleanAllowed[0]));
    } else {
      conditions.push(inArray(crmDeals.pipelineId, cleanAllowed));
    }
  }

  if (
    filters.allowedStageIdsByPipeline &&
    typeof filters.allowedStageIdsByPipeline === "object" &&
    !Array.isArray(filters.allowedStageIdsByPipeline)
  ) {
    for (const [pipeId, rawStageList] of Object.entries(filters.allowedStageIdsByPipeline)) {
      const cleanPipeId = String(pipeId).trim();
      if (!cleanPipeId || !Array.isArray(rawStageList)) continue;
      const cleanStages = rawStageList.map((s: any) => String(s).trim()).filter(Boolean);
      if (cleanStages.length === 0) {
        conditions.push(ne(crmDeals.pipelineId, cleanPipeId));
      } else {
        conditions.push(
          or(
            ne(crmDeals.pipelineId, cleanPipeId),
            cleanStages.length === 1
              ? eq(crmDeals.stageId, cleanStages[0])
              : inArray(crmDeals.stageId, cleanStages)
          )!
        );
      }
    }
  }

  // Normalização defensiva de stageIds (suporta array nativo ou string serializada)
  const normalizedStageIds = Array.isArray(filters.stageIds)
    ? filters.stageIds.map((s: any) => String(s).trim()).filter(Boolean)
    : typeof filters.stageIds === "string"
      ? filters.stageIds.split(",").map((s: string) => s.trim()).filter(Boolean)
      : [];

  if (normalizedStageIds.length > 0) {
    if (normalizedStageIds.length === 1) {
      conditions.push(eq(crmDeals.stageId, normalizedStageIds[0]));
    } else {
      conditions.push(inArray(crmDeals.stageId, normalizedStageIds));
    }
  } else if (typeof filters.stageId === "string" && filters.stageId.trim()) {
    conditions.push(eq(crmDeals.stageId, filters.stageId.trim()));
  }

  if (filters.status === "not_paused") {
    conditions.push(ne(crmDeals.status, "paused"));
  } else if (filters.status && filters.status !== "all" && typeof filters.status === "string" && filters.status.trim()) {
    conditions.push(eq(crmDeals.status, filters.status.trim() as any));
  }

  // Normalização defensiva de operatorIds (suporta array nativo ou string serializada)
  const normalizedOperatorIds = Array.isArray(filters.operatorIds)
    ? filters.operatorIds.map((o: any) => String(o).trim()).filter(Boolean)
    : typeof filters.operatorIds === "string"
      ? filters.operatorIds.split(",").map((o: string) => o.trim()).filter(Boolean)
      : [];

  if (normalizedOperatorIds.length > 0) {
    if (normalizedOperatorIds.length === 1) {
      conditions.push(eq(crmDeals.operatorId, normalizedOperatorIds[0]));
    } else {
      conditions.push(inArray(crmDeals.operatorId, normalizedOperatorIds));
    }
  } else if (typeof filters.operatorId === "string" && filters.operatorId.trim()) {
    conditions.push(eq(crmDeals.operatorId, filters.operatorId.trim()));
  }

  if (typeof filters.accountId === "string" && filters.accountId.trim()) {
    conditions.push(eq(crmDeals.accountId, filters.accountId.trim()));
  }

  if (typeof filters.contactId === "string" && filters.contactId.trim()) {
    const targetContactId = filters.contactId.trim();
    conditions.push(
      sql`(
        EXISTS (
          SELECT 1 FROM crm_deal_contacts dc
          WHERE dc.deal_id = ${crmDeals.id}
            AND dc.tenant_id = ${tenantId}
            AND dc.contact_id = ${targetContactId}
        )
        OR EXISTS (
          SELECT 1 FROM crm_conversation_deals cd
          JOIN conversations conv
            ON conv.id = cd.conversation_id
           AND conv.tenant_id = cd.tenant_id
          WHERE cd.deal_id = ${crmDeals.id}
            AND cd.tenant_id = ${tenantId}
            AND cd.is_active = true
            AND conv.contact_id = ${targetContactId}
        )
        OR EXISTS (
          SELECT 1 FROM contacts ct
          WHERE ct.id = ${targetContactId}
            AND ct.tenant_id = ${tenantId}
            AND ct.account_id IS NOT NULL
            AND ct.account_id = ${crmDeals.accountId}
        )
      )`
    );
  }

  const minVal = filters.minValue !== undefined && filters.minValue !== null && filters.minValue !== ""
    ? Number(filters.minValue)
    : undefined;
  if (minVal !== undefined && !isNaN(minVal)) {
    conditions.push(sql`${crmDeals.value} >= ${minVal}`);
  }

  const maxVal = filters.maxValue !== undefined && filters.maxValue !== null && filters.maxValue !== ""
    ? Number(filters.maxValue)
    : undefined;
  if (maxVal !== undefined && !isNaN(maxVal)) {
    conditions.push(sql`${crmDeals.value} <= ${maxVal}`);
  }

  if (typeof filters.createdAfter === "string" && /^\d{4}-\d{2}-\d{2}$/.test(filters.createdAfter.trim())) {
    conditions.push(sql`(${crmDeals.createdAt} AT TIME ZONE 'America/Sao_Paulo')::date >= ${filters.createdAfter.trim()}::date`);
  }

  if (typeof filters.createdBefore === "string" && /^\d{4}-\d{2}-\d{2}$/.test(filters.createdBefore.trim())) {
    conditions.push(sql`(${crmDeals.createdAt} AT TIME ZONE 'America/Sao_Paulo')::date <= ${filters.createdBefore.trim()}::date`);
  }

  const isHasOverdueTask = filters.hasOverdueTask === true || filters.hasOverdueTask === "true";
  if (isHasOverdueTask) {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM crm_deal_activities act
        WHERE act.deal_id = ${crmDeals.id}
          AND act.tenant_id = ${tenantId}
          AND act.status = 'pending'
          AND act.type != 'note'
          AND act.due_date < NOW()
      )`
    );
  }

  const isCoolingOnly = filters.coolingOnly === true || filters.coolingOnly === "true";
  if (isCoolingOnly) {
    const rawDays = filters.coolingDays !== undefined && filters.coolingDays !== null && filters.coolingDays !== ""
      ? Number(filters.coolingDays)
      : 10;
    const days = Math.max(1, !isNaN(rawDays) ? rawDays : 10);
    conditions.push(
      sql`COALESCE(${crmDeals.lastActivityAt}, ${crmDeals.updatedAt}, ${crmDeals.createdAt}) < (NOW() - (${days} || ' days')::interval)`
    );
  }

  if (typeof filters.servicePriority === "string" && filters.servicePriority.trim()) {
    const p = filters.servicePriority.trim();
    if (p === "normal") {
      conditions.push(sql`COALESCE(${crmDeals.servicePriority}, 'normal') = 'normal'`);
    } else {
      conditions.push(eq(crmDeals.servicePriority, p));
    }
  }

  if (typeof filters.slaState === "string" && filters.slaState.trim()) {
    const st = filters.slaState.trim();
    if (st === "overdue") {
      conditions.push(
        sql`${crmDeals.status} = 'open' AND ${crmDeals.slaDueAt} IS NOT NULL AND ${crmDeals.slaDueAt} < NOW()`,
      );
    } else if (st === "warning") {
      conditions.push(
        sql`${crmDeals.status} = 'open' AND ${crmDeals.slaDueAt} IS NOT NULL AND ${crmDeals.slaDueAt} >= NOW() AND ${crmDeals.slaDueAt} <= NOW() + INTERVAL '6 hours'`,
      );
    } else if (st === "ok") {
      conditions.push(
        sql`${crmDeals.status} = 'open' AND ${crmDeals.slaDueAt} IS NOT NULL AND ${crmDeals.slaDueAt} > NOW() + INTERVAL '6 hours'`,
      );
    } else if (st === "paused") {
      conditions.push(eq(crmDeals.status, "paused"));
    }
  }

  if (typeof filters.search === "string" && filters.search.trim()) {
    const cleanTerm = filters.search.trim();
    const term = `%${cleanTerm.toLowerCase()}%`;
    const phonePlan = buildPhoneQueryPlan(cleanTerm);
    const numOnly = phonePlan.digits;

    const docCondition = numOnly.length >= 4
      ? sql`OR regexp_replace(coalesce(acc.document, ''), '[^0-9]', '', 'g') LIKE ${`%${numOnly}%`}`
      : sql``;
    const accPhoneMatch = buildPhoneColumnSearchSql(sql`acc.phone`, phonePlan);
    const accPhoneCondition = accPhoneMatch ? sql`OR ${accPhoneMatch}` : sql``;

    const ctPhoneMatch = buildPhoneColumnSearchSql(sql`ct.phone`, phonePlan);
    const ctPhonesExists = buildContactPhonesExistsSearchSql(
      tenantId,
      sql`ct.id`,
      cleanTerm,
      phonePlan,
    );
    const contactPhoneCondition = ctPhoneMatch
      ? sql`OR LOWER(coalesce(ct.phone, '')) LIKE ${term} OR ${ctPhoneMatch} OR ${ctPhonesExists}`
      : sql`OR LOWER(coalesce(ct.phone, '')) LIKE ${term} OR ${ctPhonesExists}`;

    conditions.push(
      sql`(
        LOWER(${crmDeals.title}) LIKE ${term}
        OR LOWER(${crmDeals.id}) LIKE ${term}
        OR LOWER(COALESCE(${crmDeals.protocolNumber}, '')) LIKE ${term}
        OR EXISTS (
          SELECT 1 FROM crm_accounts acc
          WHERE acc.id = ${crmDeals.accountId}
            AND acc.tenant_id = ${tenantId}
            AND (
              LOWER(acc.name) LIKE ${term}
              OR LOWER(acc.trade_name) LIKE ${term}
              OR LOWER(acc.email) LIKE ${term}
              ${docCondition}
              ${accPhoneCondition}
            )
        )
        OR EXISTS (
          SELECT 1 FROM crm_deal_contacts dc
          INNER JOIN contacts ct ON ct.id = dc.contact_id AND ct.tenant_id = dc.tenant_id
          WHERE dc.deal_id = ${crmDeals.id}
            AND dc.tenant_id = ${tenantId}
            AND (
              LOWER(ct.name) LIKE ${term}
              OR LOWER(ct.email) LIKE ${term}
              OR ${buildContactSecondaryEmailSearchSql(sql`ct.custom_fields`, term)}
              ${contactPhoneCondition}
            )
        )
      )`
    );
  }

  return conditions;
}

export class CrmService {
  private static instance: CrmService;

  private constructor() {}

  public static getInstance(): CrmService {
    if (!CrmService.instance) {
      CrmService.instance = new CrmService();
    }
    return CrmService.instance;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. FUNIS E ETAPAS (Pipelines & Stages)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Lista todos os funis de um tenant com suas respectivas etapas ordenadas.
   * Leitura pura e idempotente — NUNCA gera seed de dados operacionais no GET.
   */
  async getPipelines(
    tenantId: string,
    options?: { includeDealCounts?: boolean }
  ): Promise<Array<CrmPipeline & { dealsCount?: number; stages: Array<CrmStage & { dealsCount?: number }> }>> {
    const pipelines = await db
      .select()
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId))
      .orderBy(asc(crmPipelines.orderIndex), asc(crmPipelines.createdAt));

    if (pipelines.length === 0) {
      return [];
    }

    const pipelineIds = pipelines.map((p) => p.id);
    const stages = await db
      .select()
      .from(crmStages)
      .where(
        and(
          eq(crmStages.tenantId, tenantId),
          inArray(crmStages.pipelineId, pipelineIds)
        )
      )
      .orderBy(asc(crmStages.orderIndex), asc(crmStages.createdAt));

    let countByStageId: Map<string, number> | null = null;
    let countByPipelineId: Map<string, number> | null = null;

    if (options?.includeDealCounts) {
      countByStageId = new Map<string, number>();
      countByPipelineId = new Map<string, number>();
      const countsRows = await db
        .select({
          pipelineId: crmDeals.pipelineId,
          stageId: crmDeals.stageId,
          count: sql<number>`count(*)::int`,
        })
        .from(crmDeals)
        .where(
          and(
            eq(crmDeals.tenantId, tenantId),
            inArray(crmDeals.pipelineId, pipelineIds)
          )
        )
        .groupBy(crmDeals.pipelineId, crmDeals.stageId);

      for (const row of countsRows) {
        const n = Number(row.count) || 0;
        countByStageId.set(row.stageId, (countByStageId.get(row.stageId) || 0) + n);
        countByPipelineId.set(row.pipelineId, (countByPipelineId.get(row.pipelineId) || 0) + n);
      }
    }

    const stagesByPipeline = new Map<string, Array<CrmStage & { dealsCount?: number }>>();
    for (const stage of stages) {
      const list = stagesByPipeline.get(stage.pipelineId) || [];
      list.push(
        countByStageId
          ? { ...stage, dealsCount: countByStageId.get(stage.id) || 0 }
          : stage
      );
      stagesByPipeline.set(stage.pipelineId, list);
    }

    return pipelines.map((pipeline) => ({
      ...pipeline,
      ...(countByPipelineId ? { dealsCount: countByPipelineId.get(pipeline.id) || 0 } : {}),
      stages: stagesByPipeline.get(pipeline.id) || [],
    }));
  }

  /**
   * Reordena os funis de vendas de um tenant de forma atômica.
   */
  async reorderPipelines(
    tenantId: string,
    pipelineOrders: Array<{ id: string; orderIndex: number }>
  ): Promise<Array<CrmPipeline & { dealsCount?: number; stages: Array<CrmStage & { dealsCount?: number }> }>> {
    if (!Array.isArray(pipelineOrders) || pipelineOrders.length === 0) {
      return this.getPipelines(tenantId, { includeDealCounts: true });
    }

    const now = new Date();
    await db.transaction(async (tx) => {
      for (const item of pipelineOrders) {
        if (!item?.id || typeof item.orderIndex !== "number" || !Number.isInteger(item.orderIndex)) {
          continue;
        }
        await tx
          .update(crmPipelines)
          .set({ orderIndex: item.orderIndex, updatedAt: now })
          .where(and(eq(crmPipelines.id, item.id), eq(crmPipelines.tenantId, tenantId)));
      }
    });

    return this.getPipelines(tenantId, { includeDealCounts: true });
  }

  /**
   * Cria um novo funil com etapas opcionais para um tenant.
   */
  async createPipeline(
    tenantId: string,
    data: {
      name: string;
      mode?: PipelineMode;
      serviceConfig?: Partial<PipelineServiceConfig>;
      orderIndex?: number;
      isDefault?: boolean;
      color?: string;
      coolingDays?: number;
      stages?: Array<{
        name: string;
        orderIndex?: number;
        isWinStage?: boolean;
        isLossStage?: boolean;
        requiredFields?: string[];
      }>;
    }
  ): Promise<CrmPipeline & { stages: CrmStage[] }> {
    const pipelineId = `pipe-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const mode = normalizePipelineMode(data.mode);
    const serviceConfig =
      mode === "service" ? normalizeServiceConfig(data.serviceConfig) : {};

    // Se for padrão, desmarca outros
    if (data.isDefault) {
      await db
        .update(crmPipelines)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(eq(crmPipelines.tenantId, tenantId));
    }

    const [createdPipeline] = await db
      .insert(crmPipelines)
      .values({
        id: pipelineId,
        tenantId,
        name: data.name.trim(),
        mode,
        serviceConfig,
        orderIndex: data.orderIndex ?? 0,
        isDefault: data.isDefault ?? false,
        color: data.color || (mode === "service" ? "#10b981" : "#0284c7"),
        coolingDays: data.coolingDays ?? 10,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    const defaultServiceStages =
      mode === "service" && (!data.stages || data.stages.length === 0)
        ? [
            { name: "TRIAGEM", orderIndex: 0 },
            { name: "EM ATENDIMENTO", orderIndex: 1 },
            { name: "AGUARDANDO CLIENTE / PEÇA", orderIndex: 2 },
            { name: "FINALIZADOS", orderIndex: 3, isWinStage: true },
          ]
        : data.stages;

    const createdStages: CrmStage[] = [];
    if (defaultServiceStages && defaultServiceStages.length > 0) {
      for (let i = 0; i < defaultServiceStages.length; i++) {
        const s = defaultServiceStages[i];
        const stageId = `stg-${Date.now()}-${i}-${Math.random().toString(36).substring(2, 5)}`;
        const [stage] = await db
          .insert(crmStages)
          .values({
            id: stageId,
            tenantId,
            pipelineId,
            name: s.name.trim(),
            orderIndex: s.orderIndex ?? i,
            isWinStage: s.isWinStage ?? false,
            isLossStage: s.isLossStage ?? false,
            requiredFields: s.requiredFields ?? [],
            createdAt: new Date(),
            updatedAt: new Date(),
          })
          .returning();
        createdStages.push(stage);
      }
    }

    return {
      ...createdPipeline,
      stages: createdStages,
    };
  }

  /**
   * Inicializa o funil comercial padrão de forma explícita e controlada (ação administrativa).
   * Não pode ser chamado se o tenant já possuir funis cadastrados.
   */
  async initDefaultPipeline(
    tenantId: string,
    operatorId?: string | null
  ): Promise<CrmPipeline & { stages: CrmStage[] }> {
    const existing = await db
      .select({ id: crmPipelines.id })
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId))
      .limit(1);

    if (existing.length > 0) {
      throw new CrmValidationError("Tenant já possui funis cadastrados.");
    }

    return this.createPipeline(tenantId, {
      name: "Funil Comercial",
      orderIndex: 0,
      isDefault: true,
      color: "#0284c7",
      coolingDays: 10,
      stages: [
        { name: "Primeiro Contato", orderIndex: 0 },
        { name: "Qualificação", orderIndex: 1 },
        { name: "Proposta Enviada", orderIndex: 2 },
        { name: "Negociação", orderIndex: 3 },
        { name: "Fechamento / Ganho", orderIndex: 4, isWinStage: true },
        { name: "Perdido", orderIndex: 5, isLossStage: true },
      ],
    });
  }

  /**
   * Obtém um funil específico de um tenant com suas etapas.
   */
  async getPipelineById(
    tenantId: string,
    pipelineId: string
  ): Promise<CrmPipeline & { stages: CrmStage[] }> {
    const [pipeline] = await db
      .select()
      .from(crmPipelines)
      .where(and(eq(crmPipelines.id, pipelineId), eq(crmPipelines.tenantId, tenantId)))
      .limit(1);

    if (!pipeline) {
      throw new CrmNotFoundError(`Funil '${pipelineId}' não encontrado para este tenant.`);
    }

    const stages = await db
      .select()
      .from(crmStages)
      .where(and(eq(crmStages.pipelineId, pipelineId), eq(crmStages.tenantId, tenantId)))
      .orderBy(asc(crmStages.orderIndex), asc(crmStages.createdAt));

    return {
      ...pipeline,
      stages,
    };
  }

  /**
   * Atualiza as configurações de um funil.
   */
  async updatePipeline(
    tenantId: string,
    pipelineId: string,
    updates: {
      name?: string;
      mode?: PipelineMode;
      serviceConfig?: Partial<PipelineServiceConfig>;
      orderIndex?: number;
      isDefault?: boolean;
      color?: string;
      coolingDays?: number;
    }
  ): Promise<CrmPipeline & { stages: CrmStage[] }> {
    const existing = await this.getPipelineById(tenantId, pipelineId);

    if (updates.isDefault) {
      await db
        .update(crmPipelines)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(eq(crmPipelines.tenantId, tenantId));
    }

    const setPayload: Record<string, any> = { updatedAt: new Date() };
    if (updates.name !== undefined) setPayload.name = updates.name.trim();
    if (updates.orderIndex !== undefined) setPayload.orderIndex = updates.orderIndex;
    if (updates.isDefault !== undefined) setPayload.isDefault = updates.isDefault;
    if (updates.color !== undefined) setPayload.color = updates.color;
    if (updates.coolingDays !== undefined) setPayload.coolingDays = updates.coolingDays;
    if (updates.mode !== undefined) {
      const nextMode = normalizePipelineMode(updates.mode);
      setPayload.mode = nextMode;
      if (nextMode === "service") {
        setPayload.serviceConfig = normalizeServiceConfig({
          ...(existing.serviceConfig as Record<string, unknown>),
          ...(updates.serviceConfig ?? {}),
        });
      }
    } else if (updates.serviceConfig !== undefined) {
      setPayload.serviceConfig = normalizeServiceConfig({
        ...(existing.serviceConfig as Record<string, unknown>),
        ...updates.serviceConfig,
      });
    }

    const [updated] = await db
      .update(crmPipelines)
      .set(setPayload)
      .where(and(eq(crmPipelines.id, pipelineId), eq(crmPipelines.tenantId, tenantId)))
      .returning();

    return {
      ...updated,
      stages: existing.stages,
    };
  }

  /**
   * Regulariza em lote cards ainda em status 'open' que já estão posicionados em uma etapa
   * terminal de finalização (`isWinStage = true`) de um funil em modalidade 'service'.
   */
  async regularizeServiceTerminalDeals(
    tenantId: string,
    pipelineId: string,
    operatorId?: string | null,
  ): Promise<{ regularizedCount: number; stageIds: string[] }> {
    const pipeline = await this.getPipelineById(tenantId, pipelineId);
    if (!isServicePipeline(pipeline)) {
      throw new CrmValidationError(
        "A regularização de finalizados só se aplica a funis em modalidade Pós-Venda / Suporte Técnico.",
      );
    }
    const terminalStages = pipeline.stages.filter((s) => s.isWinStage);
    if (terminalStages.length === 0) {
      return { regularizedCount: 0, stageIds: [] };
    }
    const stageIds = terminalStages.map((s) => s.id);
    const updatedRows = await db
      .update(crmDeals)
      .set({
        status: "won",
        wonAt: sql`COALESCE(${crmDeals.wonAt}, ${crmDeals.closedAt}, ${crmDeals.updatedAt}, ${crmDeals.createdAt})`,
        closedAt: sql`COALESCE(${crmDeals.closedAt}, ${crmDeals.updatedAt}, ${crmDeals.createdAt})`,
        resolutionOutcome: sql`COALESCE(${crmDeals.resolutionOutcome}, 'Finalizado (histórico)')`,
      })
      .where(
        and(
          eq(crmDeals.tenantId, tenantId),
          eq(crmDeals.pipelineId, pipelineId),
          inArray(crmDeals.stageId, stageIds),
          eq(crmDeals.status, "open"),
        ),
      )
      .returning({ id: crmDeals.id });

    if (updatedRows.length > 0 && operatorId) {
      await recordCrmAction({
        tenantId,
        operatorId,
        action: "regularize_service_terminal_deals",
        entityType: "pipeline",
        itemCount: updatedRows.length,
        details: { pipelineId, pipelineName: pipeline.name, stageIds },
      }).catch(() => {});
    }

    return { regularizedCount: updatedRows.length, stageIds };
  }

  /**
   * Remove um funil. Rejeita caso existam negociações associadas, a menos que `migrateToStageId` seja informado.
   */
  async deletePipeline(
    tenantId: string,
    pipelineId: string,
    options?: { migrateToStageId?: string | null }
  ): Promise<{ success: boolean; migratedDealsCount?: number; targetStageId?: string | null }> {
    const existingPipeline = await this.getPipelineById(tenantId, pipelineId);

    const [dealsCount] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(crmDeals)
      .where(and(eq(crmDeals.pipelineId, pipelineId), eq(crmDeals.tenantId, tenantId)));

    const totalDeals = dealsCount?.count ?? 0;
    const migrateToStageId =
      typeof options?.migrateToStageId === "string" ? options.migrateToStageId.trim() : "";

    let targetStage: CrmStage | null = null;
    if (totalDeals > 0) {
      if (!migrateToStageId) {
        throw new CrmValidationError(
          `Não é possível excluir o funil porque existem ${totalDeals} negociação(ões) vinculada(s).`,
          "PIPELINE_HAS_DEALS"
        );
      }

      const [foundTarget] = await db
        .select()
        .from(crmStages)
        .where(and(eq(crmStages.id, migrateToStageId), eq(crmStages.tenantId, tenantId)))
        .limit(1);

      if (!foundTarget) {
        throw new CrmNotFoundError("Etapa de destino não encontrada para este tenant.");
      }
      if (foundTarget.pipelineId === pipelineId) {
        throw new CrmValidationError(
          "Escolha uma etapa de destino em outro funil para migrar as negociações.",
          "INVALID_TARGET_STAGE"
        );
      }
      targetStage = foundTarget;
    }

    const stageIdsInPipeline = existingPipeline.stages.map((s) => s.id);
    const now = new Date();

    await db.transaction(async (tx) => {
      if (totalDeals > 0 && targetStage) {
        await tx
          .update(crmDeals)
          .set({
            pipelineId: targetStage.pipelineId,
            stageId: targetStage.id,
            version: sql`${crmDeals.version} + 1`,
            updatedAt: now,
          })
          .where(and(eq(crmDeals.pipelineId, pipelineId), eq(crmDeals.tenantId, tenantId)));
      }

      if (stageIdsInPipeline.length > 0) {
        await tx
          .update(crmCustomFieldDefinitions)
          .set({
            requiredFromStageId: targetStage?.id ?? null,
            updatedAt: now,
          })
          .where(
            and(
              eq(crmCustomFieldDefinitions.tenantId, tenantId),
              inArray(crmCustomFieldDefinitions.requiredFromStageId, stageIdsInPipeline)
            )
          );
      }

      await tx
        .delete(crmStages)
        .where(and(eq(crmStages.pipelineId, pipelineId), eq(crmStages.tenantId, tenantId)));

      await tx
        .delete(crmPipelines)
        .where(and(eq(crmPipelines.id, pipelineId), eq(crmPipelines.tenantId, tenantId)));
    });

    return {
      success: true,
      migratedDealsCount: totalDeals,
      targetStageId: targetStage?.id ?? null,
    };
  }

  /**
   * Cria uma nova etapa no funil informado (deslocando etapas posteriores se orderIndex for especificado).
   */
  async createStage(
    tenantId: string,
    pipelineId: string,
    data: {
      name: string;
      orderIndex?: number;
      isWinStage?: boolean;
      isLossStage?: boolean;
      requiredFields?: string[];
    }
  ): Promise<CrmStage> {
    await this.getPipelineById(tenantId, pipelineId);

    if (!data.name || !data.name.trim()) {
      throw new CrmValidationError("O nome da etapa é obrigatório.", "NAME_REQUIRED");
    }

    const stageId = `stg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const now = new Date();

    return await db.transaction(async (tx) => {
      const [maxOrder] = await tx
        .select({ max: sql<number>`coalesce(max(${crmStages.orderIndex}), -1)::int` })
        .from(crmStages)
        .where(and(eq(crmStages.pipelineId, pipelineId), eq(crmStages.tenantId, tenantId)));

      const appendOrder = (maxOrder?.max ?? -1) + 1;
      const hasExplicitOrder =
        data.orderIndex !== undefined &&
        Number.isInteger(data.orderIndex) &&
        data.orderIndex >= 0;
      const nextOrder = hasExplicitOrder
        ? Math.min(data.orderIndex!, appendOrder)
        : appendOrder;

      if (hasExplicitOrder && nextOrder < appendOrder) {
        await tx
          .update(crmStages)
          .set({
            orderIndex: sql`${crmStages.orderIndex} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(crmStages.pipelineId, pipelineId),
              eq(crmStages.tenantId, tenantId),
              gte(crmStages.orderIndex, nextOrder)
            )
          );
      }

      const [created] = await tx
        .insert(crmStages)
        .values({
          id: stageId,
          tenantId,
          pipelineId,
          name: data.name.trim(),
          orderIndex: nextOrder,
          isWinStage: data.isWinStage ?? false,
          isLossStage: data.isLossStage ?? false,
          requiredFields: data.requiredFields ?? [],
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      return created;
    });
  }

  /**
   * Atualiza as propriedades de uma etapa.
   */
  async updateStage(
    tenantId: string,
    stageId: string,
    updates: {
      name?: string;
      orderIndex?: number;
      isWinStage?: boolean;
      isLossStage?: boolean;
      requiredFields?: string[];
    }
  ): Promise<CrmStage> {
    const [existing] = await db
      .select()
      .from(crmStages)
      .where(and(eq(crmStages.id, stageId), eq(crmStages.tenantId, tenantId)))
      .limit(1);

    if (!existing) {
      throw new CrmNotFoundError(`Etapa '${stageId}' não encontrada para este tenant.`);
    }

    const setPayload: Record<string, any> = { updatedAt: new Date() };
    if (updates.name !== undefined) setPayload.name = updates.name.trim();
    if (updates.orderIndex !== undefined) setPayload.orderIndex = updates.orderIndex;
    if (updates.isWinStage !== undefined) setPayload.isWinStage = updates.isWinStage;
    if (updates.isLossStage !== undefined) setPayload.isLossStage = updates.isLossStage;
    if (updates.requiredFields !== undefined) {
      if (!Array.isArray(updates.requiredFields) || updates.requiredFields.some((id) => typeof id !== "string")) {
        throw new CrmValidationError("Lista de campos obrigatórios inválida.");
      }
      const definitions = await listCustomFields(tenantId, "deal");
      const allowed = new Set(definitions.filter((field) => field.allPipelines || field.pipelineIds.includes(existing.pipelineId)).map((field) => field.id));
      if (updates.requiredFields.some((id) => !allowed.has(id))) throw new CrmValidationError("Campo obrigatório inválido para este funil.");
      setPayload.requiredFields = [...new Set(updates.requiredFields)];
    }

    const [updated] = await db
      .update(crmStages)
      .set(setPayload)
      .where(and(eq(crmStages.id, stageId), eq(crmStages.tenantId, tenantId)))
      .returning();

    return updated;
  }

  /**
   * Remove uma etapa. Rejeita caso existam negociações associadas a ela,
   * exceto quando `migrateToStageId` é informado para migração atômica antes da exclusão.
   */
  async deleteStage(
    tenantId: string,
    stageId: string,
    options?: { migrateToStageId?: string | null }
  ): Promise<{ success: boolean; migratedDealsCount?: number; targetStageId?: string | null; stageName?: string }> {
    const [existing] = await db
      .select()
      .from(crmStages)
      .where(and(eq(crmStages.id, stageId), eq(crmStages.tenantId, tenantId)))
      .limit(1);

    if (!existing) {
      throw new CrmNotFoundError(`Etapa '${stageId}' não encontrada para este tenant.`);
    }

    const [dealsCount] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(crmDeals)
      .where(and(eq(crmDeals.stageId, stageId), eq(crmDeals.tenantId, tenantId)));

    const totalDeals = dealsCount?.count ?? 0;
    const migrateToStageId =
      typeof options?.migrateToStageId === "string" ? options.migrateToStageId.trim() : "";

    let targetStage: CrmStage | null = null;
    if (totalDeals > 0) {
      if (!migrateToStageId) {
        throw new CrmValidationError(
          `Não é possível excluir a etapa porque existem ${totalDeals} negociação(ões) vinculada(s). Mova as negociações antes de excluir.`,
          "STAGE_HAS_DEALS"
        );
      }

      if (migrateToStageId === stageId) {
        throw new CrmValidationError(
          "A etapa de destino deve ser diferente da etapa que está sendo excluída.",
          "INVALID_TARGET_STAGE"
        );
      }

      const [foundTarget] = await db
        .select()
        .from(crmStages)
        .where(and(eq(crmStages.id, migrateToStageId), eq(crmStages.tenantId, tenantId)))
        .limit(1);

      if (!foundTarget) {
        throw new CrmNotFoundError("Etapa de destino não encontrada para este tenant.");
      }
      targetStage = foundTarget;
    }

    const now = new Date();
    await db.transaction(async (tx) => {
      if (totalDeals > 0 && targetStage) {
        await tx
          .update(crmDeals)
          .set({
            pipelineId: targetStage.pipelineId,
            stageId: targetStage.id,
            version: sql`${crmDeals.version} + 1`,
            updatedAt: now,
          })
          .where(and(eq(crmDeals.stageId, stageId), eq(crmDeals.tenantId, tenantId)));
      }

      await tx
        .update(crmCustomFieldDefinitions)
        .set({
          requiredFromStageId: targetStage?.id ?? null,
          updatedAt: now,
        })
        .where(
          and(
            eq(crmCustomFieldDefinitions.tenantId, tenantId),
            eq(crmCustomFieldDefinitions.requiredFromStageId, stageId)
          )
        );

      await tx
        .delete(crmStages)
        .where(and(eq(crmStages.id, stageId), eq(crmStages.tenantId, tenantId)));

      const remainingStages = await tx
        .select({ id: crmStages.id })
        .from(crmStages)
        .where(and(eq(crmStages.pipelineId, existing.pipelineId), eq(crmStages.tenantId, tenantId)))
        .orderBy(asc(crmStages.orderIndex), asc(crmStages.createdAt));

      for (let idx = 0; idx < remainingStages.length; idx++) {
        await tx
          .update(crmStages)
          .set({ orderIndex: idx, updatedAt: now })
          .where(
            and(
              eq(crmStages.id, remainingStages[idx].id),
              eq(crmStages.tenantId, tenantId)
            )
          );
      }
    });

    return {
      success: true,
      migratedDealsCount: totalDeals,
      targetStageId: targetStage?.id ?? null,
      stageName: existing.name,
    };
  }

  /**
   * Reordena as etapas de um funil de forma atômica.
   */
  async reorderStages(
    tenantId: string,
    pipelineId: string,
    stageOrders: Array<{ id: string; orderIndex: number }>
  ): Promise<CrmStage[]> {
    await this.getPipelineById(tenantId, pipelineId);

    await db.transaction(async (tx) => {
      for (const item of stageOrders) {
        await tx
          .update(crmStages)
          .set({ orderIndex: item.orderIndex, updatedAt: new Date() })
          .where(
            and(
              eq(crmStages.id, item.id),
              eq(crmStages.pipelineId, pipelineId),
              eq(crmStages.tenantId, tenantId)
            )
          );
      }
    });

    return await db
      .select()
      .from(crmStages)
      .where(and(eq(crmStages.pipelineId, pipelineId), eq(crmStages.tenantId, tenantId)))
      .orderBy(asc(crmStages.orderIndex), asc(crmStages.createdAt));
  }

  /**
   * Resumo de agregação de negociações por etapa de um funil.
   * Executa agregação exata sem multiplicar joins de contatos/conversas (zero N+1 e zero inflação de contagem).
   * Retorna todas as etapas do funil (inclusive as com 0 negociações).
   */
  async getPipelineStagesSummary(
    tenantId: string,
    pipelineId: string,
    filters: CrmDealFilters = {}
  ): Promise<{
    pipelineId: string;
    stages: Array<{
      stageId: string;
      dealsCount: number;
      knownValueDealsCount: number;
      totalValue: number;
      formattedTotalValue: string;
      overdueSlaCount: number;
      criticalPriorityCount: number;
    }>;
    totalDeals: number;
    totalKnownValueDeals: number;
    totalValue: number;
    formattedTotalValue: string;
  }> {
    const pipeline = await this.getPipelineById(tenantId, pipelineId);
    const allowedStageIds = filters.allowedStageIdsByPipeline?.[pipelineId];
    const stages = Array.isArray(allowedStageIds)
      ? pipeline.stages.filter((s) => allowedStageIds.includes(s.id))
      : pipeline.stages;

    const conditions = buildDealFilterConditions(tenantId, {
      ...filters,
      pipelineId,
    });

    const aggregates = await db
      .select({
        stageId: crmDeals.stageId,
        dealsCount: sql<number>`count(*)::int`,
        knownValueDealsCount: sql<number>`count(${crmDeals.value})::int`,
        totalValue: sql<number>`coalesce(sum(${crmDeals.value}), 0)::float`,
        overdueSlaCount: sql<number>`count(*) filter (where ${crmDeals.status} = 'open' and ${crmDeals.slaDueAt} is not null and ${crmDeals.slaDueAt} < now())::int`,
        criticalPriorityCount: sql<number>`count(*) filter (where ${crmDeals.status} in ('open', 'paused') and ${crmDeals.servicePriority} = 'critica')::int`,
      })
      .from(crmDeals)
      .where(and(...conditions))
      .groupBy(crmDeals.stageId);

    const aggMap = new Map<
      string,
      {
        dealsCount: number;
        knownValueDealsCount: number;
        totalValue: number;
        overdueSlaCount: number;
        criticalPriorityCount: number;
      }
    >();
    for (const row of aggregates) {
      aggMap.set(row.stageId, {
        dealsCount: Number(row.dealsCount) || 0,
        knownValueDealsCount: Number(row.knownValueDealsCount) || 0,
        totalValue: Number(row.totalValue) || 0,
        overdueSlaCount: Number(row.overdueSlaCount) || 0,
        criticalPriorityCount: Number(row.criticalPriorityCount) || 0,
      });
    }

    let globalDealsCount = 0;
    let globalKnownValueCount = 0;
    let globalTotalValue = 0;

    const stagesResult = stages.map((s) => {
      const agg = aggMap.get(s.id) || {
        dealsCount: 0,
        knownValueDealsCount: 0,
        totalValue: 0,
        overdueSlaCount: 0,
        criticalPriorityCount: 0,
      };
      globalDealsCount += agg.dealsCount;
      globalKnownValueCount += agg.knownValueDealsCount;
      globalTotalValue += agg.totalValue;

      const formatted = agg.knownValueDealsCount > 0
        ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(agg.totalValue)
        : "-";

      return {
        stageId: s.id,
        dealsCount: agg.dealsCount,
        knownValueDealsCount: agg.knownValueDealsCount,
        totalValue: agg.totalValue,
        formattedTotalValue: formatted,
        overdueSlaCount: agg.overdueSlaCount,
        criticalPriorityCount: agg.criticalPriorityCount,
      };
    });

    const globalFormatted = globalKnownValueCount > 0
      ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(globalTotalValue)
      : "-";

    return {
      pipelineId,
      stages: stagesResult,
      totalDeals: globalDealsCount,
      totalKnownValueDeals: globalKnownValueCount,
      totalValue: globalTotalValue,
      formattedTotalValue: globalFormatted,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. CLIENTES / CONTAS (Accounts PF e PJ)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Busca contas por documento normalizado, nome ou listagem paginada.
   */
  async getAccounts(
    tenantId: string,
    params: {
      search?: string;
      query?: string;
      document?: string;
      type?: "person" | "company";
      segment?: string;
      includeArchived?: boolean;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<{ accounts: CrmAccount[]; total: number; limit: number; offset: number }> {
    const conditions = [
      eq(crmAccounts.tenantId, tenantId),
    ];

    if (!params.includeArchived) {
      conditions.push(sql`${crmAccounts.archivedAt} IS NULL`);
    }

    if (params.document) {
      const cleanDoc = normalizeDocument(params.document);
      if (cleanDoc) {
        conditions.push(
          sql`regexp_replace(coalesce(${crmAccounts.document}, ''), '[^0-9]', '', 'g') = ${cleanDoc}`,
        );
      }
    }

    if (params.type) {
      conditions.push(eq(crmAccounts.type, params.type));
    }
    if (params.segment) {
      conditions.push(eq(crmAccounts.segment, params.segment));
    }

    const termInput = params.search || params.query;
    if (termInput && termInput.trim()) {
      const cleanTerm = termInput.trim();
      const term = `%${cleanTerm.toLowerCase()}%`;
      const phonePlan = buildPhoneQueryPlan(cleanTerm);
      const numOnly = phonePlan.digits;
      const accPhoneMatch = buildPhoneColumnSearchSql(crmAccounts.phone, phonePlan);
      if (numOnly.length >= 4 && accPhoneMatch) {
        conditions.push(
          sql`(LOWER(${crmAccounts.name}) LIKE ${term} OR LOWER(coalesce(${crmAccounts.tradeName}, '')) LIKE ${term} OR regexp_replace(coalesce(${crmAccounts.document}, ''), '[^0-9]', '', 'g') LIKE ${`%${numOnly}%`} OR LOWER(coalesce(${crmAccounts.phone}, '')) LIKE ${term} OR ${accPhoneMatch} OR LOWER(coalesce(${crmAccounts.email}, '')) LIKE ${term} OR LOWER(coalesce(${crmAccounts.segment}, '')) LIKE ${term})`
        );
      } else {
        conditions.push(
          sql`(LOWER(${crmAccounts.name}) LIKE ${term} OR LOWER(coalesce(${crmAccounts.tradeName}, '')) LIKE ${term} OR LOWER(coalesce(${crmAccounts.document}, '')) LIKE ${term} OR LOWER(coalesce(${crmAccounts.phone}, '')) LIKE ${term} OR LOWER(coalesce(${crmAccounts.email}, '')) LIKE ${term} OR LOWER(coalesce(${crmAccounts.segment}, '')) LIKE ${term})`
        );
      }
    }

    const whereClause = and(...conditions);
    const limit = Math.min(params.limit || 50, 100);
    const offset = params.offset || 0;

    const [countResult] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(crmAccounts)
      .where(whereClause);

    const accounts = await db
      .select()
      .from(crmAccounts)
      .where(whereClause)
      .orderBy(desc(crmAccounts.createdAt), desc(crmAccounts.id))
      .limit(limit)
      .offset(offset);

    const accountIds = accounts.map((a) => a.id);
    const contactsCountMap = new Map<string, number>();
    const dealsCountMap = new Map<string, number>();

    if (accountIds.length > 0) {
      const [contactCounts, dealCounts] = await Promise.all([
        db
          .select({
            accountId: contacts.accountId,
            count: sql<number>`count(*)::int`,
          })
          .from(contacts)
          .where(and(eq(contacts.tenantId, tenantId), inArray(contacts.accountId, accountIds)))
          .groupBy(contacts.accountId),
        db
          .select({
            accountId: crmDeals.accountId,
            count: sql<number>`count(*)::int`,
          })
          .from(crmDeals)
          .where(and(eq(crmDeals.tenantId, tenantId), inArray(crmDeals.accountId, accountIds)))
          .groupBy(crmDeals.accountId),
      ]);

      for (const row of contactCounts) {
        if (row.accountId) contactsCountMap.set(row.accountId, row.count);
      }
      for (const row of dealCounts) {
        if (row.accountId) dealsCountMap.set(row.accountId, row.count);
      }
    }

    const enrichedAccounts = accounts.map((acc) => ({
      ...acc,
      contactsCount: contactsCountMap.get(acc.id) || 0,
      dealsCount: dealsCountMap.get(acc.id) || 0,
    }));

    return {
      accounts: enrichedAccounts,
      total: countResult?.count || 0,
      limit,
      offset,
    };
  }

  /**
   * Alias de conveniência para listagem de contas
   */
  async listAccounts(
    tenantId: string,
    params: {
      search?: string;
      query?: string;
      document?: string;
      type?: "person" | "company";
      segment?: string;
      includeArchived?: boolean;
      limit?: number;
      offset?: number;
    } = {}
  ) {
    return this.getAccounts(tenantId, params);
  }

  /**
   * Cria conta compradora por documento normalizado (PF ou PJ), bloqueando duplicidade.
   */
  async createAccount(
    tenantId: string,
    data: {
      name: string;
      type?: "person" | "company";
      tradeName?: string;
      segment?: string;
      document?: string;
      email?: string;
      phone?: string;
      website?: string;
      address?: Record<string, any>;
      customFields?: Record<string, any>;
      notes?: string;
      rdOrganizationId?: string;
    }
  ): Promise<CrmAccount> {
    const cleanDoc = normalizeDocument(data.document);
    const accountType: "person" | "company" =
      data.type || (cleanDoc.length === 11 ? "person" : "company");

    validateDocument(accountType, cleanDoc);
    const docType = detectDocumentType(cleanDoc);

    // Se já existe uma conta com o mesmo documento válido no tenant, bloqueia e avisa o usuário
    const matches = await db
      .select()
      .from(crmAccounts)
      .where(
        and(
          eq(crmAccounts.tenantId, tenantId),
          sql`regexp_replace(coalesce(${crmAccounts.document}, ''), '[^0-9]', '', 'g') = ${cleanDoc}`
        )
      )
      .limit(2);

    if (matches.length > 1) {
      throw new CrmError("Há empresas duplicadas com este documento. Consolide os cadastros antes de prosseguir.", "DUPLICATE_DOCUMENT", 409);
    }
    if (matches[0]) {
      if (matches[0].archivedAt) {
        throw new CrmError(
          `Este ${accountType === "company" ? "CNPJ" : "CPF"} pertence ao cadastro arquivado "${matches[0].name}". Reative-o antes de prosseguir.`,
          "ARCHIVED_DOCUMENT",
          409,
        );
      }
      throw new CrmError(
        `Já existe ${accountType === "company" ? "uma empresa cadastrada com este CNPJ" : "um cliente cadastrado com este CPF"}: "${matches[0].name}".`,
        "DUPLICATE_DOCUMENT",
        409,
      );
    }
    const accountId = `acc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const segment = data.segment ? await validateCatalogChoice(tenantId, "segment", data.segment) : null;
    const accountFields = validateFieldValues(await listCustomFields(tenantId, "company"), data.customFields, { requireOnCreate: true });

    const [account] = await db
      .insert(crmAccounts)
      .values({
        id: accountId,
        tenantId,
        type: accountType,
        name: data.name.trim(),
        tradeName: data.tradeName?.trim() || null,
        segment: accountType === "company" ? segment : null,
        documentType: docType,
        document: cleanDoc || null,
        email: data.email?.trim() || null,
        phone: data.phone?.trim() || null,
        website: data.website?.trim() || null,
        address: data.address || {},
        customFields: accountFields,
        notes: data.notes?.trim() || null,
        rdOrganizationId: data.rdOrganizationId || null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    this.emitUnifiedActionAudit({
      tenantId,
      operatorId: null,
      action: "create_account",
      entityType: "account",
      entityId: account.id,
      details: { accountId: account.id, accountName: account.name, type: account.type, document: account.document },
    });

    return account;
  }

  private emitUnifiedActionAudit(params: {
    tenantId: string;
    operatorId: string | null;
    action: string;
    entityType: string;
    entityId: string;
    details?: Record<string, unknown>;
  }): void {
    void recordCrmAction({
      tenantId: params.tenantId,
      operatorId: params.operatorId,
      operatorName: params.operatorId ? "Operador" : "Sistema",
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      itemCount: 1,
      details: params.details,
    }).catch(() => {});
  }

  /**
   * Obtém ficha detalhada da conta compradora com contatos vinculados (1:N),
   * negociações associadas, atendimentos relacionados e histórico de transições.
   */
  async getAccountById(
    tenantId: string,
    accountId: string,
    conversationCondition: SQL = sql`true`,
  ): Promise<{
    account: CrmAccount;
    contacts: Array<{
      id: string;
      name: string;
      phone: string | null;
      email: string | null;
      avatar: string | null;
      accountId: string | null;
    }>;
    deals: CrmDeal[];
    conversations: Array<{
      id: string;
      accountId: string;
      conversationId: string;
      contextNote: string | null;
      createdAt: Date;
      operatorName: string | null;
      conversation: {
        id: string;
        channel: string;
        status: string;
        contactName: string | null;
        lastMessageAt: Date | null;
      } | null;
    }>;
    history: Array<{
      id: string;
      contactId: string;
      contactName: string | null;
      accountId: string | null;
      reason: string | null;
      createdAt: Date;
      changedByOperatorId: string | null;
      operatorName: string | null;
    }>;
  }> {
    const [account] = await db
      .select()
      .from(crmAccounts)
      .where(
        and(
          eq(crmAccounts.id, accountId),
          eq(crmAccounts.tenantId, tenantId),
          sql`${crmAccounts.archivedAt} IS NULL`
        )
      )
      .limit(1);

    if (!account) {
      throw new CrmNotFoundError("Cliente/Conta não encontrada.");
    }

    // 1. Contatos vinculados (1:N)
    const linkedContacts = await db
      .select({
        id: contacts.id,
        name: contacts.name,
        phone: contacts.phone,
        email: contacts.email,
        avatar: contacts.avatar,
        accountId: contacts.accountId,
      })
      .from(contacts)
      .where(and(eq(contacts.tenantId, tenantId), eq(contacts.accountId, accountId)));

    // 2. Negociações associadas
    const linkedDeals = await db
      .select()
      .from(crmDeals)
      .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.accountId, accountId)))
      .orderBy(desc(crmDeals.createdAt));

    // 3. Conversas associadas
    const linkedConversationsRaw = await db
      .select({
        link: crmAccountConversations,
        conv: conversations,
        ct: contacts,
        op: operators,
      })
      .from(crmAccountConversations)
      .innerJoin(conversations, and(eq(crmAccountConversations.conversationId, conversations.id), eq(conversations.tenantId, tenantId)))
      .leftJoin(contacts, and(eq(conversations.contactId, contacts.id), eq(contacts.tenantId, tenantId)))
      .leftJoin(operators, and(eq(crmAccountConversations.createdByOperatorId, operators.id), eq(operators.tenantId, tenantId)))
      .where(
        and(
          eq(crmAccountConversations.tenantId, tenantId),
          eq(crmAccountConversations.accountId, accountId),
          conversationCondition
        )
      )
      .orderBy(desc(crmAccountConversations.createdAt));

    const linkedConversations = linkedConversationsRaw.map((r) => ({
      id: r.link.id,
      accountId: r.link.accountId,
      conversationId: r.link.conversationId,
      contextNote: r.link.contextNote,
      createdAt: r.link.createdAt,
      operatorName: r.op?.name || null,
      conversation: r.conv
        ? {
            id: r.conv.id,
            channel: r.ct?.mainChannel || "whatsapp",
            status: r.conv.queueState,
            contactName: r.ct?.name || null,
            lastMessageAt: r.conv.lastMessageTime,
          }
        : null,
    }));

    // 4. Histórico de contatos nesta conta
    const historyRaw = await db
      .select({
        hist: crmContactAccountHistory,
        ct: contacts,
        op: operators,
      })
      .from(crmContactAccountHistory)
      .leftJoin(contacts, eq(crmContactAccountHistory.contactId, contacts.id))
      .leftJoin(operators, eq(crmContactAccountHistory.changedByOperatorId, operators.id))
      .where(
        and(
          eq(crmContactAccountHistory.tenantId, tenantId),
          eq(crmContactAccountHistory.accountId, accountId)
        )
      )
      .orderBy(desc(crmContactAccountHistory.createdAt));

    const history = historyRaw.map((r) => ({
      id: r.hist.id,
      contactId: r.hist.contactId,
      contactName: r.ct?.name || null,
      accountId: r.hist.accountId,
      reason: r.hist.reason,
      createdAt: r.hist.createdAt,
      changedByOperatorId: r.hist.changedByOperatorId,
      operatorName: r.op?.name || null,
    }));

    return {
      account,
      contacts: linkedContacts,
      deals: linkedDeals,
      conversations: linkedConversations,
      history,
    };
  }

  /**
   * Atualiza dados cadastrais da conta compradora com validações de unicidade e documento.
   */
  async updateAccount(
    tenantId: string,
    accountId: string,
    data: {
      name?: string;
      tradeName?: string | null;
      segment?: string | null;
      type?: "person" | "company";
      document?: string | null;
      email?: string | null;
      phone?: string | null;
      website?: string | null;
      address?: Record<string, any>;
      customFields?: Record<string, any>;
      notes?: string | null;
    },
    operatorId: string | null = null,
  ): Promise<CrmAccount> {
    const [current] = await db
      .select()
      .from(crmAccounts)
      .where(
        and(
          eq(crmAccounts.id, accountId),
          eq(crmAccounts.tenantId, tenantId),
          sql`${crmAccounts.archivedAt} IS NULL`
        )
      )
      .limit(1);

    if (!current) {
      throw new CrmNotFoundError("Cliente/Conta não encontrada.");
    }

    const updates: Record<string, any> = {
      updatedAt: new Date(),
    };

    if (data.name !== undefined) {
      if (!data.name.trim()) throw new CrmValidationError("O nome ou razão social é obrigatório.");
      updates.name = data.name.trim();
    }
    if (data.tradeName !== undefined) updates.tradeName = data.tradeName?.trim() || null;
    if (data.segment !== undefined) updates.segment = data.segment ? await validateCatalogChoice(tenantId, "segment", data.segment, current.segment) : null;
    if (data.type !== undefined && data.type !== current.type) {
      throw new CrmValidationError(
        "Não é permitido alterar o tipo de cliente (Pessoa Jurídica ou Pessoa Física) após a criação.",
        "IMMUTABLE_ACCOUNT_TYPE"
      );
    }
    if (data.email !== undefined) updates.email = data.email?.trim() || null;
    if (data.phone !== undefined) updates.phone = data.phone ? normalizeDocument(data.phone) : null;
    if (data.website !== undefined) updates.website = data.website?.trim() || null;
    if (data.address !== undefined) {
      updates.address = {
        ...((current.address as Record<string, any>) || {}),
        ...(data.address || {}),
      };
    }

    let companyFieldDefs: CustomFieldDefinition[] = [];
    if (data.customFields !== undefined) {
      companyFieldDefs = await listCustomFields(tenantId, "company");
      const currentAccountCf =
        current.customFields &&
        typeof current.customFields === "object" &&
        !Array.isArray(current.customFields)
          ? (current.customFields as Record<string, unknown>)
          : {};
      const sanitizedCustomFields = stripUnchangedNonActiveCustomFields(
        companyFieldDefs,
        data.customFields,
        currentAccountCf,
      );
      const patch = validateFieldValues(companyFieldDefs, sanitizedCustomFields);
      if (Object.keys(patch).length > 0) {
        updates.customFields = { ...currentAccountCf, ...patch };
      }
    }
    if (data.notes !== undefined) updates.notes = data.notes?.trim() || null;

    if (data.document !== undefined) {
      const cleanDoc = data.document ? normalizeDocument(data.document) : "";
      const targetType = current.type === "person" ? "person" : "company";
      validateDocument(targetType, cleanDoc);

      // Verifica duplicidade no mesmo tenant
      const [existing] = await db
        .select({ id: crmAccounts.id })
        .from(crmAccounts)
        .where(
          and(
            eq(crmAccounts.tenantId, tenantId),
            sql`regexp_replace(coalesce(${crmAccounts.document}, ''), '[^0-9]', '', 'g') = ${cleanDoc}`,
            sql`${crmAccounts.id} != ${accountId}`
          )
        )
        .limit(1);

      if (existing) {
        throw new CrmValidationError(
          "Já existe outra conta cadastrada com este documento neste tenant.",
          "DUPLICATE_DOCUMENT"
        );
      }

      updates.document = cleanDoc;
      updates.documentType = detectDocumentType(cleanDoc);
    }

    const [updated] = await db
      .update(crmAccounts)
      .set(updates)
      .where(and(eq(crmAccounts.id, accountId), eq(crmAccounts.tenantId, tenantId)))
      .returning();

    const changes: Array<{ fieldLabel: string; fromValue: string | null; toValue: string | null }> = [];
    const pushIfChanged = (label: string, fromVal: unknown, toVal: unknown) => {
      const f = typeof fromVal === "string" && fromVal.trim() ? fromVal.trim() : null;
      const t = typeof toVal === "string" && toVal.trim() ? toVal.trim() : null;
      if (f !== t) changes.push({ fieldLabel: label, fromValue: f, toValue: t });
    };

    if (updates.name !== undefined) pushIfChanged("Nome", current.name, updated.name);
    if (updates.tradeName !== undefined) pushIfChanged("Nome Fantasia", current.tradeName, updated.tradeName);
    if (updates.segment !== undefined) pushIfChanged("Segmento", current.segment, updated.segment);
    if (updates.document !== undefined) pushIfChanged("CPF/CNPJ", current.document, updated.document);
    if (updates.email !== undefined) pushIfChanged("E-mail", current.email, updated.email);
    if (updates.phone !== undefined) pushIfChanged("Telefone", current.phone, updated.phone);
    if (updates.website !== undefined) pushIfChanged("Website", current.website, updated.website);
    if (updates.notes !== undefined) pushIfChanged("Observações", current.notes, updated.notes);

    if (updates.address !== undefined) {
      const prevAddr = (current.address as Record<string, any>) || {};
      const nextAddr = (updated.address as Record<string, any>) || {};
      const addrFields: Array<[string, string]> = [
        ["street", "Logradouro"],
        ["number", "Número"],
        ["complement", "Complemento"],
        ["neighborhood", "Bairro"],
        ["city", "Cidade"],
        ["state", "UF"],
        ["zipCode", "CEP"],
        ["situacaoCadastral", "Situação Cadastral"],
        ["dataAbertura", "Data de Abertura"],
        ["capitalSocial", "Capital Social"],
        ["naturezaJuridica", "Natureza Jurídica"],
        ["porte", "Porte"],
        ["atividadePrincipal", "Atividade Principal (CNAE)"],
        ["qsa", "Quadro de Sócios (QSA)"],
      ];
      for (const [key, label] of addrFields) {
        pushIfChanged(label, prevAddr[key], nextAddr[key]);
      }
    }

    if (updates.customFields !== undefined) {
      const cfDiffs = diffCustomFieldValues(
        companyFieldDefs,
        current.customFields as Record<string, unknown>,
        updated.customFields as Record<string, unknown>,
      );
      for (const d of cfDiffs) {
        changes.push({
          fieldLabel: d.fieldName,
          fromValue: d.fromLabel,
          toValue: d.toLabel,
        });
      }
    }

    if (changes.length > 0) {
      const linkedDeals = await db
        .select({ id: crmDeals.id })
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.accountId, accountId)));

      for (const d of linkedDeals) {
        await this.logDealEvent(tenantId, d.id, "account_updated", operatorId, {
          accountId,
          accountName: updated.name,
          changes,
        });
      }
    }

    if (changes.length > 0) {
      this.emitUnifiedActionAudit({
        tenantId,
        operatorId,
        action: "update_account",
        entityType: "account",
        entityId: accountId,
        details: { accountId, accountName: updated.name, changes },
      });
    }

    return updated;
  }

  /**
   * Arquivamento suave (soft-delete) de conta compradora.
   */
  async archiveAccount(
    tenantId: string,
    accountId: string,
    operatorId: string | null = null,
  ): Promise<{ success: boolean; id: string }> {
    const [current] = await db
      .select({ id: crmAccounts.id, name: crmAccounts.name })
      .from(crmAccounts)
      .where(
        and(
          eq(crmAccounts.id, accountId),
          eq(crmAccounts.tenantId, tenantId),
          sql`${crmAccounts.archivedAt} IS NULL`
        )
      )
      .limit(1);

    if (!current) {
      throw new CrmNotFoundError("Cliente/Conta não encontrada.");
    }

    await db
      .update(crmAccounts)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(crmAccounts.id, accountId), eq(crmAccounts.tenantId, tenantId)));

    const linkedDeals = await db
      .select({ id: crmDeals.id })
      .from(crmDeals)
      .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.accountId, accountId)));

    for (const d of linkedDeals) {
      await this.logDealEvent(tenantId, d.id, "account_archived", operatorId, {
        accountId,
        accountName: current.name,
      });
    }

    return { success: true, id: accountId };
  }

  /**
   * Altera a conta compradora principal de um contato, registrando histórico formal
   * em crm_contact_account_history sem reescrever dados de negócios históricos.
   */
  async updateContactAccount(
    tenantId: string,
    contactId: string,
    newAccountId: string | null,
    reason?: string,
    operatorId?: string,
    transaction?: DealTransaction,
  ): Promise<{ contactId: string; accountId: string | null }> {
    const run = async (tx: DealTransaction) => {
      const [contact] = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)))
        .limit(1);

      if (!contact) {
        throw new CrmNotFoundError("Contato não encontrado.");
      }

      if (newAccountId) {
        const [acc] = await tx
          .select({ id: crmAccounts.id })
          .from(crmAccounts)
          .where(
            and(
              eq(crmAccounts.id, newAccountId),
              eq(crmAccounts.tenantId, tenantId),
              sql`${crmAccounts.archivedAt} IS NULL`
            )
          )
          .limit(1);

        if (!acc) {
          throw new CrmCrossTenantError(`Conta de destino (${newAccountId}) não pertence ao tenant ${tenantId}.`);
        }
      }

      // Se a conta mudou, grava no histórico
      if (contact.accountId !== newAccountId) {
        await tx.insert(crmContactAccountHistory).values({
          id: `cah-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          tenantId,
          contactId,
          accountId: newAccountId || null,
          reason: reason?.trim() || null,
          changedByOperatorId: operatorId || null,
          createdAt: new Date(),
        });

        await tx
          .update(contacts)
          .set({ accountId: newAccountId })
          .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));

        if (newAccountId) {
          const [targetAccount] = await tx
            .select({
              id: crmAccounts.id,
              name: crmAccounts.name,
              tradeName: crmAccounts.tradeName,
              document: crmAccounts.document,
            })
            .from(crmAccounts)
            .where(and(eq(crmAccounts.tenantId, tenantId), eq(crmAccounts.id, newAccountId)))
            .limit(1);

          const accountContactsCountRows = await tx
            .select({ id: contacts.id })
            .from(contacts)
            .where(and(eq(contacts.tenantId, tenantId), eq(contacts.accountId, newAccountId)));

          if (
            targetAccount &&
            isAccountEligibleForCrossContactPropagation({
              name: targetAccount.name,
              tradeName: targetAccount.tradeName,
              document: targetAccount.document,
              contactCount: accountContactsCountRows.length,
            })
          ) {
            const accountDeals = await tx
              .select({ id: crmDeals.id })
              .from(crmDeals)
              .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.accountId, newAccountId)));
            for (const accDeal of accountDeals) {
              await linkContactToDeal(tx, tenantId, contactId, accDeal.id, operatorId ?? null);
            }
          }
        }
      }

      return { contactId, accountId: newAccountId };
    };
    return transaction ? run(transaction) : db.transaction(run);
  }

  /**
   * Consulta histórico de transições de empresa de um contato.
   */
  async getContactAccountHistory(
    tenantId: string,
    contactId: string
  ): Promise<
    Array<{
      id: string;
      contactId: string;
      accountId: string | null;
      accountName: string | null;
      reason: string | null;
      changedByOperatorId: string | null;
      operatorName: string | null;
      createdAt: Date;
    }>
  > {
    const [contact] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)))
      .limit(1);

    if (!contact) {
      throw new CrmNotFoundError("Contato não encontrado.");
    }

    const historyRaw = await db
      .select({
        hist: crmContactAccountHistory,
        acc: crmAccounts,
        op: operators,
      })
      .from(crmContactAccountHistory)
      .leftJoin(crmAccounts, eq(crmContactAccountHistory.accountId, crmAccounts.id))
      .leftJoin(operators, eq(crmContactAccountHistory.changedByOperatorId, operators.id))
      .where(
        and(
          eq(crmContactAccountHistory.tenantId, tenantId),
          eq(crmContactAccountHistory.contactId, contactId)
        )
      )
      .orderBy(desc(crmContactAccountHistory.createdAt));

    return historyRaw.map((r) => ({
      id: r.hist.id,
      contactId: r.hist.contactId,
      accountId: r.hist.accountId,
      accountName: r.acc?.name || null,
      reason: r.hist.reason,
      changedByOperatorId: r.hist.changedByOperatorId,
      operatorName: r.op?.name || null,
      createdAt: r.hist.createdAt,
    }));
  }

  /**
   * Consulta participantes vinculados a uma negociação.
   */
  async getDealContacts(
    tenantId: string,
    dealId: string
  ): Promise<
    Array<{
      id: string;
      dealId: string;
      contactId: string;
      role: string;
      isPrimary: boolean;
      createdAt: Date;
      contact: {
        id: string;
        name: string;
        phone: string | null;
        phones?: ContactPhoneItem[];
        email: string | null;
        avatar: string | null;
      };
    }>
  > {
    const [deal] = await db
      .select({ id: crmDeals.id })
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!deal) {
      throw new CrmNotFoundError("Negociação não encontrada.");
    }

    const raw = await db
      .select({
        dealContact: crmDealContacts,
        contact: contacts,
      })
      .from(crmDealContacts)
      .innerJoin(contacts, and(eq(crmDealContacts.contactId, contacts.id), eq(contacts.tenantId, tenantId)))
      .where(
        and(
          eq(crmDealContacts.tenantId, tenantId),
          eq(contacts.tenantId, tenantId),
          eq(crmDealContacts.dealId, dealId)
        )
      )
      .orderBy(desc(crmDealContacts.isPrimary), asc(crmDealContacts.createdAt));

    const phonesMap = await getContactPhonesMap(
      db,
      tenantId,
      raw.map((r) => r.contact.id),
      raw.map((r) => r.contact),
    );

    return raw.map((r) => ({
      ...r.dealContact,
      contact: {
        id: r.contact.id,
        name: r.contact.name,
        phone: r.contact.phone,
        phones: phonesMap.get(r.contact.id) || [],
        email: r.contact.email,
        avatar: r.contact.avatar,
      },
    }));
  }

  /**
   * Adiciona participante a uma negociação com papel e definição de contato principal.
   */
  async addDealContact(
    tenantId: string,
    dealId: string,
    contactId: string,
    role: string = "buyer",
    isPrimary: boolean = false,
    operatorId: string | null = null,
  ) {
    return await db.transaction(async (tx) => {
      const [deal] = await tx
        .select({ id: crmDeals.id })
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .limit(1);

      if (!deal) {
        throw new CrmNotFoundError("Negociação não encontrada.");
      }

      let [contact] = await tx
        .select({ id: contacts.id, name: contacts.name, phone: contacts.phone })
        .from(contacts)
        .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)))
        .limit(1);

      if (!contact) {
        const digits = contactId.replace(/\D/g, "");
        if (digits.length >= 8) {
          [contact] = await tx
            .select({ id: contacts.id, name: contacts.name, phone: contacts.phone })
            .from(contacts)
            .where(
              and(
                eq(contacts.tenantId, tenantId),
                sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${digits}`
              )
            )
            .limit(1);
        }
      }

      if (!contact) {
        [contact] = await tx
          .select({ id: contacts.id, name: contacts.name, phone: contacts.phone })
          .from(contacts)
          .where(
            and(
              eq(contacts.tenantId, tenantId),
              or(
                ilike(contacts.email, contactId.trim()),
                ilike(contacts.name, contactId.trim())
              )
            )
          )
          .limit(1);
      }

      if (!contact) {
        throw new CrmCrossTenantError(`Contato (${contactId}) não pertence ao tenant ${tenantId}.`);
      }

      const finalContactId = contact.id;
      await lockContactDeals(tx, tenantId, finalContactId);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${"deal-participants:" + dealId}))`);

      // Verifica participantes existentes
      const existing = await tx
        .select()
        .from(crmDealContacts)
        .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, dealId)));

      const isFirst = existing.length === 0;
      const already = existing.find((p) => p.contactId === finalContactId);
      const prevPrimary = existing.find((p) => p.isPrimary);
      const shouldBePrimary = isPrimary || isFirst;

      if (shouldBePrimary) {
        await tx
          .update(crmDealContacts)
          .set({ isPrimary: false })
          .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, dealId)));
      }

      if (already) {
        await tx
          .update(crmDealContacts)
          .set({ role, isPrimary: shouldBePrimary || Boolean(already.isPrimary) })
          .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.id, already.id)));

        if (already.role !== role) {
          await this.logDealEvent(
            tenantId,
            dealId,
            "participant_role_changed",
            operatorId,
            {
              contactId: finalContactId,
              contactName: contact.name,
              fromRole: already.role,
              toRole: role,
            },
            tx,
          );
        }
      } else {
        await tx.insert(crmDealContacts).values({
          id: `dc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          tenantId,
          dealId,
          contactId: finalContactId,
          role,
          isPrimary: shouldBePrimary,
          createdAt: new Date(),
        });

        await this.logDealEvent(
          tenantId,
          dealId,
          "participant_added",
          operatorId,
          {
            contactId: finalContactId,
            contactName: contact.name,
            contactPhone: contact.phone,
            role,
            isPrimary: shouldBePrimary,
          },
          tx,
        );
      }

      // Sincroniza automaticamente as conversas deste contato com a negociação (crm_conversation_deals)
      const contactConvs = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(and(eq(conversations.tenantId, tenantId), eq(conversations.contactId, finalContactId)));

      for (const conv of contactConvs) {
        const [existingConvDeal] = await tx
          .select()
          .from(crmConversationDeals)
          .where(
            and(
              eq(crmConversationDeals.tenantId, tenantId),
              eq(crmConversationDeals.conversationId, conv.id),
              eq(crmConversationDeals.dealId, dealId)
            )
          )
          .limit(1);

        if (existingConvDeal) {
          if (!existingConvDeal.isActive) {
            await tx
              .update(crmConversationDeals)
              .set({
                isActive: true,
                unlinkedAt: null,
                unlinkedByOperatorId: operatorId,
              })
              .where(and(eq(crmConversationDeals.id, existingConvDeal.id), eq(crmConversationDeals.tenantId, tenantId)));
          }
        } else {
          await tx.insert(crmConversationDeals).values({
            id: `cd-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            tenantId,
            conversationId: conv.id,
            dealId,
            origin: "crm",
            createdByOperatorId: operatorId,
            isActive: true,
            createdAt: new Date(),
          });
        }
      }

      // Consulta lista atualizada de participantes
      const updatedRaw = await tx
        .select({
          dealContact: crmDealContacts,
          contact: contacts,
        })
        .from(crmDealContacts)
        .innerJoin(contacts, and(eq(crmDealContacts.contactId, contacts.id), eq(contacts.tenantId, tenantId)))
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(contacts.tenantId, tenantId),
            eq(crmDealContacts.dealId, dealId)
          )
        )
        .orderBy(desc(crmDealContacts.isPrimary), asc(crmDealContacts.createdAt));

      if (shouldBePrimary && prevPrimary && prevPrimary.contactId !== finalContactId) {
        const prevPrimaryContact = updatedRaw.find((r) => r.contact.id === prevPrimary.contactId)?.contact;
        await this.logDealEvent(
          tenantId,
          dealId,
          "primary_contact_changed",
          operatorId,
          {
            fromContactId: prevPrimary.contactId,
            fromContactName: prevPrimaryContact?.name || null,
            toContactId: finalContactId,
            toContactName: contact.name,
          },
          tx,
        );
      }

      const phonesMap = await getContactPhonesMap(
        tx,
        tenantId,
        updatedRaw.map((r) => r.contact.id),
        updatedRaw.map((r) => r.contact),
      );

      return updatedRaw.map((r) => ({
        ...r.dealContact,
        contact: {
          id: r.contact.id,
          name: r.contact.name,
          phone: r.contact.phone,
          phones: phonesMap.get(r.contact.id) || [],
          email: r.contact.email,
          avatar: r.contact.avatar,
        },
      }));
    });
  }

  /**
   * Remove participante de uma negociação. Se o participante removido for o primário,
   * elege o primeiro participante restante como primário.
   */
  async removeDealContact(
    tenantId: string,
    dealId: string,
    contactId: string,
    operatorId: string | null = null,
  ) {
    return await db.transaction(async (tx) => {
      const [deal] = await tx
        .select({ id: crmDeals.id, accountId: crmDeals.accountId })
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .for("update")
        .limit(1);

      if (!deal) {
        throw new CrmNotFoundError("Negociação não encontrada.");
      }

      const [existing] = await tx
        .select()
        .from(crmDealContacts)
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(crmDealContacts.dealId, dealId),
            eq(crmDealContacts.contactId, contactId)
          )
        )
        .limit(1);

      if (!existing) {
        return await this.getDealContacts(tenantId, dealId);
      }

      const [otherParticipant] = await tx
        .select({ id: crmDealContacts.id })
        .from(crmDealContacts)
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(crmDealContacts.dealId, dealId),
            ne(crmDealContacts.id, existing.id)
          )
        )
        .limit(1);

      if (!otherParticipant) {
        throw new CrmDealContactRequiredError(DEAL_LAST_CONTACT_REMOVAL_MESSAGE);
      }

      const [removedContact] = await tx
        .select({
          name: contacts.name,
          phone: contacts.phone,
        })
        .from(contacts)
        .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)))
        .limit(1);

      await lockContactDeals(tx, tenantId, contactId);
      await tx.delete(crmDealContacts).where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.id, existing.id)));

      const clearedUnconfirmedAccountId = await clearUnconfirmedContactAccountIfOrphaned(
        tx,
        tenantId,
        contactId,
        deal.accountId,
        operatorId,
      );

      await this.logDealEvent(
        tenantId,
        dealId,
        "participant_removed",
        operatorId,
        {
          contactId,
          contactName: removedContact?.name || null,
          contactPhone: removedContact?.phone || null,
          role: existing.role,
          wasPrimary: existing.isPrimary,
          ...(clearedUnconfirmedAccountId ? { clearedUnconfirmedAccountId } : {}),
        },
        tx,
      );

      // Desativa o vínculo das conversas deste contato com esta negociação
      const contactConvs = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(and(eq(conversations.tenantId, tenantId), eq(conversations.contactId, contactId)));

      if (contactConvs.length > 0) {
        await tx
          .update(crmConversationDeals)
          .set({
            isActive: false,
            unlinkedAt: new Date(),
            unlinkedByOperatorId: operatorId,
          })
          .where(
            and(
              eq(crmConversationDeals.tenantId, tenantId),
              eq(crmConversationDeals.dealId, dealId),
              inArray(crmConversationDeals.conversationId, contactConvs.map((c) => c.id)),
              eq(crmConversationDeals.isActive, true)
            )
          );
      }

      let promotedContactId: string | null = null;
      if (existing.isPrimary) {
        const [next] = await tx
          .select()
          .from(crmDealContacts)
          .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, dealId)))
          .orderBy(asc(crmDealContacts.createdAt))
          .limit(1);

        if (next) {
          await tx
            .update(crmDealContacts)
            .set({ isPrimary: true })
            .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.id, next.id)));
          promotedContactId = next.contactId;
        }
      }

      const updatedRaw = await tx
        .select({
          dealContact: crmDealContacts,
          contact: contacts,
        })
        .from(crmDealContacts)
        .innerJoin(contacts, and(eq(crmDealContacts.contactId, contacts.id), eq(contacts.tenantId, tenantId)))
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(contacts.tenantId, tenantId),
            eq(crmDealContacts.dealId, dealId)
          )
        )
        .orderBy(desc(crmDealContacts.isPrimary), asc(crmDealContacts.createdAt));

      if (promotedContactId) {
        const promotedContact = updatedRaw.find((r) => r.contact.id === promotedContactId)?.contact;
        await this.logDealEvent(
          tenantId,
          dealId,
          "primary_contact_changed",
          operatorId,
          {
            fromContactId: contactId,
            fromContactName: removedContact?.name || null,
            toContactId: promotedContactId,
            toContactName: promotedContact?.name || null,
          },
          tx,
        );
      }

      const phonesMap = await getContactPhonesMap(
        tx,
        tenantId,
        updatedRaw.map((r) => r.contact.id),
        updatedRaw.map((r) => r.contact),
      );

      return updatedRaw.map((r) => ({
        ...r.dealContact,
        contact: {
          id: r.contact.id,
          name: r.contact.name,
          phone: r.contact.phone,
          phones: phonesMap.get(r.contact.id) || [],
          email: r.contact.email,
          avatar: r.contact.avatar,
        },
      }));
    });
  }

  /**
   * Define o contato principal de uma negociação.
   */
  async setPrimaryDealContact(
    tenantId: string,
    dealId: string,
    contactId: string,
    operatorId: string | null = null,
  ) {
    return await db.transaction(async (tx) => {
      const [deal] = await tx
        .select({ id: crmDeals.id })
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .limit(1);

      if (!deal) {
        throw new CrmNotFoundError("Negociação não encontrada.");
      }

      const [target] = await tx
        .select()
        .from(crmDealContacts)
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(crmDealContacts.dealId, dealId),
            eq(crmDealContacts.contactId, contactId)
          )
        )
        .limit(1);

      if (!target) {
        throw new CrmNotFoundError("Contato participante não encontrado nesta negociação.");
      }

      const [prevPrimary] = await tx
        .select()
        .from(crmDealContacts)
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(crmDealContacts.dealId, dealId),
            eq(crmDealContacts.isPrimary, true)
          )
        )
        .limit(1);

      await tx
        .update(crmDealContacts)
        .set({ isPrimary: false })
        .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, dealId)));

      await tx
        .update(crmDealContacts)
        .set({ isPrimary: true })
        .where(eq(crmDealContacts.id, target.id));

      const updatedRaw = await tx
        .select({
          dealContact: crmDealContacts,
          contact: contacts,
        })
        .from(crmDealContacts)
        .innerJoin(contacts, and(eq(crmDealContacts.contactId, contacts.id), eq(contacts.tenantId, tenantId)))
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(contacts.tenantId, tenantId),
            eq(crmDealContacts.dealId, dealId)
          )
        )
        .orderBy(desc(crmDealContacts.isPrimary), asc(crmDealContacts.createdAt));

      if (!prevPrimary || prevPrimary.contactId !== contactId) {
        const fromContact = prevPrimary
          ? updatedRaw.find((r) => r.contact.id === prevPrimary.contactId)?.contact
          : null;
        const toContact = updatedRaw.find((r) => r.contact.id === contactId)?.contact;
        await this.logDealEvent(
          tenantId,
          dealId,
          "primary_contact_changed",
          operatorId,
          {
            fromContactId: prevPrimary?.contactId || null,
            fromContactName: fromContact?.name || null,
            toContactId: contactId,
            toContactName: toContact?.name || null,
          },
          tx,
        );
      }

      const phonesMap = await getContactPhonesMap(
        tx,
        tenantId,
        updatedRaw.map((r) => r.contact.id),
        updatedRaw.map((r) => r.contact),
      );

      return updatedRaw.map((r) => ({
        ...r.dealContact,
        contact: {
          id: r.contact.id,
          name: r.contact.name,
          phone: r.contact.phone,
          phones: phonesMap.get(r.contact.id) || [],
          email: r.contact.email,
          avatar: r.contact.avatar,
        },
      }));
    });
  }

  /**
   * Vincula explicitamente uma conversa a uma conta compradora com autoria e nota de contexto.
   */
  async linkAccountConversation(
    tenantId: string,
    accountId: string,
    conversationId: string,
    operatorId?: string,
    contextNote?: string
  ) {
    const [acc] = await db
      .select({ id: crmAccounts.id })
      .from(crmAccounts)
      .where(
        and(
          eq(crmAccounts.id, accountId),
          eq(crmAccounts.tenantId, tenantId),
          sql`${crmAccounts.archivedAt} IS NULL`
        )
      )
      .limit(1);

    if (!acc) {
      throw new CrmNotFoundError("Conta compradora não encontrada.");
    }

    const [conv] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
      .limit(1);

    if (!conv) {
      throw new CrmCrossTenantError(`Conversa (${conversationId}) não pertence ao tenant ${tenantId}.`);
    }

    // Verifica se já existe vínculo
    const [existing] = await db
      .select()
      .from(crmAccountConversations)
      .where(
        and(
          eq(crmAccountConversations.tenantId, tenantId),
          eq(crmAccountConversations.accountId, accountId),
          eq(crmAccountConversations.conversationId, conversationId)
        )
      )
      .limit(1);

    if (existing) {
      if (contextNote !== undefined && contextNote !== existing.contextNote) {
        await db
          .update(crmAccountConversations)
          .set({ contextNote: contextNote?.trim() || null })
          .where(eq(crmAccountConversations.id, existing.id));
      }
      return existing;
    }

    const [created] = await db
      .insert(crmAccountConversations)
      .values({
        id: `ac-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        accountId,
        conversationId,
        contextNote: contextNote?.trim() || null,
        createdByOperatorId: operatorId || null,
        createdAt: new Date(),
      })
      .returning();

    return created;
  }

  /**
   * Desvincula uma conversa de uma conta compradora.
   */
  async unlinkAccountConversation(
    tenantId: string,
    accountId: string,
    conversationId: string
  ) {
    const [acc] = await db
      .select({ id: crmAccounts.id })
      .from(crmAccounts)
      .where(and(eq(crmAccounts.id, accountId), eq(crmAccounts.tenantId, tenantId)))
      .limit(1);

    if (!acc) {
      throw new CrmNotFoundError("Conta compradora não encontrada.");
    }

    await db
      .delete(crmAccountConversations)
      .where(
        and(
          eq(crmAccountConversations.tenantId, tenantId),
          eq(crmAccountConversations.accountId, accountId),
          eq(crmAccountConversations.conversationId, conversationId)
        )
      );

    return { success: true };
  }

  /**
   * Lista conversas vinculadas a uma conta compradora.
   */
  async getAccountConversations(
    tenantId: string,
    accountId: string,
    authorizationCondition: SQL,
  ) {
    const [acc] = await db
      .select({ id: crmAccounts.id })
      .from(crmAccounts)
      .where(and(eq(crmAccounts.id, accountId), eq(crmAccounts.tenantId, tenantId)))
      .limit(1);

    if (!acc) {
      throw new CrmNotFoundError("Conta compradora não encontrada.");
    }

    const raw = await db
      .select({
        link: crmAccountConversations,
        conv: conversations,
        ct: contacts,
        op: operators,
      })
      .from(crmAccountConversations)
      .innerJoin(conversations, and(eq(crmAccountConversations.conversationId, conversations.id), eq(conversations.tenantId, tenantId)))
      .leftJoin(contacts, and(eq(conversations.contactId, contacts.id), eq(contacts.tenantId, tenantId)))
      .leftJoin(operators, and(eq(crmAccountConversations.createdByOperatorId, operators.id), eq(operators.tenantId, tenantId)))
      .where(
        and(
          eq(crmAccountConversations.tenantId, tenantId),
          authorizationCondition,
          eq(crmAccountConversations.accountId, accountId)
        )
      )
      .orderBy(desc(crmAccountConversations.createdAt));

    return raw.map((r) => ({
      id: r.link.id,
      accountId: r.link.accountId,
      conversationId: r.link.conversationId,
      contextNote: r.link.contextNote,
      createdAt: r.link.createdAt,
      operatorName: r.op?.name || null,
      conversation: {
        id: r.conv.id,
        channel: r.ct?.mainChannel || "whatsapp",
        status: r.conv.queueState,
        contactName: r.ct?.name || null,
        lastMessageAt: r.conv.lastMessageTime,
      },
    }));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. NEGOCIAÇÕES / CARDS (Deals)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Lista negociações paginadas com filtros comerciais completos, ordenação dinâmica e sem joins multiplicativos.
   */
  async getDeals(
    tenantId: string,
    params: CrmDealFilters & {
      limit?: number;
      offset?: number;
      includeTotal?: boolean;
      previewOnly?: boolean;
      sortBy?:
        | "name_asc"
        | "name_desc"
        | "created_asc"
        | "created_desc"
        | "next_task_asc"
        | "close_date_asc"
        | "close_date_desc"
        | "rating_desc"
        | "rating_asc"
        | "contact_recent"
        | "contact_old"
        | "updated_desc"
        | string;
    } = {}
  ): Promise<{
    deals: Array<
      CrmDeal & {
        account: CrmAccount | null;
        contactsCount: number;
        conversationsCount: number;
        primaryConversationId?: string | null;
        primaryContactId?: string | null;
      }
    >;
    total: number;
  }> {
    const conditions = buildDealFilterConditions(tenantId, params);
    const whereClause = and(...conditions);
    const limit = params.limit ? Math.min(params.limit, 100000) : 50;
    const offset = params.offset || 0;

    // O Kanban já recebe a contagem exata no resumo por etapa. Evita uma
    // segunda varredura completa quando o chamador não precisa do total.
    const [countResult] = params.includeTotal === false
      ? [{ count: 0 }]
      : await db
          .select({ count: sql<number>`count(*)::int` })
          .from(crmDeals)
          .where(whereClause);

    let orderClause: any[];
    switch (params.sortBy) {
      case "name_asc":
        orderClause = [asc(crmDeals.title)];
        break;
      case "name_desc":
        orderClause = [desc(crmDeals.title)];
        break;
      case "created_asc":
        orderClause = [asc(crmDeals.createdAt)];
        break;
      case "created_desc":
        orderClause = [desc(crmDeals.createdAt)];
        break;
      case "next_task_asc":
        orderClause = [
          sql`(
            SELECT MIN(act.due_date)
            FROM crm_deal_activities act
            WHERE act.deal_id = ${crmDeals.id}
              AND act.tenant_id = ${tenantId}
              AND act.status = 'pending'
              AND act.type != 'note'
          ) ASC NULLS LAST`,
          desc(crmDeals.createdAt),
        ];
        break;
      case "close_date_asc":
        orderClause = [sql`${crmDeals.expectedCloseDate} ASC NULLS LAST`, desc(crmDeals.createdAt)];
        break;
      case "close_date_desc":
        orderClause = [sql`${crmDeals.expectedCloseDate} DESC NULLS LAST`, desc(crmDeals.createdAt)];
        break;
      case "rating_desc":
        orderClause = [sql`${crmDeals.rating} DESC NULLS LAST`, desc(crmDeals.createdAt)];
        break;
      case "rating_asc":
        orderClause = [sql`${crmDeals.rating} ASC NULLS LAST`, desc(crmDeals.createdAt)];
        break;
      case "contact_recent":
      case "updated_desc":
        orderClause = [
          desc(crmDeals.lastActivityAt),
          desc(crmDeals.createdAt),
          desc(crmDeals.id),
        ];
        break;
      case "contact_old":
      case "updated_asc":
        orderClause = [
          asc(crmDeals.lastActivityAt),
          asc(crmDeals.createdAt),
          asc(crmDeals.id),
        ];
        break;
      default:
        orderClause = [desc(crmDeals.updatedAt), desc(crmDeals.createdAt)];
        break;
    }

    let rawDeals: any[];
    const dealPreviewFields = params.previewOnly
      ? {
          id: crmDeals.id,
          tenantId: crmDeals.tenantId,
          title: crmDeals.title,
          accountId: crmDeals.accountId,
          pipelineId: crmDeals.pipelineId,
          stageId: crmDeals.stageId,
          status: crmDeals.status,
          value: crmDeals.value,
          currency: crmDeals.currency,
          expectedCloseDate: crmDeals.expectedCloseDate,
          operatorId: crmDeals.operatorId,
          source: crmDeals.source,
          campaign: crmDeals.campaign,
          rating: crmDeals.rating,
          version: crmDeals.version,
          aiPriorityScore: crmDeals.aiPriorityScore,
          aiPriorityLevel: crmDeals.aiPriorityLevel,
          lastActivityAt: crmDeals.lastActivityAt,
          closedAt: crmDeals.closedAt,
          createdAt: crmDeals.createdAt,
          updatedAt: crmDeals.updatedAt,
        }
      : undefined;

    if (params.perStageLimit && !params.stageId) {
      const perStageLimit = Math.min(Math.max(params.perStageLimit, 1), 100);
      const rankedIdsSubquery = db
        .select({
          id: crmDeals.id,
          rn: sql<number>`ROW_NUMBER() OVER (PARTITION BY ${crmDeals.stageId} ORDER BY ${sql.join(orderClause, sql`, `)})`.as("rn"),
        })
        .from(crmDeals)
        .where(whereClause)
        .as("sub_ranked");

      const topIds = await db
        .select({ id: rankedIdsSubquery.id })
        .from(rankedIdsSubquery)
        .where(sql`sub_ranked.rn <= ${perStageLimit}`);

      if (topIds.length === 0) {
        return { deals: [], total: countResult?.count || 0 };
      }

      const idList = topIds.map((t) => t.id);
      rawDeals = dealPreviewFields
        ? await db
            .select(dealPreviewFields)
            .from(crmDeals)
            .where(and(eq(crmDeals.tenantId, tenantId), inArray(crmDeals.id, idList)))
            .orderBy(...orderClause)
        : await db
            .select()
            .from(crmDeals)
            .where(and(eq(crmDeals.tenantId, tenantId), inArray(crmDeals.id, idList)))
            .orderBy(...orderClause);
    } else {
      rawDeals = dealPreviewFields
        ? await db
            .select(dealPreviewFields)
            .from(crmDeals)
            .where(whereClause)
            .orderBy(...orderClause)
            .limit(limit)
            .offset(offset)
        : await db
            .select()
            .from(crmDeals)
            .where(whereClause)
            .orderBy(...orderClause)
            .limit(limit)
            .offset(offset);
    }

    if (rawDeals.length === 0) {
      return { deals: [], total: countResult?.count || 0 };
    }

    const dealIds = rawDeals.map((d) => d.id);
    const accountIds = Array.from(new Set(rawDeals.map((d) => d.accountId).filter(Boolean))) as string[];

    const accountPreviewFields = params.previewOnly
      ? {
          id: crmAccounts.id,
          tenantId: crmAccounts.tenantId,
          name: crmAccounts.name,
          tradeName: crmAccounts.tradeName,
          type: crmAccounts.type,
          document: crmAccounts.document,
          documentType: crmAccounts.documentType,
          email: crmAccounts.email,
          phone: crmAccounts.phone,
          createdAt: crmAccounts.createdAt,
          updatedAt: crmAccounts.updatedAt,
        }
      : undefined;

    // As quatro consultas de enriquecimento usam os mesmos IDs, sem depender
    // umas das outras. Executá-las juntas evita quatro viagens sequenciais ao DB.
    const taskAssignedOp = alias(operators, "task_assigned_op");
    const [accList, convCounts, contactCounts, pendingActivities] = await Promise.all([
      accountIds.length > 0
        ? (accountPreviewFields
            ? db.select(accountPreviewFields).from(crmAccounts).where(and(
                eq(crmAccounts.tenantId, tenantId), inArray(crmAccounts.id, accountIds),
              ))
            : db.select().from(crmAccounts).where(and(
                eq(crmAccounts.tenantId, tenantId), inArray(crmAccounts.id, accountIds),
              )))
        : Promise.resolve([] as any[]),
      db.select({
        dealId: crmConversationDeals.dealId,
        count: sql<number>`count(distinct ${crmConversationDeals.conversationId})::int`,
        latestConvId: sql<string>`(array_agg(${crmConversationDeals.conversationId} order by ${crmConversationDeals.createdAt} desc))[1]`,
      }).from(crmConversationDeals).where(and(
        eq(crmConversationDeals.tenantId, tenantId),
        inArray(crmConversationDeals.dealId, dealIds),
        eq(crmConversationDeals.isActive, true),
      )).groupBy(crmConversationDeals.dealId),
      db.select({
        dealId: crmDealContacts.dealId,
        count: sql<number>`count(*)::int`,
        firstContactId: sql<string>`(array_agg(${crmDealContacts.contactId} order by ${crmDealContacts.isPrimary} desc, ${crmDealContacts.createdAt} asc))[1]`,
      }).from(crmDealContacts).where(and(
        eq(crmDealContacts.tenantId, tenantId), inArray(crmDealContacts.dealId, dealIds),
      )).groupBy(crmDealContacts.dealId),
      db.select({
        activity: crmDealActivities,
        assignedOperatorName: taskAssignedOp.name,
      }).from(crmDealActivities)
        .leftJoin(taskAssignedOp, and(
          eq(crmDealActivities.assignedToOperatorId, taskAssignedOp.id),
          eq(taskAssignedOp.tenantId, tenantId),
        ))
        .where(and(
          eq(crmDealActivities.tenantId, tenantId),
          inArray(crmDealActivities.dealId, dealIds),
          eq(crmDealActivities.status, "pending"),
          sql`${crmDealActivities.type} != 'note'`,
        ))
        .orderBy(sql`${crmDealActivities.dueDate} ASC NULLS LAST`, asc(crmDealActivities.createdAt)),
    ]);

    const accountsMap = new Map<string, any>();
    for (const account of accList) accountsMap.set(account.id, account);

    const convCountMap = new Map<string, number>();
    const convLatestMap = new Map<string, string>();
    for (const c of convCounts) {
      convCountMap.set(c.dealId, c.count);
      if (c.latestConvId) {
        convLatestMap.set(c.dealId, c.latestConvId);
      }
    }

    const contactCountMap = new Map<string, number>();
    const contactFirstMap = new Map<string, string>();
    for (const cc of contactCounts) {
      contactCountMap.set(cc.dealId, cc.count);
      if (cc.firstContactId) {
        contactFirstMap.set(cc.dealId, cc.firstContactId);
      }
    }

    const nextActivityMap = new Map<string, any>();
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const nowTime = now.getTime();

    for (const item of pendingActivities) {
      const act = item.activity;
      if (!nextActivityMap.has(act.dealId)) {
        const due = act.dueDate ? new Date(act.dueDate) : null;
        const dueTime = due ? due.getTime() : null;
        const isOverdue = due ? dueTime! < nowTime : false;
        const isToday = due ? due >= startOfToday && due <= endOfToday : false;
        const isFuture = due ? due > endOfToday : false;
        const hasNoDueDate = due === null;

        nextActivityMap.set(act.dealId, {
          id: act.id,
          title: act.title,
          type: act.type,
          dueDate: due ? due.toISOString() : null,
          isOverdue,
          isToday,
          isFuture,
          hasNoDueDate,
          assignedToOperatorId: act.assignedToOperatorId || null,
          responsibleName: item.assignedOperatorName || null,
          description: act.description || null,
        });
      }
    }

    const enrichedDeals = rawDeals.map((deal) => ({
      ...deal,
      customFields: (deal as any).customFields || {},
      ownerId: deal.operatorId,
      account: deal.accountId ? accountsMap.get(deal.accountId) || null : null,
      conversationsCount: convCountMap.get(deal.id) || 0,
      contactsCount: contactCountMap.get(deal.id) || 0,
      primaryConversationId: convLatestMap.get(deal.id) || null,
      primaryContactId: contactFirstMap.get(deal.id) || null,
      nextTask: nextActivityMap.get(deal.id) || null,
    }));

    return {
      deals: enrichedDeals,
      total: countResult?.count || 0,
    };
  }

  /**
   * Obtém ficha detalhada de uma negociação por ID com validação estrita de tenant.
   */
  async getDealById(
    tenantId: string,
    dealId: string,
    conversationCondition: SQL = sql`true`,
  ): Promise<
    | (CrmDeal & {
        ownerId?: string | null;
        pipeline?: {
          id: string;
          name: string;
          mode: PipelineMode;
          serviceConfig: PipelineServiceConfig;
          color: string | null;
          isDefault: boolean;
          stages: Array<{
            id: string;
            name: string;
            orderIndex: number;
            isWinStage: boolean;
            isLossStage: boolean;
          }>;
        } | null;
        originDeal?: {
          id: string;
          title: string;
          protocolNumber: string | null;
          status: string;
          pipelineName: string | null;
        } | null;
        generatedDeals?: Array<{
          id: string;
          title: string;
          status: string;
          value: string | null;
          pipelineId: string;
          pipelineName: string | null;
          stageName: string | null;
          createdAt: Date;
        }>;
        account: CrmAccount | null;
        contacts: Array<CrmDealContact & { contact: typeof contacts.$inferSelect }>;
        conversations: Array<
          CrmConversationDeal & {
            conversation: typeof conversations.$inferSelect;
            contact?: typeof contacts.$inferSelect | null;
            contactName: string;
            contactPhone: string | null;
            contactAvatar: string | null;
            channel: string;
            mainChannel: string;
            queueState: string;
            operatorName: string | null;
            lastMessageText: string | null;
            lastMessageTime: Date | null;
            messages?: Array<typeof messages.$inferSelect>;
          }
        >;
        activities: Array<
          CrmDealActivity & {
            operatorName: string | null;
            operatorAvatar?: string | null;
            assignedToOperatorName: string | null;
            assignedToOperatorAvatar?: string | null;
            actorName?: string | null;
            actorAvatar?: string | null;
          }
        >;
        nextTask?: {
          id: string;
          title: string;
          type: string;
          dueDate: string | null;
          isOverdue: boolean;
          isToday: boolean;
          isFuture: boolean;
          hasNoDueDate: boolean;
          assignedToOperatorId: string | null;
          responsibleName: string | null;
          description?: string | null;
        } | null;
        nextTasks?: Array<{
          id: string;
          title: string;
          type: string;
          dueDate: string | null;
          isOverdue: boolean;
          isToday: boolean;
          isFuture: boolean;
          hasNoDueDate: boolean;
          assignedToOperatorId: string | null;
          responsibleName: string | null;
          description?: string | null;
        }>;
        events: Array<CrmDealEvent & { operatorName?: string | null; operatorAvatar?: string | null }>;
        evidences: Array<CrmActivityMessage & { message: typeof messages.$inferSelect }>;
        products: CrmDealProduct[];
        proposals: CrmProposal[];
        files: Array<CrmDealFile & { uploaderName?: string | null; uploaderAvatar?: string | null }>;
        questionnaires: Array<CrmDealQuestionnaire & { filledByName?: string | null }>;
        emails: Array<CrmDealEmail & { operatorName?: string | null }>;
        contactDeals?: any[];
        savedRdJourneyContactIds?: string[];
      })
    | null
  > {
    const [deal] = await db
      .select()
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!deal) return null;

    // Funil e etapas reais do negócio (evita fixar funil padrão na ficha)
    let pipelineData: {
      id: string;
      name: string;
      mode: PipelineMode;
      serviceConfig: PipelineServiceConfig;
      color: string | null;
      isDefault: boolean;
      stages: Array<{
        id: string;
        name: string;
        orderIndex: number;
        isWinStage: boolean;
        isLossStage: boolean;
      }>;
    } | null = null;

    if (deal.pipelineId) {
      const [pipe] = await db
        .select({
          id: crmPipelines.id,
          name: crmPipelines.name,
          mode: crmPipelines.mode,
          serviceConfig: crmPipelines.serviceConfig,
          color: crmPipelines.color,
          isDefault: crmPipelines.isDefault,
        })
        .from(crmPipelines)
        .where(and(eq(crmPipelines.id, deal.pipelineId), eq(crmPipelines.tenantId, tenantId)))
        .limit(1);

      if (pipe) {
        const stages = await db
          .select({
            id: crmStages.id,
            name: crmStages.name,
            orderIndex: crmStages.orderIndex,
            isWinStage: crmStages.isWinStage,
            isLossStage: crmStages.isLossStage,
          })
          .from(crmStages)
          .where(and(eq(crmStages.pipelineId, pipe.id), eq(crmStages.tenantId, tenantId)))
          .orderBy(asc(crmStages.orderIndex), asc(crmStages.createdAt));

        pipelineData = {
          id: pipe.id,
          name: pipe.name,
          mode: normalizePipelineMode(pipe.mode),
          serviceConfig: normalizeServiceConfig(pipe.serviceConfig),
          color: pipe.color,
          isDefault: pipe.isDefault,
          stages,
        };
      }
    }

    let account: CrmAccount | null = null;
    if (deal.accountId) {
      const [acc] = await db
        .select()
        .from(crmAccounts)
        .where(and(eq(crmAccounts.id, deal.accountId), eq(crmAccounts.tenantId, tenantId)))
        .limit(1);
      account = acc || null;
    }

    // Contatos participantes (sincroniza automaticamente contatos da empresa quando a negociação tem accountId mas ainda não tem participantes diretos)
    let dealContactsRaw = await db
      .select({
        dealContact: crmDealContacts,
        contact: contacts,
      })
      .from(crmDealContacts)
      .innerJoin(contacts, and(eq(crmDealContacts.contactId, contacts.id), eq(contacts.tenantId, tenantId)))
      .where(
        and(
          eq(crmDealContacts.tenantId, tenantId),
          eq(contacts.tenantId, tenantId),
          eq(crmDealContacts.dealId, dealId)
        )
      );

    if (dealContactsRaw.length === 0 && deal.accountId) {
      try {
        await syncAccountDealContacts(db, tenantId, dealId, deal.accountId, deal.operatorId);
        dealContactsRaw = await db
          .select({
            dealContact: crmDealContacts,
            contact: contacts,
          })
          .from(crmDealContacts)
          .innerJoin(contacts, and(eq(crmDealContacts.contactId, contacts.id), eq(contacts.tenantId, tenantId)))
          .where(
            and(
              eq(crmDealContacts.tenantId, tenantId),
              eq(contacts.tenantId, tenantId),
              eq(crmDealContacts.dealId, dealId)
            )
          );
      } catch {
        // Ignora em mocks parciais
      }
    }

    const mappedContacts = dealContactsRaw.map((r) => ({
      ...r.dealContact,
      contact: r.contact,
    }));

    // Garante que conversas existentes dos contatos participantes estejam vinculadas em crm_conversation_deals
    if (mappedContacts.length > 0) {
      const participantContactIds = Array.from(new Set(mappedContacts.map((c) => c.contactId).filter(Boolean)));
      if (participantContactIds.length > 0) {
        const contactConvs = await db
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.tenantId, tenantId),
              inArray(conversations.contactId, participantContactIds),
              conversationCondition
            )
          );

        if (contactConvs.length > 0) {
          const existingLinks = await db
            .select({ conversationId: crmConversationDeals.conversationId })
            .from(crmConversationDeals)
            .where(
              and(
                eq(crmConversationDeals.tenantId, tenantId),
                eq(crmConversationDeals.dealId, dealId),
                inArray(crmConversationDeals.conversationId, contactConvs.map((c) => c.id))
              )
            );

          const existingConvIds = new Set(existingLinks.map((l) => l.conversationId));
          const missingConvs = contactConvs.filter((c) => !existingConvIds.has(c.id));

          if (missingConvs.length > 0) {
            const nowLink = new Date();
            await db
              .insert(crmConversationDeals)
              .values(
                missingConvs.map((missingConv) => ({
                  id: `cd-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
                  tenantId,
                  conversationId: missingConv.id,
                  dealId,
                  origin: "crm" as const,
                  createdByOperatorId: null,
                  isActive: true,
                  createdAt: nowLink,
                })),
              )
              .onConflictDoNothing();
          }
        }
      }
    }

    // Conversas vinculadas ativas com joins de contato e operador (DTO completo)
    const convDealsRaw = await db
      .select({
        convDeal: crmConversationDeals,
        conversation: conversations,
        contact: contacts,
        operatorName: operators.name,
      })
      .from(crmConversationDeals)
      .innerJoin(conversations, and(eq(crmConversationDeals.conversationId, conversations.id), eq(conversations.tenantId, tenantId)))
      .leftJoin(contacts, and(eq(conversations.contactId, contacts.id), eq(contacts.tenantId, tenantId)))
      .leftJoin(operators, and(eq(conversations.operatorId, operators.id), eq(operators.tenantId, tenantId)))
      .where(
        and(
          eq(crmConversationDeals.tenantId, tenantId),
          eq(crmConversationDeals.dealId, dealId),
          eq(crmConversationDeals.isActive, true), conversationCondition
        )
      )
      .orderBy(desc(conversations.lastMessageTime));

    const linkedConvIds = Array.from(
      new Set(convDealsRaw.map((r) => r.conversation?.id).filter(Boolean) as string[])
    );

    const mappedConversations = convDealsRaw.map((r) => {
      const mainChan = r.contact?.mainChannel || "whatsapp";
      return {
        ...r.convDeal,
        conversation: r.conversation,
        contact: r.contact,
        contactName: r.contact?.name || "Sem nome",
        contactPhone: r.contact?.phone || null,
        contactAvatar: r.contact?.avatar || null,
        channel: mainChan,
        mainChannel: mainChan,
        queueState: r.conversation.queueState || "meus",
        operatorName: r.operatorName || (r.conversation.operatorId ? "Operador" : "Na Fila"),
        lastMessageText: r.conversation.lastMessageText || null,
        lastMessageTime: r.conversation.lastMessageTime || null,
      };
    });

    // Atividades e tarefas com joins de operadores e ordenação padronizada
    const activities = await this.getDealActivities(tenantId, dealId);

    // Próximas tarefas pendentes da negociação (até 3 tarefas, excluindo notas comerciais)
    const pendingNonNotes = activities.filter((a) => a.status === "pending" && a.type !== "note");
    pendingNonNotes.sort((a, b) => {
      if (!a.dueDate && !b.dueDate) return 0;
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
    });
    const nowForTasks = new Date();
    const startOfToday = new Date(nowForTasks.getFullYear(), nowForTasks.getMonth(), nowForTasks.getDate(), 0, 0, 0, 0);
    const endOfToday = new Date(nowForTasks.getFullYear(), nowForTasks.getMonth(), nowForTasks.getDate(), 23, 59, 59, 999);
    const nowTime = nowForTasks.getTime();

    const nextTasks = pendingNonNotes.slice(0, 3).map((task) => {
      const due = task.dueDate ? new Date(task.dueDate) : null;
      const dueTime = due ? due.getTime() : null;
      const isOverdue = due ? dueTime! < nowTime : false;
      const isToday = due ? due >= startOfToday && due <= endOfToday : false;
      const isFuture = due ? due > endOfToday : false;
      const hasNoDueDate = due === null;

      return {
        id: task.id,
        title: task.title,
        type: task.type,
        dueDate: due ? due.toISOString() : null,
        isOverdue,
        isToday,
        isFuture,
        hasNoDueDate,
        assignedToOperatorId: task.assignedToOperatorId || null,
        responsibleName: task.assignedToOperatorName || null,
        description: task.description || null,
      };
    });
    const nextTask: any = nextTasks[0] || null;

    // Garante vínculo de contexto apenas para conversas ATIVAS ainda sem contexto definido
    // (evita abrir dezenas de transações sequenciais em conversas finalizadas durante a leitura da ficha).
    const activeLinkedConvIds = Array.from(
      new Set(
        convDealsRaw
          .filter((r) => r.conversation?.id && r.conversation.queueState !== "finalizados")
          .map((r) => r.conversation.id),
      ),
    );
    if (activeLinkedConvIds.length > 0 && (deal.status === "open" || deal.status === "paused")) {
      try {
        const existingContexts = await db
          .select({
            conversationId: conversationDealContexts.conversationId,
            currentDealId: conversationDealContexts.currentDealId,
            selectionRequired: conversationDealContexts.selectionRequired,
          })
          .from(conversationDealContexts)
          .where(
            and(
              eq(conversationDealContexts.tenantId, tenantId),
              inArray(conversationDealContexts.conversationId, activeLinkedConvIds),
            ),
          );
        const contextByConvId = new Map(existingContexts.map((c) => [c.conversationId, c]));
        const convIdsNeedingContext = activeLinkedConvIds
          .filter((convId) => {
            const ctx = contextByConvId.get(convId);
            return !ctx || (!ctx.currentDealId && !ctx.selectionRequired);
          })
          .slice(0, 5);
        for (const convId of convIdsNeedingContext) {
          await db.transaction((tx) => getDealContext(tx, tenantId, convId, deal.operatorId || null));
        }
      } catch {
        // Ignora caso em ambiente de teste unitário ou conversa finalizada
      }
    }

    // Eventos de auditoria (com deduplicação de conclusões repetidas para a mesma tarefa)
    const rawEvents = await db
      .select()
      .from(crmDealEvents)
      .where(and(eq(crmDealEvents.tenantId, tenantId), eq(crmDealEvents.dealId, dealId)))
      .orderBy(desc(crmDealEvents.createdAt));

    // Mescla ações individuais da aba Histórico de Conversas (attendance_events) na timeline da negociação
    if (linkedConvIds.length > 0) {
      try {
        const allConvDealLinks = await db
          .select({
            conversationId: crmConversationDeals.conversationId,
            dealId: crmConversationDeals.dealId,
          })
          .from(crmConversationDeals)
          .where(
            and(
              eq(crmConversationDeals.tenantId, tenantId),
              inArray(crmConversationDeals.conversationId, linkedConvIds),
              eq(crmConversationDeals.isActive, true)
            )
          );
        const dealsPerConv = new Map<string, Set<string>>();
        for (const link of allConvDealLinks) {
          const set = dealsPerConv.get(link.conversationId) || new Set<string>();
          set.add(link.dealId);
          dealsPerConv.set(link.conversationId, set);
        }

        const contexts = await db
          .select({
            conversationId: conversationDealContexts.conversationId,
            currentDealId: conversationDealContexts.currentDealId,
          })
          .from(conversationDealContexts)
          .where(
            and(
              eq(conversationDealContexts.tenantId, tenantId),
              inArray(conversationDealContexts.conversationId, linkedConvIds)
            )
          );
        const currentDealPerConv = new Map<string, string | null>();
        for (const ctx of contexts) {
          currentDealPerConv.set(ctx.conversationId, ctx.currentDealId);
        }

        const convAttendanceEvents = await db
          .select()
          .from(attendanceEvents)
          .where(
            and(
              eq(attendanceEvents.tenantId, tenantId),
              inArray(attendanceEvents.conversationId, linkedConvIds)
            )
          )
          .orderBy(desc(attendanceEvents.createdAt));

        const existingEventIds = new Set(rawEvents.map((e) => e.id));
        const ignoredTransientStatusTypes = new Set([
          "message.sending",
          "message.accepted",
          "message.delivered",
          "message.read",
        ]);
        for (const attEv of convAttendanceEvents) {
          if (ignoredTransientStatusTypes.has(attEv.eventType)) continue;
          const projectedId = `attendance-${attEv.id}`;
          if (existingEventIds.has(projectedId)) continue;

          const convDealsSet = dealsPerConv.get(attEv.conversationId);
          const isSoleDealForConv = !convDealsSet || (convDealsSet.size === 1 && convDealsSet.has(dealId));
          const isCurrentDealForConv = currentDealPerConv.get(attEv.conversationId) === dealId;

          if (attEv.dealId === dealId || (attEv.dealId === null && (isCurrentDealForConv || isSoleDealForConv))) {
            const attMeta =
              attEv.metadata && typeof attEv.metadata === "object"
                ? (attEv.metadata as Record<string, any>)
                : {};
            rawEvents.push({
              id: projectedId,
              tenantId,
              dealId,
              operatorId: attEv.operatorId,
              eventType: "conversation_action",
              fromStageId: null,
              toStageId: null,
              fromStatus: null,
              toStatus: null,
              metadata: {
                ...attMeta,
                attendanceEventId: attEv.id,
                conversationId: attEv.conversationId,
                attendanceEventType: attEv.eventType,
                actorName: attEv.actorName,
                description: attEv.description,
              },
              createdAt: attEv.createdAt,
            });
            existingEventIds.add(projectedId);
          }
        }
      } catch {
        // Ignora em mocks parciais
      }
    }

    // Enriquece eventos de mensagem do atendimento com o conteúdo integral da mensagem (apenas para message.created / notas)
    const msgContentById = new Map<string, string>();
    try {
      const eventMessageIds = Array.from(
        new Set(
          rawEvents
            .map((ev) => {
              const m = ev.metadata && typeof ev.metadata === "object" ? (ev.metadata as Record<string, any>) : null;
              return m && typeof m.messageId === "string" ? m.messageId : null;
            })
            .filter(Boolean) as string[]
        )
      );
      if (eventMessageIds.length > 0) {
        const msgRows = await db
          .select({ id: messages.id, content: messages.content })
          .from(messages)
          .where(and(eq(messages.tenantId, tenantId), inArray(messages.id, eventMessageIds)));
        for (const r of msgRows) {
          if (r.content) msgContentById.set(r.id, r.content);
        }
      }
    } catch {
      // Ignora em mocks parciais
    }

    const seenCompletedActivityKeys = new Set<string>();
    const transientMessageStatusEvents = new Set([
      "message.sending",
      "message.accepted",
      "message.delivered",
      "message.read",
    ]);
    const preFilteredEvents = rawEvents.filter((ev) => {
      const meta = (ev.metadata && typeof ev.metadata === "object" ? ev.metadata : {}) as Record<string, any>;
      if (ev.eventType === "conversation_action") {
        const actionType = String(meta.attendanceEventType || meta.actionType || "").trim();
        if (transientMessageStatusEvents.has(actionType)) {
          return false;
        }
      }
      const actKey = String(meta.activityId || meta.activityTitle || "").trim();
      if (ev.eventType === "activity_completed" && actKey) {
        if (seenCompletedActivityKeys.has(actKey)) {
          return false;
        }
        seenCompletedActivityKeys.add(actKey);
        return true;
      }
      if (
        ev.eventType === "activity_updated" &&
        meta.status === "completed" &&
        (!Array.isArray(meta.changes) || meta.changes.length === 0)
      ) {
        return false;
      }
      return true;
    });

    // Consolida eventos de mensagens ("message.created" / "conversation.window_24h") em janelas de 24 horas
    // por conversa para evitar poluir o Histórico da negociação mensagem por mensagem ou repetir mídias.
    const WINDOW_24H_MS = 24 * 60 * 60 * 1000;
    const messageEventsByConv = new Map<string, typeof preFilteredEvents>();
    const nonMessageEvents: typeof preFilteredEvents = [];

    for (const ev of preFilteredEvents) {
      const meta = (ev.metadata && typeof ev.metadata === "object" ? ev.metadata : {}) as Record<string, any>;
      const actionType = String(meta.attendanceEventType || meta.actionType || "").trim();
      if (
        ev.eventType === "conversation_action" &&
        (actionType === "message.created" || actionType === "conversation.window_24h")
      ) {
        const convKey = String(meta.conversationId || "default");
        const list = messageEventsByConv.get(convKey) || [];
        list.push(ev);
        messageEventsByConv.set(convKey, list);
      } else {
        nonMessageEvents.push(ev);
      }
    }

    const consolidatedMessageWindows: typeof preFilteredEvents = [];
    for (const [convKey, convMsgEvents] of messageEventsByConv.entries()) {
      const sortedAsc = [...convMsgEvents].sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      );
      let currentBucket: {
        baseEvent: (typeof preFilteredEvents)[number];
        windowStartMs: number;
        windowEndMs: number;
        seenMessageKeys: Set<string>;
        messagesCount: number;
        outboundCount: number;
        mediaCount: number;
        actors: Set<string>;
        lastMessagePreview: string;
        lastActorName: string | null;
        lastOperatorId: string | null;
      } | null = null;

      const extractCleanMessagePreview = (evItem: (typeof preFilteredEvents)[number]): { preview: string; isMedia: boolean; countDelta: number; mediaDelta: number } => {
        const m = (evItem.metadata && typeof evItem.metadata === "object" ? evItem.metadata : {}) as Record<string, any>;
        const aType = String(m.attendanceEventType || m.actionType || "").trim();
        if (aType === "conversation.window_24h" && typeof m.messagesCount === "number") {
          return {
            preview: String(m.lastMessagePreview || m.description || "Interação registrada no atendimento").trim(),
            isMedia: Number(m.mediaCount || 0) > 0,
            countDelta: Math.max(1, Number(m.messagesCount || 1)),
            mediaDelta: Math.max(0, Number(m.mediaCount || 0)),
          };
        }
        const rawFull =
          (typeof m.messageId === "string" && msgContentById.get(m.messageId)) ||
          String(m.description || "");
        const isMedia =
          rawFull.includes("[MEDIA:") ||
          rawFull.includes("[LOCAL_MEDIA:") ||
          String(m.description || "").includes("[MEDIA:");
        let cleaned = String(m.description || rawFull)
          .replace(/^.*?(enviou uma mensagem|registrou uma mensagem \([^)]+\)):\s*/i, "")
          .replace(/\[(?:LOCAL_)?MEDIA:[a-zA-Z]+\][^\n]*\n?/gi, "")
          .trim();
        if (!cleaned) {
          cleaned = isMedia ? "[Mídia enviada]" : "Mensagem enviada";
        } else if (isMedia) {
          cleaned = `[Mídia] ${cleaned}`;
        }
        return {
          preview: cleaned.slice(0, 240),
          isMedia,
          countDelta: 1,
          mediaDelta: isMedia ? 1 : 0,
        };
      };

      const flushBucket = (bucket: NonNullable<typeof currentBucket>) => {
        const baseMeta =
          bucket.baseEvent.metadata && typeof bucket.baseEvent.metadata === "object"
            ? { ...(bucket.baseEvent.metadata as Record<string, any>) }
            : {};
        delete baseMeta.messageId;
        delete baseMeta.fullMessageContent;
        const actorsList = Array.from(bucket.actors).filter(Boolean);
        const summaryDesc = `Interação consolidada (janela de 24h): ${bucket.messagesCount} ${
          bucket.messagesCount === 1 ? "mensagem registrada" : "mensagens registradas"
        }${
          bucket.mediaCount > 0
            ? ` · ${bucket.mediaCount} ${bucket.mediaCount === 1 ? "mídia" : "mídias"}`
            : ""
        }. Última: ${bucket.lastMessagePreview}`;

        consolidatedMessageWindows.push({
          ...bucket.baseEvent,
          operatorId: bucket.lastOperatorId || bucket.baseEvent.operatorId,
          createdAt: new Date(bucket.windowEndMs),
          metadata: {
            ...baseMeta,
            conversationId: convKey === "default" ? baseMeta.conversationId : convKey,
            actionType: "conversation.window_24h",
            attendanceEventType: "conversation.window_24h",
            actorName: bucket.lastActorName || baseMeta.actorName || actorsList[0] || "Atendimento",
            actors: actorsList,
            messagesCount: bucket.messagesCount,
            outboundCount: bucket.outboundCount,
            mediaCount: bucket.mediaCount,
            windowStartAt: new Date(bucket.windowStartMs).toISOString(),
            windowEndAt: new Date(bucket.windowEndMs).toISOString(),
            lastMessagePreview: bucket.lastMessagePreview,
            description: summaryDesc,
          },
        });
      };

      for (const evItem of sortedAsc) {
        const m = (evItem.metadata && typeof evItem.metadata === "object" ? evItem.metadata : {}) as Record<string, any>;
        const ts = new Date(evItem.createdAt).getTime();
        const msgKey = String(m.messageId || m.attendanceEventId || evItem.id);
        const { preview, countDelta, mediaDelta } = extractCleanMessagePreview(evItem);
        const actor = String(m.actorName || "").trim();

        if (!currentBucket || ts - currentBucket.windowStartMs > WINDOW_24H_MS) {
          if (currentBucket) flushBucket(currentBucket);
          currentBucket = {
            baseEvent: evItem,
            windowStartMs: m.windowStartAt ? Math.min(ts, new Date(m.windowStartAt).getTime() || ts) : ts,
            windowEndMs: m.windowEndAt ? Math.max(ts, new Date(m.windowEndAt).getTime() || ts) : ts,
            seenMessageKeys: new Set([msgKey]),
            messagesCount: countDelta,
            outboundCount: countDelta,
            mediaCount: mediaDelta,
            actors: new Set(actor ? [actor] : []),
            lastMessagePreview: preview,
            lastActorName: actor || null,
            lastOperatorId: evItem.operatorId || null,
          };
        } else {
          if (!currentBucket.seenMessageKeys.has(msgKey)) {
            currentBucket.seenMessageKeys.add(msgKey);
            currentBucket.messagesCount += countDelta;
            currentBucket.outboundCount += countDelta;
            currentBucket.mediaCount += mediaDelta;
          }
          currentBucket.windowEndMs = Math.max(currentBucket.windowEndMs, ts);
          if (actor) {
            currentBucket.actors.add(actor);
            currentBucket.lastActorName = actor;
          }
          if (evItem.operatorId) {
            currentBucket.lastOperatorId = evItem.operatorId;
          }
          currentBucket.lastMessagePreview = preview;
          currentBucket.baseEvent = evItem;
        }
      }
      if (currentBucket) flushBucket(currentBucket);
    }

    const filteredEvents = [...nonMessageEvents, ...consolidatedMessageWindows].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    const tenantOpsMap = new Map<string, { name: string; avatar: string | null }>();
    try {
      const tenantOps = await db
        .select({ id: operators.id, name: operators.name, avatar: operators.avatar })
        .from(operators)
        .where(eq(operators.tenantId, tenantId));
      for (const op of tenantOps) {
        tenantOpsMap.set(op.id, { name: op.name, avatar: op.avatar });
      }
    } catch {
      // Ignora em mocks parciais
    }

    const aiPersona = getAiPersona(tenantId);
    const events = filteredEvents.map((ev) => {
      const meta = (ev.metadata && typeof ev.metadata === "object" ? { ...(ev.metadata as Record<string, any>) } : {}) as Record<string, any>;
      if (typeof meta.messageId === "string" && msgContentById.has(meta.messageId)) {
        const fullContent = msgContentById.get(meta.messageId)!;
        meta.fullMessageContent = fullContent;
        // Se a descrição continha tag de mídia possivelmente truncada em 140 caracteres, reconstrói com a tag completa
        if (typeof meta.description === "string" && (meta.description.includes("[MEDIA:") || fullContent.startsWith("[MEDIA:") || fullContent.startsWith("[LOCAL_MEDIA:"))) {
          const prefixIdx = meta.description.indexOf("[MEDIA:");
          const prefix = prefixIdx > 0 ? meta.description.slice(0, prefixIdx).trim() : meta.description.replace(/:\s*.*$/, ":");
          meta.description = `${prefix} ${fullContent}`;
        }
      }
      const resolvedEventAuthor = resolveDealEventAuthor({
        eventType: ev.eventType,
        operatorId: ev.operatorId,
        actorType: (ev as any).actorType ?? null,
        sourceChannel: (ev as any).sourceChannel ?? null,
        storedActorName: (ev as any).actorName ?? null,
        metadata: meta,
        dealSource: deal.source,
        aiPersonaName: aiPersona.name,
        aiPersonaAvatarUrl: aiPersona.avatarUrl,
        lookupOperator: (id) => tenantOpsMap.get(id) ?? null,
      });

      let operatorName: string | null = resolvedEventAuthor.authorName || null;
      let operatorAvatar: string | null = resolvedEventAuthor.authorAvatar || null;

      if (resolvedEventAuthor.isAiOrigin) {
        meta.actorName = aiPersona.name;
        meta.actorAvatar = aiPersona.avatarUrl;
      } else if (resolvedEventAuthor.isRdImportOrigin) {
        meta.actorName = resolvedEventAuthor.authorName;
      } else if (resolvedEventAuthor.isRdMarketingOrigin) {
        meta.actorName = resolvedEventAuthor.authorName;
      }

      const auditOrigin = extractAuditOriginFromStoredRecord(
        {
          actorType: (ev as any).actorType ?? null,
          sourceChannel: (ev as any).sourceChannel ?? null,
          actorName: (ev as any).actorName ?? null,
          clientIp: (ev as any).clientIp ?? null,
          mcpKeyId: (ev as any).mcpKeyId ?? null,
          mcpKeyLabel: (ev as any).mcpKeyLabel ?? null,
          operatorId: ev.operatorId,
          operatorName,
          metadata: meta,
        },
        tenantId,
      );

      if (auditOrigin.sourceChannel === "mcp" && auditOrigin.actorName) {
        operatorName = auditOrigin.actorName;
        operatorAvatar = null;
      } else if (
        !operatorName &&
        auditOrigin.actorName &&
        auditOrigin.actorName !== "Sistema"
      ) {
        operatorName = auditOrigin.actorName;
      }

      return {
        ...ev,
        metadata: meta,
        operatorName,
        operatorAvatar,
        actorType: auditOrigin.actorType,
        actorTypeLabel: auditOrigin.actorTypeLabel,
        sourceChannel: auditOrigin.sourceChannel,
        sourceChannelLabel: auditOrigin.sourceChannelLabel,
        actorName: operatorName || auditOrigin.actorName,
        clientIp: auditOrigin.clientIp,
        mcpKeyId: auditOrigin.mcpKeyId,
        mcpKeyLabel: auditOrigin.mcpKeyLabel,
        createdAtBrt: formatAuditTimestampBrt(ev.createdAt),
      };
    });

    // Mensagens marcadas como evidência comercial
    const evidencesRaw = await db
      .select({
        evidence: crmActivityMessages,
        message: messages,
      })
      .from(crmActivityMessages)
      .innerJoin(messages, eq(crmActivityMessages.messageId, messages.id))
      .where(
        and(
          eq(crmActivityMessages.tenantId, tenantId),
          eq(crmActivityMessages.dealId, dealId)
        )
      )
      .orderBy(desc(crmActivityMessages.createdAt));

    const evidences = evidencesRaw.map((r) => ({
      ...r.evidence,
      message: r.message,
    }));

    // Produtos vinculados
    const products = await db
      .select()
      .from(crmDealProducts)
      .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, dealId)))
      .orderBy(asc(crmDealProducts.createdAt));

    // Propostas comerciais
    const proposals = await db
      .select()
      .from(crmProposals)
      .where(and(eq(crmProposals.tenantId, tenantId), eq(crmProposals.dealId, dealId)))
      .orderBy(desc(crmProposals.createdAt));

    // Arquivos anexados
    const files = await this.getDealFiles(tenantId, dealId);

    // Questionários respondidos
    const questionnaires = await this.getDealQuestionnaires(tenantId, dealId);

    // E-mails registrados
    const emails = await this.getDealEmails(tenantId, dealId);

    // Negociações vinculadas aos contatos participantes e snapshots permanentes do RD Marketing
    let contactDeals: any[] = [];
    let savedRdJourneyContactIds: string[] = [];
    try {
      const directParticipantIdsSet = new Set([
        ...mappedContacts.map((c) => c.contactId).filter(Boolean),
        ...mappedConversations.map((c: any) => c.contactId).filter(Boolean),
      ]);
      const directParticipantIds = Array.from(directParticipantIdsSet);
      const journeyContactIdsSet = new Set(directParticipantIds);

      let eligibleAccountIdForDeals: string | null = null;
      if (deal.accountId) {
        const accountContacts = await db
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.tenantId, tenantId), eq(contacts.accountId, deal.accountId)));
        const eligibleForPropagation = account
          ? isAccountEligibleForCrossContactPropagation({
              name: account.name,
              tradeName: account.tradeName,
              document: account.document,
              contactCount: accountContacts.length,
            })
          : false;
        if (eligibleForPropagation) {
          eligibleAccountIdForDeals = deal.accountId;
          for (const ac of accountContacts) {
            if (ac.id) journeyContactIdsSet.add(ac.id);
          }
        }
      }

      if (directParticipantIds.length > 0 || eligibleAccountIdForDeals) {
        contactDeals = await getContactsDealRows(db, tenantId, directParticipantIds, {
          extraAccountIds: eligibleAccountIdForDeals ? [eligibleAccountIdForDeals] : undefined,
        });
      }

      const journeyContactIds = Array.from(journeyContactIdsSet);
      if (journeyContactIds.length > 0) {
        const savedLinks = await db
          .select({
            contactId: rdMarketingJourneyLinks.contactId,
            linkId: rdMarketingJourneyLinks.id,
            snapshotId: rdMarketingJourneyLinks.snapshotId,
            connectionVersion: rdMarketingJourneyLinks.connectionVersion,
            activeVersion: rdMarketingConnections.version,
          })
          .from(rdMarketingJourneyLinks)
          .innerJoin(
            rdMarketingConnections,
            and(
              eq(rdMarketingConnections.tenantId, tenantId),
              eq(rdMarketingConnections.version, rdMarketingJourneyLinks.connectionVersion)
            )
          )
          .where(
            and(
              eq(rdMarketingJourneyLinks.tenantId, tenantId),
              inArray(rdMarketingJourneyLinks.contactId, journeyContactIds)
            )
          );

        if (savedLinks.length > 0) {
          const linkIds = Array.from(new Set(savedLinks.map((l) => l.linkId)));
          const existingPages = await db
            .select({
              linkId: rdMarketingJourneyPages.linkId,
              snapshotId: rdMarketingJourneyPages.snapshotId,
            })
            .from(rdMarketingJourneyPages)
            .where(
              and(
                eq(rdMarketingJourneyPages.tenantId, tenantId),
                inArray(rdMarketingJourneyPages.linkId, linkIds),
              ),
            );
          const validPairKeys = new Set(
            existingPages.map((p) => `${p.linkId}::${p.snapshotId}`),
          );
          const validSavedIds = savedLinks
            .filter((link) => validPairKeys.has(`${link.linkId}::${link.snapshotId}`))
            .map((link) => link.contactId);
          savedRdJourneyContactIds = Array.from(new Set(validSavedIds));
        }
      }
    } catch {
      // Ignora em mocks parciais de testes unitários
    }

    // Vínculos de conversão Pós-Venda ↔ Comercial (originDeal e generatedDeals)
    let originDeal: {
      id: string;
      title: string;
      protocolNumber: string | null;
      status: string;
      pipelineName: string | null;
    } | null = null;
    let generatedDeals: Array<{
      id: string;
      title: string;
      status: string;
      value: string | null;
      pipelineId: string;
      pipelineName: string | null;
      stageName: string | null;
      createdAt: Date;
    }> = [];
    try {
      if (deal.originDealId) {
        const [orig] = await db
          .select({
            id: crmDeals.id,
            title: crmDeals.title,
            protocolNumber: crmDeals.protocolNumber,
            status: crmDeals.status,
            pipelineName: crmPipelines.name,
          })
          .from(crmDeals)
          .leftJoin(crmPipelines, and(eq(crmPipelines.id, crmDeals.pipelineId), eq(crmPipelines.tenantId, tenantId)))
          .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, deal.originDealId)))
          .limit(1);
        originDeal = orig || null;
      }
      const genRows = await db
        .select({
          id: crmDeals.id,
          title: crmDeals.title,
          status: crmDeals.status,
          value: crmDeals.value,
          pipelineId: crmDeals.pipelineId,
          pipelineName: crmPipelines.name,
          stageName: crmStages.name,
          createdAt: crmDeals.createdAt,
        })
        .from(crmDeals)
        .leftJoin(crmPipelines, and(eq(crmPipelines.id, crmDeals.pipelineId), eq(crmPipelines.tenantId, tenantId)))
        .leftJoin(crmStages, and(eq(crmStages.id, crmDeals.stageId), eq(crmStages.tenantId, tenantId)))
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.originDealId, deal.id)))
        .orderBy(desc(crmDeals.createdAt));
      generatedDeals = genRows;
    } catch {
      // Ignora em mocks parciais
    }

    return {
      ...deal,
      ownerId: deal.operatorId,
      pipeline: pipelineData,
      originDeal,
      generatedDeals,
      account,
      contacts: mappedContacts,
      conversations: mappedConversations,
      activities,
      nextTask,
      nextTasks,
      events,
      evidences,
      products,
      proposals,
      files,
      questionnaires,
      emails,
      contactDeals,
      savedRdJourneyContactIds,
    };
  }

  /**
   * Cria uma negociação com auditoria e vínculo opcional a uma conversa/contato.
   * Executa como unidade 100% transacional (db.transaction) com validação relacional estrita.
   */
  async createDeal(
    tenantId: string,
    operatorId: string | null,
    data: {
      title: string;
      pipelineId: string;
      stageId: string;
      accountId?: string | null;
      account?: {
        name: string;
        type?: "person" | "company";
        tradeName?: string | null;
        segment?: string | null;
        document?: string | null;
        phone?: string | null;
        email?: string | null;
        customFields?: CustomFieldValues;
      } | null;
      value?: string | number | null;
      currency?: string;
      expectedCloseDate?: Date | null;
      operatorId?: string | null;
      ownerId?: string | null;
      source?: string;
      campaign?: string;
      entryChannel?: string | null;
      utmSource?: string | null;
      utmMedium?: string | null;
      utmCampaign?: string | null;
      utmContent?: string | null;
      utmTerm?: string | null;
      clickId?: string | null;
      landingPage?: string | null;
      sector?: string | null;
      isLegacy?: boolean;
      isTest?: boolean;
      rating?: number;
      contactId?: string; // Contato principal a associar
      contactIds?: string[]; // Múltiplos contatos a associar na criação
      contact?: {
        name: string;
        phone?: string | null;
        phones?: unknown;
        email?: string | null;
        customFields?: CustomFieldValues;
      } | null; // Criação atômica de novo contato junto da negociação
      conversationId?: string; // Conversa de origem
      initialNote?: string | null;
      marketingOrigin?: boolean; // Imported RD conversions must not echo a new opportunity.
      preserveExplicitAttribution?: boolean; // Preserva fonte/campanha/UTMs antigas sem renormalizar ou sobrescrever.
      excludeFromRodizio?: boolean; // Marca a negociação como fora da contabilização de rodízio (+0).
      createdOrigin?: string | null; // Origem auditável gravada no evento 'created'.
      customFields?: CustomFieldValues;
      servicePriority?: ServicePriority | null;
      slaDueAt?: Date | null;
      originDealId?: string | null;
    },
    executor: Pick<typeof db, "transaction"> = db,
  ): Promise<CrmDeal> {
    if (!data.title || !data.title.trim()) {
      throw new CrmValidationError("O título da negociação é obrigatório.");
    }
    if (!data.pipelineId || !data.stageId) {
      throw new CrmValidationError("Funil (pipelineId) e Etapa (stageId) são obrigatórios.");
    }

    const createdDeal = await executor.transaction(async (tx) => {
      // 1. Validação estrita do Funil no tenant
      const [pipeline] = await tx
        .select({
          id: crmPipelines.id,
          mode: crmPipelines.mode,
          serviceConfig: crmPipelines.serviceConfig,
        })
        .from(crmPipelines)
        .where(and(eq(crmPipelines.id, data.pipelineId), eq(crmPipelines.tenantId, tenantId)))
        .limit(1);

      if (!pipeline) {
        throw new CrmCrossTenantError(`O funil informado (${data.pipelineId}) não pertence ao tenant ${tenantId}.`);
      }

      // 2. Validação estrita da Etapa no tenant E pertencimento ao Funil selecionado
      const [stage] = await tx
        .select({
          id: crmStages.id,
          pipelineId: crmStages.pipelineId,
          orderIndex: crmStages.orderIndex,
          requiredFields: crmStages.requiredFields,
        })
        .from(crmStages)
        .where(and(eq(crmStages.id, data.stageId), eq(crmStages.tenantId, tenantId)))
        .limit(1);

      if (!stage) {
        throw new CrmCrossTenantError(`A etapa informada (${data.stageId}) não pertence ao tenant ${tenantId}.`);
      }

      if (stage.pipelineId !== data.pipelineId) {
        throw new CrmValidationError(
          `A etapa (${data.stageId}) não pertence ao funil informado (${data.pipelineId}).`,
          "STAGE_NOT_IN_PIPELINE"
        );
      }

      const dealFieldDefinitions = await listCustomFields(tenantId, "deal", tx);
      const pipelineStages = await tx
        .select({ id: crmStages.id, orderIndex: crmStages.orderIndex, pipelineId: crmStages.pipelineId })
        .from(crmStages)
        .where(and(eq(crmStages.pipelineId, data.pipelineId), eq(crmStages.tenantId, tenantId)));

      const stageContext: StageContext = {
        stageId: stage.id,
        orderIndex: stage.orderIndex,
        allStages: pipelineStages,
      };

      const dealCustomFields = validateFieldValues(dealFieldDefinitions, data.customFields, {
        pipelineId: data.pipelineId,
        requireOnCreate: true,
        stageContext,
      });

      const missingInitialFields = missingStageFields(
        stage.requiredFields,
        dealFieldDefinitions,
        dealCustomFields,
        data.pipelineId,
        stageContext,
      );
      if (missingInitialFields.length) {
        throw new CrmValidationError(
          `Preencha os campos obrigatórios para a etapa inicial: ${missingInitialFields.join(", ")}.`,
          "REQUIRED_STAGE_FIELDS",
        );
      }

      await assertDealCustomFieldsUnique(tenantId, dealFieldDefinitions, dealCustomFields, null, tx);

      const now = new Date();
      let targetAccountId: string | null = data.accountId || null;

      // 3. Criação ou resolução atômica de Conta Compradora
      if (data.account && data.account.name && data.account.name.trim()) {
        const accName = data.account.name.trim();
        const rawDoc = data.account.document ? normalizeDocument(data.account.document) : "";
        const accType = data.account.type || (rawDoc.length === 11 ? "person" : "company");

        if (!data.marketingOrigin || rawDoc) {
          validateDocument(accType, rawDoc);
        }

        if (rawDoc) {
          // Verificar se já existe conta com este documento no mesmo tenant
          const [existingAcc] = await tx
            .select({ id: crmAccounts.id })
            .from(crmAccounts)
            .where(
              and(
                eq(crmAccounts.tenantId, tenantId),
                eq(crmAccounts.document, rawDoc),
                sql`${crmAccounts.archivedAt} IS NULL`
              )
            )
            .limit(1);

          if (existingAcc) {
            targetAccountId = existingAcc.id;
          }
        }

        if (!targetAccountId) {
          const companyCustomFields = validateFieldValues(
            await listCustomFields(tenantId, "company", tx), data.account.customFields, { requireOnCreate: true },
          );
          const newAccId = `acc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
          const [createdAcc] = await tx
            .insert(crmAccounts)
            .values({
              id: newAccId,
              tenantId,
              type: accType,
              name: accName,
              tradeName: data.account.tradeName?.trim() || null,
              segment: accType === "company" && data.account.segment ? await validateCatalogChoice(tenantId, "segment", data.account.segment) : null,
              documentType: rawDoc ? (accType === "company" ? "cnpj" : "cpf") : null,
              document: rawDoc || null,
              phone: data.account.phone ? normalizeDocument(data.account.phone) : null,
              email: data.account.email?.trim() || null,
              address: {},
              customFields: companyCustomFields,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          targetAccountId = createdAcc.id;
        }
      } else if (targetAccountId) {
        const [acc] = await tx
          .select({ id: crmAccounts.id })
          .from(crmAccounts)
          .where(and(eq(crmAccounts.id, targetAccountId), eq(crmAccounts.tenantId, tenantId)))
          .limit(1);

        if (!acc) {
          throw new CrmCrossTenantError(`A conta informada (${targetAccountId}) não pertence ao tenant ${tenantId}.`);
        }
      }

      const firstFromList = Array.isArray(data.contactIds)
        ? data.contactIds.map((c) => String(c || "").trim()).find(Boolean) || null
        : null;
      let linkedContactId = (typeof data.contactId === "string" && data.contactId.trim()) || firstFromList || null;

      if (linkedContactId) await lockContactDeals(tx, tenantId, linkedContactId);

      // 4. Validação de Contato existente no tenant (se fornecido)
      if (linkedContactId) {
        const [contact] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.id, linkedContactId), eq(contacts.tenantId, tenantId)))
          .limit(1);

        if (!contact) {
          throw new CrmCrossTenantError(`O contato informado (${linkedContactId}) não pertence ao tenant ${tenantId}.`);
        }
      }

      // 4b. Criação/resolução atômica de Contato inline na criação da negociação (se fornecido)
      if (!linkedContactId && data.contact && typeof data.contact === "object") {
        const contactName = typeof data.contact.name === "string" ? data.contact.name.trim() : "";
        if (!contactName || contactName.length > 200) {
          throw new CrmValidationError("Informe o nome do contato (até 200 caracteres).", "INVALID_CONTACT_NAME");
        }

        const candidateContactId = `cont-${crypto.randomUUID()}`;
        const normalizedPhonesResult = normalizeContactPhonesInput(
          data.contact.phones,
          typeof data.contact.phone === "string" ? data.contact.phone : "",
          candidateContactId,
        );
        if (normalizedPhonesResult.validationError) {
          throw new CrmValidationError(normalizedPhonesResult.validationError, "PHONE_DDD_REQUIRED");
        }

        const primaryContactPhone = normalizedPhonesResult.primaryPhone || "";
        const normalizedContactEmail =
          typeof data.contact.email === "string" ? data.contact.email.trim().toLowerCase() : "";

        if (
          (primaryContactPhone.length > 0 && primaryContactPhone.length < 8) ||
          primaryContactPhone.length > 40 ||
          normalizedContactEmail.length > 254 ||
          (normalizedContactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedContactEmail))
        ) {
          throw new CrmValidationError("Telefone ou e-mail do contato inválido.", "INVALID_CONTACT_DATA");
        }

        for (const p of normalizedPhonesResult.phones) {
          if (shouldIgnoreJid(p.phone)) {
            throw new CrmValidationError(
              "Telefone inválido: grupos, status e listas de transmissão não são aceitos como contato.",
              "INVALID_CONTACT_PHONE",
            );
          }
        }

        if (primaryContactPhone || normalizedContactEmail) {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${primaryContactPhone || normalizedContactEmail}))`,
          );
        }

        let reusedExistingContact: { id: string; accountId: string | null } | null = null;
        for (const p of normalizedPhonesResult.phones) {
          const found = await findContactByAnyPhone(tx, tenantId, p.phone);
          if (found?.contact) {
            reusedExistingContact = {
              id: found.contact.id,
              accountId: found.contact.accountId || null,
            };
            break;
          }
        }

        if (!reusedExistingContact && !primaryContactPhone && normalizedContactEmail) {
          const [existingByEmail] = await tx
            .select({ id: contacts.id, accountId: contacts.accountId })
            .from(contacts)
            .where(and(eq(contacts.tenantId, tenantId), ilike(contacts.email, normalizedContactEmail)))
            .limit(1);
          if (existingByEmail) {
            reusedExistingContact = {
              id: existingByEmail.id,
              accountId: existingByEmail.accountId || null,
            };
          }
        }

        if (reusedExistingContact) {
          linkedContactId = reusedExistingContact.id;
          await lockContactDeals(tx, tenantId, linkedContactId);
          if (!reusedExistingContact.accountId && targetAccountId) {
            await tx
              .update(contacts)
              .set({ accountId: targetAccountId })
              .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, linkedContactId)));
            await tx.insert(crmContactAccountHistory).values({
              id: `cah-${crypto.randomUUID()}`,
              tenantId,
              contactId: linkedContactId,
              accountId: targetAccountId,
              reason: "Vínculo definido na criação de negociação",
              changedByOperatorId: operatorId,
              createdAt: now,
            });
          } else if (!targetAccountId && reusedExistingContact.accountId) {
            targetAccountId = reusedExistingContact.accountId;
          }
        } else {
          const contactCustomFields = validateFieldValues(
            await listCustomFields(tenantId, "contact", tx),
            data.contact.customFields,
            { requireOnCreate: true },
          );
          const ownerForWallet =
            data.operatorId !== undefined
              ? data.operatorId
              : data.ownerId !== undefined
                ? data.ownerId
                : operatorId;

          await tx.insert(contacts).values({
            id: candidateContactId,
            tenantId,
            name: contactName,
            phone: primaryContactPhone || null,
            email: normalizedContactEmail || null,
            accountId: targetAccountId,
            mainChannel: "whatsapp",
            walletOperatorId: ownerForWallet || null,
            customFields: contactCustomFields,
            createdAt: now,
          });

          await syncContactPhones(
            tx,
            tenantId,
            candidateContactId,
            normalizedPhonesResult.phones,
            primaryContactPhone || null,
          );

          if (targetAccountId) {
            await tx.insert(crmContactAccountHistory).values({
              id: `cah-${crypto.randomUUID()}`,
              tenantId,
              contactId: candidateContactId,
              accountId: targetAccountId,
              reason: "Vínculo definido na criação de negociação",
              changedByOperatorId: operatorId,
              createdAt: now,
            });
          }

          linkedContactId = candidateContactId;
          await lockContactDeals(tx, tenantId, linkedContactId);
        }
      }

      // 5. Validação de Conversa de origem no tenant (se fornecida)
      if (data.conversationId) {
        const [conv] = await tx
          .select({ id: conversations.id, contactId: conversations.contactId })
          .from(conversations)
          .where(and(eq(conversations.id, data.conversationId), eq(conversations.tenantId, tenantId)))
          .limit(1);

        if (!conv) {
          throw new CrmCrossTenantError(`A conversa informada (${data.conversationId}) não pertence ao tenant ${tenantId}.`);
        }
        if (data.contactId && conv.contactId !== data.contactId) {
          throw new CrmValidationError("A conversa e o contato selecionados não correspondem.", "CONTACT_CONVERSATION_MISMATCH");
        }
        linkedContactId = conv.contactId;
        await lockContactDeals(tx, tenantId, linkedContactId);
      }

      // 5b. Validação prévia rápida: exige ao menos uma fonte de contato para criar a negociação
      if (
        !linkedContactId &&
        (!Array.isArray(data.contactIds) || data.contactIds.filter((c) => String(c || "").trim()).length === 0) &&
        !targetAccountId
      ) {
        throw new CrmDealContactRequiredError(DEAL_CREATION_CONTACT_REQUIRED_MESSAGE);
      }

      // 6. Validação do Vendedor / Operador responsável no tenant (se fornecido)
      const assignedOpId = data.operatorId !== undefined ? data.operatorId : (data.ownerId !== undefined ? data.ownerId : operatorId);
      if (assignedOpId) {
        const [op] = await tx
          .select({ id: operators.id })
          .from(operators)
          .where(and(eq(operators.id, assignedOpId), eq(operators.tenantId, tenantId)))
          .limit(1);

        if (!op) {
          throw new CrmCrossTenantError(`O operador responsável (${assignedOpId}) não pertence ao tenant ${tenantId}.`);
        }
      }

      // Tratamento de valor: null não vira "0.00", zero real vira "0.00"
      let dealValue: string | null = null;
      if (data.value !== undefined && data.value !== null && data.value !== "") {
        const parsedNum = parseMoneyValue(data.value);
        if (isNaN(parsedNum)) {
          throw new CrmValidationError("Valor da negociação inválido.", "INVALID_VALUE");
        }
        dealValue = parsedNum.toFixed(2);
      }

      const dealId = `deal-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

      // 6b. Resolução canônica de Atribuição de Marketing e Setor (Origem / Atual)
      const resolvedAttribution = data.preserveExplicitAttribution
        ? {
            entryChannel: data.entryChannel ?? (data.marketingOrigin ? "rd_webhook" : null),
            source: data.source || null,
            campaign: data.campaign || null,
            utmSource: data.utmSource || null,
            utmMedium: data.utmMedium || null,
            utmCampaign: data.utmCampaign || null,
            utmContent: data.utmContent || null,
            utmTerm: data.utmTerm || null,
            clickId: data.clickId || null,
            landingPage: data.landingPage || null,
          }
        : data.marketingOrigin
          ? {
              entryChannel: data.entryChannel || "rd_webhook",
              source:
                normalizeRdDealSource({
                  explicitSource: data.source || null,
                  utmSource: data.utmSource || null,
                  utmMedium: data.utmMedium || null,
                  utmCampaign: data.utmCampaign || null,
                  clickId: data.clickId || null,
                  landingPage: data.landingPage || null,
                  entryChannel: data.entryChannel || "rd_webhook",
                }) ||
                data.source ||
                "Não informada",
              campaign: data.campaign || null,
              utmSource: data.utmSource || null,
              utmMedium: data.utmMedium || null,
              utmCampaign: data.utmCampaign || null,
              utmContent: data.utmContent || null,
              utmTerm: data.utmTerm || null,
              clickId: data.clickId || null,
              landingPage: data.landingPage || null,
            }
          : await resolveInheritedMarketingAttribution(tx, tenantId, {
              contactId: linkedContactId,
              conversationId: data.conversationId || null,
              explicitSource: data.source || null,
              explicitCampaign: data.campaign || null,
              explicitEntryChannel: data.entryChannel || null,
              utmSource: data.utmSource || null,
              utmMedium: data.utmMedium || null,
              utmCampaign: data.utmCampaign || null,
              utmContent: data.utmContent || null,
              utmTerm: data.utmTerm || null,
              clickId: data.clickId || null,
              landingPage: data.landingPage || null,
            });

      let sectorCtx = {
        pipelineName: null as string | null,
        stageName: null as string | null,
        stageIsWin: false,
        stageIsLoss: false,
        operatorDivision: null as string | null,
        operatorSectorNames: [] as string[],
      };
      try {
        sectorCtx = await loadDealSectorResolutionContext(
          tx,
          tenantId,
          data.pipelineId,
          data.stageId,
          assignedOpId || null,
        );
      } catch {
        // Ignora caso em mocks parciais de testes unitários
      }

      const titleIsTest = isTestEntityTitle(data.title);
      const initialSector = resolveDealCurrentSector({
        isTest: data.isTest ?? titleIsTest,
        isLegacy: data.isLegacy,
        explicitSector: data.sector || null,
        pipelineId: data.pipelineId,
        pipelineName: sectorCtx.pipelineName,
        stageId: data.stageId,
        stageName: sectorCtx.stageName,
        operatorDivision: sectorCtx.operatorDivision,
        operatorSectorNames: sectorCtx.operatorSectorNames,
        customFields: dealCustomFields,
      });
      const finalIsTest =
        data.isTest !== undefined ? Boolean(data.isTest) : titleIsTest || initialSector === "teste";
      const initialWon = isEffectiveCommercialWin({
        status: "open",
        stageIsWin: sectorCtx.stageIsWin,
        stageName: sectorCtx.stageName,
        sectorCurrent: initialSector,
      });

      // Auto-registra Fonte e Campanha no catálogo do tenant se forem novas opções
      try {
        if (resolvedAttribution.source && resolvedAttribution.source !== "manual") {
          await ensureCatalogOption(tenantId, "source", resolvedAttribution.source, tx);
        }
        if (resolvedAttribution.campaign) {
          await ensureCatalogOption(tenantId, "campaign", resolvedAttribution.campaign, tx);
        }
      } catch {
        // Ignora falha de catálogo em mocks de teste
      }

      // Modalidade Pós-Venda / Suporte Técnico: protocolo atômico, prioridade e prazo SLA inicial
      const serviceInit = await resolveServiceDealInitializationInTx(tx, {
        tenantId,
        pipelineId: data.pipelineId,
        stageId: data.stageId,
        now,
        explicitServicePriority: data.servicePriority,
        explicitSlaDueAt: data.slaDueAt ?? null,
        pipelineHint: pipeline,
        dealStatus: initialWon ? "won" : "open",
      });
      const generatedProtocolNumber = serviceInit.protocolNumber;
      const initialServicePriority = serviceInit.servicePriority;
      const initialSlaDueAt = serviceInit.slaDueAt;

      // 7. Inserção do Deal
      const [deal] = await tx
        .insert(crmDeals)
        .values({
          id: dealId,
          tenantId,
          title: data.title.trim(),
          accountId: targetAccountId,
          pipelineId: data.pipelineId,
          originalPipelineId: data.pipelineId,
          stageId: data.stageId,
          status: "open",
          value: dealValue,
          currency: data.currency || "BRL",
          expectedCloseDate: data.expectedCloseDate || null,
          operatorId: assignedOpId || null,
          source: resolvedAttribution.source,
          campaign: resolvedAttribution.campaign,
          entryChannel: resolvedAttribution.entryChannel,
          utmSource: resolvedAttribution.utmSource,
          utmMedium: resolvedAttribution.utmMedium,
          utmCampaign: resolvedAttribution.utmCampaign,
          utmContent: resolvedAttribution.utmContent,
          utmTerm: resolvedAttribution.utmTerm,
          clickId: resolvedAttribution.clickId,
          landingPage: resolvedAttribution.landingPage,
          sectorOrigin: initialSector,
          sectorCurrent: initialSector,
          wonAt: initialWon ? now : null,
          closedAt: initialWon ? now : null,
          protocolNumber: generatedProtocolNumber,
          servicePriority: initialServicePriority,
          slaDueAt: initialSlaDueAt,
          originDealId: data.originDealId || null,
          isLegacy: Boolean(data.isLegacy),
          isTest: finalIsTest,
          rating: data.rating ?? 0,
          customFields: dealCustomFields,
          version: 1,
          lastActivityAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      if (linkedContactId && !finalIsTest) {
        try {
          await tx
            .update(contacts)
            .set({ sectorOrigin: initialSector })
            .where(
              and(
                eq(contacts.tenantId, tenantId),
                eq(contacts.id, linkedContactId),
                sql`${contacts.sectorOrigin} IS NULL`,
              ),
            );
        } catch {
          // Ignora em mocks parciais
        }
      }

      // 8. Evento de auditoria imutável na mesma transação
      await this.logDealEvent(
        tenantId,
        dealId,
        "created",
        data.marketingOrigin ? null : operatorId,
        {
          title: deal.title,
          pipelineId: deal.pipelineId,
          stageId: deal.stageId,
          value: deal.value,
          ...(data.marketingOrigin ? { actorName: "RD Marketing", actorType: "rd_marketing" } : {}),
          ...(data.excludeFromRodizio ? { excludeFromRodizio: true } : {}),
          ...(data.createdOrigin ? { origin: data.createdOrigin } : {}),
        },
        tx
      );

      // 9. Se informada nota inicial, registra atividade tipo note na mesma transação
      if (data.initialNote && data.initialNote.trim()) {
        await tx.insert(crmDealActivities).values({
          id: `act-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          tenantId,
          dealId,
          type: "note",
          title: data.marketingOrigin ? "Nota inicial (RD Marketing)" : "Nota inicial",
          description: data.initialNote.trim(),
          status: "completed",
          operatorId: data.marketingOrigin ? null : (operatorId || assignedOpId || null),
          assignedToOperatorId: assignedOpId || null,
          completedAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }

      // 10. Se informado um contato, cria o vínculo participante na mesma transação
      if (linkedContactId) {
        await tx.insert(crmDealContacts).values({
          id: `dc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          tenantId,
          dealId,
          contactId: linkedContactId,
          role: "buyer",
          isPrimary: true,
          createdAt: now,
        });
      }

      // 11. Vincula conversa de origem e demais conversas existentes do contato
      const linkedConversationIds = new Set<string>();
      if (data.conversationId) {
        linkedConversationIds.add(data.conversationId);
        const linkId = `cd-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
        await tx.insert(crmConversationDeals).values({
          id: linkId,
          tenantId,
          conversationId: data.conversationId,
          dealId,
          origin: "chat",
          createdByOperatorId: operatorId,
          isActive: true,
          createdAt: now,
        });

        await this.logDealEvent(
          tenantId,
          dealId,
          "conversation_linked",
          operatorId,
          {
            conversationId: data.conversationId,
            origin: "chat",
          },
          tx
        );
      }

      if (linkedContactId) {
        const contactConvs = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(and(eq(conversations.tenantId, tenantId), eq(conversations.contactId, linkedContactId)));

        for (const conv of contactConvs) {
          if (linkedConversationIds.has(conv.id)) continue;
          linkedConversationIds.add(conv.id);
          await tx.insert(crmConversationDeals).values({
            id: `cd-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            tenantId,
            conversationId: conv.id,
            dealId,
            origin: "crm",
            createdByOperatorId: operatorId,
            isActive: true,
            createdAt: now,
          });
        }
      }

      if (Array.isArray(data.contactIds) && data.contactIds.length > 0) {
        const extraContactIds = Array.from(
          new Set(
            data.contactIds
              .map((cid) => String(cid || "").trim())
              .filter((cid) => Boolean(cid) && cid !== linkedContactId),
          ),
        );
        for (const extraContactId of extraContactIds) {
          await linkContactToDeal(tx, tenantId, extraContactId, dealId, operatorId);
        }
      }

      if (targetAccountId) await syncAccountDealContacts(tx, tenantId, dealId, targetAccountId, operatorId);

      const [firstDealParticipant] = await tx
        .select({ id: crmDealContacts.id })
        .from(crmDealContacts)
        .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, dealId)))
        .limit(1);

      if (!firstDealParticipant) {
        throw new CrmDealContactRequiredError(DEAL_CREATION_CONTACT_REQUIRED_MESSAGE);
      }

      if ((deal.status === "open" || deal.status === "paused") && linkedConversationIds.size > 0) {
        try {
          for (const convId of linkedConversationIds) {
            await getDealContext(tx, tenantId, convId, operatorId);
          }
        } catch {
          // Ignora caso em mocks parciais de testes unitários
        }
      }

      if (!data.marketingOrigin) await enqueueRdCommercial(tx, tenantId, deal, null);
      return deal;
    });

    if (executor === db) {
      this.emitUnifiedActionAudit({
        tenantId,
        operatorId,
        action: "create_deal",
        entityType: "deal",
        entityId: createdDeal.id,
        details: {
          dealId: createdDeal.id,
          title: createdDeal.title,
          pipelineId: createdDeal.pipelineId,
          stageId: createdDeal.stageId,
          operatorId: createdDeal.operatorId,
          value: createdDeal.value,
          entryChannel: createdDeal.entryChannel,
        },
      });
      void import("../webhooks/dispatcher")
        .then(({ dispatchDealWebhook }) =>
          dispatchDealWebhook(tenantId, "deal.created", {
            dealId: createdDeal.id,
            title: createdDeal.title,
            pipelineId: createdDeal.pipelineId,
            stageId: createdDeal.stageId,
            status: createdDeal.status,
            value: createdDeal.value,
            operatorId: createdDeal.operatorId,
            accountId: createdDeal.accountId,
            contactId: data.contactId ?? null,
            source: createdDeal.source,
            campaign: createdDeal.campaign,
            entryChannel: createdDeal.entryChannel,
            sectorCurrent: createdDeal.sectorCurrent,
            actorOperatorId: operatorId,
            origin: data.marketingOrigin ? "rd_marketing" : "crm",
            version: createdDeal.version,
          }),
        )
        .catch(() => {});
    }

    return createdDeal;
  }

  /**
   * Duplica uma negociação existente dentro do mesmo tenant, preservando dados comerciais,
   * empresa, contatos participantes, produtos (opcional) e campos personalizados não-únicos.
   * A cópia sempre inicia limpa em status "open", sem herdar IDs do RD, motivos de encerramento
   * ou histórico de atividades/arquivos da negociação de origem.
   */
  async duplicateDeal(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    operatorName: string,
    options: {
      title?: string;
      pipelineId?: string;
      stageId?: string;
      operatorId?: string | null;
      copyProducts?: boolean;
      authorizedOperatorId?: string;
    } = {},
    executor: Pick<typeof db, "transaction"> = db,
  ): Promise<{
    deal: CrmDeal;
    copiedContactsCount: number;
    copiedProductsCount: number;
    omittedUniqueFields: string[];
  }> {
    const duplicated = await executor.transaction(async (tx) => {
      const [original] = await tx
        .select()
        .from(crmDeals)
        .where(
          and(
            eq(crmDeals.tenantId, tenantId),
            eq(crmDeals.id, dealId),
            options.authorizedOperatorId ? eq(crmDeals.operatorId, options.authorizedOperatorId) : undefined,
          ),
        )
        .limit(1);

      if (!original) {
        throw new CrmNotFoundError("Negociação não encontrada.");
      }

      const targetPipelineId = options.pipelineId?.trim() || original.pipelineId;
      const [pipeline] = await tx
        .select({ id: crmPipelines.id })
        .from(crmPipelines)
        .where(and(eq(crmPipelines.id, targetPipelineId), eq(crmPipelines.tenantId, tenantId)))
        .limit(1);

      if (!pipeline) {
        throw new CrmCrossTenantError(`O funil informado (${targetPipelineId}) não pertence ao tenant ${tenantId}.`);
      }

      const pipelineStages = await tx
        .select({
          id: crmStages.id,
          pipelineId: crmStages.pipelineId,
          orderIndex: crmStages.orderIndex,
          isWinStage: crmStages.isWinStage,
          isLossStage: crmStages.isLossStage,
        })
        .from(crmStages)
        .where(and(eq(crmStages.pipelineId, targetPipelineId), eq(crmStages.tenantId, tenantId)))
        .orderBy(asc(crmStages.orderIndex));

      if (pipelineStages.length === 0) {
        throw new CrmValidationError("O funil selecionado não possui etapas cadastradas.", "NO_STAGES");
      }

      const requestedStageId = options.stageId?.trim() || null;
      let targetStage = requestedStageId
        ? pipelineStages.find((s) => s.id === requestedStageId)
        : undefined;

      if (requestedStageId && !targetStage) {
        throw new CrmValidationError(
          `A etapa (${requestedStageId}) não pertence ao funil informado (${targetPipelineId}).`,
          "STAGE_NOT_IN_PIPELINE",
        );
      }

      if (!targetStage) {
        const firstOpenStage =
          pipelineStages.find((s) => !s.isWinStage && !s.isLossStage) || pipelineStages[0];
        if (targetPipelineId === original.pipelineId) {
          const originalStage = pipelineStages.find((s) => s.id === original.stageId);
          targetStage =
            originalStage && !originalStage.isWinStage && !originalStage.isLossStage
              ? originalStage
              : firstOpenStage;
        } else {
          targetStage = firstOpenStage;
        }
      }

      const assignedOpId =
        options.operatorId !== undefined ? options.operatorId : original.operatorId;
      if (assignedOpId) {
        const [op] = await tx
          .select({ id: operators.id })
          .from(operators)
          .where(and(eq(operators.id, assignedOpId), eq(operators.tenantId, tenantId)))
          .limit(1);
        if (!op) {
          throw new CrmCrossTenantError(
            `O operador responsável (${assignedOpId}) não pertence ao tenant ${tenantId}.`,
          );
        }
      }

      const rawTitle = typeof options.title === "string" ? options.title.trim() : "";
      const newTitle = rawTitle || `${original.title} (Cópia)`;
      if (newTitle.length > 250) {
        throw new CrmValidationError("O título da negociação deve ter no máximo 250 caracteres.");
      }

      // Clona campos personalizados removendo apenas campos marcados como únicos (isUnique: true)
      const dealFieldDefinitions = await listCustomFields(tenantId, "deal", tx);
      const uniqueKeySet = new Set<string>();
      const omittedUniqueFields: string[] = [];
      for (const def of dealFieldDefinitions) {
        if (def.isUnique) {
          uniqueKeySet.add(def.id);
          if (def.name) uniqueKeySet.add(def.name);
        }
      }

      const rawOriginalCf =
        original.customFields && typeof original.customFields === "object" && !Array.isArray(original.customFields)
          ? (original.customFields as Record<string, unknown>)
          : {};
      const clonedCustomFields: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rawOriginalCf)) {
        if (uniqueKeySet.has(k)) {
          if (isFilled(v)) {
            const def = dealFieldDefinitions.find((d) => d.id === k || d.name === k);
            omittedUniqueFields.push(def?.name || k);
          }
          continue;
        }
        clonedCustomFields[k] = v;
      }

      let sectorCtx = {
        pipelineName: null as string | null,
        stageName: null as string | null,
        stageIsWin: Boolean(targetStage.isWinStage),
        stageIsLoss: Boolean(targetStage.isLossStage),
        operatorDivision: null as string | null,
        operatorSectorNames: [] as string[],
      };
      try {
        sectorCtx = await loadDealSectorResolutionContext(
          tx,
          tenantId,
          targetPipelineId,
          targetStage.id,
          assignedOpId || null,
        );
      } catch {
        // Ignora em mocks parciais
      }

      const finalIsTest = Boolean(original.isTest) || isTestEntityTitle(newTitle);
      const resolvedSector = resolveDealCurrentSector({
        isTest: finalIsTest,
        isLegacy: false,
        explicitSector: original.sectorCurrent || original.sectorOrigin || null,
        pipelineId: targetPipelineId,
        pipelineName: sectorCtx.pipelineName,
        stageId: targetStage.id,
        stageName: sectorCtx.stageName,
        operatorDivision: sectorCtx.operatorDivision,
        operatorSectorNames: sectorCtx.operatorSectorNames,
        customFields: clonedCustomFields,
      });

      const now = new Date();
      const newDealId = `deal-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

      const [newDeal] = await tx
        .insert(crmDeals)
        .values({
          id: newDealId,
          tenantId,
          title: newTitle,
          accountId: original.accountId,
          pipelineId: targetPipelineId,
          originalPipelineId: targetPipelineId,
          stageId: targetStage.id,
          status: "open",
          value: original.value,
          currency: original.currency || "BRL",
          expectedCloseDate: original.expectedCloseDate,
          operatorId: assignedOpId || null,
          source: original.source,
          campaign: original.campaign,
          entryChannel: original.entryChannel || "manual",
          utmSource: original.utmSource,
          utmMedium: original.utmMedium,
          utmCampaign: original.utmCampaign,
          utmContent: original.utmContent,
          utmTerm: original.utmTerm,
          clickId: original.clickId,
          landingPage: original.landingPage,
          sectorOrigin: original.sectorOrigin || resolvedSector,
          sectorCurrent: resolvedSector,
          rating: original.rating ?? 0,
          customFields: clonedCustomFields,
          version: 1,
          isLegacy: false,
          isTest: finalIsTest,
          lastActivityAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      // Copia participantes (contatos) preservando papel e contato principal
      const originContacts = await tx
        .select({
          contactId: crmDealContacts.contactId,
          role: crmDealContacts.role,
          isPrimary: crmDealContacts.isPrimary,
        })
        .from(crmDealContacts)
        .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, original.id)))
        .orderBy(desc(crmDealContacts.isPrimary), asc(crmDealContacts.createdAt));

      let copiedContactsCount = 0;
      const linkedConversationIds = new Set<string>();
      for (const participant of originContacts) {
        await lockContactDeals(tx, tenantId, participant.contactId);
        await tx
          .insert(crmDealContacts)
          .values({
            id: `dc-${crypto.randomUUID()}`,
            tenantId,
            dealId: newDealId,
            contactId: participant.contactId,
            role: participant.role || "buyer",
            isPrimary: Boolean(participant.isPrimary),
            createdAt: now,
          })
          .onConflictDoNothing();
        copiedContactsCount++;

        const contactConvs = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.tenantId, tenantId),
              eq(conversations.contactId, participant.contactId),
            ),
          );
        for (const conv of contactConvs) {
          linkedConversationIds.add(conv.id);
          await syncConversationDeals(tx, tenantId, conv.id, participant.contactId, operatorId);
        }
      }

      // Fallback seguro apenas quando a negociação legada não tinha participantes diretos
      if (copiedContactsCount === 0 && original.accountId) {
        await syncAccountDealContacts(tx, tenantId, newDealId, original.accountId, operatorId);
        const syncedContacts = await tx
          .select({ id: crmDealContacts.id })
          .from(crmDealContacts)
          .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, newDealId)));
        copiedContactsCount = syncedContacts.length;
      }

      if (copiedContactsCount === 0) {
        throw new CrmDealContactRequiredError(
          "Esta negociação está sem contato cadastrado. Vincule um contato antes de duplicá-la.",
        );
      }

      // Copia produtos / itens vinculados quando habilitado (padrão: true)
      let copiedProductsCount = 0;
      if (options.copyProducts !== false) {
        const originProducts = await tx
          .select()
          .from(crmDealProducts)
          .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, original.id)))
          .orderBy(asc(crmDealProducts.createdAt));

        if (originProducts.length > 0) {
          await tx.insert(crmDealProducts).values(
            originProducts.map((prod) => ({
              id: `dp-${crypto.randomUUID()}`,
              tenantId,
              dealId: newDealId,
              productId: prod.productId,
              name: prod.name,
              quantity: prod.quantity,
              unitPrice: prod.unitPrice,
              discountPercent: prod.discountPercent,
              totalPrice: prod.totalPrice,
              notes: prod.notes,
              createdAt: now,
            })),
          );
          copiedProductsCount = originProducts.length;
        }
      }

      // Eventos de auditoria na cópia e na negociação original
      await this.logDealEvent(
        tenantId,
        newDealId,
        "created",
        operatorId,
        {
          title: newDeal.title,
          pipelineId: newDeal.pipelineId,
          stageId: newDeal.stageId,
          value: newDeal.value,
          duplicatedFromDealId: original.id,
          duplicatedFromTitle: original.title,
          copiedProductsCount,
          copiedContactsCount,
        },
        tx,
      );

      await this.logDealEvent(
        tenantId,
        original.id,
        "deal_duplicated",
        operatorId,
        {
          duplicatedDealId: newDealId,
          duplicatedTitle: newDeal.title,
          pipelineId: newDeal.pipelineId,
          stageId: newDeal.stageId,
        },
        tx,
      );

      await tx.insert(crmActionHistory).values({
        id: crypto.randomUUID(),
        tenantId,
        operatorId,
        operatorName,
        action: "duplicate_deal",
        entityType: "deal",
        itemCount: 1,
        details: {
          sourceDealId: original.id,
          sourceTitle: original.title,
          deals: [{ id: newDeal.id, title: newDeal.title }],
          copiedProductsCount,
          copiedContactsCount,
        },
      });

      if (linkedConversationIds.size > 0) {
        try {
          for (const convId of linkedConversationIds) {
            await getDealContext(tx, tenantId, convId, operatorId);
          }
        } catch {
          // Ignora caso em mocks parciais
        }
      }

      await enqueueRdCommercial(tx, tenantId, newDeal, null);

      return {
        deal: newDeal,
        copiedContactsCount,
        copiedProductsCount,
        omittedUniqueFields,
      };
    });

    if (executor === db) {
      void import("../webhooks/dispatcher")
        .then(({ dispatchDealWebhook }) =>
          dispatchDealWebhook(tenantId, "deal.created", {
            dealId: duplicated.deal.id,
            title: duplicated.deal.title,
            pipelineId: duplicated.deal.pipelineId,
            stageId: duplicated.deal.stageId,
            status: duplicated.deal.status,
            value: duplicated.deal.value,
            operatorId: duplicated.deal.operatorId,
            accountId: duplicated.deal.accountId,
            source: duplicated.deal.source,
            campaign: duplicated.deal.campaign,
            entryChannel: duplicated.deal.entryChannel,
            sectorCurrent: duplicated.deal.sectorCurrent,
            actorOperatorId: operatorId,
            origin: "deal_duplicated",
            version: duplicated.deal.version,
          }),
        )
        .catch(() => {});
    }

    return duplicated;
  }

  /**
   * Atualiza etapa, status ou campos de uma negociação com verificação de versão (concorrência otimista),
   * validação relacional estrita (etapa pertence ao funil do deal, operador pertence ao tenant) e execução atômica.
   */
  async updateDeal(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    updates: {
      title?: string;
      pipelineId?: string;
      stageId?: string;
      status?: "open" | "won" | "lost" | "paused";
      value?: string | number | null;
      expectedCloseDate?: Date | null;
      closedAt?: Date | string | null;
      closedAtReason?: string | null;
      operatorId?: string | null;
      ownerId?: string | null;
      accountId?: string | null;
      rating?: number;
      source?: string;
      campaign?: string;
      entryChannel?: string | null;
      utmSource?: string | null;
      utmMedium?: string | null;
      utmCampaign?: string | null;
      utmContent?: string | null;
      utmTerm?: string | null;
      clickId?: string | null;
      landingPage?: string | null;
      sector?: string | null;
      isTest?: boolean;
      lossReason?: string | null;
      pausedReason?: string | null;
      winReason?: string | null;
      servicePriority?: ServicePriority | null;
      slaDueAt?: Date | null;
      resolutionOutcome?: string | null;
      isRetentionSaved?: boolean;
      csatScore?: number | null;
      csatComment?: string | null;
      expectedVersion?: number;
      customFields?: CustomFieldValues;
      transferReasonCode?: string | null;
      transferReasonText?: string | null;
      actorName?: string | null;
      skipTransferReasonCheck?: boolean;
    },
    authorizedOperatorId?: string
  ): Promise<CrmDeal> {
    type DealWebhookDiff = {
      previousPipelineId: string;
      previousStageId: string;
      previousStatus: string;
      previousOperatorId: string | null;
      changedFields: string[];
      becameWon: boolean;
      becameLost: boolean;
      isServiceMode: boolean;
      csatEnabled: boolean;
      transferReason: ValidatedManualTransferReason | null;
    };
    let webhookDiff: DealWebhookDiff | null = null;

    const updatedDeal = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId), authorizedOperatorId ? eq(crmDeals.operatorId, authorizedOperatorId) : undefined))
        .for("update")
        .limit(1);

      if (!current) {
        throw new CrmNotFoundError("Negociação não encontrada.");
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      if (updates.expectedVersion !== undefined && current.version !== updates.expectedVersion) {
        throw new CrmConcurrencyError(
          `Versão esperada ${updates.expectedVersion}, mas atual é ${current.version}`
        );
      }

      const now = new Date();
      const setPayload: Record<string, any> = {
        updatedAt: now,
        version: current.version + 1,
      };

      if (updates.title !== undefined) setPayload.title = updates.title.trim();
      if (updates.value !== undefined) {
        if (updates.value === null || updates.value === "") {
          setPayload.value = null;
        } else {
          const parsedNum = parseMoneyValue(updates.value);
          if (isNaN(parsedNum)) {
            throw new CrmValidationError("Valor da negociação inválido.", "INVALID_VALUE");
          }
          setPayload.value = parsedNum.toFixed(2);
        }
      }
      if (updates.expectedCloseDate !== undefined) setPayload.expectedCloseDate = updates.expectedCloseDate;
      if (updates.rating !== undefined) setPayload.rating = updates.rating;
      if (updates.source !== undefined) {
        setPayload.source = updates.source ? updates.source.trim() : null;
        if (setPayload.source && setPayload.source !== "manual") {
          try {
            await ensureCatalogOption(tenantId, "source", setPayload.source, tx);
          } catch {
            // Ignora falha de catálogo em mocks
          }
        }
      }
      if (updates.campaign !== undefined) {
        setPayload.campaign = updates.campaign ? updates.campaign.trim() : null;
        if (setPayload.campaign) {
          try {
            await ensureCatalogOption(tenantId, "campaign", setPayload.campaign, tx);
          } catch {
            // Ignora falha de catálogo em mocks
          }
        }
      }
      if (updates.lossReason !== undefined) {
        const normalizedLossReason = normalizeLossReasonInput(updates.lossReason);
        setPayload.lossReason = normalizedLossReason;
      }
      if (updates.pausedReason !== undefined) setPayload.pausedReason = updates.pausedReason;
      if (updates.servicePriority !== undefined) {
        setPayload.servicePriority = updates.servicePriority
          ? normalizeServicePriority(updates.servicePriority)
          : null;
      }
      if (updates.slaDueAt !== undefined) {
        setPayload.slaDueAt = updates.slaDueAt;
      }
      if (updates.resolutionOutcome !== undefined) {
        const trimmedOutcome =
          typeof updates.resolutionOutcome === "string" && updates.resolutionOutcome.trim()
            ? updates.resolutionOutcome.trim().slice(0, 160)
            : null;
        setPayload.resolutionOutcome = trimmedOutcome;
        setPayload.isRetentionSaved = isRetentionOutcome(
          trimmedOutcome,
          updates.isRetentionSaved ?? current.isRetentionSaved,
        );
      } else if (updates.isRetentionSaved !== undefined) {
        setPayload.isRetentionSaved = Boolean(updates.isRetentionSaved);
      }
      if (updates.csatScore !== undefined) {
        setPayload.csatScore = updates.csatScore;
      }
      if (updates.csatComment !== undefined) {
        setPayload.csatComment = updates.csatComment;
      }

      // Troca de Funil (Pipeline)
      let targetPipelineId = updates.pipelineId || current.pipelineId;
      const pipelineChanged = updates.pipelineId !== undefined && updates.pipelineId !== current.pipelineId;

      const dealFields = updates.customFields !== undefined || updates.stageId !== undefined || pipelineChanged
        ? await listCustomFields(tenantId, "deal", tx) : [];
      const currentCf =
        typeof current.customFields === "string"
          ? (() => {
              try {
                return JSON.parse(current.customFields) || {};
              } catch {
                return {};
              }
            })()
          : (current.customFields as CustomFieldValues) || {};

      if (updates.customFields !== undefined) {
        const sanitizedCustomFields = stripUnchangedNonActiveCustomFields(
          dealFields,
          updates.customFields,
          currentCf,
          { pipelineId: targetPipelineId },
        );
        const patch = validateFieldValues(dealFields, sanitizedCustomFields, { pipelineId: targetPipelineId });
        if (Object.keys(patch).length > 0) {
          setPayload.customFields = { ...currentCf, ...patch };
          await assertDealCustomFieldsUnique(
            tenantId,
            dealFields,
            setPayload.customFields as CustomFieldValues,
            dealId,
            tx,
          );
        }
      }

      // Validação de operador se alterado
      const targetOpId = updates.operatorId !== undefined ? updates.operatorId : updates.ownerId;
      let toOperatorName: string | null = null;
      let validatedTransferReason: ValidatedManualTransferReason | null = null;
      if (targetOpId !== undefined) {
        if (targetOpId !== null) {
          const [op] = await tx
            .select({ id: operators.id, name: operators.name })
            .from(operators)
            .where(and(eq(operators.id, targetOpId), eq(operators.tenantId, tenantId)))
            .limit(1);
          if (!op) {
            throw new CrmCrossTenantError(`O operador informado (${targetOpId}) não pertence ao tenant ${tenantId}.`);
          }
          toOperatorName = op.name;
        }
        if (targetOpId !== current.operatorId) {
          const hasTransferReasonInput = Boolean(
            (typeof updates.transferReasonCode === "string" && updates.transferReasonCode.trim()) ||
              (typeof updates.transferReasonText === "string" && updates.transferReasonText.trim()),
          );
          if (
            (!updates.skipTransferReasonCheck && isManualTransferReasonRequired(tenantId)) ||
            hasTransferReasonInput
          ) {
            const reasonCheck = validateManualTransferReason({
              reasonCode: updates.transferReasonCode,
              reasonText: updates.transferReasonText,
            });
            if (reasonCheck.ok) {
              validatedTransferReason = reasonCheck.value;
            } else if (!updates.skipTransferReasonCheck && isManualTransferReasonRequired(tenantId)) {
              throw new CrmValidationError(reasonCheck.error, reasonCheck.code);
            }
          }
        }
        setPayload.operatorId = targetOpId;
      }

      // Validação de conta compradora se alterada
      let toAccountRow: { id: string; name: string; document: string | null; type: string } | null = null;
      if (updates.accountId !== undefined) {
        if (updates.accountId !== null) {
          const [acc] = await tx
            .select({
              id: crmAccounts.id,
              name: crmAccounts.name,
              document: crmAccounts.document,
              type: crmAccounts.type,
            })
            .from(crmAccounts)
            .where(and(eq(crmAccounts.id, updates.accountId), eq(crmAccounts.tenantId, tenantId)))
            .limit(1);
          if (!acc) {
            throw new CrmCrossTenantError(`A conta informada (${updates.accountId}) não pertence ao tenant ${tenantId}.`);
          }
          toAccountRow = acc;
        }
        setPayload.accountId = updates.accountId;
      }

      let fromPipelineName: string | null = null;
      let toPipelineName: string | null = null;
      if (pipelineChanged) {
        const [targetPipe] = await tx
          .select({ id: crmPipelines.id, name: crmPipelines.name })
          .from(crmPipelines)
          .where(and(eq(crmPipelines.id, updates.pipelineId!), eq(crmPipelines.tenantId, tenantId)))
          .limit(1);

        if (!targetPipe) {
          throw new CrmCrossTenantError(`O funil informado (${updates.pipelineId}) não pertence ao tenant ${tenantId}.`);
        }
        toPipelineName = targetPipe.name;

        const [prevPipe] = await tx
          .select({ name: crmPipelines.name })
          .from(crmPipelines)
          .where(and(eq(crmPipelines.id, current.pipelineId), eq(crmPipelines.tenantId, tenantId)))
          .limit(1);
        fromPipelineName = prevPipe?.name || null;

        setPayload.pipelineId = targetPipe.id;

        // Se uma nova etapa não foi informada explicitamente, busca a primeira etapa do novo funil
        if (!updates.stageId) {
          const [firstStage] = await tx
            .select({ id: crmStages.id })
            .from(crmStages)
            .where(and(eq(crmStages.pipelineId, targetPipe.id), eq(crmStages.tenantId, tenantId)))
            .orderBy(asc(crmStages.orderIndex))
            .limit(1);

          if (firstStage) {
            updates.stageId = firstStage.id;
          }
        }
      }

      // Transição de etapa: validação se pertence ao funil de destino e tenant
      const stageChanged = (updates.stageId && updates.stageId !== current.stageId) || pipelineChanged;
      let effectiveNewStatus = updates.status;
      let fromStageName: string | null = null;
      let toStageName: string | null = null;

      if (stageChanged && updates.stageId) {
        const [stage] = await tx
          .select({
            id: crmStages.id,
            name: crmStages.name,
            pipelineId: crmStages.pipelineId,
            orderIndex: crmStages.orderIndex,
            isWinStage: crmStages.isWinStage,
            isLossStage: crmStages.isLossStage,
            requiredFields: crmStages.requiredFields,
          })
          .from(crmStages)
          .where(and(eq(crmStages.id, updates.stageId!), eq(crmStages.tenantId, tenantId)))
          .limit(1);

        if (!stage) {
          throw new CrmCrossTenantError(`A etapa informada (${updates.stageId}) não pertence ao tenant ${tenantId}.`);
        }

        if (stage.pipelineId !== targetPipelineId) {
          throw new CrmValidationError(
            `A etapa informada (${updates.stageId}) não pertence ao funil (${targetPipelineId}) da negociação.`,
            "STAGE_NOT_IN_PIPELINE"
          );
        }
        toStageName = stage.name;

        const [prevStage] = await tx
          .select({ name: crmStages.name })
          .from(crmStages)
          .where(and(eq(crmStages.id, current.stageId), eq(crmStages.tenantId, tenantId)))
          .limit(1);
        fromStageName = prevStage?.name || null;

        const pipelineStages = await tx
          .select({ id: crmStages.id, orderIndex: crmStages.orderIndex, pipelineId: crmStages.pipelineId })
          .from(crmStages)
          .where(and(eq(crmStages.pipelineId, targetPipelineId), eq(crmStages.tenantId, tenantId)));

        const stageContext: StageContext = {
          stageId: stage.id,
          orderIndex: stage.orderIndex,
          allStages: pipelineStages,
        };

        const missing = missingStageFields(
          stage.requiredFields,
          dealFields,
          (setPayload.customFields ?? current.customFields) as CustomFieldValues,
          targetPipelineId,
          stageContext,
        );
        if (missing.length) throw new CrmValidationError(`Preencha os campos exigidos pela etapa: ${missing.join(", ")}.`, "REQUIRED_STAGE_FIELDS");

        setPayload.stageId = updates.stageId;
        setPayload.lastActivityAt = now;

        // Se mover para etapa terminal e o status não foi explicitado na requisição
        if (effectiveNewStatus === undefined) {
          if (stage.isWinStage) {
            effectiveNewStatus = "won";
          } else if (stage.isLossStage) {
            effectiveNewStatus = "lost";
          } else if (current.status === "won" || current.status === "lost") {
            effectiveNewStatus = "open";
          }
        }

        // Em etapas de Fechamento (mesmo que mantenham status="open" para visibilidade no Kanban),
        // garantimos o registro da data de fechamento para contabilização de metas mensais/diárias.
        if (isCommercialWinStage(stage)) {
          setPayload.closedAt = current.closedAt ?? now;
        } else if (
          (effectiveNewStatus ?? current.status) === "open" &&
          current.closedAt !== null
        ) {
          setPayload.closedAt = null;
          setPayload.closedByOperatorId = null;
        }
      }

      // Carrega modalidade do funil alvo para aplicar regras comerciais vs Pós-Venda/Suporte
      let targetPipelineMode: PipelineMode = "commercial";
      let targetServiceConfig: PipelineServiceConfig = normalizeServiceConfig({});
      let targetPipeMeta: { mode?: string | null; serviceConfig?: unknown } | null = null;
      try {
        const [pipeMeta] = await tx
          .select({
            mode: crmPipelines.mode,
            serviceConfig: crmPipelines.serviceConfig,
          })
          .from(crmPipelines)
          .where(and(eq(crmPipelines.id, targetPipelineId), eq(crmPipelines.tenantId, tenantId)))
          .limit(1);
        if (pipeMeta) {
          targetPipeMeta = pipeMeta;
          targetPipelineMode = normalizePipelineMode(pipeMeta.mode);
          targetServiceConfig = normalizeServiceConfig(pipeMeta.serviceConfig);
        }
      } catch {
        // Ignora em mocks parciais
      }
      const isTargetServiceMode = targetPipelineMode === "service";

      // Validação de catálogo de motivo de perda (somente no modo comercial)
      if (!isTargetServiceMode && setPayload.lossReason && setPayload.lossReason !== current.lossReason) {
        try {
          const policy = await getCatalogPolicy(tenantId, "loss_reason", tx);
          if (policy.restrictByStage) {
            const contextStageId = updates.stageId || current.stageId || null;
            await validateCatalogChoice(
              tenantId,
              "loss_reason",
              setPayload.lossReason,
              current.lossReason,
              { pipelineId: targetPipelineId, stageId: contextStageId },
            );
          }
        } catch (err) {
          if (err instanceof CatalogValidationError) {
            throw new CrmValidationError(err.message, "INVALID_LOSS_REASON");
          }
        }
      }

      // Validação obrigatória de motivo de perda/cancelamento antes de marcar como lost
      const lossReasonCheck = resolveRequiredLossReason({
        currentStatus: current.status,
        currentLossReason: current.lossReason,
        nextStatus: effectiveNewStatus,
        explicitStatus: updates.status,
        incomingLossReason: updates.lossReason,
      });
      if (!lossReasonCheck.ok) {
        throw new CrmValidationError(
          isTargetServiceMode
            ? "Selecione o motivo de cancelamento/improcedência antes de encerrar o chamado."
            : lossReasonCheck.error,
          lossReasonCheck.code,
        );
      }
      if (lossReasonCheck.lossReason !== undefined) {
        setPayload.lossReason = lossReasonCheck.lossReason;
      }

      // Transição de status
      const statusChanged = effectiveNewStatus !== undefined && effectiveNewStatus !== current.status;
      let didReopenServiceDeal = false;
      if (statusChanged) {
        setPayload.status = effectiveNewStatus;
        if (effectiveNewStatus === "won" || effectiveNewStatus === "lost") {
          setPayload.closedAt = now;
          setPayload.closedByOperatorId = operatorId || null;
          if (updates.pausedReason === undefined && current.pausedReason) {
            setPayload.pausedReason = null;
          }
        } else {
          setPayload.closedAt = null;
          setPayload.closedByOperatorId = null;
        }
        setPayload.lastActivityAt = now;

        // Regras de SLA, pausa/retomada e reabertura/reincidência no modo Pós-Venda / Suporte
        if (isTargetServiceMode) {
          const slaPatch = computeSlaTransitionPatch({
            previousStatus: current.status,
            nextStatus: effectiveNewStatus!,
            slaDueAt: setPayload.slaDueAt !== undefined ? setPayload.slaDueAt : current.slaDueAt,
            slaPausedAt: current.slaPausedAt,
            slaPausedTotalSeconds: current.slaPausedTotalSeconds,
            pauseSlaOnWaiting: targetServiceConfig.pauseSlaOnWaiting,
            now,
          });
          if (slaPatch.slaDueAt !== undefined && updates.slaDueAt === undefined) {
            setPayload.slaDueAt = slaPatch.slaDueAt;
          }
          if (slaPatch.slaPausedAt !== undefined) {
            setPayload.slaPausedAt = slaPatch.slaPausedAt;
          }
          if (slaPatch.slaPausedTotalSeconds !== undefined) {
            setPayload.slaPausedTotalSeconds = slaPatch.slaPausedTotalSeconds;
          }

          if (
            (current.status === "won" || current.status === "lost") &&
            effectiveNewStatus === "open"
          ) {
            didReopenServiceDeal = true;
            setPayload.reopenCount = (current.reopenCount ?? 0) + 1;
            setPayload.lastReopenedAt = now;
            if (updates.slaDueAt === undefined) {
              const reopenSlaHours = resolveSlaDurationHours(null, targetServiceConfig);
              setPayload.slaDueAt = computeInitialSlaDueAt(now, reopenSlaHours);
            }
          }

          if (effectiveNewStatus === "won") {
            const finalOutcome =
              (setPayload.resolutionOutcome !== undefined
                ? setPayload.resolutionOutcome
                : current.resolutionOutcome) ||
              (typeof updates.winReason === "string" && updates.winReason.trim()
                ? updates.winReason.trim()
                : null);
            if (finalOutcome) {
              setPayload.resolutionOutcome = finalOutcome;
              setPayload.isRetentionSaved = isRetentionOutcome(
                finalOutcome,
                updates.isRetentionSaved ?? current.isRetentionSaved,
              );
              try {
                await ensureCatalogOption(tenantId, "resolution_outcome", finalOutcome, tx);
              } catch {
                // Ignora em mocks
              }
            }
          }
        }
      }

      // Se um card entra em um funil Pós-Venda/Suporte vindo de outro funil, inicializa protocolo,
      // prioridade e SLA inicial (preservando cards legados já existentes no mesmo funil).
      if (isTargetServiceMode && pipelineChanged) {
        const entryInit = await resolveServiceDealInitializationInTx(tx, {
          tenantId,
          pipelineId: targetPipelineId,
          stageId: updates.stageId || current.stageId,
          now,
          existingProtocolNumber: current.protocolNumber,
          existingServicePriority:
            (setPayload.servicePriority as string | null | undefined) ?? current.servicePriority,
          existingSlaDueAt:
            setPayload.slaDueAt !== undefined
              ? (setPayload.slaDueAt as Date | null)
              : current.slaDueAt,
          explicitServicePriority: updates.servicePriority,
          explicitSlaDueAt: updates.slaDueAt,
          pipelineHint: targetPipeMeta,
          dealStatus: effectiveNewStatus ?? current.status,
        });
        if (entryInit.patch.protocolNumber !== undefined) {
          setPayload.protocolNumber = entryInit.patch.protocolNumber;
        }
        if (entryInit.patch.servicePriority !== undefined) {
          setPayload.servicePriority = entryInit.patch.servicePriority;
        }
        if (entryInit.patch.slaDueAt !== undefined && updates.slaDueAt === undefined) {
          setPayload.slaDueAt = entryInit.patch.slaDueAt;
        }
      }

      // Se mudou de etapa dentro do mesmo funil 'service' enquanto aberto e a etapa destino possui SLA próprio, recalcula SLA
      if (
        isTargetServiceMode &&
        !pipelineChanged &&
        stageChanged &&
        updates.stageId &&
        updates.slaDueAt === undefined &&
        (effectiveNewStatus ?? current.status) === "open"
      ) {
        try {
          const [destStageSettings] = await tx
            .select({
              slaEnabled: crmStageSettings.slaEnabled,
              slaDuration: crmStageSettings.slaDuration,
              slaUnit: crmStageSettings.slaUnit,
            })
            .from(crmStageSettings)
            .where(
              and(
                eq(crmStageSettings.stageId, updates.stageId),
                eq(crmStageSettings.tenantId, tenantId),
              ),
            )
            .limit(1);
          if (destStageSettings?.slaEnabled && destStageSettings.slaDuration) {
            const stageHours = resolveSlaDurationHours(destStageSettings, targetServiceConfig);
            setPayload.slaDueAt = computeInitialSlaDueAt(now, stageHours);
          }
        } catch {
          // Ignora em mocks
        }
      }

      // Atualizações explícitas opcionais de UTM / canal / teste
      if (updates.entryChannel !== undefined) setPayload.entryChannel = updates.entryChannel;
      if (updates.utmSource !== undefined) setPayload.utmSource = updates.utmSource;
      if (updates.utmMedium !== undefined) setPayload.utmMedium = updates.utmMedium;
      if (updates.utmCampaign !== undefined) setPayload.utmCampaign = updates.utmCampaign;
      if (updates.utmContent !== undefined) setPayload.utmContent = updates.utmContent;
      if (updates.utmTerm !== undefined) setPayload.utmTerm = updates.utmTerm;
      if (updates.clickId !== undefined) setPayload.clickId = updates.clickId;
      if (updates.landingPage !== undefined) setPayload.landingPage = updates.landingPage;
      if (!current.originalPipelineId) {
        setPayload.originalPipelineId = current.pipelineId;
      }

      // Governança de Setor (sector_origin travado no 1º setor comercial + sector_current dinâmico) e Datas de Ganho/Perda
      const finalPipelineId = (setPayload.pipelineId ?? current.pipelineId) as string;
      const finalStageId = (setPayload.stageId ?? current.stageId) as string;
      const finalOperatorId =
        setPayload.operatorId !== undefined ? setPayload.operatorId : current.operatorId;
      const finalTitle = (setPayload.title ?? current.title) as string;
      const finalStatus = (setPayload.status ?? current.status) as string;

      let resolvedStageIsWin = false;
      let resolvedStageName: string | null = toStageName;
      let nextSectorCurrent = (current.sectorCurrent as string | null) || null;

      const needsSectorRecompute =
        pipelineChanged ||
        Boolean(stageChanged) ||
        targetOpId !== undefined ||
        updates.sector !== undefined ||
        updates.isTest !== undefined ||
        updates.title !== undefined ||
        !current.sectorCurrent;

      try {
        const sectorCtx = await loadDealSectorResolutionContext(
          tx,
          tenantId,
          finalPipelineId,
          finalStageId,
          finalOperatorId,
        );
        resolvedStageIsWin = sectorCtx.stageIsWin;
        resolvedStageName = sectorCtx.stageName || toStageName;

        const effectiveIsTest =
          updates.isTest !== undefined
            ? Boolean(updates.isTest)
            : updates.title !== undefined
              ? isTestEntityTitle(finalTitle) || sectorCtx.pipelineName === "FUNIL DE TESTES"
              : Boolean(current.isTest);

        if (updates.isTest !== undefined || updates.title !== undefined) {
          setPayload.isTest = effectiveIsTest;
        }

        if (needsSectorRecompute) {
          const computedSector = resolveDealCurrentSector({
            isTest: effectiveIsTest,
            isLegacy: Boolean(current.isLegacy),
            explicitSector: updates.sector !== undefined ? updates.sector : null,
            pipelineId: finalPipelineId,
            pipelineName: sectorCtx.pipelineName,
            stageId: finalStageId,
            stageName: resolvedStageName,
            operatorDivision: sectorCtx.operatorDivision,
            operatorSectorNames: sectorCtx.operatorSectorNames,
            customFields: (setPayload.customFields ?? currentCf) as Record<string, unknown>,
          });
          nextSectorCurrent = computedSector;
          setPayload.sectorCurrent = computedSector;
          setPayload.sectorOrigin = computeLockedSectorOrigin(current.sectorOrigin, computedSector);
        }
      } catch {
        // Ignora em mocks parciais de testes unitários
      }

      const effectiveWin = isEffectiveCommercialWin({
        status: finalStatus,
        stageIsWin: resolvedStageIsWin,
        stageName: resolvedStageName,
        sectorCurrent: nextSectorCurrent,
      });

      let explicitClosedAt: Date | undefined;
      if (updates.closedAt !== undefined) {
        if (updates.closedAt === null) {
          throw new CrmValidationError(
            "A data de fechamento não pode ser removida manualmente em uma negociação encerrada.",
            "INVALID_CLOSED_AT",
          );
        }
        try {
          explicitClosedAt = parseDealClosedAtInput(updates.closedAt, now);
        } catch (err) {
          if (err instanceof DealClosedAtValidationError) {
            throw new CrmValidationError(err.message, err.code);
          }
          throw err;
        }
      }

      let resolvedClosure: { closedAt?: Date | null; wonAt?: Date | null; lostAt?: Date | null };
      try {
        resolvedClosure = resolveDealClosureTimestamps({
          finalStatus,
          effectiveWin,
          explicitClosedAt,
          currentClosedAt: current.closedAt ? new Date(current.closedAt) : null,
          currentWonAt: current.wonAt ? new Date(current.wonAt) : null,
          currentLostAt: current.lostAt ? new Date(current.lostAt) : null,
          pendingClosedAt: setPayload.closedAt !== undefined ? setPayload.closedAt : undefined,
          now,
        });
      } catch (err) {
        if (err instanceof DealClosedAtValidationError) {
          throw new CrmValidationError(err.message, err.code);
        }
        throw err;
      }

      if (resolvedClosure.closedAt !== undefined) setPayload.closedAt = resolvedClosure.closedAt;
      if (resolvedClosure.wonAt !== undefined) setPayload.wonAt = resolvedClosure.wonAt;
      if (resolvedClosure.lostAt !== undefined) setPayload.lostAt = resolvedClosure.lostAt;

      const [updated] = await tx
        .update(crmDeals)
        .set(setPayload)
        .where(
          and(
            eq(crmDeals.id, dealId),
            eq(crmDeals.tenantId, tenantId),
            eq(crmDeals.version, current.version)
          )
        )
        .returning();

      if (!updated) {
        throw new CrmConcurrencyError("Falha de concorrência ao atualizar a negociação.");
      }

      if (updates.accountId) await syncAccountDealContacts(tx, tenantId, dealId, updates.accountId, operatorId);

      // Auditoria de mudanças dentro da transação
      if (setPayload.title !== undefined && setPayload.title !== current.title) {
        await this.logDealEvent(
          tenantId,
          dealId,
          "title_changed",
          operatorId,
          {
            fromTitle: current.title,
            toTitle: setPayload.title,
          },
          tx
        );
      }

      if (setPayload.value !== undefined && setPayload.value !== current.value) {
        await this.logDealEvent(
          tenantId,
          dealId,
          "value_changed",
          operatorId,
          {
            previousValue: current.value,
            newValue: setPayload.value,
            reason: "manual",
          },
          tx
        );
      }

      if (setPayload.rating !== undefined && setPayload.rating !== current.rating) {
        await this.logDealEvent(
          tenantId,
          dealId,
          "rating_changed",
          operatorId,
          {
            fromRating: current.rating,
            toRating: setPayload.rating,
          },
          tx
        );
      }

      if (setPayload.operatorId !== undefined && setPayload.operatorId !== current.operatorId) {
        let fromOperatorName: string | null = null;
        if (current.operatorId) {
          const [prevOp] = await tx
            .select({ name: operators.name })
            .from(operators)
            .where(and(eq(operators.id, current.operatorId), eq(operators.tenantId, tenantId)))
            .limit(1);
          fromOperatorName = prevOp?.name || null;
        }
        let resolvedActorName: string | null =
          typeof updates.actorName === "string" && updates.actorName.trim()
            ? updates.actorName.trim()
            : null;
        if (!resolvedActorName && operatorId) {
          const [actorOp] = await tx
            .select({ name: operators.name })
            .from(operators)
            .where(and(eq(operators.id, operatorId), eq(operators.tenantId, tenantId)))
            .limit(1);
          resolvedActorName = actorOp?.name || null;
        }
        await this.logDealEvent(
          tenantId,
          dealId,
          "owner_changed",
          operatorId,
          {
            fromOperatorId: current.operatorId,
            fromOperatorName,
            toOperatorId: setPayload.operatorId,
            toOperatorName,
            ...(resolvedActorName ? { actorName: resolvedActorName } : {}),
            ...(validatedTransferReason
              ? {
                  transferReasonCode: validatedTransferReason.reasonCode,
                  transferReasonLabel: validatedTransferReason.reasonLabel,
                  transferReasonText: validatedTransferReason.reasonText,
                  transferReason: validatedTransferReason.formattedReason,
                  reason: validatedTransferReason.formattedReason,
                }
              : {}),
          },
          tx
        );
      }

      if (setPayload.expectedCloseDate !== undefined) {
        const fromDate = current.expectedCloseDate
          ? new Date(current.expectedCloseDate).toISOString().slice(0, 10)
          : null;
        const toDate = setPayload.expectedCloseDate
          ? new Date(setPayload.expectedCloseDate).toISOString().slice(0, 10)
          : null;
        if (fromDate !== toDate) {
          await this.logDealEvent(
            tenantId,
            dealId,
            "expected_close_date_changed",
            operatorId,
            {
              fromDate,
              toDate,
            },
            tx
          );
        }
      }

      if (explicitClosedAt !== undefined) {
        const fromIso = current.closedAt ? new Date(current.closedAt).toISOString() : null;
        const toIso = explicitClosedAt.toISOString();
        if (fromIso !== toIso) {
          await this.logDealEvent(
            tenantId,
            dealId,
            "closed_at_changed",
            operatorId,
            {
              fromDate: formatDateKeySaoPaulo(current.closedAt),
              toDate: formatDateKeySaoPaulo(explicitClosedAt),
              fromIso,
              toIso,
              previousWonAt: current.wonAt ? new Date(current.wonAt).toISOString() : null,
              previousLostAt: current.lostAt ? new Date(current.lostAt).toISOString() : null,
              reason: updates.closedAtReason?.trim() || null,
            },
            tx
          );
        }
      }

      if (
        setPayload.source !== undefined &&
        (setPayload.source || null) !== (current.source || null)
      ) {
        await this.logDealEvent(
          tenantId,
          dealId,
          "source_changed",
          operatorId,
          {
            fromSource: current.source || null,
            toSource: setPayload.source || null,
          },
          tx
        );
      }

      if (
        setPayload.campaign !== undefined &&
        (setPayload.campaign || null) !== (current.campaign || null)
      ) {
        await this.logDealEvent(
          tenantId,
          dealId,
          "campaign_changed",
          operatorId,
          {
            fromCampaign: current.campaign || null,
            toCampaign: setPayload.campaign || null,
          },
          tx
        );
      }

      if (setPayload.accountId !== undefined && setPayload.accountId !== current.accountId) {
        let fromAccName: string | null = null;
        if (current.accountId) {
          const [prevAcc] = await tx
            .select({ name: crmAccounts.name })
            .from(crmAccounts)
            .where(and(eq(crmAccounts.id, current.accountId), eq(crmAccounts.tenantId, tenantId)))
            .limit(1);
          fromAccName = prevAcc?.name || null;
        }

        if (!current.accountId && toAccountRow) {
          await this.logDealEvent(
            tenantId,
            dealId,
            "account_linked",
            operatorId,
            {
              accountId: toAccountRow.id,
              accountName: toAccountRow.name,
              accountDocument: toAccountRow.document,
              accountType: toAccountRow.type,
            },
            tx
          );
        } else if (current.accountId && !toAccountRow) {
          await this.logDealEvent(
            tenantId,
            dealId,
            "account_unlinked",
            operatorId,
            {
              accountId: current.accountId,
              accountName: fromAccName,
              fromAccountId: current.accountId,
              fromAccountName: fromAccName,
            },
            tx
          );
        } else if (current.accountId && toAccountRow) {
          await this.logDealEvent(
            tenantId,
            dealId,
            "account_changed",
            operatorId,
            {
              fromAccountId: current.accountId,
              fromAccountName: fromAccName,
              toAccountId: toAccountRow.id,
              toAccountName: toAccountRow.name,
              accountId: toAccountRow.id,
              accountName: toAccountRow.name,
              accountDocument: toAccountRow.document,
            },
            tx
          );
        }
      }

      if (updates.customFields !== undefined) {
        const cfDiffs = diffCustomFieldValues(
          dealFields,
          currentCf,
          setPayload.customFields as Record<string, unknown>,
        );
        if (cfDiffs.length > 0) {
          await this.logDealEvent(
            tenantId,
            dealId,
            "custom_fields_changed",
            operatorId,
            {
              changes: cfDiffs,
            },
            tx
          );
        }
      }

      if (pipelineChanged) {
        await this.logDealEvent(
          tenantId,
          dealId,
          "pipeline_changed",
          operatorId,
          {
            fromPipelineId: current.pipelineId,
            fromPipelineName,
            toPipelineId: targetPipelineId,
            toPipelineName,
            fromStageId: current.stageId,
            fromStageName,
            toStageId: updates.stageId || current.stageId,
            toStageName,
          },
          tx
        );
      }

      if (stageChanged && updates.stageId) {
        await this.logDealEvent(
          tenantId,
          dealId,
          "stage_changed",
          operatorId,
          {
            fromStageId: current.stageId,
            fromStageName,
            toStageId: updates.stageId,
            toStageName,
          },
          tx
        );
      }

      if (statusChanged) {
        await this.logDealEvent(
          tenantId,
          dealId,
          didReopenServiceDeal ? "deal_reopened" : "status_changed",
          operatorId,
          {
            fromStatus: current.status,
            toStatus: effectiveNewStatus,
            lossReason: updates.lossReason ?? null,
            pausedReason: updates.pausedReason ?? null,
            winReason: updates.winReason ?? null,
            resolutionOutcome: setPayload.resolutionOutcome ?? current.resolutionOutcome ?? null,
            isRetentionSaved: Boolean(setPayload.isRetentionSaved ?? current.isRetentionSaved),
            reopenCount: didReopenServiceDeal ? (setPayload.reopenCount ?? 1) : undefined,
          },
          tx
        );
      }

      if (statusChanged) {
        await enqueueRdCommercial(tx, tenantId, updated, current.status);
        if (effectiveNewStatus === "won" || effectiveNewStatus === "lost") {
          import("../audit-service")
            .then(({ auditService }) =>
              auditService.enqueueDealConversationsForAudit({
                tenantId,
                dealId,
                operatorId: updated.operatorId || operatorId,
              }),
            )
            .catch(() => {});
        }
      }

      const changedFields: string[] = [];
      if (setPayload.title !== undefined && setPayload.title !== current.title) changedFields.push("title");
      if (setPayload.value !== undefined && setPayload.value !== current.value) changedFields.push("value");
      if (setPayload.rating !== undefined && setPayload.rating !== current.rating) changedFields.push("rating");
      if (setPayload.operatorId !== undefined && setPayload.operatorId !== current.operatorId) changedFields.push("operatorId");
      if (setPayload.expectedCloseDate !== undefined) changedFields.push("expectedCloseDate");
      if (explicitClosedAt !== undefined) changedFields.push("closedAt");
      if (setPayload.source !== undefined && (setPayload.source || null) !== (current.source || null)) changedFields.push("source");
      if (setPayload.campaign !== undefined && (setPayload.campaign || null) !== (current.campaign || null)) changedFields.push("campaign");
      if (setPayload.accountId !== undefined && setPayload.accountId !== current.accountId) changedFields.push("accountId");
      if (updates.customFields !== undefined) changedFields.push("customFields");
      if (pipelineChanged) changedFields.push("pipelineId");
      if (stageChanged) changedFields.push("stageId");
      if (statusChanged) changedFields.push("status");

      webhookDiff = {
        previousPipelineId: current.pipelineId,
        previousStageId: current.stageId,
        previousStatus: current.status,
        previousOperatorId: current.operatorId,
        changedFields,
        becameWon:
          (statusChanged && effectiveNewStatus === "won") ||
          (current.wonAt === null && updated.wonAt !== null),
        becameLost: statusChanged && effectiveNewStatus === "lost",
        isServiceMode: isTargetServiceMode,
        csatEnabled: Boolean(targetServiceConfig.csatEnabled),
        transferReason: validatedTransferReason,
      };

      return updated;
    });

    const diff = webhookDiff as DealWebhookDiff | null;
    if (diff) {
      const baseDealPayload = {
        dealId: updatedDeal.id,
        title: updatedDeal.title,
        pipelineId: updatedDeal.pipelineId,
        stageId: updatedDeal.stageId,
        status: updatedDeal.status,
        value: updatedDeal.value,
        operatorId: updatedDeal.operatorId,
        accountId: updatedDeal.accountId,
        source: updatedDeal.source,
        campaign: updatedDeal.campaign,
        entryChannel: updatedDeal.entryChannel,
        sectorCurrent: updatedDeal.sectorCurrent,
        previousPipelineId: diff.previousPipelineId,
        previousStageId: diff.previousStageId,
        previousStatus: diff.previousStatus,
        previousOperatorId: diff.previousOperatorId,
        changedFields: diff.changedFields,
        lossReason: updatedDeal.lossReason ?? null,
        winReason: updates.winReason ?? null,
        pausedReason: updatedDeal.pausedReason ?? null,
        actorOperatorId: operatorId,
        origin: "crm",
        version: updatedDeal.version,
      };

      this.emitUnifiedActionAudit({
        tenantId,
        operatorId,
        action: diff.becameWon
          ? "mark_deal_won"
          : diff.becameLost
            ? "mark_deal_lost"
            : "update_deal",
        entityType: "deal",
        entityId: updatedDeal.id,
        details: {
          dealId: updatedDeal.id,
          title: updatedDeal.title,
          pipelineId: updatedDeal.pipelineId,
          stageId: updatedDeal.stageId,
          status: updatedDeal.status,
          operatorId: updatedDeal.operatorId,
          previousPipelineId: diff.previousPipelineId,
          previousStageId: diff.previousStageId,
          previousStatus: diff.previousStatus,
          previousOperatorId: diff.previousOperatorId,
          changedFields: diff.changedFields,
          lossReason: updatedDeal.lossReason ?? null,
          ...(diff.transferReason
            ? {
                transferReasonCode: diff.transferReason.reasonCode,
                transferReasonLabel: diff.transferReason.reasonLabel,
                transferReasonText: diff.transferReason.reasonText,
                transferReason: diff.transferReason.formattedReason,
              }
            : {}),
        },
      });

      void Promise.all([
        import("../webhooks/dispatcher"),
        this.buildDealWebhookEnrichment(tenantId, updatedDeal, false),
      ])
        .then(([{ dispatchDealWebhook }, enrichment]) => {
          const enrichedPayload = { ...baseDealPayload, ...enrichment };
          void dispatchDealWebhook(tenantId, "deal.updated", enrichedPayload).catch(() => {});
          if (diff.becameWon) {
            void dispatchDealWebhook(tenantId, "deal.won", enrichedPayload).catch(() => {});
          }
          if (diff.becameLost) {
            void dispatchDealWebhook(tenantId, "deal.lost", enrichedPayload).catch(() => {});
          }
        })
        .catch(() => {});

      const reevalTriggers: Array<"value_changed" | "owner_changed" | "deal_won"> = [];
      if (diff.changedFields.includes("value")) reevalTriggers.push("value_changed");
      if (diff.changedFields.includes("operatorId")) reevalTriggers.push("owner_changed");
      if (diff.becameWon) reevalTriggers.push("deal_won");

      if (reevalTriggers.length > 0) {
        void import("../marketing/cwr-classification-reeval")
          .then(({ scheduleCwrClassificationReeval }) => {
            for (const trigger of reevalTriggers) {
              void scheduleCwrClassificationReeval(tenantId, updatedDeal.id, trigger, {
                actorOperatorId: operatorId,
                origin: "crm",
              }).catch(() => {});
            }
          })
          .catch(() => {});
      }

      if (
        diff.becameWon &&
        diff.isServiceMode &&
        diff.csatEnabled &&
        updatedDeal.status === "won" &&
        updatedDeal.resolutionOutcome !== "Finalizado (histórico)"
      ) {
        void import("./service-csat-engine")
          .then(({ maybeDispatchServiceCsatOnClose }) =>
            maybeDispatchServiceCsatOnClose({
              tenantId,
              dealId: updatedDeal.id,
              operatorId,
            }),
          )
          .catch((csatErr) =>
            console.warn("[CRM/ServiceCSAT] Falha não-bloqueante ao disparar CSAT:", csatErr),
          );
      }
    }

    return updatedDeal;
  }

  /**
   * Gera uma oportunidade comercial vinculada (`originDealId`) a partir de um chamado
   * de Pós-Venda / Suporte Técnico, copiando empresa, contatos e conversa ativa.
   */
  async convertServiceDealToCommercial(
    tenantId: string,
    sourceDealId: string,
    operatorId: string | null,
    params: {
      targetPipelineId: string;
      targetStageId?: string;
      title?: string;
      operatorId?: string;
      note?: string;
      value?: string | number | null;
    },
  ): Promise<CrmDeal> {
    const [sourceDeal] = await db
      .select()
      .from(crmDeals)
      .where(and(eq(crmDeals.id, sourceDealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!sourceDeal) {
      throw new CrmNotFoundError("Chamado de origem não encontrado.");
    }

    const targetPipeline = await this.getPipelineById(tenantId, params.targetPipelineId);
    const chosenStage = params.targetStageId
      ? targetPipeline.stages.find((s) => s.id === params.targetStageId)
      : targetPipeline.stages[0];
    if (!chosenStage) {
      throw new CrmValidationError("Etapa de destino não encontrada no funil selecionado.");
    }

    const [sourceContacts, sourceConvs] = await Promise.all([
      db
        .select({ contactId: crmDealContacts.contactId, isPrimary: crmDealContacts.isPrimary })
        .from(crmDealContacts)
        .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, sourceDealId)))
        .orderBy(desc(crmDealContacts.isPrimary)),
      db
        .select({ conversationId: crmConversationDeals.conversationId })
        .from(crmConversationDeals)
        .where(
          and(
            eq(crmConversationDeals.tenantId, tenantId),
            eq(crmConversationDeals.dealId, sourceDealId),
            eq(crmConversationDeals.isActive, true),
          ),
        )
        .limit(1),
    ]);

    const contactIds = sourceContacts.map((c) => c.contactId).filter(Boolean);
    const primaryContactId = contactIds[0];
    const primaryConvId = sourceConvs[0]?.conversationId;

    const protocolTag = sourceDeal.protocolNumber ? `[${sourceDeal.protocolNumber}] ` : "";
    const newTitle =
      params.title && params.title.trim()
        ? params.title.trim()
        : `${protocolTag}Oportunidade Pós-Venda — ${sourceDeal.title}`.slice(0, 180);

    const created = await this.createDeal(tenantId, operatorId, {
      title: newTitle,
      pipelineId: targetPipeline.id,
      stageId: chosenStage.id,
      accountId: sourceDeal.accountId || undefined,
      contactId: primaryContactId,
      contactIds,
      conversationId: primaryConvId,
      operatorId: params.operatorId || operatorId || sourceDeal.operatorId || null,
      value: params.value ?? null,
      source: "Pós-Venda / Suporte",
      originDealId: sourceDeal.id,
      initialNote:
        params.note && params.note.trim()
          ? `Oportunidade gerada a partir do chamado ${sourceDeal.protocolNumber || sourceDeal.title}: ${params.note.trim()}`
          : `Oportunidade comercial gerada a partir do atendimento Pós-Venda ${sourceDeal.protocolNumber || sourceDeal.title}.`,
    });

    await this.logDealEvent(tenantId, sourceDeal.id, "commercial_opportunity_generated", operatorId, {
      generatedDealId: created.id,
      generatedDealTitle: created.title,
      targetPipelineId: targetPipeline.id,
      targetPipelineName: targetPipeline.name,
      targetStageName: chosenStage.name,
    }).catch(() => {});

    return created;
  }

  private async buildDealWebhookEnrichment(
    tenantId: string,
    deal: Pick<
      CrmDeal,
      | "id"
      | "customFields"
      | "utmSource"
      | "utmMedium"
      | "utmCampaign"
      | "utmContent"
      | "utmTerm"
      | "clickId"
      | "landingPage"
    >,
    includeProducts = false,
  ): Promise<{
    customFields: Record<string, unknown>;
    customFieldsByLabel: Record<string, string | null>;
    utms: {
      utmSource?: string | null;
      utmMedium?: string | null;
      utmCampaign?: string | null;
      utmContent?: string | null;
      utmTerm?: string | null;
      clickId?: string | null;
      landingPage?: string | null;
    };
    products?: Array<{
      id: string;
      productId?: string | null;
      name: string;
      quantity: string;
      unitPrice: string;
      totalPrice: string;
    }>;
    machineLine: string | null;
    machineOfInterest: string | null;
  }> {
    const rawCustomFields =
      deal.customFields && typeof deal.customFields === "object"
        ? ({ ...(deal.customFields as Record<string, unknown>) })
        : {};
    const customFieldsByLabel: Record<string, string | null> = {};
    let machineLine: string | null = null;
    let machineOfInterest: string | null = null;

    try {
      const [defs, cwrRefs] = await Promise.all([
        listCustomFields(tenantId, "deal"),
        import("../marketing/cwr-custom-fields").then(({ resolveCwrCustomFieldRefs }) =>
          resolveCwrCustomFieldRefs(tenantId),
        ),
      ]);
      for (const def of defs) {
        if (def.id in rawCustomFields) {
          customFieldsByLabel[def.name] = formatCustomFieldLabel(def, rawCustomFields[def.id]);
        }
      }
      const { readDealCwrClassification } = await import("../marketing/cwr-custom-fields");
      const parsed = readDealCwrClassification(cwrRefs, rawCustomFields);
      machineLine = parsed.semiPersonnalite;
      machineOfInterest = parsed.machineOfInterest;
    } catch {
      // Melhor esforço — nunca bloqueia webhooks
    }

    let products:
      | Array<{
          id: string;
          productId?: string | null;
          name: string;
          quantity: string;
          unitPrice: string;
          totalPrice: string;
        }>
      | undefined = undefined;
    if (includeProducts) {
      try {
        const rows = await this.getDealProducts(tenantId, deal.id);
        products = rows.map((p) => ({
          id: p.id,
          productId: p.productId ?? null,
          name: p.name,
          quantity: String(p.quantity ?? "1"),
          unitPrice: String(p.unitPrice ?? "0.00"),
          totalPrice: String(p.totalPrice ?? "0.00"),
        }));
      } catch {
        products = undefined;
      }
    }

    return {
      customFields: rawCustomFields,
      customFieldsByLabel,
      utms: {
        utmSource: deal.utmSource ?? null,
        utmMedium: deal.utmMedium ?? null,
        utmCampaign: deal.utmCampaign ?? null,
        utmContent: deal.utmContent ?? null,
        utmTerm: deal.utmTerm ?? null,
        clickId: deal.clickId ?? null,
        landingPage: deal.landingPage ?? null,
      },
      ...(products !== undefined ? { products } : {}),
      machineLine,
      machineOfInterest,
    };
  }

  private emitDealProductsChangedPostCommit(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    changedFields: string[],
    origin: string,
  ): void {
    void import("../marketing/cwr-classification-reeval")
      .then(({ scheduleCwrClassificationReeval }) =>
        scheduleCwrClassificationReeval(tenantId, dealId, "products_changed", {
          actorOperatorId: operatorId,
          origin,
        }),
      )
      .catch(() => {});

    void (async () => {
      try {
        const [deal] = await db
          .select()
          .from(crmDeals)
          .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, dealId)))
          .limit(1);
        if (!deal) return;
        const [{ dispatchDealWebhook }, enrichment] = await Promise.all([
          import("../webhooks/dispatcher"),
          this.buildDealWebhookEnrichment(tenantId, deal, true),
        ]);
        await dispatchDealWebhook(tenantId, "deal.updated", {
          dealId: deal.id,
          title: deal.title,
          pipelineId: deal.pipelineId,
          stageId: deal.stageId,
          status: deal.status,
          value: deal.value,
          operatorId: deal.operatorId,
          accountId: deal.accountId,
          source: deal.source,
          campaign: deal.campaign,
          entryChannel: deal.entryChannel,
          sectorCurrent: deal.sectorCurrent,
          changedFields,
          actorOperatorId: operatorId,
          origin,
          version: deal.version,
          ...enrichment,
        });
      } catch {
        // Não bloqueia operação CRM
      }
    })();
  }

  /**
   * Atualização em massa de negociações (mover etapa/funil, atribuir vendedor, alterar status,
   * qualificação, campanha, fonte, produto, criar negociações para empresas, criar tarefas ou excluir).
   * Executa em transação, valida isolamento de tenant e registra auditoria.
   */
  async bulkUpdateDeals(
    tenantId: string,
    operatorId: string,
    params: {
      dealIds?: string[];
      allFiltered?: boolean;
      filterParams?: Record<string, any>;
      pipelineId?: string;
      stageId?: string;
      operatorId?: string;
      status?: "open" | "won" | "lost" | "paused";
      lossReason?: string;
      rating?: number;
      campaign?: string;
      source?: string;
      productId?: string;
      action?: "delete_trash" | "delete_permanent" | "create_deals_for_companies" | "create_tasks";
      deleteConversationIds?: string[];
      deleteContactIds?: string[];
      excludedDealIds?: string[];
      onlyWithoutConversations?: boolean;
      taskData?: {
        title: string;
        type?: string;
        dueDate?: string | null;
        description?: string;
        operatorId?: string;
      };
      authorizedPipelineIds?: string[];
      transferReasonCode?: string | null;
      transferReasonText?: string | null;
      skipTransferReasonCheck?: boolean;
    },
    operatorName: string,
    authorizedOperatorId?: string
  ): Promise<{
    success: boolean;
    updatedCount: number;
    dealIds: string[];
    deletedConversationsCount?: number;
    deletedContactsCount?: number;
    message?: string;
  }> {
    type BulkMutationSnapshot = {
      dealId: string;
      title: string;
      pipelineId: string;
      stageId: string;
      status: string;
      value: string | null;
      operatorId: string | null;
      accountId: string | null;
      source: string | null;
      campaign: string | null;
      entryChannel: string | null;
      sectorCurrent: string | null;
      previousPipelineId: string;
      previousStageId: string;
      previousStatus: string;
      previousOperatorId: string | null;
      customFields: unknown;
      utmSource: string | null;
      utmMedium: string | null;
      utmCampaign: string | null;
      utmContent: string | null;
      utmTerm: string | null;
      clickId: string | null;
      landingPage: string | null;
      version: number;
      changedFields: string[];
      ownerChanged: boolean;
      becameWon: boolean;
      becameLost: boolean;
      productAdded: boolean;
    };
    const bulkMutations: BulkMutationSnapshot[] = [];

    const result = await db.transaction(async (tx) => {
      const audit = async (action: string, ids: string[], details: Record<string, unknown> = {}) => {
        await tx.insert(crmActionHistory).values({
          id: crypto.randomUUID(), tenantId, operatorId, operatorName,
          action, entityType: "deal", itemCount: ids.length,
          details: { dealIds: ids, ...details },
        });
      };
      // 1. Busca todos os deals no tenant
      let foundDeals: CrmDeal[] = [];
      const pipelineCondition = Array.isArray(params.authorizedPipelineIds)
        ? params.authorizedPipelineIds.length === 0
          ? sql`1 = 0`
          : inArray(crmDeals.pipelineId, params.authorizedPipelineIds)
        : undefined;

      if (params.allFiltered) {
        const conditions = buildDealFilterConditions(tenantId, params.filterParams || {});
        if (authorizedOperatorId) conditions.push(eq(crmDeals.operatorId, authorizedOperatorId));
        if (pipelineCondition) conditions.push(pipelineCondition);
        foundDeals = await tx
          .select()
          .from(crmDeals)
          .where(and(...conditions)).for("update");
      } else if (params.dealIds && params.dealIds.length > 0) {
        for (let i = 0; i < params.dealIds.length; i += 500) {
          const chunk = params.dealIds.slice(i, i + 500);
          const chunkDeals = await tx
            .select()
            .from(crmDeals)
            .where(
              and(
                eq(crmDeals.tenantId, tenantId),
                inArray(crmDeals.id, chunk),
                authorizedOperatorId ? eq(crmDeals.operatorId, authorizedOperatorId) : undefined,
                pipelineCondition
              )
            )
            .for("update");
          foundDeals.push(...chunkDeals);
        }
      } else {
        throw new CrmValidationError("Nenhuma negociação informada para atualização em massa.");
      }

      if (!params.allFiltered && params.dealIds && foundDeals.length !== new Set(params.dealIds).size) {
        throw new CrmNotFoundError("Uma ou mais negociações não estão disponíveis para esta operação.");
      }

      if (params.excludedDealIds && params.excludedDealIds.length > 0) {
        const excludedSet = new Set(params.excludedDealIds);
        foundDeals = foundDeals.filter((d) => !excludedSet.has(d.id));
      }

      let preservedWithConversationsCount = 0;
      if (params.onlyWithoutConversations) {
        const dealIdsToCheck = foundDeals.map((d) => d.id);
        const dealsWithDirectConvs = await tx
          .select({ dealId: crmConversationDeals.dealId })
          .from(crmConversationDeals)
          .where(
            and(
              eq(crmConversationDeals.tenantId, tenantId),
              inArray(crmConversationDeals.dealId, dealIdsToCheck),
              eq(crmConversationDeals.isActive, true)
            )
          );

        const dealContactsWithConvs = await tx
          .select({ dealId: crmDealContacts.dealId })
          .from(crmDealContacts)
          .innerJoin(
            conversations,
            and(
              eq(conversations.tenantId, tenantId),
              eq(conversations.contactId, crmDealContacts.contactId)
            )
          )
          .where(
            and(
              eq(crmDealContacts.tenantId, tenantId),
              inArray(crmDealContacts.dealId, dealIdsToCheck)
            )
          );

        const dealsWithConvsSet = new Set([
          ...dealsWithDirectConvs.map((d) => d.dealId),
          ...dealContactsWithConvs.map((d) => d.dealId),
        ]);

        preservedWithConversationsCount = dealsWithConvsSet.size;
        foundDeals = foundDeals.filter((d) => !dealsWithConvsSet.has(d.id));

        if (foundDeals.length === 0) {
          throw new CrmValidationError(
            `Nenhuma negociação foi excluída: todas as ${dealIdsToCheck.length} negociações selecionadas possuem conversas ativas vinculadas.`
          );
        }
      }

      if (foundDeals.length === 0) {
        throw new CrmNotFoundError("Nenhuma negociação correspondente encontrada no tenant.");
      }

      const now = new Date();

      // Ação Especial 1: Exclusão Permanente
      if (params.action === "delete_permanent") {
        const idsToDelete = foundDeals.map((d) => d.id);
        const { conversationIdsToDelete, contactIdsToDelete } = await assertDealsCanBeRemoved(
          tx,
          tenantId,
          idsToDelete,
          {
            deleteConversationIds: params.deleteConversationIds,
            deleteContactIds: params.deleteContactIds,
          }
        );

        for (let i = 0; i < conversationIdsToDelete.length; i += 500) {
          const convChunk = conversationIdsToDelete.slice(i, i + 500);
          await tx
            .delete(agentFlowStates)
            .where(
              and(
                eq(agentFlowStates.tenantId, tenantId),
                inArray(agentFlowStates.conversationId, convChunk)
              )
            );
          await tx
            .delete(messages)
            .where(
              and(eq(messages.tenantId, tenantId), inArray(messages.conversationId, convChunk))
            );
          await tx
            .delete(conversations)
            .where(and(eq(conversations.tenantId, tenantId), inArray(conversations.id, convChunk)));
        }

        for (let i = 0; i < idsToDelete.length; i += 500) {
          const chunk = idsToDelete.slice(i, i + 500);
          await tx
            .delete(commercialEvidence)
            .where(
              and(eq(commercialEvidence.tenantId, tenantId), inArray(commercialEvidence.dealId, chunk))
            );
          await tx
            .delete(crmDeals)
            .where(and(eq(crmDeals.tenantId, tenantId), inArray(crmDeals.id, chunk)));
        }

        let deletedContactsCount = 0;
        for (const contactId of contactIdsToDelete) {
          const [remConv] = await tx
            .select({ id: conversations.id })
            .from(conversations)
            .where(and(eq(conversations.tenantId, tenantId), eq(conversations.contactId, contactId)))
            .limit(1);
          const [remDeal] = await tx
            .select({ id: crmDealContacts.id })
            .from(crmDealContacts)
            .where(
              and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.contactId, contactId))
            )
            .limit(1);
          if (!remConv && !remDeal) {
            await tx
              .delete(whatsappConnectionContacts)
              .where(
                and(
                  eq(whatsappConnectionContacts.tenantId, tenantId),
                  eq(whatsappConnectionContacts.contactId, contactId)
                )
              );
            await tx
              .delete(contactChannelIdentities)
              .where(
                and(
                  eq(contactChannelIdentities.tenantId, tenantId),
                  eq(contactChannelIdentities.contactId, contactId)
                )
              );
            await tx
              .delete(contacts)
              .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contactId)));
            deletedContactsCount++;
          }
        }

        await audit("delete_permanent", idsToDelete, {
          deals: foundDeals.length > 500
            ? foundDeals.slice(0, 100).map((d) => ({ id: d.id, title: d.title }))
            : foundDeals.map((d) => ({ id: d.id, title: d.title })),
          totalCount: idsToDelete.length,
          allFiltered: !!params.allFiltered,
          deletedConversationIds: conversationIdsToDelete,
          deletedContactsCount,
        });

        const convSuffix =
          conversationIdsToDelete.length > 0
            ? ` e ${conversationIdsToDelete.length} conversa(s)/chat(s) excluída(s)`
            : deletedContactsCount > 0
              ? ` e ${deletedContactsCount} contato(s)/chat(s) excluído(s)`
              : "";
        const preservedSuffix =
          preservedWithConversationsCount > 0
            ? ` (${preservedWithConversationsCount} com conversa foram preservadas)`
            : "";

        return {
          success: true,
          updatedCount: idsToDelete.length,
          dealIds: idsToDelete,
          deletedConversationsCount: conversationIdsToDelete.length,
          deletedContactsCount,
          preservedCount: preservedWithConversationsCount,
          message: `${idsToDelete.length} negociação(ões)${convSuffix} permanentemente${preservedSuffix}.`,
        };
      }

      // Ação Especial 2: Enviar para a Lixeira (Soft Delete)
      if (params.action === "delete_trash") {
        const idsToTrash = foundDeals.map((d) => d.id);
        for (let i = 0; i < idsToTrash.length; i += 500) {
          const chunk = idsToTrash.slice(i, i + 500);
          await tx
            .update(crmDeals)
            .set({
              status: "paused",
              pausedReason: "Lixeira",
              updatedAt: now,
              lastActivityAt: now,
            })
            .where(and(eq(crmDeals.tenantId, tenantId), inArray(crmDeals.id, chunk)));

          // Libera o contexto ativo de conversas que apontavam para negociações enviadas à lixeira
          await tx
            .update(conversationDealContexts)
            .set({
              previousDealId: sql`COALESCE(${conversationDealContexts.currentDealId}, ${conversationDealContexts.previousDealId})`,
              currentDealId: null,
              selectionRequired: true,
              version: sql`${conversationDealContexts.version} + 1`,
              updatedAt: now,
            })
            .where(
              and(
                eq(conversationDealContexts.tenantId, tenantId),
                inArray(conversationDealContexts.currentDealId, chunk),
              ),
            );
        }

        // Inserção em lotes de 500 eventos de status (evita milhares de round-trips sequenciais no banco)
        const eventRows = foundDeals.map((deal) => ({
          id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}-${Math.random().toString(36).substring(2, 6)}`,
          tenantId,
          dealId: deal.id,
          eventType: "status_changed",
          fromStageId: null,
          toStageId: null,
          fromStatus: deal.status,
          toStatus: "paused",
          metadata: {
            previousStatus: deal.status,
            newStatus: "paused",
            pausedReason: "Lixeira",
          },
          operatorId,
          createdAt: now,
        }));

        for (let i = 0; i < eventRows.length; i += 500) {
          const chunk = eventRows.slice(i, i + 500);
          await tx.insert(crmDealEvents).values(chunk);
        }

        await audit("delete_trash", idsToTrash, {
          deals: foundDeals.length > 500
            ? foundDeals.slice(0, 100).map((d) => ({ id: d.id, title: d.title }))
            : foundDeals.map((d) => ({ id: d.id, title: d.title })),
          totalCount: idsToTrash.length,
          allFiltered: !!params.allFiltered,
        });

        const trashPreservedSuffix =
          preservedWithConversationsCount > 0
            ? ` (${preservedWithConversationsCount} com conversa foram preservadas)`
            : "";

        return {
          success: true,
          updatedCount: idsToTrash.length,
          dealIds: idsToTrash,
          preservedCount: preservedWithConversationsCount,
          message: `${idsToTrash.length} negociação(ões) enviada(s) para a lixeira${trashPreservedSuffix}.`,
        };
      }

      // Bloqueia qualquer alteração em massa em negociações legadas sem contato vinculado (exceto exclusão/lixeira)
      await assertAllDealsHaveLinkedContact(tx, tenantId, foundDeals.map((d) => d.id));

      // Ação Especial 3: Criar Negociações para Empresas Vinculadas
      if (params.action === "create_deals_for_companies") {
        const createdIds: string[] = [];
        for (const deal of foundDeals) {
          if (!deal.accountId) continue; // Pula sem empresa

          const [firstStage] = await tx
            .select({ id: crmStages.id })
            .from(crmStages)
            .where(and(eq(crmStages.pipelineId, deal.pipelineId), eq(crmStages.tenantId, tenantId)))
            .orderBy(asc(crmStages.orderIndex))
            .limit(1);

          const newDealId = crypto.randomUUID();
          await tx.insert(crmDeals).values({
            id: newDealId,
            tenantId,
            title: `${deal.title} (Nova)`,
            accountId: deal.accountId,
            pipelineId: deal.pipelineId,
            originalPipelineId: deal.pipelineId,
            stageId: firstStage ? firstStage.id : deal.stageId,
            status: "open",
            operatorId: deal.operatorId,
            value: deal.value,
            currency: deal.currency,
            rating: deal.rating,
            source: deal.source,
            campaign: deal.campaign,
            entryChannel: deal.entryChannel || "manual",
            utmSource: deal.utmSource,
            utmMedium: deal.utmMedium,
            utmCampaign: deal.utmCampaign,
            utmContent: deal.utmContent,
            utmTerm: deal.utmTerm,
            clickId: deal.clickId,
            landingPage: deal.landingPage,
            sectorOrigin: deal.sectorCurrent || deal.sectorOrigin || null,
            sectorCurrent: deal.sectorCurrent || deal.sectorOrigin || null,
            isTest: Boolean(deal.isTest),
            createdAt: now,
            updatedAt: now,
            lastActivityAt: now,
          });

          await this.logDealEvent(
            tenantId,
            newDealId,
            "created",
            operatorId,
            { source: "bulk_company_deal", originDealId: deal.id },
            tx
          );

          await syncAccountDealContacts(tx, tenantId, newDealId, deal.accountId, operatorId);

          const originDealContacts = await tx
            .select({
              contactId: crmDealContacts.contactId,
              isPrimary: crmDealContacts.isPrimary,
              role: crmDealContacts.role,
            })
            .from(crmDealContacts)
            .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, deal.id)));

          for (const odc of originDealContacts) {
            await linkContactToDeal(tx, tenantId, odc.contactId, newDealId, operatorId);
          }

          await assertDealHasLinkedContact(tx, tenantId, newDealId);
          createdIds.push(newDealId);
        }

        await audit("create_deals_for_companies", createdIds, { sourceDealIds: foundDeals.map((d) => d.id) });

        return {
          success: true,
          updatedCount: createdIds.length,
          dealIds: createdIds,
          message: `${createdIds.length} nova(s) negociação(ões) criada(s) para empresas vinculadas.`,
        };
      }

      // Ação Especial 4: Criar Tarefa em Massa
      if (params.action === "create_tasks" && params.taskData) {
        const taskCreatedIds: string[] = [];
        for (const deal of foundDeals) {
          const actId = crypto.randomUUID();
          await tx.insert(crmDealActivities).values({
            id: actId,
            tenantId,
            dealId: deal.id,
            type: params.taskData.type || "task",
            title: params.taskData.title || "Nova tarefa",
            description: params.taskData.description || null,
            dueDate: params.taskData.dueDate ? new Date(params.taskData.dueDate) : null,
            operatorId: params.taskData.operatorId || deal.operatorId || operatorId,
            assignedToOperatorId: params.taskData.operatorId || deal.operatorId || operatorId,
            status: "pending",
            createdAt: now,
            updatedAt: now,
          });
          taskCreatedIds.push(actId);
        }

        await audit("create_tasks", foundDeals.map((d) => d.id), { taskIds: taskCreatedIds, taskTitle: params.taskData.title });

        return {
          success: true,
          updatedCount: taskCreatedIds.length,
          dealIds: foundDeals.map((d) => d.id),
          message: `Tarefa criada para ${taskCreatedIds.length} negociação(ões).`,
        };
      }

      // 2. Se stageId informado, valida se a etapa pertence ao mesmo funil de cada deal
      let targetStage: CrmStage | null = null;
      let targetStageFields: Awaited<ReturnType<typeof listCustomFields>> = [];
      let targetPipelineStages: Array<{ id: string; orderIndex: number; pipelineId: string }> = [];
      if (params.stageId) {
        const [stg] = await tx
          .select()
          .from(crmStages)
          .where(and(eq(crmStages.id, params.stageId), eq(crmStages.tenantId, tenantId)))
          .limit(1);

        if (!stg) {
          throw new CrmCrossTenantError(`A etapa (${params.stageId}) não pertence ao tenant.`);
        }
        targetStage = stg;
        targetStageFields = await listCustomFields(tenantId, "deal", tx);
        targetPipelineStages = await tx
          .select({ id: crmStages.id, orderIndex: crmStages.orderIndex, pipelineId: crmStages.pipelineId })
          .from(crmStages)
          .where(and(eq(crmStages.pipelineId, targetStage.pipelineId), eq(crmStages.tenantId, tenantId)));
      }

      // 3. Se operatorId informado, valida operador no tenant e motivo obrigatório de transferência (R5)
      let targetBulkOperatorName: string | null = null;
      let validatedBulkTransferReason: ValidatedManualTransferReason | null = null;
      const previousOperatorNameMap = new Map<string, string>();
      if (params.operatorId) {
        const [op] = await tx
          .select({ id: operators.id, name: operators.name })
          .from(operators)
          .where(and(eq(operators.id, params.operatorId), eq(operators.tenantId, tenantId)))
          .limit(1);
        if (!op) {
          throw new CrmCrossTenantError(`O operador (${params.operatorId}) não pertence ao tenant.`);
        }
        targetBulkOperatorName = op.name;

        const anyOwnerChanges = foundDeals.some((d) => d.operatorId !== params.operatorId);
        const hasTransferReasonInput = Boolean(
          (typeof params.transferReasonCode === "string" && params.transferReasonCode.trim()) ||
            (typeof params.transferReasonText === "string" && params.transferReasonText.trim()),
        );
        if (
          anyOwnerChanges &&
          ((!params.skipTransferReasonCheck && isManualTransferReasonRequired(tenantId)) ||
            hasTransferReasonInput)
        ) {
          const check = validateManualTransferReason({
            reasonCode: params.transferReasonCode,
            reasonText: params.transferReasonText,
          });
          if (check.ok) {
            validatedBulkTransferReason = check.value;
          } else if (!params.skipTransferReasonCheck && isManualTransferReasonRequired(tenantId)) {
            throw new CrmValidationError(check.error, check.code);
          }
        }

        const prevOpIds = Array.from(
          new Set(foundDeals.map((d) => d.operatorId).filter((id): id is string => Boolean(id))),
        );
        if (prevOpIds.length > 0) {
          const prevOps = await tx
            .select({ id: operators.id, name: operators.name })
            .from(operators)
            .where(and(eq(operators.tenantId, tenantId), inArray(operators.id, prevOpIds)));
          for (const prevOp of prevOps) {
            previousOperatorNameMap.set(prevOp.id, prevOp.name);
          }
        }
      }

      // 4. Se productId informado, valida produto no tenant
      let targetProduct: CrmProduct | null = null;
      if (params.productId) {
        const [prod] = await tx
          .select()
          .from(crmProducts)
          .where(and(eq(crmProducts.id, params.productId), eq(crmProducts.tenantId, tenantId)))
          .limit(1);
        if (prod) targetProduct = prod;
      }

      if ((params.status === "lost" || Boolean(targetStage?.isLossStage)) && !normalizeLossReasonInput(params.lossReason)) {
        throw new CrmValidationError(
          "Selecione o motivo de perda antes de marcar negociações como perdidas.",
          "LOSS_REASON_REQUIRED",
        );
      }

      let updatedCount = 0;
      const updatedIds: string[] = [];

      for (const deal of foundDeals) {
        const setPayload: Record<string, any> = {
          updatedAt: now,
          lastActivityAt: now,
          version: deal.version + 1,
        };

        if (params.stageId && targetStage) {
          // Permite mover entre funis se params.pipelineId informado ou funil diferente
          if (params.pipelineId || targetStage.pipelineId !== deal.pipelineId) {
            setPayload.pipelineId = targetStage.pipelineId;
          }
          if (deal.stageId !== params.stageId) {
            const stageContext: StageContext = {
              stageId: targetStage.id,
              orderIndex: targetStage.orderIndex,
              allStages: targetPipelineStages,
            };
            const missing = missingStageFields(
              targetStage.requiredFields,
              targetStageFields,
              deal.customFields as CustomFieldValues,
              targetStage.pipelineId,
              stageContext,
            );
            if (missing.length) {
              throw new CrmValidationError(
                `A negociação '${deal.title}' precisa preencher: ${missing.join(", ")}.`,
                "REQUIRED_STAGE_FIELDS"
              );
            }
          }
          setPayload.stageId = params.stageId;
        }

        if (params.operatorId) {
          setPayload.operatorId = params.operatorId;
        }

        if (params.rating !== undefined) {
          setPayload.rating = Math.max(0, Math.min(5, Number(params.rating)));
        }

        if (params.campaign !== undefined) {
          setPayload.campaign = params.campaign;
        }

        if (params.source !== undefined) {
          setPayload.source = params.source;
        }

        let newStatus = params.status;
        if (!newStatus && params.stageId && targetStage) {
          if (targetStage.isWinStage) newStatus = "won";
          else if (targetStage.isLossStage) newStatus = "lost";
        }

        const bulkLossCheck = resolveRequiredLossReason({
          currentStatus: deal.status,
          currentLossReason: deal.lossReason,
          nextStatus: newStatus,
          explicitStatus: params.status,
          incomingLossReason: params.lossReason,
        });
        if (!bulkLossCheck.ok) {
          throw new CrmValidationError(bulkLossCheck.error, bulkLossCheck.code);
        }

        if (newStatus) {
          setPayload.status = newStatus;
          if (newStatus === "won" || newStatus === "lost") {
            setPayload.closedAt = now;
            setPayload.closedByOperatorId = operatorId || null;
          } else {
            setPayload.closedAt = null;
            setPayload.closedByOperatorId = null;
          }
          if (bulkLossCheck.lossReason) {
            setPayload.lossReason = bulkLossCheck.lossReason;
          }
        }

        if (!deal.originalPipelineId) {
          setPayload.originalPipelineId = deal.pipelineId;
        }

        const finalBulkPipelineId = (setPayload.pipelineId ?? deal.pipelineId) as string;
        const finalBulkStageId = (setPayload.stageId ?? deal.stageId) as string;
        const finalBulkOpId = (setPayload.operatorId ?? deal.operatorId) as string | null;
        const finalBulkStatus = (setPayload.status ?? deal.status) as string;

        let bulkStageIsWin = Boolean(targetStage?.isWinStage);
        let bulkStageName: string | null = targetStage?.name || null;
        let bulkNextSector = (deal.sectorCurrent as string | null) || null;

        if (params.stageId || params.pipelineId || params.operatorId || !deal.sectorCurrent) {
          try {
            const bulkSectorCtx = await loadDealSectorResolutionContext(
              tx,
              tenantId,
              finalBulkPipelineId,
              finalBulkStageId,
              finalBulkOpId,
            );
            bulkStageIsWin = bulkSectorCtx.stageIsWin;
            bulkStageName = bulkSectorCtx.stageName;
            const computedBulkSector = resolveDealCurrentSector({
              isTest: Boolean(deal.isTest),
              isLegacy: Boolean(deal.isLegacy),
              pipelineId: finalBulkPipelineId,
              pipelineName: bulkSectorCtx.pipelineName,
              stageId: finalBulkStageId,
              stageName: bulkSectorCtx.stageName,
              operatorDivision: bulkSectorCtx.operatorDivision,
              operatorSectorNames: bulkSectorCtx.operatorSectorNames,
              customFields: (deal.customFields || {}) as Record<string, unknown>,
            });
            bulkNextSector = computedBulkSector;
            setPayload.sectorCurrent = computedBulkSector;
            setPayload.sectorOrigin = computeLockedSectorOrigin(deal.sectorOrigin, computedBulkSector);
          } catch {
            // Ignora em mocks parciais
          }
        }

        if (targetStage && isCommercialWinStage(targetStage) && setPayload.closedAt === undefined) {
          setPayload.closedAt = deal.closedAt ?? now;
        }

        const bulkEffectiveWin = isEffectiveCommercialWin({
          status: finalBulkStatus,
          stageIsWin: bulkStageIsWin,
          stageName: bulkStageName,
          sectorCurrent: bulkNextSector,
        });

        if (finalBulkStatus === "lost") {
          setPayload.lostAt = deal.lostAt ?? setPayload.closedAt ?? now;
          setPayload.wonAt = null;
        } else if (bulkEffectiveWin) {
          setPayload.wonAt = deal.wonAt ?? setPayload.closedAt ?? now;
          setPayload.lostAt = null;
        } else if (finalBulkStatus === "open") {
          if (deal.wonAt !== null) setPayload.wonAt = null;
          if (deal.lostAt !== null) setPayload.lostAt = null;
        }

        await tx
          .update(crmDeals)
          .set(setPayload)
          .where(and(eq(crmDeals.id, deal.id), eq(crmDeals.tenantId, tenantId)));

        // Se produto informado, adiciona à negociação
        if (targetProduct) {
          await tx.insert(crmDealProducts).values({
            id: crypto.randomUUID(),
            tenantId,
            dealId: deal.id,
            productId: targetProduct.id,
            name: targetProduct.name,
            unitPrice: targetProduct.unitPrice || "0.00",
            quantity: "1.000",
            discountPercent: "0.00",
            totalPrice: targetProduct.unitPrice || "0.00",
            createdAt: now,
          });
        }

        // Se mudou funil, audita
        if (setPayload.pipelineId && setPayload.pipelineId !== deal.pipelineId) {
          await this.logDealEvent(
            tenantId,
            deal.id,
            "pipeline_changed",
            operatorId,
            {
              fromPipelineId: deal.pipelineId,
              toPipelineId: setPayload.pipelineId,
            },
            tx
          );
        }

        // Evento de auditoria
        const bulkOwnerChangedForEvent =
          Boolean(setPayload.operatorId) && setPayload.operatorId !== deal.operatorId;
        await this.logDealEvent(
          tenantId,
          deal.id,
          "bulk_updated",
          operatorId,
          {
            previousStageId: deal.stageId,
            newStageId: setPayload.stageId || deal.stageId,
            previousStatus: deal.status,
            newStatus: setPayload.status || deal.status,
            previousOperatorId: deal.operatorId,
            previousOperatorName: deal.operatorId
              ? previousOperatorNameMap.get(deal.operatorId) || null
              : null,
            newOperatorId: setPayload.operatorId || deal.operatorId,
            newOperatorName: setPayload.operatorId
              ? targetBulkOperatorName
              : deal.operatorId
                ? previousOperatorNameMap.get(deal.operatorId) || null
                : null,
            ...(operatorName ? { actorName: operatorName } : {}),
            ...(bulkOwnerChangedForEvent && validatedBulkTransferReason
              ? {
                  transferReasonCode: validatedBulkTransferReason.reasonCode,
                  transferReasonLabel: validatedBulkTransferReason.reasonLabel,
                  transferReasonText: validatedBulkTransferReason.reasonText,
                  transferReason: validatedBulkTransferReason.formattedReason,
                  reason: validatedBulkTransferReason.formattedReason,
                }
              : {}),
          },
          tx
        );

        updatedCount++;
        updatedIds.push(deal.id);

        const bulkChangedFields: string[] = [];
        if (finalBulkPipelineId !== deal.pipelineId) bulkChangedFields.push("pipelineId");
        if (finalBulkStageId !== deal.stageId) bulkChangedFields.push("stageId");
        const bulkOwnerChanged = finalBulkOpId !== deal.operatorId;
        if (bulkOwnerChanged) bulkChangedFields.push("operatorId");
        const bulkStatusChanged = finalBulkStatus !== deal.status;
        if (bulkStatusChanged) bulkChangedFields.push("status");
        if (params.rating !== undefined) bulkChangedFields.push("rating");
        if (params.campaign !== undefined) bulkChangedFields.push("campaign");
        if (params.source !== undefined) bulkChangedFields.push("source");
        if (targetProduct) bulkChangedFields.push("products");

        const bulkBecameWon =
          (bulkStatusChanged && finalBulkStatus === "won") ||
          (deal.wonAt === null && Boolean(setPayload.wonAt));
        const bulkBecameLost = bulkStatusChanged && finalBulkStatus === "lost";

        bulkMutations.push({
          dealId: deal.id,
          title: deal.title,
          pipelineId: finalBulkPipelineId,
          stageId: finalBulkStageId,
          status: finalBulkStatus,
          value: deal.value,
          operatorId: finalBulkOpId,
          accountId: deal.accountId,
          source: (setPayload.source !== undefined ? setPayload.source : deal.source) ?? null,
          campaign: (setPayload.campaign !== undefined ? setPayload.campaign : deal.campaign) ?? null,
          entryChannel: deal.entryChannel ?? null,
          sectorCurrent: bulkNextSector,
          previousPipelineId: deal.pipelineId,
          previousStageId: deal.stageId,
          previousStatus: deal.status,
          previousOperatorId: deal.operatorId,
          customFields: deal.customFields,
          utmSource: deal.utmSource ?? null,
          utmMedium: deal.utmMedium ?? null,
          utmCampaign: deal.utmCampaign ?? null,
          utmContent: deal.utmContent ?? null,
          utmTerm: deal.utmTerm ?? null,
          clickId: deal.clickId ?? null,
          landingPage: deal.landingPage ?? null,
          version: Number(setPayload.version ?? deal.version + 1),
          changedFields: bulkChangedFields,
          ownerChanged: bulkOwnerChanged,
          becameWon: bulkBecameWon,
          becameLost: bulkBecameLost,
          productAdded: Boolean(targetProduct),
        });
      }

      await audit("bulk_update", updatedIds, {
        changes: {
          pipelineId: params.pipelineId, stageId: params.stageId, operatorId: params.operatorId,
          status: params.status, lossReason: params.lossReason, rating: params.rating,
          campaign: params.campaign, source: params.source, productId: params.productId,
        },
        ...(validatedBulkTransferReason
          ? {
              transferReasonCode: validatedBulkTransferReason.reasonCode,
              transferReasonLabel: validatedBulkTransferReason.reasonLabel,
              transferReasonText: validatedBulkTransferReason.reasonText,
              transferReason: validatedBulkTransferReason.formattedReason,
            }
          : {}),
        allFiltered: !!params.allFiltered,
      });

      return {
        success: true,
        updatedCount,
        dealIds: updatedIds,
      };
    });

    const batchSize = result.dealIds.length;
    if (bulkMutations.length > 0) {
      void (async () => {
        try {
          const [{ dispatchDealWebhook }, { scheduleCwrClassificationReeval }] = await Promise.all([
            import("../webhooks/dispatcher"),
            import("../marketing/cwr-classification-reeval"),
          ]);
          for (const m of bulkMutations) {
            const enrichment = await this.buildDealWebhookEnrichment(
              tenantId,
              {
                id: m.dealId,
                customFields: m.customFields,
                utmSource: m.utmSource,
                utmMedium: m.utmMedium,
                utmCampaign: m.utmCampaign,
                utmContent: m.utmContent,
                utmTerm: m.utmTerm,
                clickId: m.clickId,
                landingPage: m.landingPage,
              },
              m.productAdded,
            );
            const payload = {
              dealId: m.dealId,
              title: m.title,
              pipelineId: m.pipelineId,
              stageId: m.stageId,
              status: m.status,
              value: m.value,
              operatorId: m.operatorId,
              accountId: m.accountId,
              source: m.source,
              campaign: m.campaign,
              entryChannel: m.entryChannel,
              sectorCurrent: m.sectorCurrent,
              previousPipelineId: m.previousPipelineId,
              previousStageId: m.previousStageId,
              previousStatus: m.previousStatus,
              previousOperatorId: m.previousOperatorId,
              changedFields: m.changedFields,
              actorOperatorId: operatorId,
              origin: "crm_bulk_update",
              version: m.version,
              ...enrichment,
            };
            void dispatchDealWebhook(tenantId, "deal.updated", payload).catch(() => {});
            if (m.becameWon) {
              void dispatchDealWebhook(tenantId, "deal.won", payload).catch(() => {});
            }
            if (m.becameLost) {
              void dispatchDealWebhook(tenantId, "deal.lost", payload).catch(() => {});
            }

            if (m.productAdded) {
              void scheduleCwrClassificationReeval(tenantId, m.dealId, "products_changed", {
                actorOperatorId: operatorId,
                origin: "crm_bulk_update",
                batchSize,
              }).catch(() => {});
            }
            if (m.ownerChanged) {
              void scheduleCwrClassificationReeval(tenantId, m.dealId, "owner_changed", {
                actorOperatorId: operatorId,
                origin: "crm_bulk_update",
                batchSize,
              }).catch(() => {});
            }
            if (m.becameWon) {
              void scheduleCwrClassificationReeval(tenantId, m.dealId, "deal_won", {
                actorOperatorId: operatorId,
                origin: "crm_bulk_update",
                batchSize,
              }).catch(() => {});
            }
          }
        } catch {
          // Não bloqueia resposta de atualização em lote
        }
      })();
    }

    return result;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. VÍNCULOS N:N CONVERSAS ↔ NEGOCIAÇÕES
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Lista negociações ativas vinculadas a uma conversa específica.
   */
  async getConversationDeals(
    tenantId: string,
    conversationId: string
  ): Promise<
    Array<
      CrmDeal & {
        isLinked: boolean;
        stageName?: string | null;
        stageColor?: string | null;
        stageOrderIndex?: number | null;
        pipelineName?: string | null;
        accountName?: string | null;
        operatorName?: string | null;
      }
    >
  > {
    // Sincroniza negociações onde o contato da conversa já é participante em crm_deal_contacts:
    // a leitura canônica inclui participantes e vínculos históricos sem depender de INSERTs no GET.
    const [conv] = await db.select({ contactId: conversations.contactId }).from(conversations)
      .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, conversationId))).limit(1);
    if (!conv) return [];
    return getContactDealRows(db, tenantId, conv.contactId);
  }

  /**
   * Associa uma negociação existente a uma conversa (idempotente e transacional).
   */
  async linkConversationDeal(
    tenantId: string,
    conversationId: string,
    dealId: string,
    operatorId: string | null,
    origin: "chat" | "crm" | "auto_sdr" = "chat"
  ): Promise<CrmConversationDeal> {
    return await db.transaction(async (tx) => {
      // 1. Valida existência de ambas as entidades no tenant
      const [conv] = await tx
        .select({ id: conversations.id, contactId: conversations.contactId })
        .from(conversations)
        .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
        .limit(1);

      if (!conv) throw new CrmCrossTenantError(`Conversa (${conversationId}) não encontrada no tenant ${tenantId}.`);

      const [deal] = await tx
        .select({ id: crmDeals.id })
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .limit(1);

      if (!deal) throw new CrmCrossTenantError(`Negociação (${dealId}) não encontrada no tenant ${tenantId}.`);

      await lockContactDeals(tx, tenantId, conv.contactId);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${"deal-participants:" + dealId}))`);
      const now = new Date();

      let contactInfo: { name: string | null; phone: string | null } | null = null;
      if (conv.contactId) {
        const [ct] = await tx
          .select({ name: contacts.name, phone: contacts.phone })
          .from(contacts)
          .where(and(eq(contacts.id, conv.contactId), eq(contacts.tenantId, tenantId)))
          .limit(1);
        contactInfo = ct || null;
      }

      // 2. Garante que o contato desta conversa seja vinculado aos participantes da negociação
      if (conv.contactId) {
        const [existingDealContact] = await tx
          .select({ id: crmDealContacts.id })
          .from(crmDealContacts)
          .where(
            and(
              eq(crmDealContacts.tenantId, tenantId),
              eq(crmDealContacts.dealId, dealId),
              eq(crmDealContacts.contactId, conv.contactId)
            )
          )
          .limit(1);

        if (!existingDealContact) {
          const [hasPrimary] = await tx
            .select({ id: crmDealContacts.id })
            .from(crmDealContacts)
            .where(
              and(
                eq(crmDealContacts.tenantId, tenantId),
                eq(crmDealContacts.dealId, dealId),
                eq(crmDealContacts.isPrimary, true)
              )
            )
            .limit(1);

          await tx.insert(crmDealContacts).values({
            id: `dc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            tenantId,
            dealId,
            contactId: conv.contactId,
            role: "buyer",
            isPrimary: !hasPrimary,
            createdAt: now,
          });

          await this.logDealEvent(
            tenantId,
            dealId,
            "participant_added",
            operatorId,
            {
              contactId: conv.contactId,
              contactName: contactInfo?.name || null,
              contactPhone: contactInfo?.phone || null,
              role: "buyer",
              isPrimary: !hasPrimary,
              source: "conversation_link",
              conversationId,
            },
            tx
          );
        }
      }

      // 3. Verifica se a conversa já está vinculada
      const [existing] = await tx
        .select()
        .from(crmConversationDeals)
        .where(
          and(
            eq(crmConversationDeals.tenantId, tenantId),
            eq(crmConversationDeals.conversationId, conversationId),
            eq(crmConversationDeals.dealId, dealId)
          )
        )
        .limit(1);

      if (existing) {
        if (!existing.isActive) {
          // Reativa vínculo previamente removido
          const [reactivated] = await tx
            .update(crmConversationDeals)
            .set({
              isActive: true,
              unlinkedAt: null,
              unlinkedByOperatorId: null,
            })
            .where(and(eq(crmConversationDeals.id, existing.id), eq(crmConversationDeals.tenantId, tenantId)))
            .returning();
          
          await this.logDealEvent(
            tenantId,
            dealId,
            "conversation_linked",
            operatorId,
            {
              conversationId,
              contactId: conv.contactId,
              contactName: contactInfo?.name || null,
              contactPhone: contactInfo?.phone || null,
              reactivated: true,
            },
            tx
          );

          return reactivated;
        }
        return existing;
      }

      const id = `cd-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      const [created] = await tx
        .insert(crmConversationDeals)
        .values({
          id,
          tenantId,
          conversationId,
          dealId,
          origin,
          createdByOperatorId: operatorId,
          isActive: true,
          createdAt: now,
        })
        .returning();

      await this.logDealEvent(
        tenantId,
        dealId,
        "conversation_linked",
        operatorId,
        {
          conversationId,
          contactId: conv.contactId,
          contactName: contactInfo?.name || null,
          contactPhone: contactInfo?.phone || null,
          origin,
        },
        tx
      );

      return created;
    });
  }

  /**
   * Desvincula uma conversa de um card sem excluir nenhuma das entidades (transacional e preserva histórico).
   */
  async unlinkConversationDeal(
    tenantId: string,
    conversationId: string,
    dealId: string,
    operatorId: string | null
  ): Promise<boolean> {
    return await db.transaction(async (tx) => {
      // Valida entidades no tenant e serializa remoção de participante
      const [deal] = await tx
        .select({ id: crmDeals.id, accountId: crmDeals.accountId })
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .for("update")
        .limit(1);

      if (!deal) throw new CrmCrossTenantError(`Negociação (${dealId}) não encontrada no tenant ${tenantId}.`);

      const [conv] = await tx
        .select({ id: conversations.id, contactId: conversations.contactId })
        .from(conversations)
        .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
        .limit(1);

      if (!conv) throw new CrmCrossTenantError(`Conversa (${conversationId}) não encontrada no tenant ${tenantId}.`);

      let contactInfo: { name: string | null; phone: string | null } | null = null;
      if (conv.contactId) {
        const [ct] = await tx
          .select({ name: contacts.name, phone: contacts.phone })
          .from(contacts)
          .where(and(eq(contacts.id, conv.contactId), eq(contacts.tenantId, tenantId)))
          .limit(1);
        contactInfo = ct || null;
      }

      await lockContactDeals(tx, tenantId, conv.contactId);
      const [otherLink] = await tx.select({ id: crmConversationDeals.id }).from(crmConversationDeals)
        .where(and(eq(crmConversationDeals.tenantId, tenantId), eq(crmConversationDeals.conversationId, conversationId),
          ne(crmConversationDeals.dealId, dealId), eq(crmConversationDeals.isActive, true))).limit(1);
      if (!otherLink) throw new DealRequiredError();
      const result = await tx
        .update(crmConversationDeals)
        .set({
          isActive: false,
          unlinkedAt: new Date(),
          unlinkedByOperatorId: operatorId,
        })
        .where(
          and(
            eq(crmConversationDeals.tenantId, tenantId),
            eq(crmConversationDeals.conversationId, conversationId),
            eq(crmConversationDeals.dealId, dealId),
            eq(crmConversationDeals.isActive, true)
          )
        )
        .returning();

      if (result.length > 0) {
        const [remainingConversation] = await tx.select({ id: crmConversationDeals.id }).from(crmConversationDeals)
          .innerJoin(conversations, and(eq(conversations.id, crmConversationDeals.conversationId), eq(conversations.tenantId, tenantId)))
          .where(and(eq(crmConversationDeals.tenantId, tenantId), eq(crmConversationDeals.dealId, dealId),
            eq(crmConversationDeals.isActive, true), eq(conversations.contactId, conv.contactId))).limit(1);
        if (!remainingConversation) {
          const [currentParticipant] = await tx
            .select({ id: crmDealContacts.id })
            .from(crmDealContacts)
            .where(
              and(
                eq(crmDealContacts.tenantId, tenantId),
                eq(crmDealContacts.dealId, dealId),
                eq(crmDealContacts.contactId, conv.contactId),
              ),
            )
            .limit(1);
          if (currentParticipant) {
            const [otherDealContact] = await tx
              .select({ id: crmDealContacts.id })
              .from(crmDealContacts)
              .where(
                and(
                  eq(crmDealContacts.tenantId, tenantId),
                  eq(crmDealContacts.dealId, dealId),
                  ne(crmDealContacts.contactId, conv.contactId),
                ),
              )
              .limit(1);
            if (!otherDealContact) {
              throw new CrmDealContactRequiredError(DEAL_LAST_CONTACT_REMOVAL_MESSAGE);
            }
            await tx
              .delete(crmDealContacts)
              .where(
                and(
                  eq(crmDealContacts.tenantId, tenantId),
                  eq(crmDealContacts.dealId, dealId),
                  eq(crmDealContacts.contactId, conv.contactId),
                ),
              );
            await clearUnconfirmedContactAccountIfOrphaned(
              tx,
              tenantId,
              conv.contactId,
              deal.accountId,
              operatorId,
            );
          }
        }
        const [primary] = await tx.select({ id: crmDealContacts.id }).from(crmDealContacts)
          .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, dealId), eq(crmDealContacts.isPrimary, true))).limit(1);
        if (!primary) {
          const [next] = await tx.select({ id: crmDealContacts.id }).from(crmDealContacts)
            .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, dealId))).orderBy(asc(crmDealContacts.createdAt)).limit(1);
          if (next) await tx.update(crmDealContacts).set({ isPrimary: true }).where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.id, next.id)));
        }

        await this.logDealEvent(
          tenantId,
          dealId,
          "conversation_unlinked",
          operatorId,
          {
            conversationId,
            contactId: conv.contactId,
            contactName: contactInfo?.name || null,
            contactPhone: contactInfo?.phone || null,
          },
          tx
        );
        return true;
      }

      return false;
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. ATIVIDADES, TAREFAS E NOTAS DO DEAL
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Lista atividades/tarefas de uma negociação com enriquecimento de operadores e suporte a filtros.
   */
  async getDealActivities(
    tenantId: string,
    dealId: string,
    options: {
      status?: "pending" | "completed" | "cancelled";
      type?: string;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<
    Array<
      CrmDealActivity & {
        operatorName: string | null;
        operatorAvatar?: string | null;
        assignedToOperatorName: string | null;
        assignedToOperatorAvatar?: string | null;
        pinnedByOperatorName?: string | null;
        actorName?: string | null;
        actorAvatar?: string | null;
      }
    >
  > {
    // 1. Valida se a negociação pertence ao tenant
    const [deal] = await db
      .select({ id: crmDeals.id })
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!deal) {
      throw new CrmNotFoundError(`Negociação (${dealId}) não encontrada no tenant ${tenantId}.`);
    }

    const conditions = [
      eq(crmDealActivities.tenantId, tenantId),
      eq(crmDealActivities.dealId, dealId),
    ];

    if (options.status) {
      conditions.push(eq(crmDealActivities.status, options.status));
    }
    if (options.type) {
      conditions.push(eq(crmDealActivities.type, options.type));
    }

    const creatorOp = alias(operators, "act_creator_op");
    const assignedOp = alias(operators, "act_assigned_op");

    const query = db
      .select({
        activity: crmDealActivities,
        operatorName: creatorOp.name,
        operatorAvatar: creatorOp.avatar,
        assignedToOperatorName: assignedOp.name,
        assignedToOperatorAvatar: assignedOp.avatar,
      })
      .from(crmDealActivities)
      .leftJoin(creatorOp, eq(crmDealActivities.operatorId, creatorOp.id))
      .leftJoin(assignedOp, eq(crmDealActivities.assignedToOperatorId, assignedOp.id))
      .where(and(...conditions))
      .orderBy(
        sql`CASE WHEN ${crmDealActivities.status} = 'pending' THEN 0 ELSE 1 END`,
        sql`CASE WHEN ${crmDealActivities.type} = 'note' AND ${crmDealActivities.isPinned} = true THEN 0 ELSE 1 END`,
        sql`${crmDealActivities.pinnedAt} DESC NULLS LAST`,
        sql`${crmDealActivities.dueDate} ASC NULLS LAST`,
        desc(crmDealActivities.createdAt)
      );

    if (options.limit) {
      query.limit(options.limit);
    }
    if (options.offset) {
      query.offset(options.offset);
    }

    const rows = await query;
    const allOps = await db
      .select({ id: operators.id, name: operators.name, avatar: operators.avatar })
      .from(operators)
      .where(eq(operators.tenantId, tenantId));
    const opNameMap = new Map(allOps.map((op) => [op.id, op.name]));
    const aiPersona = getAiPersona(tenantId);

    return rows.map((r) => {
      const rawIds =
        Array.isArray(r.activity.assignedToOperatorIds) && r.activity.assignedToOperatorIds.length > 0
          ? r.activity.assignedToOperatorIds.filter(Boolean)
          : r.activity.assignedToOperatorId
          ? [r.activity.assignedToOperatorId]
          : [];
      const uniqueIds = Array.from(new Set(rawIds));
      const names = uniqueIds.map((id) => opNameMap.get(id)).filter(Boolean) as string[];

      const classifiedAuthor = classifyDealActivityAuthor({
        id: r.activity.id,
        title: r.activity.title,
        description: r.activity.description,
        operatorId: r.activity.operatorId,
        operatorName: r.operatorName,
        operatorAvatar: (r as any).operatorAvatar || null,
        aiPersonaName: aiPersona.name,
        aiPersonaAvatarUrl: aiPersona.avatarUrl,
        lookupOperatorName: (id) => opNameMap.get(id) ?? null,
      });

      const actorName: string | null = classifiedAuthor.authorName || null;
      const actorAvatar: string | null = classifiedAuthor.authorAvatar || null;

      const normalizedEditHistory: CrmNoteEditEntry[] = Array.isArray(r.activity.editHistory)
        ? r.activity.editHistory
            .filter(
              (entry): entry is CrmNoteEditEntry =>
                Boolean(entry && typeof entry === "object" && typeof entry.editedAt === "string")
            )
            .map((entry) => ({
              editedAt: String(entry.editedAt),
              operatorId: entry.operatorId || null,
              operatorName:
                (entry.operatorName && entry.operatorName !== "Operador"
                  ? entry.operatorName
                  : null) ||
                (entry.operatorId ? opNameMap.get(entry.operatorId) : null) ||
                entry.operatorName ||
                "Operador",
            }))
        : [];

      return {
        ...r.activity,
        assignedToOperatorIds: uniqueIds,
        editHistory: normalizedEditHistory,
        isPinned: Boolean(r.activity.isPinned),
        pinnedAt: r.activity.pinnedAt ?? null,
        pinnedByOperatorId: r.activity.pinnedByOperatorId ?? null,
        pinnedByOperatorName: r.activity.pinnedByOperatorId
          ? opNameMap.get(r.activity.pinnedByOperatorId) ?? null
          : null,
        operatorName: r.operatorName || null,
        operatorAvatar: (r as any).operatorAvatar || null,
        assignedToOperatorName:
          names.length > 0 ? names.join(", ") : r.assignedToOperatorName || null,
        assignedToOperatorAvatar: (r as any).assignedToOperatorAvatar || null,
        actorName,
        actorAvatar,
      };
    });
  }

  /**
   * Atualiza uma atividade, tarefa ou anotação comercial com validação de ciclo de vida e autoria.
   * Notas comerciais ('note') podem ter seu conteúdo editado com histórico cumulativo permanente (editHistory),
   * mas não podem ter status/prazo/atribuição alterados nem ser excluídas.
   */
  async updateDealActivity(
    tenantId: string,
    dealId: string,
    activityId: string,
    operatorId: string | null,
    updates: {
      status?: "pending" | "completed" | "cancelled";
      title?: string;
      description?: string | null;
      dueDate?: Date | string | null;
      type?: "task" | "call" | "meeting" | "whatsapp" | "email" | "lunch" | "visit" | "note";
      assignedToOperatorId?: string | null;
      assignedToOperatorIds?: string[] | null;
      completionNote?: string | null;
      isPinned?: boolean;
    }
  ): Promise<
    CrmDealActivity & {
      operatorName: string | null;
      assignedToOperatorName: string | null;
      pinnedByOperatorName?: string | null;
    }
  > {
    const updatedResult = await db.transaction(async (tx) => {
      // 1. Verifica a negociação no tenant
      const [deal] = await tx
        .select({ id: crmDeals.id })
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .limit(1);

      if (!deal) {
        throw new CrmNotFoundError("Negociação não encontrada.");
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      // 2. Busca a atividade no tenant e deal
      const [current] = await tx
        .select()
        .from(crmDealActivities)
        .where(
          and(
            eq(crmDealActivities.id, activityId),
            eq(crmDealActivities.dealId, dealId),
            eq(crmDealActivities.tenantId, tenantId)
          )
        )
        .limit(1);

      if (!current) {
        throw new CrmNotFoundError("Atividade não encontrada.");
      }

      // 3. Notas comerciais ('note'): permite editar o texto (com trilha cumulativa de edições)
      // e fixar/desafixar a anotação no topo do card, bloqueando status/prazo/atribuição/tipo.
      if (current.type === "note") {
        if (
          updates.status !== undefined ||
          updates.dueDate !== undefined ||
          updates.assignedToOperatorId !== undefined ||
          updates.assignedToOperatorIds !== undefined
        ) {
          throw new CrmValidationError(
            "Notas comerciais não possuem ciclo de status, prazo ou atribuição alteráveis.",
            "NOTE_IS_IMMUTABLE"
          );
        }
        if (updates.type !== undefined && updates.type !== "note") {
          throw new CrmValidationError(
            "Não é permitido converter uma nota comercial em outro tipo de atividade.",
            "INVALID_TYPE_CONVERSION"
          );
        }

        const hasDescriptionInput = updates.description !== undefined;
        const hasTitleInput = updates.title !== undefined;
        const hasPinInput = typeof updates.isPinned === "boolean";
        if (!hasDescriptionInput && !hasTitleInput && !hasPinInput) {
          throw new CrmValidationError(
            "Informe o conteúdo atualizado ou o estado de fixação da anotação.",
            "EMPTY_NOTE_CONTENT"
          );
        }

        const prevEffectiveContent = String(current.description || current.title || "").trim();
        const nextDescription = hasDescriptionInput
          ? String(updates.description ?? "").trim()
          : current.description?.trim() || "";

        if (hasDescriptionInput && !nextDescription) {
          throw new CrmValidationError(
            "O conteúdo da anotação não pode ficar vazio.",
            "EMPTY_NOTE_CONTENT"
          );
        }

        if (hasTitleInput && !String(updates.title ?? "").trim()) {
          throw new CrmValidationError(
            "O título da anotação não pode ser vazio.",
            "EMPTY_NOTE_CONTENT"
          );
        }

        const nextTitle = hasTitleInput
          ? String(updates.title ?? "").trim()
          : !current.description && current.title !== "Anotação" && hasDescriptionInput
          ? "Anotação"
          : current.title;

        const nextEffectiveContent = hasDescriptionInput ? nextDescription : nextTitle;
        const contentChanged =
          (hasDescriptionInput || hasTitleInput) &&
          (nextEffectiveContent !== prevEffectiveContent ||
            (hasTitleInput && nextTitle !== current.title));
        const pinChanged = hasPinInput && Boolean(updates.isPinned) !== Boolean(current.isPinned);

        let editorName = "Operador";
        if (operatorId && (contentChanged || pinChanged)) {
          const [editorOp] = await tx
            .select({ id: operators.id, name: operators.name })
            .from(operators)
            .where(and(eq(operators.id, operatorId), eq(operators.tenantId, tenantId)))
            .limit(1);
          if (editorOp?.name) {
            editorName = editorOp.name;
          }
        }

        const previousHistory: CrmNoteEditEntry[] = Array.isArray(current.editHistory)
          ? current.editHistory.filter(
              (entry): entry is CrmNoteEditEntry =>
                Boolean(entry && typeof entry === "object" && typeof entry.editedAt === "string")
            )
          : [];

        const now = new Date();
        let finalNote = current;

        if (contentChanged || pinChanged) {
          const noteSetPayload: Partial<typeof crmDealActivities.$inferInsert> = {
            updatedAt: now,
          };

          let nextEditHistory = previousHistory;
          if (contentChanged) {
            const nextEditEntry: CrmNoteEditEntry = {
              editedAt: now.toISOString(),
              operatorId: operatorId || null,
              operatorName: editorName,
            };
            nextEditHistory = [...previousHistory, nextEditEntry];
            noteSetPayload.title = nextTitle;
            noteSetPayload.description = hasDescriptionInput ? nextDescription : current.description;
            noteSetPayload.editHistory = nextEditHistory;
          }

          if (pinChanged) {
            noteSetPayload.isPinned = Boolean(updates.isPinned);
            noteSetPayload.pinnedAt = updates.isPinned ? now : null;
            noteSetPayload.pinnedByOperatorId = updates.isPinned ? operatorId || null : null;
          }

          const [updatedNoteRow] = await tx
            .update(crmDealActivities)
            .set(noteSetPayload)
            .where(
              and(
                eq(crmDealActivities.id, activityId),
                eq(crmDealActivities.dealId, dealId),
                eq(crmDealActivities.tenantId, tenantId)
              )
            )
            .returning();

          if (updatedNoteRow) {
            finalNote = updatedNoteRow;
          }

          if (contentChanged) {
            await tx
              .update(crmDeals)
              .set({ lastActivityAt: now, updatedAt: now })
              .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)));

            await this.logDealEvent(
              tenantId,
              dealId,
              "note_updated",
              operatorId,
              {
                activityId,
                activityTitle: nextTitle,
                previousDescription: prevEffectiveContent,
                newDescription: nextEffectiveContent,
                editCount: nextEditHistory.length,
                editedByName: editorName,
                editedAt: now.toISOString(),
              },
              tx
            );
          }

          if (pinChanged) {
            await this.logDealEvent(
              tenantId,
              dealId,
              updates.isPinned ? "note_pinned" : "note_unpinned",
              operatorId,
              {
                activityId,
                activityTitle: finalNote.title,
                isPinned: Boolean(updates.isPinned),
                pinnedByName: editorName,
                pinnedAt: updates.isPinned ? now.toISOString() : null,
              },
              tx
            );
          }
        }

        const creatorOp = alias(operators, "upd_note_creator_op");
        const assignedOp = alias(operators, "upd_note_assigned_op");
        const pinnedOp = alias(operators, "upd_note_pinned_op");
        const [fullNote] = await tx
          .select({
            activity: crmDealActivities,
            operatorName: creatorOp.name,
            assignedToOperatorName: assignedOp.name,
            pinnedByOperatorName: pinnedOp.name,
          })
          .from(crmDealActivities)
          .leftJoin(creatorOp, eq(crmDealActivities.operatorId, creatorOp.id))
          .leftJoin(assignedOp, eq(crmDealActivities.assignedToOperatorId, assignedOp.id))
          .leftJoin(pinnedOp, eq(crmDealActivities.pinnedByOperatorId, pinnedOp.id))
          .where(and(eq(crmDealActivities.id, finalNote.id), eq(crmDealActivities.tenantId, tenantId)))
          .limit(1);

        const baseNote = fullNote?.activity || finalNote;
        const finalAssignedIds = Array.isArray(baseNote.assignedToOperatorIds)
          ? baseNote.assignedToOperatorIds
          : [];

        return {
          ...baseNote,
          isPinned: Boolean(baseNote.isPinned),
          pinnedAt: baseNote.pinnedAt ?? null,
          pinnedByOperatorId: baseNote.pinnedByOperatorId ?? null,
          pinnedByOperatorName: fullNote?.pinnedByOperatorName || null,
          assignedToOperatorIds: finalAssignedIds,
          operatorName: fullNote?.operatorName || null,
          assignedToOperatorName: fullNote?.assignedToOperatorName || null,
        };
      }

      if (typeof updates.isPinned === "boolean") {
        throw new CrmValidationError(
          "Apenas anotações comerciais podem ser fixadas.",
          "PIN_ONLY_FOR_NOTES"
        );
      }

      const now = new Date();
      const setPayload: Partial<typeof crmDealActivities.$inferInsert> = {
        updatedAt: now,
      };
      const normalizedCompletionNote =
        typeof updates.completionNote === "string" ? updates.completionNote.trim() : "";

      // Transição de status (concluir, cancelar; tarefas concluídas NÃO podem ser reativadas)
      let statusChanged = false;
      if (updates.status && updates.status !== current.status) {
        if (current.status === "completed" && updates.status === "pending") {
          throw new CrmValidationError(
            "Tarefas já concluídas não podem ser reativadas.",
            "COMPLETED_TASK_CANNOT_REOPEN"
          );
        }
        setPayload.status = updates.status;
        statusChanged = true;
        if (updates.status === "completed") {
          setPayload.completedAt = now;
          if (normalizedCompletionNote) {
            setPayload.completionNote = normalizedCompletionNote;
          }
        } else {
          setPayload.completedAt = null;
        }
      }

      if (updates.title !== undefined) {
        if (!updates.title.trim()) {
          throw new CrmValidationError("O título da atividade não pode ser vazio.");
        }
        setPayload.title = updates.title.trim();
      }

      if (updates.description !== undefined) {
        setPayload.description = updates.description?.trim() || null;
      }

      let dueDateChanged = false;
      if (updates.dueDate !== undefined) {
        const nextDue = updates.dueDate ? new Date(updates.dueDate) : null;
        setPayload.dueDate = nextDue;
        const prevIso = current.dueDate ? new Date(current.dueDate).toISOString().slice(0, 10) : null;
        const nextIso = nextDue ? nextDue.toISOString().slice(0, 10) : null;
        dueDateChanged = prevIso !== nextIso;
      }

      if (updates.type !== undefined) {
        if (updates.type === "note") {
          throw new CrmValidationError("Não é permitido converter uma tarefa em nota.", "INVALID_TYPE_CONVERSION");
        }
        setPayload.type = updates.type;
      }

      if (updates.assignedToOperatorIds !== undefined) {
        const cleanIds = Array.from(
          new Set(
            (updates.assignedToOperatorIds || [])
              .map((id) => String(id || "").trim())
              .filter(Boolean)
          )
        );
        if (cleanIds.length > 0) {
          const validOps = await tx
            .select({ id: operators.id })
            .from(operators)
            .where(and(inArray(operators.id, cleanIds), eq(operators.tenantId, tenantId)));
          if (validOps.length !== cleanIds.length) {
            throw new CrmCrossTenantError("Um ou mais operadores atribuídos não pertencem ao tenant.");
          }
        }
        setPayload.assignedToOperatorIds = cleanIds;
        setPayload.assignedToOperatorId = cleanIds[0] || null;
      } else if (updates.assignedToOperatorId !== undefined) {
        if (updates.assignedToOperatorId) {
          const [op] = await tx
            .select({ id: operators.id })
            .from(operators)
            .where(and(eq(operators.id, updates.assignedToOperatorId), eq(operators.tenantId, tenantId)))
            .limit(1);

          if (!op) {
            throw new CrmCrossTenantError(`Operador atribuído (${updates.assignedToOperatorId}) não pertence ao tenant.`);
          }
        }
        setPayload.assignedToOperatorId = updates.assignedToOperatorId || null;
        setPayload.assignedToOperatorIds = updates.assignedToOperatorId ? [updates.assignedToOperatorId] : [];
      }

      await tx.execute(sql`SELECT set_config('app.rd_activity_actor', ${operatorId || ""}, true)`);
      const updateWhereConditions = [
        eq(crmDealActivities.id, activityId),
        eq(crmDealActivities.dealId, dealId),
        eq(crmDealActivities.tenantId, tenantId),
      ];
      if (statusChanged && updates.status === "completed") {
        updateWhereConditions.push(ne(crmDealActivities.status, "completed"));
      }

      const [updatedRow] = await tx
        .update(crmDealActivities)
        .set(setPayload)
        .where(and(...updateWhereConditions))
        .returning();

      const updated = updatedRow || current;
      const effectiveStatusChanged = statusChanged && Boolean(updatedRow);

      const activityChanges: Array<{ fieldLabel: string; fromValue: string | null; toValue: string | null }> = [];
      if (setPayload.title !== undefined && setPayload.title !== current.title) {
        activityChanges.push({ fieldLabel: "Título", fromValue: current.title, toValue: setPayload.title });
      }
      if (setPayload.description !== undefined && (setPayload.description || null) !== (current.description || null)) {
        activityChanges.push({
          fieldLabel: "Descrição",
          fromValue: current.description || null,
          toValue: setPayload.description || null,
        });
      }
      if (setPayload.type !== undefined && setPayload.type !== current.type) {
        activityChanges.push({ fieldLabel: "Tipo", fromValue: current.type, toValue: setPayload.type });
      }

      const assigneeChanged =
        (setPayload.assignedToOperatorId !== undefined &&
          (setPayload.assignedToOperatorId || null) !== (current.assignedToOperatorId || null)) ||
        (setPayload.assignedToOperatorIds !== undefined &&
          JSON.stringify(setPayload.assignedToOperatorIds || []) !==
            JSON.stringify(current.assignedToOperatorIds || []));

      const hasMeaningfulChange =
        effectiveStatusChanged || dueDateChanged || activityChanges.length > 0 || assigneeChanged;

      if (hasMeaningfulChange) {
        // Atualiza timestamp da negociação
        await tx
          .update(crmDeals)
          .set({ lastActivityAt: now, updatedAt: now })
          .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)));

        // Evento de auditoria granular
        let eventType = "activity_updated";
        if (effectiveStatusChanged) {
          if (updates.status === "completed") eventType = "activity_completed";
          else if (updates.status === "pending") eventType = "activity_reopened";
          else if (updates.status === "cancelled") eventType = "activity_cancelled";
        } else if (dueDateChanged) {
          eventType = "activity_rescheduled";
        }

        await this.logDealEvent(
          tenantId,
          dealId,
          eventType,
          operatorId,
          {
            activityId,
            activityTitle: updated.title,
            status: updated.status,
            previousDueDate: current.dueDate,
            dueDate: updated.dueDate,
            changes: activityChanges.length > 0 ? activityChanges : undefined,
            completionNote:
              effectiveStatusChanged && updates.status === "completed" && normalizedCompletionNote
                ? normalizedCompletionNote
                : undefined,
          },
          tx
        );

        // Quando o operador escreve uma anotação/observação ao concluir a tarefa,
        // registra também uma Nota Comercial vinculada à negociação (atômica na mesma transação).
        if (effectiveStatusChanged && updates.status === "completed" && normalizedCompletionNote) {
          const completionNoteId = `act-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
          await tx.insert(crmDealActivities).values({
            id: completionNoteId,
            tenantId,
            dealId,
            conversationId: updated.conversationId || null,
            type: "note",
            title: `Conclusão da tarefa: ${updated.title}`,
            description: normalizedCompletionNote,
            status: "completed",
            completedAt: now,
            operatorId: operatorId || null,
            assignedToOperatorId: operatorId || null,
            assignedToOperatorIds: operatorId ? [operatorId] : [],
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      // Busca operadores relacionados
      const creatorOp = alias(operators, "upd_act_creator_op");
      const assignedOp = alias(operators, "upd_act_assigned_op");
      const [fullActivity] = await tx
        .select({
          activity: crmDealActivities,
          operatorName: creatorOp.name,
          assignedToOperatorName: assignedOp.name,
        })
        .from(crmDealActivities)
        .leftJoin(creatorOp, eq(crmDealActivities.operatorId, creatorOp.id))
        .leftJoin(assignedOp, eq(crmDealActivities.assignedToOperatorId, assignedOp.id))
        .where(eq(crmDealActivities.id, updated.id))
        .limit(1);

      const finalIds =
        Array.isArray(fullActivity.activity.assignedToOperatorIds) &&
        fullActivity.activity.assignedToOperatorIds.length > 0
          ? fullActivity.activity.assignedToOperatorIds
          : fullActivity.activity.assignedToOperatorId
          ? [fullActivity.activity.assignedToOperatorId]
          : [];
      let combinedAssignedName = fullActivity.assignedToOperatorName || null;
      if (finalIds.length > 1) {
        const assignedOps = await tx
          .select({ id: operators.id, name: operators.name })
          .from(operators)
          .where(and(inArray(operators.id, finalIds), eq(operators.tenantId, tenantId)));
        const mapById = new Map(assignedOps.map((o) => [o.id, o.name]));
        const orderedNames = finalIds.map((id) => mapById.get(id)).filter(Boolean);
        if (orderedNames.length > 0) combinedAssignedName = orderedNames.join(", ");
      }

      const result = {
        ...fullActivity.activity,
        assignedToOperatorIds: finalIds,
        operatorName: fullActivity.operatorName || null,
        assignedToOperatorName: combinedAssignedName,
      };
      return result;
    });

    this.emitUnifiedActionAudit({
      tenantId,
      operatorId,
      action: updatedResult.type === "note" ? "update_deal_note" : "update_task",
      entityType: updatedResult.type === "note" ? "note" : "task",
      entityId: updatedResult.id,
      details: {
        dealId,
        activityId: updatedResult.id,
        title: updatedResult.title,
        type: updatedResult.type,
        status: updatedResult.status,
      },
    });

    return updatedResult;
  }

  /**
   * Remove uma atividade da negociação.
   * Regra Inviolável E3: Notas comerciais imutáveis não podem ser excluídas.
   */
  async deleteDealActivity(
    tenantId: string,
    dealId: string,
    activityId: string,
    operatorId: string | null
  ): Promise<{ success: boolean; id: string }> {
    return await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(crmDealActivities)
        .where(
          and(
            eq(crmDealActivities.id, activityId),
            eq(crmDealActivities.dealId, dealId),
            eq(crmDealActivities.tenantId, tenantId)
          )
        )
        .limit(1);

      if (!current) {
        throw new CrmNotFoundError("Atividade não encontrada.");
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      if (current.type === "note") {
        throw new CrmValidationError(
          "Notas comerciais são registros históricos permanentes e não podem ser excluídas.",
          "NOTE_IS_IMMUTABLE"
        );
      }

      await tx
        .delete(crmDealActivities)
        .where(
          and(
            eq(crmDealActivities.id, activityId),
            eq(crmDealActivities.dealId, dealId),
            eq(crmDealActivities.tenantId, tenantId)
          )
        );

      await this.logDealEvent(
        tenantId,
        dealId,
        "activity_deleted",
        operatorId,
        {
          activityId,
          activityTitle: current.title,
        },
        tx
      );

      return { success: true, id: activityId };
    });
  }

  /**
   * Cria uma atividade ou nota comercial vinculada a um card específico com validações e transação atômica.
   */
  async createDealActivity(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    data: {
      type: "task" | "note" | "call" | "meeting" | "email" | "lunch" | "visit" | "whatsapp" | string;
      title: string;
      description?: string;
      dueDate?: Date | string | null;
      conversationId?: string | null;
      assignedToOperatorId?: string | null;
      assignedToOperatorIds?: string[] | null;
      status?: "pending" | "completed" | "cancelled";
      completed?: boolean;
    }
  ): Promise<
    CrmDealActivity & {
      operatorName: string | null;
      assignedToOperatorName: string | null;
    }
  > {
    if (!data.title || !data.title.trim()) {
      throw new CrmValidationError("Título da atividade é obrigatório.");
    }
    if (!data.type) {
      throw new CrmValidationError("Tipo de atividade é obrigatório.");
    }

    const createdResult = await db.transaction(async (tx) => {
      // 1. Valida existência do Deal no tenant
      const [deal] = await tx
        .select({ id: crmDeals.id })
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .limit(1);

      if (!deal) {
        throw new CrmNotFoundError(`Negociação (${dealId}) não encontrada no tenant ${tenantId}.`);
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      // 2. Se informada conversationId, valida no tenant
      if (data.conversationId) {
        const [conv] = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(and(eq(conversations.id, data.conversationId), eq(conversations.tenantId, tenantId)))
          .limit(1);

        if (!conv) {
          throw new CrmCrossTenantError(`Conversa (${data.conversationId}) não encontrada no tenant ${tenantId}.`);
        }
      }

      // 3. Se informado assignedToOperatorIds / assignedToOperatorId, valida no tenant
      const rawAssignedIds = Array.isArray(data.assignedToOperatorIds)
        ? data.assignedToOperatorIds.map((id) => String(id || "").trim()).filter(Boolean)
        : [];
      const fallbackSingle = data.assignedToOperatorId || operatorId || null;
      const uniqueAssignedIds = Array.from(
        new Set(rawAssignedIds.length > 0 ? rawAssignedIds : fallbackSingle ? [fallbackSingle] : [])
      );
      const assignedOpId = uniqueAssignedIds[0] || null;

      let assignedOpsById = new Map<string, string>();
      if (uniqueAssignedIds.length > 0) {
        const validOps = await tx
          .select({ id: operators.id, name: operators.name })
          .from(operators)
          .where(and(inArray(operators.id, uniqueAssignedIds), eq(operators.tenantId, tenantId)));

        if (validOps.length !== uniqueAssignedIds.length) {
          throw new CrmCrossTenantError(
            `Operador atribuído não encontrado no tenant ${tenantId}.`
          );
        }
        assignedOpsById = new Map(validOps.map((o) => [o.id, o.name]));
      }

      const id = `act-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      const now = new Date();
      const initialStatus =
        data.type === "note"
          ? "completed"
          : data.status === "completed" || data.completed
          ? "completed"
          : "pending";
      const completedAt = initialStatus === "completed" ? now : null;

      const [activity] = await tx
        .insert(crmDealActivities)
        .values({
          id,
          tenantId,
          dealId,
          conversationId: data.conversationId || null,
          type: data.type,
          title: data.title.trim(),
          description: data.description?.trim() || null,
          status: initialStatus,
          completedAt,
          dueDate: data.dueDate ? new Date(data.dueDate) : null,
          operatorId,
          assignedToOperatorId: assignedOpId,
          assignedToOperatorIds: uniqueAssignedIds,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      // Atualiza timestamp de atividade na negociação
      await tx
        .update(crmDeals)
        .set({ lastActivityAt: now, updatedAt: now })
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)));

      // Evento de auditoria
      await this.logDealEvent(
        tenantId,
        dealId,
        data.type === "note" ? "note_created" : "activity_created",
        operatorId,
        {
          activityId: activity.id,
          activityTitle: activity.title,
          type: activity.type,
          assignedToOperatorIds: uniqueAssignedIds,
        },
        tx
      );

      // Busca operadores relacionados para retorno enriquecido
      const creatorOp = alias(operators, "cre_act_creator_op");
      const assignedOp = alias(operators, "cre_act_assigned_op");
      const [fullActivity] = await tx
        .select({
          activity: crmDealActivities,
          operatorName: creatorOp.name,
          assignedToOperatorName: assignedOp.name,
        })
        .from(crmDealActivities)
        .leftJoin(creatorOp, eq(crmDealActivities.operatorId, creatorOp.id))
        .leftJoin(assignedOp, eq(crmDealActivities.assignedToOperatorId, assignedOp.id))
        .where(eq(crmDealActivities.id, activity.id))
        .limit(1);

      const orderedNames = uniqueAssignedIds
        .map((opId) => assignedOpsById.get(opId))
        .filter(Boolean) as string[];

      return {
        ...fullActivity.activity,
        assignedToOperatorIds: uniqueAssignedIds,
        operatorName: fullActivity.operatorName || null,
        assignedToOperatorName:
          orderedNames.length > 0
            ? orderedNames.join(", ")
            : fullActivity.assignedToOperatorName || null,
      };
    });

    this.emitUnifiedActionAudit({
      tenantId,
      operatorId,
      action: createdResult.type === "note" ? "create_deal_note" : "create_task",
      entityType: createdResult.type === "note" ? "note" : "task",
      entityId: createdResult.id,
      details: {
        dealId,
        activityId: createdResult.id,
        title: createdResult.title,
        type: createdResult.type,
        status: createdResult.status,
      },
    });

    return createdResult;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5.1. EVIDÊNCIAS DE MENSAGENS EM NEGOCIAÇÕES (crm_activity_messages)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Marca uma mensagem de conversa como evidência comercial de uma negociação.
   */
  async markMessageAsEvidence(
    tenantId: string,
    dealId: string,
    messageId: string,
    operatorId: string | null,
    note?: string,
    activityId?: string
  ): Promise<CrmActivityMessage> {
    // 1. Valida existência do deal no tenant
    const [deal] = await db
      .select({ id: crmDeals.id })
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!deal) {
      throw new Error("Negociação não encontrada neste tenant.");
    }

    await assertDealHasLinkedContact(db, tenantId, dealId);

    // 2. Valida existência da mensagem no tenant
    const [msg] = await db
      .select({ id: messages.id, content: messages.content })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.tenantId, tenantId)))
      .limit(1);

    if (!msg) {
      throw new Error("Mensagem não encontrada neste tenant.");
    }

    // 3. Insere registro de evidência
    const id = `evd-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const now = new Date();

    const [evidence] = await db
      .insert(crmActivityMessages)
      .values({
        id,
        tenantId,
        dealId,
        messageId,
        activityId: activityId || null,
        markedByOperatorId: operatorId,
        note: note?.trim() || null,
        createdAt: now,
      })
      .returning();

    // 4. Registra auditoria
    await this.logDealEvent(tenantId, dealId, "message_marked_as_evidence", operatorId, {
      messageId,
      evidenceId: id,
      note: note?.trim() || null,
      messagePreview: (msg.content || "").substring(0, 100),
    });

    return evidence;
  }

  /**
   * Remove a marcação de evidência de uma mensagem em uma negociação.
   */
  async unmarkMessageEvidence(
    tenantId: string,
    dealId: string,
    evidenceId: string,
    operatorId: string | null
  ): Promise<boolean> {
    await assertDealHasLinkedContact(db, tenantId, dealId);
    const [deleted] = await db
      .delete(crmActivityMessages)
      .where(
        and(
          eq(crmActivityMessages.id, evidenceId),
          eq(crmActivityMessages.tenantId, tenantId),
          eq(crmActivityMessages.dealId, dealId)
        )
      )
      .returning();

    if (deleted) {
      await this.logDealEvent(tenantId, dealId, "message_evidence_removed", operatorId, {
        evidenceId,
        messageId: deleted.messageId,
      });
      return true;
    }
    return false;
  }

  /**
   * Lista todas as mensagens de evidência de uma negociação.
   */
  async getDealEvidenceMessages(
    tenantId: string,
    dealId: string
  ): Promise<Array<CrmActivityMessage & { message: typeof messages.$inferSelect }>> {
    const raw = await db
      .select({
        evidence: crmActivityMessages,
        message: messages,
      })
      .from(crmActivityMessages)
      .innerJoin(messages, eq(crmActivityMessages.messageId, messages.id))
      .where(
        and(
          eq(crmActivityMessages.tenantId, tenantId),
          eq(crmActivityMessages.dealId, dealId)
        )
      )
      .orderBy(desc(crmActivityMessages.createdAt));

    return raw.map((r) => ({
      ...r.evidence,
      message: r.message,
    }));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 7. CATÁLOGO DE PRODUTOS & SERVIÇOS
  // ═══════════════════════════════════════════════════════════════════════════

  private normalizeUnitPriceInput(raw: string | number | null | undefined): string {
    if (typeof raw === "number") {
      return Number.isFinite(raw) && raw >= 0 ? raw.toFixed(2) : "0.00";
    }
    if (!raw) return "0.00";
    const cleaned = String(raw)
      .replace(/[R$\s]/gi, "")
      .trim();
    if (!cleaned) return "0.00";
    // Suporta tanto "14.373,14" (pt-BR) quanto "14373.14" (padrão decimal)
    const normalized =
      cleaned.includes(",") && cleaned.includes(".")
        ? cleaned.replace(/\./g, "").replace(",", ".")
        : cleaned.includes(",")
          ? cleaned.replace(",", ".")
          : cleaned;
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed.toFixed(2) : "0.00";
  }

  /**
   * Lista catálogo de produtos/itens com filtro de busca e tenant isolado.
   */
  async getProducts(
    tenantId: string,
    options?: { search?: string; isActive?: boolean }
  ): Promise<CrmProduct[]> {
    const conditions = [eq(crmProducts.tenantId, tenantId)];

    if (options?.isActive !== undefined) {
      conditions.push(eq(crmProducts.isActive, options.isActive));
    }

    if (options?.search) {
      const term = `%${options.search.trim()}%`;
      conditions.push(
        sql`(${crmProducts.name} ILIKE ${term} OR ${crmProducts.description} ILIKE ${term} OR ${crmProducts.sku} ILIKE ${term} OR ${crmProducts.category} ILIKE ${term})`
      );
    }

    return db
      .select()
      .from(crmProducts)
      .where(and(...conditions))
      .orderBy(asc(crmProducts.name));
  }

  /**
   * Cadastra novo produto no catálogo do tenant.
   */
  async createProduct(
    tenantId: string,
    data: {
      name: string;
      sku?: string | null;
      description?: string | null;
      unitPrice?: string | number;
      unit?: string;
      category?: string | null;
      isActive?: boolean;
      customFields?: CustomFieldValues;
    }
  ): Promise<CrmProduct> {
    const id = `prod-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const now = new Date();
    const price = this.normalizeUnitPriceInput(data.unitPrice);
    const customFields = validateFieldValues(await listCustomFields(tenantId, "product"), data.customFields, { requireOnCreate: true });

    const [product] = await db
      .insert(crmProducts)
      .values({
        id,
        tenantId,
        name: data.name.trim(),
        sku: data.sku?.trim() || null,
        description: data.description?.trim() || null,
        unitPrice: price,
        unit: data.unit || "UN",
        category: data.category?.trim() || null,
        customFields,
        isActive: data.isActive !== undefined ? data.isActive : true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return product;
  }

  /**
   * Atualiza informações de produto do catálogo.
   */
  async updateProduct(
    tenantId: string,
    productId: string,
    data: Partial<{
      name: string;
      sku: string | null;
      description: string | null;
      unitPrice: string | number;
      unit: string;
      category: string | null;
      isActive: boolean;
      customFields: CustomFieldValues;
    }>
  ): Promise<CrmProduct> {
    const updates: Record<string, any> = { updatedAt: new Date() };

    if (data.name !== undefined) updates.name = data.name.trim();
    if (data.sku !== undefined) updates.sku = data.sku?.trim() || null;
    if (data.description !== undefined) updates.description = data.description?.trim() || null;
    if (data.unitPrice !== undefined) {
      updates.unitPrice = this.normalizeUnitPriceInput(data.unitPrice);
    }
    if (data.unit !== undefined) updates.unit = data.unit;
    if (data.category !== undefined) updates.category = data.category?.trim() || null;
    if (data.isActive !== undefined) updates.isActive = data.isActive;
    if (data.customFields !== undefined) {
      const [current] = await db.select({ customFields: crmProducts.customFields }).from(crmProducts)
        .where(and(eq(crmProducts.id, productId), eq(crmProducts.tenantId, tenantId))).limit(1);
      if (!current) throw new CrmNotFoundError("Produto não encontrado.");
      const productFieldDefs = await listCustomFields(tenantId, "product");
      const currentProductCf =
        current.customFields &&
        typeof current.customFields === "object" &&
        !Array.isArray(current.customFields)
          ? (current.customFields as Record<string, unknown>)
          : {};
      const sanitizedCustomFields = stripUnchangedNonActiveCustomFields(
        productFieldDefs,
        data.customFields,
        currentProductCf,
      );
      const patch = validateFieldValues(productFieldDefs, sanitizedCustomFields);
      if (Object.keys(patch).length > 0) {
        updates.customFields = { ...currentProductCf, ...patch };
      }
    }

    const [updated] = await db
      .update(crmProducts)
      .set(updates)
      .where(and(eq(crmProducts.id, productId), eq(crmProducts.tenantId, tenantId)))
      .returning();

    if (!updated) {
      throw new CrmNotFoundError(`Produto não encontrado.`);
    }

    return updated;
  }

  /**
   * Remove produto do catálogo do tenant com isolamento estrito.
   */
  async deleteProduct(tenantId: string, productId: string): Promise<{ deletedId: string }> {
    const [deleted] = await db
      .delete(crmProducts)
      .where(and(eq(crmProducts.id, productId), eq(crmProducts.tenantId, tenantId)))
      .returning({ id: crmProducts.id });

    if (!deleted) {
      throw new CrmNotFoundError("Produto ou serviço não encontrado.");
    }

    return { deletedId: deleted.id };
  }

  /**
   * Importa um lote de produtos/serviços (CSV/JSON/Planilha) no catálogo do tenant.
   */
  async importProductsBatch(
    tenantId: string,
    items: Array<{
      id?: string;
      name: string;
      description?: string | null;
      unitPrice?: string | number;
      sku?: string | null;
      unit?: string | null;
      category?: string | null;
      isActive?: boolean;
    }>
  ): Promise<{ imported: number }> {
    const validItems = (items || []).filter(
      (it) => it && typeof it.name === "string" && it.name.trim().length > 0
    );
    if (validItems.length === 0) {
      return { imported: 0 };
    }

    const now = new Date();
    const BATCH = 200;
    let imported = 0;

    for (let i = 0; i < validItems.length; i += BATCH) {
      const slice = validItems.slice(i, i + BATCH).map((item, idx) => ({
        id:
          item.id && String(item.id).trim()
            ? String(item.id).trim()
            : `prod-imp-${Date.now()}-${i + idx}-${Math.random().toString(36).slice(2, 6)}`,
        tenantId,
        name: item.name.trim(),
        sku: item.sku?.trim() || null,
        description: item.description?.trim() || null,
        unitPrice: this.normalizeUnitPriceInput(item.unitPrice),
        unit: item.unit?.trim() || "UN",
        category: item.category?.trim() || null,
        customFields: {},
        isActive: item.isActive !== false,
        createdAt: now,
        updatedAt: now,
      }));

      await db
        .insert(crmProducts)
        .values(slice)
        .onConflictDoUpdate({
          target: crmProducts.id,
          set: {
            name: sql`EXCLUDED.name`,
            sku: sql`COALESCE(EXCLUDED.sku, ${crmProducts.sku})`,
            description: sql`COALESCE(EXCLUDED.description, ${crmProducts.description})`,
            unitPrice: sql`EXCLUDED.unit_price`,
            category: sql`COALESCE(EXCLUDED.category, ${crmProducts.category})`,
            updatedAt: now,
          },
        });

      imported += slice.length;
    }

    return { imported };
  }

  /**
   * Sincroniza todos os produtos da loja VTEX configurada para o tenant (Nome, Descrição, Valor, SKU, Categoria).
   */
  async syncProductsFromVtex(tenantId: string): Promise<{ synced: number; source: "live" | "seed" }> {
    const { readVtexConfig } = await import("../vtex/store");
    const { decodeHtmlEntities } = await import("../valentina/vtex-assistant-service");

    let account = "";
    let salesChannel = "1";
    let sellerId = "1";

    try {
      const state = await readVtexConfig(db as any, tenantId);
      account = state.settings.account || "";
      salesChannel = state.settings.salesChannel || "1";
      sellerId = state.settings.sellerId || "1";
    } catch {
      // Fallback para o catálogo configurado
    }

    if (!account && tenantId === "tecfag") {
      account = "tecfag";
    }

    const cleanHtml = (html: unknown, maxChars = 4000): string => {
      if (!html) return "";
      return decodeHtmlEntities(
        String(html)
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
          .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
          .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n")
          .replace(/<li\b[^>]*>/gi, "• ")
          .replace(/<td\b[^>]*>/gi, " | ")
          .replace(/<[^>]+>/g, " ")
      )
        .split("\n")
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter((line) => line.length > 0)
        .join("\n")
        .slice(0, maxChars)
        .trim();
    };

    const records: Array<{
      id: string;
      name: string;
      sku: string | null;
      description: string | null;
      unitPrice: string;
      unit: string;
      category: string | null;
      isActive: boolean;
    }> = [];

    let source: "live" | "seed" = "live";

    if (account) {
      try {
        const step = 50;
        const byId = new Map<string, (typeof records)[number]>();

        for (let from = 0; from < 2500; from += step) {
          const to = from + step - 1;
          const url = `https://${account}.vtexcommercestable.com.br/api/catalog_system/pub/products/search?sc=${salesChannel}&_from=${from}&_to=${to}`;
          const res = await fetch(url, {
            headers: {
              Accept: "application/json",
              "User-Agent": "Tecfag-CRM-Sync/1.0",
            },
            signal: AbortSignal.timeout(12000),
          });
          if (!res.ok && res.status !== 206) break;
          const batch = await res.json();
          if (!Array.isArray(batch) || batch.length === 0) break;

          for (const row of batch) {
            const productId = String(row?.productId || "").trim();
            const rawName = cleanHtml(row?.productName || "", 300).replace(/\s+/g, " ");
            if (!productId || !rawName) continue;

            const items = Array.isArray(row?.items) ? row.items : [];
            let chosenItem = items[0] || null;
            let chosenPrice = 0;

            for (const item of items) {
              const sellers = Array.isArray(item?.sellers) ? item.sellers : [];
              const seller =
                sellers.find((s: any) => String(s?.sellerId || "") === sellerId) ||
                sellers.find((s: any) => s?.sellerDefault) ||
                sellers[0];
              const offer = seller?.commertialOffer || {};
              const price = Number(offer.Price || 0);
              const listPrice = Number(offer.ListPrice || 0);
              const candidatePrice = price > 0 ? price : listPrice > 0 ? listPrice : 0;
              if (candidatePrice > 0) {
                chosenItem = item;
                chosenPrice = candidatePrice;
                break;
              }
            }

            const refList = Array.isArray(chosenItem?.referenceId) ? chosenItem.referenceId : [];
            const sku =
              String(
                refList.find((r: any) => r?.Key === "RefId")?.Value ||
                  refList[0]?.Value ||
                  row?.productReference ||
                  chosenItem?.itemId ||
                  productId
              ).trim() || null;

            const rawDesc =
              row?.description ||
              (Array.isArray(row?.["Descrição"]) ? row["Descrição"][0] : "") ||
              row?.metaTagDescription ||
              "";
            const description = cleanHtml(rawDesc, 4000) || null;
            const rawCats = Array.isArray(row?.categories) ? row.categories : [];
            const firstCat = String(rawCats[0] || "")
              .split("/")
              .map((s) => s.trim())
              .filter(Boolean);
            const category = firstCat.length > 0 ? firstCat.join(" > ") : null;

            const id = tenantId === "tecfag" ? `prod-vtex-${productId}` : `prod-vtex-${tenantId}-${productId}`;
            if (!byId.has(id)) {
              byId.set(id, {
                id,
                name: rawName,
                sku,
                description,
                unitPrice: Number.isFinite(chosenPrice) && chosenPrice >= 0 ? chosenPrice.toFixed(2) : "0.00",
                unit: "UN",
                category,
                isActive: true,
              });
            }
          }

          if (batch.length < step) break;
        }

        records.push(...byId.values());
      } catch (err) {
        console.warn("[CRM Products VTEX Sync] Falha na consulta live, verificando seed local:", err);
      }
    }

    if (records.length === 0 && tenantId === "tecfag") {
      const seedPath = path.resolve(process.cwd(), "scripts/data/tecfag-vtex-products-seed.json");
      if (fs.existsSync(seedPath)) {
        const raw = JSON.parse(fs.readFileSync(seedPath, "utf8"));
        if (Array.isArray(raw?.products)) {
          source = "seed";
          for (const p of raw.products) {
            records.push({
              id: String(p.id),
              name: String(p.name || "").trim(),
              sku: p.sku ? String(p.sku).trim() : null,
              description: p.description ? String(p.description).trim() : null,
              unitPrice: this.normalizeUnitPriceInput(p.unitPrice),
              unit: String(p.unit || "UN"),
              category: p.category ? String(p.category).trim() : null,
              isActive: p.isActive !== false,
            });
          }
        }
      }
    }

    if (records.length === 0) {
      throw new Error("Nenhum produto encontrado na loja VTEX configurada para este tenant.");
    }

    const result = await this.importProductsBatch(tenantId, records);
    return { synced: result.imported, source };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 8. ITENS DA NEGOCIAÇÃO & RECÁLCULO AUTOMÁTICO
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Lista itens de produtos vinculados a uma negociação.
   */
  async getDealProducts(tenantId: string, dealId: string): Promise<CrmDealProduct[]> {
    return db
      .select()
      .from(crmDealProducts)
      .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, dealId)))
      .orderBy(asc(crmDealProducts.createdAt));
  }

  /**
   * Recalcula o valor total da negociação com base nos itens cadastrados.
   * Utiliza centavos inteiros para precisão monetária absoluta.
   */
  async recalculateDealValue(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    executor: any = db
  ): Promise<string> {
    const items = await executor
      .select({ totalPrice: crmDealProducts.totalPrice })
      .from(crmDealProducts)
      .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, dealId)));

    const totalCents = items.reduce((acc: number, item: any) => {
      return acc + Math.round((parseFloat(item.totalPrice) || 0) * 100);
    }, 0);

    const formattedValue = (totalCents / 100).toFixed(2);

    const [currentDeal] = await executor
      .select({ value: crmDeals.value })
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (currentDeal && currentDeal.value !== formattedValue) {
      await executor
        .update(crmDeals)
        .set({
          value: formattedValue,
          updatedAt: new Date(),
          lastActivityAt: new Date(),
        })
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)));

      await this.logDealEvent(tenantId, dealId, "value_changed", operatorId, {
        previousValue: currentDeal.value,
        newValue: formattedValue,
        source: "deal_products_recalculation",
      });
    }

    return formattedValue;
  }

  /**
   * Adiciona um produto/item à negociação com execução 100% atômica (transacional),
   * validações comerciais rigorosas e cálculo monetário seguro.
   */
  async addDealProduct(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    data: {
      productId?: string | null;
      name: string;
      quantity: number | string;
      unitPrice: number | string;
      discountPercent?: number | string;
      discountAmount?: number | string;
      notes?: string | null;
    }
  ): Promise<CrmDealProduct> {
    // 1. Validações comerciais estritas
    const name = data.name?.trim();
    if (!name) {
      throw new Error("O nome do produto é obrigatório e não pode ser vazio.");
    }

    const qty = typeof data.quantity === "number" ? data.quantity : parseFloat(String(data.quantity));
    if (isNaN(qty) || qty <= 0 || !isFinite(qty)) {
      throw new Error(`Quantidade inválida: ${data.quantity}. Deve ser um valor numérico estritamente maior que zero.`);
    }

    const price = typeof data.unitPrice === "number" ? data.unitPrice : parseFloat(String(data.unitPrice));
    if (isNaN(price) || price < 0 || !isFinite(price)) {
      throw new Error(`Preço unitário inválido: ${data.unitPrice}. Não pode ser negativo.`);
    }

    const unitPriceCents = Math.round(price * 100);
    const rawTotalCents = Math.round(qty * unitPriceCents);

    let discount = 0;
    let discountedTotalCents = rawTotalCents;

    if (data.discountAmount !== undefined && data.discountAmount !== null && String(data.discountAmount).trim() !== "") {
      const amountVal =
        typeof data.discountAmount === "number"
          ? data.discountAmount
          : parseFloat(String(data.discountAmount).replace(",", "."));
      if (isNaN(amountVal) || amountVal < 0 || !isFinite(amountVal)) {
        throw new Error(`Desconto em R$ inválido: ${data.discountAmount}.`);
      }
      const discountCents = Math.min(rawTotalCents, Math.max(0, Math.round(amountVal * 100)));
      discountedTotalCents = Math.max(0, rawTotalCents - discountCents);
      discount = rawTotalCents > 0 ? Math.min(100, Math.max(0, (discountCents / rawTotalCents) * 100)) : 0;
    } else {
      discount =
        typeof data.discountPercent === "number"
          ? data.discountPercent
          : parseFloat(String(data.discountPercent ?? "0").replace(",", "."));
      if (isNaN(discount) || discount < 0 || discount > 100 || !isFinite(discount)) {
        throw new Error(`Desconto percentual inválido: ${data.discountPercent}. Deve estar estritamente entre 0% e 100%.`);
      }
      const discountFactor = (100 - discount) / 100;
      discountedTotalCents = Math.max(0, Math.round(rawTotalCents * discountFactor));
    }

    const formattedItemTotal = (discountedTotalCents / 100).toFixed(2);

    // 2. Execução Atômica dentro de Transação
    const insertedProduct = await db.transaction(async (tx) => {
      // 2.1. Trava e validação de pertencimento do Deal ao tenant
      const [deal] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .for("update")
        .limit(1);

      if (!deal) {
        throw new Error(`Negociação ${dealId} não encontrada ou não pertence ao tenant ${tenantId}.`);
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      // 2.2. Se productId informado, valida pertencimento ao tenant
      if (data.productId) {
        const [prod] = await tx
          .select()
          .from(crmProducts)
          .where(and(eq(crmProducts.id, data.productId), eq(crmProducts.tenantId, tenantId)))
          .limit(1);

        if (!prod) {
          throw new Error(`O produto selecionado (${data.productId}) não pertence ao tenant ${tenantId}.`);
        }
      }

      const id = `dp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      const now = new Date();

      // 2.3. Inserção do Item
      const [inserted] = await tx
        .insert(crmDealProducts)
        .values({
          id,
          tenantId,
          dealId,
          productId: data.productId || null,
          name,
          quantity: qty.toFixed(3),
          unitPrice: (unitPriceCents / 100).toFixed(2),
          discountPercent: discount.toFixed(2),
          totalPrice: formattedItemTotal,
          notes: data.notes?.trim() || null,
          createdAt: now,
        })
        .returning();

      // 2.4. Recálculo atômico do valor total somando todos os itens
      const allItems = await tx
        .select({ totalPrice: crmDealProducts.totalPrice })
        .from(crmDealProducts)
        .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, dealId)));

      const totalCentsSum = allItems.reduce((acc: number, item: any) => {
        return acc + Math.round((parseFloat(item.totalPrice) || 0) * 100);
      }, 0);

      const newDealValue = (totalCentsSum / 100).toFixed(2);

      await tx
        .update(crmDeals)
        .set({
          value: newDealValue,
          updatedAt: now,
          lastActivityAt: now,
        })
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)));

      // 2.5. Auditoria imutável dentro da mesma transação
      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType: "product_added",
        operatorId,
        metadata: {
          dealProductId: id,
          productId: data.productId || null,
          name: inserted.name,
          quantity: inserted.quantity,
          unitPrice: inserted.unitPrice,
          discountPercent: inserted.discountPercent,
          totalPrice: inserted.totalPrice,
          previousDealValue: deal.value,
          newDealValue,
        },
        createdAt: now,
      });

      return inserted;
    });

    this.emitDealProductsChangedPostCommit(
      tenantId,
      dealId,
      operatorId,
      ["products", "value"],
      "crm_deal_product_added",
    );

    return insertedProduct;
  }

  /**
   * Atualiza quantidade, preço unitário ou desconto (% ou R$) de um item já vinculado à negociação,
   * recalculando atomicamente o subtotal do item e o valor total da negociação.
   */
  async updateDealProduct(
    tenantId: string,
    dealId: string,
    dealProductId: string,
    operatorId: string | null,
    data: {
      quantity?: number | string;
      unitPrice?: number | string;
      discountPercent?: number | string;
      discountAmount?: number | string;
      notes?: string | null;
    }
  ): Promise<CrmDealProduct> {
    const updatedProduct = await db.transaction(async (tx) => {
      const [deal] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .for("update")
        .limit(1);

      if (!deal) {
        throw new CrmNotFoundError("Negociação não encontrada.");
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      const [existing] = await tx
        .select()
        .from(crmDealProducts)
        .where(
          and(
            eq(crmDealProducts.id, dealProductId),
            eq(crmDealProducts.tenantId, tenantId),
            eq(crmDealProducts.dealId, dealId)
          )
        )
        .limit(1);

      if (!existing) {
        throw new CrmNotFoundError("Item da negociação não encontrado.");
      }

      const qty =
        data.quantity !== undefined
          ? typeof data.quantity === "number"
            ? data.quantity
            : parseFloat(String(data.quantity).replace(",", "."))
          : parseFloat(String(existing.quantity || "1"));

      if (isNaN(qty) || qty <= 0 || !isFinite(qty)) {
        throw new CrmValidationError("Quantidade deve ser maior que zero.");
      }

      const price =
        data.unitPrice !== undefined
          ? typeof data.unitPrice === "number"
            ? data.unitPrice
            : parseFloat(String(data.unitPrice).replace(",", "."))
          : parseFloat(String(existing.unitPrice || "0"));

      if (isNaN(price) || price < 0 || !isFinite(price)) {
        throw new CrmValidationError("Preço unitário não pode ser negativo.");
      }

      const unitPriceCents = Math.round(price * 100);
      const rawTotalCents = Math.round(qty * unitPriceCents);

      let discount = parseFloat(String(existing.discountPercent || "0")) || 0;
      let discountedTotalCents = rawTotalCents;

      if (data.discountAmount !== undefined && data.discountAmount !== null && String(data.discountAmount).trim() !== "") {
        const amountVal =
          typeof data.discountAmount === "number"
            ? data.discountAmount
            : parseFloat(String(data.discountAmount).replace(",", "."));
        if (isNaN(amountVal) || amountVal < 0 || !isFinite(amountVal)) {
          throw new CrmValidationError("Valor de desconto inválido.");
        }
        const discountCents = Math.min(rawTotalCents, Math.max(0, Math.round(amountVal * 100)));
        discountedTotalCents = Math.max(0, rawTotalCents - discountCents);
        discount = rawTotalCents > 0 ? Math.min(100, Math.max(0, (discountCents / rawTotalCents) * 100)) : 0;
      } else {
        if (data.discountPercent !== undefined && data.discountPercent !== null && String(data.discountPercent).trim() !== "") {
          discount =
            typeof data.discountPercent === "number"
              ? data.discountPercent
              : parseFloat(String(data.discountPercent).replace(",", "."));
        }
        if (isNaN(discount) || discount < 0 || discount > 100 || !isFinite(discount)) {
          throw new CrmValidationError("Desconto percentual deve estar entre 0% e 100%.");
        }
        const discountFactor = (100 - discount) / 100;
        discountedTotalCents = Math.max(0, Math.round(rawTotalCents * discountFactor));
      }

      const formattedItemTotal = (discountedTotalCents / 100).toFixed(2);
      const now = new Date();

      const [updated] = await tx
        .update(crmDealProducts)
        .set({
          quantity: qty.toFixed(3),
          unitPrice: (unitPriceCents / 100).toFixed(2),
          discountPercent: discount.toFixed(2),
          totalPrice: formattedItemTotal,
          ...(data.notes !== undefined ? { notes: data.notes?.trim() || null } : {}),
        })
        .where(
          and(
            eq(crmDealProducts.id, dealProductId),
            eq(crmDealProducts.tenantId, tenantId),
            eq(crmDealProducts.dealId, dealId)
          )
        )
        .returning();

      const allItems = await tx
        .select({ totalPrice: crmDealProducts.totalPrice })
        .from(crmDealProducts)
        .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, dealId)));

      const totalCentsSum = allItems.reduce((acc: number, item: any) => {
        return acc + Math.round((parseFloat(item.totalPrice) || 0) * 100);
      }, 0);

      const newDealValue = (totalCentsSum / 100).toFixed(2);

      await tx
        .update(crmDeals)
        .set({
          value: newDealValue,
          updatedAt: now,
          lastActivityAt: now,
        })
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)));

      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType: "value_changed",
        operatorId,
        metadata: {
          source: "deal_product_discount_updated",
          dealProductId,
          productName: updated.name,
          quantity: updated.quantity,
          unitPrice: updated.unitPrice,
          discountPercent: updated.discountPercent,
          totalPrice: updated.totalPrice,
          previousValue: deal.value,
          newValue: newDealValue,
        },
        createdAt: now,
      });

      return updated;
    });

    this.emitDealProductsChangedPostCommit(
      tenantId,
      dealId,
      operatorId,
      ["products", "value"],
      "crm_deal_product_updated",
    );

    return updatedProduct;
  }

  /**
   * Aplica um desconto geral (% ou R$) distribuído em todos os itens da negociação.
   */
  async applyDealGlobalDiscount(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    data: {
      discountPercent?: number | string;
      discountAmount?: number | string;
    }
  ): Promise<{ newDealValue: string; updatedCount: number }> {
    const discountResult = await db.transaction(async (tx) => {
      const [deal] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .for("update")
        .limit(1);

      if (!deal) {
        throw new CrmNotFoundError("Negociação não encontrada.");
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      const items = await tx
        .select()
        .from(crmDealProducts)
        .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, dealId)));

      if (items.length === 0) {
        throw new CrmValidationError("A negociação não possui itens cadastrados para aplicar desconto.");
      }

      const rawCentsList = items.map((item) => {
        const q = parseFloat(String(item.quantity || "1")) || 1;
        const pCents = Math.round((parseFloat(String(item.unitPrice || "0")) || 0) * 100);
        return Math.round(q * pCents);
      });
      const totalRawCents = rawCentsList.reduce((a, b) => a + b, 0);

      let targetPercent = 0;
      let targetDiscountCents: number | null = null;

      if (data.discountAmount !== undefined && data.discountAmount !== null && String(data.discountAmount).trim() !== "") {
        const amt =
          typeof data.discountAmount === "number"
            ? data.discountAmount
            : parseFloat(String(data.discountAmount).replace(",", "."));
        if (isNaN(amt) || amt < 0 || !isFinite(amt)) {
          throw new CrmValidationError("Valor de desconto inválido.");
        }
        targetDiscountCents = Math.min(totalRawCents, Math.max(0, Math.round(amt * 100)));
        targetPercent = totalRawCents > 0 ? Math.min(100, Math.max(0, (targetDiscountCents / totalRawCents) * 100)) : 0;
      } else {
        targetPercent =
          typeof data.discountPercent === "number"
            ? data.discountPercent
            : parseFloat(String(data.discountPercent ?? "0").replace(",", "."));
        if (isNaN(targetPercent) || targetPercent < 0 || targetPercent > 100 || !isFinite(targetPercent)) {
          throw new CrmValidationError("Desconto percentual deve estar entre 0% e 100%.");
        }
      }

      const now = new Date();
      let remainingDiscountCents = targetDiscountCents ?? 0;
      let totalFinalCents = 0;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const rawCents = rawCentsList[i];
        let itemFinalCents = rawCents;
        let itemDiscountPct = targetPercent;

        if (targetDiscountCents !== null) {
          const itemDiscCents =
            i === items.length - 1
              ? Math.min(rawCents, Math.max(0, remainingDiscountCents))
              : totalRawCents > 0
                ? Math.min(rawCents, Math.round((rawCents / totalRawCents) * targetDiscountCents))
                : 0;
          remainingDiscountCents = Math.max(0, remainingDiscountCents - itemDiscCents);
          itemFinalCents = Math.max(0, rawCents - itemDiscCents);
          itemDiscountPct = rawCents > 0 ? Math.min(100, Math.max(0, (itemDiscCents / rawCents) * 100)) : 0;
        } else {
          itemFinalCents = Math.max(0, Math.round(rawCents * ((100 - targetPercent) / 100)));
        }

        totalFinalCents += itemFinalCents;

        await tx
          .update(crmDealProducts)
          .set({
            discountPercent: itemDiscountPct.toFixed(2),
            totalPrice: (itemFinalCents / 100).toFixed(2),
          })
          .where(and(eq(crmDealProducts.id, item.id), eq(crmDealProducts.tenantId, tenantId)));
      }

      const newDealValue = (totalFinalCents / 100).toFixed(2);

      await tx
        .update(crmDeals)
        .set({
          value: newDealValue,
          updatedAt: now,
          lastActivityAt: now,
        })
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)));

      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType: "value_changed",
        operatorId,
        metadata: {
          source: "deal_global_discount_applied",
          discountPercent: targetPercent.toFixed(2),
          previousValue: deal.value,
          newValue: newDealValue,
        },
        createdAt: now,
      });

      return { newDealValue, updatedCount: items.length };
    });

    this.emitDealProductsChangedPostCommit(
      tenantId,
      dealId,
      operatorId,
      ["products", "value"],
      "crm_deal_global_discount",
    );
    void import("../marketing/cwr-classification-reeval")
      .then(({ scheduleCwrClassificationReeval }) =>
        scheduleCwrClassificationReeval(tenantId, dealId, "value_changed", {
          actorOperatorId: operatorId,
          origin: "crm_deal_global_discount",
        }),
      )
      .catch(() => {});

    return discountResult;
  }

  /**
   * Remove item de produto da negociação com execução 100% transacional e atômica.
   */
  async removeDealProduct(
    tenantId: string,
    dealId: string,
    dealProductId: string,
    operatorId: string | null
  ): Promise<boolean> {
    const removed = await db.transaction(async (tx) => {
      // 1. Valida Deal pertencente ao tenant com lock
      const [deal] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .for("update")
        .limit(1);

      if (!deal) {
        throw new Error(`Negociação ${dealId} não encontrada ou não pertence ao tenant ${tenantId}.`);
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      // 2. Valida Item pertencente ao Deal e ao Tenant
      const [existing] = await tx
        .select()
        .from(crmDealProducts)
        .where(
          and(
            eq(crmDealProducts.id, dealProductId),
            eq(crmDealProducts.tenantId, tenantId),
            eq(crmDealProducts.dealId, dealId)
          )
        )
        .limit(1);

      if (!existing) {
        return false;
      }

      const now = new Date();

      // 3. Remove o item
      await tx
        .delete(crmDealProducts)
        .where(
          and(
            eq(crmDealProducts.id, dealProductId),
            eq(crmDealProducts.tenantId, tenantId),
            eq(crmDealProducts.dealId, dealId)
          )
        );

      // 4. Recalcula o total restante dos itens
      const remainingItems = await tx
        .select({ totalPrice: crmDealProducts.totalPrice })
        .from(crmDealProducts)
        .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, dealId)));

      const totalCentsSum = remainingItems.reduce((acc: number, item: any) => {
        return acc + Math.round((parseFloat(item.totalPrice) || 0) * 100);
      }, 0);

      const newDealValue = (totalCentsSum / 100).toFixed(2);

      await tx
        .update(crmDeals)
        .set({
          value: newDealValue,
          updatedAt: now,
          lastActivityAt: now,
        })
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)));

      // 5. Auditoria imutável dentro da transação
      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType: "product_removed",
        operatorId,
        metadata: {
          dealProductId,
          name: existing.name,
          removedTotalPrice: existing.totalPrice,
          previousDealValue: deal.value,
          newDealValue,
        },
        createdAt: now,
      });

      return true;
    });

    if (removed) {
      this.emitDealProductsChangedPostCommit(
        tenantId,
        dealId,
        operatorId,
        ["products", "value"],
        "crm_deal_product_removed",
      );
    }

    return removed;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 9. PROPOSTAS & ORÇAMENTOS COMERCIAIS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Lista propostas emitidas para uma negociação.
   */
  async getProposals(tenantId: string, dealId: string): Promise<CrmProposal[]> {
    return db
      .select()
      .from(crmProposals)
      .where(and(eq(crmProposals.tenantId, tenantId), eq(crmProposals.dealId, dealId)))
      .orderBy(desc(crmProposals.createdAt));
  }

  /**
   * Emite uma proposta comercial formal baseada nos itens do deal com numeração segura
   * para concorrência via pg_advisory_xact_lock e snapshot imutável em centavos.
   */
  async createProposal(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    data: {
      title?: string;
      paymentTerms?: string;
      deliveryTerms?: string;
      validityDays?: number;
      notes?: string;
    }
  ): Promise<CrmProposal> {
    return await db.transaction(async (tx) => {
      // 1. Lock e validação de pertencimento do Deal ao tenant
      const [deal] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .for("update")
        .limit(1);

      if (!deal) {
        throw new Error(`Negociação ${dealId} não encontrada ou não pertence ao tenant ${tenantId}.`);
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      // 2. Lock transacional contra race conditions na numeração da proposta
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('crm_proposal_seq_' || ${tenantId}))`);

      const currentYear = new Date().getFullYear();
      const countResult = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(crmProposals)
        .where(
          and(
            eq(crmProposals.tenantId, tenantId),
            sql`extract(year from ${crmProposals.createdAt}) = ${currentYear}`
          )
        );

      const nextSeq = (countResult[0]?.count || 0) + 1;
      const proposalNumber = `PROP-${currentYear}-${String(nextSeq).padStart(4, "0")}`;

      // 3. Obter itens do deal para o snapshot imutável com cálculos em centavos
      const items = await tx
        .select()
        .from(crmDealProducts)
        .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, dealId)))
        .orderBy(asc(crmDealProducts.createdAt));

      let subtotalCents = 0;
      let totalDiscountCents = 0;

      const serializedItems = items.map((it) => {
        const q = parseFloat(it.quantity) || 0;
        const up = parseFloat(it.unitPrice) || 0;
        const disc = parseFloat(it.discountPercent) || 0;

        const upCents = Math.round(up * 100);
        const baseCents = Math.round(q * upCents);
        const discCents = Math.round(baseCents * (disc / 100));
        const totalCents = Math.max(0, baseCents - discCents);

        subtotalCents += baseCents;
        totalDiscountCents += discCents;

        return {
          id: it.id,
          productId: it.productId,
          name: it.name,
          quantity: it.quantity,
          unitPrice: (upCents / 100).toFixed(2),
          discountPercent: it.discountPercent,
          totalPrice: (totalCents / 100).toFixed(2),
          notes: it.notes,
        };
      });

      // Se não houver itens cadastrados mas o deal tiver valor, usa o valor do deal como subtotal
      if (serializedItems.length === 0 && deal.value && parseFloat(deal.value) > 0) {
        const v = parseFloat(deal.value);
        const vCents = Math.round(v * 100);
        subtotalCents = vCents;
        serializedItems.push({
          id: `temp-${Date.now()}`,
          productId: null,
          name: deal.title,
          quantity: "1.000",
          unitPrice: (vCents / 100).toFixed(2),
          discountPercent: "0.00",
          totalPrice: (vCents / 100).toFixed(2),
          notes: null,
        });
      }

      const finalTotalCents = Math.max(0, subtotalCents - totalDiscountCents);

      const validityDays = data.validityDays ? parseInt(String(data.validityDays), 10) : 15;
      if (isNaN(validityDays) || validityDays <= 0) {
        throw new Error("Validade da proposta deve ser um número de dias maior que zero.");
      }

      const id = `prop-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      const now = new Date();

      const [proposal] = await tx
        .insert(crmProposals)
        .values({
          id,
          tenantId,
          dealId,
          proposalNumber,
          title: data.title?.trim() || `Proposta Comercial - ${deal.title}`,
          status: "draft",
          subtotal: (subtotalCents / 100).toFixed(2),
          discount: (totalDiscountCents / 100).toFixed(2),
          total: (finalTotalCents / 100).toFixed(2),
          paymentTerms: data.paymentTerms?.trim() || "À vista / Boleto bancário 30 dias",
          deliveryTerms: data.deliveryTerms?.trim() || "FOB - Retirada na fábrica ou frete a combinar",
          validityDays,
          items: serializedItems,
          notes: data.notes?.trim() || null,
          createdOperatorId: operatorId || null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      // Auditoria dentro da mesma transação
      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType: "proposal_created",
        operatorId,
        metadata: {
          proposalId: id,
          proposalNumber,
          total: proposal.total,
        },
        createdAt: now,
      });

      return proposal;
    });
  }

  /**
   * Atualiza status de uma proposta comercial ('draft' | 'copied' | 'sent' | 'accepted' | 'rejected' | 'expired').
   */
  async updateProposalStatus(
    tenantId: string,
    proposalId: string,
    operatorId: string | null,
    status: "draft" | "copied" | "sent" | "accepted" | "rejected" | "expired",
    metadata?: Record<string, any>,
    expectedDealId?: string
  ): Promise<CrmProposal> {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(crmProposals)
        .where(and(eq(crmProposals.id, proposalId), eq(crmProposals.tenantId, tenantId), expectedDealId ? eq(crmProposals.dealId, expectedDealId) : undefined))
        .for("update")
        .limit(1);

      if (!existing) {
        throw new Error(`Proposta ${proposalId} não encontrada para o tenant ${tenantId}.`);
      }

      await assertDealHasLinkedContact(tx, tenantId, existing.dealId);

      const updates: Partial<typeof crmProposals.$inferInsert> = {
        status,
        updatedAt: new Date(),
      };

      if (status === "sent" && !existing.sentAt) {
        updates.sentAt = new Date();
      } else if (status === "accepted" && !existing.acceptedAt) {
        updates.acceptedAt = new Date();
      } else if (status === "rejected" && !existing.rejectedAt) {
        updates.rejectedAt = new Date();
      }

      const [updated] = await tx
        .update(crmProposals)
        .set(updates)
        .where(and(eq(crmProposals.id, proposalId), eq(crmProposals.tenantId, tenantId), expectedDealId ? eq(crmProposals.dealId, expectedDealId) : undefined))
        .returning();

      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId: existing.dealId,
        eventType: "proposal_status_changed",
        operatorId,
        metadata: {
          proposalId,
          proposalNumber: existing.proposalNumber,
          previousStatus: existing.status,
          newStatus: status,
          ...(metadata || {}),
        },
        createdAt: new Date(),
      });

      return updated;
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 7. ARQUIVOS DA NEGOCIAÇÃO (crm_deal_files)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Registra um anexo/arquivo associado ao negócio, com limite de tamanho (max 25MB),
   * validação de tenant e vínculo opcional a uma conversa.
   */
  async uploadDealFile(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    data: {
      id?: string;
      fileName: string;
      fileSize: number;
      mimeType: string;
      storagePath: string;
      conversationId?: string | null;
      metadata?: Record<string, any>;
      contentBuffer?: Buffer | null;
      base64Data?: string | null;
    }
  ): Promise<CrmDealFile> {
    const normalizedMimeType = resolveDealFileMimeType(data.fileName, data.mimeType);
    const MAX_SIZE = 100 * 1024 * 1024;
    if (data.fileSize <= 0 || data.fileSize > MAX_SIZE) {
      throw new Error(`Tamanho de arquivo inválido (${data.fileSize} bytes). Limite máximo é de 100MB.`);
    }

    const binaryBuffer =
      data.contentBuffer && data.contentBuffer.length > 0
        ? data.contentBuffer
        : typeof data.base64Data === "string" && data.base64Data.trim().length > 0
          ? Buffer.from(data.base64Data.trim(), "base64")
          : null;

    // Upload para Object Storage FORA da transação PostgreSQL para evitar segurar conexão/lock
    let preparedBucketStorage: PreparedMediaFileStorage | null = null;
    if (binaryBuffer && binaryBuffer.length > 0) {
      preparedBucketStorage = await prepareMediaFileStorage({
        tenantId,
        buffer: binaryBuffer,
        mimeType: normalizedMimeType,
        fileName: data.fileName,
        namespace: "crm-files",
      });
    }

    return await db.transaction(async (tx) => {
      // 1. Valida que o Deal pertence ao tenant
      const [deal] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .limit(1);

      if (!deal) {
        throw new Error(`Negociação ${dealId} não encontrada para o tenant ${tenantId}.`);
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      // 3. Se houver conversationId, valida que pertence ao tenant
      if (data.conversationId) {
        const [conv] = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(and(eq(conversations.id, data.conversationId), eq(conversations.tenantId, tenantId)))
          .limit(1);

        if (!conv) {
          throw new Error(`Conversa ${data.conversationId} não pertence ao tenant ${tenantId}.`);
        }
      }

      const id =
        data.id && data.id.trim().length > 0
          ? data.id.trim()
          : `dfile-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
      const now = new Date();
      const storedInS3 = preparedBucketStorage?.storageProvider === "s3_bucket" && Boolean(preparedBucketStorage.storageKey);

      const [newFile] = await tx
        .insert(crmDealFiles)
        .values({
          id,
          tenantId,
          dealId,
          conversationId: data.conversationId || null,
          uploadedByOperatorId: operatorId,
          fileName: data.fileName.trim(),
          fileSize: data.fileSize,
          mimeType: normalizedMimeType,
          storagePath: data.storagePath,
          storageProvider: storedInS3 ? "s3_bucket" : "postgres_chunks",
          storageKey: storedInS3 ? preparedBucketStorage!.storageKey : null,
          sha256: preparedBucketStorage?.sha256 ?? null,
          metadata: data.metadata || {},
          createdAt: now,
        })
        .returning();

      if (!storedInS3 && binaryBuffer && binaryBuffer.length > 0) {
        await persistDealFileBinaryChunks(tx, tenantId, id, binaryBuffer);
      }

      // Registra evento de auditoria
      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType: "deal_file_uploaded",
        operatorId,
        metadata: {
          fileId: id,
          fileName: data.fileName,
          fileSize: data.fileSize,
          mimeType: normalizedMimeType,
          conversationId: data.conversationId || null,
        },
        createdAt: now,
      });

      return newFile;
    });
  }

  /**
   * Lista os arquivos anexados à negociação.
   */
  async getDealFiles(
    tenantId: string,
    dealId: string
  ): Promise<Array<CrmDealFile & { uploaderName?: string | null; uploaderAvatar?: string | null }>> {
    // 1. Valida pertencimento do Deal ao tenant
    const [deal] = await db
      .select({ id: crmDeals.id })
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!deal) {
      throw new Error(`Negociação ${dealId} não encontrada para o tenant ${tenantId}.`);
    }

    const files = await db
      .select({
        id: crmDealFiles.id,
        tenantId: crmDealFiles.tenantId,
        dealId: crmDealFiles.dealId,
        conversationId: crmDealFiles.conversationId,
        uploadedByOperatorId: crmDealFiles.uploadedByOperatorId,
        fileName: crmDealFiles.fileName,
        fileSize: crmDealFiles.fileSize,
        mimeType: crmDealFiles.mimeType,
        storagePath: crmDealFiles.storagePath,
        storageProvider: crmDealFiles.storageProvider,
        storageKey: crmDealFiles.storageKey,
        sha256: crmDealFiles.sha256,
        metadata: crmDealFiles.metadata,
        createdAt: crmDealFiles.createdAt,
        uploaderName: operators.name,
        uploaderAvatar: operators.avatar,
      })
      .from(crmDealFiles)
      .leftJoin(operators, eq(crmDealFiles.uploadedByOperatorId, operators.id))
      .where(and(eq(crmDealFiles.tenantId, tenantId), eq(crmDealFiles.dealId, dealId)))
      .orderBy(desc(crmDealFiles.createdAt));

    return files as any;
  }

  /**
   * Obtém um arquivo específico da negociação pelo ID.
   */
  async getDealFileById(
    tenantId: string,
    dealId: string,
    fileId: string
  ): Promise<(CrmDealFile & { uploaderName?: string | null; uploaderAvatar?: string | null }) | null> {
    const [deal] = await db
      .select({ id: crmDeals.id })
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!deal) return null;

    const [file] = await db
      .select({
        id: crmDealFiles.id,
        tenantId: crmDealFiles.tenantId,
        dealId: crmDealFiles.dealId,
        conversationId: crmDealFiles.conversationId,
        uploadedByOperatorId: crmDealFiles.uploadedByOperatorId,
        fileName: crmDealFiles.fileName,
        fileSize: crmDealFiles.fileSize,
        mimeType: crmDealFiles.mimeType,
        storagePath: crmDealFiles.storagePath,
        storageProvider: crmDealFiles.storageProvider,
        storageKey: crmDealFiles.storageKey,
        sha256: crmDealFiles.sha256,
        metadata: crmDealFiles.metadata,
        createdAt: crmDealFiles.createdAt,
        uploaderName: operators.name,
        uploaderAvatar: operators.avatar,
      })
      .from(crmDealFiles)
      .leftJoin(operators, eq(crmDealFiles.uploadedByOperatorId, operators.id))
      .where(
        and(
          eq(crmDealFiles.tenantId, tenantId),
          eq(crmDealFiles.dealId, dealId),
          eq(crmDealFiles.id, fileId)
        )
      )
      .limit(1);

    return (file as any) || null;
  }

  /**
   * Exclui um arquivo anexado à negociação.
   */
  async deleteDealFile(
    tenantId: string,
    dealId: string,
    fileId: string,
    operatorId: string | null
  ): Promise<boolean> {
    return await db.transaction(async (tx) => {
      const [file] = await tx
        .select()
        .from(crmDealFiles)
        .where(
          and(
            eq(crmDealFiles.id, fileId),
            eq(crmDealFiles.dealId, dealId),
            eq(crmDealFiles.tenantId, tenantId)
          )
        )
        .limit(1);

      if (!file) {
        throw new CrmNotFoundError(`Arquivo ${fileId} não encontrado para a negociação ${dealId}.`);
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      await tx
        .delete(crmDealFiles)
        .where(and(eq(crmDealFiles.id, fileId), eq(crmDealFiles.tenantId, tenantId)));

      // Tenta remover o arquivo físico no disco se existir
      const pathsToClean = new Set<string>();
      if (file.storagePath) pathsToClean.add(file.storagePath);
      pathsToClean.add(buildDefaultDealFileCachePath(tenantId, dealId, fileId, file.fileName));
      for (const candidatePath of pathsToClean) {
        try {
          if (candidatePath && fs.existsSync(candidatePath)) {
            fs.unlinkSync(candidatePath);
          }
        } catch (err) {
          console.warn(`[CRM Files] Não foi possível remover arquivo físico no disco: ${candidatePath}`, err);
        }
      }

      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType: "deal_file_deleted",
        operatorId,
        metadata: {
          fileId,
          fileName: file.fileName,
        },
        createdAt: new Date(),
      });

      return true;
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 8. QUESTIONÁRIOS E BRIEFINGS (crm_deal_questionnaires)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Registra ou atualiza um formulário/questionário de qualificação técnica para a negociação.
   */
  async saveDealQuestionnaire(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    data: {
      formTitle: string;
      version?: number;
      answers: Array<{ question: string; answer: string | number | boolean }>;
      contactId?: string | null;
    }
  ): Promise<CrmDealQuestionnaire> {
    return await db.transaction(async (tx) => {
      // 1. Valida pertencimento do Deal ao tenant
      const [deal] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .limit(1);

      if (!deal) {
        throw new Error(`Negociação ${dealId} não encontrada para o tenant ${tenantId}.`);
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      // 2. Se contactId informado, valida tenant
      if (data.contactId) {
        const [contact] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.id, data.contactId), eq(contacts.tenantId, tenantId)))
          .limit(1);

        if (!contact) {
          throw new Error(`Contato ${data.contactId} não pertence ao tenant ${tenantId}.`);
        }
      }

      const id = `quest-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
      const now = new Date();

      const [newQuest] = await tx
        .insert(crmDealQuestionnaires)
        .values({
          id,
          tenantId,
          dealId,
          contactId: data.contactId || null,
          formTitle: data.formTitle.trim(),
          version: data.version || 1,
          answers: data.answers || [],
          filledByOperatorId: operatorId,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType: "deal_questionnaire_saved",
        operatorId,
        metadata: {
          questionnaireId: id,
          formTitle: data.formTitle,
          questionsCount: Array.isArray(data.answers) ? data.answers.length : 0,
        },
        createdAt: now,
      });

      return newQuest;
    });
  }

  /**
   * Lista os questionários/briefings respondidos da negociação.
   */
  async getDealQuestionnaires(
    tenantId: string,
    dealId: string
  ): Promise<Array<CrmDealQuestionnaire & { filledByName?: string | null }>> {
    const [deal] = await db
      .select({ id: crmDeals.id })
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!deal) {
      throw new Error(`Negociação ${dealId} não encontrada para o tenant ${tenantId}.`);
    }

    const list = await db
      .select({
        id: crmDealQuestionnaires.id,
        tenantId: crmDealQuestionnaires.tenantId,
        dealId: crmDealQuestionnaires.dealId,
        contactId: crmDealQuestionnaires.contactId,
        formTitle: crmDealQuestionnaires.formTitle,
        version: crmDealQuestionnaires.version,
        answers: crmDealQuestionnaires.answers,
        filledByOperatorId: crmDealQuestionnaires.filledByOperatorId,
        createdAt: crmDealQuestionnaires.createdAt,
        updatedAt: crmDealQuestionnaires.updatedAt,
        filledByName: operators.name,
      })
      .from(crmDealQuestionnaires)
      .leftJoin(operators, eq(crmDealQuestionnaires.filledByOperatorId, operators.id))
      .where(
        and(
          eq(crmDealQuestionnaires.tenantId, tenantId),
          eq(crmDealQuestionnaires.dealId, dealId)
        )
      )
      .orderBy(desc(crmDealQuestionnaires.createdAt));

    return list as any;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 9. E-MAILS COMERCIAIS AUDITADOS (crm_deal_emails)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Registra um e-mail trocado referente à negociação com remetente, destinatário,
   * conteúdo e data comprovada. Não simula envio falso de SMTP se não configurado.
   */
  async logDealEmail(
    tenantId: string,
    dealId: string,
    operatorId: string | null,
    data: {
      direction?: "outbound" | "inbound";
      fromAddress: string;
      toAddress: string;
      ccAddresses?: string[];
      subject: string;
      bodyText?: string;
      bodyHtml?: string;
      sentAt?: Date;
      verified?: boolean;
      metadata?: Record<string, any>;
    }
  ): Promise<CrmDealEmail> {
    return await db.transaction(async (tx) => {
      // 1. Valida pertencimento do Deal ao tenant
      const [deal] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
        .limit(1);

      if (!deal) {
        throw new Error(`Negociação ${dealId} não encontrada para o tenant ${tenantId}.`);
      }

      await assertDealHasLinkedContact(tx, tenantId, dealId);

      if (!data.toAddress || !data.toAddress.includes("@")) {
        throw new Error("Endereço de e-mail do destinatário inválido.");
      }
      if (!data.fromAddress || !data.fromAddress.includes("@")) {
        throw new Error("Endereço de e-mail do remetente inválido.");
      }
      if (!data.subject?.trim()) {
        throw new Error("Assunto do e-mail é obrigatório.");
      }

      const id = `email-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
      const now = new Date();

      const [newEmail] = await tx
        .insert(crmDealEmails)
        .values({
          id,
          tenantId,
          dealId,
          operatorId,
          direction: data.direction || "outbound",
          fromAddress: data.fromAddress.trim().toLowerCase(),
          toAddress: data.toAddress.trim().toLowerCase(),
          ccAddresses: data.ccAddresses || [],
          subject: data.subject.trim(),
          bodyText: data.bodyText || null,
          bodyHtml: data.bodyHtml || null,
          sentAt: data.sentAt || now,
          isVerified: data.verified === true,
          metadata: data.metadata || {},
          createdAt: now,
        })
        .returning();

      await tx.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType: "deal_email_logged",
        operatorId,
        metadata: {
          emailId: id,
          direction: newEmail.direction,
          subject: newEmail.subject,
          toAddress: newEmail.toAddress,
        },
        createdAt: now,
      });

      return newEmail;
    });
  }

  /**
   * Lista os e-mails registrados para uma negociação.
   */
  async getDealEmails(
    tenantId: string,
    dealId: string
  ): Promise<Array<CrmDealEmail & { operatorName?: string | null }>> {
    const [deal] = await db
      .select({ id: crmDeals.id })
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!deal) {
      throw new Error(`Negociação ${dealId} não encontrada para o tenant ${tenantId}.`);
    }

    const emails = await db
      .select({
        id: crmDealEmails.id,
        tenantId: crmDealEmails.tenantId,
        dealId: crmDealEmails.dealId,
        operatorId: crmDealEmails.operatorId,
        direction: crmDealEmails.direction,
        fromAddress: crmDealEmails.fromAddress,
        toAddress: crmDealEmails.toAddress,
        ccAddresses: crmDealEmails.ccAddresses,
        subject: crmDealEmails.subject,
        bodyText: crmDealEmails.bodyText,
        bodyHtml: crmDealEmails.bodyHtml,
        sentAt: crmDealEmails.sentAt,
        isVerified: crmDealEmails.isVerified,
        metadata: crmDealEmails.metadata,
        createdAt: crmDealEmails.createdAt,
        operatorName: operators.name,
      })
      .from(crmDealEmails)
      .leftJoin(operators, eq(crmDealEmails.operatorId, operators.id))
      .where(and(eq(crmDealEmails.tenantId, tenantId), eq(crmDealEmails.dealId, dealId)))
      .orderBy(desc(crmDealEmails.sentAt));

    return emails as any;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 10. PRIORIZAÇÃO COMERCIAL & IA (Vertex AI com critério mensurável)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Calcula a prioridade comercial de uma negociação utilizando exclusivamente
   * o serviço Vertex AI (com repasse de tenantId e feature 'sdr_agent')
   * e fallback explicável baseado em regras comerciais determinísticas caso offline.
   */
  async calculateDealAiPriority(
    tenantId: string,
    dealId: string,
    operatorId: string | null
  ): Promise<{
    score: number;
    level: "baixa" | "media" | "alta" | "critica";
    reason: string;
    updatedAt: Date;
  }> {
    // 1. Obter detalhes da negociação
    const [deal] = await db
      .select()
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
      .limit(1);

    if (!deal) {
      throw new Error(`Negociação ${dealId} não encontrada para o tenant ${tenantId}.`);
    }

    await assertDealHasLinkedContact(db, tenantId, dealId);

    const now = new Date();
    const dealValue = parseFloat(deal.value || "0");

    // Empresa compradora (Account)
    let accountSummary = "Não vinculada";
    if (deal.accountId) {
      const [acc] = await db
        .select()
        .from(crmAccounts)
        .where(and(eq(crmAccounts.id, deal.accountId), eq(crmAccounts.tenantId, tenantId)))
        .limit(1);
      if (acc) {
        const accParts = [
          acc.name,
          acc.document ? `Doc: ${acc.document}` : null,
          acc.segment ? `Segmento: ${acc.segment}` : null,
          acc.city && acc.state ? `${acc.city}/${acc.state}` : acc.state || null,
        ].filter(Boolean);
        accountSummary = accParts.join(" | ");
      }
    }

    // Produtos vinculados
    const products = await db
      .select()
      .from(crmDealProducts)
      .where(and(eq(crmDealProducts.tenantId, tenantId), eq(crmDealProducts.dealId, dealId)));
    const productsCount = products.length;
    const productsSummary =
      products.length > 0
        ? products
            .map(
              (p) =>
                `- ${p.name} (Qtd: ${p.quantity}, Unit: R$ ${Number(p.unitPrice || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}, Total: R$ ${Number(p.totalPrice || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2 })})`
            )
            .join("\n")
        : "Nenhum produto cadastrado na ficha.";

    // Propostas emitidas
    const proposals = await db
      .select()
      .from(crmProposals)
      .where(and(eq(crmProposals.tenantId, tenantId), eq(crmProposals.dealId, dealId)));
    const proposalsCount = proposals.length;
    const proposalsSummary =
      proposals.length > 0
        ? proposals
            .map(
              (pr) =>
                `- Proposta ${pr.proposalNumber || pr.id.slice(0, 8)}: Status=${pr.status}, Total=R$ ${Number(pr.total || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`
            )
            .join("\n")
        : "Nenhuma proposta formal gerada.";

    // Etapa atual
    let stageName = "Etapa Atual";
    if (deal.stageId) {
      const [stg] = await db
        .select({ name: crmStages.name })
        .from(crmStages)
        .where(and(eq(crmStages.id, deal.stageId), eq(crmStages.tenantId, tenantId)))
        .limit(1);
      if (stg) stageName = stg.name;
    }

    // Campos personalizados preenchidos na negociação
    let customFieldsSummary = "Nenhum campo personalizado preenchido.";
    try {
      const customFieldDefs = await listCustomFields(tenantId, "deal", db, { includeArchived: true });
      const rawCustom = (deal.customFields as Record<string, unknown>) || {};
      const filledLines: string[] = [];
      for (const def of customFieldDefs) {
        const val = rawCustom[def.id] ?? rawCustom[def.name];
        if (isFilled(val)) {
          const formatted = formatCustomFieldLabel(def, val);
          if (formatted) {
            filledLines.push(`- ${def.name}: ${formatted}`);
          }
        }
      }
      if (filledLines.length > 0) {
        customFieldsSummary = filledLines.join("\n");
      }
    } catch {
      // Ignora falha na leitura de definições opcionais
    }

    // 2. Analisar tarefas pendentes, atrasadas e notas comerciais
    const activities = await db
      .select()
      .from(crmDealActivities)
      .where(
        and(
          eq(crmDealActivities.tenantId, tenantId),
          eq(crmDealActivities.dealId, dealId)
        )
      )
      .orderBy(asc(crmDealActivities.createdAt));

    const pendingTasks = activities.filter(
      (a) => !a.completedAt && a.status !== "completed" && a.status !== "cancelled" && a.type !== "note"
    );
    const overdueTasks = pendingTasks.filter(
      (a) => a.dueDate && new Date(a.dueDate) < now
    );
    const commercialNotes = activities.filter((a) => a.type === "note");
    const notesSummary =
      commercialNotes.length > 0
        ? commercialNotes
            .slice(-12)
            .map((n) => {
              const dt = new Date(n.createdAt).toLocaleString("pt-BR", {
                day: "2-digit",
                month: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              });
              const body = [n.title, n.description].filter(Boolean).join(" — ");
              return `[${dt}] ${body}`;
            })
            .join("\n")
        : "Nenhuma nota comercial registrada.";

    const tasksSummary =
      pendingTasks.length > 0
        ? pendingTasks
            .map((t) => {
              const isOverdue = t.dueDate && new Date(t.dueDate) < now;
              const dueStr = t.dueDate
                ? new Date(t.dueDate).toLocaleString("pt-BR", {
                    day: "2-digit",
                    month: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "Sem prazo";
              return `- [${isOverdue ? "ATRASADA" : "PENDENTE"}] ${t.title} (Prazo: ${dueStr})${t.description ? ` - ${t.description}` : ""}`;
            })
            .join("\n")
        : "Nenhuma tarefa comercial pendente.";

    // Evidências comerciais destacadas na conversa
    const evidenceRows = await db
      .select({
        evidence: crmActivityMessages,
        message: messages,
      })
      .from(crmActivityMessages)
      .innerJoin(
        messages,
        and(
          eq(crmActivityMessages.messageId, messages.id),
          eq(messages.tenantId, tenantId)
        )
      )
      .where(
        and(
          eq(crmActivityMessages.tenantId, tenantId),
          eq(crmActivityMessages.dealId, dealId)
        )
      )
      .orderBy(asc(crmActivityMessages.createdAt));

    const evidencesSummary =
      evidenceRows.length > 0
        ? evidenceRows
            .map(
              (ev) =>
                `- "${ev.message.content || ev.message.mediaInterpretation || "Mídia"}"${ev.evidence.note ? ` (Nota: ${ev.evidence.note})` : ""}`
            )
            .join("\n")
        : "Nenhuma mensagem marcada como evidência.";

    // 3. Resolver TODOS os atendimentos/conversas vinculados à negociação e ler o histórico inteiro
    const linkedConvIdSet = new Set<string>();

    // 3a. Vínculos diretos em crm_conversation_deals
    const directConvLinks = await db
      .select({ conversationId: crmConversationDeals.conversationId })
      .from(crmConversationDeals)
      .where(
        and(
          eq(crmConversationDeals.tenantId, tenantId),
          eq(crmConversationDeals.dealId, dealId),
          eq(crmConversationDeals.isActive, true)
        )
      );
    for (const row of directConvLinks) {
      if (row.conversationId) linkedConvIdSet.add(row.conversationId);
    }

    // 3b. Conversas dos contatos participantes vinculados em crm_deal_contacts
    const dealContactRows = await db
      .select({
        contactId: crmDealContacts.contactId,
        role: crmDealContacts.role,
        isPrimary: crmDealContacts.isPrimary,
        contactName: contacts.name,
        contactPhone: contacts.phone,
      })
      .from(crmDealContacts)
      .innerJoin(
        contacts,
        and(eq(crmDealContacts.contactId, contacts.id), eq(contacts.tenantId, tenantId))
      )
      .where(
        and(
          eq(crmDealContacts.tenantId, tenantId),
          eq(crmDealContacts.dealId, dealId)
        )
      );

    const participantContactIds = Array.from(
      new Set(dealContactRows.map((c) => c.contactId).filter(Boolean))
    );

    if (participantContactIds.length > 0) {
      const contactConvs = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.tenantId, tenantId),
            inArray(conversations.contactId, participantContactIds)
          )
        );
      for (const c of contactConvs) {
        if (c.id) linkedConvIdSet.add(c.id);
      }
    }

    // 3c. Fallback: se ainda não encontrou conversa e a negociação tem empresa vinculada, busca conversas da empresa
    if (linkedConvIdSet.size === 0 && deal.accountId) {
      const accConvs = await db
        .select({ conversationId: crmAccountConversations.conversationId })
        .from(crmAccountConversations)
        .where(
          and(
            eq(crmAccountConversations.tenantId, tenantId),
            eq(crmAccountConversations.accountId, deal.accountId)
          )
        );
      for (const ac of accConvs) {
        if (ac.conversationId) linkedConvIdSet.add(ac.conversationId);
      }

      if (linkedConvIdSet.size === 0) {
        const accContacts = await db
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.tenantId, tenantId),
              eq(contacts.accountId, deal.accountId)
            )
          );
        const accContactIds = accContacts.map((c) => c.id);
        if (accContactIds.length > 0) {
          const accContactConvs = await db
            .select({ id: conversations.id })
            .from(conversations)
            .where(
              and(
                eq(conversations.tenantId, tenantId),
                inArray(conversations.contactId, accContactIds)
              )
            );
          for (const cc of accContactConvs) {
            if (cc.id) linkedConvIdSet.add(cc.id);
          }
        }
      }
    }

    const allConversationIds = Array.from(linkedConvIdSet);

    // Buscar todas as mensagens das conversas vinculadas em ordem cronológica
    const allMessages =
      allConversationIds.length > 0
        ? await db
            .select()
            .from(messages)
            .where(
              and(
                eq(messages.tenantId, tenantId),
                inArray(messages.conversationId, allConversationIds)
              )
            )
            .orderBy(asc(messages.sentAt))
        : [];

    const publicMessages = allMessages.filter(
      (m) => !m.isInternalNote && m.senderType !== "system"
    );
    const clientMessages = publicMessages.filter(
      (m) => m.senderType === "client" || m.direction === "inbound"
    );
    const agentMessages = publicMessages.filter(
      (m) => m.senderType === "agent" || m.senderType === "bot" || m.direction === "outbound"
    );
    const lastPublicMessage =
      publicMessages.length > 0 ? publicMessages[publicMessages.length - 1] : null;
    const isClientWaitingReply = Boolean(
      lastPublicMessage &&
        (lastPublicMessage.senderType === "client" || lastPublicMessage.direction === "inbound")
    );
    const hoursSinceLastMessage = lastPublicMessage?.sentAt
      ? Math.max(
          0,
          Math.round(
            ((now.getTime() - new Date(lastPublicMessage.sentAt).getTime()) /
              (1000 * 60 * 60)) *
              10
          ) / 10
        )
      : null;

    // Montar transcrição completa da conversa para o prompt da IA
    const formatMessageLine = (m: typeof allMessages[number]) => {
      const dt = m.sentAt
        ? new Date(m.sentAt).toLocaleString("pt-BR", {
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "--/-- --:--";
      let roleTag = "SISTEMA";
      if (m.isInternalNote) {
        roleTag = `NOTA INTERNA (${m.senderName || "Operador"})`;
      } else if (m.senderType === "client" || m.direction === "inbound") {
        roleTag = `CLIENTE (${m.senderName || "Cliente"})`;
      } else if (m.senderType === "bot") {
        roleTag = `IA/SDR (${m.senderName || "Assistente"})`;
      } else {
        roleTag = `ATENDENTE (${m.senderName || "Vendedor"})`;
      }

      const rawContent = (m.content || "").trim();
      const mediaText = (m.mediaInterpretation || "").trim();
      const bodyParts = [
        rawContent,
        mediaText ? `[Transcrição/Análise de Mídia: ${mediaText}]` : "",
      ].filter(Boolean);

      return `[${dt}] ${roleTag}: ${bodyParts.join(" ") || "[Mídia/Anexo sem texto]"}`;
    };

    let conversationTranscript = "Nenhuma conversa ou mensagem vinculada a esta negociação.";
    if (allMessages.length > 0) {
      const MAX_MESSAGES_IN_PROMPT = 120;
      if (allMessages.length <= MAX_MESSAGES_IN_PROMPT) {
        conversationTranscript = allMessages.map(formatMessageLine).join("\n");
      } else {
        const firstSlice = allMessages.slice(0, 25).map(formatMessageLine);
        const lastSlice = allMessages.slice(-95).map(formatMessageLine);
        const omittedCount = allMessages.length - 120;
        conversationTranscript = [
          ...firstSlice,
          `... [${omittedCount} mensagens intermediárias omitidas para preservar início e contexto recente completo] ...`,
          ...lastSlice,
        ].join("\n");
      }
    }

    // Sinais objetivos extraídos do texto do cliente na conversa
    const recentClientText = clientMessages
      .slice(-20)
      .map((m) => `${m.content || ""} ${m.mediaInterpretation || ""}`.toLowerCase())
      .join(" \n ");

    const hasBuyingIntentInChat =
      /(or[cç]amento|cota[cç][aã]o|proposta|pre[cç]o|valor|fechar|pedido|comprar|pagamento|boleto|pix|faturar|faturamento|cnpj|nota fiscal|frete|prazo de entrega|desconto|aprovar|aprovad[oa]|contrato|m[aá]quina|envasadora|seladora|rotuladora|datador|empacotadora|dosadora|v[aá]lvula|frasco)/i.test(
        recentClientText
      );
    const hasUrgencyInChat =
      /(urgente|urg[eê]ncia|hoje|amanh[aã]|essa semana|produ[cç][aã]o parada|imediato|preciso logo|o quanto antes|r[aá]pido|prioridade)/i.test(
        recentClientText
      );
    const hasObjectionOrCoolingInChat =
      /(muito caro|acima do or[cç]amento|vou pensar|deixar para depois|m[eê]s que vem|ano que vem|j[aá] comprei|fechamos com outro|sem interesse|cancelar|suspender)/i.test(
        recentClientText
      );

    // Dias sem atividade recente (considerando também a última mensagem real do chat)
    const lastInteractionDate = lastPublicMessage?.sentAt
      ? new Date(
          Math.max(
            new Date(deal.lastActivityAt || deal.createdAt).getTime(),
            new Date(lastPublicMessage.sentAt).getTime()
          )
        )
      : new Date(deal.lastActivityAt || deal.createdAt);

    const daysSinceLastActivity = Math.max(
      0,
      Math.floor(
        (now.getTime() - lastInteractionDate.getTime()) / (1000 * 60 * 60 * 24)
      )
    );

    // 4. Heurística explicável de base (determinística e enriquecida com dados reais da conversa)
    let baseScore = 35;
    const explanationPoints: string[] = [];

    // Fatores de valor financeiro
    if (dealValue >= 50000) {
      baseScore += 25;
      explanationPoints.push(
        `Alto valor financeiro (R$ ${dealValue.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}).`
      );
    } else if (dealValue >= 10000) {
      baseScore += 18;
      explanationPoints.push(
        `Ticket intermediário (R$ ${dealValue.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}).`
      );
    } else if (dealValue > 0) {
      baseScore += 10;
      explanationPoints.push(
        `Valor estimado em R$ ${dealValue.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}.`
      );
    }

    // Fatores de proposta/produtos
    if (proposalsCount > 0) {
      baseScore += 15;
      explanationPoints.push(`${proposalsCount} proposta(s) formal(is) emitida(s).`);
    } else if (productsCount > 0) {
      baseScore += 10;
      explanationPoints.push(`${productsCount} produto(s) mapeado(s).`);
    }

    // Fatores extraídos da conversa real vinculada
    if (publicMessages.length > 0) {
      if (isClientWaitingReply) {
        baseScore += hoursSinceLastMessage && hoursSinceLastMessage >= 2 ? 18 : 14;
        explanationPoints.push(
          `Cliente enviou a última mensagem no atendimento${hoursSinceLastMessage !== null ? ` há ${hoursSinceLastMessage}h` : ""} e aguarda resposta.`
        );
      } else {
        explanationPoints.push(
          `Histórico de atendimento ativo com ${publicMessages.length} mensagens (${clientMessages.length} do cliente).`
        );
      }

      if (hasBuyingIntentInChat) {
        baseScore += 14;
        explanationPoints.push(
          `Cliente demonstrou sinais claros de interesse comercial/cotação nas mensagens.`
        );
      }

      if (hasUrgencyInChat) {
        baseScore += 10;
        explanationPoints.push(`Sinais de urgência detectados na fala do cliente.`);
      }

      if (hasObjectionOrCoolingInChat) {
        baseScore -= 12;
        explanationPoints.push(
          `Objeção de preço, adiamento ou perda de fôlego identificada nas mensagens recentes.`
        );
      }
    } else {
      baseScore -= 5;
      explanationPoints.push(`Sem mensagens de atendimento vinculadas para análise de diálogo.`);
    }

    // Fatores de urgência/atraso de tarefas
    if (overdueTasks.length > 0) {
      baseScore += 12;
      explanationPoints.push(
        `${overdueTasks.length} tarefa(s) comercial(is) com prazo vencido exigindo ação imediata.`
      );
    }

    // Desconto se abandonado sem atividade nem mensagem
    if (daysSinceLastActivity > 7) {
      baseScore -= 15;
      explanationPoints.push(
        `Sem movimentação comercial ou mensagem há ${daysSinceLastActivity} dias.`
      );
    }

    const calculatedScore = Math.min(100, Math.max(5, baseScore));
    let calculatedLevel: "baixa" | "media" | "alta" | "critica" = "media";
    if (calculatedScore >= 80) calculatedLevel = "critica";
    else if (calculatedScore >= 60) calculatedLevel = "alta";
    else if (calculatedScore >= 35) calculatedLevel = "media";
    else calculatedLevel = "baixa";

    let finalScore = calculatedScore;
    let finalLevel = calculatedLevel;
    let finalReason = explanationPoints.join(" ");

    // 5. Consulta ao Vertex AI lendo o dossiê completo da negociação + conversa inteira do atendimento
    try {
      const contactsListText =
        dealContactRows.length > 0
          ? dealContactRows
              .map(
                (c) =>
                  `- ${c.contactName || "Sem nome"} (${c.contactPhone || "sem telefone"}) | Papel: ${c.role || "participante"}${c.isPrimary ? " [Principal]" : ""}`
              )
              .join("\n")
          : "Nenhum contato vinculado.";

      const prompt =
        `Você é um Diretor e Analista Comercial Sênior especialista em diagnóstico de oportunidades B2B.\n` +
        `Sua missão é avaliar de forma cirúrgica, realista e aprofundada a negociação abaixo, consultando TANTO os dados estruturados do card QUANTO a CONVERSA INTEIRA do atendimento vinculado entre o cliente e a equipe comercial.\n\n` +
        `DIRETRIZES DE AVALIAÇÃO:\n` +
        `1. Leia atentamente a transcrição completa da conversa vinculada. Identifique o que o cliente realmente pediu (máquinas, produtos, quantidades, aplicação técnica, orçamento), qual o tom dele, se ele tem urgência real, se já recebeu preço/proposta ou se ainda está esperando retorno.\n` +
        `2. Verifique QUEM falou por último na conversa e há quanto tempo: se o cliente mandou a última mensagem ou pergunta e está aguardando resposta do vendedor, aumente a prioridade e destaque isso explicitamente.\n` +
        `3. Se a conversa mostrar que é apenas um contato frio, engano, fornecedor oferecendo serviços, spam, ou cliente que já desistiu/comprou do concorrente, dê um score baixo ("baixa") e explique claramente o motivo.\n` +
        `4. Cruzamento com o CRM: considere valor do negócio, etapa atual do funil, propostas formais geradas, notas comerciais do vendedor, evidências marcadas e tarefas atrasadas.\n` +
        `5. Na justificativa ("reason"), escreva de 2 a 4 frases diretas e executivas em português, citando fatos concretos extraídos da conversa (ex: o que o cliente solicitou, em que pé parou o diálogo, quem aguarda quem e qual a próxima ação recomendada).\n\n` +
        `=== DADOS ESTRUTURADOS DA NEGOCIAÇÃO ===\n` +
        `Título: ${deal.title}\n` +
        `Empresa Compradora: ${accountSummary}\n` +
        `Contatos Vinculados:\n${contactsListText}\n` +
        `Etapa do Funil: ${stageName}\n` +
        `Status Atual: ${deal.status}\n` +
        `Valor Estimado: R$ ${dealValue.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}\n` +
        `Qualificação (Estrelas): ${deal.rating ? `${deal.rating}/5` : "Não avaliada"}\n` +
        `Previsão de Fechamento: ${deal.expectedCloseDate ? new Date(deal.expectedCloseDate).toLocaleDateString("pt-BR") : "Não informada"}\n` +
        `Dias desde a última interação: ${daysSinceLastActivity}\n\n` +
        `=== CAMPOS PERSONALIZADOS PREENCHIDOS ===\n${customFieldsSummary}\n\n` +
        `=== PRODUTOS VINCULADOS (${productsCount}) ===\n${productsSummary}\n\n` +
        `=== PROPOSTAS COMERCIAIS (${proposalsCount}) ===\n${proposalsSummary}\n\n` +
        `=== TAREFAS PENDENTES (${pendingTasks.length} total, ${overdueTasks.length} atrasadas) ===\n${tasksSummary}\n\n` +
        `=== NOTAS COMERCIAIS DA EQUIPE ===\n${notesSummary}\n\n` +
        `=== EVIDÊNCIAS DESTACADAS DO CHAT ===\n${evidencesSummary}\n\n` +
        `=== INDICADORES DO ATENDIMENTO VINCULADO ===\n` +
        `Conversas vinculadas: ${allConversationIds.length}\n` +
        `Total de mensagens públicas: ${publicMessages.length} (${clientMessages.length} do cliente, ${agentMessages.length} da equipe/IA)\n` +
        `Cliente aguardando resposta da última mensagem? ${isClientWaitingReply ? `SIM (há ${hoursSinceLastMessage ?? 0}h)` : "Não"}\n\n` +
        `=== HISTÓRICO COMPLETO DA CONVERSA DO ATENDIMENTO ===\n` +
        `${conversationTranscript}\n\n` +
        `Responda ESTRITAMENTE em JSON válido no formato:\n` +
        `{\n` +
        `  "score": number, // inteiro de 0 a 100\n` +
        `  "level": "baixa" | "media" | "alta" | "critica",\n` +
        `  "reason": "Justificativa comercial detalhada baseada na conversa e nos dados da negociação"\n` +
        `}`;

      const aiResponse = await vertexAi.generateStructuredJson<{
        score: number;
        level: "baixa" | "media" | "alta" | "critica";
        reason: string;
      }>(prompt, undefined, undefined, {
        feature: "sla_advisor",
        tenantId,
        metadata: {
          dealId,
          dealTitle: deal.title,
          conversationsCount: allConversationIds.length,
          messagesCount: allMessages.length,
        },
      });

      if (aiResponse && typeof aiResponse.score === "number" && aiResponse.reason) {
        finalScore = Math.min(100, Math.max(0, Math.round(aiResponse.score)));
        if (["baixa", "media", "alta", "critica"].includes(aiResponse.level)) {
          finalLevel = aiResponse.level;
        } else if (finalScore >= 80) {
          finalLevel = "critica";
        } else if (finalScore >= 60) {
          finalLevel = "alta";
        } else if (finalScore >= 35) {
          finalLevel = "media";
        } else {
          finalLevel = "baixa";
        }
        finalReason = `[IA Vertex]: ${aiResponse.reason.trim()}`;
      }
    } catch (e: any) {
      // Fallback gracioso mantendo explicabilidade auditável com os sinais da conversa
      finalReason = `[Critério Comercial Heurístico]: ${explanationPoints.join(" ") || "Critério baseado em valor de ticket, conversa e atividade da negociação."}`;
    }

    // 6. Persistir score na negociação
    await db
      .update(crmDeals)
      .set({
        aiPriorityScore: finalScore,
        aiPriorityLevel: finalLevel,
        aiPriorityReason: finalReason,
        aiPriorityUpdatedAt: now,
        updatedAt: now,
      })
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)));

    // Grava auditoria com titularidade da IA do tenant (Fagner / Valentina)
    const aiPersona = getAiPersona(tenantId);
    await this.logDealEvent(tenantId, dealId, "deal_ai_priority_calculated", null, {
      score: finalScore,
      level: finalLevel,
      reason: finalReason,
      analyzedMessagesCount: allMessages.length,
      analyzedConversationsCount: allConversationIds.length,
      actorType: "ai_sdr",
      actorName: aiPersona.name,
      actorAvatar: aiPersona.avatarUrl,
      triggeredByOperatorId: operatorId ?? null,
    });

    return {
      score: finalScore,
      level: finalLevel,
      reason: finalReason,
      updatedAt: now,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 11. CALENDÁRIO COMERCIAL (crm_deal_activities com prazo)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Consulta o calendário comercial trazendo tarefas com prazo definido,
   * dados completos do negócio associado, etapa e responsável para navegação direta.
   */
  async getCrmCalendarTasks(
    tenantId: string,
    filters: {
      startDate?: Date | string;
      endDate?: Date | string;
      operatorId?: string;
      status?: "all" | "pending" | "completed";
    } = {}
  ): Promise<
    Array<{
      taskId: string;
      dealId: string;
      dealTitle: string;
      dealValue: string | null;
      pipelineId: string;
      stageId: string;
      stageName: string | null;
      title: string;
      description: string | null;
      dueDate: Date | null;
      isOverdue: boolean;
      completedAt: Date | null;
      operatorId: string | null;
      operatorName: string | null;
    }>
  > {
    const conditions = [
      eq(crmDealActivities.tenantId, tenantId),
      sql`${crmDealActivities.type} NOT IN ('note', 'system_event')`,
      sql`${crmDealActivities.status} != 'cancelled'`,
      sql`${crmDealActivities.dueDate} IS NOT NULL`,
    ];

    if (filters.startDate) {
      conditions.push(gte(crmDealActivities.dueDate, new Date(filters.startDate)));
    }
    if (filters.endDate) {
      conditions.push(lte(crmDealActivities.dueDate, new Date(filters.endDate)));
    }
    if (filters.operatorId) {
      conditions.push(
        or(
          eq(crmDealActivities.assignedToOperatorId, filters.operatorId),
          eq(crmDealActivities.operatorId, filters.operatorId)
        )!
      );
    }
    if (filters.status === "pending") {
      conditions.push(eq(crmDealActivities.status, "pending"));
    } else if (filters.status === "completed") {
      conditions.push(eq(crmDealActivities.status, "completed"));
    }

    const assignedOp = alias(operators, "calendar_assigned_op");

    const rows = await db
      .select({
        taskId: crmDealActivities.id,
        dealId: crmDealActivities.dealId,
        title: crmDealActivities.title,
        description: crmDealActivities.description,
        dueDate: crmDealActivities.dueDate,
        completedAt: crmDealActivities.completedAt,
        operatorId: sql<string | null>`COALESCE(${crmDealActivities.assignedToOperatorId}, ${crmDealActivities.operatorId})`,
        operatorName: sql<string | null>`COALESCE(${assignedOp.name}, ${operators.name})`,
        dealTitle: crmDeals.title,
        dealValue: crmDeals.value,
        pipelineId: crmDeals.pipelineId,
        stageId: crmDeals.stageId,
        stageName: crmStages.name,
      })
      .from(crmDealActivities)
      .innerJoin(crmDeals, and(eq(crmDealActivities.dealId, crmDeals.id), eq(crmDeals.tenantId, tenantId)))
      .leftJoin(crmStages, eq(crmDeals.stageId, crmStages.id))
      .leftJoin(operators, eq(crmDealActivities.operatorId, operators.id))
      .leftJoin(assignedOp, eq(crmDealActivities.assignedToOperatorId, assignedOp.id))
      .where(and(...conditions))
      .orderBy(asc(crmDealActivities.dueDate));

    const now = new Date();
    return rows.map((r) => ({
      ...r,
      isOverdue: !r.completedAt && r.dueDate ? new Date(r.dueDate) < now : false,
    }));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. AUDITORIA IMUTÁVEL
  // ═══════════════════════════════════════════════════════════════════════════

  private async logDealEvent(
    tenantId: string,
    dealId: string,
    eventType: string,
    operatorId: string | null,
    metadata: Record<string, any>,
    executor: any = db
  ): Promise<void> {
    try {
      await ensureAuditOriginSchema().catch(() => {});
      let resolvedOperatorName: string | null = null;
      const activeAuditStore = getAuditContext();
      const hasExplicitName = Boolean(
        activeAuditStore?.actorName?.trim() ||
          (typeof metadata?.actorName === "string" && metadata.actorName.trim()),
      );
      if (operatorId && !hasExplicitName) {
        try {
          const [opRow] = await executor
            .select({ name: operators.name })
            .from(operators)
            .where(and(eq(operators.tenantId, tenantId), eq(operators.id, operatorId)))
            .limit(1);
          if (opRow?.name) resolvedOperatorName = opRow.name;
        } catch {
          // Ignora em mocks parciais
        }
      }
      const origin = resolveAuditOrigin({
        tenantId,
        operatorId,
        operatorName: resolvedOperatorName,
        metadata,
      });
      const enrichedMetadata: Record<string, any> = {
        ...metadata,
        actorType: origin.actorType,
        sourceChannel: origin.sourceChannel,
        actorName: origin.actorName,
        ...(origin.clientIp ? { clientIp: origin.clientIp } : {}),
        ...(origin.mcpKeyId ? { mcpKeyId: origin.mcpKeyId } : {}),
        ...(origin.mcpKeyLabel ? { mcpKeyLabel: origin.mcpKeyLabel } : {}),
        ...(origin.mcpToolName ? { mcpToolName: origin.mcpToolName } : {}),
      };
      await executor.insert(crmDealEvents).values({
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenantId,
        dealId,
        eventType,
        fromStageId: enrichedMetadata.fromStageId || null,
        toStageId: enrichedMetadata.toStageId || null,
        fromStatus: enrichedMetadata.fromStatus || null,
        toStatus: enrichedMetadata.toStatus || null,
        metadata: enrichedMetadata,
        operatorId: origin.actorOperatorId,
        actorType: origin.actorType,
        sourceChannel: origin.sourceChannel,
        actorName: origin.actorName,
        clientIp: origin.clientIp,
        mcpKeyId: origin.mcpKeyId,
        mcpKeyLabel: origin.mcpKeyLabel,
        createdAt: new Date(),
      });
    } catch (e: any) {
      console.warn(`[CrmService] Falha ao registrar evento de auditoria para deal ${dealId}:`, e.message);
    }
  }

  /**
   * Exporta negociações em formato de planilha completa (XLSX ou CSV limpo e formatado).
   * Não aplica limites artificiais: processa todas as negociações filtradas ou selecionadas,
   * incluindo todos os 70+ campos padrão e campos personalizados dinâmicos do tenant.
   */
  async exportDealsRD(
    tenantId: string,
    params: {
      dealIds?: string[];
      allFiltered?: boolean;
      filterParams?: Record<string, any>;
      format?: "csv" | "xlsx";
      authorizedOperatorId?: string;
      authorizedPipelineIds?: string[];
    }
  ): Promise<{
    format: "csv" | "xlsx";
    csv?: string;
    xlsxBase64?: string;
    filename: string;
    count: number;
    dealIds: string[];
  }> {
    const exportFormat = params.format === "xlsx" ? "xlsx" : "csv";
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
    const filename = `negociacoes_exportacao_${timestamp}.${exportFormat}`;

    // 1. Busca os deals no tenant sem travas ou cortes
    let deals: (typeof crmDeals.$inferSelect)[] = [];
    const pipelineCondition = Array.isArray(params.authorizedPipelineIds)
      ? params.authorizedPipelineIds.length === 0
        ? sql`1 = 0`
        : inArray(crmDeals.pipelineId, params.authorizedPipelineIds)
      : undefined;

    if (params.allFiltered) {
      const conditions = buildDealFilterConditions(tenantId, params.filterParams || {});
      if (params.authorizedOperatorId) conditions.push(eq(crmDeals.operatorId, params.authorizedOperatorId));
      if (pipelineCondition) conditions.push(pipelineCondition);
      deals = await db
        .select()
        .from(crmDeals)
        .where(and(...conditions))
        .orderBy(desc(crmDeals.createdAt));
    } else if (params.dealIds && params.dealIds.length > 0) {
      for (let i = 0; i < params.dealIds.length; i += 500) {
        const chunk = params.dealIds.slice(i, i + 500);
        const chunkDeals = await db
          .select()
          .from(crmDeals)
          .where(
            and(
              eq(crmDeals.tenantId, tenantId),
              inArray(crmDeals.id, chunk),
              params.authorizedOperatorId ? eq(crmDeals.operatorId, params.authorizedOperatorId) : undefined,
              pipelineCondition
            )
          )
          .orderBy(desc(crmDeals.createdAt));
        deals.push(...chunkDeals);
      }
    } else {
      deals = await db
        .select()
        .from(crmDeals)
        .where(
          and(
            eq(crmDeals.tenantId, tenantId),
            params.authorizedOperatorId ? eq(crmDeals.operatorId, params.authorizedOperatorId) : undefined,
            pipelineCondition
          )
        )
        .orderBy(desc(crmDeals.createdAt));
    }

    // 2. Coleta definições de campos personalizados do tenant para negociações
    const customDefs = await db
      .select()
      .from(crmCustomFieldDefinitions)
      .where(and(eq(crmCustomFieldDefinitions.tenantId, tenantId), eq(crmCustomFieldDefinitions.entityType, "deal")))
      .orderBy(asc(crmCustomFieldDefinitions.sortOrder));

    const customColMap = new Map<string, string>();
    for (const def of customDefs) {
      customColMap.set(def.name, def.name);
    }
    for (const deal of deals) {
      if (deal.customFields && typeof deal.customFields === "object") {
        for (const k of Object.keys(deal.customFields)) {
          if (!customColMap.has(k)) {
            const defFound = customDefs.find((d) => d.id === k);
            if (defFound) {
              customColMap.set(defFound.name, defFound.name);
            } else if (!["budget", "Budget"].includes(k)) {
              customColMap.set(k, k);
            }
          }
        }
      }
    }
    const customFieldKeys = Array.from(customColMap.keys());

    // 3. Monta cabeçalhos idênticos ao RD Station CRM
    const standardPrefixHeaders = [
      "Nome",
      "Empresa",
      "Qualificação",
      "Funil de vendas",
      "Etapa",
      "Estado",
      "Motivo de Perda",
      "Valor Único",
      "Valor Recorrente",
      "Pausada",
      "Data de criação",
      "Hora de criação",
      "Data do primeiro contato",
      "Hora do primeiro contato",
      "Data do último contato",
      "Hora do último contato",
      "Data da próxima tarefa",
      "Hora da próxima tarefa",
      "Previsão de fechamento",
      "Data de fechamento",
      "Hora de fechamento",
      "Fonte",
      "Campanha",
      "Responsável",
      "Produtos",
      "Equipes do responsável",
      "Anotação do motivo de perda",
      "Budget",
    ];

    const standardSuffixHeaders = [
      "Contatos",
      "Cargo",
      "Email",
      "Telefone",
      "ID",
      "ID da Empresa",
      "Lead",
      "ID do Lead",
      "ID do Contato",
    ];

    const allHeaders = [
      ...standardPrefixHeaders,
      ...customFieldKeys,
      ...standardSuffixHeaders,
    ];

    if (deals.length === 0) {
      if (exportFormat === "xlsx") {
        const XLSX = await import("xlsx");
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet([allHeaders]);
        XLSX.utils.book_append_sheet(wb, ws, "Negociações");
        const xlsxBase64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" });
        return {
          format: "xlsx",
          xlsxBase64,
          filename,
          count: 0,
          dealIds: [],
        };
      }
      return {
        format: "csv",
        csv: "\uFEFF" + allHeaders.join(";") + "\r\n",
        filename,
        count: 0,
        dealIds: [],
      };
    }

    // 4. Carrega entidades relacionadas em lote
    const allAccountIds = Array.from(new Set(deals.map((d) => d.accountId).filter(Boolean) as string[]));
    const allDealIds = deals.map((d) => d.id);

    const [pipelinesList, stagesList, operatorsList, groupsList] = await Promise.all([
      db.select().from(crmPipelines).where(eq(crmPipelines.tenantId, tenantId)),
      db.select().from(crmStages).where(eq(crmStages.tenantId, tenantId)),
      db.select().from(operators).where(eq(operators.tenantId, tenantId)),
      db.select().from(accessGroups).where(eq(accessGroups.tenantId, tenantId)),
    ]);

    const pipelineMap = new Map(pipelinesList.map((p) => [p.id, p.name]));
    const stageMap = new Map(stagesList.map((s) => [s.id, s.name]));
    const operatorMap = new Map(operatorsList.map((o) => [o.id, o]));
    const groupMap = new Map(groupsList.map((g) => [g.id, g.name]));

    const accountMap = new Map<string, typeof crmAccounts.$inferSelect>();
    for (let i = 0; i < allAccountIds.length; i += 500) {
      const chunk = allAccountIds.slice(i, i + 500);
      const accRows = await db
        .select()
        .from(crmAccounts)
        .where(and(eq(crmAccounts.tenantId, tenantId), inArray(crmAccounts.id, chunk)));
      for (const a of accRows) {
        accountMap.set(a.id, a);
      }
    }

    const dealPrimaryContactMap = new Map<
      string,
      { name: string; role: string; email: string; phone: string; contactId: string }
    >();
    for (let i = 0; i < allDealIds.length; i += 500) {
      const chunk = allDealIds.slice(i, i + 500);
      const dcRows = await db
        .select({
          dc: crmDealContacts,
          c: contacts,
        })
        .from(crmDealContacts)
        .innerJoin(contacts, eq(crmDealContacts.contactId, contacts.id))
        .where(and(eq(crmDealContacts.tenantId, tenantId), inArray(crmDealContacts.dealId, chunk)));

      for (const row of dcRows) {
        const existing = dealPrimaryContactMap.get(row.dc.dealId);
        if (!existing || row.dc.isPrimary) {
          dealPrimaryContactMap.set(row.dc.dealId, {
            name: row.c.name || "",
            role: row.dc.role || "",
            email: row.c.email || "",
            phone: row.c.phone || "",
            contactId: row.c.id,
          });
        }
      }
    }

    const dealProductsMap = new Map<string, string[]>();
    for (let i = 0; i < allDealIds.length; i += 500) {
      const chunk = allDealIds.slice(i, i + 500);
      const dpRows = await db
        .select()
        .from(crmDealProducts)
        .where(and(eq(crmDealProducts.tenantId, tenantId), inArray(crmDealProducts.dealId, chunk)));
      for (const dp of dpRows) {
        const list = dealProductsMap.get(dp.dealId) || [];
        list.push(dp.name);
        dealProductsMap.set(dp.dealId, list);
      }
    }

    const dealNextTaskMap = new Map<string, { dueDate: Date | null }>();
    const dealFirstContactMap = new Map<string, Date>();
    const dealLastContactMap = new Map<string, Date>();

    for (let i = 0; i < allDealIds.length; i += 500) {
      const chunk = allDealIds.slice(i, i + 500);
      const actRows = await db
        .select()
        .from(crmDealActivities)
        .where(and(eq(crmDealActivities.tenantId, tenantId), inArray(crmDealActivities.dealId, chunk)));

      for (const act of actRows) {
        if (act.status === "pending" && act.dueDate && act.type !== "note") {
          const currentNext = dealNextTaskMap.get(act.dealId);
          if (!currentNext || (currentNext.dueDate && act.dueDate < currentNext.dueDate)) {
            dealNextTaskMap.set(act.dealId, { dueDate: act.dueDate });
          }
        }

        if (["call", "meeting", "task", "whatsapp"].includes(act.type)) {
          const actDate = act.createdAt;
          const first = dealFirstContactMap.get(act.dealId);
          if (!first || actDate < first) {
            dealFirstContactMap.set(act.dealId, actDate);
          }
          const last = dealLastContactMap.get(act.dealId);
          if (!last || actDate > last) {
            dealLastContactMap.set(act.dealId, actDate);
          }
        }
      }
    }

    // 5. Helpers de formatação e sanitização de texto
    const formatPtBrDate = (date: Date | string | null | undefined): string => {
      if (!date) return "";
      const d = new Date(date);
      if (isNaN(d.getTime())) return "";
      const day = String(d.getDate()).padStart(2, "0");
      const month = String(d.getMonth() + 1).padStart(2, "0");
      const year = d.getFullYear();
      return `${day}/${month}/${year}`;
    };

    const formatPtBrTime = (date: Date | string | null | undefined): string => {
      if (!date) return "";
      const d = new Date(date);
      if (isNaN(d.getTime())) return "";
      const hours = String(d.getHours()).padStart(2, "0");
      const mins = String(d.getMinutes()).padStart(2, "0");
      return `${hours}:${mins}`;
    };

    const sanitizeText = (val: any): string => {
      if (val === null || val === undefined) return "";
      let str = String(val).trim();
      // Elimina escapes legados desnecessários
      str = str.replace(/\\;/g, "; ").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      // Substitui quebras de linha raw para manter a integridade de 1 registro por linha
      str = str.replace(/\r\n|\r|\n/g, " ");
      // Remove múltiplos espaços
      str = str.replace(/\s{2,}/g, " ");
      return str;
    };

    const formatCsvCell = (val: any): string => {
      if (val === null || val === undefined || val === "") return "";
      if (typeof val === "number") {
        return val.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\./g, "");
      }
      const str = sanitizeText(val);
      if (str.includes(";") || str.includes('"') || str.includes(",") || str.includes("\n") || str.includes("\r")) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    // 6. Geração linha a linha estruturada
    const rawRows: (string | number)[][] = [];

    for (const deal of deals) {
      const account = deal.accountId ? accountMap.get(deal.accountId) : null;
      const op = deal.operatorId ? operatorMap.get(deal.operatorId) : null;
      const opGroup = op?.groupId ? groupMap.get(op.groupId) : "";
      const primaryContact = dealPrimaryContactMap.get(deal.id);
      const nextTask = dealNextTaskMap.get(deal.id);
      const firstContactDate = dealFirstContactMap.get(deal.id);
      const lastContactDate = dealLastContactMap.get(deal.id);

      const statusMap: Record<string, string> = {
        open: "Em andamento",
        won: "Ganho",
        lost: "Perdida",
        paused: "Pausada",
      };
      const estado = statusMap[deal.status] || deal.status;

      const valorUnico =
        deal.value !== null && deal.value !== undefined ? Number(deal.value) : 0;

      const budgetVal =
        (deal.customFields as any)?.["Budget"] ??
        (deal.customFields as any)?.["budget"] ??
        "";

      const prefixRow: (string | number)[] = [
        sanitizeText(deal.title),
        sanitizeText(account ? account.name || account.tradeName || "" : ""),
        deal.rating !== null && deal.rating !== undefined && deal.rating > 0 ? String(deal.rating) : "",
        sanitizeText(pipelineMap.get(deal.pipelineId) || ""),
        sanitizeText(stageMap.get(deal.stageId) || ""),
        sanitizeText(estado),
        sanitizeText(deal.lossReason || ""),
        valorUnico,
        0,
        deal.status === "paused" ? "Sim" : "Não",
        formatPtBrDate(deal.createdAt),
        formatPtBrTime(deal.createdAt),
        formatPtBrDate(firstContactDate || deal.createdAt),
        formatPtBrTime(firstContactDate || deal.createdAt),
        formatPtBrDate(lastContactDate || deal.lastActivityAt),
        formatPtBrTime(lastContactDate || deal.lastActivityAt),
        formatPtBrDate(nextTask?.dueDate),
        formatPtBrTime(nextTask?.dueDate),
        formatPtBrDate(deal.expectedCloseDate),
        formatPtBrDate(deal.closedAt),
        formatPtBrTime(deal.closedAt),
        sanitizeText(deal.source || ""),
        sanitizeText(deal.campaign || ""),
        sanitizeText(op ? op.name : ""),
        sanitizeText((dealProductsMap.get(deal.id) || []).join(", ")),
        sanitizeText(opGroup || ""),
        sanitizeText(deal.pausedReason || ""),
        sanitizeText(budgetVal),
      ];

      const customRowValues: (string | number)[] = customFieldKeys.map((k) => {
        const raw =
          (deal.customFields as any)?.[k] ??
          (deal.customFields as any)?.[customDefs.find((d) => d.name === k)?.id || ""];

        if (raw === null || raw === undefined) return "";
        if (typeof raw === "number") return raw;
        if (Array.isArray(raw)) return sanitizeText(raw.join(", "));
        if (typeof raw === "boolean") return raw ? "Sim" : "Não";
        if (typeof raw === "object") {
          return sanitizeText((raw as any).label || (raw as any).name || JSON.stringify(raw));
        }
        return sanitizeText(String(raw));
      });

      const suffixRow: (string | number)[] = [
        sanitizeText(primaryContact?.name || (account ? account.name : "")),
        sanitizeText(primaryContact?.role || ""),
        sanitizeText(primaryContact?.email || (account ? account.email : "")),
        sanitizeText(primaryContact?.phone || (account ? account.phone : "")),
        sanitizeText(deal.rdDealId || deal.id),
        sanitizeText(account?.rdOrganizationId || account?.id || ""),
        "",
        "",
        sanitizeText(primaryContact?.contactId || ""),
      ];

      rawRows.push([...prefixRow, ...customRowValues, ...suffixRow]);
    }

    if (exportFormat === "xlsx") {
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();
      const wsData = [allHeaders, ...rawRows];
      const ws = XLSX.utils.aoa_to_sheet(wsData);

      // Auto col widths
      const colWidths = allHeaders.map((h, i) => {
        let maxLen = h.length;
        for (let r = 1; r < Math.min(wsData.length, 100); r++) {
          const cellVal = String(wsData[r][i] ?? "");
          if (cellVal.length > maxLen) maxLen = Math.min(cellVal.length, 50);
        }
        return { wch: Math.max(maxLen + 3, 12) };
      });
      ws["!cols"] = colWidths;

      XLSX.utils.book_append_sheet(wb, ws, "Negociações");
      const xlsxBase64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" });

      return {
        format: "xlsx",
        xlsxBase64,
        filename,
        count: deals.length,
        dealIds: deals.map((deal) => deal.id),
      };
    }

    // Exportação em formato CSV limpo (separador ';' e BOM UTF-8)
    const csvLines = [
      allHeaders.join(";"),
      ...rawRows.map((row) => row.map(formatCsvCell).join(";")),
    ];
    const csvContent = "\uFEFF" + csvLines.join("\r\n") + "\r\n";

    return {
      format: "csv",
      csv: csvContent,
      filename,
      count: deals.length,
      dealIds: deals.map((deal) => deal.id),
    };
  }
}

export const crmService = CrmService.getInstance();
