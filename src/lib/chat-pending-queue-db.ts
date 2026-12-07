import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import { commercialTransferResponseEvents, conversations, messages } from "../db/schema";
import {
  classifyPendingQueueConversation,
  isPendingActionableBotMessage,
  isSystemTransferMessage,
  type PendingQueueReason,
} from "./chat-pending-queue";
import { conversationReadCondition } from "./access-control/conversation-access";
import type { ConversationPrincipal } from "./access-control/conversation-policy";

export interface PendingQueueEntry {
  conversationId: string;
  reason: PendingQueueReason;
  pendingTransferAtISO: string | null;
  supervisorAttentionAt: Date | null;
  lastMessageTime: Date;
}

const MAX_OWN_ACTIVE_SCAN = 2500;

function toMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  const ms = d.getTime();
  return Number.isNaN(ms) ? null : ms;
}

function toIso(value: Date | string | null | undefined): string | null {
  const ms = toMs(value);
  return ms !== null ? new Date(ms).toISOString() : null;
}

function mapRawSenderRole(senderType?: string | null): "client" | "operator" | "bot" | "none" {
  if (senderType === "client") return "client";
  if (senderType === "agent") return "operator";
  if (senderType === "bot") return "bot";
  return "none";
}

/**
 * Avalia em lote (via consultas indexadas por tenant + conversationId) quais conversas
 * dentre `candidateRows` (já filtradas em `queueState = "meus"` e `operatorId = currentOperatorId`)
 * estão pendentes para a aba pessoal `Fila`, retornando motivo e timestamp de transferência.
 */
export async function evaluatePendingQueueForCandidates(
  tenantId: string,
  operatorId: string,
  candidateRows: Array<{
    id: string;
    queueState: string;
    operatorId: string | null;
    supervisorAttentionAt?: Date | null;
    lastMessageTime?: Date | null;
  }>,
): Promise<Map<string, PendingQueueEntry>> {
  const result = new Map<string, PendingQueueEntry>();
  const eligible = candidateRows.filter(
    (row) => row.queueState === "meus" && row.operatorId === operatorId,
  );
  if (eligible.length === 0) return result;

  const convIds = eligible.map((r) => r.id);

  // 1. Última mensagem pública real por conversa (LATERAL usando idx_messages_tenant_conv_sent)
  const lastRealLateral = db
    .select({
      id: messages.id,
      senderType: messages.senderType,
      senderName: messages.senderName,
      content: messages.content,
      provider: messages.provider,
      metaDetails: messages.metaDetails,
      sentAt: messages.sentAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, tenantId),
        eq(messages.conversationId, conversations.id),
        eq(messages.isInternalNote, false),
        inArray(messages.senderType, ["client", "agent", "bot"]),
      ),
    )
    .orderBy(desc(messages.sentAt), desc(messages.id))
    .limit(1)
    .as("last_real_msg");

  // 2. Última mensagem pública humana (agent) por conversa
  const lastAgentLateral = db
    .select({
      sentAt: messages.sentAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, tenantId),
        eq(messages.conversationId, conversations.id),
        eq(messages.isInternalNote, false),
        eq(messages.senderType, "agent"),
      ),
    )
    .orderBy(desc(messages.sentAt), desc(messages.id))
    .limit(1)
    .as("last_agent_msg");

  // 3. Últimas 10 mensagens de sistema/bot recentes para detectar transferências retroativas
  const recentSystemLateral = db
    .select({
      senderType: messages.senderType,
      senderName: messages.senderName,
      content: messages.content,
      sentAt: messages.sentAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, tenantId),
        eq(messages.conversationId, conversations.id),
        inArray(messages.senderType, ["system", "bot"]),
      ),
    )
    .orderBy(desc(messages.sentAt), desc(messages.id))
    .limit(10)
    .as("recent_sys_msg");

  const [lastRealRows, lastAgentRows, pendingTransferRows, recentSystemRows] = await Promise.all([
    db
      .select({
        conversationId: conversations.id,
        id: lastRealLateral.id,
        senderType: lastRealLateral.senderType,
        senderName: lastRealLateral.senderName,
        content: lastRealLateral.content,
        provider: lastRealLateral.provider,
        metaDetails: lastRealLateral.metaDetails,
        sentAt: lastRealLateral.sentAt,
      })
      .from(conversations)
      .leftJoinLateral(lastRealLateral, sql`true`)
      .where(and(eq(conversations.tenantId, tenantId), inArray(conversations.id, convIds))),
    db
      .select({
        conversationId: conversations.id,
        sentAt: lastAgentLateral.sentAt,
      })
      .from(conversations)
      .leftJoinLateral(lastAgentLateral, sql`true`)
      .where(and(eq(conversations.tenantId, tenantId), inArray(conversations.id, convIds))),
    db
      .select({
        conversationId: commercialTransferResponseEvents.conversationId,
        transferredAt: commercialTransferResponseEvents.transferredAt,
      })
      .from(commercialTransferResponseEvents)
      .where(
        and(
          eq(commercialTransferResponseEvents.tenantId, tenantId),
          eq(commercialTransferResponseEvents.operatorId, operatorId),
          eq(commercialTransferResponseEvents.status, "pending"),
          inArray(commercialTransferResponseEvents.conversationId, convIds),
        ),
      )
      .orderBy(desc(commercialTransferResponseEvents.transferredAt)),
    db
      .select({
        conversationId: conversations.id,
        senderType: recentSystemLateral.senderType,
        senderName: recentSystemLateral.senderName,
        content: recentSystemLateral.content,
        sentAt: recentSystemLateral.sentAt,
      })
      .from(conversations)
      .leftJoinLateral(recentSystemLateral, sql`true`)
      .where(and(eq(conversations.tenantId, tenantId), inArray(conversations.id, convIds))),
  ]);

  const lastRealByConv = new Map<
    string,
    {
      id: string | null;
      senderType: string | null;
      senderName: string | null;
      content: string | null;
      provider: string | null;
      metaDetails: unknown;
      sentAt: Date | string | null;
    }
  >();
  for (const row of lastRealRows) {
    if (row.senderType) {
      lastRealByConv.set(row.conversationId, {
        id: row.id ?? null,
        senderType: row.senderType,
        senderName: row.senderName ?? null,
        content: row.content ?? null,
        provider: row.provider ?? null,
        metaDetails: row.metaDetails ?? null,
        sentAt: row.sentAt,
      });
    }
  }

  const lastAgentMsByConv = new Map<string, number>();
  for (const row of lastAgentRows) {
    const ms = toMs(row.sentAt);
    if (ms !== null) lastAgentMsByConv.set(row.conversationId, ms);
  }

  const pendingTransferMsByConv = new Map<string, number>();
  for (const row of pendingTransferRows) {
    const ms = toMs(row.transferredAt);
    if (ms !== null && !pendingTransferMsByConv.has(row.conversationId)) {
      pendingTransferMsByConv.set(row.conversationId, ms);
    }
  }

  const sysTransferMsByConv = new Map<string, number>();
  for (const row of recentSystemRows) {
    if (!row.content) continue;
    if (
      !isSystemTransferMessage({
        senderType: row.senderType,
        author: row.senderName,
        content: row.content,
      })
    ) {
      continue;
    }
    const ms = toMs(row.sentAt);
    if (ms === null) continue;
    const prev = sysTransferMsByConv.get(row.conversationId);
    if (prev === undefined || ms > prev) {
      sysTransferMsByConv.set(row.conversationId, ms);
    }
  }

  for (const row of eligible) {
    const lastReal = lastRealByConv.get(row.id);
    const lastAgentMs = lastAgentMsByConv.get(row.id) ?? null;
    const tmaTransferMs = pendingTransferMsByConv.get(row.id) ?? null;
    const sysTransferMs = sysTransferMsByConv.get(row.id) ?? null;

    // Transferência pendente formal da tabela TMA só conta se ainda não houve msg humana depois dela
    const hasActiveTmaTransfer =
      tmaTransferMs !== null && (lastAgentMs === null || tmaTransferMs >= lastAgentMs);

    const effectiveTransferMs =
      tmaTransferMs !== null && sysTransferMs !== null
        ? Math.max(tmaTransferMs, sysTransferMs)
        : (tmaTransferMs ?? sysTransferMs);

    const lastRealRole = mapRawSenderRole(lastReal?.senderType);
    const lastRealBotIsActionable =
      lastRealRole === "bot"
        ? isPendingActionableBotMessage({
            id: lastReal?.id,
            senderType: lastReal?.senderType,
            provider: lastReal?.provider,
            author: lastReal?.senderName,
            content: lastReal?.content,
            metaDetails:
              lastReal?.metaDetails && typeof lastReal.metaDetails === "object"
                ? (lastReal.metaDetails as Record<string, unknown>)
                : null,
          })
        : undefined;

    const reason = classifyPendingQueueConversation({
      queueState: row.queueState,
      operatorId: row.operatorId,
      currentOperatorId: operatorId,
      hasPendingTransfer: hasActiveTmaTransfer,
      lastRealSenderRole: lastRealRole,
      lastRealBotIsActionable,
      lastAgentMessageAtMs: lastAgentMs,
      lastTransferEventAtMs: effectiveTransferMs,
    });

    if (reason) {
      const pendingTransferAtISO =
        reason === "transferred_no_first_reply"
          ? toIso(effectiveTransferMs !== null ? new Date(effectiveTransferMs) : null)
          : null;
      const baseLastMessageTime = row.lastMessageTime ?? new Date(0);
      const effectiveSortTime =
        reason === "transferred_no_first_reply" &&
        effectiveTransferMs !== null &&
        effectiveTransferMs > baseLastMessageTime.getTime()
          ? new Date(effectiveTransferMs)
          : baseLastMessageTime;
      result.set(row.id, {
        conversationId: row.id,
        reason,
        pendingTransferAtISO,
        supervisorAttentionAt: row.supervisorAttentionAt ?? null,
        lastMessageTime: effectiveSortTime,
      });
    }
  }

  return result;
}

/**
 * Carrega todas as conversas pendentes da aba pessoal `Fila` do operador autenticado,
 * já ordenadas por `ATENÇÃO!` no topo → mais recentes primeiro, respeitando isolamento
 * por tenant, canal e conexão Baileys (quando filtrada).
 */
export async function listPersonalPendingQueueEntries(
  session: ConversationPrincipal,
  options?: { connectionIdFilter?: string | null },
): Promise<PendingQueueEntry[]> {
  const conditions = [
    eq(conversations.tenantId, session.tenantId),
    eq(conversations.queueState, "meus"),
    eq(conversations.operatorId, session.operator.id),
    conversationReadCondition(session),
  ];

  const connFilter = options?.connectionIdFilter?.trim() || null;
  if (connFilter) {
    if (connFilter === "corporate") {
      conditions.push(isNull(conversations.whatsappConnectionId));
    } else if (connFilter.length <= 160) {
      conditions.push(eq(conversations.whatsappConnectionId, connFilter));
    }
  }

  const candidateRows = await db
    .select({
      id: conversations.id,
      queueState: conversations.queueState,
      operatorId: conversations.operatorId,
      supervisorAttentionAt: conversations.supervisorAttentionAt,
      lastMessageTime: conversations.lastMessageTime,
    })
    .from(conversations)
    .where(and(...conditions))
    .orderBy(
      sql`CASE WHEN ${conversations.supervisorAttentionAt} IS NOT NULL THEN 0 ELSE 1 END`,
      sql`${conversations.supervisorAttentionAt} DESC NULLS LAST`,
      desc(conversations.lastMessageTime),
      desc(conversations.id),
    )
    .limit(MAX_OWN_ACTIVE_SCAN);

  if (candidateRows.length === 0) return [];

  const pendingMap = await evaluatePendingQueueForCandidates(
    session.tenantId,
    session.operator.id,
    candidateRows,
  );

  // Ordena por `ATENÇÃO!` no topo → `MAX(lastMessageTime, pendingTransferAt)` DESC → `id` DESC
  // garantindo que transferências recentes (inclusive leads antigos de FDS fora da janela 24h)
  // subam imediatamente ao topo da aba pessoal `Fila`.
  const ordered: PendingQueueEntry[] = [];
  for (const row of candidateRows) {
    const entry = pendingMap.get(row.id);
    if (entry) ordered.push(entry);
  }
  ordered.sort((a, b) => {
    const aAtt = a.supervisorAttentionAt ? a.supervisorAttentionAt.getTime() : 0;
    const bAtt = b.supervisorAttentionAt ? b.supervisorAttentionAt.getTime() : 0;
    const aHasAtt = aAtt > 0;
    const bHasAtt = bAtt > 0;
    if (aHasAtt !== bHasAtt) return bHasAtt ? 1 : -1;
    if (aAtt !== bAtt) return bAtt - aAtt;
    const diff = b.lastMessageTime.getTime() - a.lastMessageTime.getTime();
    if (diff !== 0) return diff;
    return b.conversationId.localeCompare(a.conversationId);
  });
  return ordered;
}
