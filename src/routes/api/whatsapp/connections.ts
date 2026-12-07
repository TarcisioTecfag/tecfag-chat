import { randomUUID } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../../../db";
import {
  agentConfigs,
  channelConfigs,
  operators,
  whatsappConnections,
  whatsappConnectionGroupAccess,
  whatsappConnectionContacts,
  contactChannelIdentities,
  conversations,
  messages,
  mediaFiles,
  pendingInbounds,
  agentFlowStates,
  crmActionHistory,
  accessGroups,
} from "../../../db/schema";
import { requireSession } from "../../../lib/auth-session";
import { canManageWhatsappConnection } from "../../../lib/access-control/channel-permissions";
import { conversationReadRules } from "../../../lib/access-control/conversation-policy";
import {
  whatsappConnectionAccessCondition,
  hasWhatsappConnectionAccess,
} from "../../../lib/access-control/conversation-access";
import { SessionManager } from "../../../lib/baileys/session-manager";
import {
  connectionEncryptionReady,
  decryptConnectionAuth,
} from "../../../lib/whatsapp/connection-crypto";
import {
  CORPORATE_CONNECTION,
  multiConnectionEnabled,
  ownsConnection,
} from "../../../lib/whatsapp/connection-policy";
import {
  prepareWhatsappConversation,
  WhatsappPreparationError,
} from "../../../lib/whatsapp/prepare-conversation";

const headers = { "Cache-Control": "no-store" };
export const Route = createFileRoute("/api/whatsapp/connections")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const rules = conversationReadRules(session);
        if (!rules.enabled || !rules.channels.includes("whatsapp"))
          return Response.json({ error: "Permissão insuficiente." }, { status: 403 });
        if (!multiConnectionEnabled(session.tenantId))
          return Response.json({ enabled: false, connections: [] }, { headers });
        const requestedId = new URL(request.url).searchParams.get("id");
        const rows = await db
          .select()
          .from(whatsappConnections)
          .where(
            and(
              eq(whatsappConnections.tenantId, session.tenantId),
              whatsappConnectionAccessCondition(session, "send"),
            ),
          );
        if (requestedId) {
          const row = rows.find((r) => r.id === requestedId);
          if (!row) return Response.json({ error: "Conexão não encontrada." }, { status: 404 });
          if (row.ownerOperatorId !== session.operator.id && !canManageWhatsappConnection(session))
            return Response.json(
              { error: "Sem permissão para parear esta conexão." },
              { status: 403 },
            );
          const liveLease = row.leaseUntil && row.leaseUntil.getTime() > Date.now();
          const qr =
            liveLease &&
            row.qrEncrypted &&
            row.qrExpiresAt &&
            row.qrExpiresAt.getTime() > Date.now() &&
            row.enabled
              ? decryptConnectionAuth(session.tenantId, `${row.id}:qr`, row.qrEncrypted)
              : null;
          return Response.json(
            {
              id: row.id,
              status: liveLease ? row.baileysSessionStatus : "disconnected",
              qr,
              phone: row.baileysPairedPhone,
              error: row.lastError,
            },
            { headers },
          );
        }
        const canManage = session.operator.role === "admin" && canManageWhatsappConnection(session);
        const [groups, grants] = await Promise.all([
          canManage
            ? db
                .select({ id: accessGroups.id, name: accessGroups.name })
                .from(accessGroups)
                .where(eq(accessGroups.tenantId, session.tenantId))
            : Promise.resolve([]),
          rows.length
            ? db
                .select()
                .from(whatsappConnectionGroupAccess)
                .where(
                  and(
                    eq(whatsappConnectionGroupAccess.tenantId, session.tenantId),
                    inArray(
                      whatsappConnectionGroupAccess.connectionId,
                      rows.map((r) => r.id),
                    ),
                    canManage
                      ? undefined
                      : session.operator.groupId
                        ? eq(whatsappConnectionGroupAccess.groupId, session.operator.groupId)
                        : sql`false`,
                  ),
                )
            : Promise.resolve([]),
        ]);
        const [corporate] = await db
          .select({
            activeProvider: channelConfigs.activeProvider,
            phone: channelConfigs.baileysPairedPhone,
            status: channelConfigs.connectionStatus,
          })
          .from(channelConfigs)
          .where(eq(channelConfigs.tenantId, session.tenantId));
        const isAdmin = session.operator.role === "admin";
        let dedicatedRoutingEnabled = false;
        try {
          const [toggleRow] = await db
            .select({ enabled: agentConfigs.enabled })
            .from(agentConfigs)
            .where(
              and(
                eq(agentConfigs.tenantId, session.tenantId),
                eq(agentConfigs.agentType, "whatsapp_dedicated_routing"),
              ),
            )
            .limit(1);
          dedicatedRoutingEnabled = toggleRow?.enabled === 1;
        } catch (err: any) {
          const code = err?.code ?? err?.cause?.code;
          if (code !== "42P01") throw err;
        }
        const ownEnabledBaileys = rows.filter(
          (row) =>
            row.enabled &&
            row.provider === "baileys" &&
            row.ownerOperatorId === session.operator.id,
        );
        const ownConnectedBaileys = ownEnabledBaileys.filter(
          (row) =>
            row.baileysSessionStatus === "connected" &&
            Boolean(row.leaseUntil && row.leaseUntil.getTime() > Date.now()),
        );
        const dedicatedConn = ownConnectedBaileys[0] || ownEnabledBaileys[0] || null;
        const isDedicatedBaileysUser = dedicatedRoutingEnabled && !isAdmin && Boolean(dedicatedConn);
        const hasOwnBaileysConnection = ownEnabledBaileys.length > 0;
        const hasConnectedPersonalBaileys = ownConnectedBaileys.length > 0;
        const hasDisconnectedPersonalBaileys =
          hasOwnBaileysConnection && !hasConnectedPersonalBaileys;
        const canUseNumberPicker = isAdmin || hasConnectedPersonalBaileys;
        return Response.json(
          {
            enabled: true,
            canUseNumberPicker,
            canSwitchDuringAttendance: canUseNumberPicker,
            hasOwnBaileysConnection,
            hasDisconnectedPersonalBaileys,
            dedicatedRoutingEnabled,
            isDedicatedBaileysUser,
            dedicatedConnectionId: dedicatedRoutingEnabled ? dedicatedConn?.id || null : null,
            canManage,
            accessGroups: groups,
            encryptionReady: connectionEncryptionReady(),
            connections: [
              {
                id: CORPORATE_CONNECTION,
                name: "WhatsApp da empresa",
                provider: corporate?.activeProvider || "baileys",
                phone: corporate?.activeProvider === "baileys" ? corporate.phone : null,
                status: corporate?.status || "disconnected",
                corporate: true,
                enabled: true,
                canSend: !isDedicatedBaileysUser,
                canPair: false,
              },
              ...rows.map((row) => ({
                id: row.id,
                name: row.name,
                provider: row.provider,
                ownerOperatorId: row.ownerOperatorId,
                phone: row.baileysPairedPhone,
                status:
                  row.leaseUntil && row.leaseUntil.getTime() > Date.now()
                    ? row.baileysSessionStatus
                    : "disconnected",
                enabled: row.enabled,
                capturePolicy: row.capturePolicy,
                error: row.lastError,
                corporate: false,
                canSend: ownsConnection(session, row),
                canPair: row.ownerOperatorId === session.operator.id || canManage,
                groupAccess: canManage
                  ? grants
                      .filter((g) => g.connectionId === row.id)
                      .map((g) => ({ groupId: g.groupId, canRead: g.canRead, canSend: g.canSend }))
                  : undefined,
              })),
            ],
          },
          { headers },
        );
      },
      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;
        const rules = conversationReadRules(session);
        if (!rules.enabled || !rules.channels.includes("whatsapp"))
          return Response.json({ error: "Permissão insuficiente." }, { status: 403 });
        if (!multiConnectionEnabled(tenantId))
          return Response.json({ error: "Múltiplas conexões não habilitadas." }, { status: 409 });
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object")
          return Response.json({ error: "Requisição inválida." }, { status: 400 });
        if (body.action === "set-dedicated-routing") {
          if (session.operator.role !== "admin" || !canManageWhatsappConnection(session))
            return Response.json({ error: "Permissão insuficiente." }, { status: 403 });
          if (typeof body.enabled !== "boolean")
            return Response.json({ error: "Informe o estado (ativo ou desativado)." }, { status: 400 });
          const now = new Date();
          const [existing] = await db
            .select({ id: agentConfigs.id, config: agentConfigs.config })
            .from(agentConfigs)
            .where(
              and(
                eq(agentConfigs.tenantId, tenantId),
                eq(agentConfigs.agentType, "whatsapp_dedicated_routing"),
              ),
            )
            .limit(1);
          const nextConfig = {
            ...((existing?.config as Record<string, unknown> | undefined) || {}),
            updatedAt: now.toISOString(),
            updatedByOperatorId: session.operator.id,
            updatedByOperatorName: session.operator.name,
          };
          if (existing) {
            await db
              .update(agentConfigs)
              .set({
                enabled: body.enabled ? 1 : 0,
                config: nextConfig,
                updatedAt: now,
              })
              .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.id, existing.id)));
          } else {
            await db.insert(agentConfigs).values({
              id: `cfg-wa-dedicated-${tenantId}`,
              tenantId,
              agentType: "whatsapp_dedicated_routing",
              enabled: body.enabled ? 1 : 0,
              config: nextConfig,
              createdAt: now,
              updatedAt: now,
            });
          }
          try {
            await db.insert(crmActionHistory).values({
              id: randomUUID(),
              tenantId,
              operatorId: session.operator.id,
              operatorName: session.operator.name,
              action: "toggle_dedicated_baileys_routing",
              entityType: "whatsapp_connection",
              itemCount: 1,
              details: { dedicatedRoutingEnabled: body.enabled },
            });
          } catch {}
          try {
            SessionManager.getInstance().notifyPublic(tenantId, {
              type: "connection_access_changed",
              dedicatedRoutingEnabled: body.enabled,
            });
            SessionManager.getInstance().notifyPublic(tenantId, {
              type: "whatsapp_connection_status",
              refreshOnly: true,
            });
          } catch {}
          return Response.json({ dedicatedRoutingEnabled: body.enabled }, { headers });
        }
        if (body.action === "create") {
          if (session.operator.role !== "admin" || !canManageWhatsappConnection(session))
            return Response.json({ error: "Permissão insuficiente." }, { status: 403 });
          const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
          const ownerOperatorId =
            typeof body.ownerOperatorId === "string" ? body.ownerOperatorId : "";
          if (!name || !ownerOperatorId || !["all", "selected"].includes(body.capturePolicy))
            return Response.json(
              { error: "Informe nome, titular e política de captura." },
              { status: 400 },
            );
          const [owner] = await db
            .select({ id: operators.id })
            .from(operators)
            .where(and(eq(operators.tenantId, tenantId), eq(operators.id, ownerOperatorId)));
          if (!owner) return Response.json({ error: "Titular não encontrado." }, { status: 404 });
          if (!connectionEncryptionReady())
            return Response.json(
              { error: "Configure a chave de proteção das novas conexões no servidor." },
              { status: 409 },
            );
          const id = randomUUID();
          await db
            .insert(whatsappConnections)
            .values({ id, tenantId, name, ownerOperatorId, capturePolicy: body.capturePolicy });
          try {
            SessionManager.getInstance().notifyPublic(tenantId, {
              type: "whatsapp_connection_status",
              refreshOnly: true,
            });
          } catch {
            // SSE notification is best-effort
          }
          return Response.json({ id }, { status: 201 });
        }
        const id = typeof body.connectionId === "string" ? body.connectionId : "";
        if (!id || id.length > 160)
          return Response.json({ error: "Conexão inválida." }, { status: 400 });
        const corporate = id === CORPORATE_CONNECTION;
        const [connection] = corporate
          ? []
          : await db
              .select()
              .from(whatsappConnections)
              .where(
                and(eq(whatsappConnections.tenantId, tenantId), eq(whatsappConnections.id, id)),
              );
        if (!corporate && (!connection || !(await hasWhatsappConnectionAccess(session, id))))
          return Response.json({ error: "Conexão não encontrada." }, { status: 404 });
        if (body.action === "set-group-access") {
          return Response.json(
            {
              error: "Configure as permissões no Controle de Acesso, dentro do grupo.",
              code: "GROUP_ACCESS_SETTINGS_MOVED",
            },
            { status: 409 },
          );
        }
        if (body.action === "start") {
          return Response.json(
            {
              error: "Escolha o número antes da captura e salve. Depois capture o atendimento.",
              code: "NUMBER_SELECTION_WORKFLOW_CHANGED",
            },
            { status: 409 },
          );
        }
        if (body.action === "prepare") {
          if (
            typeof body.sourceConversationId !== "string" ||
            !body.sourceConversationId ||
            body.sourceConversationId.length > 200 ||
            !Number.isInteger(body.expectedVersion) ||
            body.expectedVersion < 1
          )
            return Response.json(
              { error: "Informe o atendimento e sua versão atual." },
              { status: 400 },
            );
          try {
            const prepared = await prepareWhatsappConversation(session, {
              sourceConversationId: body.sourceConversationId,
              expectedVersion: body.expectedVersion,
              connectionId: corporate ? null : id,
              allowDisconnectedOwner: body.allowDisconnectedOwner === true,
            });
            try {
              SessionManager.getInstance().notifyPublic(tenantId, {
                type: "queue_update",
                conversationId: prepared.conversationId,
                queueState: prepared.queueState,
                operatorId: prepared.operatorId,
                sectorId: prepared.sectorId,
                version: prepared.version,
              });
            } catch {
              console.error("[WhatsApp] Número salvo; atualização do painel aguardando reconexão.");
            }
            return Response.json(prepared, { headers });
          } catch (cause) {
            if (cause instanceof WhatsappPreparationError)
              return Response.json(
                { error: cause.message, code: cause.code },
                { status: cause.status },
              );
            console.error("[WhatsApp] Falha ao preparar número; nenhuma captura foi realizada.");
            return Response.json(
              { error: "Não foi possível salvar o número do atendimento." },
              { status: 500 },
            );
          }
        }
        if (corporate || !connection)
          return Response.json(
            { error: "Gerencie a conexão principal nas configurações existentes." },
            { status: 400 },
          );
        if (body.action === "delete") {
          if (session.operator.role !== "admin" || !canManageWhatsappConnection(session))
            return Response.json({ error: "Permissão insuficiente." }, { status: 403 });
          try {
            if (typeof SessionManager.disposeConnection === "function") {
              await SessionManager.disposeConnection(tenantId, id);
            } else {
              await SessionManager.forConnection(tenantId, id)
                .disconnectSession(tenantId)
                .catch(() => {});
            }
          } catch {
            // Prossegue com a remoção segura no banco mesmo que o socket já estivesse encerrado
          }
          try {
            const deletion = await db.transaction(async (tx) => {
              const [targetConn] = await tx
                .select()
                .from(whatsappConnections)
                .where(
                  and(eq(whatsappConnections.tenantId, tenantId), eq(whatsappConnections.id, id)),
                )
                .for("update");
              if (!targetConn) return null;

              const affectedGrants = await tx
                .select({ groupId: whatsappConnectionGroupAccess.groupId })
                .from(whatsappConnectionGroupAccess)
                .where(
                  and(
                    eq(whatsappConnectionGroupAccess.tenantId, tenantId),
                    eq(whatsappConnectionGroupAccess.connectionId, id),
                  ),
                );

              const linkedConvs = await tx
                .select({ id: conversations.id })
                .from(conversations)
                .where(
                  and(
                    eq(conversations.tenantId, tenantId),
                    eq(conversations.whatsappConnectionId, id),
                  ),
                );
              const convIds = linkedConvs.map((c) => c.id);

              if (convIds.length > 0) {
                const flowRes: any = await tx.execute(
                  sql`SELECT to_regclass('public.agent_flow_states') AS reg`,
                );
                const hasFlowTable = Boolean(
                  Array.isArray(flowRes) ? flowRes[0]?.reg : flowRes?.rows?.[0]?.reg,
                );
                if (hasFlowTable && agentFlowStates) {
                  await tx
                    .delete(agentFlowStates)
                    .where(
                      and(
                        eq(agentFlowStates.tenantId, tenantId),
                        inArray(agentFlowStates.conversationId, convIds),
                      ),
                    );
                }
                await tx
                  .delete(mediaFiles)
                  .where(
                    and(
                      eq(mediaFiles.tenantId, tenantId),
                      inArray(mediaFiles.conversationId, convIds),
                    ),
                  );
                await tx
                  .delete(messages)
                  .where(
                    and(
                      eq(messages.tenantId, tenantId),
                      or(
                        inArray(messages.conversationId, convIds),
                        eq(messages.whatsappConnectionId, id),
                      ),
                    ),
                  );
                await tx
                  .delete(conversations)
                  .where(
                    and(
                      eq(conversations.tenantId, tenantId),
                      inArray(conversations.id, convIds),
                    ),
                  );
              } else {
                await tx
                  .delete(messages)
                  .where(
                    and(
                      eq(messages.tenantId, tenantId),
                      eq(messages.whatsappConnectionId, id),
                    ),
                  );
              }

              await tx
                .delete(pendingInbounds)
                .where(
                  and(
                    eq(pendingInbounds.tenantId, tenantId),
                    eq(pendingInbounds.whatsappConnectionId, id),
                  ),
                );
              await tx
                .delete(whatsappConnectionContacts)
                .where(
                  and(
                    eq(whatsappConnectionContacts.tenantId, tenantId),
                    eq(whatsappConnectionContacts.connectionId, id),
                  ),
                );
              await tx
                .delete(contactChannelIdentities)
                .where(
                  and(
                    eq(contactChannelIdentities.tenantId, tenantId),
                    eq(contactChannelIdentities.connectionId, id),
                  ),
                );
              await tx
                .delete(whatsappConnectionGroupAccess)
                .where(
                  and(
                    eq(whatsappConnectionGroupAccess.tenantId, tenantId),
                    eq(whatsappConnectionGroupAccess.connectionId, id),
                  ),
                );
              await tx
                .delete(whatsappConnections)
                .where(
                  and(eq(whatsappConnections.tenantId, tenantId), eq(whatsappConnections.id, id)),
                );

              await tx.insert(crmActionHistory).values({
                id: randomUUID(),
                tenantId,
                operatorId: session.operator.id,
                operatorName: session.operator.name,
                action: "delete_whatsapp_connection",
                entityType: "whatsapp_connection",
                itemCount: 1,
                details: {
                  connectionId: id,
                  name: targetConn.name,
                  pairedPhone: targetConn.baileysPairedPhone,
                  ownerOperatorId: targetConn.ownerOperatorId,
                  deletedConversations: convIds.length,
                },
              });

              return {
                groupIds: [...new Set(affectedGrants.map((g) => g.groupId))],
              };
            });

            if (!deletion) {
              return Response.json({ error: "Conexão não encontrada." }, { status: 404 });
            }

            for (const groupId of deletion.groupIds) {
              try {
                SessionManager.getInstance().notifyPublic(tenantId, {
                  type: "connection_access_changed",
                  groupId,
                });
              } catch {}
            }
            try {
              SessionManager.getInstance().notifyPublic(tenantId, {
                type: "whatsapp_connection_status",
                refreshOnly: true,
              });
            } catch {
              // SSE notification is best-effort
            }

            return Response.json({ deleted: true, id }, { headers });
          } catch (err) {
            console.error("[WhatsApp] Erro ao excluir conexão Baileys:", err);
            return Response.json(
              { error: "Não foi possível excluir a conexão Baileys." },
              { status: 500 },
            );
          }
        }
        if (!ownsConnection(session, connection))
          return Response.json(
            { error: "Somente o titular ou administrador autorizado pode gerenciar o pareamento." },
            { status: 403 },
          );
        const manager = SessionManager.forConnection(tenantId, id);
        if (
          connection.ownerOperatorId !== session.operator.id &&
          !canManageWhatsappConnection(session)
        )
          return Response.json(
            { error: "Sem permissão para gerenciar esta conexão." },
            { status: 403 },
          );
        if (body.action === "connect") {
          if (!connection.enabled || !connectionEncryptionReady())
            return Response.json(
              { error: "Conexão indisponível ou proteção não configurada." },
              { status: 409 },
            );
          const hasLiveLease = Boolean(
            connection.leaseUntil && connection.leaseUntil.getTime() > Date.now(),
          );
          const shouldResetStaleAuth =
            body.resetAuth === true ||
            (!hasLiveLease &&
              connection.baileysSessionStatus === "disconnected" &&
              Boolean(connection.lastError));
          if (shouldResetStaleAuth) {
            await db
              .update(whatsappConnections)
              .set({
                authEncrypted: null,
                qrEncrypted: null,
                qrExpiresAt: null,
                leaseToken: null,
                leaseUntil: null,
                lastError: null,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(whatsappConnections.tenantId, tenantId),
                  eq(whatsappConnections.id, id),
                  or(
                    isNull(whatsappConnections.leaseUntil),
                    sql`${whatsappConnections.leaseUntil} < now()`,
                  ),
                ),
              );
          } else {
            await db
              .update(whatsappConnections)
              .set({ lastError: null })
              .where(and(eq(whatsappConnections.tenantId, tenantId), eq(whatsappConnections.id, id)));
          }
          void manager
            .initSession(tenantId, { allowFreshQrRetryOn401: true })
            .catch(async () => {
              await db
                .update(whatsappConnections)
                .set({
                  lastError: "Não foi possível conectar. Verifique a sessão e tente novamente.",
                })
                .where(
                  and(eq(whatsappConnections.tenantId, tenantId), eq(whatsappConnections.id, id)),
                );
            })
            .catch(() =>
              console.error("[WhatsApp] Falha de conexão preservada para nova tentativa."),
            );
          return Response.json({ status: "connecting" }, { status: 202 });
        }
        if (body.action === "disconnect") {
          await manager.disconnectSession(tenantId).catch(() => {});
          const [revoked] = await db
            .update(whatsappConnections)
            .set({
              authEncrypted: null,
              qrEncrypted: null,
              qrExpiresAt: null,
              leaseToken: null,
              leaseUntil: null,
              baileysSessionStatus: "disconnected",
              lastError: null,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(whatsappConnections.tenantId, tenantId),
                eq(whatsappConnections.id, id),
              ),
            )
            .returning({ id: whatsappConnections.id });
          if (!revoked)
            return Response.json(
              { error: "Conexão não encontrada." },
              { status: 404 },
            );
          try {
            SessionManager.getInstance().notifyPublic(tenantId, {
              type: "whatsapp_connection_status",
              connectionId: id,
              status: "disconnected",
              lastError: null,
            });
          } catch {
            // SSE notification is best-effort
          }
          return Response.json({ status: "disconnected" });
        }
        return Response.json({ error: "Ação inválida." }, { status: 400 });
      },
    },
  },
});
