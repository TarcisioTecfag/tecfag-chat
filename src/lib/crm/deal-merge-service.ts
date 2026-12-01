import crypto from "node:crypto";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  attendanceEvents,
  commercialDirectives,
  commercialEvidence,
  conversationDealContexts,
  crmActionHistory,
  crmActivityMessages,
  crmConversationDeals,
  crmDealActivities,
  crmDealContacts,
  crmDealEmails,
  crmDealEvents,
  crmDealFiles,
  crmDealProducts,
  crmDealQuestionnaires,
  crmDeals,
  crmProposals,
  rdMarketingCommercialOutbox,
  rdMarketingLogs,
  rdMarketingReceipts,
  rdMarketingScheduledTemplates,
  tasks,
} from "../../db/schema";
import { resolveAuditOrigin } from "../audit/audit-context";
import { isOperationalChannelLabel } from "../marketing/crm-attribution";
import { CrmNotFoundError, CrmValidationError } from "./crm-service";

export const MERGED_DEAL_TRASH_REASON = "Lixeira — Duplicata unificada (Auditoria MKT)";

export interface DealMergePreferredAttribution {
  entryChannel?: string | null;
  source?: string | null;
  campaign?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
  clickId?: string | null;
  landingPage?: string | null;
}

export interface MergeDealsParams {
  winnerDealId: string;
  loserDealId: string;
  preferredAttribution?: DealMergePreferredAttribution | null;
  actorOperatorId?: string | null;
  actorName?: string | null;
  origin?: string | null;
  reason?: string | null;
}

export interface MergeDealsMigratedCounts {
  dealContactsMoved: number;
  dealContactsDeduplicated: number;
  conversationDealsMoved: number;
  conversationDealsDeduplicated: number;
  conversationContextsUpdated: number;
  activitiesMoved: number;
  activityMessagesMoved: number;
  eventsMoved: number;
  productsMoved: number;
  proposalsMoved: number;
  filesMoved: number;
  questionnairesMoved: number;
  emailsMoved: number;
  commercialDirectivesMoved: number;
  commercialDirectivesMerged: number;
  commercialEvidenceMoved: number;
  attendanceEventsMoved: number;
  tasksMoved: number;
  rdReceiptsUpdated: number;
  rdLogsUpdated: number;
  rdScheduledTemplatesUpdated: number;
  rdCommercialOutboxUpdated: number;
}

export interface MergeDealsResult {
  winnerDeal: typeof crmDeals.$inferSelect;
  loserDeal: typeof crmDeals.$inferSelect;
  beforeSnapshot: {
    winner: typeof crmDeals.$inferSelect;
    loser: typeof crmDeals.$inferSelect;
  };
  afterSnapshot: {
    winner: typeof crmDeals.$inferSelect;
    loser: typeof crmDeals.$inferSelect;
  };
  migratedCounts: MergeDealsMigratedCounts;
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

function cleanStr(val: string | null | undefined): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isPlaceholderDealTitle(raw: string | null | undefined): boolean {
  const clean = (raw || "").trim();
  if (!clean || clean.length <= 2) return true;
  if (
    /^(cliente|contato|lead|whatsapp|lead whatsapp|contato whatsapp|cliente whatsapp|sem nome|\.+|-+)$/i.test(
      clean,
    )
  ) {
    return true;
  }
  return /^\+?\d{8,20}$/.test(clean.replace(/[\s().-]/g, ""));
}

function isRealMarketingSource(raw: string | null | undefined): boolean {
  const val = cleanStr(raw);
  if (!val) return false;
  return !isOperationalChannelLabel(val);
}

async function runOptionalTableOp<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    // Em bancos de teste isolados sem alguma tabela auxiliar (42P01 = undefined_table), degrada com segurança
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "42P01") return fallback;
    throw err;
  }
}

/**
 * Mescla atomicamente uma negociação duplicada (`loserDealId`) em uma negociação vencedora (`winnerDealId`),
 * migrando e deduplicando todas as 14 tabelas filhas com FK + 5 referências auxiliares sem FK,
 * consolidando atribuição de marketing / customFields no card vencedor e enviando o card duplicado
 * para a Lixeira (`status='paused'`, `pausedReason='Lixeira — Duplicata unificada (Auditoria MKT)'`).
 * NUNCA realiza exclusão física (hard-delete). Isolado estritamente por `tenantId`.
 */
export type DealMergeTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function mergeDealsInTenant(
  tenantId: string,
  params: MergeDealsParams,
  externalTx?: DealMergeTransaction,
): Promise<MergeDealsResult> {
  const cleanTenant = tenantId.trim();
  const winnerDealId = params.winnerDealId.trim();
  const loserDealId = params.loserDealId.trim();

  if (!cleanTenant) {
    throw new CrmValidationError("tenantId é obrigatório para unificar negociações.");
  }
  if (!winnerDealId || !loserDealId) {
    throw new CrmValidationError("Campos obrigatórios: 'winnerDealId' e 'loserDealId'.");
  }
  if (winnerDealId === loserDealId) {
    throw new CrmValidationError("As negociações vencedora e duplicada devem ser diferentes.");
  }

  const origin = params.origin?.trim() || "auditoria_mkt_deal_merge";
  const actorName = params.actorName?.trim() || "Auditoria MKT";
  const reason = params.reason?.trim() || "Unificação de negociação duplicada (Auditoria MKT)";

  const executeMerge = async (tx: DealMergeTransaction): Promise<MergeDealsResult> => {
    // 1. Trava ambas as negociações em ordem determinística (evita deadlocks)
    const orderedIds = [winnerDealId, loserDealId].sort();
    const lockedDeals: Array<typeof crmDeals.$inferSelect> = await tx
      .select()
      .from(crmDeals)
      .where(and(eq(crmDeals.tenantId, cleanTenant), inArray(crmDeals.id, orderedIds)))
      .orderBy(asc(crmDeals.id))
      .for("update");

    const winner = lockedDeals.find((d) => d.id === winnerDealId);
    const loser = lockedDeals.find((d) => d.id === loserDealId);

    if (!winner) {
      throw new CrmNotFoundError(
        `Negociação vencedora ('${winnerDealId}') não encontrada no tenant '${cleanTenant}'.`,
      );
    }
    if (!loser) {
      throw new CrmNotFoundError(
        `Negociação duplicada ('${loserDealId}') não encontrada no tenant '${cleanTenant}'.`,
      );
    }

    const beforeSnapshot = {
      winner: { ...winner },
      loser: { ...loser },
    };

    const now = new Date();
    const migratedCounts: MergeDealsMigratedCounts = {
      dealContactsMoved: 0,
      dealContactsDeduplicated: 0,
      conversationDealsMoved: 0,
      conversationDealsDeduplicated: 0,
      conversationContextsUpdated: 0,
      activitiesMoved: 0,
      activityMessagesMoved: 0,
      eventsMoved: 0,
      productsMoved: 0,
      proposalsMoved: 0,
      filesMoved: 0,
      questionnairesMoved: 0,
      emailsMoved: 0,
      commercialDirectivesMoved: 0,
      commercialDirectivesMerged: 0,
      commercialEvidenceMoved: 0,
      attendanceEventsMoved: 0,
      tasksMoved: 0,
      rdReceiptsUpdated: 0,
      rdLogsUpdated: 0,
      rdScheduledTemplatesUpdated: 0,
      rdCommercialOutboxUpdated: 0,
    };

    // ─── FK 1: crm_deal_contacts (unique em tenantId + dealId + contactId) ────
    const winnerContacts: Array<typeof crmDealContacts.$inferSelect> = await tx
      .select()
      .from(crmDealContacts)
      .where(
        and(eq(crmDealContacts.tenantId, cleanTenant), eq(crmDealContacts.dealId, winnerDealId)),
      );
    const loserContacts: Array<typeof crmDealContacts.$inferSelect> = await tx
      .select()
      .from(crmDealContacts)
      .where(
        and(eq(crmDealContacts.tenantId, cleanTenant), eq(crmDealContacts.dealId, loserDealId)),
      );

    const winnerContactById = new Map(winnerContacts.map((c) => [c.contactId, c]));
    let winnerHasPrimaryContact = winnerContacts.some((c) => c.isPrimary);

    for (const lc of loserContacts) {
      const existing = winnerContactById.get(lc.contactId);
      if (existing) {
        if (lc.isPrimary && !winnerHasPrimaryContact) {
          await tx
            .update(crmDealContacts)
            .set({ isPrimary: true })
            .where(
              and(eq(crmDealContacts.tenantId, cleanTenant), eq(crmDealContacts.id, existing.id)),
            );
          winnerHasPrimaryContact = true;
        }
        await tx
          .delete(crmDealContacts)
          .where(and(eq(crmDealContacts.tenantId, cleanTenant), eq(crmDealContacts.id, lc.id)));
        migratedCounts.dealContactsDeduplicated++;
      } else {
        const nextPrimary = !winnerHasPrimaryContact && lc.isPrimary;
        await tx
          .update(crmDealContacts)
          .set({ dealId: winnerDealId, isPrimary: nextPrimary })
          .where(and(eq(crmDealContacts.tenantId, cleanTenant), eq(crmDealContacts.id, lc.id)));
        if (nextPrimary) winnerHasPrimaryContact = true;
        winnerContactById.set(lc.contactId, {
          ...lc,
          dealId: winnerDealId,
          isPrimary: nextPrimary,
        });
        migratedCounts.dealContactsMoved++;
      }
    }

    // ─── FK 2: crm_conversation_deals (unique parcial quando is_active = true) ─
    const winnerActiveConvLinks: Array<{ conversationId: string }> = await tx
      .select({ conversationId: crmConversationDeals.conversationId })
      .from(crmConversationDeals)
      .where(
        and(
          eq(crmConversationDeals.tenantId, cleanTenant),
          eq(crmConversationDeals.dealId, winnerDealId),
          eq(crmConversationDeals.isActive, true),
        ),
      );
    const winnerActiveConvSet = new Set(winnerActiveConvLinks.map((r) => r.conversationId));

    const loserConvLinks: Array<typeof crmConversationDeals.$inferSelect> = await tx
      .select()
      .from(crmConversationDeals)
      .where(
        and(
          eq(crmConversationDeals.tenantId, cleanTenant),
          eq(crmConversationDeals.dealId, loserDealId),
        ),
      );

    for (const cd of loserConvLinks) {
      if (cd.isActive && winnerActiveConvSet.has(cd.conversationId)) {
        await tx
          .delete(crmConversationDeals)
          .where(
            and(eq(crmConversationDeals.tenantId, cleanTenant), eq(crmConversationDeals.id, cd.id)),
          );
        migratedCounts.conversationDealsDeduplicated++;
      } else {
        await tx
          .update(crmConversationDeals)
          .set({ dealId: winnerDealId })
          .where(
            and(eq(crmConversationDeals.tenantId, cleanTenant), eq(crmConversationDeals.id, cd.id)),
          );
        if (cd.isActive) winnerActiveConvSet.add(cd.conversationId);
        migratedCounts.conversationDealsMoved++;
      }
    }

    // ─── FK 3: conversation_deal_contexts (currentDealId / previousDealId) ────
    const updatedCurrentCtx = await runOptionalTableOp(
      () =>
        tx
          .update(conversationDealContexts)
          .set({
            currentDealId: winnerDealId,
            previousDealId: sql`CASE WHEN ${conversationDealContexts.previousDealId} = ${winnerDealId} THEN NULL ELSE ${conversationDealContexts.previousDealId} END`,
            selectionRequired: false,
            version: sql`${conversationDealContexts.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(conversationDealContexts.tenantId, cleanTenant),
              eq(conversationDealContexts.currentDealId, loserDealId),
            ),
          )
          .returning({ conversationId: conversationDealContexts.conversationId }),
      [],
    );
    const updatedPrevCtx = await runOptionalTableOp(
      () =>
        tx
          .update(conversationDealContexts)
          .set({
            previousDealId: sql`CASE WHEN ${conversationDealContexts.currentDealId} = ${winnerDealId} THEN NULL ELSE ${winnerDealId} END`,
            updatedAt: now,
          })
          .where(
            and(
              eq(conversationDealContexts.tenantId, cleanTenant),
              eq(conversationDealContexts.previousDealId, loserDealId),
            ),
          )
          .returning({ conversationId: conversationDealContexts.conversationId }),
      [],
    );
    migratedCounts.conversationContextsUpdated = updatedCurrentCtx.length + updatedPrevCtx.length;

    // ─── FK 4: crm_deal_activities ────────────────────────────────────────────
    const movedActivities = await tx
      .update(crmDealActivities)
      .set({ dealId: winnerDealId, updatedAt: now })
      .where(
        and(eq(crmDealActivities.tenantId, cleanTenant), eq(crmDealActivities.dealId, loserDealId)),
      )
      .returning({ id: crmDealActivities.id });
    migratedCounts.activitiesMoved = movedActivities.length;

    // ─── FK 5: crm_activity_messages ──────────────────────────────────────────
    const movedActMsgs = await runOptionalTableOp(
      () =>
        tx
          .update(crmActivityMessages)
          .set({ dealId: winnerDealId })
          .where(
            and(
              eq(crmActivityMessages.tenantId, cleanTenant),
              eq(crmActivityMessages.dealId, loserDealId),
            ),
          )
          .returning({ id: crmActivityMessages.id }),
      [],
    );
    migratedCounts.activityMessagesMoved = movedActMsgs.length;

    // ─── FK 6: crm_deal_events ────────────────────────────────────────────────
    const movedEvents = await tx
      .update(crmDealEvents)
      .set({ dealId: winnerDealId })
      .where(and(eq(crmDealEvents.tenantId, cleanTenant), eq(crmDealEvents.dealId, loserDealId)))
      .returning({ id: crmDealEvents.id });
    migratedCounts.eventsMoved = movedEvents.length;

    // ─── FK 7: crm_deal_products ──────────────────────────────────────────────
    const movedProducts = await runOptionalTableOp(
      () =>
        tx
          .update(crmDealProducts)
          .set({ dealId: winnerDealId })
          .where(
            and(eq(crmDealProducts.tenantId, cleanTenant), eq(crmDealProducts.dealId, loserDealId)),
          )
          .returning({ id: crmDealProducts.id }),
      [],
    );
    migratedCounts.productsMoved = movedProducts.length;

    // ─── FK 8: crm_proposals ──────────────────────────────────────────────────
    const movedProposals = await runOptionalTableOp(
      () =>
        tx
          .update(crmProposals)
          .set({ dealId: winnerDealId, updatedAt: now })
          .where(and(eq(crmProposals.tenantId, cleanTenant), eq(crmProposals.dealId, loserDealId)))
          .returning({ id: crmProposals.id }),
      [],
    );
    migratedCounts.proposalsMoved = movedProposals.length;

    // ─── FK 9: crm_deal_files ─────────────────────────────────────────────────
    const movedFiles = await runOptionalTableOp(
      () =>
        tx
          .update(crmDealFiles)
          .set({ dealId: winnerDealId })
          .where(and(eq(crmDealFiles.tenantId, cleanTenant), eq(crmDealFiles.dealId, loserDealId)))
          .returning({ id: crmDealFiles.id }),
      [],
    );
    migratedCounts.filesMoved = movedFiles.length;

    // ─── FK 10: crm_deal_questionnaires ───────────────────────────────────────
    const movedQuestionnaires = await runOptionalTableOp(
      () =>
        tx
          .update(crmDealQuestionnaires)
          .set({ dealId: winnerDealId, updatedAt: now })
          .where(
            and(
              eq(crmDealQuestionnaires.tenantId, cleanTenant),
              eq(crmDealQuestionnaires.dealId, loserDealId),
            ),
          )
          .returning({ id: crmDealQuestionnaires.id }),
      [],
    );
    migratedCounts.questionnairesMoved = movedQuestionnaires.length;

    // ─── FK 11: crm_deal_emails ───────────────────────────────────────────────
    const movedEmails = await runOptionalTableOp(
      () =>
        tx
          .update(crmDealEmails)
          .set({ dealId: winnerDealId })
          .where(
            and(eq(crmDealEmails.tenantId, cleanTenant), eq(crmDealEmails.dealId, loserDealId)),
          )
          .returning({ id: crmDealEmails.id }),
      [],
    );
    migratedCounts.emailsMoved = movedEmails.length;

    // ─── FK 12 & 13: commercial_directives (UNIQUE tenant+deal+assignedDate) + commercial_evidence (FK directiveId ON DELETE RESTRICT)
    await runOptionalTableOp(async () => {
      const winnerDirectives: Array<typeof commercialDirectives.$inferSelect> = await tx
        .select()
        .from(commercialDirectives)
        .where(
          and(
            eq(commercialDirectives.tenantId, cleanTenant),
            eq(commercialDirectives.dealId, winnerDealId),
          ),
        );
      const winnerDirByDate = new Map(winnerDirectives.map((d) => [d.assignedDate, d]));

      const loserDirectives: Array<typeof commercialDirectives.$inferSelect> = await tx
        .select()
        .from(commercialDirectives)
        .where(
          and(
            eq(commercialDirectives.tenantId, cleanTenant),
            eq(commercialDirectives.dealId, loserDealId),
          ),
        );

      for (const ld of loserDirectives) {
        const colliding = winnerDirByDate.get(ld.assignedDate);
        if (colliding) {
          // Reaponta commercial_evidence.directiveId antes de remover a diretiva duplicada (FK ON DELETE RESTRICT)
          const repointedEv = await tx
            .update(commercialEvidence)
            .set({ directiveId: colliding.id, dealId: winnerDealId })
            .where(
              and(
                eq(commercialEvidence.tenantId, cleanTenant),
                eq(commercialEvidence.directiveId, ld.id),
              ),
            )
            .returning({ id: commercialEvidence.id });
          migratedCounts.commercialEvidenceMoved += repointedEv.length;

          await tx
            .delete(commercialDirectives)
            .where(
              and(
                eq(commercialDirectives.tenantId, cleanTenant),
                eq(commercialDirectives.id, ld.id),
              ),
            );
          migratedCounts.commercialDirectivesMerged++;
        } else {
          await tx
            .update(commercialDirectives)
            .set({ dealId: winnerDealId, updatedAt: now })
            .where(
              and(
                eq(commercialDirectives.tenantId, cleanTenant),
                eq(commercialDirectives.id, ld.id),
              ),
            );
          winnerDirByDate.set(ld.assignedDate, { ...ld, dealId: winnerDealId });
          migratedCounts.commercialDirectivesMoved++;
        }
      }

      // Garante que qualquer commercial_evidence remanescente apontando para loserDealId seja migrada
      const remainingEv = await tx
        .update(commercialEvidence)
        .set({ dealId: winnerDealId })
        .where(
          and(
            eq(commercialEvidence.tenantId, cleanTenant),
            eq(commercialEvidence.dealId, loserDealId),
          ),
        )
        .returning({ id: commercialEvidence.id });
      migratedCounts.commercialEvidenceMoved += remainingEv.length;
    }, undefined);

    // ─── FK 14: attendance_events ─────────────────────────────────────────────
    const movedAttEvents = await runOptionalTableOp(
      () =>
        tx
          .update(attendanceEvents)
          .set({ dealId: winnerDealId })
          .where(
            and(
              eq(attendanceEvents.tenantId, cleanTenant),
              eq(attendanceEvents.dealId, loserDealId),
            ),
          )
          .returning({ id: attendanceEvents.id }),
      [],
    );
    migratedCounts.attendanceEventsMoved = movedAttEvents.length;

    // ─── Non-FK 1: tasks.dealId ───────────────────────────────────────────────
    const movedTasks = await runOptionalTableOp(
      () =>
        tx
          .update(tasks)
          .set({ dealId: winnerDealId, updatedAt: now })
          .where(and(eq(tasks.tenantId, cleanTenant), eq(tasks.dealId, loserDealId)))
          .returning({ id: tasks.id }),
      [],
    );
    migratedCounts.tasksMoved = movedTasks.length;

    // ─── Non-FK 2: rd_marketing_receipts.dealId ───────────────────────────────
    const updatedReceipts = await runOptionalTableOp(
      () =>
        tx
          .update(rdMarketingReceipts)
          .set({ dealId: winnerDealId })
          .where(
            and(
              eq(rdMarketingReceipts.tenantId, cleanTenant),
              eq(rdMarketingReceipts.dealId, loserDealId),
            ),
          )
          .returning({ id: rdMarketingReceipts.id }),
      [],
    );
    migratedCounts.rdReceiptsUpdated = updatedReceipts.length;

    // ─── Non-FK 3: rd_marketing_logs.dealId ───────────────────────────────────
    const updatedRdLogs = await runOptionalTableOp(
      () =>
        tx
          .update(rdMarketingLogs)
          .set({ dealId: winnerDealId })
          .where(
            and(eq(rdMarketingLogs.tenantId, cleanTenant), eq(rdMarketingLogs.dealId, loserDealId)),
          )
          .returning({ id: rdMarketingLogs.id }),
      [],
    );
    migratedCounts.rdLogsUpdated = updatedRdLogs.length;

    // ─── Non-FK 4: rd_marketing_scheduled_templates.dealId ────────────────────
    const updatedSchedTpls = await runOptionalTableOp(
      () =>
        tx
          .update(rdMarketingScheduledTemplates)
          .set({ dealId: winnerDealId, updatedAt: now })
          .where(
            and(
              eq(rdMarketingScheduledTemplates.tenantId, cleanTenant),
              eq(rdMarketingScheduledTemplates.dealId, loserDealId),
            ),
          )
          .returning({ id: rdMarketingScheduledTemplates.id }),
      [],
    );
    migratedCounts.rdScheduledTemplatesUpdated = updatedSchedTpls.length;

    // ─── Non-FK 5: rd_marketing_commercial_outbox (UNIQUE tenant+deal+dealVersion+eventType)
    await runOptionalTableOp(async () => {
      const winnerOutbox: Array<{ dealVersion: number; eventType: string }> = await tx
        .select({
          dealVersion: rdMarketingCommercialOutbox.dealVersion,
          eventType: rdMarketingCommercialOutbox.eventType,
        })
        .from(rdMarketingCommercialOutbox)
        .where(
          and(
            eq(rdMarketingCommercialOutbox.tenantId, cleanTenant),
            eq(rdMarketingCommercialOutbox.dealId, winnerDealId),
          ),
        );
      const winnerOutboxKeys = new Set(winnerOutbox.map((r) => `${r.dealVersion}:${r.eventType}`));

      const loserOutbox: Array<typeof rdMarketingCommercialOutbox.$inferSelect> = await tx
        .select()
        .from(rdMarketingCommercialOutbox)
        .where(
          and(
            eq(rdMarketingCommercialOutbox.tenantId, cleanTenant),
            eq(rdMarketingCommercialOutbox.dealId, loserDealId),
          ),
        );

      for (const ob of loserOutbox) {
        const key = `${ob.dealVersion}:${ob.eventType}`;
        if (winnerOutboxKeys.has(key)) {
          if (ob.status === "pending" || ob.status === "retrying") {
            await tx
              .update(rdMarketingCommercialOutbox)
              .set({
                status: "cancelled",
                lastError: `Cancelado na unificação com negociação '${winnerDealId}'.`,
              })
              .where(
                and(
                  eq(rdMarketingCommercialOutbox.tenantId, cleanTenant),
                  eq(rdMarketingCommercialOutbox.id, ob.id),
                ),
              );
          }
        } else {
          await tx
            .update(rdMarketingCommercialOutbox)
            .set({ dealId: winnerDealId })
            .where(
              and(
                eq(rdMarketingCommercialOutbox.tenantId, cleanTenant),
                eq(rdMarketingCommercialOutbox.id, ob.id),
              ),
            );
          winnerOutboxKeys.add(key);
          migratedCounts.rdCommercialOutboxUpdated++;
        }
      }
    }, undefined);

    // ─── Consolida atributos de marketing e customFields no vencedor ──────────
    const pref = params.preferredAttribution || null;

    const mergedSource =
      cleanStr(pref?.source) ||
      (isRealMarketingSource(winner.source)
        ? winner.source
        : isRealMarketingSource(loser.source)
          ? loser.source
          : cleanStr(winner.source) || cleanStr(loser.source));

    const mergedCampaign =
      cleanStr(pref?.campaign) || cleanStr(winner.campaign) || cleanStr(loser.campaign);

    const mergedEntryChannel =
      cleanStr(pref?.entryChannel) ||
      (winner.entryChannel === "rd_webhook" || loser.entryChannel === "rd_webhook"
        ? "rd_webhook"
        : cleanStr(winner.entryChannel) || cleanStr(loser.entryChannel));

    const mergedUtmSource =
      cleanStr(pref?.utmSource) || cleanStr(winner.utmSource) || cleanStr(loser.utmSource);
    const mergedUtmMedium =
      cleanStr(pref?.utmMedium) || cleanStr(winner.utmMedium) || cleanStr(loser.utmMedium);
    const mergedUtmCampaign =
      cleanStr(pref?.utmCampaign) || cleanStr(winner.utmCampaign) || cleanStr(loser.utmCampaign);
    const mergedUtmContent =
      cleanStr(pref?.utmContent) || cleanStr(winner.utmContent) || cleanStr(loser.utmContent);
    const mergedUtmTerm =
      cleanStr(pref?.utmTerm) || cleanStr(winner.utmTerm) || cleanStr(loser.utmTerm);
    const mergedClickId =
      cleanStr(pref?.clickId) || cleanStr(winner.clickId) || cleanStr(loser.clickId);
    const mergedLandingPage =
      cleanStr(pref?.landingPage) || cleanStr(winner.landingPage) || cleanStr(loser.landingPage);

    const winnerCf = parseJsonObject(winner.customFields);
    const loserCf = parseJsonObject(loser.customFields);
    const mergedCustomFields: Record<string, unknown> = { ...winnerCf };
    for (const [k, v] of Object.entries(loserCf)) {
      const existingVal = mergedCustomFields[k];
      const existingEmpty =
        existingVal === undefined ||
        existingVal === null ||
        existingVal === "" ||
        (Array.isArray(existingVal) && existingVal.length === 0);
      const incomingFilled =
        v !== undefined && v !== null && v !== "" && (!Array.isArray(v) || v.length > 0);
      if (existingEmpty && incomingFilled) {
        mergedCustomFields[k] = v;
      }
    }

    const mergedTitle =
      isPlaceholderDealTitle(winner.title) && !isPlaceholderDealTitle(loser.title)
        ? loser.title
        : winner.title;

    const [updatedWinner] = await tx
      .update(crmDeals)
      .set({
        title: mergedTitle,
        accountId: winner.accountId || loser.accountId || null,
        operatorId: winner.operatorId || loser.operatorId || null,
        value: winner.value ?? loser.value ?? null,
        entryChannel: mergedEntryChannel,
        source: mergedSource,
        campaign: mergedCampaign,
        utmSource: mergedUtmSource,
        utmMedium: mergedUtmMedium,
        utmCampaign: mergedUtmCampaign,
        utmContent: mergedUtmContent,
        utmTerm: mergedUtmTerm,
        clickId: mergedClickId,
        landingPage: mergedLandingPage,
        customFields: mergedCustomFields,
        version: sql`${crmDeals.version} + 1`,
        lastActivityAt: now,
        updatedAt: now,
      })
      .where(and(eq(crmDeals.tenantId, cleanTenant), eq(crmDeals.id, winnerDealId)))
      .returning();

    // ─── Arquiva o card duplicado na Lixeira (NUNCA hard-delete!) ─────────────
    const [archivedLoser] = await tx
      .update(crmDeals)
      .set({
        status: "paused",
        pausedReason: MERGED_DEAL_TRASH_REASON,
        version: sql`${crmDeals.version} + 1`,
        lastActivityAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(crmDeals.tenantId, cleanTenant),
          eq(crmDeals.id, loserDealId),
          ne(crmDeals.id, winnerDealId),
        ),
      )
      .returning();

    // ─── Auditoria imutável em crm_deal_events e crm_action_history ───────────
    const resolvedOrigin = resolveAuditOrigin({
      tenantId: cleanTenant,
      operatorId: params.actorOperatorId ?? null,
      operatorName: actorName,
      metadata: { origin },
      override: {
        ...(params.actorOperatorId
          ? { actorType: "human", actorOperatorId: params.actorOperatorId }
          : {}),
        actorName,
      },
    });

    await tx.insert(crmDealEvents).values([
      {
        id: `ev-deal-merge-win-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
        tenantId: cleanTenant,
        dealId: winnerDealId,
        eventType: "note_added",
        operatorId: params.actorOperatorId ?? resolvedOrigin.actorOperatorId ?? null,
        actorType: resolvedOrigin.actorType,
        sourceChannel: resolvedOrigin.sourceChannel,
        actorName: resolvedOrigin.actorName,
        clientIp: resolvedOrigin.clientIp,
        mcpKeyId: resolvedOrigin.mcpKeyId,
        mcpKeyLabel: resolvedOrigin.mcpKeyLabel,
        metadata: {
          origin,
          action: "merge_deals",
          mergedLoserDealId: loserDealId,
          mergedLoserDealTitle: loser.title,
          migratedCounts,
          appliedAttribution: {
            entryChannel: mergedEntryChannel,
            source: mergedSource,
            campaign: mergedCampaign,
            utmSource: mergedUtmSource,
            utmMedium: mergedUtmMedium,
            utmCampaign: mergedUtmCampaign,
            utmContent: mergedUtmContent,
            utmTerm: mergedUtmTerm,
            clickId: mergedClickId,
            landingPage: mergedLandingPage,
          },
          text: `Negociação duplicada '${loser.title}' (${loserDealId}) unificada neste card e movida para a Lixeira. Motivo: ${reason}.`,
        },
        createdAt: now,
      },
      {
        id: `ev-deal-merge-lose-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
        tenantId: cleanTenant,
        dealId: loserDealId,
        eventType: "status_changed",
        fromStatus: loser.status,
        toStatus: "paused",
        operatorId: params.actorOperatorId ?? resolvedOrigin.actorOperatorId ?? null,
        actorType: resolvedOrigin.actorType,
        sourceChannel: resolvedOrigin.sourceChannel,
        actorName: resolvedOrigin.actorName,
        clientIp: resolvedOrigin.clientIp,
        mcpKeyId: resolvedOrigin.mcpKeyId,
        mcpKeyLabel: resolvedOrigin.mcpKeyLabel,
        metadata: {
          origin,
          action: "merge_deals_archive_loser",
          previousStatus: loser.status,
          newStatus: "paused",
          pausedReason: MERGED_DEAL_TRASH_REASON,
          mergedIntoWinnerDealId: winnerDealId,
          mergedIntoWinnerDealTitle: updatedWinner.title,
        },
        createdAt: now,
      },
    ]);

    const afterSnapshot = {
      winner: { ...updatedWinner },
      loser: { ...archivedLoser },
    };

    await tx.insert(crmActionHistory).values({
      id: crypto.randomUUID(),
      tenantId: cleanTenant,
      operatorId: params.actorOperatorId ?? resolvedOrigin.actorOperatorId ?? null,
      operatorName: actorName,
      action: "merge_deals",
      entityType: "deal",
      entityId: winnerDealId,
      actorType: resolvedOrigin.actorType,
      sourceChannel: resolvedOrigin.sourceChannel,
      clientIp: resolvedOrigin.clientIp,
      mcpKeyId: resolvedOrigin.mcpKeyId,
      mcpKeyLabel: resolvedOrigin.mcpKeyLabel,
      itemCount: 1,
      details: {
        winnerDealId,
        winnerDealTitle: updatedWinner.title,
        loserDealId,
        loserDealTitle: loser.title,
        reason,
        origin,
        migratedCounts,
        beforeSnapshot: {
          winner: {
            id: beforeSnapshot.winner.id,
            title: beforeSnapshot.winner.title,
            status: beforeSnapshot.winner.status,
            source: beforeSnapshot.winner.source,
            campaign: beforeSnapshot.winner.campaign,
          },
          loser: {
            id: beforeSnapshot.loser.id,
            title: beforeSnapshot.loser.title,
            status: beforeSnapshot.loser.status,
            source: beforeSnapshot.loser.source,
            campaign: beforeSnapshot.loser.campaign,
          },
        },
        afterSnapshot: {
          winner: {
            id: afterSnapshot.winner.id,
            title: afterSnapshot.winner.title,
            status: afterSnapshot.winner.status,
            source: afterSnapshot.winner.source,
            campaign: afterSnapshot.winner.campaign,
          },
          loser: {
            id: afterSnapshot.loser.id,
            title: afterSnapshot.loser.title,
            status: afterSnapshot.loser.status,
            pausedReason: afterSnapshot.loser.pausedReason,
          },
        },
      },
      createdAt: now,
    });

    return {
      winnerDeal: updatedWinner,
      loserDeal: archivedLoser,
      beforeSnapshot,
      afterSnapshot,
      migratedCounts,
    };
  };

  if (externalTx) {
    return executeMerge(externalTx);
  }
  return db.transaction((tx) => executeMerge(tx));
}
