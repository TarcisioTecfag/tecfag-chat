import { createFileRoute } from "@tanstack/react-router";
import { resolveConversationConnection } from "../../../lib/whatsapp/connections";
import { and, eq } from "drizzle-orm";
import { db } from "../../../db";
import { channelConfigs, conversations } from "../../../db/schema";
import { requireSession } from "../../../lib/auth-session";
import { metaAdapter } from "../../../lib/whatsapp/adapters/meta";
import { getMetaServiceWindow } from "../../../lib/whatsapp/meta-policy";
import {
  filterMetaTemplatesForContext,
  filterMetaTemplatesForSector,
  getMetaTemplatesRestrictByStage,
  getOperatorSectorIds,
  isMetaTemplateGroupVisibleForSector,
  listMetaTemplateGroups,
  resolveConversationActiveDealStage,
} from "../../../lib/whatsapp/meta-templates";
import { requireConversationAccess } from "../../../lib/access-control/conversation-access";
import { isSiteConversationId } from "../../../lib/livechat/site-channel-policy";

export const Route = createFileRoute("/api/whatsapp/meta-state")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const tenantId = auth.session.tenantId;
        const url = new URL(request.url);
        const conversationId = url.searchParams.get("conversationId");
        if (!conversationId) return Response.json({ error: "conversationId é obrigatório" }, { status: 400 });
        if (conversationId === "valentina") {
          return Response.json({ activeProvider: "internal", window: null });
        }
        if (isSiteConversationId(conversationId)) {
          return Response.json({ activeProvider: "livechat", window: null });
        }
        const denied = await requireConversationAccess(auth.session, conversationId, { includeReadOnlyLookup: true });
        if (denied) return denied;

        const [conversation] = await db.select({ id: conversations.id }).from(conversations).where(and(
          eq(conversations.id, conversationId),
          eq(conversations.tenantId, tenantId)
        ));
        if (!conversation) return Response.json({ error: "Conversa não encontrada" }, { status: 404 });
        const target = await resolveConversationConnection(tenantId, conversationId);
        const config = { activeProvider: target.provider };
        if (config?.activeProvider !== "meta") {
          return Response.json({ activeProvider: config?.activeProvider || "baileys" });
        }

        const window = await getMetaServiceWindow(tenantId, conversationId);
        if (url.searchParams.get("templates") !== "1") {
          return Response.json({ activeProvider: "meta", window });
        }
        try {
          const preferredDealId = url.searchParams.get("dealId");
          const isAdmin = auth.session.operator.role === "admin";
          const [allTemplates, groups, restrictByStage, dealStage, operatorSectorIds] = await Promise.all([
            metaAdapter.listApprovedTemplates(tenantId),
            listMetaTemplateGroups(tenantId),
            getMetaTemplatesRestrictByStage(tenantId),
            resolveConversationActiveDealStage(tenantId, conversationId, preferredDealId),
            isAdmin ? Promise.resolve([] as string[]) : getOperatorSectorIds(tenantId, auth.session.operator.id),
          ]);
          const sectorAllowedTemplates = filterMetaTemplatesForSector(
            allTemplates,
            groups,
            operatorSectorIds,
            isAdmin,
          );
          const templates = filterMetaTemplatesForContext(
            sectorAllowedTemplates,
            groups,
            restrictByStage,
            dealStage,
          );
          const visibleGroupNames = new Set<string>();
          for (const g of groups) {
            if (!restrictByStage && isMetaTemplateGroupVisibleForSector(g, operatorSectorIds, isAdmin)) {
              visibleGroupNames.add(g.name);
            }
          }
          for (const t of templates) {
            for (const gName of t.customGroups || []) {
              const groupMeta = groups.find((g) => g.name.toLowerCase() === gName.toLowerCase());
              if (!groupMeta || isMetaTemplateGroupVisibleForSector(groupMeta, operatorSectorIds, isAdmin)) {
                visibleGroupNames.add(gName);
              }
            }
          }
          return Response.json({
            activeProvider: "meta",
            window,
            templates,
            fallbackTemplates: sectorAllowedTemplates.filter((item) => item.supported),
            customGroups: Array.from(visibleGroupNames),
            stageFilterMeta: {
              restricted: restrictByStage,
              totalCount: sectorAllowedTemplates.length,
              filteredCount: templates.length,
              ...dealStage,
            },
          });
        } catch (error: any) {
          return Response.json({ error: error.message || "Falha ao consultar templates da Meta" }, { status: 502 });
        }
      },
    },
  },
});

