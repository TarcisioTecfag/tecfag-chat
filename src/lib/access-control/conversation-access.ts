import { and, eq, exists, inArray, isNull, isNotNull, like, notLike, or, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  agentConfigs,
  contacts,
  conversations,
  whatsappConnections,
  whatsappConnectionGroupAccess,
} from "../../db/schema";
import { conversationReadRules, SITE_CONVERSATION_PREFIX } from "./conversation-policy";
import type { ConversationPrincipal } from "./conversation-policy";

/** Groups may read history; only the linked owner or master may send. Existing chat limits still apply. */
export function whatsappConnectionAccessCondition(
  session: ConversationPrincipal,
  permission: "read" | "send" = "read",
) {
  return and(
    eq(whatsappConnections.tenantId, session.tenantId),
    session.operator.role === "admin"
      ? undefined
      : or(
          eq(whatsappConnections.ownerOperatorId, session.operator.id),
          permission === "read" && session.operator.groupId
            ? exists(
                db
                  .select({ id: whatsappConnectionGroupAccess.id })
                  .from(whatsappConnectionGroupAccess)
                  .where(
                    and(
                      eq(whatsappConnectionGroupAccess.tenantId, session.tenantId),
                      eq(whatsappConnectionGroupAccess.connectionId, whatsappConnections.id),
                      eq(whatsappConnectionGroupAccess.groupId, session.operator.groupId),
                      eq(whatsappConnectionGroupAccess.canRead, true),
                    ),
                  ),
              )
            : sql`false`,
        ),
  )!;
}

export async function hasWhatsappConnectionAccess(
  session: ConversationPrincipal,
  connectionId: string,
  permission: "read" | "send" = "read",
) {
  const [connection] = await db
    .select({ id: whatsappConnections.id })
    .from(whatsappConnections)
    .where(
      and(
        eq(whatsappConnections.id, connectionId),
        eq(whatsappConnections.tenantId, session.tenantId),
        whatsappConnectionAccessCondition(session, permission),
      ),
    )
    .limit(1);
  return !!connection;
}

export interface ConversationReadAccessOptions {
  includeReadOnlyLookup?: boolean;
}

/** Use in SQL before pagination/counting, including direct-ID queries. Never filter a fetched page. */
export function conversationReadCondition(
  session: ConversationPrincipal,
  options?: ConversationReadAccessOptions,
) {
  const rules = conversationReadRules(session);
  if (!rules.enabled || !rules.channels.length || !rules.queues.length) return sql`false`;
  const includeLookupReadOnly =
    options?.includeReadOnlyLookup === true && rules.allowAllConversationsReadOnly;
  const sitePattern = `${SITE_CONVERSATION_PREFIX}%`;
  const allowWhatsapp = rules.channels.includes("whatsapp");
  const allowLivechat = rules.channels.includes("livechat");
  const nonSiteChannels = rules.channels.filter((channel) => channel !== "livechat");
  const effectiveNonSiteContactChannels = allowWhatsapp
    ? [...nonSiteChannels, "livechat"]
    : nonSiteChannels;

  const nonSiteParts = [
    ...(allowWhatsapp ? [isNotNull(conversations.whatsappConnectionId)] : []),
    ...(effectiveNonSiteContactChannels.length > 0
      ? [
          and(
            isNull(conversations.whatsappConnectionId),
            inArray(
              sql<string>`coalesce(${contacts.mainChannel}, 'whatsapp')`,
              effectiveNonSiteContactChannels,
            ),
          ),
        ]
      : []),
  ];
  const nonSiteChannelMatch = nonSiteParts.length > 1 ? or(...nonSiteParts) : nonSiteParts[0];

  const channelParts = [
    ...(allowLivechat ? [like(conversations.id, sitePattern)] : []),
    ...(nonSiteChannelMatch
      ? [and(notLike(conversations.id, sitePattern), nonSiteChannelMatch)]
      : []),
  ];
  const channelCondition = channelParts.length > 1 ? or(...channelParts) : channelParts[0];
  if (!channelCondition) return sql`false`;

  const queueCondition = includeLookupReadOnly
    ? undefined
    : rules.allowAllClosedHistory && !rules.queues.includes("finalizados")
      ? or(
          inArray(conversations.queueState, rules.queues),
          eq(conversations.queueState, "finalizados"),
        )
      : rules.allowOwnClosedHistory && !rules.queues.includes("finalizados")
        ? or(
            inArray(conversations.queueState, rules.queues),
            and(
              eq(conversations.queueState, "finalizados"),
              eq(conversations.operatorId, session.operator.id),
            ),
          )
        : inArray(conversations.queueState, rules.queues);

  const ownerCondition = includeLookupReadOnly
    ? undefined
    : rules.ownOnly
      ? eq(conversations.operatorId, session.operator.id)
      : !rules.others
        ? or(eq(conversations.operatorId, session.operator.id), isNull(conversations.operatorId))
        : undefined;

  const effectiveOwnerCondition =
    ownerCondition && rules.allowAllClosedHistory
      ? or(eq(conversations.queueState, "finalizados"), ownerCondition)
      : ownerCondition;

  return and(
    eq(conversations.tenantId, session.tenantId),
    queueCondition,
    or(
      isNull(conversations.whatsappConnectionId),
      exists(
        db
          .select({ id: whatsappConnections.id })
          .from(whatsappConnections)
          .where(
            and(
              eq(whatsappConnections.tenantId, session.tenantId),
              eq(whatsappConnections.id, conversations.whatsappConnectionId),
              whatsappConnectionAccessCondition(session),
            ),
          ),
      ),
    ),
    effectiveOwnerCondition,
    exists(
      db
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            eq(contacts.tenantId, session.tenantId),
            eq(contacts.id, conversations.contactId),
            channelCondition,
          ),
        ),
    ),
  )!;
}
export async function requireConversationAccess(
  session: ConversationPrincipal,
  conversationId: string,
  options?: ConversationReadAccessOptions,
): Promise<Response | null> {
  if (!conversationReadRules(session).enabled)
    return Response.json({ error: "Permissão insuficiente.", code: "FORBIDDEN" }, { status: 403 });
  const [row] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.tenantId, session.tenantId),
        conversationReadCondition(session, options),
      ),
    )
    .limit(1);
  return row
    ? null
    : Response.json({ error: "Conversa não encontrada.", code: "NOT_FOUND" }, { status: 404 });
}
export async function requireConversationSendAccess(
  session: ConversationPrincipal,
  conversationId: string,
): Promise<Response | null> {
  const denied = await requireConversationAccess(session, conversationId);
  if (denied) return denied;
  const [allowed] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.tenantId, session.tenantId),
        or(
          isNull(conversations.whatsappConnectionId),
          exists(
            db
              .select({ id: whatsappConnections.id })
              .from(whatsappConnections)
              .where(
                and(
                  eq(whatsappConnections.tenantId, session.tenantId),
                  eq(whatsappConnections.id, conversations.whatsappConnectionId),
                  whatsappConnectionAccessCondition(session, "send"),
                ),
              ),
          ),
        ),
      ),
    )
    .limit(1);
  return allowed
    ? null
    : Response.json(
        {
          error:
            "Somente o titular do celular ou administrador master pode enviar por este número.",
          code: "CONNECTION_SEND_FORBIDDEN",
        },
        { status: 403 },
      );
}
export async function requireConversationWriteAccess(
  session: ConversationPrincipal,
  conversationId: string,
): Promise<Response | null> {
  const denied = await requireConversationSendAccess(session, conversationId);
  if (denied) return denied;
  const [owned] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.tenantId, session.tenantId),
        eq(conversations.operatorId, session.operator.id),
        eq(conversations.queueState, "meus"),
      ),
    )
    .limit(1);
  return owned
    ? null
    : Response.json(
        { error: "Capture o atendimento antes de responder.", code: "FORBIDDEN" },
        { status: 403 },
      );
}

/**
 * Bloqueia envio externo pelo canal corporativo oficial (whatsappConnectionId IS NULL)
 * para operadores não-admin que possuem uma conexão Baileys pessoal habilitada.
 * Notas internas e conversas do canal Site (`conv-lc-*`) não são afetadas.
 */
export async function requireDedicatedChannelSendCompliance(
  session: ConversationPrincipal,
  conversationId: string,
): Promise<Response | null> {
  if (session.operator.role === "admin") return null;
  if (conversationId.startsWith("conv-lc-")) return null;
  const enabledTenants = (process.env.WHATSAPP_MULTI_CONNECTION_TENANTS || "")
    .split(",")
    .map((s) => s.trim());
  if (!enabledTenants.includes(session.tenantId)) return null;

  try {
    const [toggle] = await db
      .select({ enabled: agentConfigs.enabled })
      .from(agentConfigs)
      .where(
        and(
          eq(agentConfigs.tenantId, session.tenantId),
          eq(agentConfigs.agentType, "whatsapp_dedicated_routing"),
        ),
      )
      .limit(1);
    if (toggle?.enabled !== 1) return null;
  } catch (err: any) {
    const code = err?.code ?? err?.cause?.code;
    if (code === "42P01") return null;
    throw err;
  }

  const [conv] = await db
    .select({
      id: conversations.id,
      whatsappConnectionId: conversations.whatsappConnectionId,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.tenantId, session.tenantId),
      ),
    )
    .limit(1);
  if (!conv || conv.whatsappConnectionId) return null;

  const [dedicatedConn] = await db
    .select({
      id: whatsappConnections.id,
      name: whatsappConnections.name,
    })
    .from(whatsappConnections)
    .where(
      and(
        eq(whatsappConnections.tenantId, session.tenantId),
        eq(whatsappConnections.ownerOperatorId, session.operator.id),
        eq(whatsappConnections.provider, "baileys"),
        eq(whatsappConnections.enabled, true),
      ),
    )
    .limit(1);

  if (!dedicatedConn) return null;

  return Response.json(
    {
      error: `Seu usuário opera exclusivamente pelo WhatsApp dedicado (${dedicatedConn.name}). Responda pela conversa do seu número pessoal.`,
      code: "DEDICATED_BAILEYS_ONLY",
      dedicatedConnectionId: dedicatedConn.id,
      dedicatedConnectionName: dedicatedConn.name,
    },
    { status: 403 },
  );
}
