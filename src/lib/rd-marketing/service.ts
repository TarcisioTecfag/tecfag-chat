import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gte, inArray, ne, or, sql, desc, isNull } from "drizzle-orm";
import {
  dispatchRdSdrTemplatePostCommit,
  type RdTemplateDispatchJob,
} from "./sdr-template-dispatch";
import { scheduleRdSdrTemplatePostCommit } from "./scheduled-template-dispatch";
import {
  acquireCwrContactLock,
  ensureCwrDealOnContacting,
} from "../triage/industrial-cwr-crm";

import { db } from "../../db";
import {
  contactPhones,
  contacts,
  conversationDealContexts,
  conversations,
  crmAccounts,
  crmConversationDeals,
  crmDealActivities,
  crmDealContacts,
  crmDealEvents,
  crmDeals,
  crmStages,
  crmPipelines,
  marketingAttributionAudits,
  messages,
  operators,
  rdMarketingFlows,
  rdMarketingReceipts,
  rdMarketingLogs,
  type RdMarketingConversionCapture,
} from "../../db/schema";
import {
  crmService,
  CrmValidationError,
  parseMoneyValue,
  validateDocument,
} from "../crm/crm-service";
import {
  listCustomFields,
  validateFieldValues,
  missingStageFields,
  type CustomFieldValues,
} from "../crm/custom-fields";
import { buildPhoneSearchTerms, normalizeCanonicalPhone, phoneRegistrationError } from "../utils";
import {
  buildContactExactEmailSql,
  extractContactEmails,
  mergeContactEmails,
} from "../crm/contact-emails";
import { resolveOrEnsureContactPhoneRow } from "../crm/contact-phones";
import { recordRdDiagnostic } from "./diagnostic-store";
import { isRdActivityLead } from "./activity-events";
import {
  availablePaths,
  conversionForLead,
  deliveryIdentity,
  extractLeads,
  flowSettingsSchema,
  mapLead,
  readPath,
  resolveFlowTemplateDelay,
  type FlowSettings,
} from "./mapping";
import { extractDetailedConversionUtm } from "./attribution";
import { isTestEntityTitle, normalizeRdDealSource } from "../marketing/crm-attribution";
import { getMarketingAuditSettings } from "../marketing/marketing-audit-settings";
import {
  matchDelayedRdWebhookToWhatsApp,
  reconcileExactContactDelayedRdCapture,
  recordRdConversionCapture,
  updateRdConversionCaptureLink,
  type MatchDelayedRdWebhookResult,
} from "../marketing/rd-wa-attribution-engine";
import {
  buildReturningClientTaskAndNoteContent,
  isOperatorAvailableForReturningClient,
  loadTenantRodizioLeaveEntries,
  RD_RETURNING_CLIENT_ORIGIN,
  resolvePreservedReturningClientAttribution,
  resolveReturningClientNewDealDestination,
  selectReturningClientTargetDeal,
  type ReturningClientDealCandidate,
} from "./returning-client-policy";
import {
  notifyOperatorReturningClient,
  type ReturningClientNotificationParams,
} from "../valentina/operator-notifications";
import {
  buildFlowWebhookUrl,
  decodeFlowWebhookToken,
  encodeFlowWebhookToken,
} from "./api-crypto";

export { buildFlowWebhookUrl, decodeFlowWebhookToken, encodeFlowWebhookToken };
export const hashToken = (value: string) => createHash("sha256").update(value).digest("hex");
export const newWebhookToken = () => randomBytes(32).toString("hex");
type Executor = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Flow = typeof rdMarketingFlows.$inferSelect;

export async function flowOptions(tenantId: string) {
  const [pipelines, stages, owners, contactFields, companyFields, dealFields] = await Promise.all([
    db
      .select({ id: crmPipelines.id, name: crmPipelines.name })
      .from(crmPipelines)
      .where(eq(crmPipelines.tenantId, tenantId)),
    db
      .select({ id: crmStages.id, name: crmStages.name, pipelineId: crmStages.pipelineId })
      .from(crmStages)
      .where(eq(crmStages.tenantId, tenantId)),
    db
      .select({ id: operators.id, name: operators.name })
      .from(operators)
      .where(eq(operators.tenantId, tenantId)),
    listCustomFields(tenantId, "contact"),
    listCustomFields(tenantId, "company"),
    listCustomFields(tenantId, "deal"),
  ]);
  return {
    pipelines,
    stages,
    owners,
    fields: { contact: contactFields, company: companyFields, deal: dealFields },
  };
}

export async function validateFlow(tenantId: string, input: unknown) {
  const parsed = flowSettingsSchema.safeParse(input);
  if (!parsed.success)
    throw new CrmValidationError(parsed.error.issues.map((issue) => issue.message).join(" "));
  const settings = parsed.data;
  const options = await flowOptions(tenantId);
  if (
    !options.pipelines.some((p) => p.id === settings.pipelineId) ||
    !options.stages.some((s) => s.id === settings.stageId && s.pipelineId === settings.pipelineId)
  ) {
    throw new CrmValidationError("Escolha um funil e uma etapa válidos da empresa atual.");
  }
  if (settings.operatorId && !options.owners.some((o) => o.id === settings.operatorId))
    throw new CrmValidationError("Responsável inválido.");
  for (const mapping of settings.mappings) {
    const [entity, field, id] = mapping.target.split(".");
    if (
      field === "customFields" &&
      !options.fields[entity as keyof typeof options.fields]?.some(
        (definition) => definition.id === id,
      )
    ) {
      throw new CrmValidationError(
        "Campo personalizado não pertence à empresa atual ou foi arquivado.",
      );
    }
  }
  if (
    !["contact.name", "deal.title"].every((target) =>
      settings.mappings.some(
        (mapping) => mapping.target === target && (mapping.source || mapping.fallback),
      ),
    )
  ) {
    throw new CrmValidationError("Mapeie nome do contato e título da negociação.");
  }
  return settings;
}

export function resolveRdContactPhoneForLead(
  rawPhoneInput: unknown,
  hasValidEmail: boolean,
): { phone: string; warningNote: string | null } {
  const rawPhone = String(rawPhoneInput || "").trim();
  if (!rawPhone) return { phone: "", warningNote: null };

  const phoneError = phoneRegistrationError(rawPhone);
  if (phoneError) {
    if (!hasValidEmail) throw new CrmValidationError(phoneError);
    return {
      phone: "",
      warningNote: `⚠️ Telefone recebido no RD fora do padrão (${rawPhone}): ${phoneError} Cadastro salvo por e-mail para não perder o lead.`,
    };
  }

  const normalized = normalizeCanonicalPhone(rawPhone);
  if (normalized && (normalized.length < 8 || normalized.length > 15)) {
    if (!hasValidEmail) throw new CrmValidationError("Telefone do contato inválido.");
    return {
      phone: "",
      warningNote: `⚠️ Telefone recebido no RD inválido (${rawPhone}). Cadastro salvo por e-mail para não perder o lead.`,
    };
  }

  return { phone: normalized, warningNote: null };
}

async function prepareLead(
  tenantId: string,
  lead: Record<string, unknown>,
  settings: FlowSettings,
  executor: Pick<typeof db, "select"> = db,
) {
  const mapped = mapLead(lead, settings);
  const hasMappedEmail = Boolean(String(mapped.contact.email || "").trim());
  const resolvedPhone = resolveRdContactPhoneForLead(mapped.contact.phone, hasMappedEmail);
  mapped.contact.phone = resolvedPhone.phone;
  if (resolvedPhone.warningNote) {
    const existingNote =
      typeof mapped.deal.initialNote === "string" ? mapped.deal.initialNote.trim() : "";
    mapped.deal.initialNote = existingNote
      ? `${existingNote}\n\n${resolvedPhone.warningNote}`
      : resolvedPhone.warningNote;
  }
  const [contactDefs, companyDefs, dealDefs, stages] = await Promise.all([
    listCustomFields(tenantId, "contact", executor),
    listCustomFields(tenantId, "company", executor),
    listCustomFields(tenantId, "deal", executor),
    executor
      .select()
      .from(crmStages)
      .where(and(eq(crmStages.tenantId, tenantId), eq(crmStages.pipelineId, settings.pipelineId))),
  ]);
  const stage = stages.find((s) => s.id === settings.stageId);
  if (!stage) throw new CrmValidationError("Etapa configurada não está disponível neste funil.");
  mapped.contact.customFields = validateFieldValues(contactDefs, mapped.contact.customFields, {
    requireOnCreate: true,
  });
  if (mapped.company.name)
    mapped.company.customFields = validateFieldValues(companyDefs, mapped.company.customFields, {
      requireOnCreate: true,
    });
  const stageContext = { stageId: stage.id, orderIndex: stage.orderIndex, allStages: stages };
  mapped.deal.customFields = validateFieldValues(dealDefs, mapped.deal.customFields, {
    pipelineId: settings.pipelineId,
    requireOnCreate: true,
    stageContext,
  });
  const missing = missingStageFields(
    stage.requiredFields,
    dealDefs,
    mapped.deal.customFields as CustomFieldValues,
    settings.pipelineId,
    stageContext,
  );
  if (missing.length)
    throw new CrmValidationError(`Campos obrigatórios da etapa: ${missing.join(", ")}.`);
  if (!mapped.contact.phone && !mapped.contact.email)
    throw new CrmValidationError("Mapeie telefone ou e-mail do contato.");
  if (mapped.company.document) {
    const document = String(mapped.company.document).replace(/\D/g, "");
    validateDocument(document.length === 11 ? "person" : "company", document);
    mapped.company.document = document;
  }
  if (
    mapped.deal.value !== undefined &&
    !Number.isFinite(parseMoneyValue(String(mapped.deal.value)))
  )
    throw new CrmValidationError("Valor da negociação inválido.");
  return mapped;
}

function normalizeMappedDealSource(
  lead: Record<string, unknown>,
  settings: FlowSettings,
  mapped: Awaited<ReturnType<typeof prepareLead>>,
) {
  const selectedConvKey =
    settings.attributionConversion === "last" ? "last_conversion" : "first_conversion";
  const detailedUtm = extractDetailedConversionUtm(readPath(lead, selectedConvKey) || lead);
  const rawMappedSource = mapped.deal.source ? String(mapped.deal.source) : null;
  const normalizedSource = normalizeRdDealSource({
    explicitSource: rawMappedSource,
    utmSource: detailedUtm.utmSource,
    utmMedium: detailedUtm.utmMedium || detailedUtm.originMedium,
    utmCampaign: detailedUtm.utmCampaign,
    clickId: detailedUtm.clickId,
    landingPage: detailedUtm.landingPage,
    channel: detailedUtm.originChannel,
    entryChannel: "rd_webhook",
  });
  const dealSource = normalizedSource || rawMappedSource || "Não informada";
  if (rawMappedSource && dealSource !== rawMappedSource) {
    mapped.deal.source = dealSource;
    if (typeof mapped.deal.initialNote === "string") {
      mapped.deal.initialNote = mapped.deal.initialNote.replace(
        `Fonte: ${rawMappedSource}`,
        `Fonte: ${dealSource}`,
      );
    }
  }
  return { detailedUtm, normalizedSource, dealSource };
}

export async function previewFlow(tenantId: string, input: unknown, payload: unknown) {
  const settings = await validateFlow(tenantId, input);
  const leads = extractLeads(payload);
  const results = [];
  for (const lead of leads) {
    deliveryIdentity(lead, settings);
    const mapped = await prepareLead(tenantId, lead, settings);
    normalizeMappedDealSource(lead, settings, mapped);
    results.push(mapped);
  }
  return { paths: availablePaths(leads[0]), results };
}

type RdLeadUtmPayload = {
  firstSource: string | null;
  firstCampaign: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  clickId: string | null;
  landingPage: string | null;
};

async function findAndUpdateExistingContact(
  tenantId: string,
  mapped: Awaited<ReturnType<typeof prepareLead>>,
  leadUtm: RdLeadUtmPayload,
  tx: Executor,
): Promise<typeof contacts.$inferSelect | null> {
  const phone = String(mapped.contact.phone || "");
  const email = String(mapped.contact.email || "");
  const phoneTerms = buildPhoneSearchTerms(phone);
  // Mesma chave da proteção de identidade existente, com ordem determinística.
  for (const identity of [...new Set([...phoneTerms, email].filter(Boolean))].sort()) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${identity}))`,
    );
  }
  const phoneMatchedContactIds = new Set<string>();
  if (phoneTerms.length > 0) {
    const phoneRows = await tx
      .select({ contactId: contactPhones.contactId })
      .from(contactPhones)
      .where(
        and(
          eq(contactPhones.tenantId, tenantId),
          or(
            inArray(contactPhones.phoneIdentity, phoneTerms),
            ...phoneTerms.map(
              (term) => sql`regexp_replace(${contactPhones.phone}, '[^0-9]', '', 'g') = ${term}`,
            ),
          ),
        ),
      );
    for (const row of phoneRows) phoneMatchedContactIds.add(row.contactId);
  }
  const phoneMatchedIdsList = Array.from(phoneMatchedContactIds);

  const matches = await tx
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.tenantId, tenantId),
        or(
          ...phoneTerms.map(
            (term) => sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${term}`,
          ),
          phoneMatchedIdsList.length > 0 ? inArray(contacts.id, phoneMatchedIdsList) : undefined,
          email ? buildContactExactEmailSql(contacts.email, contacts.customFields, email) : undefined,
          sql`FALSE`,
        ),
      ),
    )
    .for("update");
  const cleanDigits = (val: string | null | undefined) => (val || "").replace(/\D/g, "");
  const phoneSet = new Set(phoneTerms);
  const sortedMatches = [...matches].sort((a, b) => {
    const aDigits = cleanDigits(a.phone);
    const bDigits = cleanDigits(b.phone);
    const aExactPhone = Boolean(phone && aDigits === phone);
    const bExactPhone = Boolean(phone && bDigits === phone);
    if (aExactPhone !== bExactPhone) return aExactPhone ? -1 : 1;
    const aHasPhone = Boolean((aDigits && phoneSet.has(aDigits)) || phoneMatchedContactIds.has(a.id));
    const bHasPhone = Boolean((bDigits && phoneSet.has(bDigits)) || phoneMatchedContactIds.has(b.id));
    if (aHasPhone !== bHasPhone) return aHasPhone ? -1 : 1;
    const aHasWhatsapp = Boolean(a.whatsappJid || a.whatsappUserId);
    const bHasWhatsapp = Boolean(b.whatsappJid || b.whatsappUserId);
    if (aHasWhatsapp !== bHasWhatsapp) return aHasWhatsapp ? -1 : 1;
    const aHasAccount = Boolean(a.accountId);
    const bHasAccount = Boolean(b.accountId);
    if (aHasAccount !== bHasAccount) return aHasAccount ? -1 : 1;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });
  const existing = sortedMatches[0];
  if (existing) {
    // Enriquecer campos vazios; preservar alterações feitas pela equipe comercial.
    const customFields: Record<string, unknown> = {};
    for (const candidate of [...sortedMatches].reverse()) {
      for (const [key, value] of Object.entries(
        (candidate.customFields || {}) as Record<string, unknown>,
      )) {
        if (value !== undefined && value !== null && value !== "") customFields[key] = value;
      }
    }
    for (const [key, value] of Object.entries(
      mapped.contact.customFields as Record<string, unknown>,
    )) {
      if (customFields[key] === undefined || customFields[key] === null || customFields[key] === "")
        customFields[key] = value;
    }
    const phoneOwnedByOther = Boolean(
      phone &&
      (matches.some((m) => m.id !== existing.id && cleanDigits(m.phone) === phone) ||
        Array.from(phoneMatchedContactIds).some((cid) => cid !== existing.id)),
    );
    const nextPhone = existing.phone || (!phoneOwnedByOther && phone ? phone : null);
    const emailOwnedByOther = Boolean(
      email &&
      matches.some((candidate) => {
        if (candidate.id === existing.id) return false;
        const candidateEmails = extractContactEmails(
          candidate.email,
          candidate.customFields as Record<string, unknown>,
        ).allEmails;
        return candidateEmails.includes(email);
      }),
    );
    // Nunca descartar e-mails novos: mantém o principal e acumula os demais em customFields.secondaryEmails
    const mergedEmails = mergeContactEmails(
      existing.email,
      customFields,
      !emailOwnedByOther && email ? email : null,
    );
    const nextEmail = mergedEmails.primaryEmail;
    const nextCustomFields = mergedEmails.customFields;
    const nextAccountId =
      existing.accountId || sortedMatches.find((m) => m.accountId)?.accountId || null;
    const nextEntryChannel = existing.entryChannel || "rd_webhook";
    const nextFirstSource = existing.firstSource || leadUtm.firstSource || null;
    const nextFirstCampaign = existing.firstCampaign || leadUtm.firstCampaign || null;
    const nextUtmSource = existing.utmSource || leadUtm.utmSource || null;
    const nextUtmMedium = existing.utmMedium || leadUtm.utmMedium || null;
    const nextUtmCampaign = existing.utmCampaign || leadUtm.utmCampaign || null;
    const nextUtmContent = existing.utmContent || leadUtm.utmContent || null;
    const nextUtmTerm = existing.utmTerm || leadUtm.utmTerm || null;
    const nextClickId = existing.clickId || leadUtm.clickId || null;
    const nextLandingPage = existing.landingPage || leadUtm.landingPage || null;
    await tx
      .update(contacts)
      .set({
        phone: nextPhone,
        email: nextEmail,
        accountId: nextAccountId,
        customFields: nextCustomFields,
        entryChannel: nextEntryChannel,
        firstSource: nextFirstSource,
        firstCampaign: nextFirstCampaign,
        utmSource: nextUtmSource,
        utmMedium: nextUtmMedium,
        utmCampaign: nextUtmCampaign,
        utmContent: nextUtmContent,
        utmTerm: nextUtmTerm,
        clickId: nextClickId,
        landingPage: nextLandingPage,
      })
      .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, existing.id)));
    if (phone && !phoneOwnedByOther && cleanDigits(nextPhone) !== phone) {
      await resolveOrEnsureContactPhoneRow(tx, tenantId, existing.id, { phone }).catch(() => {});
    }
    return {
      ...existing,
      phone: nextPhone,
      email: nextEmail,
      accountId: nextAccountId,
      customFields: nextCustomFields,
      entryChannel: nextEntryChannel,
      firstSource: nextFirstSource,
      firstCampaign: nextFirstCampaign,
      utmSource: nextUtmSource,
      utmMedium: nextUtmMedium,
      utmCampaign: nextUtmCampaign,
      utmContent: nextUtmContent,
      utmTerm: nextUtmTerm,
      clickId: nextClickId,
      landingPage: nextLandingPage,
    };
  }
  return null;
}

async function createNewContactFromRd(
  tenantId: string,
  mapped: Awaited<ReturnType<typeof prepareLead>>,
  leadUtm: RdLeadUtmPayload,
  tx: Executor,
) {
  const phone = String(mapped.contact.phone || "");
  const email = String(mapped.contact.email || "");
  const [created] = await tx
    .insert(contacts)
    .values({
      id: `cont-${randomUUID()}`,
      tenantId,
      name: String(mapped.contact.name),
      phone: phone || null,
      email: email || null,
      mainChannel: "whatsapp",
      entryChannel: "rd_webhook",
      firstSource: leadUtm.firstSource || null,
      firstCampaign: leadUtm.firstCampaign || null,
      utmSource: leadUtm.utmSource || null,
      utmMedium: leadUtm.utmMedium || null,
      utmCampaign: leadUtm.utmCampaign || null,
      utmContent: leadUtm.utmContent || null,
      utmTerm: leadUtm.utmTerm || null,
      clickId: leadUtm.clickId || null,
      landingPage: leadUtm.landingPage || null,
      isTest: isTestEntityTitle(String(mapped.contact.name)),
      customFields: mapped.contact.customFields as Record<string, unknown>,
    })
    .returning();
  return created;
}

export async function receiveLeads(flow: Flow, payload: unknown) {
  const tenantId = flow.tenantId;
  const parsed = flowSettingsSchema.safeParse(flow.settings);
  if (!parsed.success) throw new CrmValidationError("Configuração do fluxo inválida.");
  if (!parsed.data.enabled) throw new CrmValidationError("Fluxo desativado.", "FLOW_DISABLED");
  await recordRdDiagnostic({ ...flow, settings: parsed.data }, payload);
  const leads = extractLeads(payload).filter((lead) => !isRdActivityLead(lead));
  if (isRdActivityLead(payload as Record<string, unknown>) || !leads.length) return [];
  // Rejeitar problemas do payload antes de reservar conexões ou abrir uma transação.
  for (const lead of leads) {
    deliveryIdentity(lead, parsed.data);
    mapLead(lead, parsed.data);
  }
  const settings = await validateFlow(tenantId, parsed.data);
  const templateJobs: RdTemplateDispatchJob[] = [];
  const webhookDealJobs: Array<{
    event: "deal.created" | "deal.updated";
    dealId: string;
    title: string;
    pipelineId: string;
    stageId: string;
    status: string;
    value?: string | number | null;
    operatorId?: string | null;
    accountId?: string | null;
    contactId?: string | null;
    source?: string | null;
    campaign?: string | null;
    origin: string;
    changedFields?: string[];
  }> = [];
  const attributionWebhookJobs: Array<NonNullable<MatchDelayedRdWebhookResult["postCommitWebhook"]>> =
    [];
  const returningClientAlerts: ReturningClientNotificationParams[] = [];
  // Card, contato e recibo são confirmados juntos. Reenvios simultâneos aguardam o índice único.
  const outcomes = await db.transaction(async (tx) => {
    const txOutcomes = [];
    for (const lead of leads) {
      const identityHash = hashToken(deliveryIdentity(lead, settings));
      const [receipt] = await tx
        .insert(rdMarketingReceipts)
        .values({ id: randomUUID(), tenantId, flowId: flow.id, identityHash })
        .onConflictDoNothing()
        .returning();
      if (!receipt) {
        const [previous] = await tx
          .select()
          .from(rdMarketingReceipts)
          .where(
            and(
              eq(rdMarketingReceipts.tenantId, tenantId),
              eq(rdMarketingReceipts.flowId, flow.id),
              eq(rdMarketingReceipts.identityHash, identityHash),
            ),
          );
        txOutcomes.push({ status: "duplicate", dealId: previous?.dealId });
        await tx.insert(rdMarketingLogs).values({
          id: randomUUID(),
          tenantId,
          flowId: flow.id,
          status: "duplicate",
          dealId: previous?.dealId,
          message: "Reenvio reconhecido; card existente preservado.",
        });
        continue;
      }
      const mapped = await prepareLead(tenantId, lead, settings, tx);
      const { detailedUtm, normalizedSource, dealSource } = normalizeMappedDealSource(
        lead,
        settings,
        mapped,
      );
      const convMeta = conversionForLead(lead);
      const conversionPointLabel =
        detailedUtm.conversionIdentifier ||
        convMeta.identifier ||
        settings.name ||
        (mapped.deal.campaign ? String(mapped.deal.campaign) : null);
      const rawOccurredAt =
        convMeta.occurredAt || String(readPath(lead, "first_conversion.created_at") || "").trim();
      const parsedConvMs = rawOccurredAt ? Date.parse(rawOccurredAt) : Number.NaN;
      const conversionOccurredAt = Number.isFinite(parsedConvMs)
        ? new Date(parsedConvMs)
        : new Date();
      const conversionTimestampSource = Number.isFinite(parsedConvMs)
        ? convMeta.occurredAt
          ? "payload"
          : "first_conversion_payload"
        : "webhook_received";
      const leadUtm: RdLeadUtmPayload = {
        firstSource: normalizedSource,
        firstCampaign: conversionPointLabel,
        utmSource: detailedUtm.utmSource,
        utmMedium: detailedUtm.utmMedium,
        utmCampaign: detailedUtm.utmCampaign,
        utmContent: detailedUtm.utmContent,
        utmTerm: detailedUtm.utmTerm,
        clickId: detailedUtm.clickId,
        landingPage: detailedUtm.landingPage,
      };
      const rdCaptureCampaign = mapped.deal.campaign
        ? String(mapped.deal.campaign)
        : conversionPointLabel;
      const rdCaptureSource = dealSource || normalizedSource || null;

      const existingExactContact = await findAndUpdateExistingContact(tenantId, mapped, leadUtm, tx);
      const matchedExactContact = Boolean(existingExactContact);
      let contact: typeof contacts.$inferSelect;
      let rdCapture: RdMarketingConversionCapture | null = null;
      let delayedWaMatch: MatchDelayedRdWebhookResult | null = null;
      let delayedAttributionWebhookRef:
        | NonNullable<MatchDelayedRdWebhookResult["postCommitWebhook"]>
        | null = null;
      let skipScheduledTemplate = false;

      if (existingExactContact) {
        contact = existingExactContact;
      } else {
        try {
          const spOut = await tx.transaction(async (sp) => {
            const auditSettings = await getMarketingAuditSettings(tenantId, sp);
            if (!auditSettings.enabled || !auditSettings.attributionEnabled) {
              return {
                capture: null as RdMarketingConversionCapture | null,
                match: null as MatchDelayedRdWebhookResult | null,
              };
            }

            const capture = await recordRdConversionCapture(
              {
                tenantId,
                eventId: identityHash,
                flowId: flow.id,
                flowName: settings.name,
                contactId: null,
                dealId: null,
                phone: mapped.contact.phone ? String(mapped.contact.phone) : null,
                leadName: mapped.contact.name ? String(mapped.contact.name) : null,
                email: mapped.contact.email ? String(mapped.contact.email) : null,
                conversionOccurredAt,
                conversionTimestampSource,
                source: rdCaptureSource,
                campaign: rdCaptureCampaign,
                utms: {
                  utmSource: detailedUtm.utmSource,
                  utmMedium: detailedUtm.utmMedium,
                  utmCampaign: detailedUtm.utmCampaign,
                  utmContent: detailedUtm.utmContent,
                  utmTerm: detailedUtm.utmTerm,
                  clickId: detailedUtm.clickId,
                  landingPage: detailedUtm.landingPage,
                },
                clickId: detailedUtm.clickId,
                landingPage: detailedUtm.landingPage,
              },
              sp,
            );

            const match = capture
              ? await matchDelayedRdWebhookToWhatsApp({
                  tenantId,
                  capture,
                  rdPayloadAttribution: {
                    entryChannel: "rd_webhook",
                    source: rdCaptureSource,
                    campaign: rdCaptureCampaign,
                    utmSource: detailedUtm.utmSource,
                    utmMedium: detailedUtm.utmMedium,
                    utmCampaign: detailedUtm.utmCampaign,
                    utmContent: detailedUtm.utmContent,
                    utmTerm: detailedUtm.utmTerm,
                    clickId: detailedUtm.clickId,
                    landingPage: detailedUtm.landingPage,
                  },
                  rdContactData: {
                    name: mapped.contact.name ? String(mapped.contact.name) : null,
                    email: mapped.contact.email ? String(mapped.contact.email) : null,
                    phone: mapped.contact.phone ? String(mapped.contact.phone) : null,
                    customFields: mapped.contact.customFields as Record<string, unknown>,
                  },
                  pipelineId: settings.pipelineId,
                  externalTx: sp,
                })
              : null;

            return { capture, match };
          });
          rdCapture = spOut.capture;
          delayedWaMatch = spOut.match;
        } catch (attrErr) {
          console.warn(
            "[RD Marketing/AuditoriaMKT] Aviso ao avaliar match atrasado RD×WA (savepoint revertido):",
            attrErr,
          );
          rdCapture = null;
          delayedWaMatch = null;
        }

        let resolvedWaContact: typeof contacts.$inferSelect | undefined;
        if (delayedWaMatch?.matched && delayedWaMatch.contactId) {
          const [matchedWaContact] = await tx
            .select()
            .from(contacts)
            .where(
              and(eq(contacts.tenantId, tenantId), eq(contacts.id, delayedWaMatch.contactId)),
            )
            .limit(1);
          if (matchedWaContact) {
            resolvedWaContact = matchedWaContact;
            skipScheduledTemplate = delayedWaMatch.skipScheduledTemplate;
            if (delayedWaMatch.postCommitWebhook) {
              const webhookCopy = { ...delayedWaMatch.postCommitWebhook };
              delayedAttributionWebhookRef = webhookCopy;
              attributionWebhookJobs.push(webhookCopy);
            }
          }
        }

        contact = resolvedWaContact ?? (await createNewContactFromRd(tenantId, mapped, leadUtm, tx));
      }
      let accountId = contact.accountId;
      if (accountId) {
        const [account] = await tx
          .select()
          .from(crmAccounts)
          .where(
            and(
              eq(crmAccounts.tenantId, tenantId),
              eq(crmAccounts.id, accountId),
              isNull(crmAccounts.archivedAt),
            ),
          );
        if (!account)
          throw new CrmValidationError("Empresa do contato indisponível. Revise o cadastro.");
        if (
          mapped.company.document &&
          account.document &&
          mapped.company.document !== account.document
        )
          throw new CrmValidationError(
            "O documento recebido difere da empresa vinculada ao contato.",
          );
      }
      if (mapped.company.name && !accountId) {
        const document = String(mapped.company.document || "").replace(/\D/g, "");
        if (document) {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${document}))`,
          );
          const [account] = await tx
            .select({ id: crmAccounts.id })
            .from(crmAccounts)
            .where(
              and(
                eq(crmAccounts.tenantId, tenantId),
                eq(crmAccounts.document, document),
                isNull(crmAccounts.archivedAt),
              ),
            );
          accountId = account?.id || null;
        }
      }
      if (accountId && mapped.company.name) {
        const [account] = await tx
          .select()
          .from(crmAccounts)
          .where(and(eq(crmAccounts.tenantId, tenantId), eq(crmAccounts.id, accountId)))
          .for("update");
        const customFields = { ...(account.customFields as Record<string, unknown>) };
        for (const [key, value] of Object.entries(
          mapped.company.customFields as Record<string, unknown>,
        )) {
          if (
            customFields[key] === undefined ||
            customFields[key] === null ||
            customFields[key] === ""
          )
            customFields[key] = value;
        }
        await tx
          .update(crmAccounts)
          .set({
            email: account.email || (mapped.company.email ? String(mapped.company.email) : null),
            phone:
              account.phone ||
              (mapped.company.phone ? normalizeCanonicalPhone(String(mapped.company.phone)) : null),
            customFields,
            updatedAt: new Date(),
          })
          .where(and(eq(crmAccounts.tenantId, tenantId), eq(crmAccounts.id, accountId)));
      }
      // Serializa com ensureCwrDealOnContacting (Fagner SDR) para impedir card duplicado em condição de corrida
      await acquireCwrContactLock(tx, tenantId, contact.id);

      const recentThreshold = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [existingSdrDealRow] = await tx
        .select({ deal: crmDeals })
        .from(crmDealContacts)
        .innerJoin(
          crmDeals,
          and(eq(crmDeals.id, crmDealContacts.dealId), eq(crmDeals.tenantId, tenantId)),
        )
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(crmDealContacts.contactId, contact.id),
            eq(crmDeals.tenantId, tenantId),
            eq(crmDeals.pipelineId, settings.pipelineId),
            eq(crmDeals.status, "open"),
            ne(crmDeals.entryChannel, "rd_webhook"),
            gte(crmDeals.createdAt, recentThreshold),
          ),
        )
        .orderBy(desc(crmDeals.createdAt))
        .limit(1);

      let deal: { id: string; accountId: string | null };
      let dealActionMessage = "Contato vinculado e card criado no CRM.";

      const [delayedMatchedDeal] =
        delayedWaMatch?.matched && delayedWaMatch.skipDealCreation && delayedWaMatch.dealId
          ? await tx
              .select()
              .from(crmDeals)
              .where(
                and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, delayedWaMatch.dealId)),
              )
              .limit(1)
          : [];

      // Verifica se o contato já possui atendimento humano ativo em "Meus" com operador disponível
      // (ativo e fora de férias/folga/ausente). Se o dono estiver inativo/ausente/de folga, cai no fluxo normal SDR.
      let returningClientTarget: {
        conversationId: string;
        operator: { id: string; name: string; status: string | null };
      } | null = null;
      let handledAsReturningClient = false;

      if (!delayedMatchedDeal) {
        const [activeMeusConv] = await tx
          .select({
            id: conversations.id,
            operatorId: conversations.operatorId,
          })
          .from(conversations)
          .where(
            and(
              eq(conversations.tenantId, tenantId),
              eq(conversations.contactId, contact.id),
              eq(conversations.queueState, "meus"),
              sql`${conversations.operatorId} IS NOT NULL`,
            ),
          )
          .orderBy(
            sql`CASE WHEN ${conversations.whatsappConnectionId} IS NULL AND ${conversations.id} NOT LIKE 'conv-lc-%' THEN 0 ELSE 1 END ASC`,
            desc(conversations.lastMessageTime),
            desc(conversations.createdAt),
          )
          .limit(1);

        if (activeMeusConv?.operatorId) {
          const [ownerOp] = await tx
            .select({
              id: operators.id,
              name: operators.name,
              status: operators.status,
            })
            .from(operators)
            .where(and(eq(operators.tenantId, tenantId), eq(operators.id, activeMeusConv.operatorId)))
            .limit(1);

          if (ownerOp) {
            const rodizioLeaveEntries = await loadTenantRodizioLeaveEntries(tx, tenantId);
            const availability = isOperatorAvailableForReturningClient({
              operator: ownerOp,
              rodizioEntries: rodizioLeaveEntries,
            });
            if (availability.available) {
              returningClientTarget = {
                conversationId: activeMeusConv.id,
                operator: ownerOp,
              };
            }
          }
        }
      }

      if (delayedMatchedDeal) {
        let enrichedAccountId = delayedMatchedDeal.accountId || accountId || null;
        if (mapped.company.name && !enrichedAccountId) {
          const newAccId = `acc-${Date.now()}-${randomUUID().slice(0, 6)}`;
          await tx.insert(crmAccounts).values({
            id: newAccId,
            tenantId,
            name: String(mapped.company.name),
            document: mapped.company.document ? String(mapped.company.document) : null,
            type: String(mapped.company.document || "").length === 11 ? "person" : "company",
            email: mapped.company.email ? String(mapped.company.email) : null,
            phone: mapped.company.phone ? normalizeCanonicalPhone(String(mapped.company.phone)) : null,
            customFields: (mapped.company.customFields as CustomFieldValues) || {},
            createdAt: new Date(),
            updatedAt: new Date(),
          });
          enrichedAccountId = newAccId;
        }
        if (enrichedAccountId && enrichedAccountId !== delayedMatchedDeal.accountId) {
          await tx
            .update(crmDeals)
            .set({ accountId: enrichedAccountId, updatedAt: new Date() })
            .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, delayedMatchedDeal.id)));
        }
        deal = { id: delayedMatchedDeal.id, accountId: enrichedAccountId };
        webhookDealJobs.push({
          event: "deal.updated",
          dealId: delayedMatchedDeal.id,
          title: delayedMatchedDeal.title,
          pipelineId: delayedMatchedDeal.pipelineId,
          stageId: delayedMatchedDeal.stageId,
          status: delayedMatchedDeal.status,
          value: delayedMatchedDeal.value,
          operatorId: delayedMatchedDeal.operatorId,
          accountId: enrichedAccountId,
          contactId: contact.id,
          source: delayedMatchedDeal.source,
          campaign: delayedMatchedDeal.campaign,
          origin: "rd_to_wa_auto_dedup",
          changedFields: ["source", "campaign", "utms"],
        });
        dealActionMessage =
          "Webhook RD atrasado vinculado ao contato e card ativos do WhatsApp (Auditoria MKT — duplicação evitada).";
      } else if (returningClientTarget) {
        handledAsReturningClient = true;
        skipScheduledTemplate = true;
        const nowReturn = new Date();
        const ownerOp = returningClientTarget.operator;
        const activeConvId = returningClientTarget.conversationId;

        const [dealCtxRow] = await tx
          .select({ currentDealId: conversationDealContexts.currentDealId })
          .from(conversationDealContexts)
          .where(
            and(
              eq(conversationDealContexts.tenantId, tenantId),
              eq(conversationDealContexts.conversationId, activeConvId),
            ),
          )
          .limit(1);

        const activeConvLinks = await tx
          .select({ dealId: crmConversationDeals.dealId })
          .from(crmConversationDeals)
          .where(
            and(
              eq(crmConversationDeals.tenantId, tenantId),
              eq(crmConversationDeals.conversationId, activeConvId),
              eq(crmConversationDeals.isActive, true),
            ),
          );
        const linkedDealIdSet = new Set(activeConvLinks.map((l) => l.dealId));

        const contactDealLinks = await tx
          .select({ dealId: crmDealContacts.dealId })
          .from(crmDealContacts)
          .where(
            and(
              eq(crmDealContacts.tenantId, tenantId),
              eq(crmDealContacts.contactId, contact.id),
            ),
          );
        const candidateDealIds = Array.from(
          new Set([
            ...contactDealLinks.map((r) => r.dealId),
            ...activeConvLinks.map((r) => r.dealId),
            ...(dealCtxRow?.currentDealId ? [dealCtxRow.currentDealId] : []),
          ]),
        );

        const candidateDealRows: ReturningClientDealCandidate[] =
          candidateDealIds.length > 0
            ? (
                await tx
                  .select({
                    id: crmDeals.id,
                    title: crmDeals.title,
                    status: crmDeals.status,
                    pausedReason: crmDeals.pausedReason,
                    pipelineId: crmDeals.pipelineId,
                    stageId: crmDeals.stageId,
                    operatorId: crmDeals.operatorId,
                    accountId: crmDeals.accountId,
                    entryChannel: crmDeals.entryChannel,
                    source: crmDeals.source,
                    campaign: crmDeals.campaign,
                    utmSource: crmDeals.utmSource,
                    utmMedium: crmDeals.utmMedium,
                    utmCampaign: crmDeals.utmCampaign,
                    utmContent: crmDeals.utmContent,
                    utmTerm: crmDeals.utmTerm,
                    clickId: crmDeals.clickId,
                    landingPage: crmDeals.landingPage,
                    value: crmDeals.value,
                    lastActivityAt: crmDeals.lastActivityAt,
                    updatedAt: crmDeals.updatedAt,
                    createdAt: crmDeals.createdAt,
                  })
                  .from(crmDeals)
                  .where(
                    and(
                      eq(crmDeals.tenantId, tenantId),
                      inArray(crmDeals.id, candidateDealIds),
                    ),
                  )
              ).map((row) => ({
                ...row,
                isLinkedToConversation: linkedDealIdSet.has(row.id),
              }))
            : [];

        const returnDecision = selectReturningClientTargetDeal({
          ownerOperatorId: ownerOp.id,
          currentDealId: dealCtxRow?.currentDealId || null,
          deals: candidateDealRows,
        });

        let resolvedCompanyName: string | null = mapped.company.name
          ? String(mapped.company.name)
          : null;
        const lookupAccountId =
          (returnDecision.mode === "existing_open_deal"
            ? returnDecision.targetDeal.accountId
            : returnDecision.referenceDeal?.accountId) || accountId;
        if (!resolvedCompanyName && lookupAccountId) {
          const [accRow] = await tx
            .select({ name: crmAccounts.name, tradeName: crmAccounts.tradeName })
            .from(crmAccounts)
            .where(and(eq(crmAccounts.tenantId, tenantId), eq(crmAccounts.id, lookupAccountId)))
            .limit(1);
          resolvedCompanyName = accRow?.tradeName || accRow?.name || null;
        }

        if (returnDecision.mode === "existing_open_deal") {
          const openDeal = returnDecision.targetDeal;
          let enrichedAccountId = openDeal.accountId || accountId || null;
          if (mapped.company.name && !enrichedAccountId) {
            const newAccId = `acc-${Date.now()}-${randomUUID().slice(0, 6)}`;
            await tx.insert(crmAccounts).values({
              id: newAccId,
              tenantId,
              name: String(mapped.company.name),
              document: mapped.company.document ? String(mapped.company.document) : null,
              type: String(mapped.company.document || "").length === 11 ? "person" : "company",
              email: mapped.company.email ? String(mapped.company.email) : null,
              phone: mapped.company.phone
                ? normalizeCanonicalPhone(String(mapped.company.phone))
                : null,
              customFields: (mapped.company.customFields as CustomFieldValues) || {},
              createdAt: nowReturn,
              updatedAt: nowReturn,
            });
            enrichedAccountId = newAccId;
            if (!resolvedCompanyName) resolvedCompanyName = String(mapped.company.name);
          }

          // Preserva estritamente Fonte, Campanha, UTMs, Funil e Etapa originais do card em andamento
          await tx
            .update(crmDeals)
            .set({
              accountId: enrichedAccountId,
              ...(openDeal.operatorId ? {} : { operatorId: ownerOp.id }),
              lastActivityAt: nowReturn,
              updatedAt: nowReturn,
            })
            .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, openDeal.id)));

          if (!linkedDealIdSet.has(openDeal.id)) {
            await tx
              .insert(crmConversationDeals)
              .values({
                id: `cd-${Date.now()}-${randomUUID().slice(0, 8)}`,
                tenantId,
                conversationId: activeConvId,
                dealId: openDeal.id,
                origin: "crm",
                createdByOperatorId: null,
                isActive: true,
                createdAt: nowReturn,
              })
              .onConflictDoNothing();
          }

          const [pipeRow] = await tx
            .select({ name: crmPipelines.name })
            .from(crmPipelines)
            .where(and(eq(crmPipelines.tenantId, tenantId), eq(crmPipelines.id, openDeal.pipelineId)))
            .limit(1);

          const activityContent = buildReturningClientTaskAndNoteContent({
            mode: "existing_open_deal",
            clientName: contact.name,
            ownerOperatorName: ownerOp.name,
            flowName: settings.name,
            conversionLabel: conversionPointLabel,
            incomingSource: rdCaptureSource,
            incomingCampaign: rdCaptureCampaign,
            incomingLandingPage: detailedUtm.landingPage,
            incomingInitialNote: mapped.deal.initialNote ? String(mapped.deal.initialNote) : null,
            preservedSource: openDeal.source,
            preservedCampaign: openDeal.campaign,
            now: nowReturn,
          });

          const returnTaskId = `act-rdret-task-${Date.now()}-${randomUUID().slice(0, 6)}`;
          const returnNoteId = `act-rdret-note-${Date.now()}-${randomUUID().slice(0, 6)}`;

          await tx.insert(crmDealActivities).values([
            {
              id: returnTaskId,
              tenantId,
              dealId: openDeal.id,
              conversationId: activeConvId,
              type: "task",
              title: activityContent.taskTitle,
              description: activityContent.taskDescription,
              status: "pending",
              dueDate: activityContent.taskDueDate,
              operatorId: null,
              assignedToOperatorId: ownerOp.id,
              assignedToOperatorIds: [ownerOp.id],
              createdAt: nowReturn,
              updatedAt: nowReturn,
            },
            {
              id: returnNoteId,
              tenantId,
              dealId: openDeal.id,
              conversationId: activeConvId,
              type: "note",
              title: activityContent.noteTitle,
              description: activityContent.noteDescription,
              status: "completed",
              completedAt: nowReturn,
              isPinned: true,
              pinnedAt: nowReturn,
              pinnedByOperatorId: null,
              operatorId: null,
              assignedToOperatorId: ownerOp.id,
              createdAt: nowReturn,
              updatedAt: nowReturn,
            },
          ]);

          await tx.insert(crmDealEvents).values({
            id: `ev-rd-ret-${Date.now()}-${randomUUID().slice(0, 6)}`,
            tenantId,
            dealId: openDeal.id,
            eventType: "note_added",
            operatorId: null,
            actorType: "system",
            sourceChannel: "webhook",
            actorName: "RD Marketing",
            metadata: {
              origin: RD_RETURNING_CLIENT_ORIGIN,
              actorType: "rd_marketing",
              actorName: "RD Marketing",
              sourceChannel: "webhook",
              excludeFromRodizio: true,
              flowId: flow.id,
              conversionLabel: activityContent.conversionLabel,
              incomingSource: rdCaptureSource,
              incomingCampaign: rdCaptureCampaign,
              taskId: returnTaskId,
              noteId: returnNoteId,
              text: activityContent.noteDescription,
            },
            createdAt: nowReturn,
          });

          deal = { id: openDeal.id, accountId: enrichedAccountId };
          webhookDealJobs.push({
            event: "deal.updated",
            dealId: openDeal.id,
            title: openDeal.title,
            pipelineId: openDeal.pipelineId,
            stageId: openDeal.stageId,
            status: openDeal.status,
            value: openDeal.value || null,
            operatorId: openDeal.operatorId || ownerOp.id,
            accountId: enrichedAccountId,
            contactId: contact.id,
            source: openDeal.source,
            campaign: openDeal.campaign,
            origin: RD_RETURNING_CLIENT_ORIGIN,
            changedFields: ["lastActivityAt"],
          });
          returningClientAlerts.push({
            tenantId,
            operatorId: ownerOp.id,
            operatorName: ownerOp.name,
            conversationId: activeConvId,
            clientName: contact.name,
            company: resolvedCompanyName,
            targetFunnel: pipeRow?.name || null,
            dealId: openDeal.id,
            dealTitle: openDeal.title,
            taskId: returnTaskId,
            taskTitle: activityContent.taskTitle,
            conversionLabel: activityContent.conversionLabel,
            returnedDealMode: "existing_open_deal",
            receiptId: receipt.id,
            incomingSource: rdCaptureSource,
            incomingCampaign: rdCaptureCampaign,
            preservedSource: openDeal.source,
            preservedCampaign: openDeal.campaign,
          });
          dealActionMessage = `Cliente retornou via RD com atendimento ativo em Meus (${ownerOp.name}): tarefa, observação fixada e alerta registrados no card em andamento (fonte/campanha preservadas; +0 no rodízio).`;
        } else {
          // Card anterior está perdido/ganho/pausado (ou inexistente) -> cria novo card em CWR -> ATENDER para o dono do chat
          const refDeal = returnDecision.referenceDeal;
          const destination = await resolveReturningClientNewDealDestination(tx, tenantId, {
            pipelineId: settings.pipelineId,
            stageId: settings.stageId,
          });
          const preservedAttr = resolvePreservedReturningClientAttribution({
            referenceDeal: refDeal,
            contact,
            incoming: {
              source: dealSource,
              campaign: mapped.deal.campaign ? String(mapped.deal.campaign) : null,
              utmSource: detailedUtm.utmSource,
              utmMedium: detailedUtm.utmMedium,
              utmCampaign: detailedUtm.utmCampaign,
              utmContent: detailedUtm.utmContent,
              utmTerm: detailedUtm.utmTerm,
              clickId: detailedUtm.clickId,
              landingPage: detailedUtm.landingPage,
            },
          });

          const targetAccountIdForNew = refDeal?.accountId || accountId || null;
          const newDealTitle =
            String(mapped.deal.title || refDeal?.title || contact.name || "Retorno RD").trim();

          const createdReturningDeal = await crmService.createDeal(
            tenantId,
            null,
            {
              title: newDealTitle,
              marketingOrigin: true,
              preserveExplicitAttribution: true,
              excludeFromRodizio: true,
              createdOrigin: RD_RETURNING_CLIENT_ORIGIN,
              originDealId: refDeal?.id || null,
              pipelineId: destination.pipelineId,
              stageId: destination.stageId,
              operatorId: ownerOp.id,
              contactId: contact.id,
              conversationId: activeConvId,
              accountId: targetAccountIdForNew,
              account:
                mapped.company.name && !targetAccountIdForNew
                  ? {
                      name: String(mapped.company.name),
                      document: mapped.company.document ? String(mapped.company.document) : null,
                      type:
                        String(mapped.company.document || "").length === 11 ? "person" : "company",
                      email: mapped.company.email ? String(mapped.company.email) : null,
                      phone: mapped.company.phone ? String(mapped.company.phone) : null,
                      customFields: mapped.company.customFields as CustomFieldValues,
                    }
                  : null,
              source: preservedAttr.source || undefined,
              campaign: preservedAttr.campaign || undefined,
              entryChannel: preservedAttr.entryChannel,
              utmSource: preservedAttr.utmSource,
              utmMedium: preservedAttr.utmMedium,
              utmCampaign: preservedAttr.utmCampaign,
              utmContent: preservedAttr.utmContent,
              utmTerm: preservedAttr.utmTerm,
              clickId: preservedAttr.clickId,
              landingPage: preservedAttr.landingPage,
              value: mapped.deal.value ? String(mapped.deal.value) : null,
              initialNote: null,
              customFields: mapped.deal.customFields as CustomFieldValues,
            },
            tx,
          );

          await tx
            .insert(conversationDealContexts)
            .values({
              tenantId,
              conversationId: activeConvId,
              currentDealId: createdReturningDeal.id,
              previousDealId: dealCtxRow?.currentDealId || refDeal?.id || null,
              selectionRequired: false,
              version: 1,
              updatedAt: nowReturn,
            })
            .onConflictDoUpdate({
              target: conversationDealContexts.conversationId,
              set: {
                currentDealId: createdReturningDeal.id,
                previousDealId: dealCtxRow?.currentDealId || refDeal?.id || null,
                selectionRequired: false,
                version: sql`${conversationDealContexts.version} + 1`,
                updatedAt: nowReturn,
              },
            });

          const destinationLabel =
            [destination.pipelineName, destination.stageName].filter(Boolean).join(" → ") ||
            "FUNIL CWR → ATENDER";

          const activityContent = buildReturningClientTaskAndNoteContent({
            mode: "new_deal_created",
            clientName: contact.name,
            ownerOperatorName: ownerOp.name,
            flowName: settings.name,
            conversionLabel: conversionPointLabel,
            incomingSource: rdCaptureSource,
            incomingCampaign: rdCaptureCampaign,
            incomingLandingPage: detailedUtm.landingPage,
            incomingInitialNote: mapped.deal.initialNote ? String(mapped.deal.initialNote) : null,
            preservedSource: createdReturningDeal.source,
            preservedCampaign: createdReturningDeal.campaign,
            previousDeal: refDeal ? { title: refDeal.title, status: refDeal.status } : null,
            destinationLabel,
            now: nowReturn,
          });

          const returnTaskId = `act-rdret-task-${Date.now()}-${randomUUID().slice(0, 6)}`;
          const returnNoteId = `act-rdret-note-${Date.now()}-${randomUUID().slice(0, 6)}`;

          await tx.insert(crmDealActivities).values([
            {
              id: returnTaskId,
              tenantId,
              dealId: createdReturningDeal.id,
              conversationId: activeConvId,
              type: "task",
              title: activityContent.taskTitle,
              description: activityContent.taskDescription,
              status: "pending",
              dueDate: activityContent.taskDueDate,
              operatorId: null,
              assignedToOperatorId: ownerOp.id,
              assignedToOperatorIds: [ownerOp.id],
              createdAt: nowReturn,
              updatedAt: nowReturn,
            },
            {
              id: returnNoteId,
              tenantId,
              dealId: createdReturningDeal.id,
              conversationId: activeConvId,
              type: "note",
              title: activityContent.noteTitle,
              description: activityContent.noteDescription,
              status: "completed",
              completedAt: nowReturn,
              isPinned: true,
              pinnedAt: nowReturn,
              pinnedByOperatorId: null,
              operatorId: null,
              assignedToOperatorId: ownerOp.id,
              createdAt: nowReturn,
              updatedAt: nowReturn,
            },
          ]);

          deal = { id: createdReturningDeal.id, accountId: createdReturningDeal.accountId };
          webhookDealJobs.push({
            event: "deal.created",
            dealId: createdReturningDeal.id,
            title: createdReturningDeal.title,
            pipelineId: createdReturningDeal.pipelineId,
            stageId: createdReturningDeal.stageId,
            status: createdReturningDeal.status,
            value: createdReturningDeal.value,
            operatorId: createdReturningDeal.operatorId,
            accountId: createdReturningDeal.accountId,
            contactId: contact.id,
            source: createdReturningDeal.source,
            campaign: createdReturningDeal.campaign,
            origin: RD_RETURNING_CLIENT_ORIGIN,
          });
          returningClientAlerts.push({
            tenantId,
            operatorId: ownerOp.id,
            operatorName: ownerOp.name,
            conversationId: activeConvId,
            clientName: contact.name,
            company: resolvedCompanyName,
            targetFunnel: destinationLabel,
            dealId: createdReturningDeal.id,
            dealTitle: createdReturningDeal.title,
            taskId: returnTaskId,
            taskTitle: activityContent.taskTitle,
            conversionLabel: activityContent.conversionLabel,
            returnedDealMode: "new_deal_created",
            receiptId: receipt.id,
            incomingSource: rdCaptureSource,
            incomingCampaign: rdCaptureCampaign,
            preservedSource: createdReturningDeal.source,
            preservedCampaign: createdReturningDeal.campaign,
            previousDealSummary: refDeal ? `${refDeal.title} (${refDeal.status})` : null,
          });
          dealActionMessage = `Cliente retornou via RD com atendimento ativo em Meus (${ownerOp.name}) e sem card em andamento: novo card criado em ${destinationLabel} com fonte/campanha preservadas (+0 no rodízio).`;
        }
      } else if (existingSdrDealRow?.deal) {
        const existingDeal = existingSdrDealRow.deal;
        let enrichedAccountId = existingDeal.accountId || accountId || null;
        if (mapped.company.name && !enrichedAccountId) {
          const newAccId = `acc-${Date.now()}-${randomUUID().slice(0, 6)}`;
          await tx.insert(crmAccounts).values({
            id: newAccId,
            tenantId,
            name: String(mapped.company.name),
            document: mapped.company.document ? String(mapped.company.document) : null,
            type: String(mapped.company.document || "").length === 11 ? "person" : "company",
            email: mapped.company.email ? String(mapped.company.email) : null,
            phone: mapped.company.phone ? normalizeCanonicalPhone(String(mapped.company.phone)) : null,
            customFields: (mapped.company.customFields as CustomFieldValues) || {},
            createdAt: new Date(),
            updatedAt: new Date(),
          });
          enrichedAccountId = newAccId;
        }

        const existingTitleClean = String(existingDeal.title || "").trim();
        const isWeakTitle =
          !existingTitleClean ||
          existingTitleClean.length <= 2 ||
          /^(cliente|contato|lead|whatsapp|lead whatsapp|contato whatsapp|\.+)$/i.test(
            existingTitleClean,
          ) ||
          /^\+?\d{8,20}$/.test(existingTitleClean.replace(/[\s().-]/g, ""));
        const incomingTitle = String(mapped.deal.title || "").trim();
        const mergedCustomFields: Record<string, unknown> = {
          ...((existingDeal.customFields as Record<string, unknown>) || {}),
        };
        for (const [cfKey, cfVal] of Object.entries(
          (mapped.deal.customFields as Record<string, unknown>) || {},
        )) {
          if (
            mergedCustomFields[cfKey] === undefined ||
            mergedCustomFields[cfKey] === null ||
            mergedCustomFields[cfKey] === ""
          ) {
            mergedCustomFields[cfKey] = cfVal;
          }
        }

        const nowEnrich = new Date();
        await tx
          .update(crmDeals)
          .set({
            title: isWeakTitle && incomingTitle ? incomingTitle : existingDeal.title,
            accountId: enrichedAccountId,
            operatorId: existingDeal.operatorId || settings.operatorId,
            entryChannel: "rd_webhook",
            source: dealSource || existingDeal.source,
            campaign: mapped.deal.campaign ? String(mapped.deal.campaign) : existingDeal.campaign,
            utmSource: detailedUtm.utmSource || existingDeal.utmSource,
            utmMedium: detailedUtm.utmMedium || existingDeal.utmMedium,
            utmCampaign: detailedUtm.utmCampaign || existingDeal.utmCampaign,
            utmContent: detailedUtm.utmContent || existingDeal.utmContent,
            utmTerm: detailedUtm.utmTerm || existingDeal.utmTerm,
            clickId: detailedUtm.clickId || existingDeal.clickId,
            landingPage: detailedUtm.landingPage || existingDeal.landingPage,
            value: existingDeal.value || (mapped.deal.value ? String(mapped.deal.value) : null),
            customFields: mergedCustomFields,
            version: sql`${crmDeals.version} + 1`,
            lastActivityAt: nowEnrich,
            updatedAt: nowEnrich,
          })
          .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, existingDeal.id)));

        await tx.insert(crmDealEvents).values({
          id: `ev-rd-merge-${Date.now()}-${randomUUID().slice(0, 6)}`,
          tenantId,
          dealId: existingDeal.id,
          eventType: "note_added",
          operatorId: null,
          actorType: "system",
          sourceChannel: "webhook",
          actorName: "RD Marketing",
          metadata: {
            origin: "rd_webhook_dedup_sdr",
            actorType: "rd_marketing",
            actorName: "RD Marketing",
            sourceChannel: "webhook",
            flowId: flow.id,
            text:
              (mapped.deal.initialNote ? `${String(mapped.deal.initialNote)}\n` : "") +
              `Lead RD Marketing vinculado ao card já aberto pelo atendimento WhatsApp/SDR (evitada duplicação).`,
          },
          createdAt: nowEnrich,
        });

        deal = { id: existingDeal.id, accountId: enrichedAccountId };
        webhookDealJobs.push({
          event: "deal.updated",
          dealId: existingDeal.id,
          title: isWeakTitle && incomingTitle ? incomingTitle : existingDeal.title,
          pipelineId: existingDeal.pipelineId,
          stageId: existingDeal.stageId,
          status: existingDeal.status,
          value: existingDeal.value || (mapped.deal.value ? String(mapped.deal.value) : null),
          operatorId: existingDeal.operatorId || settings.operatorId,
          accountId: enrichedAccountId,
          contactId: contact.id,
          source: dealSource || existingDeal.source,
          campaign: mapped.deal.campaign ? String(mapped.deal.campaign) : existingDeal.campaign,
          origin: "rd_webhook_dedup_sdr",
          changedFields: ["source", "campaign", "customFields"],
        });
        dealActionMessage =
          "Contato vinculado ao card já aberto no funil pelo WhatsApp/SDR (duplicação evitada e dados RD enriquecidos).";
      } else {
        const createdRdDeal = await crmService.createDeal(
          tenantId,
          null,
          {
            title: String(mapped.deal.title),
            marketingOrigin: true,
            pipelineId: settings.pipelineId,
            stageId: settings.stageId,
            operatorId: settings.operatorId,
            contactId: contact.id,
            accountId,
            account:
              mapped.company.name && !accountId
                ? {
                    name: String(mapped.company.name),
                    document: mapped.company.document ? String(mapped.company.document) : null,
                    type: String(mapped.company.document || "").length === 11 ? "person" : "company",
                    email: mapped.company.email ? String(mapped.company.email) : null,
                    phone: mapped.company.phone ? String(mapped.company.phone) : null,
                    customFields: mapped.company.customFields as CustomFieldValues,
                  }
                : null,
            source: dealSource,
            campaign: mapped.deal.campaign ? String(mapped.deal.campaign) : undefined,
            entryChannel: "rd_webhook",
            utmSource: detailedUtm.utmSource,
            utmMedium: detailedUtm.utmMedium,
            utmCampaign: detailedUtm.utmCampaign,
            utmContent: detailedUtm.utmContent,
            utmTerm: detailedUtm.utmTerm,
            clickId: detailedUtm.clickId,
            landingPage: detailedUtm.landingPage,
            value: mapped.deal.value ? String(mapped.deal.value) : null,
            initialNote: mapped.deal.initialNote ? String(mapped.deal.initialNote) : null,
            customFields: mapped.deal.customFields as CustomFieldValues,
          },
          tx,
        );
        deal = createdRdDeal;
        webhookDealJobs.push({
          event: "deal.created",
          dealId: createdRdDeal.id,
          title: createdRdDeal.title,
          pipelineId: createdRdDeal.pipelineId,
          stageId: createdRdDeal.stageId,
          status: createdRdDeal.status,
          value: createdRdDeal.value,
          operatorId: createdRdDeal.operatorId,
          accountId: createdRdDeal.accountId,
          contactId: contact.id,
          source: createdRdDeal.source,
          campaign: createdRdDeal.campaign,
          origin: "rd_marketing",
        });

        // Se o contato já possui conversa ativa em automação onde o SDR já respondeu, vincula o card e avança para CONTATANDO
        const [activeAutoConv] = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.tenantId, tenantId),
              eq(conversations.contactId, contact.id),
              eq(conversations.queueState, "automacao"),
            ),
          )
          .orderBy(desc(conversations.lastMessageTime), desc(conversations.createdAt))
          .limit(1);

        if (activeAutoConv) {
          await tx
            .insert(crmConversationDeals)
            .values({
              id: `cd-${Date.now()}-${randomUUID().slice(0, 8)}`,
              tenantId,
              conversationId: activeAutoConv.id,
              dealId: deal.id,
              origin: "crm",
              createdByOperatorId: settings.operatorId || null,
              isActive: true,
              createdAt: new Date(),
            })
            .onConflictDoNothing();

          const [botMsg] = await tx
            .select({ id: messages.id })
            .from(messages)
            .where(
              and(
                eq(messages.tenantId, tenantId),
                eq(messages.conversationId, activeAutoConv.id),
                eq(messages.senderType, "bot"),
              ),
            )
            .limit(1);

          if (botMsg) {
            await ensureCwrDealOnContacting(tx, {
              tenantId,
              conversationId: activeAutoConv.id,
              contactId: contact.id,
              dealIdHint: deal.id,
            });
          }
        }

        // Se o webhook RD atrasado casou com uma conversa WhatsApp que ainda não tinha deal, vincula o deal recém-criado
        if (delayedWaMatch?.matched && delayedWaMatch.conversationId) {
          await tx
            .insert(crmConversationDeals)
            .values({
              id: `cd-${Date.now()}-${randomUUID().slice(0, 8)}`,
              tenantId,
              conversationId: delayedWaMatch.conversationId,
              dealId: deal.id,
              origin: "crm",
              createdByOperatorId: settings.operatorId || null,
              isActive: true,
              createdAt: new Date(),
            })
            .onConflictDoNothing();
          if (delayedAttributionWebhookRef) {
            delayedAttributionWebhookRef.winnerDealId = deal.id;
          }
        }
      }
      if (deal.accountId && !contact.accountId)
        await tx
          .update(contacts)
          .set({ accountId: deal.accountId })
          .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contact.id)));
      await tx
        .update(rdMarketingReceipts)
        .set({ dealId: deal.id })
        .where(
          and(eq(rdMarketingReceipts.tenantId, tenantId), eq(rdMarketingReceipts.id, receipt.id)),
        );
      await tx.insert(rdMarketingLogs).values({
        id: randomUUID(),
        tenantId,
        flowId: flow.id,
        status: "created",
        dealId: deal.id,
        message: dealActionMessage,
      });

      // Persiste/atualiza captura indexada de conversão RD e vínculo com auditoria (savepoint isolado)
      try {
        await tx.transaction(async (sp) => {
          if (rdCapture) {
            await updateRdConversionCaptureLink(
              tenantId,
              rdCapture.id,
              { contactId: contact.id, dealId: deal.id },
              sp,
            );
            if (delayedWaMatch?.matched && delayedWaMatch.auditId && !delayedWaMatch.skipDealCreation) {
              await sp
                .update(marketingAttributionAudits)
                .set({ winnerDealId: deal.id, updatedAt: new Date() })
                .where(
                  and(
                    eq(marketingAttributionAudits.tenantId, tenantId),
                    eq(marketingAttributionAudits.id, delayedWaMatch.auditId),
                  ),
                );
            }
            if (delayedWaMatch?.pendingReviewAuditId) {
              await sp
                .update(marketingAttributionAudits)
                .set({
                  loserContactId: contact.id,
                  loserDealId: deal.id,
                  updatedAt: new Date(),
                })
                .where(
                  and(
                    eq(marketingAttributionAudits.tenantId, tenantId),
                    eq(marketingAttributionAudits.id, delayedWaMatch.pendingReviewAuditId),
                  ),
                );
            }
          } else if (matchedExactContact) {
            const auditSettings = await getMarketingAuditSettings(tenantId, sp);
            if (auditSettings.enabled && auditSettings.attributionEnabled) {
              const recorded = await recordRdConversionCapture(
                {
                  tenantId,
                  eventId: identityHash,
                  flowId: flow.id,
                  flowName: settings.name,
                  contactId: contact.id,
                  dealId: deal.id,
                  phone: mapped.contact.phone ? String(mapped.contact.phone) : null,
                  leadName: mapped.contact.name ? String(mapped.contact.name) : null,
                  email: mapped.contact.email ? String(mapped.contact.email) : null,
                  conversionOccurredAt,
                  conversionTimestampSource,
                  source: rdCaptureSource,
                  campaign: rdCaptureCampaign,
                  utms: {
                    utmSource: detailedUtm.utmSource,
                    utmMedium: detailedUtm.utmMedium,
                    utmCampaign: detailedUtm.utmCampaign,
                    utmContent: detailedUtm.utmContent,
                    utmTerm: detailedUtm.utmTerm,
                    clickId: detailedUtm.clickId,
                    landingPage: detailedUtm.landingPage,
                  },
                  clickId: detailedUtm.clickId,
                  landingPage: detailedUtm.landingPage,
                },
                sp,
              );
              if (recorded) {
                if (handledAsReturningClient && returningClientTarget) {
                  // Cliente já em atendimento ativo: registra captura como já vinculada sem sobrescrever fonte/campanha do card
                  await updateRdConversionCaptureLink(
                    tenantId,
                    recorded.id,
                    {
                      matchStatus: "auto_merged",
                      matchedConversationId: returningClientTarget.conversationId,
                    },
                    sp,
                  );
                } else {
                  // Reconcilia eventual auditoria WhatsApp pendente/phrase_only (ex.: frase ambígua Personnalité
                  // que chegou segundos antes do webhook RD para este mesmo contato)
                  const reconciled = await reconcileExactContactDelayedRdCapture(
                    {
                      tenantId,
                      contactId: contact.id,
                      dealId: deal.id,
                      capture: recorded,
                      attribution: {
                        entryChannel: "rd_webhook",
                        source: rdCaptureSource,
                        campaign: rdCaptureCampaign,
                        utmSource: detailedUtm.utmSource,
                        utmMedium: detailedUtm.utmMedium,
                        utmCampaign: detailedUtm.utmCampaign,
                        utmContent: detailedUtm.utmContent,
                        utmTerm: detailedUtm.utmTerm,
                        clickId: detailedUtm.clickId,
                        landingPage: detailedUtm.landingPage,
                      },
                      lookbackMinutes: auditSettings.delayedRdLookbackMinutes,
                    },
                    sp,
                  );
                  // Se já deduplicou por telefone exato com card SDR ativo e ainda não foi marcado, marca como casado
                  if (!reconciled.reconciledWaCaptureId && existingSdrDealRow?.deal) {
                    await updateRdConversionCaptureLink(
                      tenantId,
                      recorded.id,
                      { matchStatus: "auto_merged" },
                      sp,
                    );
                  }
                }
              }
            }
          }
        });
      } catch (capErr) {
        console.warn(
          "[RD Marketing/AuditoriaMKT] Aviso ao finalizar captura de conversão RD (savepoint revertido):",
          capErr,
        );
      }

      if (settings.whatsappTemplateId && !skipScheduledTemplate && contact.phone) {
        const delayCfg = resolveFlowTemplateDelay(settings);
        templateJobs.push({
          tenantId,
          flowId: flow.id,
          dealId: deal.id,
          contactId: contact.id,
          whatsappTemplateId: settings.whatsappTemplateId,
          clientName: contact.name,
          companyName: mapped.company.name ? String(mapped.company.name) : null,
          document: mapped.company.document ? String(mapped.company.document) : null,
          delayEnabled: delayCfg.enabled,
          delayMinutes: delayCfg.minutes,
        });
      }
      txOutcomes.push({ status: "created", dealId: deal.id });
    }
    return txOutcomes;
  });

  // Disparo pós-commit dos webhooks de saída (`deal.created` / `deal.updated` / `marketing.attribution_applied`)
  if (webhookDealJobs.length > 0 || attributionWebhookJobs.length > 0) {
    void import("../webhooks/dispatcher")
      .then(({ dispatchDealWebhook, dispatchMarketingAttributionWebhook }) => {
        for (const whJob of webhookDealJobs) {
          void dispatchDealWebhook(tenantId, whJob.event, {
            dealId: whJob.dealId,
            title: whJob.title,
            pipelineId: whJob.pipelineId,
            stageId: whJob.stageId,
            status: whJob.status,
            value: whJob.value,
            operatorId: whJob.operatorId,
            accountId: whJob.accountId,
            contactId: whJob.contactId,
            source: whJob.source,
            campaign: whJob.campaign,
            entryChannel: "rd_webhook",
            origin: whJob.origin,
            changedFields: whJob.changedFields,
          }).catch(() => {});
        }
        for (const attrJob of attributionWebhookJobs) {
          void dispatchMarketingAttributionWebhook(tenantId, attrJob).catch(() => {});
        }
      })
      .catch(() => {});
  }

  // Disparo pós-commit dos alertas pop-up `CLIENTE RETORNOU` para operadores em atendimento ativo
  for (const alertParams of returningClientAlerts) {
    try {
      await notifyOperatorReturningClient(alertParams);
    } catch (err) {
      console.error("[RD Marketing] Erro ao notificar retorno de cliente pós-commit:", err);
    }
  }

  // Disparo pós-commit do template WhatsApp pelo SDR (imediato ou agendado com atraso condicional)
  for (const job of templateJobs) {
    try {
      if (job.delayEnabled) {
        await scheduleRdSdrTemplatePostCommit(job);
      } else {
        await dispatchRdSdrTemplatePostCommit(job);
      }
    } catch (err) {
      console.error("[RD Marketing] Erro ao disparar/agendar template pós-commit:", err);
    }
  }

  return outcomes;
}

export async function listFlows(tenantId: string, origin?: string) {
  const [rawFlows, logs] = await Promise.all([
    db
      .select({
        id: rdMarketingFlows.id,
        settings: rdMarketingFlows.settings,
        tokenEncrypted: rdMarketingFlows.tokenEncrypted,
      })
      .from(rdMarketingFlows)
      .where(eq(rdMarketingFlows.tenantId, tenantId))
      .orderBy(desc(rdMarketingFlows.createdAt)),
    db
      .select({
        id: rdMarketingLogs.id,
        flowId: rdMarketingLogs.flowId,
        status: rdMarketingLogs.status,
        dealId: rdMarketingLogs.dealId,
        message: rdMarketingLogs.message,
        createdAt: rdMarketingLogs.createdAt,
      })
      .from(rdMarketingLogs)
      .where(and(eq(rdMarketingLogs.tenantId, tenantId), ne(rdMarketingLogs.status, "diagnostic")))
      .orderBy(desc(rdMarketingLogs.createdAt))
      .limit(50),
  ]);
  const flows = rawFlows.map(({ id, settings, tokenEncrypted }) => {
    const token = decodeFlowWebhookToken(tenantId, tokenEncrypted);
    return {
      id,
      settings,
      webhookUrl: token && origin ? buildFlowWebhookUrl(origin, token) : null,
    };
  });
  return { flows, logs };
}
