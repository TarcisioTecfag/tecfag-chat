import { createFileRoute } from "@tanstack/react-router";
import { and, desc, eq, notLike, sql } from "drizzle-orm";
import { db } from "../../../db";
import {
  contacts,
  conversations,
  crmConversationDeals,
  crmDealContacts,
} from "../../../db/schema";
import { requireSession } from "../../../lib/auth-session";
import { conversationReadCondition } from "../../../lib/access-control/conversation-access";

export const Route = createFileRoute("/api/chats/resolve")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        if (session.operator.role !== "admin" && !session.permissions?.views?.chat) {
          return Response.json({ error: "Permissão insuficiente." }, { status: 403 });
        }

        const key = new URL(request.url).searchParams.get("key")?.trim() || "";
        if (!key || key.length > 160) {
          return Response.json({ error: "Identificador inválido." }, { status: 400 });
        }

        if (/^\d+$/.test(key)) {
          if (key.length < 8 || key.length > 20) {
            return Response.json({ error: "Telefone inválido." }, { status: 400 });
          }
          const found = await db.select({ id: conversations.id }).from(conversations)
            .innerJoin(contacts, and(
              eq(conversations.contactId, contacts.id),
              eq(contacts.tenantId, session.tenantId),
            ))
            .where(and(
              eq(conversations.tenantId, session.tenantId),
              conversationReadCondition(session, { includeReadOnlyLookup: true }),
              notLike(conversations.id, "conv-lc-%"),
              eq(contacts.tenantId, session.tenantId),
              sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${key}`,
            )).limit(2);
          if (found.length > 1) {
            return Response.json({ error: "Há mais de um histórico para este telefone. É necessário reconciliá-los antes de usar este link." }, { status: 409 });
          }
          if (!found.length) {
            return Response.json({ error: "Atendimento não encontrado." }, { status: 404 });
          }
          return Response.json({ conversationId: found[0].id }, { headers: { "Cache-Control": "no-store" } });
        }

        const [found] = await db.select({ id: conversations.id }).from(conversations)
          .where(and(eq(conversations.tenantId, session.tenantId), eq(conversations.id, key), conversationReadCondition(session, { includeReadOnlyLookup: true })))
          .limit(1);
        if (found) {
          return Response.json({ conversationId: found.id }, { headers: { "Cache-Control": "no-store" } });
        }

        if (key.startsWith("deal-")) {
          const [linkedConv] = await db
            .select({ id: conversations.id })
            .from(crmConversationDeals)
            .innerJoin(
              conversations,
              and(
                eq(conversations.id, crmConversationDeals.conversationId),
                eq(conversations.tenantId, session.tenantId),
              ),
            )
            .where(
              and(
                eq(crmConversationDeals.tenantId, session.tenantId),
                eq(crmConversationDeals.dealId, key),
                conversationReadCondition(session, { includeReadOnlyLookup: true }),
              ),
            )
            .orderBy(
              sql`CASE WHEN ${conversations.id} NOT LIKE 'conv-lc-%' THEN 0 ELSE 1 END`,
              desc(crmConversationDeals.isActive),
              desc(conversations.lastMessageTime),
            )
            .limit(1);

          if (linkedConv) {
            return Response.json(
              { conversationId: linkedConv.id },
              { headers: { "Cache-Control": "no-store" } },
            );
          }

          const [contactConv] = await db
            .select({ id: conversations.id })
            .from(crmDealContacts)
            .innerJoin(
              conversations,
              and(
                eq(conversations.contactId, crmDealContacts.contactId),
                eq(conversations.tenantId, session.tenantId),
              ),
            )
            .where(
              and(
                eq(crmDealContacts.tenantId, session.tenantId),
                eq(crmDealContacts.dealId, key),
                conversationReadCondition(session, { includeReadOnlyLookup: true }),
              ),
            )
            .orderBy(
              sql`CASE WHEN ${conversations.id} NOT LIKE 'conv-lc-%' THEN 0 ELSE 1 END`,
              desc(crmDealContacts.isPrimary),
              desc(conversations.lastMessageTime),
            )
            .limit(1);

          if (contactConv) {
            return Response.json(
              { conversationId: contactConv.id },
              { headers: { "Cache-Control": "no-store" } },
            );
          }
        }

        const contactKey = key.startsWith("contact:") ? key.slice("contact:".length).trim() : key;
        if (contactKey) {
          const [byContact] = await db
            .select({ id: conversations.id })
            .from(conversations)
            .where(
              and(
                eq(conversations.tenantId, session.tenantId),
                eq(conversations.contactId, contactKey),
                conversationReadCondition(session, { includeReadOnlyLookup: true }),
              ),
            )
            .orderBy(
              sql`CASE WHEN ${conversations.id} NOT LIKE 'conv-lc-%' THEN 0 ELSE 1 END`,
              desc(conversations.lastMessageTime),
            )
            .limit(1);

          if (byContact) {
            return Response.json(
              { conversationId: byContact.id },
              { headers: { "Cache-Control": "no-store" } },
            );
          }
        }

        return Response.json({ error: "Atendimento não encontrado." }, { status: 404 });
      },
    },
  },
});
