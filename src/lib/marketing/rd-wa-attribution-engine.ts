import crypto from "node:crypto";
import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  contacts,
  conversationDealContexts,
  conversations,
  crmConversationDeals,
  crmDealContacts,
  crmDealEvents,
  crmDeals,
  marketingAttributionAudits,
  marketingPhraseDeparaRules,
  messages,
  rdMarketingConversionCaptures,
  rdMarketingEvents,
  rdMarketingFlows,
  rdMarketingLogs,
  rdMarketingScheduledTemplates,
  waInboundPhraseCaptures,
  type MarketingAttributionAudit,
  type MarketingAuditSettings,
  type MarketingPhraseDeparaRule,
  type RdMarketingConversionCapture,
  type WaInboundPhraseCapture,
} from "../../db/schema";
import { ensureCatalogOption } from "../crm/catalogs";
import { extractContactEmails, mergeContactEmails } from "../crm/contact-emails";
import { isNoisyWhatsappPushName, mergeContactsInTenant } from "../crm/contact-merge-service";
import { computeContactPhoneIdentity, resolveOrEnsureContactPhoneRow } from "../crm/contact-phones";
import { mergeDealsInTenant } from "../crm/deal-merge-service";
import { extractDetailedConversionUtm } from "../rd-marketing/attribution";
import {
  attributionForLead,
  conversionForLead,
  extractLeads,
  readPath,
} from "../rd-marketing/mapping";
import { ensureCwrDealOnContacting } from "../triage/industrial-cwr-crm";
import { BRAZIL_DDDS, detectPhoneCountry, normalizeCanonicalPhone } from "../utils";
import {
  dispatchContactMergedWebhook,
  dispatchMarketingAttributionWebhook,
} from "../webhooks/dispatcher";
import { isOperationalChannelLabel, normalizeRdDealSource } from "./crm-attribution";
import { getMarketingAuditSettings } from "./marketing-audit-settings";
import {
  canonicalizeDeparaFixedSource,
  listPhraseDeparaRules,
  matchPhraseAgainstDeparaRules,
  resolveRdFlowIdsForCampaigns,
} from "./phrase-depara-matcher";

export interface AttributionUtmPayload {
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
  clickId?: string | null;
  landingPage?: string | null;
}

export interface FullAttributionPayload extends AttributionUtmPayload {
  entryChannel?: string | null;
  source?: string | null;
  campaign?: string | null;
}

export interface RecordRdConversionCaptureInput {
  tenantId: string;
  eventId?: string | null;
  flowId: string;
  flowName?: string | null;
  contactId?: string | null;
  dealId?: string | null;
  phone?: string | null;
  phoneIdentity?: string | null;
  leadName?: string | null;
  email?: string | null;
  conversionOccurredAt: Date;
  conversionTimestampSource?: string;
  webhookReceivedAt?: Date;
  source?: string | null;
  campaign?: string | null;
  utms?: AttributionUtmPayload | null;
  clickId?: string | null;
  landingPage?: string | null;
}

export interface ProcessInboundWhatsAppAttributionInput {
  tenantId: string;
  conversationId: string;
  contactId: string;
  messageId?: string | null;
  phone?: string | null;
  pushName?: string | null;
  rawText?: string | null;
  messageOccurredAt: Date;
  isOfficialWhatsappChannel: boolean;
}

export interface ProcessInboundWhatsAppAttributionResult {
  status:
    "skipped" | "fixed_source_applied" | "auto_merged" | "phrase_only_applied" | "pending_review";
  reason?: string;
  auditId?: string;
  ruleId?: string;
  waCaptureId?: string;
  rdCaptureId?: string;
  winnerContactId?: string;
  loserContactId?: string | null;
  winnerDealId?: string | null;
  loserDealId?: string | null;
  appliedAttribution?: FullAttributionPayload | null;
}

export type AttributionDbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type AttributionDbExecutor = typeof db | AttributionDbTransaction;

export interface MatchDelayedRdWebhookInput {
  tenantId: string;
  capture: RdMarketingConversionCapture;
  rdPayloadAttribution: FullAttributionPayload;
  rdContactData?: {
    name?: string | null;
    email?: string | null;
    phone?: string | null;
    customFields?: Record<string, unknown>;
  };
  pipelineId?: string | null;
  externalTx?: AttributionDbExecutor;
}

export interface MatchDelayedRdWebhookResult {
  matched: boolean;
  contactId?: string;
  dealId?: string | null;
  conversationId?: string;
  auditId?: string;
  pendingReviewAuditId?: string;
  skipDealCreation: boolean;
  skipScheduledTemplate: boolean;
  postCommitWebhook?: Parameters<typeof dispatchMarketingAttributionWebhook>[1];
}

export interface HistoricalDealAttributionEvaluation {
  status: "preview" | "skipped";
  method: "deterministic_phrase" | "none";
  confidence: number;
  requiresApproval: boolean;
  conversationId?: string | null;
  beforeData: Record<string, unknown>;
  proposedData: Record<string, unknown> | null;
  rationale: string;
}

const NAME_STOP_WORDS = new Set([
  "de",
  "da",
  "do",
  "dos",
  "das",
  "e",
  "ltda",
  "me",
  "epp",
  "eireli",
  "sa",
  "s/a",
  "comercio",
  "industria",
  "servicos",
]);

function normalizeNameForMatch(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeName(raw: string | null | undefined): string[] {
  const norm = normalizeNameForMatch(raw);
  if (!norm) return [];
  return norm.split(" ").filter((token) => token.length >= 2 && !NAME_STOP_WORDS.has(token));
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function stringSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  return Math.max(0, 1 - levenshteinDistance(a, b) / maxLen);
}

/**
 * Extrai o DDD brasileiro (2 dígitos válidos) a partir de qualquer formato de telefone.
 * Retorna `null` para números internacionais ou incompletos.
 */
export function extractBrazilDdd(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const detected = detectPhoneCountry(phone);
  if (detected.country.code !== "BR") return null;

  const rawDigits = phone.replace(/\D/g, "");
  let national: string;
  if (rawDigits.startsWith("55") && (rawDigits.length === 12 || rawDigits.length === 13)) {
    national = rawDigits.slice(2);
  } else if (rawDigits.length === 10 || rawDigits.length === 11) {
    national = rawDigits;
  } else {
    return null;
  }

  const ddd = national.slice(0, 2);
  if (!BRAZIL_DDDS.has(ddd)) return null;
  // Números nacionais brasileiros válidos nunca iniciam o assinante com 0 ou 1
  if (!/^[2-9]/.test(national.slice(2))) return null;
  return ddd;
}

/**
 * Calcula similaridade entre `pushName` do WhatsApp e o nome do lead no RD Marketing (`[0, 1]`).
 * Retorna `0` se o `pushName` for ruidoso/vazio/emoji/numérico. Usado como tie-breaker e reforço de confiança.
 */
export function computeLeadNameSimilarity(
  pushName: string | null | undefined,
  rdName: string | null | undefined,
): number {
  if (isNoisyWhatsappPushName(pushName) || isNoisyWhatsappPushName(rdName)) {
    return 0;
  }

  const normPush = normalizeNameForMatch(pushName);
  const normRd = normalizeNameForMatch(rdName);
  if (!normPush || !normRd) return 0;
  if (normPush === normRd) return 1;

  const pushTokens = tokenizeName(normPush);
  const rdTokens = tokenizeName(normRd);
  if (pushTokens.length === 0 || rdTokens.length === 0) {
    return Number(stringSimilarity(normPush, normRd).toFixed(3));
  }

  // Sobreposição de tokens (incluindo matches aproximados >= 0.80 para typos como Mateus/Matheus)
  let matchedCount = 0;
  for (const pt of pushTokens) {
    let bestTokenSim = 0;
    for (const rt of rdTokens) {
      if (pt === rt) {
        bestTokenSim = 1;
        break;
      }
      if ((pt.length >= 3 && rt.startsWith(pt)) || (rt.length >= 3 && pt.startsWith(rt))) {
        bestTokenSim = Math.max(bestTokenSim, 0.85);
      } else {
        const sim = stringSimilarity(pt, rt);
        if (sim >= 0.8) bestTokenSim = Math.max(bestTokenSim, sim);
      }
    }
    matchedCount += bestTokenSim;
  }

  const dice = (2 * matchedCount) / (pushTokens.length + rdTokens.length);
  const firstTokenSim = stringSimilarity(pushTokens[0], rdTokens[0]);
  const fullSim = stringSimilarity(normPush, normRd);

  // Peso maior para primeiro nome + sobreposição de tokens
  const combined = Math.min(1, Math.max(dice * 0.75 + firstTokenSim * 0.25, fullSim));
  return Number(Math.max(0, Math.min(1, combined)).toFixed(3));
}

/**
 * Verifica se a diferença temporal `(waTime - rdConversionTime)` cai dentro de `[-windowBeforeSeconds, +windowAfterSeconds]`.
 */
export function isWithinConversionTimeWindow(
  messageOccurredAt: Date,
  conversionOccurredAt: Date,
  windowBeforeSeconds: number,
  windowAfterSeconds: number,
): { inWindow: boolean; deltaSeconds: number } {
  const deltaSeconds = Math.round(
    (messageOccurredAt.getTime() - conversionOccurredAt.getTime()) / 1000,
  );
  const inWindow =
    deltaSeconds >= -Math.abs(windowBeforeSeconds) && deltaSeconds <= Math.abs(windowAfterSeconds);
  return { inWindow, deltaSeconds };
}

export function computeCandidateConfidence(deltaSeconds: number, nameSimilarity: number): number {
  const absDelta = Math.abs(deltaSeconds);
  const timeBonus = absDelta <= 30 ? 0.07 : absDelta <= 90 ? 0.04 : 0.01;
  const nameBonus = nameSimilarity >= 0.7 ? 0.06 : nameSimilarity >= 0.4 ? 0.03 : 0;
  return Number(Math.min(0.99, 0.85 + timeBonus + nameBonus).toFixed(3));
}

export type AttributionCandidateDecision =
  | { action: "no_match" }
  | { action: "auto_merge"; winnerIndex: 0 }
  | {
      action: "pending_review";
      reason: "multiple_candidates_in_window" | "auto_merge_disabled";
    };

/**
 * Decisão determinística sobre candidatos elegíveis dentro da janela temporal (mesmo fluxo + mesmo DDD):
 * - 0 candidatos → `no_match`
 * - 1 candidato único + `autoMergeEnabled` → `auto_merge`
 * - 1 candidato único + `!autoMergeEnabled` → `pending_review` (`auto_merge_disabled`)
 * - 2+ candidatos simultâneos na janela (colisão) → SEMPRE `pending_review` (`multiple_candidates_in_window`)
 */
export function decideAttributionMatchAction(
  candidateCount: number,
  autoMergeEnabled: boolean,
): AttributionCandidateDecision {
  if (candidateCount <= 0) return { action: "no_match" };
  if (candidateCount === 1) {
    return autoMergeEnabled
      ? { action: "auto_merge", winnerIndex: 0 }
      : { action: "pending_review", reason: "auto_merge_disabled" };
  }
  return { action: "pending_review", reason: "multiple_candidates_in_window" };
}

function isRealMarketingSource(raw: string | null | undefined): boolean {
  if (!raw || !raw.trim()) return false;
  return !isOperationalChannelLabel(raw.trim());
}

function cleanStr(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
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

async function applyAttributionToContactAndDealInTx(
  tx: AttributionDbExecutor,
  tenantId: string,
  params: {
    contactId: string;
    conversationId?: string | null;
    dealId?: string | null;
    attribution: FullAttributionPayload;
    preserveExistingRealSource?: boolean;
    origin: string;
    actorName?: string;
    noteText?: string;
  },
): Promise<{
  dealId: string | null;
  beforeContact: Record<string, unknown> | null;
  afterContact: Record<string, unknown> | null;
  beforeDeal: Record<string, unknown> | null;
  afterDeal: Record<string, unknown> | null;
}> {
  const now = new Date();
  const attr = params.attribution;

  const [contact] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, params.contactId)))
    .for("update")
    .limit(1);

  let beforeContact: Record<string, unknown> | null = null;
  let afterContact: Record<string, unknown> | null = null;

  if (contact) {
    beforeContact = {
      id: contact.id,
      name: contact.name,
      phone: contact.phone,
      firstSource: contact.firstSource,
      firstCampaign: contact.firstCampaign,
      utmSource: contact.utmSource,
      utmMedium: contact.utmMedium,
      utmCampaign: contact.utmCampaign,
    };

    const keepContactSource =
      Boolean(params.preserveExistingRealSource) && isRealMarketingSource(contact.firstSource);

    const nextFirstSource = keepContactSource
      ? contact.firstSource
      : cleanStr(attr.source) || contact.firstSource || null;
    const nextFirstCampaign = cleanStr(attr.campaign) || contact.firstCampaign || null;
    const nextEntryChannel = cleanStr(attr.entryChannel) || contact.entryChannel || null;

    const [updatedContact] = await tx
      .update(contacts)
      .set({
        entryChannel: nextEntryChannel,
        firstSource: nextFirstSource,
        firstCampaign: nextFirstCampaign,
        utmSource: cleanStr(attr.utmSource) || contact.utmSource || null,
        utmMedium: cleanStr(attr.utmMedium) || contact.utmMedium || null,
        utmCampaign: cleanStr(attr.utmCampaign) || contact.utmCampaign || null,
        utmContent: cleanStr(attr.utmContent) || contact.utmContent || null,
        utmTerm: cleanStr(attr.utmTerm) || contact.utmTerm || null,
        clickId: cleanStr(attr.clickId) || contact.clickId || null,
        landingPage: cleanStr(attr.landingPage) || contact.landingPage || null,
        updatedAt: now,
      })
      .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contact.id)))
      .returning();

    if (updatedContact) {
      afterContact = {
        id: updatedContact.id,
        name: updatedContact.name,
        phone: updatedContact.phone,
        firstSource: updatedContact.firstSource,
        firstCampaign: updatedContact.firstCampaign,
        utmSource: updatedContact.utmSource,
        utmMedium: updatedContact.utmMedium,
        utmCampaign: updatedContact.utmCampaign,
      };
    }
  }

  // Localiza negociação alvo (explícita, ativa na conversa, ou mais recente aberta do contato)
  let targetDeal: typeof crmDeals.$inferSelect | null = null;

  if (params.dealId) {
    const [d] = await tx
      .select()
      .from(crmDeals)
      .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, params.dealId)))
      .for("update")
      .limit(1);
    if (d) targetDeal = d;
  }

  if (!targetDeal && params.conversationId) {
    const [convDeal] = await tx
      .select({ deal: crmDeals })
      .from(crmConversationDeals)
      .innerJoin(
        crmDeals,
        and(eq(crmDeals.id, crmConversationDeals.dealId), eq(crmDeals.tenantId, tenantId)),
      )
      .where(
        and(
          eq(crmConversationDeals.tenantId, tenantId),
          eq(crmConversationDeals.conversationId, params.conversationId),
          eq(crmConversationDeals.isActive, true),
          eq(crmDeals.status, "open"),
        ),
      )
      .orderBy(desc(crmDeals.updatedAt), desc(crmDeals.createdAt))
      .limit(1);
    if (convDeal?.deal) {
      const [locked] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, convDeal.deal.id)))
        .for("update")
        .limit(1);
      if (locked) targetDeal = locked;
    }
  }

  if (!targetDeal) {
    const recentThreshold = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const [contactDeal] = await tx
      .select({ deal: crmDeals })
      .from(crmDealContacts)
      .innerJoin(
        crmDeals,
        and(eq(crmDeals.id, crmDealContacts.dealId), eq(crmDeals.tenantId, tenantId)),
      )
      .where(
        and(
          eq(crmDealContacts.tenantId, tenantId),
          eq(crmDealContacts.contactId, params.contactId),
          eq(crmDeals.status, "open"),
          gte(crmDeals.createdAt, recentThreshold),
        ),
      )
      .orderBy(desc(crmDeals.createdAt))
      .limit(1);
    if (contactDeal?.deal) {
      const [locked] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, contactDeal.deal.id)))
        .for("update")
        .limit(1);
      if (locked) targetDeal = locked;
    }
  }

  let beforeDeal: Record<string, unknown> | null = null;
  let afterDeal: Record<string, unknown> | null = null;

  if (targetDeal) {
    beforeDeal = {
      id: targetDeal.id,
      title: targetDeal.title,
      entryChannel: targetDeal.entryChannel,
      source: targetDeal.source,
      campaign: targetDeal.campaign,
      utmSource: targetDeal.utmSource,
      utmMedium: targetDeal.utmMedium,
      utmCampaign: targetDeal.utmCampaign,
    };

    const keepDealSource =
      Boolean(params.preserveExistingRealSource) && isRealMarketingSource(targetDeal.source);
    const nextSource = keepDealSource
      ? targetDeal.source
      : cleanStr(attr.source) || targetDeal.source || null;
    const nextCampaign = cleanStr(attr.campaign) || targetDeal.campaign || null;
    const nextEntryChannel = cleanStr(attr.entryChannel) || targetDeal.entryChannel || null;

    if (nextSource) {
      await ensureCatalogOption(tenantId, "source", nextSource, tx).catch(() => {});
    }
    if (nextCampaign) {
      await ensureCatalogOption(tenantId, "campaign", nextCampaign, tx).catch(() => {});
    }

    const [updatedDeal] = await tx
      .update(crmDeals)
      .set({
        entryChannel: nextEntryChannel,
        source: nextSource,
        campaign: nextCampaign,
        utmSource: cleanStr(attr.utmSource) || targetDeal.utmSource || null,
        utmMedium: cleanStr(attr.utmMedium) || targetDeal.utmMedium || null,
        utmCampaign: cleanStr(attr.utmCampaign) || targetDeal.utmCampaign || null,
        utmContent: cleanStr(attr.utmContent) || targetDeal.utmContent || null,
        utmTerm: cleanStr(attr.utmTerm) || targetDeal.utmTerm || null,
        clickId: cleanStr(attr.clickId) || targetDeal.clickId || null,
        landingPage: cleanStr(attr.landingPage) || targetDeal.landingPage || null,
        version: sql`${crmDeals.version} + 1`,
        lastActivityAt: now,
        updatedAt: now,
      })
      .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, targetDeal.id)))
      .returning();

    if (updatedDeal) {
      afterDeal = {
        id: updatedDeal.id,
        title: updatedDeal.title,
        entryChannel: updatedDeal.entryChannel,
        source: updatedDeal.source,
        campaign: updatedDeal.campaign,
        utmSource: updatedDeal.utmSource,
        utmMedium: updatedDeal.utmMedium,
        utmCampaign: updatedDeal.utmCampaign,
      };
    }

    await tx.insert(crmDealEvents).values({
      id: `ev-mkt-attr-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      tenantId,
      dealId: targetDeal.id,
      eventType: "note_added",
      operatorId: null,
      actorType: "system",
      sourceChannel: "webhook",
      actorName: params.actorName || "Auditoria MKT",
      metadata: {
        origin: params.origin,
        beforeSource: targetDeal.source,
        afterSource: nextSource,
        beforeCampaign: targetDeal.campaign,
        afterCampaign: nextCampaign,
        text:
          params.noteText ||
          `Atribuição de marketing aplicada (${params.origin}): Fonte=${nextSource || "—"}, Campanha=${nextCampaign || "—"}.`,
      },
      createdAt: now,
    });
  }

  return {
    dealId: targetDeal?.id ?? null,
    beforeContact,
    afterContact,
    beforeDeal,
    afterDeal,
  };
}

/**
 * Registra uma captura indexada de conversão RD Marketing para matching rápido por (flowId, DDD, janela).
 */
export async function recordRdConversionCapture(
  input: RecordRdConversionCaptureInput,
  executor: Pick<typeof db, "insert"> = db,
): Promise<RdMarketingConversionCapture | null> {
  const cleanTenant = input.tenantId.trim();
  const canonicalPhone =
    normalizeCanonicalPhone(input.phone || "") || cleanStr(input.phone) || null;
  const phoneIdentity =
    cleanStr(input.phoneIdentity) ||
    (canonicalPhone ? computeContactPhoneIdentity(canonicalPhone) : null) ||
    null;
  const ddd = extractBrazilDdd(canonicalPhone || input.phone);
  const normalizedName = normalizeNameForMatch(input.leadName) || null;
  const now = new Date();

  try {
    const [row] = await executor
      .insert(rdMarketingConversionCaptures)
      .values({
        id: `rdcap-${crypto.randomUUID()}`,
        tenantId: cleanTenant,
        eventId: cleanStr(input.eventId),
        flowId: input.flowId.trim(),
        flowName: cleanStr(input.flowName),
        contactId: cleanStr(input.contactId),
        dealId: cleanStr(input.dealId),
        phone: canonicalPhone,
        phoneIdentity,
        ddd,
        leadName: cleanStr(input.leadName),
        normalizedName,
        email: cleanStr(input.email)?.toLowerCase() || null,
        conversionOccurredAt: input.conversionOccurredAt,
        conversionTimestampSource: input.conversionTimestampSource || "payload",
        webhookReceivedAt: input.webhookReceivedAt || now,
        source: cleanStr(input.source),
        campaign: cleanStr(input.campaign),
        utmSource: cleanStr(input.utms?.utmSource),
        utmMedium: cleanStr(input.utms?.utmMedium),
        utmCampaign: cleanStr(input.utms?.utmCampaign),
        utmContent: cleanStr(input.utms?.utmContent),
        utmTerm: cleanStr(input.utms?.utmTerm),
        clickId: cleanStr(input.clickId ?? input.utms?.clickId),
        landingPage: cleanStr(input.landingPage ?? input.utms?.landingPage),
        matchStatus: "unmatched",
        matchedConversationId: null,
        matchedAuditId: null,
        createdAt: now,
      })
      .returning();
    return row ?? null;
  } catch (err: unknown) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "42P01") return null;
    throw err;
  }
}

export async function updateRdConversionCaptureLink(
  tenantId: string,
  captureId: string,
  patch: {
    contactId?: string | null;
    dealId?: string | null;
    matchStatus?: string;
    matchedConversationId?: string | null;
    matchedAuditId?: string | null;
  },
  executor: Pick<typeof db, "update"> = db,
): Promise<void> {
  try {
    await executor
      .update(rdMarketingConversionCaptures)
      .set({
        ...(patch.contactId !== undefined ? { contactId: patch.contactId } : {}),
        ...(patch.dealId !== undefined ? { dealId: patch.dealId } : {}),
        ...(patch.matchStatus !== undefined ? { matchStatus: patch.matchStatus } : {}),
        ...(patch.matchedConversationId !== undefined
          ? { matchedConversationId: patch.matchedConversationId }
          : {}),
        ...(patch.matchedAuditId !== undefined ? { matchedAuditId: patch.matchedAuditId } : {}),
      })
      .where(
        and(
          eq(rdMarketingConversionCaptures.tenantId, tenantId),
          eq(rdMarketingConversionCaptures.id, captureId),
        ),
      );
  } catch (err: unknown) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code !== "42P01") throw err;
  }
}

/**
 * Direção A (WhatsApp Inbound → RD Marketing) & Regras de Fonte Fixa.
 * Executado logo após persistir a mensagem inbound oficial (ANTES do debounce de 15s do SDR),
 * garantindo que Deal A seja vinculado/enriquecido antes que o SDR crie Deal B duplicado.
 */
export async function processInboundWhatsAppAttribution(
  input: ProcessInboundWhatsAppAttributionInput,
): Promise<ProcessInboundWhatsAppAttributionResult> {
  const { tenantId, conversationId, contactId, messageId, phone, pushName, rawText } = input;

  if (!input.isOfficialWhatsappChannel) {
    return { status: "skipped", reason: "non_official_channel" };
  }
  if (!rawText || !rawText.trim()) {
    return { status: "skipped", reason: "empty_text" };
  }

  const settings = await getMarketingAuditSettings(tenantId);
  if (!settings.enabled || !settings.attributionEnabled) {
    return { status: "skipped", reason: "feature_disabled" };
  }

  const rules = await listPhraseDeparaRules(tenantId, { onlyEnabled: true });
  if (rules.length === 0) {
    return { status: "skipped", reason: "no_rules" };
  }

  const matched = matchPhraseAgainstDeparaRules(rawText, rules);
  if (!matched) {
    return { status: "skipped", reason: "no_phrase_match" };
  }

  const rule = matched.rule;
  const msgTime =
    input.messageOccurredAt instanceof Date && !Number.isNaN(input.messageOccurredAt.getTime())
      ? input.messageOccurredAt
      : new Date();
  const dedupeSince = new Date(msgTime.getTime() - 10 * 60_000);

  // Dedupe por conversa + regra nos últimos 10 minutos (evita reprocessar retries da Meta / duplo clique)
  const [recentSameCapture] = await db
    .select({ id: waInboundPhraseCaptures.id })
    .from(waInboundPhraseCaptures)
    .where(
      and(
        eq(waInboundPhraseCaptures.tenantId, tenantId),
        eq(waInboundPhraseCaptures.conversationId, conversationId),
        eq(waInboundPhraseCaptures.matchedRuleId, rule.id),
        gte(waInboundPhraseCaptures.messageOccurredAt, dedupeSince),
      ),
    )
    .limit(1);

  if (recentSameCapture) {
    return { status: "skipped", reason: "recent_duplicate_phrase", ruleId: rule.id };
  }

  const canonicalPhone = normalizeCanonicalPhone(phone || "") || cleanStr(phone) || null;
  const waDdd = extractBrazilDdd(canonicalPhone || phone);
  const normalizedPushName = isNoisyWhatsappPushName(pushName, canonicalPhone)
    ? null
    : normalizeNameForMatch(pushName) || null;

  // ── Caso 1: Regra de Fonte Fixa (ex.: Meta Ads / Google Rede de Pesquisa) ──
  if (rule.ruleType === "fixed_source") {
    const fixedSource =
      canonicalizeDeparaFixedSource(rule.fixedSource) || cleanStr(rule.fixedSource);
    const appliedAttr: FullAttributionPayload = {
      entryChannel: "whatsapp",
      source: fixedSource,
      campaign: rule.primaryCampaign,
    };

    const txOut = await db.transaction(async (tx) => {
      const waCaptureId = `wacap-${crypto.randomUUID()}`;
      const auditId = `mktaud-${crypto.randomUUID()}`;
      const now = new Date();

      const applied = await applyAttributionToContactAndDealInTx(tx, tenantId, {
        contactId,
        conversationId,
        attribution: appliedAttr,
        preserveExistingRealSource: false,
        origin: "depara_fixed_source",
        actorName: "Auditoria MKT (De-Para)",
        noteText: `Atribuição automática via frase De-Para (${matched.matchType}): Fonte="${fixedSource || "—"}", Campanha="${rule.primaryCampaign}".`,
      });

      await tx.insert(waInboundPhraseCaptures).values({
        id: waCaptureId,
        tenantId,
        conversationId,
        contactId,
        messageId: cleanStr(messageId),
        phone: canonicalPhone,
        ddd: waDdd,
        pushName: cleanStr(pushName),
        normalizedPushName,
        rawText: rawText.slice(0, 2000),
        matchedRuleId: rule.id,
        candidateFlowIds: [],
        messageOccurredAt: msgTime,
        matchStatus: "fixed_applied",
        matchedCaptureId: null,
        matchedAuditId: auditId,
        createdAt: now,
      });

      await tx.insert(marketingAttributionAudits).values({
        id: auditId,
        tenantId,
        status: "fixed_source_applied",
        direction: "fixed_rule",
        confidenceScore: matched.score,
        matchSignals: {
          matchType: matched.matchType,
          matchedPhrase: matched.matchedPhrase,
          ruleType: rule.ruleType,
          waDdd,
        },
        candidateCaptures: [],
        ruleId: rule.id,
        waCaptureId,
        rdCaptureId: null,
        conversationId,
        winnerContactId: contactId,
        loserContactId: null,
        winnerDealId: applied.dealId,
        loserDealId: null,
        beforeSnapshot: { contact: applied.beforeContact, deal: applied.beforeDeal },
        afterSnapshot: { contact: applied.afterContact, deal: applied.afterDeal },
        appliedAttribution: appliedAttr as Record<string, unknown>,
        createdAt: now,
        updatedAt: now,
      });

      return { waCaptureId, auditId, winnerDealId: applied.dealId };
    });

    void dispatchMarketingAttributionWebhook(tenantId, {
      auditId: txOut.auditId,
      status: "fixed_source_applied",
      direction: "fixed_rule",
      confidenceScore: matched.score,
      ruleId: rule.id,
      conversationId,
      winnerContactId: contactId,
      winnerDealId: txOut.winnerDealId,
      source: appliedAttr.source,
      campaign: appliedAttr.campaign,
      appliedAttribution: appliedAttr as Record<string, unknown>,
    }).catch(() => {});

    return {
      status: "fixed_source_applied",
      auditId: txOut.auditId,
      ruleId: rule.id,
      waCaptureId: txOut.waCaptureId,
      winnerContactId: contactId,
      winnerDealId: txOut.winnerDealId,
      appliedAttribution: appliedAttr,
    };
  }

  // ── Caso 2: Regra RD Conversion (Direção A: WA → RD) ───────────────────────
  let candidateFlowIds = Array.isArray(rule.rdFlowIds)
    ? rule.rdFlowIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  if (candidateFlowIds.length === 0) {
    candidateFlowIds = await resolveRdFlowIdsForCampaigns(tenantId, [
      rule.primaryCampaign,
      rule.secondaryCampaign,
    ]);
  }

  const windowBeforeSec = Math.max(0, Number(settings.windowBeforeSeconds ?? 30));
  const windowAfterSec = Math.max(10, Number(settings.windowAfterSeconds ?? 180));
  const lowerBound = new Date(msgTime.getTime() - windowAfterSec * 1000);
  const upperBound = new Date(msgTime.getTime() + windowBeforeSec * 1000);

  const txResult = await db.transaction(async (tx) => {
    const now = new Date();
    const waCaptureId = `wacap-${crypto.randomUUID()}`;
    const auditId = `mktaud-${crypto.randomUUID()}`;

    // Serializa com Direção B (rd_to_wa) usando lock determinístico por (tenantId, flowId, ddd)
    if (waDdd && candidateFlowIds.length > 0) {
      for (const fId of [...candidateFlowIds].sort()) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${`rd_wa_dedup:${fId}:${waDdd}`}))`,
        );
      }
    }

    await tx.insert(waInboundPhraseCaptures).values({
      id: waCaptureId,
      tenantId,
      conversationId,
      contactId,
      messageId: cleanStr(messageId),
      phone: canonicalPhone,
      ddd: waDdd,
      pushName: cleanStr(pushName),
      normalizedPushName,
      rawText: rawText.slice(0, 2000),
      matchedRuleId: rule.id,
      candidateFlowIds,
      messageOccurredAt: msgTime,
      matchStatus: "unmatched",
      matchedCaptureId: null,
      matchedAuditId: null,
      createdAt: now,
    });

    const rawCandidates =
      waDdd && candidateFlowIds.length > 0
        ? await tx
            .select()
            .from(rdMarketingConversionCaptures)
            .where(
              and(
                eq(rdMarketingConversionCaptures.tenantId, tenantId),
                eq(rdMarketingConversionCaptures.matchStatus, "unmatched"),
                inArray(rdMarketingConversionCaptures.flowId, candidateFlowIds),
                eq(rdMarketingConversionCaptures.ddd, waDdd),
                gte(rdMarketingConversionCaptures.conversionOccurredAt, lowerBound),
                lte(rdMarketingConversionCaptures.conversionOccurredAt, upperBound),
              ),
            )
            .orderBy(desc(rdMarketingConversionCaptures.conversionOccurredAt))
            .limit(20)
        : [];

    // Se já houve match pelo MESMO contactId (mesmo telefone), apenas marca captura como casada sem duplicar
    const sameContactMatch = rawCandidates.find((c) => c.contactId === contactId);
    const crossPhoneCandidates = rawCandidates.filter((c) => c.contactId !== contactId);

    if (sameContactMatch && crossPhoneCandidates.length === 0) {
      await tx
        .update(rdMarketingConversionCaptures)
        .set({ matchStatus: "auto_merged", matchedConversationId: conversationId })
        .where(
          and(
            eq(rdMarketingConversionCaptures.tenantId, tenantId),
            eq(rdMarketingConversionCaptures.id, sameContactMatch.id),
          ),
        );
      await tx
        .update(waInboundPhraseCaptures)
        .set({ matchStatus: "auto_merged", matchedCaptureId: sameContactMatch.id })
        .where(
          and(
            eq(waInboundPhraseCaptures.tenantId, tenantId),
            eq(waInboundPhraseCaptures.id, waCaptureId),
          ),
        );
      return {
        outcome: "skipped" as const,
        reason: "already_same_contact",
        waCaptureId,
        ruleId: rule.id,
      };
    }

    const rankedCandidates = crossPhoneCandidates
      .map((cand) => {
        const { deltaSeconds } = isWithinConversionTimeWindow(
          msgTime,
          cand.conversionOccurredAt,
          windowBeforeSec,
          windowAfterSec,
        );
        const nameSimilarity = computeLeadNameSimilarity(pushName, cand.leadName);
        const confidence = computeCandidateConfidence(deltaSeconds, nameSimilarity);
        return {
          capture: cand,
          deltaSeconds,
          nameSimilarity,
          confidence,
        };
      })
      .sort(
        (a, b) =>
          b.nameSimilarity - a.nameSimilarity ||
          Math.abs(a.deltaSeconds) - Math.abs(b.deltaSeconds),
      );

    // ── Subcaso 2A: Exatamente 1 candidato único e auto-merge ligado ─────────
    const waToRdDecision = decideAttributionMatchAction(
      rankedCandidates.length,
      settings.attributionAutoMerge,
    );
    if (waToRdDecision.action === "auto_merge") {
      const winnerCand = rankedCandidates[waToRdDecision.winnerIndex];
      const rdCap = winnerCand.capture;
      const rdAttr: FullAttributionPayload = {
        entryChannel: "rd_webhook",
        source: rdCap.source,
        campaign: rdCap.campaign || rdCap.flowName || rule.primaryCampaign,
        utmSource: rdCap.utmSource,
        utmMedium: rdCap.utmMedium,
        utmCampaign: rdCap.utmCampaign,
        utmContent: rdCap.utmContent,
        utmTerm: rdCap.utmTerm,
        clickId: rdCap.clickId,
        landingPage: rdCap.landingPage,
      };

      const [waContactBefore] = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contactId)))
        .limit(1);
      const [rdContactBefore] = rdCap.contactId
        ? await tx
            .select()
            .from(contacts)
            .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, rdCap.contactId)))
            .limit(1)
        : [];

      // 1. Mescla contatos (target = WhatsApp Phone B, source = RD Phone A) preservando BSUID + ambos telefones/emails
      let mergedContactsSummary: Record<string, unknown> | null = null;
      let loserContactId: string | null = null;
      if (rdCap.contactId && rdCap.contactId !== contactId && rdContactBefore) {
        const mergeRes = await mergeContactsInTenant(
          tenantId,
          {
            sourceContactId: rdCap.contactId,
            targetContactId: contactId,
            fieldStrategy: "rd_wa_dedup",
            auditSource: "rd_wa_auto_dedup",
            actorName: "Auditoria MKT (RD × WhatsApp)",
            reason: `Unificação automática RD × WhatsApp (DDD ${waDdd}, janela ${winnerCand.deltaSeconds}s, fluxo ${rdCap.flowName || rdCap.flowId}).`,
          },
          tx,
        );
        mergedContactsSummary = mergeRes.summary as Record<string, unknown>;
        loserContactId = rdCap.contactId;
      } else if (rdCap.phone) {
        await resolveOrEnsureContactPhoneRow(tx, tenantId, contactId, {
          phone: rdCap.phone,
        }).catch(() => {});
      }

      // 2. Conciliação de negociações (evita Deal B duplicado ou unifica se ambos já existem)
      const waOpenDeals = await tx
        .select({ deal: crmDeals })
        .from(crmConversationDeals)
        .innerJoin(
          crmDeals,
          and(eq(crmDeals.id, crmConversationDeals.dealId), eq(crmDeals.tenantId, tenantId)),
        )
        .where(
          and(
            eq(crmConversationDeals.tenantId, tenantId),
            eq(crmConversationDeals.conversationId, conversationId),
            eq(crmConversationDeals.isActive, true),
            eq(crmDeals.status, "open"),
            ...(rdCap.dealId ? [ne(crmDeals.id, rdCap.dealId)] : []),
          ),
        )
        .orderBy(desc(crmDeals.updatedAt), desc(crmDeals.createdAt))
        .limit(1);

      const existingWaDeal = waOpenDeals[0]?.deal ?? null;
      let winnerDealId: string | null = rdCap.dealId || existingWaDeal?.id || null;
      let loserDealId: string | null = null;
      let dealMergeSnap: Record<string, unknown> | null = null;

      if (existingWaDeal && rdCap.dealId && existingWaDeal.id !== rdCap.dealId) {
        const dealMergeRes = await mergeDealsInTenant(
          tenantId,
          {
            winnerDealId: existingWaDeal.id,
            loserDealId: rdCap.dealId,
            preferredAttribution: rdAttr,
            actorName: "Auditoria MKT (RD × WhatsApp)",
            origin: "rd_wa_auto_dedup",
            reason: `Card RD unificado ao card ativo da conversa WhatsApp (DDD ${waDdd}, Δ=${winnerCand.deltaSeconds}s).`,
          },
          tx,
        );
        winnerDealId = dealMergeRes.winnerDeal.id;
        loserDealId = dealMergeRes.loserDeal.id;
        dealMergeSnap = {
          migratedCounts: dealMergeRes.migratedCounts,
        };
      } else if (rdCap.dealId) {
        // Caminho rápido padrão: vincula conversa WhatsApp ao card RD e avança CONTATAR → CONTATANDO
        await tx
          .insert(crmConversationDeals)
          .values({
            id: `cd-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
            tenantId,
            conversationId,
            dealId: rdCap.dealId,
            origin: "auto_sdr",
            isActive: true,
            createdAt: now,
          })
          .onConflictDoNothing();

        await tx
          .insert(conversationDealContexts)
          .values({
            tenantId,
            conversationId,
            currentDealId: rdCap.dealId,
            previousDealId: null,
            selectionRequired: false,
            version: 1,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: conversationDealContexts.conversationId,
            set: {
              currentDealId: rdCap.dealId,
              selectionRequired: false,
              version: sql`${conversationDealContexts.version} + 1`,
              updatedAt: now,
            },
          });

        await ensureCwrDealOnContacting(tx, {
          tenantId,
          conversationId,
          contactId,
          dealIdHint: rdCap.dealId,
          actorName: "Auditoria MKT",
        }).catch(() => {});

        winnerDealId = rdCap.dealId;
      }

      const applied = await applyAttributionToContactAndDealInTx(tx, tenantId, {
        contactId,
        conversationId,
        dealId: winnerDealId,
        attribution: rdAttr,
        preserveExistingRealSource: false,
        origin: "rd_wa_auto_dedup",
        actorName: "Auditoria MKT (RD × WhatsApp)",
        noteText: `Lead RD Marketing (${rdCap.leadName || rdCap.phone || rdCap.id}) unificado ao atendimento WhatsApp (DDD ${waDdd}, Δ=${winnerCand.deltaSeconds}s, simNome=${winnerCand.nameSimilarity}).`,
      });

      await tx
        .update(rdMarketingConversionCaptures)
        .set({
          matchStatus: "auto_merged",
          matchedConversationId: conversationId,
          matchedAuditId: auditId,
        })
        .where(
          and(
            eq(rdMarketingConversionCaptures.tenantId, tenantId),
            eq(rdMarketingConversionCaptures.id, rdCap.id),
          ),
        );

      await tx
        .update(waInboundPhraseCaptures)
        .set({
          matchStatus: "auto_merged",
          matchedCaptureId: rdCap.id,
          matchedAuditId: auditId,
        })
        .where(
          and(
            eq(waInboundPhraseCaptures.tenantId, tenantId),
            eq(waInboundPhraseCaptures.id, waCaptureId),
          ),
        );

      await tx.insert(marketingAttributionAudits).values({
        id: auditId,
        tenantId,
        status: "auto_merged",
        direction: "wa_to_rd",
        confidenceScore: winnerCand.confidence,
        matchSignals: {
          matchType: matched.matchType,
          matchedPhrase: matched.matchedPhrase,
          waDdd,
          rdFlowId: rdCap.flowId,
          rdFlowName: rdCap.flowName,
          deltaSeconds: winnerCand.deltaSeconds,
          nameSimilarity: winnerCand.nameSimilarity,
          conversionTimestampSource: rdCap.conversionTimestampSource,
        },
        candidateCaptures: [
          {
            rdCaptureId: rdCap.id,
            flowId: rdCap.flowId,
            flowName: rdCap.flowName,
            contactId: rdCap.contactId,
            dealId: rdCap.dealId,
            phone: rdCap.phone,
            leadName: rdCap.leadName,
            email: rdCap.email,
            conversionOccurredAt: rdCap.conversionOccurredAt.toISOString(),
            deltaSeconds: winnerCand.deltaSeconds,
            nameSimilarity: winnerCand.nameSimilarity,
            confidence: winnerCand.confidence,
          },
        ],
        ruleId: rule.id,
        waCaptureId,
        rdCaptureId: rdCap.id,
        conversationId,
        winnerContactId: contactId,
        loserContactId,
        winnerDealId: applied.dealId || winnerDealId,
        loserDealId,
        beforeSnapshot: {
          waContact: waContactBefore
            ? { id: waContactBefore.id, name: waContactBefore.name, phone: waContactBefore.phone }
            : null,
          rdContact: rdContactBefore
            ? {
                id: rdContactBefore.id,
                name: rdContactBefore.name,
                phone: rdContactBefore.phone,
                email: rdContactBefore.email,
              }
            : null,
          deal: applied.beforeDeal,
        },
        afterSnapshot: {
          contact: applied.afterContact,
          deal: applied.afterDeal,
          mergedContactsSummary,
          dealMergeSnap,
        },
        appliedAttribution: rdAttr as Record<string, unknown>,
        createdAt: now,
        updatedAt: now,
      });

      return {
        outcome: "auto_merged" as const,
        auditId,
        ruleId: rule.id,
        waCaptureId,
        rdCaptureId: rdCap.id,
        winnerContactId: contactId,
        loserContactId,
        winnerDealId: applied.dealId || winnerDealId,
        loserDealId,
        appliedAttribution: rdAttr,
        confidenceScore: winnerCand.confidence,
        mergedContactsSummary,
        waContactName: applied.afterContact?.name as string | null,
        rdContactName: rdCap.leadName,
        rdPhone: rdCap.phone,
      };
    }

    // ── Subcaso 2B: Colisão (2+ candidatos) ou auto-merge desativado ─────────
    if (rankedCandidates.length >= 1) {
      const candidateSummaries = rankedCandidates.map((item) => ({
        rdCaptureId: item.capture.id,
        flowId: item.capture.flowId,
        flowName: item.capture.flowName,
        contactId: item.capture.contactId,
        dealId: item.capture.dealId,
        phone: item.capture.phone,
        leadName: item.capture.leadName,
        email: item.capture.email,
        source: item.capture.source,
        campaign: item.capture.campaign,
        conversionOccurredAt: item.capture.conversionOccurredAt.toISOString(),
        deltaSeconds: item.deltaSeconds,
        nameSimilarity: item.nameSimilarity,
        confidence: item.confidence,
      }));

      await tx
        .update(waInboundPhraseCaptures)
        .set({ matchStatus: "ambiguous", matchedAuditId: auditId })
        .where(
          and(
            eq(waInboundPhraseCaptures.tenantId, tenantId),
            eq(waInboundPhraseCaptures.id, waCaptureId),
          ),
        );

      if (rankedCandidates.length >= 2) {
        await tx
          .update(rdMarketingConversionCaptures)
          .set({ matchStatus: "ambiguous" })
          .where(
            and(
              eq(rdMarketingConversionCaptures.tenantId, tenantId),
              inArray(
                rdMarketingConversionCaptures.id,
                rankedCandidates.map((c) => c.capture.id),
              ),
              eq(rdMarketingConversionCaptures.matchStatus, "unmatched"),
            ),
          );
      }

      await tx.insert(marketingAttributionAudits).values({
        id: auditId,
        tenantId,
        status: "pending_review",
        direction: "wa_to_rd",
        confidenceScore: rankedCandidates[0]?.confidence ?? null,
        matchSignals: {
          reason:
            rankedCandidates.length >= 2
              ? "multiple_rd_candidates_in_window"
              : "auto_merge_disabled",
          matchType: matched.matchType,
          matchedPhrase: matched.matchedPhrase,
          waDdd,
          candidateCount: rankedCandidates.length,
        },
        candidateCaptures: candidateSummaries,
        ruleId: rule.id,
        waCaptureId,
        rdCaptureId: rankedCandidates.length === 1 ? rankedCandidates[0].capture.id : null,
        conversationId,
        winnerContactId: contactId,
        loserContactId:
          rankedCandidates.length === 1 ? rankedCandidates[0].capture.contactId : null,
        winnerDealId: null,
        loserDealId: rankedCandidates.length === 1 ? rankedCandidates[0].capture.dealId : null,
        beforeSnapshot: null,
        afterSnapshot: null,
        appliedAttribution: null,
        createdAt: now,
        updatedAt: now,
      });

      return {
        outcome: "pending_review" as const,
        reason:
          rankedCandidates.length >= 2 ? "collision_multiple_candidates" : "auto_merge_disabled",
        auditId,
        ruleId: rule.id,
        waCaptureId,
        winnerContactId: contactId,
      };
    }

    // ── Subcaso 2C: 0 candidatos RD no momento ───────────────────────────────
    if (rule.ambiguousRequiresReview) {
      await tx
        .update(waInboundPhraseCaptures)
        .set({ matchedAuditId: auditId })
        .where(
          and(
            eq(waInboundPhraseCaptures.tenantId, tenantId),
            eq(waInboundPhraseCaptures.id, waCaptureId),
          ),
        );

      await tx.insert(marketingAttributionAudits).values({
        id: auditId,
        tenantId,
        status: "pending_review",
        direction: "wa_to_rd",
        confidenceScore: 0.5,
        matchSignals: {
          reason: "ambiguous_rule_no_rd_match_yet",
          matchType: matched.matchType,
          matchedPhrase: matched.matchedPhrase,
          waDdd,
          primaryCampaign: rule.primaryCampaign,
          secondaryCampaign: rule.secondaryCampaign,
        },
        candidateCaptures: [],
        ruleId: rule.id,
        waCaptureId,
        rdCaptureId: null,
        conversationId,
        winnerContactId: contactId,
        loserContactId: null,
        winnerDealId: null,
        loserDealId: null,
        beforeSnapshot: null,
        afterSnapshot: null,
        appliedAttribution: null,
        createdAt: now,
        updatedAt: now,
      });

      return {
        outcome: "pending_review" as const,
        reason: "ambiguous_rule_no_rd_match_yet",
        auditId,
        ruleId: rule.id,
        waCaptureId,
        winnerContactId: contactId,
      };
    }

    // Frase clara sem match RD ainda: aplica somente a campanha do De-Para (preservando eventual fonte CTWA)
    // e mantém captura aberta como `phrase_only` para a Direção B enriquecer se o webhook RD atrasado chegar!
    const phraseOnlyAttr: FullAttributionPayload = {
      campaign: rule.primaryCampaign,
    };

    const applied = await applyAttributionToContactAndDealInTx(tx, tenantId, {
      contactId,
      conversationId,
      attribution: phraseOnlyAttr,
      preserveExistingRealSource: true,
      origin: "depara_phrase_only",
      actorName: "Auditoria MKT (De-Para)",
      noteText: `Campanha "${rule.primaryCampaign}" atribuída pela frase inicial do WhatsApp (aguardando possível conversão RD atrasada).`,
    });

    await tx
      .update(waInboundPhraseCaptures)
      .set({ matchStatus: "phrase_only", matchedAuditId: auditId })
      .where(
        and(
          eq(waInboundPhraseCaptures.tenantId, tenantId),
          eq(waInboundPhraseCaptures.id, waCaptureId),
        ),
      );

    await tx.insert(marketingAttributionAudits).values({
      id: auditId,
      tenantId,
      status: "phrase_only_applied",
      direction: "wa_to_rd",
      confidenceScore: matched.score,
      matchSignals: {
        reason: "phrase_only_no_rd_match_yet",
        matchType: matched.matchType,
        matchedPhrase: matched.matchedPhrase,
        waDdd,
        candidateFlowIds,
      },
      candidateCaptures: [],
      ruleId: rule.id,
      waCaptureId,
      rdCaptureId: null,
      conversationId,
      winnerContactId: contactId,
      loserContactId: null,
      winnerDealId: applied.dealId,
      loserDealId: null,
      beforeSnapshot: { contact: applied.beforeContact, deal: applied.beforeDeal },
      afterSnapshot: { contact: applied.afterContact, deal: applied.afterDeal },
      appliedAttribution: phraseOnlyAttr as Record<string, unknown>,
      createdAt: now,
      updatedAt: now,
    });

    return {
      outcome: "phrase_only_applied" as const,
      auditId,
      ruleId: rule.id,
      waCaptureId,
      winnerContactId: contactId,
      winnerDealId: applied.dealId,
      appliedAttribution: phraseOnlyAttr,
    };
  });

  if (txResult.outcome === "skipped") {
    return {
      status: "skipped",
      reason: txResult.reason,
      ruleId: txResult.ruleId,
      waCaptureId: txResult.waCaptureId,
    };
  }

  if (txResult.outcome === "auto_merged") {
    if (txResult.loserContactId && txResult.mergedContactsSummary) {
      void dispatchContactMergedWebhook(tenantId, {
        targetContactId: txResult.winnerContactId,
        mergedSourceContactId: txResult.loserContactId,
        targetContactName: txResult.waContactName,
        mergedSourceContactName: txResult.rdContactName,
        targetPhone: canonicalPhone,
        mergedSourcePhone: txResult.rdPhone,
        fieldStrategy: "rd_wa_dedup",
        auditSource: "rd_wa_auto_dedup",
        summary: txResult.mergedContactsSummary,
      }).catch(() => {});
    }

    void dispatchMarketingAttributionWebhook(tenantId, {
      auditId: txResult.auditId,
      status: "auto_merged",
      direction: "wa_to_rd",
      confidenceScore: txResult.confidenceScore,
      ruleId: txResult.ruleId,
      conversationId,
      winnerContactId: txResult.winnerContactId,
      loserContactId: txResult.loserContactId,
      winnerDealId: txResult.winnerDealId,
      loserDealId: txResult.loserDealId,
      source: txResult.appliedAttribution.source,
      campaign: txResult.appliedAttribution.campaign,
      utms: txResult.appliedAttribution,
      appliedAttribution: txResult.appliedAttribution as Record<string, unknown>,
    }).catch(() => {});

    return {
      status: "auto_merged",
      auditId: txResult.auditId,
      ruleId: txResult.ruleId,
      waCaptureId: txResult.waCaptureId,
      rdCaptureId: txResult.rdCaptureId,
      winnerContactId: txResult.winnerContactId,
      loserContactId: txResult.loserContactId,
      winnerDealId: txResult.winnerDealId,
      loserDealId: txResult.loserDealId,
      appliedAttribution: txResult.appliedAttribution,
    };
  }

  if (txResult.outcome === "phrase_only_applied") {
    void dispatchMarketingAttributionWebhook(tenantId, {
      auditId: txResult.auditId,
      status: "phrase_only_applied",
      direction: "wa_to_rd",
      confidenceScore: matched.score,
      ruleId: txResult.ruleId,
      conversationId,
      winnerContactId: txResult.winnerContactId,
      winnerDealId: txResult.winnerDealId,
      campaign: txResult.appliedAttribution.campaign,
      appliedAttribution: txResult.appliedAttribution as Record<string, unknown>,
    }).catch(() => {});

    return {
      status: "phrase_only_applied",
      auditId: txResult.auditId,
      ruleId: txResult.ruleId,
      waCaptureId: txResult.waCaptureId,
      winnerContactId: txResult.winnerContactId,
      winnerDealId: txResult.winnerDealId,
      appliedAttribution: txResult.appliedAttribution,
    };
  }

  return {
    status: "pending_review",
    reason: txResult.reason,
    auditId: txResult.auditId,
    ruleId: txResult.ruleId,
    waCaptureId: txResult.waCaptureId,
    winnerContactId: txResult.winnerContactId,
  };
}

/**
 * Direção B (RD Webhook atrasado → WhatsApp Inbound prévio).
 * Chamado dentro de `receiveLeads()` quando `resolveContact` não encontrou match exato
 * por telefone/e-mail e `marketing_audit_settings.enabled && attributionEnabled` está ativo.
 */
export async function matchDelayedRdWebhookToWhatsApp(
  input: MatchDelayedRdWebhookInput,
): Promise<MatchDelayedRdWebhookResult> {
  const { tenantId, capture, rdPayloadAttribution } = input;
  const executor = input.externalTx ?? db;

  const settings = await getMarketingAuditSettings(tenantId, executor);
  if (!settings.enabled || !settings.attributionEnabled) {
    return { matched: false, skipDealCreation: false, skipScheduledTemplate: false };
  }

  const rdDdd = capture.ddd || extractBrazilDdd(capture.phone);
  if (!rdDdd) {
    return { matched: false, skipDealCreation: false, skipScheduledTemplate: false };
  }

  const windowBeforeSec = Math.max(0, Number(settings.windowBeforeSeconds ?? 30));
  const windowAfterSec = Math.max(10, Number(settings.windowAfterSeconds ?? 180));
  const lookbackMinutes = Math.max(1, Number(settings.delayedRdLookbackMinutes ?? 60));

  const run = async (
    tx: AttributionDbExecutor,
  ): Promise<{
    result: MatchDelayedRdWebhookResult;
    webhookPayload?: Parameters<typeof dispatchMarketingAttributionWebhook>[1];
  }> => {
    const now = new Date();
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${`rd_wa_dedup:${capture.flowId}:${rdDdd}`}))`,
    );

    const lookbackSince = new Date(now.getTime() - lookbackMinutes * 60_000);
    const waRows: WaInboundPhraseCapture[] = await tx
      .select()
      .from(waInboundPhraseCaptures)
      .where(
        and(
          eq(waInboundPhraseCaptures.tenantId, tenantId),
          eq(waInboundPhraseCaptures.ddd, rdDdd),
          inArray(waInboundPhraseCaptures.matchStatus, ["unmatched", "phrase_only"]),
          gte(waInboundPhraseCaptures.createdAt, lookbackSince),
        ),
      )
      .orderBy(desc(waInboundPhraseCaptures.messageOccurredAt))
      .limit(30);

    const eligibleWa = waRows
      .filter((wa) => {
        const flowIds = Array.isArray(wa.candidateFlowIds) ? wa.candidateFlowIds : [];
        if (!flowIds.includes(capture.flowId)) return false;
        return isWithinConversionTimeWindow(
          wa.messageOccurredAt,
          capture.conversionOccurredAt,
          windowBeforeSec,
          windowAfterSec,
        ).inWindow;
      })
      .map((wa) => {
        const { deltaSeconds } = isWithinConversionTimeWindow(
          wa.messageOccurredAt,
          capture.conversionOccurredAt,
          windowBeforeSec,
          windowAfterSec,
        );
        const nameSimilarity = computeLeadNameSimilarity(wa.pushName, capture.leadName);
        const confidence = computeCandidateConfidence(deltaSeconds, nameSimilarity);
        return { wa, deltaSeconds, nameSimilarity, confidence };
      })
      .sort(
        (a, b) =>
          b.nameSimilarity - a.nameSimilarity ||
          Math.abs(a.deltaSeconds) - Math.abs(b.deltaSeconds),
      );

    const rdToWaDecision = decideAttributionMatchAction(
      eligibleWa.length,
      settings.attributionAutoMerge,
    );
    if (rdToWaDecision.action === "no_match") {
      return {
        result: { matched: false, skipDealCreation: false, skipScheduledTemplate: false },
      };
    }

    const auditId = `mktaud-${crypto.randomUUID()}`;

    // ── 1 candidato único e auto-merge ativo ─────────────────────────────────
    if (rdToWaDecision.action === "auto_merge") {
      const winner = eligibleWa[rdToWaDecision.winnerIndex];
      const waCap = winner.wa;

      const [waContact] = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, waCap.contactId)))
        .for("update")
        .limit(1);

      if (!waContact) {
        return {
          result: { matched: false, skipDealCreation: false, skipScheduledTemplate: false },
        };
      }

      const beforeContact = {
        id: waContact.id,
        name: waContact.name,
        phone: waContact.phone,
        email: waContact.email,
        firstSource: waContact.firstSource,
        firstCampaign: waContact.firstCampaign,
      };

      // Anexa Phone A (RD) como secundário em contact_phones mantendo Phone B (WhatsApp) como principal
      const rdPhoneCanonical = normalizeCanonicalPhone(
        input.rdContactData?.phone || capture.phone || "",
      );
      if (rdPhoneCanonical) {
        await resolveOrEnsureContactPhoneRow(tx, tenantId, waContact.id, {
          phone: rdPhoneCanonical,
          label: "RD Marketing",
        }).catch(() => {});
      }

      // Mescla e-mail (sem sobrescrever eventual e-mail existente) + customFields + nome real sobre pushName ruidoso
      const existingCf = parseJsonObject(waContact.customFields);
      const mergedCfBase: Record<string, unknown> = { ...existingCf };
      for (const [k, v] of Object.entries(input.rdContactData?.customFields || {})) {
        if (
          (mergedCfBase[k] === undefined || mergedCfBase[k] === null || mergedCfBase[k] === "") &&
          v !== undefined &&
          v !== null &&
          v !== ""
        ) {
          mergedCfBase[k] = v;
        }
      }
      const rdEmail = cleanStr(input.rdContactData?.email || capture.email)?.toLowerCase() || null;
      const mergedEmails = mergeContactEmails(waContact.email, mergedCfBase, rdEmail);

      const rdLeadName = cleanStr(input.rdContactData?.name || capture.leadName);
      const nextName =
        rdLeadName &&
        isNoisyWhatsappPushName(waContact.name, waContact.phone) &&
        !isNoisyWhatsappPushName(rdLeadName)
          ? rdLeadName
          : waContact.name;

      const fullAttr: FullAttributionPayload = {
        entryChannel: "rd_webhook",
        source: rdPayloadAttribution.source || capture.source,
        campaign: rdPayloadAttribution.campaign || capture.campaign || capture.flowName,
        utmSource: rdPayloadAttribution.utmSource || capture.utmSource,
        utmMedium: rdPayloadAttribution.utmMedium || capture.utmMedium,
        utmCampaign: rdPayloadAttribution.utmCampaign || capture.utmCampaign,
        utmContent: rdPayloadAttribution.utmContent || capture.utmContent,
        utmTerm: rdPayloadAttribution.utmTerm || capture.utmTerm,
        clickId: rdPayloadAttribution.clickId || capture.clickId,
        landingPage: rdPayloadAttribution.landingPage || capture.landingPage,
      };

      await tx
        .update(contacts)
        .set({
          name: nextName,
          email: mergedEmails.primaryEmail,
          customFields: mergedEmails.customFields,
          entryChannel: "rd_webhook",
          firstSource: cleanStr(fullAttr.source) || waContact.firstSource || null,
          firstCampaign: cleanStr(fullAttr.campaign) || waContact.firstCampaign || null,
          utmSource: cleanStr(fullAttr.utmSource) || waContact.utmSource || null,
          utmMedium: cleanStr(fullAttr.utmMedium) || waContact.utmMedium || null,
          utmCampaign: cleanStr(fullAttr.utmCampaign) || waContact.utmCampaign || null,
          utmContent: cleanStr(fullAttr.utmContent) || waContact.utmContent || null,
          utmTerm: cleanStr(fullAttr.utmTerm) || waContact.utmTerm || null,
          clickId: cleanStr(fullAttr.clickId) || waContact.clickId || null,
          landingPage: cleanStr(fullAttr.landingPage) || waContact.landingPage || null,
          updatedAt: now,
        })
        .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, waContact.id)));

      // Cancela eventuais templates agendados pendentes nesse contato
      try {
        const cancelled = await tx
          .update(rdMarketingScheduledTemplates)
          .set({
            status: "cancelled",
            cancelReason: "rd_to_wa_auto_dedup",
            processedAt: now,
            leaseToken: null,
            leaseUntil: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(rdMarketingScheduledTemplates.tenantId, tenantId),
              eq(rdMarketingScheduledTemplates.contactId, waContact.id),
              eq(rdMarketingScheduledTemplates.status, "pending"),
            ),
          )
          .returning();
        for (const row of cancelled) {
          await tx.insert(rdMarketingLogs).values({
            id: crypto.randomUUID(),
            tenantId,
            flowId: row.flowId,
            status: "cancelled",
            dealId: row.dealId,
            message:
              "Template agendado cancelado: conversão RD atrasada unificada à conversa WhatsApp ativa.",
            createdAt: now,
          });
        }
      } catch (schedErr: unknown) {
        const code =
          schedErr && typeof schedErr === "object" && "code" in schedErr
            ? (schedErr as { code?: unknown }).code
            : undefined;
        if (code !== "42P01") throw schedErr;
      }

      // Localiza deal aberto já existente na conversa WhatsApp (ex.: criado pelo Fagner no FUNIL CWR)
      const linkedOpenDeals = await tx
        .select({ deal: crmDeals })
        .from(crmConversationDeals)
        .innerJoin(
          crmDeals,
          and(eq(crmDeals.id, crmConversationDeals.dealId), eq(crmDeals.tenantId, tenantId)),
        )
        .where(
          and(
            eq(crmConversationDeals.tenantId, tenantId),
            eq(crmConversationDeals.conversationId, waCap.conversationId),
            eq(crmConversationDeals.isActive, true),
            eq(crmDeals.status, "open"),
          ),
        )
        .orderBy(desc(crmDeals.updatedAt), desc(crmDeals.createdAt))
        .limit(5);

      const existingDeal =
        (input.pipelineId
          ? linkedOpenDeals.find(
              (r: { deal: typeof crmDeals.$inferSelect }) => r.deal.pipelineId === input.pipelineId,
            )?.deal
          : null) ||
        linkedOpenDeals[0]?.deal ||
        null;

      let enrichedDealId: string | null = null;
      let beforeDeal: Record<string, unknown> | null = null;
      let afterDeal: Record<string, unknown> | null = null;

      if (existingDeal) {
        const appliedDeal = await applyAttributionToContactAndDealInTx(tx, tenantId, {
          contactId: waContact.id,
          conversationId: waCap.conversationId,
          dealId: existingDeal.id,
          attribution: fullAttr,
          preserveExistingRealSource: false,
          origin: "rd_to_wa_auto_dedup",
          actorName: "Auditoria MKT (RD Atrasado × WhatsApp)",
          noteText: `Webhook RD Marketing atrasado (${capture.flowName || capture.flowId}, Phone A ${rdPhoneCanonical || "—"}) vinculado ao card WhatsApp ativo (DDD ${rdDdd}, Δ=${winner.deltaSeconds}s). Duplicação evitada e UTMs aplicadas.`,
        });
        enrichedDealId = existingDeal.id;
        beforeDeal = appliedDeal.beforeDeal;
        afterDeal = appliedDeal.afterDeal;
      }

      const delayMatchSignals: Record<string, unknown> = {
        reason: "rd_delayed_auto_merged",
        waDdd: rdDdd,
        rdFlowId: capture.flowId,
        rdFlowName: capture.flowName,
        deltaSeconds: winner.deltaSeconds,
        nameSimilarity: winner.nameSimilarity,
        conversionTimestampSource: capture.conversionTimestampSource,
        webhookDelaySeconds: Math.round(
          (capture.webhookReceivedAt.getTime() - capture.conversionOccurredAt.getTime()) / 1000,
        ),
        skipDealCreation: Boolean(enrichedDealId),
      };

      const delayCandidates = [
        {
          waCaptureId: waCap.id,
          conversationId: waCap.conversationId,
          contactId: waCap.contactId,
          phone: waCap.phone,
          pushName: waCap.pushName,
          messageOccurredAt: waCap.messageOccurredAt.toISOString(),
          deltaSeconds: winner.deltaSeconds,
          nameSimilarity: winner.nameSimilarity,
          confidence: winner.confidence,
        },
      ];

      const delayAfterSnapshot = {
        contact: {
          id: waContact.id,
          name: nextName,
          phone: waContact.phone,
          addedSecondaryPhone: rdPhoneCanonical,
          email: mergedEmails.primaryEmail,
        },
        deal: afterDeal,
      };

      // Se havia auditoria anterior pendente/phrase_only para essa waCapture, atualiza-a in-place
      // para evitar duplicar linhas no histórico e remover reason obsoleto ("phrase_only_no_rd_match_yet").
      let effectiveAuditId = auditId;
      let updatedPriorAudit = false;

      if (waCap.matchedAuditId) {
        const updatedRows = await tx
          .update(marketingAttributionAudits)
          .set({
            status: "auto_merged",
            direction: "rd_to_wa",
            confidenceScore: winner.confidence,
            matchSignals: delayMatchSignals,
            candidateCaptures: delayCandidates,
            rdCaptureId: capture.id,
            winnerContactId: waContact.id,
            winnerDealId: enrichedDealId,
            beforeSnapshot: { contact: beforeContact, deal: beforeDeal },
            afterSnapshot: delayAfterSnapshot,
            appliedAttribution: fullAttr as Record<string, unknown>,
            reviewNote: "Atualizado automaticamente quando o webhook RD atrasado chegou.",
            updatedAt: now,
          })
          .where(
            and(
              eq(marketingAttributionAudits.tenantId, tenantId),
              eq(marketingAttributionAudits.id, waCap.matchedAuditId),
              inArray(marketingAttributionAudits.status, ["phrase_only_applied", "pending_review"]),
            ),
          )
          .returning({ id: marketingAttributionAudits.id });

        if (updatedRows.length > 0) {
          effectiveAuditId = updatedRows[0].id;
          updatedPriorAudit = true;
        }
      }

      if (!updatedPriorAudit) {
        await tx.insert(marketingAttributionAudits).values({
          id: effectiveAuditId,
          tenantId,
          status: "auto_merged",
          direction: "rd_to_wa",
          confidenceScore: winner.confidence,
          matchSignals: delayMatchSignals,
          candidateCaptures: delayCandidates,
          ruleId: waCap.matchedRuleId,
          waCaptureId: waCap.id,
          rdCaptureId: capture.id,
          conversationId: waCap.conversationId,
          winnerContactId: waContact.id,
          loserContactId: null,
          winnerDealId: enrichedDealId,
          loserDealId: null,
          beforeSnapshot: { contact: beforeContact, deal: beforeDeal },
          afterSnapshot: delayAfterSnapshot,
          appliedAttribution: fullAttr as Record<string, unknown>,
          createdAt: now,
          updatedAt: now,
        });
      }

      await tx
        .update(rdMarketingConversionCaptures)
        .set({
          contactId: waContact.id,
          dealId: enrichedDealId,
          matchStatus: "auto_merged",
          matchedConversationId: waCap.conversationId,
          matchedAuditId: effectiveAuditId,
        })
        .where(
          and(
            eq(rdMarketingConversionCaptures.tenantId, tenantId),
            eq(rdMarketingConversionCaptures.id, capture.id),
          ),
        );

      await tx
        .update(waInboundPhraseCaptures)
        .set({
          matchStatus: "auto_merged",
          matchedCaptureId: capture.id,
          matchedAuditId: effectiveAuditId,
        })
        .where(
          and(
            eq(waInboundPhraseCaptures.tenantId, tenantId),
            eq(waInboundPhraseCaptures.id, waCap.id),
          ),
        );

      return {
        result: {
          matched: true,
          contactId: waContact.id,
          dealId: enrichedDealId,
          conversationId: waCap.conversationId,
          auditId: effectiveAuditId,
          skipDealCreation: Boolean(enrichedDealId),
          skipScheduledTemplate: true,
        },
        webhookPayload: {
          auditId: effectiveAuditId,
          status: "auto_merged",
          direction: "rd_to_wa",
          confidenceScore: winner.confidence,
          ruleId: waCap.matchedRuleId,
          conversationId: waCap.conversationId,
          winnerContactId: waContact.id,
          winnerDealId: enrichedDealId,
          source: fullAttr.source,
          campaign: fullAttr.campaign,
          utms: fullAttr,
          appliedAttribution: fullAttr as Record<string, unknown>,
        },
      };
    }

    // ── Colisão (2+ conversas WA na janela) ou auto-merge desativado ─────────
    const candidateSummaries = eligibleWa.map((item) => ({
      waCaptureId: item.wa.id,
      conversationId: item.wa.conversationId,
      contactId: item.wa.contactId,
      phone: item.wa.phone,
      pushName: item.wa.pushName,
      messageOccurredAt: item.wa.messageOccurredAt.toISOString(),
      deltaSeconds: item.deltaSeconds,
      nameSimilarity: item.nameSimilarity,
      confidence: item.confidence,
    }));

    await tx
      .update(rdMarketingConversionCaptures)
      .set({ matchStatus: "ambiguous", matchedAuditId: auditId })
      .where(
        and(
          eq(rdMarketingConversionCaptures.tenantId, tenantId),
          eq(rdMarketingConversionCaptures.id, capture.id),
        ),
      );

    await tx.insert(marketingAttributionAudits).values({
      id: auditId,
      tenantId,
      status: "pending_review",
      direction: "rd_to_wa",
      confidenceScore: eligibleWa[0]?.confidence ?? null,
      matchSignals: {
        reason: eligibleWa.length >= 2 ? "multiple_wa_candidates_in_window" : "auto_merge_disabled",
        waDdd: rdDdd,
        rdFlowId: capture.flowId,
        rdFlowName: capture.flowName,
        candidateCount: eligibleWa.length,
      },
      candidateCaptures: candidateSummaries,
      ruleId: eligibleWa[0]?.wa.matchedRuleId ?? null,
      waCaptureId: eligibleWa.length === 1 ? eligibleWa[0].wa.id : null,
      rdCaptureId: capture.id,
      conversationId: eligibleWa.length === 1 ? eligibleWa[0].wa.conversationId : null,
      winnerContactId: eligibleWa.length === 1 ? eligibleWa[0].wa.contactId : null,
      loserContactId: capture.contactId,
      winnerDealId: null,
      loserDealId: capture.dealId,
      beforeSnapshot: null,
      afterSnapshot: null,
      appliedAttribution: null,
      createdAt: now,
      updatedAt: now,
    });

    return {
      result: {
        matched: false,
        pendingReviewAuditId: auditId,
        skipDealCreation: false,
        skipScheduledTemplate: false,
      },
    };
  };

  const out = input.externalTx
    ? await run(input.externalTx)
    : await db.transaction((tx) => run(tx));

  if (out.webhookPayload) {
    if (input.externalTx) {
      return {
        ...out.result,
        postCommitWebhook: out.webhookPayload,
      };
    }
    void dispatchMarketingAttributionWebhook(tenantId, out.webhookPayload).catch(() => {});
  }

  return out.result;
}

/**
 * Resolução manual de um item da fila de revisão (`pending_review`) no painel Auditoria MKT.
 */
/**
 * Reconcilia auditorias WhatsApp recentes (`pending_review` / `phrase_only_applied`)
 * quando o webhook do RD Marketing chega segundos/minutos depois para o MESMO contato
 * (casado por telefone exato em `receiveLeads`), eliminando falsos pendentes como
 * `ambiguous_rule_no_rd_match_yet`.
 */
export async function reconcileExactContactDelayedRdCapture(
  params: {
    tenantId: string;
    contactId: string;
    dealId: string | null;
    capture: RdMarketingConversionCapture;
    attribution: FullAttributionPayload;
    lookbackMinutes?: number;
  },
  executor: AttributionDbExecutor = db,
): Promise<{ reconciledAuditId: string | null; reconciledWaCaptureId: string | null }> {
  const { tenantId, contactId, dealId, capture, attribution } = params;
  const lookbackMin = Math.max(5, Number(params.lookbackMinutes ?? 60));
  const now = new Date();
  const since = new Date(now.getTime() - lookbackMin * 60_000);

  const recentWaCaptures = await executor
    .select()
    .from(waInboundPhraseCaptures)
    .where(
      and(
        eq(waInboundPhraseCaptures.tenantId, tenantId),
        eq(waInboundPhraseCaptures.contactId, contactId),
        inArray(waInboundPhraseCaptures.matchStatus, ["unmatched", "phrase_only", "ambiguous"]),
        gte(waInboundPhraseCaptures.createdAt, since),
      ),
    )
    .orderBy(desc(waInboundPhraseCaptures.messageOccurredAt))
    .limit(10);

  if (recentWaCaptures.length === 0) {
    return { reconciledAuditId: null, reconciledWaCaptureId: null };
  }

  // Prioriza captura cuja regra já inclui o flowId do RD; caso contrário pega a mais recente do mesmo contato
  const matchedWa =
    recentWaCaptures.find((wa) => {
      const flowIds = Array.isArray(wa.candidateFlowIds) ? wa.candidateFlowIds : [];
      return flowIds.includes(capture.flowId);
    }) || recentWaCaptures[0];

  if (!matchedWa) {
    return { reconciledAuditId: null, reconciledWaCaptureId: null };
  }

  const deltaSeconds = Math.round(
    (matchedWa.messageOccurredAt.getTime() - capture.conversionOccurredAt.getTime()) / 1000,
  );
  const webhookDelaySeconds = Math.round(
    (capture.webhookReceivedAt.getTime() - capture.conversionOccurredAt.getTime()) / 1000,
  );
  const nameSimilarity = computeLeadNameSimilarity(matchedWa.pushName, capture.leadName);

  const reconciledSignals: Record<string, unknown> = {
    reason: "exact_phone_rd_confirmed",
    waDdd: matchedWa.ddd || capture.ddd || null,
    rdFlowId: capture.flowId,
    rdFlowName: capture.flowName,
    deltaSeconds,
    nameSimilarity,
    conversionTimestampSource: capture.conversionTimestampSource,
    webhookDelaySeconds,
    exactPhoneMatch: true,
  };

  let reconciledAuditId: string | null = null;

  if (matchedWa.matchedAuditId) {
    const updated = await executor
      .update(marketingAttributionAudits)
      .set({
        status: "auto_merged",
        confidenceScore: 1,
        matchSignals: reconciledSignals,
        rdCaptureId: capture.id,
        winnerContactId: contactId,
        winnerDealId: dealId,
        appliedAttribution: attribution as Record<string, unknown>,
        reviewNote:
          "Confirmado automaticamente: webhook do RD Marketing chegou com o mesmo telefone exato.",
        updatedAt: now,
      })
      .where(
        and(
          eq(marketingAttributionAudits.tenantId, tenantId),
          eq(marketingAttributionAudits.id, matchedWa.matchedAuditId),
          inArray(marketingAttributionAudits.status, ["pending_review", "phrase_only_applied"]),
        ),
      )
      .returning({ id: marketingAttributionAudits.id });

    if (updated.length > 0) {
      reconciledAuditId = updated[0].id;
    }
  }

  if (!reconciledAuditId) {
    const [priorAudit] = await executor
      .select({ id: marketingAttributionAudits.id })
      .from(marketingAttributionAudits)
      .where(
        and(
          eq(marketingAttributionAudits.tenantId, tenantId),
          eq(marketingAttributionAudits.winnerContactId, contactId),
          inArray(marketingAttributionAudits.status, ["pending_review", "phrase_only_applied"]),
          gte(marketingAttributionAudits.createdAt, since),
        ),
      )
      .orderBy(desc(marketingAttributionAudits.createdAt))
      .limit(1);

    if (priorAudit) {
      await executor
        .update(marketingAttributionAudits)
        .set({
          status: "auto_merged",
          confidenceScore: 1,
          matchSignals: reconciledSignals,
          rdCaptureId: capture.id,
          winnerDealId: dealId,
          appliedAttribution: attribution as Record<string, unknown>,
          reviewNote:
            "Confirmado automaticamente: webhook do RD Marketing chegou com o mesmo telefone exato.",
          updatedAt: now,
        })
        .where(
          and(
            eq(marketingAttributionAudits.tenantId, tenantId),
            eq(marketingAttributionAudits.id, priorAudit.id),
          ),
        );
      reconciledAuditId = priorAudit.id;
    }
  }

  await executor
    .update(waInboundPhraseCaptures)
    .set({
      matchStatus: "auto_merged",
      matchedCaptureId: capture.id,
      ...(reconciledAuditId ? { matchedAuditId: reconciledAuditId } : {}),
    })
    .where(
      and(
        eq(waInboundPhraseCaptures.tenantId, tenantId),
        eq(waInboundPhraseCaptures.id, matchedWa.id),
      ),
    );

  await executor
    .update(rdMarketingConversionCaptures)
    .set({
      matchStatus: "auto_merged",
      matchedConversationId: matchedWa.conversationId,
      ...(reconciledAuditId ? { matchedAuditId: reconciledAuditId } : {}),
    })
    .where(
      and(
        eq(rdMarketingConversionCaptures.tenantId, tenantId),
        eq(rdMarketingConversionCaptures.id, capture.id),
      ),
    );

  return { reconciledAuditId, reconciledWaCaptureId: matchedWa.id };
}

export async function resolveAttributionAudit(
  tenantId: string,
  auditId: string,
  action: "approve" | "reject" | "apply_phrase_only",
  operatorId: string,
  opts?: {
    selectedRdCaptureId?: string;
    selectedWaCaptureId?: string;
    selectedWinnerDealId?: string;
    selectedCampaign?: string;
    note?: string;
    operatorName?: string;
  },
): Promise<MarketingAttributionAudit> {
  const cleanTenant = tenantId.trim();
  const cleanAuditId = auditId.trim();
  const actorName = opts?.operatorName?.trim() || `Operador (${operatorId})`;

  const txOut = await db.transaction(async (tx) => {
    const [audit] = await tx
      .select()
      .from(marketingAttributionAudits)
      .where(
        and(
          eq(marketingAttributionAudits.tenantId, cleanTenant),
          eq(marketingAttributionAudits.id, cleanAuditId),
        ),
      )
      .for("update")
      .limit(1);

    if (!audit) {
      throw new Error(`Auditoria de atribuição '${cleanAuditId}' não encontrada.`);
    }

    const now = new Date();

    if (action === "reject") {
      const [rejected] = await tx
        .update(marketingAttributionAudits)
        .set({
          status: "rejected",
          reviewedBy: operatorId,
          reviewedAt: now,
          reviewNote: opts?.note?.trim() || null,
          updatedAt: now,
        })
        .where(
          and(
            eq(marketingAttributionAudits.tenantId, cleanTenant),
            eq(marketingAttributionAudits.id, cleanAuditId),
          ),
        )
        .returning();

      if (audit.waCaptureId) {
        await tx
          .update(waInboundPhraseCaptures)
          .set({ matchStatus: "unmatched" })
          .where(
            and(
              eq(waInboundPhraseCaptures.tenantId, cleanTenant),
              eq(waInboundPhraseCaptures.id, audit.waCaptureId),
              eq(waInboundPhraseCaptures.matchStatus, "ambiguous"),
            ),
          );
      }
      return { updatedAudit: rejected, emitAttributionWebhook: false, emitContactMerged: null };
    }

    if (action === "apply_phrase_only") {
      const [rule] = audit.ruleId
        ? await tx
            .select()
            .from(marketingPhraseDeparaRules)
            .where(
              and(
                eq(marketingPhraseDeparaRules.tenantId, cleanTenant),
                eq(marketingPhraseDeparaRules.id, audit.ruleId),
              ),
            )
            .limit(1)
        : [];

      if (!rule) {
        throw new Error("Regra De-Para associada à auditoria não encontrada.");
      }

      const targetContactId = audit.winnerContactId;
      if (!targetContactId) {
        throw new Error("Contato da conversa não encontrado na auditoria.");
      }

      const chosenCampaign = cleanStr(opts?.selectedCampaign) || rule.primaryCampaign;

      const appliedAttr: FullAttributionPayload =
        rule.ruleType === "fixed_source"
          ? {
              source: canonicalizeDeparaFixedSource(rule.fixedSource) || rule.fixedSource,
              campaign: chosenCampaign,
            }
          : { campaign: chosenCampaign };

      const applied = await applyAttributionToContactAndDealInTx(tx, cleanTenant, {
        contactId: targetContactId,
        conversationId: audit.conversationId,
        dealId: opts?.selectedWinnerDealId || audit.winnerDealId,
        attribution: appliedAttr,
        preserveExistingRealSource: rule.ruleType !== "fixed_source",
        origin: "auditoria_mkt_manual_phrase_only",
        actorName,
      });

      if (audit.waCaptureId) {
        await tx
          .update(waInboundPhraseCaptures)
          .set({ matchStatus: "phrase_only", matchedAuditId: cleanAuditId })
          .where(
            and(
              eq(waInboundPhraseCaptures.tenantId, cleanTenant),
              eq(waInboundPhraseCaptures.id, audit.waCaptureId),
            ),
          );
      }

      const [updated] = await tx
        .update(marketingAttributionAudits)
        .set({
          status: "phrase_only_applied",
          winnerDealId: applied.dealId,
          beforeSnapshot: { contact: applied.beforeContact, deal: applied.beforeDeal },
          afterSnapshot: { contact: applied.afterContact, deal: applied.afterDeal },
          appliedAttribution: appliedAttr as Record<string, unknown>,
          reviewedBy: operatorId,
          reviewedAt: now,
          reviewNote: opts?.note?.trim() || null,
          updatedAt: now,
        })
        .where(
          and(
            eq(marketingAttributionAudits.tenantId, cleanTenant),
            eq(marketingAttributionAudits.id, cleanAuditId),
          ),
        )
        .returning();

      return { updatedAudit: updated, emitAttributionWebhook: true, emitContactMerged: null };
    }

    // action === "approve"
    const rdCaptureId =
      opts?.selectedRdCaptureId?.trim() ||
      audit.rdCaptureId ||
      (Array.isArray(audit.candidateCaptures)
        ? String(audit.candidateCaptures[0]?.rdCaptureId || "")
        : "") ||
      null;

    const waCaptureId =
      opts?.selectedWaCaptureId?.trim() ||
      audit.waCaptureId ||
      (Array.isArray(audit.candidateCaptures)
        ? String(audit.candidateCaptures[0]?.waCaptureId || "")
        : "") ||
      null;

    const [rdCap] = rdCaptureId
      ? await tx
          .select()
          .from(rdMarketingConversionCaptures)
          .where(
            and(
              eq(rdMarketingConversionCaptures.tenantId, cleanTenant),
              eq(rdMarketingConversionCaptures.id, rdCaptureId),
            ),
          )
          .limit(1)
      : [];

    if (
      !rdCap &&
      (!audit.appliedAttribution || Object.keys(audit.appliedAttribution).length === 0)
    ) {
      throw new Error(
        "Nenhuma conversão do RD Marketing foi selecionada para unificação. Escolha um lead RD na lista ou aplique uma das campanhas da frase.",
      );
    }

    const [waCap] = waCaptureId
      ? await tx
          .select()
          .from(waInboundPhraseCaptures)
          .where(
            and(
              eq(waInboundPhraseCaptures.tenantId, cleanTenant),
              eq(waInboundPhraseCaptures.id, waCaptureId),
            ),
          )
          .limit(1)
      : [];

    const winnerContactId = waCap?.contactId || audit.winnerContactId;
    const conversationId = waCap?.conversationId || audit.conversationId;
    if (!winnerContactId) {
      throw new Error("Contato vencedor (WhatsApp) não identificado para aprovação.");
    }

    let loserContactId: string | null = rdCap?.contactId || audit.loserContactId || null;
    let emitContactMerged: Parameters<typeof dispatchContactMergedWebhook>[1] | null = null;

    if (loserContactId && loserContactId !== winnerContactId) {
      const [existsLoser] = await tx
        .select({ id: contacts.id, name: contacts.name, phone: contacts.phone })
        .from(contacts)
        .where(and(eq(contacts.tenantId, cleanTenant), eq(contacts.id, loserContactId)))
        .limit(1);

      if (existsLoser) {
        const mergeRes = await mergeContactsInTenant(
          cleanTenant,
          {
            sourceContactId: loserContactId,
            targetContactId: winnerContactId,
            fieldStrategy: "rd_wa_dedup",
            auditSource: "auditoria_mkt_manual",
            operatorId,
            actorName,
            reason: opts?.note?.trim() || `Aprovação manual na Auditoria MKT (${cleanAuditId})`,
          },
          tx,
        );
        emitContactMerged = {
          targetContactId: winnerContactId,
          mergedSourceContactId: loserContactId,
          targetContactName: mergeRes.contact.name,
          mergedSourceContactName: existsLoser.name,
          targetPhone: mergeRes.contact.phone,
          mergedSourcePhone: existsLoser.phone,
          fieldStrategy: "rd_wa_dedup",
          auditSource: "auditoria_mkt_manual",
          summary: mergeRes.summary as Record<string, unknown>,
        };
      } else {
        loserContactId = null;
      }
    } else {
      loserContactId = null;
    }

    const appliedAttr: FullAttributionPayload = rdCap
      ? {
          entryChannel: "rd_webhook",
          source: rdCap.source,
          campaign: rdCap.campaign || rdCap.flowName,
          utmSource: rdCap.utmSource,
          utmMedium: rdCap.utmMedium,
          utmCampaign: rdCap.utmCampaign,
          utmContent: rdCap.utmContent,
          utmTerm: rdCap.utmTerm,
          clickId: rdCap.clickId,
          landingPage: rdCap.landingPage,
        }
      : (audit.appliedAttribution as FullAttributionPayload | null) || {};

    // Conciliação de deals (unifica se existirem 2 deals distintos)
    const dealA = opts?.selectedWinnerDealId?.trim() || audit.winnerDealId || null;
    const dealB = rdCap?.dealId || audit.loserDealId || null;

    let winnerDealId = dealA || dealB || null;
    let loserDealId: string | null = null;

    if (dealA && dealB && dealA !== dealB) {
      const mergedDeals = await mergeDealsInTenant(
        cleanTenant,
        {
          winnerDealId: dealA,
          loserDealId: dealB,
          preferredAttribution: appliedAttr,
          actorOperatorId: operatorId,
          actorName,
          origin: "auditoria_mkt_manual",
          reason: opts?.note?.trim() || `Unificação aprovada na Auditoria MKT (${cleanAuditId})`,
        },
        tx,
      );
      winnerDealId = mergedDeals.winnerDeal.id;
      loserDealId = mergedDeals.loserDeal.id;
    }

    const applied = await applyAttributionToContactAndDealInTx(tx, cleanTenant, {
      contactId: winnerContactId,
      conversationId,
      dealId: winnerDealId,
      attribution: appliedAttr,
      preserveExistingRealSource: false,
      origin: "auditoria_mkt_manual",
      actorName,
    });

    if (rdCap) {
      await tx
        .update(rdMarketingConversionCaptures)
        .set({
          matchStatus: "manual_merged",
          matchedConversationId: conversationId,
          matchedAuditId: cleanAuditId,
        })
        .where(
          and(
            eq(rdMarketingConversionCaptures.tenantId, cleanTenant),
            eq(rdMarketingConversionCaptures.id, rdCap.id),
          ),
        );
    }

    if (waCap) {
      await tx
        .update(waInboundPhraseCaptures)
        .set({
          matchStatus: "manual_merged",
          matchedCaptureId: rdCap?.id ?? null,
          matchedAuditId: cleanAuditId,
        })
        .where(
          and(
            eq(waInboundPhraseCaptures.tenantId, cleanTenant),
            eq(waInboundPhraseCaptures.id, waCap.id),
          ),
        );
    }

    const [approved] = await tx
      .update(marketingAttributionAudits)
      .set({
        status: "approved",
        rdCaptureId: rdCap?.id ?? audit.rdCaptureId,
        waCaptureId: waCap?.id ?? audit.waCaptureId,
        winnerContactId,
        loserContactId,
        winnerDealId: applied.dealId || winnerDealId,
        loserDealId,
        afterSnapshot: { contact: applied.afterContact, deal: applied.afterDeal },
        appliedAttribution: appliedAttr as Record<string, unknown>,
        reviewedBy: operatorId,
        reviewedAt: now,
        reviewNote: opts?.note?.trim() || null,
        updatedAt: now,
      })
      .where(
        and(
          eq(marketingAttributionAudits.tenantId, cleanTenant),
          eq(marketingAttributionAudits.id, cleanAuditId),
        ),
      )
      .returning();

    return { updatedAudit: approved, emitAttributionWebhook: true, emitContactMerged };
  });

  if (txOut.emitContactMerged) {
    void dispatchContactMergedWebhook(cleanTenant, txOut.emitContactMerged).catch(() => {});
  }
  if (txOut.emitAttributionWebhook) {
    const a = txOut.updatedAudit;
    const attr = (a.appliedAttribution || {}) as FullAttributionPayload;
    void dispatchMarketingAttributionWebhook(cleanTenant, {
      auditId: a.id,
      status: a.status,
      direction: a.direction,
      confidenceScore: a.confidenceScore,
      ruleId: a.ruleId,
      conversationId: a.conversationId,
      winnerContactId: a.winnerContactId,
      loserContactId: a.loserContactId,
      winnerDealId: a.winnerDealId,
      loserDealId: a.loserDealId,
      source: attr.source,
      campaign: attr.campaign,
      utms: attr,
      appliedAttribution: a.appliedAttribution,
      reviewedBy: operatorId,
    }).catch(() => {});
  }

  return txOut.updatedAudit;
}

/**
 * Avaliador histórico READ-ONLY consumido pelo `backfill-engine.ts` (Dry-Run & Apply).
 * Inspeciona as primeiras mensagens da conversa do card contra as regras De-Para e busca
 * capturas/eventos RD históricos no mesmo fluxo + DDD + janela de conversão.
 * SEMPRE define `requiresApproval: true` quando um merge de contato ou deal é proposto.
 */
export async function evaluateHistoricalDealAttribution(
  tenantId: string,
  dealId: string,
  rules: MarketingPhraseDeparaRule[],
  settings: MarketingAuditSettings,
): Promise<HistoricalDealAttributionEvaluation> {
  const [deal] = await db
    .select()
    .from(crmDeals)
    .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, dealId)))
    .limit(1);

  if (!deal) {
    return {
      status: "skipped",
      method: "none",
      confidence: 0,
      requiresApproval: false,
      beforeData: {},
      proposedData: null,
      rationale: "Negociação não encontrada.",
    };
  }

  const beforeData: Record<string, unknown> = {
    dealId: deal.id,
    title: deal.title,
    source: deal.source,
    campaign: deal.campaign,
    entryChannel: deal.entryChannel,
    utmSource: deal.utmSource,
    utmMedium: deal.utmMedium,
    utmCampaign: deal.utmCampaign,
  };

  // Carrega conversas vinculadas (ativas ou históricas) + contato principal
  const [convLinks, contactLinks] = await Promise.all([
    db
      .select({
        conversationId: crmConversationDeals.conversationId,
        contactId: conversations.contactId,
      })
      .from(crmConversationDeals)
      .innerJoin(
        conversations,
        and(
          eq(conversations.id, crmConversationDeals.conversationId),
          eq(conversations.tenantId, tenantId),
        ),
      )
      .where(
        and(eq(crmConversationDeals.tenantId, tenantId), eq(crmConversationDeals.dealId, dealId)),
      )
      .orderBy(desc(crmConversationDeals.isActive), asc(crmConversationDeals.createdAt))
      .limit(5),
    db
      .select({ contact: contacts })
      .from(crmDealContacts)
      .innerJoin(
        contacts,
        and(eq(contacts.id, crmDealContacts.contactId), eq(contacts.tenantId, tenantId)),
      )
      .where(and(eq(crmDealContacts.tenantId, tenantId), eq(crmDealContacts.dealId, dealId)))
      .orderBy(desc(crmDealContacts.isPrimary), asc(crmDealContacts.createdAt))
      .limit(3),
  ]);

  const primaryContact = contactLinks[0]?.contact ?? null;
  const convIds = Array.from(new Set(convLinks.map((c) => c.conversationId)));

  // Fallback: busca conversa oficial do contato se o card não tiver vínculo explícito em crm_conversation_deals
  if (convIds.length === 0 && primaryContact) {
    const contactConvs = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(eq(conversations.tenantId, tenantId), eq(conversations.contactId, primaryContact.id)),
      )
      .orderBy(desc(conversations.lastMessageTime))
      .limit(3);
    for (const c of contactConvs) convIds.push(c.id);
  }

  if (convIds.length === 0) {
    return {
      status: "skipped",
      method: "none",
      confidence: 0,
      requiresApproval: false,
      beforeData,
      proposedData: null,
      rationale: "Nenhuma conversa vinculada à negociação para leitura de frase inicial.",
    };
  }

  const clientMsgs = await db
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      content: messages.content,
      sentAt: messages.sentAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, tenantId),
        inArray(messages.conversationId, convIds),
        eq(messages.senderType, "client"),
        eq(messages.isInternalNote, false),
      ),
    )
    .orderBy(asc(messages.sentAt))
    .limit(15);

  let matchedMsg: (typeof clientMsgs)[number] | null = null;
  let matchedResult: ReturnType<typeof matchPhraseAgainstDeparaRules> = null;
  for (const msg of clientMsgs) {
    const m = matchPhraseAgainstDeparaRules(msg.content, rules);
    if (m) {
      matchedMsg = msg;
      matchedResult = m;
      break;
    }
  }

  if (!matchedMsg || !matchedResult) {
    return {
      status: "skipped",
      method: "none",
      confidence: 0,
      requiresApproval: false,
      conversationId: convIds[0],
      beforeData,
      proposedData: null,
      rationale: "Nenhuma frase configurada no De-Para encontrada nas mensagens do cliente.",
    };
  }

  const rule = matchedResult.rule;
  const conversationId = matchedMsg.conversationId;

  // 1. Regra de Fonte Fixa
  if (rule.ruleType === "fixed_source") {
    const fixedSource =
      canonicalizeDeparaFixedSource(rule.fixedSource) || cleanStr(rule.fixedSource);
    const alreadyHasCampaign = Boolean(cleanStr(deal.campaign));
    const alreadyHasRealSource = isRealMarketingSource(deal.source);

    if (alreadyHasCampaign && alreadyHasRealSource) {
      return {
        status: "skipped",
        method: "none",
        confidence: 1,
        requiresApproval: false,
        conversationId,
        beforeData,
        proposedData: null,
        rationale: "Negociação já possui fonte e campanha preenchidas.",
      };
    }

    return {
      status: "preview",
      method: "deterministic_phrase",
      confidence: matchedResult.score,
      requiresApproval: false,
      conversationId,
      beforeData,
      proposedData: {
        ruleId: rule.id,
        ruleType: "fixed_source",
        direction: "fixed_rule",
        needsMerge: false,
        contactId: primaryContact?.id ?? null,
        conversationId,
        source: alreadyHasRealSource ? deal.source : fixedSource,
        campaign: deal.campaign || rule.primaryCampaign,
        matchedPhrase: matchedResult.matchedPhrase,
      },
      rationale: `Frase de fonte fixa detectada (${matchedResult.matchType}): ${rule.primaryCampaign} / ${fixedSource}.`,
    };
  }

  // 2. Regra RD Conversion — busca candidatos históricos (rd_marketing_conversion_captures + rd_marketing_events)
  let candidateFlowIds = Array.isArray(rule.rdFlowIds)
    ? rule.rdFlowIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  if (candidateFlowIds.length === 0) {
    candidateFlowIds = await resolveRdFlowIdsForCampaigns(tenantId, [
      rule.primaryCampaign,
      rule.secondaryCampaign,
    ]);
  }

  const waDdd = extractBrazilDdd(primaryContact?.phone);
  const windowBeforeSec = Math.max(0, Number(settings.windowBeforeSeconds ?? 30));
  const windowAfterSec = Math.max(10, Number(settings.windowAfterSeconds ?? 180));
  const lowerBound = new Date(matchedMsg.sentAt.getTime() - windowAfterSec * 1000);
  const upperBound = new Date(matchedMsg.sentAt.getTime() + windowBeforeSec * 1000);

  const rdCandidates: Array<{
    rdCaptureId: string | null;
    eventId: string | null;
    flowId: string;
    contactId: string | null;
    dealId: string | null;
    phone: string | null;
    leadName: string | null;
    source: string | null;
    campaign: string | null;
    utms: AttributionUtmPayload;
    deltaSeconds: number;
    nameSimilarity: number;
    confidence: number;
  }> = [];

  if (waDdd && candidateFlowIds.length > 0) {
    const captureRows = await db
      .select()
      .from(rdMarketingConversionCaptures)
      .where(
        and(
          eq(rdMarketingConversionCaptures.tenantId, tenantId),
          inArray(rdMarketingConversionCaptures.flowId, candidateFlowIds),
          eq(rdMarketingConversionCaptures.ddd, waDdd),
          gte(rdMarketingConversionCaptures.conversionOccurredAt, lowerBound),
          lte(rdMarketingConversionCaptures.conversionOccurredAt, upperBound),
        ),
      )
      .limit(10);

    for (const cap of captureRows) {
      if (cap.dealId === deal.id) continue;
      const { deltaSeconds } = isWithinConversionTimeWindow(
        matchedMsg.sentAt,
        cap.conversionOccurredAt,
        windowBeforeSec,
        windowAfterSec,
      );
      const nameSim = computeLeadNameSimilarity(primaryContact?.name, cap.leadName);
      rdCandidates.push({
        rdCaptureId: cap.id,
        eventId: cap.eventId,
        flowId: cap.flowId,
        contactId: cap.contactId,
        dealId: cap.dealId,
        phone: cap.phone,
        leadName: cap.leadName,
        source: cap.source,
        campaign: cap.campaign || cap.flowName || rule.primaryCampaign,
        utms: {
          utmSource: cap.utmSource,
          utmMedium: cap.utmMedium,
          utmCampaign: cap.utmCampaign,
          utmContent: cap.utmContent,
          utmTerm: cap.utmTerm,
          clickId: cap.clickId,
          landingPage: cap.landingPage,
        },
        deltaSeconds,
        nameSimilarity: nameSim,
        confidence: computeCandidateConfidence(deltaSeconds, nameSim),
      });
    }

    // Fallback em rd_marketing_events históricos (para eventos recebidos antes da tabela 0076 existir)
    if (rdCandidates.length === 0) {
      const eventWindowStart = new Date(matchedMsg.sentAt.getTime() - 2 * 60 * 60_000);
      const eventWindowEnd = new Date(matchedMsg.sentAt.getTime() + 2 * 60 * 60_000);
      const historicalEvents = await db
        .select()
        .from(rdMarketingEvents)
        .where(
          and(
            eq(rdMarketingEvents.tenantId, tenantId),
            inArray(rdMarketingEvents.flowId, candidateFlowIds),
            gte(rdMarketingEvents.createdAt, eventWindowStart),
            lte(rdMarketingEvents.createdAt, eventWindowEnd),
          ),
        )
        .limit(40);

      for (const ev of historicalEvents) {
        let leads: Record<string, unknown>[] = [];
        try {
          leads = extractLeads(ev.payload);
        } catch {
          continue;
        }
        for (let i = 0; i < leads.length; i++) {
          const lead = leads[i];
          const convMeta = conversionForLead(lead);
          const occurredAt =
            convMeta.occurredAt && Number.isFinite(new Date(convMeta.occurredAt).getTime())
              ? new Date(convMeta.occurredAt)
              : ev.createdAt;
          const win = isWithinConversionTimeWindow(
            matchedMsg.sentAt,
            occurredAt,
            windowBeforeSec,
            windowAfterSec,
          );
          if (!win.inWindow) continue;

          const rawPhone =
            cleanStr(readPath(lead, "mobile_phone") as string) ||
            cleanStr(readPath(lead, "personal_phone") as string) ||
            cleanStr(readPath(lead, "phone") as string);
          const leadDdd = extractBrazilDdd(rawPhone);
          if (leadDdd !== waDdd) continue;

          const outcomeDealId = ev.outcomes?.[i]?.dealId ?? null;
          if (outcomeDealId === deal.id) continue;

          const leadName = cleanStr(readPath(lead, "name") as string);
          const attr = attributionForLead(lead, ev.settings);
          const selectedConvKey =
            ev.settings?.attributionConversion === "last" ? "last_conversion" : "first_conversion";
          const detailedUtm = extractDetailedConversionUtm(readPath(lead, selectedConvKey) || lead);
          const normalizedSource =
            normalizeRdDealSource({
              explicitSource: attr.source,
              utmSource: detailedUtm.utmSource,
              utmMedium: detailedUtm.utmMedium || detailedUtm.originMedium,
              utmCampaign: detailedUtm.utmCampaign,
              clickId: detailedUtm.clickId,
              landingPage: detailedUtm.landingPage,
              channel: detailedUtm.originChannel,
              entryChannel: "rd_webhook",
            }) ||
            attr.source ||
            null;

          const nameSim = computeLeadNameSimilarity(primaryContact?.name, leadName);
          rdCandidates.push({
            rdCaptureId: null,
            eventId: ev.id,
            flowId: ev.flowId,
            contactId: null,
            dealId: outcomeDealId,
            phone: normalizeCanonicalPhone(rawPhone || "") || rawPhone,
            leadName,
            source: normalizedSource,
            campaign: attr.campaign || ev.settings?.name || rule.primaryCampaign,
            utms: {
              utmSource: detailedUtm.utmSource,
              utmMedium: detailedUtm.utmMedium,
              utmCampaign: detailedUtm.utmCampaign,
              utmContent: detailedUtm.utmContent,
              utmTerm: detailedUtm.utmTerm,
              clickId: detailedUtm.clickId,
              landingPage: detailedUtm.landingPage,
            },
            deltaSeconds: win.deltaSeconds,
            nameSimilarity: nameSim,
            confidence: computeCandidateConfidence(win.deltaSeconds, nameSim),
          });
        }
      }
    }
  }

  rdCandidates.sort(
    (a, b) =>
      b.nameSimilarity - a.nameSimilarity || Math.abs(a.deltaSeconds) - Math.abs(b.deltaSeconds),
  );

  // Qualquer merge retroativo de contato/card exige aprovação humana na Auditoria MKT (`requiresApproval: true`)
  if (rdCandidates.length > 0) {
    const top = rdCandidates[0];
    return {
      status: "preview",
      method: "deterministic_phrase",
      confidence: rdCandidates.length === 1 ? top.confidence : Math.min(0.75, top.confidence),
      requiresApproval: true,
      conversationId,
      beforeData,
      proposedData: {
        ruleId: rule.id,
        ruleType: "rd_conversion",
        direction: "backfill",
        needsMerge: true,
        waContactId: primaryContact?.id ?? null,
        conversationId,
        rdCaptureId: top.rdCaptureId,
        rdEventId: top.eventId,
        rdContactId: top.contactId,
        rdDealId: top.dealId,
        source: top.source,
        campaign: top.campaign,
        utms: top.utms,
        candidateCaptures: rdCandidates,
      },
      rationale:
        rdCandidates.length === 1
          ? `Candidato RD histórico encontrado no DDD ${waDdd} (Δ=${top.deltaSeconds}s, simNome=${top.nameSimilarity}). Requer aprovação para unificar contato/card.`
          : `${rdCandidates.length} candidatos RD encontrados no DDD ${waDdd} dentro da janela. Requer seleção manual na Auditoria MKT.`,
    };
  }

  // Sem candidato RD encontrado:
  if (rule.ambiguousRequiresReview) {
    return {
      status: "preview",
      method: "deterministic_phrase",
      confidence: 0.6,
      requiresApproval: true,
      conversationId,
      beforeData,
      proposedData: {
        ruleId: rule.id,
        ruleType: "rd_conversion",
        direction: "backfill",
        needsMerge: false,
        contactId: primaryContact?.id ?? null,
        conversationId,
        campaign: rule.primaryCampaign,
        secondaryCampaign: rule.secondaryCampaign,
        source: null,
      },
      rationale: `Frase ambígua (${rule.primaryCampaign} ou ${rule.secondaryCampaign}) sem evento RD correspondente na janela. Requer aprovação.`,
    };
  }

  if (cleanStr(deal.campaign)) {
    return {
      status: "skipped",
      method: "none",
      confidence: 1,
      requiresApproval: false,
      conversationId,
      beforeData,
      proposedData: null,
      rationale: "Negociação já possui campanha preenchida e não houve candidato RD duplicado.",
    };
  }

  return {
    status: "preview",
    method: "deterministic_phrase",
    confidence: matchedResult.score,
    requiresApproval: false,
    conversationId,
    beforeData,
    proposedData: {
      ruleId: rule.id,
      ruleType: "rd_conversion",
      direction: "backfill",
      needsMerge: false,
      contactId: primaryContact?.id ?? null,
      conversationId,
      campaign: rule.primaryCampaign,
      source: null,
      matchedPhrase: matchedResult.matchedPhrase,
    },
    rationale: `Frase De-Para encontrada (${matchedResult.matchType}); campanha "${rule.primaryCampaign}" pronta para aplicação segura (sem merge).`,
  };
}
