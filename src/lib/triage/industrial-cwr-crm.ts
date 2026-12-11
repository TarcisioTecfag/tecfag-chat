import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  contacts,
  crmAccounts,
  crmConversationDeals,
  crmDealActivities,
  crmDealContacts,
  crmDealEvents,
  crmDeals,
  crmPipelines,
  crmStages,
  messages,
} from "../../db/schema";
import { getAiPersona } from "../ai-persona";
import { ensureCatalogOption } from "../crm/catalogs";
import { resolveServiceDealInitializationInTx } from "../crm/service-deal-initializer";
import {
  getDefaultSiteCampaignLabel,
  isTestEntityTitle,
  loadDealSectorResolutionContext,
  resolveDealCurrentSector,
  resolveInheritedMarketingAttribution,
} from "../marketing/crm-attribution";
import {
  isCommercialClassificationPipeline,
  normalizeCwrLineLabel,
  resolveCwrCustomFieldRefs,
  writeDealCwrClassification,
  type CwrMachineLineLabel,
} from "../marketing/cwr-custom-fields";
import { getMarketingAuditSettings } from "../marketing/marketing-audit-settings";
import {
  ensureLocalCrmDealBeforeTransfer,
  LEAD_TRANSFER_TASK_TITLE,
} from "../valentina/sdr-crm-local";
import { normalizeTriageText } from "./industrial-policy";
import type { IndustrialDatabase, IndustrialTransaction } from "./industrial-rodizio-store";

export interface CwrPipelineInfo {
  pipelineId: string;
  pipelineName: string;
  prospectsStageId: string | null;
  contatarStageId: string | null;
  contatandoStageId: string | null;
}

export async function resolveCwrPipelineAndStages(
  tx: IndustrialDatabase | IndustrialTransaction,
  tenantId: string,
): Promise<CwrPipelineInfo | null> {
  const pipelines = await tx
    .select({ id: crmPipelines.id, name: crmPipelines.name })
    .from(crmPipelines)
    .where(eq(crmPipelines.tenantId, tenantId))
    .orderBy(asc(crmPipelines.orderIndex));

  const cwr =
    pipelines.find((p) => normalizeTriageText(p.name) === "funil cwr") ||
    pipelines.find((p) => normalizeTriageText(p.name).includes("cwr"));

  if (!cwr) return null;

  const stages = await tx
    .select({ id: crmStages.id, name: crmStages.name, orderIndex: crmStages.orderIndex })
    .from(crmStages)
    .where(and(eq(crmStages.tenantId, tenantId), eq(crmStages.pipelineId, cwr.id)))
    .orderBy(asc(crmStages.orderIndex));

  const findStage = (target: string) =>
    stages.find((s) => normalizeTriageText(s.name) === target)?.id || null;

  return {
    pipelineId: cwr.id,
    pipelineName: cwr.name,
    prospectsStageId: findStage("prospects"),
    contatarStageId: findStage("contatar"),
    contatandoStageId: findStage("contatando"),
  };
}

function isPlaceholderName(raw?: string | null): boolean {
  const clean = (raw || "").trim();
  if (!clean) return true;
  if (
    /^(cliente|contato|visitante|lead|whatsapp|sem nome|cliente whatsapp|em reuni[aã]o|ocupado|ausente|nome privado|privado|\.+|-+)$/i.test(
      clean,
    )
  ) {
    return true;
  }
  return /^\+?\d{8,20}$/.test(clean.replace(/[\s().-]/g, ""));
}

async function ensureConversationDealLinkInTx(
  tx: IndustrialDatabase | IndustrialTransaction,
  tenantId: string,
  conversationId: string,
  dealId: string,
  origin: "auto_sdr" | "crm" | "chat" = "auto_sdr",
  createdByOperatorId: string | null = null,
) {
  const [existing] = await tx
    .select({ id: crmConversationDeals.id })
    .from(crmConversationDeals)
    .where(
      and(
        eq(crmConversationDeals.tenantId, tenantId),
        eq(crmConversationDeals.conversationId, conversationId),
        eq(crmConversationDeals.dealId, dealId),
        eq(crmConversationDeals.isActive, true),
      ),
    )
    .limit(1);

  if (existing) return;

  await tx
    .insert(crmConversationDeals)
    .values({
      id: `cd-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      conversationId,
      dealId,
      origin,
      createdByOperatorId,
      isActive: true,
      createdAt: new Date(),
    })
    .onConflictDoNothing();
}

async function ensureDealContactLinkInTx(
  tx: IndustrialDatabase | IndustrialTransaction,
  tenantId: string,
  dealId: string,
  contactId: string,
) {
  await tx
    .insert(crmDealContacts)
    .values({
      id: `dc-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      tenantId,
      dealId,
      contactId,
      role: "buyer",
      isPrimary: true,
      createdAt: new Date(),
    })
    .onConflictDoNothing();
}

export interface EnsureCwrContactingResult {
  ok: boolean;
  action: "moved_to_contacting" | "created_in_contacting" | "already_contacting" | "skipped";
  dealId?: string;
  dealTitle?: string;
  pipelineId?: string;
  stageId?: string;
  reason?: string;
}

export async function acquireCwrContactLock(
  tx: IndustrialDatabase | IndustrialTransaction,
  tenantId: string,
  contactId: string | null | undefined,
): Promise<void> {
  if (!contactId) return;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${`cwr_contact:${contactId}`}))`,
  );
}

/**
 * Garante o ciclo de vida no FUNIL CWR quando o Fagner envia o template (RD Marketing)
 * ou responde pela primeira vez a um cliente no WhatsApp:
 * - Usa pg_advisory_xact_lock por (tenantId, contactId) para eliminar corrida com o Webhook RD Marketing.
 * - Se já existe card aberto no CWR em `PROSPECTS` ou `CONTATAR`, move para `CONTATANDO`.
 * - Se já existe card aberto vinculado à conversa em outro funil, preserva sem duplicar.
 * - Se não existe nenhum card aberto vinculado, cria um novo card no `FUNIL CWR` já em `CONTATANDO`.
 */
export async function ensureCwrDealOnContacting(
  txOrDb: IndustrialDatabase | IndustrialTransaction,
  params: {
    tenantId: string;
    conversationId: string;
    contactId: string | null;
    clientName?: string | null;
    companyName?: string | null;
    dealIdHint?: string | null;
    actorName?: string | null;
    entryChannelOverride?: string | null;
    sourceOverride?: string | null;
    campaignOverride?: string | null;
    siteConversationId?: string | null;
    isSiteOriginated?: boolean;
    compatiblePipelineIdsForReuse?: string[] | null;
  },
): Promise<EnsureCwrContactingResult> {
  const runInTx = async (
    tx: IndustrialDatabase | IndustrialTransaction,
  ): Promise<EnsureCwrContactingResult> => {
    const { tenantId, conversationId, contactId } = params;
    await acquireCwrContactLock(tx, tenantId, contactId);
    const cwr = await resolveCwrPipelineAndStages(tx, tenantId);
    if (!cwr || !cwr.contatandoStageId) {
      return { ok: false, action: "skipped", reason: "cwr_pipeline_or_stage_not_found" };
    }

    const persona = getAiPersona(tenantId);
    const actorName = params.actorName || persona.name;
    const now = new Date();

    let targetDeal: typeof crmDeals.$inferSelect | null = null;
    let allLinkedOpenCwrDeals: Array<typeof crmDeals.$inferSelect> = [];

    if (params.dealIdHint) {
      const [hinted] = await tx
        .select()
        .from(crmDeals)
        .where(
          and(
            eq(crmDeals.tenantId, tenantId),
            eq(crmDeals.id, params.dealIdHint),
            eq(crmDeals.status, "open"),
          ),
        )
        .limit(1);
      if (hinted) targetDeal = hinted;
    }

    const linked = await tx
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
        ),
      )
      .orderBy(desc(crmDeals.updatedAt), desc(crmDeals.createdAt))
      .limit(10);

    allLinkedOpenCwrDeals = linked
      .map((row) => row.deal)
      .filter((d) => d.pipelineId === cwr.pipelineId);

    if (!targetDeal) {
      const compatibleIds = Array.isArray(params.compatiblePipelineIdsForReuse)
        ? new Set(params.compatiblePipelineIdsForReuse.filter(Boolean))
        : null;
      const compatibleLinked = compatibleIds
        ? linked.find((row) => row.deal.pipelineId === cwr.pipelineId || compatibleIds.has(row.deal.pipelineId))?.deal || null
        : linked[0]?.deal || null;
      targetDeal = allLinkedOpenCwrDeals[0] || compatibleLinked || null;
    }

    if (!targetDeal && contactId) {
      const contactDeals = await tx
        .select({ deal: crmDeals })
        .from(crmDealContacts)
        .innerJoin(
          crmDeals,
          and(eq(crmDeals.id, crmDealContacts.dealId), eq(crmDeals.tenantId, tenantId)),
        )
        .where(
          and(
            eq(crmDealContacts.tenantId, tenantId),
            eq(crmDealContacts.contactId, contactId),
            eq(crmDeals.pipelineId, cwr.pipelineId),
            eq(crmDeals.status, "open"),
          ),
        )
        .orderBy(desc(crmDeals.updatedAt), desc(crmDeals.createdAt))
        .limit(1);

      if (contactDeals[0]?.deal) {
        targetDeal = contactDeals[0].deal;
      }
    }

    if (targetDeal) {
      await ensureConversationDealLinkInTx(tx, tenantId, conversationId, targetDeal.id, "auto_sdr");
      if (contactId) {
        await ensureDealContactLinkInTx(tx, tenantId, targetDeal.id, contactId);
      }

      const movableFromStages = new Set(
        [cwr.prospectsStageId, cwr.contatarStageId].filter((id): id is string => Boolean(id)),
      );

      // Move TODOS os cards abertos do FUNIL CWR vinculados a esta conversa que ainda estejam em PROSPECTS/CONTATAR
      // (evita que leads com mais de 1 card vinculado fiquem com algum card preso em CONTATAR após mensagem do Fagner)
      const candidatesToMoveMap = new Map<string, typeof crmDeals.$inferSelect>();
      if (targetDeal.pipelineId === cwr.pipelineId && movableFromStages.has(targetDeal.stageId)) {
        candidatesToMoveMap.set(targetDeal.id, targetDeal);
      }
      for (const linkedCwr of allLinkedOpenCwrDeals) {
        if (movableFromStages.has(linkedCwr.stageId)) {
          candidatesToMoveMap.set(linkedCwr.id, linkedCwr);
        }
      }

      if (candidatesToMoveMap.size > 0) {
        for (const dealToMove of candidatesToMoveMap.values()) {
          const fromStageId = dealToMove.stageId;
          await tx
            .update(crmDeals)
            .set({
              stageId: cwr.contatandoStageId,
              version: sql`${crmDeals.version} + 1`,
              lastActivityAt: now,
              updatedAt: now,
            })
            .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, dealToMove.id)));

          await tx.insert(crmDealEvents).values({
            id: `ev-cwr-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
            tenantId,
            dealId: dealToMove.id,
            eventType: "stage_changed",
            fromStageId,
            toStageId: cwr.contatandoStageId,
            operatorId: null,
            metadata: {
              origin: "auto_sdr_cwr",
              actorName,
              actorType: "ai_sdr",
              conversationId,
              pipelineId: cwr.pipelineId,
              toStageName: "CONTATANDO",
            },
            createdAt: now,
          });
        }

        return {
          ok: true,
          action: "moved_to_contacting",
          dealId: targetDeal.id,
          dealTitle: targetDeal.title,
          pipelineId: cwr.pipelineId,
          stageId: cwr.contatandoStageId,
        };
      }

      return {
        ok: true,
        action: "already_contacting",
        dealId: targetDeal.id,
        dealTitle: targetDeal.title,
        pipelineId: targetDeal.pipelineId,
        stageId: targetDeal.stageId,
      };
    }

    // Nenhum card aberto vinculado: cria no FUNIL CWR já na etapa CONTATANDO
    let contactRow: typeof contacts.$inferSelect | null = null;
    if (contactId) {
      const [found] = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contactId)))
        .limit(1);
      contactRow = found || null;
    }

    const resolvedName =
      (!isPlaceholderName(params.clientName) ? params.clientName?.trim() : null) ||
      (!isPlaceholderName(contactRow?.name) ? contactRow?.name?.trim() : null) ||
      contactRow?.phone ||
      "Lead WhatsApp";
    const resolvedCompany =
      params.companyName && !isPlaceholderName(params.companyName)
        ? params.companyName.trim()
        : null;
    const dealTitle = resolvedCompany ? `${resolvedName} - ${resolvedCompany}` : resolvedName;
    const newDealId = `deal-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;

    const isSiteFlow = Boolean(
      params.isSiteOriginated ||
        params.siteConversationId ||
        params.entryChannelOverride === "livechat" ||
        params.entryChannelOverride === "site_chat",
    );
    const inheritedAttr = await resolveInheritedMarketingAttribution(tx, tenantId, {
      contactId,
      conversationId,
      siteConversationId: params.siteConversationId,
      isSiteOriginated: isSiteFlow,
      explicitEntryChannel: params.entryChannelOverride || contactRow?.entryChannel || "whatsapp",
      explicitSource: params.sourceOverride || null,
      explicitCampaign: params.campaignOverride || (isSiteFlow ? getDefaultSiteCampaignLabel(tenantId) : null),
    });

    const resolvedSource =
      inheritedAttr.source || (isSiteFlow ? "Tráfego Direto" : "WhatsApp");
    const resolvedCampaign =
      inheritedAttr.campaign || (isSiteFlow ? getDefaultSiteCampaignLabel(tenantId) : null);

    if (resolvedSource) {
      try {
        await ensureCatalogOption(tenantId, "source", resolvedSource, tx);
      } catch {
        // Ignora erro de catálogo em mocks parciais
      }
    }
    if (resolvedCampaign) {
      try {
        await ensureCatalogOption(tenantId, "campaign", resolvedCampaign, tx);
      } catch {
        // Ignora erro de catálogo em mocks parciais
      }
    }

    await tx.insert(crmDeals).values({
      id: newDealId,
      tenantId,
      title: dealTitle,
      accountId: contactRow?.accountId || null,
      pipelineId: cwr.pipelineId,
      stageId: cwr.contatandoStageId,
      originalPipelineId: cwr.pipelineId,
      status: "open",
      operatorId: null,
      entryChannel: inheritedAttr.entryChannel || params.entryChannelOverride || contactRow?.entryChannel || "whatsapp",
      source: resolvedSource,
      campaign: resolvedCampaign,
      utmSource: inheritedAttr.utmSource || null,
      utmMedium: inheritedAttr.utmMedium || null,
      utmCampaign: inheritedAttr.utmCampaign || null,
      utmContent: inheritedAttr.utmContent || null,
      utmTerm: inheritedAttr.utmTerm || null,
      clickId: inheritedAttr.clickId || null,
      landingPage: inheritedAttr.landingPage || null,
      sectorOrigin: "pre_venda",
      sectorCurrent: "pre_venda",
      isTest: isTestEntityTitle(dealTitle),
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });

    if (contactId) {
      await ensureDealContactLinkInTx(tx, tenantId, newDealId, contactId);
    }
    await ensureConversationDealLinkInTx(tx, tenantId, conversationId, newDealId, "auto_sdr");

    await tx.insert(crmDealEvents).values({
      id: `ev-cwr-create-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      tenantId,
      dealId: newDealId,
      eventType: "created",
      toStageId: cwr.contatandoStageId,
      toStatus: "open",
      operatorId: null,
      metadata: {
        origin: "auto_sdr_cwr",
        actorName,
        actorType: "ai_sdr",
        conversationId,
        pipelineId: cwr.pipelineId,
        stageName: "CONTATANDO",
      },
      createdAt: now,
    });

    return {
      ok: true,
      action: "created_in_contacting",
      dealId: newDealId,
      dealTitle,
      pipelineId: cwr.pipelineId,
      stageId: cwr.contatandoStageId,
    };
  };

  if (typeof (txOrDb as any).transaction === "function") {
    const res = await (txOrDb as IndustrialDatabase).transaction((innerTx) => runInTx(innerTx));
    if (res.ok && res.action === "created_in_contacting" && res.dealId && res.pipelineId && res.stageId) {
      void import("../webhooks/dispatcher")
        .then(({ dispatchDealWebhook }) =>
          dispatchDealWebhook(tenantId, "deal.created", {
            dealId: res.dealId!,
            title: res.dealTitle || "Lead WhatsApp",
            pipelineId: res.pipelineId!,
            stageId: res.stageId!,
            status: "open",
            operatorId: null,
            contactId: params.contactId ?? null,
            origin: "auto_sdr_cwr",
          }),
        )
        .catch(() => {});
    }
    return res;
  }
  return await runInTx(txOrDb);
}

/**
 * Encerra (marca como perdido) apenas eventual card CWR aberto que tenha sido criado
 * automaticamente pelo próprio SDR (`auto_sdr_cwr`) durante este mesmo ciclo de triagem
 * (por ex. se o contato mandou apenas "Oi" no 1º turno e só no 2º revelou ser currículo
 * ou fornecedor). NUNCA toca em cards de RD Marketing, outros funis ou com vendedor atribuído.
 */
export async function closeAutoCreatedCwrDealForNonLead(
  database: IndustrialDatabase,
  params: {
    tenantId: string;
    conversationId: string;
    flowStartedAt: Date;
    reason: string;
    actorName: string;
  },
): Promise<{ closedDealId: string | null }> {
  const { tenantId, conversationId, flowStartedAt, reason, actorName } = params;
  return database.transaction(async (tx) => {
    const cwr = await resolveCwrPipelineAndStages(tx, tenantId);
    if (!cwr) return { closedDealId: null };

    const linkedOpenCwr = await tx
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
          eq(crmDeals.pipelineId, cwr.pipelineId),
          eq(crmDeals.status, "open"),
        ),
      )
      .orderBy(desc(crmDeals.createdAt))
      .limit(5);

    const now = new Date();
    for (const row of linkedOpenCwr) {
      const deal = row.deal;
      if (deal.operatorId) continue;
      if (deal.createdAt && deal.createdAt.getTime() < flowStartedAt.getTime() - 60_000) continue;

      const [autoCreatedEv] = await tx
        .select({ id: crmDealEvents.id })
        .from(crmDealEvents)
        .where(
          and(
            eq(crmDealEvents.tenantId, tenantId),
            eq(crmDealEvents.dealId, deal.id),
            eq(crmDealEvents.eventType, "created"),
            sql`${crmDealEvents.metadata}->>'origin' = 'auto_sdr_cwr'`,
            sql`${crmDealEvents.metadata}->>'conversationId' = ${conversationId}`,
          ),
        )
        .limit(1);

      if (!autoCreatedEv) continue;

      await tx
        .update(crmDeals)
        .set({
          status: "lost",
          lossReason: reason,
          lostAt: now,
          closedAt: now,
          version: sql`${crmDeals.version} + 1`,
          updatedAt: now,
        })
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, deal.id)));

      await tx.insert(crmDealEvents).values({
        id: `ev-nonlead-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
        tenantId,
        dealId: deal.id,
        eventType: "status_changed",
        fromStatus: "open",
        toStatus: "lost",
        operatorId: null,
        metadata: {
          origin: "auto_sdr_non_lead_close",
          actorName,
          actorType: "ai_sdr",
          reason,
          conversationId,
        },
        createdAt: now,
      });

      return { closedDealId: deal.id };
    }

    return { closedDealId: null };
  });
}

export interface MoveDealOnSdrApprovalParams {
  tenantId: string;
  conversationId: string;
  contactId: string | null;
  contactPhone: string;
  dealIdHint?: string | null;
  targetPipelineId: string;
  targetStageId: string;
  targetOperatorId: string;
  targetOperatorName: string;
  targetFunnel: string;
  funnelStage?: string;
  clientName?: string | null;
  companyName?: string | null;
  collectedData?: Record<string, { value?: string; status?: string }> | null;
  semiPersonnalite?: CwrMachineLineLabel | string | null;
  machineOfInterest?: string | null;
  approvedByOperatorId: string | null;
  approvedByOperatorName: string;
  divergenceReasonCode?: string | null;
  divergenceReasonLabel?: string | null;
  divergenceNote?: string | null;
  formattedDivergenceReason?: string | null;
  divergedFields?: string[] | null;
}

export interface MoveDealOnSdrApprovalResult {
  dealId: string;
  dealTitle: string;
  action: "moved_existing" | "created_new" | "reused_within_3h";
  pipelineId: string;
  stageId: string;
  taskId: string | null;
  taskTitle: string | null;
}

/**
 * Na aprovação pelo SDR humano (Human-in-the-Loop):
 * - Se a conversa já possui um card aberto (ex.: no FUNIL CWR), MOVE esse card para o
 *   funil e etapa de destino aprovados, atribui o operador responsável e cria a tarefa
 *   "Responder o contato" + nota de triagem.
 * - Caso não exista card aberto vinculado, cria o novo card diretamente no funil/etapa aprovados.
 */
async function mirrorRecentApprovalNotesToDealInTx(
  tx: IndustrialTransaction,
  params: {
    tenantId: string;
    conversationId: string;
    dealId: string;
    personaName: string;
  },
) {
  try {
    const recentNotes = await tx
      .select({
        id: messages.id,
        content: messages.content,
        sentAt: messages.sentAt,
      })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, params.tenantId),
          eq(messages.conversationId, params.conversationId),
          eq(messages.isInternalNote, true),
          sql`${messages.id} LIKE 'note-fappr-%'`,
        ),
      )
      .orderBy(desc(messages.sentAt))
      .limit(3);

    for (const note of recentNotes) {
      const text = String(note.content || "").trim();
      if (!text) continue;
      const when = note.sentAt instanceof Date ? note.sentAt : new Date(note.sentAt || Date.now());
      await tx
        .insert(crmDealActivities)
        .values({
          id: `chat-${note.id}`,
          tenantId: params.tenantId,
          dealId: params.dealId,
          conversationId: params.conversationId,
          type: "note",
          title: `Resumo da Triagem — ${params.personaName}`,
          description: text,
          status: "completed",
          completedAt: when,
          createdAt: when,
          updatedAt: when,
          operatorId: null,
        })
        .onConflictDoNothing();
    }
  } catch (err) {
    console.warn("[IndustrialCwrCrm] Falha não-bloqueante ao espelhar nota de aprovação no card:", err);
  }
}

export async function moveDealOnSdrApproval(
  tx: IndustrialTransaction,
  params: MoveDealOnSdrApprovalParams,
): Promise<MoveDealOnSdrApprovalResult> {
  const {
    tenantId,
    conversationId,
    contactId,
    contactPhone,
    targetPipelineId,
    targetStageId,
    targetOperatorId,
    targetOperatorName,
    targetFunnel,
    approvedByOperatorId,
    approvedByOperatorName,
  } = params;

  const now = new Date();
  const persona = getAiPersona(tenantId);

  const cwr = await resolveCwrPipelineAndStages(tx, tenantId);

  // 1. Localizar card aberto existente da conversa (priorizando dealIdHint ou card no CWR)
  let existingDeal: typeof crmDeals.$inferSelect | null = null;

  if (params.dealIdHint) {
    const [hinted] = await tx
      .select()
      .from(crmDeals)
      .where(
        and(
          eq(crmDeals.tenantId, tenantId),
          eq(crmDeals.id, params.dealIdHint),
          eq(crmDeals.status, "open"),
        ),
      )
      .for("update")
      .limit(1);
    if (hinted) existingDeal = hinted;
  }

  if (!existingDeal) {
    const linkedDeals = await tx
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
        ),
      )
      .orderBy(desc(crmDeals.updatedAt), desc(crmDeals.createdAt))
      .limit(5);

    const candidate =
      (cwr ? linkedDeals.find((r) => r.deal.pipelineId === cwr.pipelineId)?.deal : null) ||
      linkedDeals[0]?.deal ||
      null;

    if (candidate) {
      const [locked] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, candidate.id)))
        .for("update")
        .limit(1);
      existingDeal = locked || null;
    }
  }

  if (!existingDeal && contactId && cwr) {
    const [cwrContactDeal] = await tx
      .select({ deal: crmDeals })
      .from(crmDealContacts)
      .innerJoin(
        crmDeals,
        and(eq(crmDeals.id, crmDealContacts.dealId), eq(crmDeals.tenantId, tenantId)),
      )
      .where(
        and(
          eq(crmDealContacts.tenantId, tenantId),
          eq(crmDealContacts.contactId, contactId),
          eq(crmDeals.pipelineId, cwr.pipelineId),
          eq(crmDeals.status, "open"),
        ),
      )
      .orderBy(desc(crmDeals.updatedAt), desc(crmDeals.createdAt))
      .limit(1);

    if (cwrContactDeal?.deal) {
      const [locked] = await tx
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, cwrContactDeal.deal.id)))
        .for("update")
        .limit(1);
      existingDeal = locked || null;
    }
  }

  // Normalizar dados coletados para nota/criação
  const normalizedCollected: Record<string, { value: string; status: "filled" | "pending" }> = {};
  for (const [k, entry] of Object.entries(params.collectedData || {})) {
    if (k.startsWith("_")) continue;
    const val = typeof entry?.value === "string" ? entry.value.trim() : "";
    if (val && !/^aguardando/i.test(val)) {
      normalizedCollected[k] = {
        value: val,
        status: entry?.status === "filled" ? "filled" : "pending",
      };
    }
  }

  const resolvedSemiPersonnalite: CwrMachineLineLabel | null =
    params.semiPersonnalite !== undefined
      ? normalizeCwrLineLabel(params.semiPersonnalite)
      : normalizeCwrLineLabel(
          normalizedCollected["SEMI - PERSONNALITÉ"]?.value ||
            normalizedCollected["SEMI - PERSONALITÉ"]?.value ||
            normalizedCollected["SEMI - PERSONNALITE"]?.value ||
            normalizedCollected["SEMI_PERSONNALITE"]?.value ||
            null,
        );
  const resolvedMachineOfInterest: string | null =
    params.machineOfInterest !== undefined
      ? (params.machineOfInterest ? String(params.machineOfInterest).trim() || null : null)
      : normalizedCollected["MÁQUINA DE INTERESSE"]?.value ||
        normalizedCollected["MAQUINA DE INTERESSE"]?.value ||
        normalizedCollected["MÁQUINA / PEÇA / INTERESSE"]?.value ||
        null;

  if (!existingDeal) {
    const created = await ensureLocalCrmDealBeforeTransfer(
      {
        tenantId,
        conversationId,
        contactId,
        contactPhone,
        clientName: params.clientName || undefined,
        companyName: params.companyName || undefined,
        targetOperatorId,
        targetOperatorName,
        targetFunnel,
        funnelStage: params.funnelStage || "Qualificação",
        collectedData: normalizedCollected,
        semiPersonnalite: resolvedSemiPersonnalite,
        machineOfInterest: resolvedMachineOfInterest,
        requireConfiguredPipeline: true,
        destination: {
          pipelineId: targetPipelineId,
          stageId: targetStageId,
        },
      },
      tx,
    );

    if (!created.success || !created.dealId) {
      throw new Error(created.error || "Não foi possível criar a negociação no funil de destino.");
    }

    if (params.formattedDivergenceReason || params.divergenceNote) {
      await tx.insert(crmDealEvents).values({
        id: `ev-appr-op-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
        tenantId,
        dealId: created.dealId,
        eventType: "operator_changed",
        operatorId: approvedByOperatorId,
        metadata: {
          origin: "sdr_human_approval",
          actorName: approvedByOperatorName,
          fromOperatorId: null,
          toOperatorId: targetOperatorId,
          toOperatorName: targetOperatorName,
          approvedByOperatorName,
          conversationId,
          ...(params.divergenceReasonCode ? { divergenceReasonCode: params.divergenceReasonCode } : {}),
          ...(params.divergenceReasonLabel ? { divergenceReasonLabel: params.divergenceReasonLabel } : {}),
          ...(params.divergenceNote ? { divergenceNote: params.divergenceNote } : {}),
          ...(params.formattedDivergenceReason ? { reason: params.formattedDivergenceReason } : {}),
          ...(Array.isArray(params.divergedFields) && params.divergedFields.length > 0
            ? { divergedFields: params.divergedFields }
            : {}),
        },
        createdAt: now,
      });
    }

    await mirrorRecentApprovalNotesToDealInTx(tx, {
      tenantId,
      conversationId,
      dealId: created.dealId,
      personaName: persona.name,
    });

    return {
      dealId: created.dealId,
      dealTitle: created.dealTitle,
      action: created.action,
      pipelineId: created.pipelineId || targetPipelineId,
      stageId: created.stageId || targetStageId,
      taskId: created.taskId || null,
      taskTitle: created.taskTitle || null,
    };
  }

  // 2. Mover o card existente para o funil + etapa de destino + operador responsável
  const fromPipelineId = existingDeal.pipelineId;
  const fromStageId = existingDeal.stageId;
  const fromOperatorId = existingDeal.operatorId;

  let resolvedAccountId = existingDeal.accountId;
  if (!resolvedAccountId && contactId) {
    const [cnt] = await tx
      .select({ accountId: contacts.accountId })
      .from(contacts)
      .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contactId)))
      .limit(1);
    if (cnt?.accountId) {
      const [acc] = await tx
        .select({ id: crmAccounts.id })
        .from(crmAccounts)
        .where(and(eq(crmAccounts.tenantId, tenantId), eq(crmAccounts.id, cnt.accountId)))
        .limit(1);
      if (acc) resolvedAccountId = acc.id;
    }
  }

  let nextTitle = existingDeal.title;
  if (isPlaceholderName(existingDeal.title)) {
    const candidateName = !isPlaceholderName(params.clientName) ? params.clientName?.trim() : null;
    const candidateCompany =
      params.companyName && !isPlaceholderName(params.companyName)
        ? params.companyName.trim()
        : null;
    if (candidateName && candidateCompany) {
      nextTitle = `${candidateName} - ${candidateCompany}`;
    } else if (candidateName) {
      nextTitle = candidateName;
    }
  }

  let nextSectorCurrent = existingDeal.sectorCurrent;
  try {
    const sectorCtx = await loadDealSectorResolutionContext(
      tx,
      tenantId,
      targetPipelineId,
      targetStageId,
      targetOperatorId,
    );
    const resolved = resolveDealCurrentSector({
      isTest: Boolean(existingDeal.isTest),
      pipelineId: targetPipelineId,
      pipelineName: sectorCtx.pipelineName,
      stageId: targetStageId,
      stageName: sectorCtx.stageName,
      operatorDivision: sectorCtx.operatorDivision,
      operatorSectorNames: sectorCtx.operatorSectorNames,
    });
    if (resolved) nextSectorCurrent = resolved;
  } catch {
    // Mantém setor atual se helper não conseguir resolver
  }

  // Modalidade Pós-Venda / Suporte Técnico: gera protocolo (#ATD-XXXX), prioridade e SLA inicial ao entrar em funil service
  const serviceInit = await resolveServiceDealInitializationInTx(tx, {
    tenantId,
    pipelineId: targetPipelineId,
    stageId: targetStageId,
    now,
    existingProtocolNumber: existingDeal.protocolNumber,
    existingServicePriority: existingDeal.servicePriority,
    existingSlaDueAt: existingDeal.slaDueAt,
    collectedData: params.collectedData,
    triageText: params.targetFunnel,
    dealStatus: existingDeal.status,
  });

  await tx
    .update(crmDeals)
    .set({
      title: nextTitle,
      accountId: resolvedAccountId,
      pipelineId: targetPipelineId,
      stageId: targetStageId,
      operatorId: targetOperatorId,
      sectorCurrent: nextSectorCurrent,
      ...serviceInit.patch,
      version: sql`${crmDeals.version} + 1`,
      lastActivityAt: now,
      updatedAt: now,
    })
    .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, existingDeal.id)));

  // Persistir (ou limpar) campos customizados CWR (SEMI - PERSONNALITÉ + MÁQUINA DE INTERESSE) no card movido:
  // Somente grava classificação em funis comerciais; se o card foi movido para funil não-comercial
  // (Peças, Suporte Técnico, Financeiro, Externo), limpa eventuais valores prévios e não classifica.
  if (
    persona.triagePolicy === "industrial" &&
    (params.semiPersonnalite !== undefined ||
      params.machineOfInterest !== undefined ||
      resolvedSemiPersonnalite ||
      resolvedMachineOfInterest)
  ) {
    try {
      const [mktSettings, existingRefs] = await Promise.all([
        getMarketingAuditSettings(tenantId, tx),
        resolveCwrCustomFieldRefs(tenantId, { executor: tx }),
      ]);
      const isCommercialTarget = isCommercialClassificationPipeline(targetPipelineId, existingRefs);
      const shouldPersist =
        Boolean(mktSettings.enabled && mktSettings.cwrClassificationEnabled) ||
        Boolean(existingRefs?.semiPersonnaliteField || existingRefs?.machineInterestField);

      if (shouldPersist) {
        const writePatch: {
          semiPersonnalite?: CwrMachineLineLabel | null;
          machineOfInterest?: string | null;
        } = {};

        if (!isCommercialTarget) {
          // Limpa eventuais campos CWR herdados de pré-triagem quando o card vai para funil não-comercial
          if (existingRefs?.semiPersonnaliteField || existingRefs?.machineInterestField) {
            writePatch.semiPersonnalite = null;
            writePatch.machineOfInterest = null;
          }
        } else {
          if (params.semiPersonnalite !== undefined) {
            writePatch.semiPersonnalite = resolvedSemiPersonnalite;
          } else if (resolvedSemiPersonnalite) {
            writePatch.semiPersonnalite = resolvedSemiPersonnalite;
          }
          if (params.machineOfInterest !== undefined) {
            writePatch.machineOfInterest = resolvedMachineOfInterest;
          } else if (resolvedMachineOfInterest) {
            writePatch.machineOfInterest = resolvedMachineOfInterest;
          }
        }

        if (Object.keys(writePatch).length > 0) {
          await writeDealCwrClassification(tenantId, existingDeal.id, writePatch, {
            tx,
            ensureFields:
              isCommercialTarget &&
              Boolean(mktSettings.enabled && mktSettings.cwrClassificationEnabled),
            operatorId: approvedByOperatorId,
            actorName: approvedByOperatorName || persona.name,
            origin: "sdr_hitl_approval",
          });
        }
      }
    } catch (cwrErr) {
      console.warn("[IndustrialCwrCrm] Falha não-bloqueante ao gravar campos CWR na aprovação:", cwrErr);
    }
  }

  await ensureConversationDealLinkInTx(
    tx,
    tenantId,
    conversationId,
    existingDeal.id,
    "auto_sdr",
    approvedByOperatorId,
  );
  if (contactId) {
    await ensureDealContactLinkInTx(tx, tenantId, existingDeal.id, contactId);
  }

  if (fromStageId !== targetStageId || fromPipelineId !== targetPipelineId) {
    await tx.insert(crmDealEvents).values({
      id: `ev-appr-stage-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      tenantId,
      dealId: existingDeal.id,
      eventType: "stage_changed",
      fromStageId,
      toStageId: targetStageId,
      operatorId: approvedByOperatorId,
      metadata: {
        origin: "sdr_human_approval",
        actorName: approvedByOperatorName,
        fromPipelineId,
        toPipelineId: targetPipelineId,
        targetFunnel,
        approvedByOperatorId,
        approvedByOperatorName,
        allocatedOperatorId: targetOperatorId,
        allocatedOperatorName: targetOperatorName,
        conversationId,
        ...(params.divergenceReasonCode ? { divergenceReasonCode: params.divergenceReasonCode } : {}),
        ...(params.divergenceReasonLabel ? { divergenceReasonLabel: params.divergenceReasonLabel } : {}),
        ...(params.divergenceNote ? { divergenceNote: params.divergenceNote } : {}),
        ...(params.formattedDivergenceReason ? { reason: params.formattedDivergenceReason } : {}),
        ...(Array.isArray(params.divergedFields) && params.divergedFields.length > 0
          ? { divergedFields: params.divergedFields }
          : {}),
      },
      createdAt: now,
    });
  }

  if (fromOperatorId !== targetOperatorId || params.formattedDivergenceReason) {
    await tx.insert(crmDealEvents).values({
      id: `ev-appr-op-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      tenantId,
      dealId: existingDeal.id,
      eventType: "operator_changed",
      operatorId: approvedByOperatorId,
      metadata: {
        origin: "sdr_human_approval",
        actorName: approvedByOperatorName,
        fromOperatorId,
        toOperatorId: targetOperatorId,
        toOperatorName: targetOperatorName,
        approvedByOperatorName,
        conversationId,
        ...(params.divergenceReasonCode ? { divergenceReasonCode: params.divergenceReasonCode } : {}),
        ...(params.divergenceReasonLabel ? { divergenceReasonLabel: params.divergenceReasonLabel } : {}),
        ...(params.divergenceNote ? { divergenceNote: params.divergenceNote } : {}),
        ...(params.formattedDivergenceReason ? { reason: params.formattedDivergenceReason } : {}),
        ...(Array.isArray(params.divergedFields) && params.divergedFields.length > 0
          ? { divergedFields: params.divergedFields }
          : {}),
      },
      createdAt: now,
    });
  }

  // Nota de resumo da triagem aprovada no card
  const filledLines = Object.entries(normalizedCollected)
    .filter(([, entry]) => entry.status === "filled" && entry.value)
    .map(([key, entry]) => `• ${key}: ${entry.value}`);

  const noteBody = [
    `Triagem realizada por ${persona.name} (IA) e aprovada por ${approvedByOperatorName}.`,
    `Destino aprovado: ${targetFunnel} • Responsável: ${targetOperatorName}`,
    ...(params.formattedDivergenceReason
      ? [`Justificativa de divergência SDR: ${params.formattedDivergenceReason}`]
      : params.divergenceNote
        ? [`Observação SDR: ${params.divergenceNote}`]
        : []),
    ...(filledLines.length > 0 ? ["", "Dados coletados:", ...filledLines] : []),
  ].join("\n");

  await tx.insert(crmDealActivities).values({
    id: `act-note-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
    tenantId,
    dealId: existingDeal.id,
    conversationId,
    type: "note",
    title: `Triagem ${persona.name} aprovada por ${approvedByOperatorName}`,
    description: noteBody,
    status: "completed",
    operatorId: approvedByOperatorId,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  // Garantir tarefa "Responder o contato" atribuída ao operador recebedor
  const taskDescription = [
    `Responder o contato ${params.clientName || nextTitle}${contactPhone ? ` (${contactPhone})` : ""} referente ao atendimento aprovado pelo SDR.`,
    `Setor / Funil: ${targetFunnel}`,
    `Responsável: ${targetOperatorName}`,
  ].join(" | ");

  const [existingTask] = await tx
    .select({ id: crmDealActivities.id })
    .from(crmDealActivities)
    .where(
      and(
        eq(crmDealActivities.tenantId, tenantId),
        eq(crmDealActivities.dealId, existingDeal.id),
        eq(crmDealActivities.type, "task"),
        eq(crmDealActivities.status, "pending"),
        eq(crmDealActivities.title, LEAD_TRANSFER_TASK_TITLE),
      ),
    )
    .limit(1);

  let taskId: string;
  if (existingTask) {
    taskId = existingTask.id;
    await tx
      .update(crmDealActivities)
      .set({
        conversationId,
        description: taskDescription,
        assignedToOperatorId: targetOperatorId,
        assignedToOperatorIds: [targetOperatorId],
        updatedAt: now,
      })
      .where(and(eq(crmDealActivities.tenantId, tenantId), eq(crmDealActivities.id, taskId)));
  } else {
    taskId = `act-task-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
    await tx.insert(crmDealActivities).values({
      id: taskId,
      tenantId,
      dealId: existingDeal.id,
      conversationId,
      type: "task",
      title: LEAD_TRANSFER_TASK_TITLE,
      description: taskDescription,
      status: "pending",
      dueDate: now,
      operatorId: approvedByOperatorId,
      assignedToOperatorId: targetOperatorId,
      assignedToOperatorIds: [targetOperatorId],
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  await mirrorRecentApprovalNotesToDealInTx(tx, {
    tenantId,
    conversationId,
    dealId: existingDeal.id,
    personaName: persona.name,
  });

  return {
    dealId: existingDeal.id,
    dealTitle: nextTitle,
    action: "moved_existing",
    pipelineId: targetPipelineId,
    stageId: targetStageId,
    taskId,
    taskTitle: LEAD_TRANSFER_TASK_TITLE,
  };
}

/**
 * Resolve múltiplos deals vinculados para enriquecer listagens sem N+1.
 */
export async function findActiveDealsByConversationIds(
  database: IndustrialDatabase,
  tenantId: string,
  conversationIds: string[],
) {
  if (!conversationIds.length) return new Map<string, { dealId: string; title: string; pipelineId: string; stageId: string; status: string }>();
  const rows = await database
    .select({
      conversationId: crmConversationDeals.conversationId,
      dealId: crmDeals.id,
      title: crmDeals.title,
      pipelineId: crmDeals.pipelineId,
      stageId: crmDeals.stageId,
      status: crmDeals.status,
    })
    .from(crmConversationDeals)
    .innerJoin(
      crmDeals,
      and(eq(crmDeals.id, crmConversationDeals.dealId), eq(crmDeals.tenantId, tenantId)),
    )
    .where(
      and(
        eq(crmConversationDeals.tenantId, tenantId),
        inArray(crmConversationDeals.conversationId, conversationIds),
        eq(crmConversationDeals.isActive, true),
      ),
    )
    .orderBy(desc(crmDeals.updatedAt));

  const map = new Map<string, { dealId: string; title: string; pipelineId: string; stageId: string; status: string }>();
  for (const row of rows) {
    if (!map.has(row.conversationId)) {
      map.set(row.conversationId, {
        dealId: row.dealId,
        title: row.title,
        pipelineId: row.pipelineId,
        stageId: row.stageId,
        status: row.status,
      });
    }
  }
  return map;
}

/**
 * Cria ou reutiliza o card no CRM exclusivamente quando o Fagner conclui a triagem no Site
 * e prossegue para o WhatsApp (disparo de template oficial Meta):
 * - Triagens comerciais (Máquinas, Personnalité, Peças, Análise SDR): cria/move no `FUNIL CWR → CONTATANDO`.
 * - Triagens de setores operacionais (Pós-Venda, Assistência/Suporte Técnico, Financeiro):
 *   cria/reutiliza diretamente no funil e etapa do respectivo setor (sem poluir o `FUNIL CWR`).
 */
export async function ensureSiteDealOnWhatsappHandoff(
  tx: IndustrialTransaction,
  params: {
    tenantId: string;
    whatsappConversationId: string;
    siteConversationId: string;
    contactId: string | null;
    destinationKey: string | null;
    targetPipelineId: string | null;
    targetStageId: string | null;
    operatorId?: string | null;
    clientName?: string | null;
    companyName?: string | null;
    actorName?: string | null;
    collectedData?: Record<string, { value?: string; status?: string } | string | null | undefined> | null;
  },
): Promise<EnsureCwrContactingResult> {
  const {
    tenantId,
    whatsappConversationId,
    siteConversationId,
    contactId,
    destinationKey,
    targetPipelineId,
    targetStageId,
  } = params;

  const normalizedKey = String(destinationKey || "").trim().toUpperCase();
  const isOperationalOwnFunnel =
    (normalizedKey === "FINANCEIRO" || normalizedKey === "3_AT" || normalizedKey === "POS_VENDA") &&
    Boolean(targetPipelineId && targetStageId);

  const defaultSiteCampaign = getDefaultSiteCampaignLabel(tenantId);

  if (!isOperationalOwnFunnel) {
    const cwrResult = await ensureCwrDealOnContacting(tx, {
      tenantId,
      conversationId: whatsappConversationId,
      siteConversationId,
      contactId,
      clientName: params.clientName,
      companyName: params.companyName,
      actorName: params.actorName,
      entryChannelOverride: "livechat",
      campaignOverride: defaultSiteCampaign,
      isSiteOriginated: true,
      compatiblePipelineIdsForReuse: targetPipelineId ? [targetPipelineId] : null,
    });
    if (cwrResult.dealId && siteConversationId) {
      await ensureConversationDealLinkInTx(tx, tenantId, siteConversationId, cwrResult.dealId, "auto_sdr");
    }
    return cwrResult;
  }

  await acquireCwrContactLock(tx, tenantId, contactId);
  const now = new Date();
  const persona = getAiPersona(tenantId);
  const actorName = params.actorName || persona.name;

  // Verifica se já existe card aberto nesse funil operacional para o contato/conversa
  let existingDeal: typeof crmDeals.$inferSelect | null = null;
  if (contactId) {
    const [byContact] = await tx
      .select({ deal: crmDeals })
      .from(crmDealContacts)
      .innerJoin(
        crmDeals,
        and(eq(crmDeals.id, crmDealContacts.dealId), eq(crmDeals.tenantId, tenantId)),
      )
      .where(
        and(
          eq(crmDealContacts.tenantId, tenantId),
          eq(crmDealContacts.contactId, contactId),
          eq(crmDeals.pipelineId, targetPipelineId!),
          eq(crmDeals.status, "open"),
        ),
      )
      .orderBy(desc(crmDeals.updatedAt), desc(crmDeals.createdAt))
      .limit(1);
    existingDeal = byContact?.deal || null;
  }

  if (existingDeal) {
    const existingServiceInit = await resolveServiceDealInitializationInTx(tx, {
      tenantId,
      pipelineId: existingDeal.pipelineId,
      stageId: existingDeal.stageId,
      now,
      existingProtocolNumber: existingDeal.protocolNumber,
      existingServicePriority: existingDeal.servicePriority,
      existingSlaDueAt: existingDeal.slaDueAt,
      collectedData: params.collectedData,
      triageText: normalizedKey,
      dealStatus: existingDeal.status,
    });
    if (Object.keys(existingServiceInit.patch).length > 0) {
      await tx
        .update(crmDeals)
        .set({
          ...existingServiceInit.patch,
          updatedAt: now,
        })
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, existingDeal.id)));
    }
    await ensureConversationDealLinkInTx(tx, tenantId, whatsappConversationId, existingDeal.id, "auto_sdr");
    if (siteConversationId) {
      await ensureConversationDealLinkInTx(tx, tenantId, siteConversationId, existingDeal.id, "auto_sdr");
    }
    if (contactId) {
      await ensureDealContactLinkInTx(tx, tenantId, existingDeal.id, contactId);
    }
    return {
      ok: true,
      action: "already_contacting",
      dealId: existingDeal.id,
      dealTitle: existingDeal.title,
      pipelineId: existingDeal.pipelineId,
      stageId: existingDeal.stageId,
    };
  }

  let contactRow: typeof contacts.$inferSelect | null = null;
  if (contactId) {
    const [found] = await tx
      .select()
      .from(contacts)
      .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contactId)))
      .limit(1);
    contactRow = found || null;
  }

  const resolvedName =
    (!isPlaceholderName(params.clientName) ? params.clientName?.trim() : null) ||
    (!isPlaceholderName(contactRow?.name) ? contactRow?.name?.trim() : null) ||
    contactRow?.phone ||
    "Lead Site";
  const resolvedCompany =
    params.companyName && !isPlaceholderName(params.companyName) ? params.companyName.trim() : null;
  const dealTitle = resolvedCompany ? `${resolvedName} - ${resolvedCompany}` : resolvedName;
  const newDealId = `deal-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;

  const assignedOperationalOperatorId = params.operatorId || null;
  const sectorCtx = await loadDealSectorResolutionContext(
    tx,
    tenantId,
    targetPipelineId!,
    targetStageId!,
    assignedOperationalOperatorId,
  );
  const resolvedSector = resolveDealCurrentSector({
    isTest: isTestEntityTitle(dealTitle),
    pipelineId: targetPipelineId!,
    pipelineName: sectorCtx.pipelineName,
    stageId: targetStageId!,
    stageName: sectorCtx.stageName,
    operatorDivision: sectorCtx.operatorDivision,
    operatorSectorNames: sectorCtx.operatorSectorNames,
    customFields: {},
  });

  const inheritedAttr = await resolveInheritedMarketingAttribution(tx, tenantId, {
    contactId,
    conversationId: whatsappConversationId,
    siteConversationId,
    isSiteOriginated: true,
    explicitEntryChannel: "livechat",
    explicitCampaign: defaultSiteCampaign,
  });
  const resolvedSource = inheritedAttr.source || "Tráfego Direto";
  const resolvedCampaign = inheritedAttr.campaign || defaultSiteCampaign;
  if (resolvedSource) {
    try {
      await ensureCatalogOption(tenantId, "source", resolvedSource, tx);
    } catch {
      // Ignora erro de catálogo em mocks parciais
    }
  }
  if (resolvedCampaign) {
    try {
      await ensureCatalogOption(tenantId, "campaign", resolvedCampaign, tx);
    } catch {
      // Ignora erro de catálogo em mocks parciais
    }
  }

  const siteServiceInit = await resolveServiceDealInitializationInTx(tx, {
    tenantId,
    pipelineId: targetPipelineId!,
    stageId: targetStageId!,
    now,
    collectedData: params.collectedData,
    triageText: normalizedKey,
    dealStatus: "open",
  });

  await tx.insert(crmDeals).values({
    id: newDealId,
    tenantId,
    title: dealTitle,
    accountId: contactRow?.accountId || null,
    pipelineId: targetPipelineId!,
    stageId: targetStageId!,
    originalPipelineId: targetPipelineId!,
    status: "open",
    operatorId: assignedOperationalOperatorId,
    entryChannel: "livechat",
    source: resolvedSource,
    campaign: resolvedCampaign,
    utmSource: inheritedAttr.utmSource || null,
    utmMedium: inheritedAttr.utmMedium || null,
    utmCampaign: inheritedAttr.utmCampaign || null,
    utmContent: inheritedAttr.utmContent || null,
    utmTerm: inheritedAttr.utmTerm || null,
    clickId: inheritedAttr.clickId || null,
    landingPage: inheritedAttr.landingPage || null,
    sectorOrigin: resolvedSector || "suporte_tecnico",
    sectorCurrent: resolvedSector || "suporte_tecnico",
    protocolNumber: siteServiceInit.protocolNumber,
    servicePriority: siteServiceInit.servicePriority,
    slaDueAt: siteServiceInit.slaDueAt,
    isTest: isTestEntityTitle(dealTitle),
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
  });

  if (contactId) {
    await ensureDealContactLinkInTx(tx, tenantId, newDealId, contactId);
  }
  await ensureConversationDealLinkInTx(tx, tenantId, whatsappConversationId, newDealId, "auto_sdr");
  if (siteConversationId) {
    await ensureConversationDealLinkInTx(tx, tenantId, siteConversationId, newDealId, "auto_sdr");
  }

  await tx.insert(crmDealEvents).values({
    id: `ev-site-wa-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
    tenantId,
    dealId: newDealId,
    eventType: "created",
    toStageId: targetStageId!,
    toStatus: "open",
    operatorId: null,
    metadata: {
      origin: "auto_site_whatsapp_handoff",
      actorName,
      actorType: "ai_sdr",
      siteConversationId,
      conversationId: whatsappConversationId,
      destinationKey: normalizedKey,
      pipelineId: targetPipelineId!,
    },
    createdAt: now,
  });

  return {
    ok: true,
    action: "created_in_contacting",
    dealId: newDealId,
    dealTitle,
    pipelineId: targetPipelineId!,
    stageId: targetStageId!,
  };
}
