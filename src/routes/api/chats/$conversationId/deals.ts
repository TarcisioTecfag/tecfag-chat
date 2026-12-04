import { conversationHasDeal } from "../../../../lib/crm/deal-associations";
import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "../../../../lib/auth-session";
import { requireCrmPermission } from "../../../../lib/rbac";
import { requireConversationAccess } from "../../../../lib/access-control/conversation-access";
import { crmService, handleCrmError } from "../../../../lib/crm/crm-service";
import { listCustomFields } from "../../../../lib/crm/custom-fields";
import { db } from "../../../../db";
import { conversations, contacts, crmAccounts } from "../../../../db/schema";
import { eq, and } from "drizzle-orm";
import {
  getDealContext,
  isCurrentDealEligible,
  findActiveGraceDeal,
  getDealPostCloseGraceExpiresAt,
} from "../../../../lib/crm/conversation-deal-context";
import { canReadCrmDeal } from "../../../../lib/access-control/crm-record-access";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export const Route = createFileRoute("/api/chats/$conversationId/deals")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      /**
       * GET /api/chats/:conversationId/deals
       * Lista as negociações ativas vinculadas a esta conversa (relação N:N) e metadados de contato/conta.
       */
      GET: async ({ request, params }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;


          const { conversationId } = params as { conversationId: string };
          const denied = await requireConversationAccess(session, conversationId, { includeReadOnlyLookup: true });
          if (denied) return denied;

          // Valida existência e propriedade da conversa
          const [conv] = await db
            .select()
            .from(conversations)
            .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
            .limit(1);

          if (!conv) {
            return new Response(JSON.stringify({ error: "Conversa não encontrada.", code: "NOT_FOUND" }), {
              status: 404,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }

          if (new URL(request.url).searchParams.get("statusOnly") === "1") {
            if (session.operator.role !== "admin" && !session.permissions?.views?.chat && !session.permissions?.crm?.canViewCrm) return Response.json({ error: "Permissão insuficiente." }, { status: 403 });
            const state = await db.transaction(tx => getDealContext(tx, tenantId, conversationId, session.operator.id));
            const readableDeals = state.deals.filter(deal => canReadCrmDeal(session, deal));
            const eligibleCount = readableDeals.filter(isCurrentDealEligible).length;
            const hasLinkedInState = state.deals.some(deal => deal.isLinked);
            const nowMs = Date.now();
            const graceDeal = !state.context.currentDealId
              ? findActiveGraceDeal(
                  readableDeals,
                  [state.context.currentDealId, state.context.previousDealId],
                  nowMs,
                  session.operator.id,
                )
              : null;
            const gracePeriodActive = Boolean(graceDeal);
            const isClosedConversation = conv.queueState === "finalizados";
            const isOwnerInMeus = conv.queueState === "meus" && conv.operatorId === session.operator.id;
            const isLookupReadOnly =
              !isOwnerInMeus && (await requireConversationAccess(session, conversationId)) !== null;
            const hasActiveCurrentDeal = Boolean(state.context.currentDealId);
            const dealRequired = isClosedConversation || isLookupReadOnly || gracePeriodActive || hasActiveCurrentDeal
              ? false
              : isOwnerInMeus && eligibleCount === 0
                ? true
                : hasLinkedInState
                  ? false
                  : !await conversationHasDeal(db, tenantId, conversationId, conv.contactId);
            return Response.json({
              dealRequired,
              currentDealRequired: !isClosedConversation && !isLookupReadOnly && !gracePeriodActive && !hasActiveCurrentDeal && eligibleCount > 0 && isOwnerInMeus,
              lookupReadOnly: isLookupReadOnly,
              eligibleCount,
              gracePeriodActive,
              graceDeal: graceDeal
                ? {
                    id: graceDeal.id,
                    title: graceDeal.title,
                    status: graceDeal.status,
                    closedAt: graceDeal.closedAt ?? null,
                    closedByOperatorId: graceDeal.closedByOperatorId ?? null,
                  }
                : null,
              graceExpiresAt: getDealPostCloseGraceExpiresAt(graceDeal, nowMs, session.operator.id),
            }, { headers: { "Cache-Control": "no-store" } });
          }
          const permError = requireCrmPermission(session, "canViewCrm");
          if (permError) return permError;
          const [deals, customFieldDefinitions] = await Promise.all([
            crmService.getConversationDeals(tenantId, conversationId),
            listCustomFields(tenantId, "deal", db, { includeArchived: true }),
          ]);

          const [contact] = await db
            .select({
              id: contacts.id,
              name: contacts.name,
              accountId: contacts.accountId,
            })
            .from(contacts)
            .where(and(eq(contacts.id, conv.contactId), eq(contacts.tenantId, tenantId)))
            .limit(1);

          let accountName: string | null = null;
          if (contact?.accountId) {
            const [acc] = await db
              .select({ name: crmAccounts.name })
              .from(crmAccounts)
              .where(and(eq(crmAccounts.id, contact.accountId), eq(crmAccounts.tenantId, tenantId)))
              .limit(1);
            accountName = acc?.name || null;
          }

          return new Response(
            JSON.stringify({
              deals: deals.filter(deal => canReadCrmDeal(session, deal)),
              customFieldDefinitions,
              contact: contact
                ? {
                    id: contact.id,
                    name: contact.name,
                    accountId: contact.accountId,
                    accountName,
                  }
                : null,
            }),
            {
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        } catch (err: any) {
          console.error("[Chat Deals API] Erro no GET:", err);
          return handleCrmError(err, corsHeaders);
        }
      },

      /**
       * POST /api/chats/:conversationId/deals
       * Vincula um card existente à conversa OU cria um novo card a partir do chat.
       * Body: { dealId?: string } OU { title, pipelineId, stageId, value?, accountId? }
       */
      POST: async ({ request, params }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;

          const { conversationId } = params as { conversationId: string };
          const denied = await requireConversationAccess(session, conversationId);
          if (denied) return denied;

          // Valida a conversa no tenant
          const [conv] = await db
            .select()
            .from(conversations)
            .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
            .limit(1);

          if (!conv) {
            return new Response(JSON.stringify({ error: "Conversa não encontrada.", code: "NOT_FOUND" }), {
              status: 404,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }

          const body = await request.json();

          // Caso 1: Vincular card existente (exige canEditDeals)
          if (body.dealId) {
            const permError = requireCrmPermission(session, "canEditDeals");
            if (permError) return permError;

            const link = await crmService.linkConversationDeal(
              tenantId,
              conversationId,
              body.dealId,
              session.operator.id,
              "chat"
            );
            return new Response(JSON.stringify({ success: true, link }), {
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }

          // Caso 2: Criar novo card a partir do chat (exige canCreateDeals)
          const permError = requireCrmPermission(session, "canCreateDeals");
          if (permError) return permError;

          if (!body.title || !body.pipelineId || !body.stageId) {
            return new Response(
              JSON.stringify({ error: "Para criar um novo card, informe title, pipelineId e stageId.", code: "BAD_REQUEST" }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          // Busca dados do contato da conversa para herdar comprador se houver
          const [contact] = await db
            .select()
            .from(contacts)
            .where(and(eq(contacts.id, conv.contactId), eq(contacts.tenantId, tenantId)))
            .limit(1);

          const deal = await crmService.createDeal(tenantId, session.operator.id, {
            title: body.title,
            pipelineId: body.pipelineId,
            stageId: body.stageId,
            accountId: body.accountId || contact?.accountId || null,
            value: body.value,
            contactId: conv.contactId,
            conversationId: conv.id,
            source: "whatsapp",
          });

          return new Response(JSON.stringify({ success: true, deal }), {
            status: 201,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err: any) {
          console.error("[Chat Deals API] Erro no POST:", err);
          return handleCrmError(err, corsHeaders);
        }
      },

      /**
       * DELETE /api/chats/:conversationId/deals
       * Desvincula uma negociação da conversa sem exclui-la.
       * Query param ou body: dealId
       */
      DELETE: async ({ request, params }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;

          const permError = requireCrmPermission(session, "canEditDeals");
          if (permError) return permError;

          const { conversationId } = params as { conversationId: string };
          const denied = await requireConversationAccess(session, conversationId);
          if (denied) return denied;
          const url = new URL(request.url);
          let dealId = url.searchParams.get("dealId");

          if (!dealId) {
            try {
              const body = await request.json();
              dealId = body.dealId;
            } catch (_) {}
          }

          if (!dealId) {
            return new Response(
              JSON.stringify({ error: "O dealId é obrigatório para desvincular.", code: "BAD_REQUEST" }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          const unlinked = await crmService.unlinkConversationDeal(
            tenantId,
            conversationId,
            dealId,
            session.operator.id
          );

          return new Response(JSON.stringify({ success: unlinked }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } catch (err: any) {
          console.error("[Chat Deals API] Erro no DELETE:", err);
          return handleCrmError(err, corsHeaders);
        }
      },
    },
  },
});
