import { syncConversationDeals, DealRequiredError } from "../../../../lib/crm/deal-associations";
import {
  contactDealPermission,
  registerContactDeal,
} from "../../../../lib/crm/contact-registration";
import {
  findConversationForContactPhone,
  resolveOrEnsureContactPhoneRow,
} from "../../../../lib/crm/contact-phones";
import { createFileRoute } from "@tanstack/react-router";
import { isNull, and, desc, eq, ne, notLike, or, sql } from "drizzle-orm";
import { db } from "../../../../db";
import {
  agentFlowStates,
  channelConfigs,
  contacts,
  conversations,
  crmDealContacts,
  crmDeals,
  rdMarketingReceipts,
  whatsappConnectionContacts,
} from "../../../../db/schema";
import { requireSession } from "../../../../lib/auth-session";
import { buildPhoneSearchTerms } from "../../../../lib/utils";
import { conversationReadCondition } from "../../../../lib/access-control/conversation-access";
import { canReadConversation } from "../../../../lib/access-control/conversation-policy";
import { setAttendanceActor } from "../../../../lib/attendance-events";
import { isStrictDedicatedBaileysOperator } from "../../../../lib/whatsapp/dedicated-routing";
import { projectIndustrialMonitoring } from "../../../../lib/triage/industrial-monitor";
import { buildContactConversationForbiddenError } from "../../../../lib/contacts/contact-attendance-status";
import { resolveNewConversationAssignment } from "../../../../lib/contacts/new-conversation-assignment";

export const Route = createFileRoute("/api/contacts/$contactId/conversations")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;
        if (session.permissions?.views?.chat !== true) {
          return Response.json({ error: "Permissão insuficiente." }, { status: 403 });
        }
        const contactId = params.contactId;
        const body = await request.json().catch(() => ({}) as Record<string, unknown>);
        const requestedDealId =
          typeof body?.dealId === "string" && body.dealId.trim() ? body.dealId.trim() : null;
        const requestedContactPhoneId =
          typeof body?.contactPhoneId === "string" && body.contactPhoneId.trim()
            ? body.contactPhoneId.trim()
            : null;
        const requestedPhone =
          typeof body?.phone === "string" && body.phone.trim() ? body.phone.trim() : null;
        if (body?.dealId || body?.newDeal) {
          const permission = contactDealPermission(session, body);
          if (permission) return permission;
        }
        const autoCapture = Boolean(body?.autoCapture);

        try {
          const [channel] = await db
            .select({ activeProvider: channelConfigs.activeProvider })
            .from(channelConfigs)
            .where(eq(channelConfigs.tenantId, tenantId))
            .limit(1);
          const requiresExplicitCapture = channel?.activeProvider === "meta";
          const canCapture = session.permissions?.chat?.canCaptureChat === true;
          const dedicatedStatus = await isStrictDedicatedBaileysOperator(
            db,
            tenantId,
            session.operator.id,
            session.operator.role,
          );
          const preferredConnectionId =
            dedicatedStatus.dedicated && dedicatedStatus.connection
              ? dedicatedStatus.connection.id
              : null;

          const result = await db.transaction(async (tx) => {
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${contactId}))`,
            );
            const [contact] = await tx
              .select({
                id: contacts.id,
                walletOperatorId: contacts.walletOperatorId,
                phone: contacts.phone,
                mainChannel: contacts.mainChannel,
              })
              .from(contacts)
              .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)))
              .limit(1);
            if (!contact) return null;
            if (
              session.operator.role !== "admin" &&
              session.permissions?.contacts?.contactScope === "wallet_only" &&
              contact.walletOperatorId &&
              contact.walletOperatorId !== session.operator.id
            ) {
              return { forbidden: true, reason: "wallet_only" as const } as const;
            }

            const now = new Date();

            const syncConversationWithDeals = async (
              convId: string,
              actualContactId = contactId,
            ) => {
              return syncConversationDeals(
                tx,
                tenantId,
                convId,
                actualContactId,
                session.operator.id,
              );
            };

            const targetPhoneItem = await resolveOrEnsureContactPhoneRow(tx, tenantId, contactId, {
              contactPhoneId: requestedContactPhoneId,
              phone: requestedPhone,
            });

            const existingConv = await findConversationForContactPhone(
              tx,
              tenantId,
              contactId,
              targetPhoneItem,
              preferredConnectionId,
            );

            let targetConv = existingConv
              ? {
                  id: existingConv.id,
                  contactId: existingConv.contactId,
                  operatorId: existingConv.operatorId,
                  queueState: existingConv.queueState,
                  whatsappConnectionId: existingConv.whatsappConnectionId ?? null,
                }
              : null;

            // Somente faz busca por histórico de outro contato legado se for o número principal e sem conversa própria
            if (!preferredConnectionId && !targetConv && (!targetPhoneItem || targetPhoneItem.isPrimary)) {
              const effectivePhone = targetPhoneItem?.phone || contact.phone || "";
              const normalizedPhone = effectivePhone.replace(/\D/g, "");
              if (normalizedPhone.length >= 8) {
                await tx.execute(
                  sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${normalizedPhone}))`,
                );
                const phoneTerms = buildPhoneSearchTerms(normalizedPhone);
                const phoneCondition =
                  phoneTerms.length > 0
                    ? or(
                        ...phoneTerms.map(
                          (term) =>
                            sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${term}`,
                        ),
                      )
                    : sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${normalizedPhone}`;

                const [otherHistory] = await tx
                  .select({
                    id: conversations.id,
                    contactId: conversations.contactId,
                    operatorId: conversations.operatorId,
                    queueState: conversations.queueState,
                    whatsappConnectionId: conversations.whatsappConnectionId,
                  })
                  .from(conversations)
                  .innerJoin(
                    contacts,
                    and(eq(conversations.contactId, contacts.id), eq(contacts.tenantId, tenantId)),
                  )
                  .where(
                    and(
                      eq(conversations.tenantId, tenantId),
                      isNull(conversations.whatsappConnectionId),
                      notLike(conversations.id, "conv-lc-%"),
                      ne(contacts.id, contactId),
                      phoneCondition,
                    ),
                  )
                  .orderBy(
                    sql`CASE WHEN ${conversations.queueState} != 'finalizados' THEN 0 ELSE 1 END`,
                    desc(conversations.lastMessageTime),
                  )
                  .limit(1);

                if (otherHistory) {
                  targetConv = otherHistory;
                }
              }
            }

            if (targetConv) {
              const connectionFilter = preferredConnectionId
                ? eq(conversations.whatsappConnectionId, preferredConnectionId)
                : isNull(conversations.whatsappConnectionId);
              const [operationalVisible] = await tx
                .select({ id: conversations.id })
                .from(conversations)
                .where(
                  and(
                    eq(conversations.id, targetConv.id),
                    eq(conversations.tenantId, tenantId),
                    connectionFilter,
                    conversationReadCondition(session),
                  ),
                )
                .limit(1);
              if (!operationalVisible) {
                const [lookupVisible] = await tx
                  .select({ id: conversations.id })
                  .from(conversations)
                  .where(
                    and(
                      eq(conversations.id, targetConv.id),
                      eq(conversations.tenantId, tenantId),
                      connectionFilter,
                      conversationReadCondition(session, { includeReadOnlyLookup: true }),
                    ),
                  )
                  .limit(1);
                if (!lookupVisible) {
                  return {
                    forbidden: true,
                    reason: "conversation_not_visible" as const,
                    targetConv,
                    contactMainChannel: contact.mainChannel,
                  } as const;
                }
                // Acesso exclusivamente por consulta (somente leitura): não altera fila, dono, carteira nem vínculos de CRM.
                return {
                  conversationId: targetConv.id,
                  created: false,
                  readOnly: true,
                  lookupReadOnly: true,
                  queueState: targetConv.queueState,
                  contactPhoneId: targetPhoneItem?.id || null,
                  contactPhone: targetPhoneItem?.phone || contact.phone || null,
                };
              }
            }
            const actualContactId = targetConv?.contactId || contactId;
            if (requestedDealId || body?.newDeal)
              await registerContactDeal(tx, session, actualContactId, null, body);
            if (targetConv && !(await syncConversationWithDeals(targetConv.id, actualContactId))) {
              return {
                conversationId: targetConv.id,
                created: false,
                readOnly: true,
                dealRequired: true,
                queueState: targetConv.queueState,
                contactPhoneId: targetPhoneItem?.id || null,
                contactPhone: targetPhoneItem?.phone || contact.phone || null,
              };
            }
            if (!targetConv) {
              const [participant] = await tx
                .select({ id: crmDealContacts.id })
                .from(crmDealContacts)
                .innerJoin(
                  crmDeals,
                  and(
                    eq(crmDeals.id, crmDealContacts.dealId),
                    eq(crmDeals.tenantId, tenantId),
                  ),
                )
                .where(
                  and(
                    eq(crmDealContacts.tenantId, tenantId),
                    eq(crmDealContacts.contactId, actualContactId),
                  ),
                )
                .limit(1);
              if (!participant) throw new DealRequiredError();
            }
            if (targetConv) {
              const isOwnedByAnotherOperator =
                targetConv.queueState === "meus" &&
                Boolean(targetConv.operatorId) &&
                targetConv.operatorId !== session.operator.id;

              const shouldAssignToCurrentOperator =
                !isOwnedByAnotherOperator &&
                (Boolean(preferredConnectionId) || (canCapture && (!requiresExplicitCapture || autoCapture)));

              if (!shouldAssignToCurrentOperator) {
                await syncConversationWithDeals(targetConv.id, targetConv.contactId);
                return {
                  conversationId: targetConv.id,
                  created: false,
                  readOnly:
                    targetConv.queueState === "finalizados" ||
                    targetConv.operatorId !== session.operator.id ||
                    targetConv.queueState !== "meus",
                  queueState: targetConv.queueState,
                  contactPhoneId: targetPhoneItem?.id || null,
                  contactPhone: targetPhoneItem?.phone || contact.phone || null,
                };
              }

              await setAttendanceActor(tx, tenantId, session.operator.name, session.operator.id);
              await tx
                .update(conversations)
                .set({
                  operatorId: session.operator.id,
                  queueState: "meus",
                  updatedAt: now,
                })
                .where(
                  and(
                    eq(conversations.id, targetConv.id),
                    eq(conversations.tenantId, tenantId),
                    preferredConnectionId
                      ? eq(conversations.whatsappConnectionId, preferredConnectionId)
                      : isNull(conversations.whatsappConnectionId),
                  ),
                );
              if (preferredConnectionId) {
                await tx
                  .insert(whatsappConnectionContacts)
                  .values({
                    id: crypto.randomUUID(),
                    tenantId,
                    connectionId: preferredConnectionId,
                    contactId: targetConv.contactId,
                  })
                  .onConflictDoNothing();
              }

              await tx
                .update(contacts)
                .set({
                  walletOperatorId: session.operator.id,
                  responsibleName: session.operator.name,
                })
                .where(and(eq(contacts.id, targetConv.contactId), eq(contacts.tenantId, tenantId)));

              await syncConversationWithDeals(targetConv.id, targetConv.contactId);
              return {
                conversationId: targetConv.id,
                created: false,
                readOnly: false,
                queueState: "meus",
                contactPhoneId: targetPhoneItem?.id || null,
                contactPhone: targetPhoneItem?.phone || contact.phone || null,
              };
            }

            const newConvDecision = resolveNewConversationAssignment({
              session,
              mainChannel: contact.mainChannel,
              preferredConnectionId,
              requiresExplicitCapture,
              origin: "contact_conversation_start",
              explicitAutoCapture:
                typeof body?.autoCapture === "boolean" ? body.autoCapture : undefined,
            });
            const assignNewConv = newConvDecision.assignToCreator;
            if (
              !canReadConversation(session, {
                tenantId,
                operatorId: newConvDecision.operatorId,
                queueState: newConvDecision.queueState,
                mainChannel: contact.mainChannel === "livechat" ? "whatsapp" : contact.mainChannel,
                whatsappConnectionId: preferredConnectionId,
                connectionOwnerOperatorId: preferredConnectionId ? session.operator.id : null,
              })
            ) {
              throw Object.assign(
                new Error("Permissão insuficiente para iniciar este atendimento."),
                { statusCode: 403 },
              );
            }
            const [rdReceipt] = await tx
              .select({ id: rdMarketingReceipts.id })
              .from(crmDealContacts)
              .innerJoin(
                rdMarketingReceipts,
                and(
                  eq(rdMarketingReceipts.tenantId, tenantId),
                  eq(rdMarketingReceipts.dealId, crmDealContacts.dealId),
                ),
              )
              .where(
                and(
                  eq(crmDealContacts.tenantId, tenantId),
                  eq(crmDealContacts.contactId, actualContactId),
                ),
              )
              .limit(1);
            const creationActorName =
              rdReceipt && !assignNewConv
                ? `Automação RD Station Marketing (${session.operator.name})`
                : session.operator.name;
            await setAttendanceActor(tx, tenantId, creationActorName, session.operator.id);
            const conversationId = `conv-${crypto.randomUUID()}`;
            await tx.insert(conversations).values({
              id: conversationId,
              tenantId,
              contactId,
              contactPhoneId: targetPhoneItem?.id || null,
              contactPhone: targetPhoneItem?.phone || contact.phone || null,
              whatsappConnectionId: preferredConnectionId,
              operatorId: assignNewConv ? session.operator.id : null,
              queueState: assignNewConv ? "meus" : "fila",
              lastMessageText: "Atendimento iniciado.",
              lastMessageTime: now,
              createdAt: now,
              updatedAt: now,
            });
            if (preferredConnectionId) {
              await tx
                .insert(whatsappConnectionContacts)
                .values({
                  id: crypto.randomUUID(),
                  tenantId,
                  connectionId: preferredConnectionId,
                  contactId,
                })
                .onConflictDoNothing();
            }

            if (
              assignNewConv &&
              (!contact.walletOperatorId ||
                contact.walletOperatorId === session.operator.id ||
                autoCapture)
            ) {
              await tx
                .update(contacts)
                .set({
                  walletOperatorId: session.operator.id,
                  responsibleName: session.operator.name,
                })
                .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
            }

            await syncConversationWithDeals(conversationId);
            return {
              conversationId,
              created: true,
              readOnly: !assignNewConv,
              queueState: assignNewConv ? "meus" : "fila",
              contactPhoneId: targetPhoneItem?.id || null,
              contactPhone: targetPhoneItem?.phone || contact.phone || null,
            };
          });
          if (!result) return Response.json({ error: "Contato não encontrado." }, { status: 404 });
          if ("forbidden" in result) {
            if (result.reason === "wallet_only") {
              return Response.json(
                {
                  error: "Este contato pertence à carteira de outro operador.",
                  code: "WALLET_FORBIDDEN",
                },
                { status: 403 },
              );
            }
            let triageState: string | null = null;
            let targetFunnel: string | null = null;
            if (
              result.targetConv.queueState === "automacao" &&
              !result.targetConv.operatorId
            ) {
              try {
                const [latestFlow] = await db
                  .select({
                    startedAt: agentFlowStates.startedAt,
                    outcome: agentFlowStates.outcome,
                    metadata: agentFlowStates.metadata,
                  })
                  .from(agentFlowStates)
                  .where(
                    and(
                      eq(agentFlowStates.tenantId, tenantId),
                      eq(agentFlowStates.conversationId, result.targetConv.id),
                      eq(agentFlowStates.agentType, "sdr"),
                    ),
                  )
                  .orderBy(
                    desc(agentFlowStates.lastInteractionAt),
                    desc(agentFlowStates.startedAt),
                  )
                  .limit(1);
                if (latestFlow) {
                  const monitoring = projectIndustrialMonitoring(latestFlow, {
                    operatorId: result.targetConv.operatorId,
                    queueState: result.targetConv.queueState || "automacao",
                  });
                  triageState = monitoring.state;
                  targetFunnel =
                    monitoring.pendingApproval?.targetFunnel ||
                    monitoring.targetFunnel ||
                    null;
                }
              } catch {
                // Fallback seguro para mensagem genérica de automação caso a consulta de triagem falhe
              }
            }
            const forbiddenPayload = buildContactConversationForbiddenError({
              tenantId,
              session,
              targetConv: {
                id: result.targetConv.id,
                queueState: result.targetConv.queueState,
                operatorId: result.targetConv.operatorId,
                whatsappConnectionId: result.targetConv.whatsappConnectionId,
                mainChannel: result.contactMainChannel,
              },
              preferredConnectionId,
              triageState,
              targetFunnel,
            });
            return Response.json(forbiddenPayload, { status: 403 });
          }
          return Response.json(result, { status: result.created ? 201 : 200 });
        } catch (error) {
          if (error instanceof DealRequiredError)
            return Response.json(
              { error: error.message, code: error.code, contactId },
              { status: 409 },
            );
          if (error && typeof error === "object" && "statusCode" in error)
            return Response.json(
              {
                error: error instanceof Error ? error.message : "Falha ao vincular negociação.",
              },
              { status: Number(error.statusCode) || 400 },
            );
          console.error("[POST /api/contacts/:id/conversations] Falha:", error);
          return Response.json(
            { error: "Não foi possível iniciar o atendimento." },
            { status: 500 },
          );
        }
      },
    },
  },
});
