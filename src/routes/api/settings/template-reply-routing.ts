import { createFileRoute } from "@tanstack/react-router";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../../../db";
import { operators, sectors } from "../../../db/schema";
import { requireSession } from "../../../lib/auth-session";
import {
  getTemplateReplyRoutingConfig,
  normalizeTemplateReplyRoutingConfig,
  saveTemplateReplyRoutingConfig,
  type TemplateReplyRoutingRule,
} from "../../../lib/whatsapp/template-reply-routing";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const Route = createFileRoute("/api/settings/template-reply-routing")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        if (session.operator.role !== "admin") {
          return jsonResponse({ error: "Permissão insuficiente.", code: "FORBIDDEN" }, 403);
        }

        const tenantId = session.tenantId;
        const [loaded, tenantOps, tenantSectors] = await Promise.all([
          getTemplateReplyRoutingConfig(db, tenantId),
          db
            .select({ id: operators.id, name: operators.name, email: operators.email })
            .from(operators)
            .where(eq(operators.tenantId, tenantId))
            .orderBy(asc(operators.name)),
          db
            .select({ id: sectors.id, name: sectors.name })
            .from(sectors)
            .where(eq(sectors.tenantId, tenantId))
            .orderBy(asc(sectors.name)),
        ]);

        const opById = new Map(tenantOps.map((op) => [op.id, op]));
        const secById = new Map(tenantSectors.map((sec) => [sec.id, sec]));

        const enrichedRules = loaded.config.rules.map((rule) => {
          const validOpIds = rule.operatorIds.filter((id) => opById.has(id));
          const nextIdx = validOpIds.length > 0 ? rule.cursorIndex % validOpIds.length : 0;
          const nextOpId = validOpIds[nextIdx] || null;
          return {
            ...rule,
            sectorName: rule.sectorId ? secById.get(rule.sectorId)?.name || null : null,
            operators: rule.operatorIds.map((id) => ({
              id,
              name: opById.get(id)?.name || null,
              email: opById.get(id)?.email || null,
              exists: opById.has(id),
              assignedCount: Number(rule.countsByOperatorId[id] || 0),
            })),
            nextOperator: nextOpId
              ? { id: nextOpId, name: opById.get(nextOpId)?.name || null }
              : null,
          };
        });

        return jsonResponse({
          tenantId,
          enabled: loaded.enabled,
          rules: enrichedRules,
        });
      },

      PUT: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        if (session.operator.role !== "admin") {
          return jsonResponse({ error: "Permissão insuficiente.", code: "FORBIDDEN" }, 403);
        }

        const tenantId = session.tenantId;
        let body: Record<string, unknown>;
        try {
          body = (await request.json()) as Record<string, unknown>;
        } catch {
          return jsonResponse({ error: "Corpo JSON inválido." }, 400);
        }

        const enabled = body.enabled !== false;
        const resetCounters = body.resetCounters === true;
        const incomingConfig = normalizeTemplateReplyRoutingConfig({ rules: body.rules });

        // Valida que todos os operatorIds e sectorIds pertencem estritamente ao tenantId da sessão
        const allOpIds = Array.from(
          new Set(incomingConfig.rules.flatMap((rule) => rule.operatorIds)),
        );
        const allSectorIds = Array.from(
          new Set(
            incomingConfig.rules
              .map((rule) => rule.sectorId)
              .filter((id): id is string => Boolean(id)),
          ),
        );

        const [validOps, validSectors, current] = await Promise.all([
          allOpIds.length
            ? db
                .select({ id: operators.id })
                .from(operators)
                .where(and(eq(operators.tenantId, tenantId), inArray(operators.id, allOpIds)))
            : Promise.resolve([]),
          allSectorIds.length
            ? db
                .select({ id: sectors.id })
                .from(sectors)
                .where(and(eq(sectors.tenantId, tenantId), inArray(sectors.id, allSectorIds)))
            : Promise.resolve([]),
          getTemplateReplyRoutingConfig(db, tenantId),
        ]);

        const validOpSet = new Set(validOps.map((o) => o.id));
        const invalidOps = allOpIds.filter((id) => !validOpSet.has(id));
        if (invalidOps.length > 0) {
          return jsonResponse(
            { error: `Operador(es) não pertencem ao tenant: ${invalidOps.join(", ")}` },
            400,
          );
        }

        const validSectorSet = new Set(validSectors.map((s) => s.id));
        const invalidSectors = allSectorIds.filter((id) => !validSectorSet.has(id));
        if (invalidSectors.length > 0) {
          return jsonResponse(
            { error: `Setor(es) não pertencem ao tenant: ${invalidSectors.join(", ")}` },
            400,
          );
        }

        const currentById = new Map<string, TemplateReplyRoutingRule>(
          current.config.rules.map((r) => [r.id, r]),
        );

        const mergedRules: TemplateReplyRoutingRule[] = incomingConfig.rules.map((rule) => {
          const prev = currentById.get(rule.id);
          if (!prev || resetCounters) {
            return {
              ...rule,
              cursorIndex: 0,
              countsByOperatorId: {},
              lastAssignedAt: null,
              history: [],
            };
          }
          return {
            ...rule,
            cursorIndex: prev.cursorIndex,
            countsByOperatorId: prev.countsByOperatorId,
            lastAssignedAt: prev.lastAssignedAt || null,
            history: prev.history || [],
          };
        });

        const saved = await saveTemplateReplyRoutingConfig(
          db,
          tenantId,
          { version: 1, rules: mergedRules },
          enabled,
        );

        return jsonResponse({
          success: true,
          tenantId,
          enabled: saved.enabled,
          rules: saved.config.rules,
        });
      },
    },
  },
});
