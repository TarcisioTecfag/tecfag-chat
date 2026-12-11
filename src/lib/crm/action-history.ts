import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../../db";
import { crmActionHistory, operators } from "../../db/schema";
import {
  type AuditOriginContext,
  isGenericAuditActorName,
  resolveAuditOrigin,
} from "../audit/audit-context";
import { ensureAuditOriginSchema } from "../audit/audit-schema";
import { runtimeSingleton } from "../runtime-singleton";

const OPERATOR_NAME_CACHE_TTL_MS = 60_000;
const operatorNameCache = runtimeSingleton(
  "ActionHistoryOperatorNameCache",
  () => new Map<string, { name: string; expiresAt: number }>(),
);

async function resolveRealOperatorName(
  tenantId: string,
  operatorId: string,
): Promise<string | null> {
  const cleanId = operatorId.trim();
  if (!cleanId) return null;
  const cacheKey = `${tenantId}:${cleanId}`;
  const now = Date.now();
  const cached = operatorNameCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.name;
  }

  try {
    const [row] = await db
      .select({ name: operators.name })
      .from(operators)
      .where(and(eq(operators.tenantId, tenantId), eq(operators.id, cleanId)))
      .limit(1);
    const resolved = row?.name?.trim() || null;
    if (resolved) {
      if (operatorNameCache.size > 500) {
        operatorNameCache.clear();
      }
      operatorNameCache.set(cacheKey, {
        name: resolved,
        expiresAt: now + OPERATOR_NAME_CACHE_TTL_MS,
      });
    }
    return resolved;
  } catch {
    return null;
  }
}

export async function recordCrmAction(
  input: {
    tenantId: string;
    operatorId: string | null;
    operatorName?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    itemCount: number;
    details?: Record<string, unknown>;
    originOverride?: Partial<AuditOriginContext> | null;
  },
  executor: Pick<typeof db, "insert"> = db,
) {
  await ensureAuditOriginSchema().catch(() => {});

  const baseDetails = input.details ? { ...input.details } : {};
  const origin = resolveAuditOrigin({
    tenantId: input.tenantId,
    operatorId: input.operatorId,
    operatorName: input.operatorName ?? null,
    metadata: baseDetails,
    override: input.originOverride,
  });

  // N3: Nunca gravar "Operador" / "Sistema" genérico quando houver operatorId humano válido
  let resolvedActorName = origin.actorName;
  if (
    origin.actorOperatorId &&
    origin.actorType === "human" &&
    origin.sourceChannel !== "mcp" &&
    origin.sourceChannel !== "webhook" &&
    isGenericAuditActorName(resolvedActorName)
  ) {
    const realName = await resolveRealOperatorName(input.tenantId, origin.actorOperatorId);
    if (realName) {
      resolvedActorName = realName;
    }
  }

  const finalActorName =
    (!isGenericAuditActorName(resolvedActorName) ? resolvedActorName : null) ||
    (!isGenericAuditActorName(input.operatorName) ? input.operatorName?.trim() || null : null) ||
    resolvedActorName ||
    input.operatorName ||
    "Sistema";

  const inferredEntityId =
    input.entityId ||
    (typeof baseDetails.entityId === "string" && baseDetails.entityId) ||
    (typeof baseDetails.dealId === "string" && baseDetails.dealId) ||
    (typeof baseDetails.contactId === "string" && baseDetails.contactId) ||
    (typeof baseDetails.accountId === "string" && baseDetails.accountId) ||
    (typeof baseDetails.taskId === "string" && baseDetails.taskId) ||
    (typeof baseDetails.activityId === "string" && baseDetails.activityId) ||
    (typeof baseDetails.conversationId === "string" && baseDetails.conversationId) ||
    null;

  const enrichedDetails: Record<string, unknown> = {
    ...baseDetails,
    actorType: origin.actorType,
    sourceChannel: origin.sourceChannel,
    actorName: finalActorName,
    ...(origin.clientIp ? { clientIp: origin.clientIp } : {}),
    ...(origin.mcpKeyId ? { mcpKeyId: origin.mcpKeyId } : {}),
    ...(origin.mcpKeyLabel ? { mcpKeyLabel: origin.mcpKeyLabel } : {}),
    ...(origin.mcpToolName ? { mcpToolName: origin.mcpToolName } : {}),
  };

  await executor.insert(crmActionHistory).values({
    id: crypto.randomUUID(),
    tenantId: input.tenantId,
    operatorId: origin.actorOperatorId,
    operatorName: finalActorName,
    action: input.action,
    entityType: input.entityType,
    entityId: inferredEntityId,
    actorType: origin.actorType,
    sourceChannel: origin.sourceChannel,
    clientIp: origin.clientIp,
    mcpKeyId: origin.mcpKeyId,
    mcpKeyLabel: origin.mcpKeyLabel,
    itemCount: input.itemCount,
    details: enrichedDetails,
  });
}
