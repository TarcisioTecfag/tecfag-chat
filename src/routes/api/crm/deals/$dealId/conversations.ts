import { requireCrmDealAccess } from "../../../../../lib/access-control/crm-record-access";
import {
  conversationReadCondition,
  requireConversationAccess,
} from "../../../../../lib/access-control/conversation-access";
import {
  linkContactToDeal,
  syncConversationDeals,
} from "../../../../../lib/crm/deal-associations";
import {
  findContactByAnyPhone,
  findConversationForContactPhone,
  resolveOrEnsureContactPhoneRow,
} from "../../../../../lib/crm/contact-phones";
import {
  phoneRegistrationError,
  normalizeCanonicalPhone,
  buildPhoneSearchTerms,
} from "../../../../../lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "../../../../../lib/auth-session";
import { requireCrmPermission } from "../../../../../lib/rbac";
import { crmService, handleCrmError } from "../../../../../lib/crm/crm-service";
import { db } from "../../../../../db";
import {
  crmDeals,
  crmConversationDeals,
  crmDealContacts,
  crmAccounts,
  conversations,
  contacts,
  operators,
  rdMarketingReceipts,
  whatsappConnectionContacts,
} from "../../../../../db/schema";
import { isNull, eq, and, desc, asc, notLike, or, sql } from "drizzle-orm";
import { setAttendanceActor } from "../../../../../lib/attendance-events";
import { isSiteConversationId } from "../../../../../lib/livechat/site-channel-policy";
import { isStrictDedicatedBaileysOperator } from "../../../../../lib/whatsapp/dedicated-routing";
import { resolveNewConversationAssignment } from "../../../../../lib/contacts/new-conversation-assignment";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export const Route = createFileRoute("/api/crm/deals/$dealId/conversations")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      /**
       * GET /api/crm/deals/:dealId/conversations
       * Lista os atendimentos vinculados a uma negociação (com contato, operador e datas).
       * Exige permissão canViewCrm.
       */
      GET: async ({ request, params }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;
          const recordDenied = await requireCrmDealAccess(
            session,
            (params as { dealId: string }).dealId,
          );
          if (recordDenied) return recordDenied;

          const permError = requireCrmPermission(session, "canViewCrm");
          if (permError) return permError;

          const { dealId } = params as { dealId: string };

          // Valida a negociação no tenant
          const [deal] = await db
            .select({ id: crmDeals.id, operatorId: crmDeals.operatorId })
            .from(crmDeals)
            .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
            .limit(1);

          if (!deal) {
            return new Response(
              JSON.stringify({ error: "Negociação não encontrada.", code: "NOT_FOUND" }),
              {
                status: 404,
                headers: { ...corsHeaders, "Content-Type": "application/json" },
              },
            );
          }

          if (
            session.operator.role !== "admin" &&
            !session.permissions?.crm?.canViewAllDeals &&
            deal.operatorId &&
            deal.operatorId !== session.operator.id
          ) {
            return new Response(
              JSON.stringify({
                error:
                  "Acesso restrito: você não tem permissão para visualizar dados deste negócio.",
                code: "FORBIDDEN",
              }),
              { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          // Busca conversas vinculadas ativas com joins de contato e operador
          const rows = await db
            .select({
              linkId: crmConversationDeals.id,
              origin: crmConversationDeals.origin,
              linkedAt: crmConversationDeals.createdAt,
              conversation: conversations,
              contact: contacts,
              operatorName: operators.name,
            })
            .from(crmConversationDeals)
            .innerJoin(
              conversations,
              and(
                eq(crmConversationDeals.conversationId, conversations.id),
                eq(conversations.tenantId, tenantId),
              ),
            )
            .innerJoin(
              contacts,
              and(eq(conversations.contactId, contacts.id), eq(contacts.tenantId, tenantId)),
            )
            .leftJoin(
              operators,
              and(eq(conversations.operatorId, operators.id), eq(operators.tenantId, tenantId)),
            )
            .where(
              and(
                eq(crmConversationDeals.tenantId, tenantId),
                eq(crmConversationDeals.dealId, dealId),
                conversationReadCondition(session, { includeReadOnlyLookup: true }),
                eq(crmConversationDeals.isActive, true),
              ),
            )
            .orderBy(desc(conversations.lastMessageTime));

          const mappedConversations = rows.map((r) => {
            const mainChan = isSiteConversationId(r.conversation.id)
              ? "livechat"
              : r.conversation.whatsappConnectionId
                ? "whatsapp"
                : r.contact?.mainChannel === "livechat"
                  ? "whatsapp"
                  : r.contact?.mainChannel || "whatsapp";
            return {
              id: r.conversation.id,
              linkId: r.linkId,
              conversationId: r.conversation.id,
              origin: r.origin,
              linkedAt: r.linkedAt,
              queueState: r.conversation.queueState || "meus",
              lastMessageText: r.conversation.lastMessageText || null,
              lastMessageTime: r.conversation.lastMessageTime || null,
              createdAt: r.conversation.createdAt,
              contactId: r.contact?.id || r.conversation.contactId,
              contactPhoneId: r.conversation.contactPhoneId || null,
              contactName: r.contact?.name || "Sem nome",
              contactPhone: r.conversation.contactPhone || r.contact?.phone || null,
              contactAvatar: r.contact?.avatar || null,
              channel: mainChan,
              mainChannel: mainChan,
              operatorId: r.conversation.operatorId,
              operatorName:
                r.operatorName || (r.conversation.operatorId ? "Operador" : "Na Fila"),
              conversation: r.conversation,
              contact: r.contact,
            };
          });

          return new Response(JSON.stringify({ conversations: mappedConversations }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err: any) {
          if (err?.statusCode === 404 || err?.code === "NOT_FOUND") {
            console.warn("[Deal Conversations API] Recurso não encontrado no GET:", err?.message || err);
          } else {
            console.error("[Deal Conversations API] Erro no GET:", err);
          }
          return handleCrmError(err, corsHeaders);
        }
      },

      /**
       * POST /api/crm/deals/:dealId/conversations
       * Associa uma conversa existente a esta negociação ou resolve/cria automaticamente
       * o atendimento da negociação quando `ensure: true` é informado.
       * Body: { conversationId?: string, origin?: "chat" | "crm" | "auto_sdr", ensure?: boolean, autoCapture?: boolean, contactId?: string, contactPhoneId?: string, phone?: string, name?: string }
       */
      POST: async ({ request, params }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;
          const recordDenied = await requireCrmDealAccess(
            session,
            (params as { dealId: string }).dealId,
          );
          if (recordDenied) return recordDenied;

          const { dealId } = params as { dealId: string };
          let body: any = {};
          try {
            body = await request.json();
          } catch {
            body = {};
          }

          if (body?.ensure === true && !body?.conversationId) {
            const permError = requireCrmPermission(session, "canViewCrm");
            if (permError) return permError;

            const [deal] = await db
              .select({
                id: crmDeals.id,
                title: crmDeals.title,
                accountId: crmDeals.accountId,
                operatorId: crmDeals.operatorId,
              })
              .from(crmDeals)
              .where(and(eq(crmDeals.id, dealId), eq(crmDeals.tenantId, tenantId)))
              .limit(1);

            if (!deal) {
              return new Response(
                JSON.stringify({ error: "Negociação não encontrada.", code: "NOT_FOUND" }),
                {
                  status: 404,
                  headers: { ...corsHeaders, "Content-Type": "application/json" },
                },
              );
            }

            if (
              session.operator.role !== "admin" &&
              !session.permissions?.crm?.canViewAllDeals &&
              deal.operatorId &&
              deal.operatorId !== session.operator.id
            ) {
              return new Response(
                JSON.stringify({
                  error:
                    "Acesso restrito: você não tem permissão para visualizar dados deste negócio.",
                  code: "FORBIDDEN",
                }),
                { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
              );
            }

            const autoCapture =
              body.autoCapture === true && session.permissions?.chat?.canCaptureChat === true;
            const requestedContactId =
              typeof body.contactId === "string" && body.contactId.trim()
                ? body.contactId.trim()
                : null;
            const requestedContactPhoneId =
              typeof body.contactPhoneId === "string" && body.contactPhoneId.trim()
                ? body.contactPhoneId.trim()
                : null;
            const requestedPhone =
              typeof body.phone === "string" && body.phone.trim() ? body.phone.trim() : null;
            const hasExplicitTargetPhone = Boolean(
              requestedContactId || requestedContactPhoneId || requestedPhone,
            );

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
              let targetConv: typeof conversations.$inferSelect | null = null;
              let targetContactId: string | null = requestedContactId;
              let created = false;

              // 1. Se nenhum telefone específico foi solicitado, verifica se já existe conversa ativa vinculada à negociação
              if (!hasExplicitTargetPhone) {
                const [existingLinkedConv] = await tx
                  .select({
                    conversation: conversations,
                  })
                  .from(crmConversationDeals)
                  .innerJoin(
                    conversations,
                    and(
                      eq(crmConversationDeals.conversationId, conversations.id),
                      eq(conversations.tenantId, tenantId),
                    ),
                  )
                  .where(
                    and(
                      eq(crmConversationDeals.tenantId, tenantId),
                      eq(crmConversationDeals.dealId, dealId),
                      eq(crmConversationDeals.isActive, true),
                      preferredConnectionId
                        ? eq(conversations.whatsappConnectionId, preferredConnectionId)
                        : undefined,
                    ),
                  )
                  .orderBy(
                    desc(conversations.lastMessageTime),
                    desc(crmConversationDeals.createdAt),
                  )
                  .limit(1);

                targetConv = existingLinkedConv?.conversation || null;
                targetContactId = targetConv?.contactId || null;
              }

              // 2. Se não há contato resolvido, resolve o contato principal da negociação
              if (!targetContactId) {
                const [dealContactLink] = await tx
                  .select({ contactId: crmDealContacts.contactId })
                  .from(crmDealContacts)
                  .where(
                    and(
                      eq(crmDealContacts.tenantId, tenantId),
                      eq(crmDealContacts.dealId, dealId),
                    ),
                  )
                  .orderBy(desc(crmDealContacts.isPrimary), asc(crmDealContacts.createdAt))
                  .limit(1);

                if (dealContactLink?.contactId) {
                  targetContactId = dealContactLink.contactId;
                }
              }

              let accountRow: {
                id: string;
                name: string;
                phone: string | null;
                email: string | null;
              } | null = null;
              if (!targetContactId && deal.accountId) {
                const [acc] = await tx
                  .select({
                    id: crmAccounts.id,
                    name: crmAccounts.name,
                    phone: crmAccounts.phone,
                    email: crmAccounts.email,
                  })
                  .from(crmAccounts)
                  .where(
                    and(eq(crmAccounts.id, deal.accountId), eq(crmAccounts.tenantId, tenantId)),
                  )
                  .limit(1);
                accountRow = acc || null;

                const [accContact] = await tx
                  .select({ id: contacts.id })
                  .from(contacts)
                  .where(
                    and(
                      eq(contacts.tenantId, tenantId),
                      eq(contacts.accountId, deal.accountId),
                    ),
                  )
                  .orderBy(desc(contacts.createdAt))
                  .limit(1);

                if (accContact?.id) {
                  targetContactId = accContact.id;
                }
              }

              const candidatePhone = requestedPhone || accountRow?.phone || "";

              if (!targetContactId && candidatePhone) {
                const foundByPhone = await findContactByAnyPhone(tx, tenantId, candidatePhone);
                if (foundByPhone?.contact?.id) {
                  targetContactId = foundByPhone.contact.id;
                }
              }

              if (!targetContactId) {
                if (
                  session.operator.role !== "admin" &&
                  (!session.permissions?.contacts?.canCreateContact ||
                    !session.permissions?.crm?.canEditDeals)
                )
                  throw Object.assign(
                    new Error("Permissão insuficiente para criar e vincular um contato."),
                    { statusCode: 403, code: "FORBIDDEN" },
                  );
                const phoneError = phoneRegistrationError(candidatePhone);
                if (phoneError)
                  throw Object.assign(new Error(phoneError), {
                    statusCode: 400,
                    code: "PHONE_DDD_REQUIRED",
                  });
                const contactName =
                  (typeof body.name === "string" && body.name.trim()) ||
                  accountRow?.name ||
                  deal.title ||
                  "Contato CRM";
                const [newContact] = await tx
                  .insert(contacts)
                  .values({
                    tenantId,
                    id: `cont-${crypto.randomUUID()}`,
                    name: contactName,
                    phone: normalizeCanonicalPhone(candidatePhone) || null,
                    email: accountRow?.email || null,
                    accountId: deal.accountId || null,
                    mainChannel: "whatsapp",
                  })
                  .returning({ id: contacts.id });
                targetContactId = newContact.id;
              }

              if (targetContactId)
                await linkContactToDeal(
                  tx,
                  tenantId,
                  targetContactId,
                  dealId,
                  session.operator.id,
                );

              // 3. Resolve ou cria a conversa para targetContactId + targetPhoneItem
              if (!targetConv && targetContactId) {
                const targetPhoneItem = await resolveOrEnsureContactPhoneRow(
                  tx,
                  tenantId,
                  targetContactId,
                  {
                    contactPhoneId: requestedContactPhoneId,
                    phone: requestedPhone,
                  },
                );

                const existingConv = await findConversationForContactPhone(
                  tx,
                  tenantId,
                  targetContactId,
                  targetPhoneItem,
                  preferredConnectionId,
                );

                if (existingConv) {
                  targetConv = existingConv;
                } else if (!preferredConnectionId && (!targetPhoneItem || targetPhoneItem.isPrimary)) {
                  const [contactObj] = await tx
                    .select()
                    .from(contacts)
                    .where(
                      and(eq(contacts.id, targetContactId), eq(contacts.tenantId, tenantId)),
                    )
                    .limit(1);

                  const searchPhone = targetPhoneItem?.phone || contactObj?.phone;
                  if (searchPhone) {
                    const terms = buildPhoneSearchTerms(searchPhone);
                    if (terms.length > 0) {
                      const phoneConditions = terms.map(
                        (term) => sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${term}`,
                      );
                      const [otherHistory] = await tx
                        .select({ conversation: conversations })
                        .from(conversations)
                        .innerJoin(
                          contacts,
                          and(
                            eq(conversations.contactId, contacts.id),
                            eq(contacts.tenantId, tenantId),
                          ),
                        )
                        .where(
                          and(
                            eq(conversations.tenantId, tenantId),
                            isNull(conversations.whatsappConnectionId),
                            notLike(conversations.id, "conv-lc-%"),
                            or(...phoneConditions),
                          ),
                        )
                        .orderBy(
                          desc(conversations.lastMessageTime),
                          desc(conversations.createdAt),
                        )
                        .limit(1);

                      if (otherHistory?.conversation) {
                        targetConv = otherHistory.conversation;
                        targetContactId = targetConv.contactId;
                        await linkContactToDeal(
                          tx,
                          tenantId,
                          targetContactId,
                          dealId,
                          session.operator.id,
                        );
                      }
                    }
                  }
                }

                if (!targetConv) {
                  const [rdReceipt] = await tx
                    .select({ id: rdMarketingReceipts.id })
                    .from(rdMarketingReceipts)
                    .where(
                      and(
                        eq(rdMarketingReceipts.tenantId, tenantId),
                        eq(rdMarketingReceipts.dealId, dealId),
                      ),
                    )
                    .limit(1);
                  const [targetContactRow] = await tx
                    .select({
                      mainChannel: contacts.mainChannel,
                      walletOperatorId: contacts.walletOperatorId,
                    })
                    .from(contacts)
                    .where(
                      and(eq(contacts.id, targetContactId), eq(contacts.tenantId, tenantId)),
                    )
                    .limit(1);
                  const newConvDecision = resolveNewConversationAssignment({
                    session,
                    mainChannel: targetContactRow?.mainChannel || "whatsapp",
                    preferredConnectionId,
                    requiresExplicitCapture: true,
                    origin: "deal_conversation_ensure",
                    explicitAutoCapture:
                      typeof body.autoCapture === "boolean" ? body.autoCapture : undefined,
                  });
                  const assignNewConv = newConvDecision.assignToCreator;
                  const creationActorName =
                    rdReceipt && !assignNewConv
                      ? `Automação RD Station Marketing (${session.operator.name})`
                      : session.operator.name;
                  await setAttendanceActor(
                    tx,
                    tenantId,
                    creationActorName,
                    session.operator.id,
                  );
                  const now = new Date();
                  const [insertedConv] = await tx
                    .insert(conversations)
                    .values({
                      id: `conv-${crypto.randomUUID()}`,
                      tenantId,
                      contactId: targetContactId,
                      contactPhoneId: targetPhoneItem?.id || null,
                      contactPhone: targetPhoneItem?.phone || null,
                      whatsappConnectionId: preferredConnectionId,
                      operatorId: newConvDecision.operatorId,
                      queueState: newConvDecision.queueState,
                      unreadCount: 0,
                      lastMessageText: "Atendimento iniciado pelo CRM",
                      lastMessageTime: now,
                      createdAt: now,
                      updatedAt: now,
                    })
                    .returning();
                  if (preferredConnectionId) {
                    await tx
                      .insert(whatsappConnectionContacts)
                      .values({
                        id: crypto.randomUUID(),
                        tenantId,
                        connectionId: preferredConnectionId,
                        contactId: targetContactId,
                      })
                      .onConflictDoNothing();
                  }
                  if (
                    assignNewConv &&
                    (!targetContactRow?.walletOperatorId ||
                      targetContactRow.walletOperatorId === session.operator.id ||
                      autoCapture)
                  ) {
                    await tx
                      .update(contacts)
                      .set({
                        walletOperatorId: session.operator.id,
                        responsibleName: session.operator.name,
                      })
                      .where(
                        and(eq(contacts.id, targetContactId), eq(contacts.tenantId, tenantId)),
                      );
                  }
                  targetConv = insertedConv;
                  created = true;
                }
              }

              if (targetConv) {
                const [operationalVisible] = await tx
                  .select({ id: conversations.id })
                  .from(conversations)
                  .where(
                    and(
                      eq(conversations.id, targetConv.id),
                      eq(conversations.tenantId, tenantId),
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
                        conversationReadCondition(session, { includeReadOnlyLookup: true }),
                      ),
                    )
                    .limit(1);
                  if (!lookupVisible)
                    throw Object.assign(new Error("Conversa não encontrada."), {
                      statusCode: 404,
                      code: "NOT_FOUND",
                    });
                  return {
                    conversationId: targetConv.id,
                    contactId: targetContactId,
                    created: false,
                    readOnly: true,
                    lookupReadOnly: true,
                    queueState: targetConv.queueState,
                  };
                }
                if (
                  autoCapture &&
                  !(
                    targetConv.queueState === "meus" &&
                    targetConv.operatorId &&
                    targetConv.operatorId !== session.operator.id
                  )
                ) {
                  if (targetConv.queueState !== "meus" || !targetConv.operatorId) {
                    await setAttendanceActor(
                      tx,
                      tenantId,
                      session.operator.name,
                      session.operator.id,
                    );
                    await tx
                      .update(conversations)
                      .set({
                        queueState: "meus",
                        operatorId: session.operator.id,
                        updatedAt: new Date(),
                      })
                      .where(
                        and(
                          eq(conversations.id, targetConv.id),
                          eq(conversations.tenantId, tenantId),
                        ),
                      );
                  }
                  if (targetConv.contactId) {
                    await tx
                      .update(contacts)
                      .set({
                        walletOperatorId: session.operator.id,
                        responsibleName: session.operator.name,
                      })
                      .where(
                        and(
                          eq(contacts.id, targetConv.contactId),
                          eq(contacts.tenantId, tenantId),
                        ),
                      );
                  }
                }

                // Garante vínculo ativo em crm_conversation_deals
                const [existingDealConvLink] = await tx
                  .select({
                    id: crmConversationDeals.id,
                    isActive: crmConversationDeals.isActive,
                  })
                  .from(crmConversationDeals)
                  .where(
                    and(
                      eq(crmConversationDeals.tenantId, tenantId),
                      eq(crmConversationDeals.conversationId, targetConv.id),
                      eq(crmConversationDeals.dealId, dealId),
                    ),
                  )
                  .limit(1);

                if (!existingDealConvLink) {
                  await tx.insert(crmConversationDeals).values({
                    tenantId,
                    conversationId: targetConv.id,
                    dealId,
                    id: `cd-${crypto.randomUUID()}`,
                    createdByOperatorId: session.operator.id,
                    origin: "crm",
                    isActive: true,
                  });
                } else if (!existingDealConvLink.isActive) {
                  await tx
                    .update(crmConversationDeals)
                    .set({
                      isActive: true,
                      unlinkedAt: null,
                      unlinkedByOperatorId: null,
                    })
                    .where(
                      and(
                        eq(crmConversationDeals.id, existingDealConvLink.id),
                        eq(crmConversationDeals.tenantId, tenantId),
                      ),
                    );
                }
              }

              if (targetConv && targetContactId)
                await syncConversationDeals(
                  tx,
                  tenantId,
                  targetConv.id,
                  targetContactId,
                  session.operator.id,
                );
              const capturedExisting =
                Boolean(autoCapture) &&
                Boolean(targetConv) &&
                !(
                  targetConv!.queueState === "meus" &&
                  targetConv!.operatorId &&
                  targetConv!.operatorId !== session.operator.id
                );
              const finalQueueState = capturedExisting
                ? "meus"
                : targetConv?.queueState || "fila";
              const finalOperatorId = capturedExisting
                ? session.operator.id
                : targetConv?.operatorId || null;
              return {
                conversationId: targetConv?.id || null,
                contactId: targetContactId,
                created,
                readOnly:
                  finalQueueState !== "meus" || finalOperatorId !== session.operator.id,
                lookupReadOnly: false,
                queueState: finalQueueState,
              };
            });

            return new Response(
              JSON.stringify({
                success: true,
                conversationId: result.conversationId,
                contactId: result.contactId,
                created: result.created,
                readOnly: result.readOnly,
                lookupReadOnly: result.lookupReadOnly,
                queueState: result.queueState,
              }),
              {
                status: result.created ? 201 : 200,
                headers: { ...corsHeaders, "Content-Type": "application/json" },
              },
            );
          }

          const permError = requireCrmPermission(session, "canEditDeals");
          if (permError) return permError;

          if (!body.conversationId) {
            return new Response(
              JSON.stringify({
                error: "O campo conversationId é obrigatório.",
                code: "BAD_REQUEST",
              }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          const denied = await requireConversationAccess(session, body.conversationId);
          if (denied) return denied;
          const link = await crmService.linkConversationDeal(
            tenantId,
            body.conversationId,
            dealId,
            session.operator.id,
            body.origin || "crm",
          );

          return new Response(JSON.stringify({ success: true, link }), {
            status: 201,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err: any) {
          if (err?.statusCode === 404 || err?.code === "NOT_FOUND") {
            console.warn("[Deal Conversations API] Recurso não encontrado no POST:", err?.message || err);
          } else {
            console.error("[Deal Conversations API] Erro no POST:", err);
          }
          return handleCrmError(err, corsHeaders);
        }
      },

      /**
       * DELETE /api/crm/deals/:dealId/conversations
       * Desvincula uma conversa desta negociação sem exclui-la.
       * Suporta conversationId no Body JSON ou Query string (?conversationId=...).
       * Exige permissão canEditDeals.
       */
      DELETE: async ({ request, params }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;
          const recordDenied = await requireCrmDealAccess(
            session,
            (params as { dealId: string }).dealId,
          );
          if (recordDenied) return recordDenied;

          const permError = requireCrmPermission(session, "canEditDeals");
          if (permError) return permError;

          const { dealId } = params as { dealId: string };

          // Tenta ler conversationId da query string
          const url = new URL(request.url);
          let conversationId = url.searchParams.get("conversationId");

          // Se não estiver na query, tenta ler do body
          if (!conversationId) {
            try {
              const body = await request.json();
              conversationId = body.conversationId;
            } catch {
              // Body vazio ou inválido
            }
          }

          if (!conversationId) {
            return new Response(
              JSON.stringify({
                error: "O campo conversationId é obrigatório (via body ou query string).",
                code: "BAD_REQUEST",
              }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
            );
          }

          const denied = await requireConversationAccess(session, conversationId);
          if (denied) return denied;
          await crmService.unlinkConversationDeal(
            tenantId,
            conversationId,
            dealId,
            session.operator.id,
          );

          return new Response(JSON.stringify({ success: true }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err: any) {
          if (err?.statusCode === 404 || err?.code === "NOT_FOUND") {
            console.warn("[Deal Conversations API] Recurso não encontrado no DELETE:", err?.message || err);
          } else {
            console.error("[Deal Conversations API] Erro no DELETE:", err);
          }
          return handleCrmError(err, corsHeaders);
        }
      },
    },
  },
});
