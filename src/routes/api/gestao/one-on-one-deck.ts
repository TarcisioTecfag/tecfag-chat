/**
 * /api/gestao/one-on-one-deck
 * ─────────────────────────────────────────────────────────────────────────────
 * - GET: gera ou recupera do cache o preview estruturado do Deck de Apresentação
 *   Mensal / One-on-One (mode=team | mode=individual) respeitando o escopo do gestor.
 * - POST: salva edições manuais da Patrícia/Gestor (action=save_overrides) ou
 *   regera a síntese narrativa via Vertex AI (action=regenerate_ai).
 */

import { createFileRoute } from "@tanstack/react-router";
import { and, eq } from "drizzle-orm";
import { db } from "../../../db";
import { oneOnOneDecks } from "../../../db/schema";
import { requireSession, type AuthSessionContext } from "../../../lib/auth-session";
import { resolveGestaoScope, serializeGestaoScopeMeta } from "../../../lib/gestao-scope";
import {
  applyDeckOverrides,
  buildOneOnOneDeck,
  type DeckMode,
  type OneOnOneDeckOverrides,
} from "../../../lib/one-on-one-deck-builder";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function canUseOneOnOneDeck(session: AuthSessionContext): boolean {
  if (session?.operator?.role === "admin") return true;
  if (session?.permissions?.views?.analytics === true) {
    const a = session.permissions.analytics || {};
    if (
      a.canAccessPerformance === true ||
      a.canAccessAiReports === true ||
      a.canAccessOverview === true ||
      a.canAccessQuality === true
    ) {
      return true;
    }
  }
  return false;
}

export const Route = createFileRoute("/api/gestao/one-on-one-deck")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!canUseOneOnOneDeck(session)) {
          return json({ error: "Permissão insuficiente.", code: "FORBIDDEN" }, 403);
        }

        const url = new URL(request.url);
        const queryTenantId = url.searchParams.get("tenantId");
        if (queryTenantId && queryTenantId !== tenantId) {
          return json({ error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" }, 403);
        }

        const rawMode = (url.searchParams.get("mode") || "team").toLowerCase();
        const mode: DeckMode = rawMode === "individual" ? "individual" : "team";
        const periodParam = url.searchParams.get("period") || "month";
        const targetOperatorId =
          url.searchParams.get("targetOperatorId") || url.searchParams.get("operatorId") || null;
        const skipAi = url.searchParams.get("skipAi") === "1";
        const forceRegenerate = url.searchParams.get("refresh") === "1";

        try {
          const scope = await resolveGestaoScope(session, url.searchParams);
          const { payload, overrides, cached } = await buildOneOnOneDeck({
            tenantId,
            scope,
            periodParam,
            mode,
            targetOperatorId,
            createdBy: session.operator.id,
            skipAi,
            forceRegenerate,
          });

          const effectiveDeck = applyDeckOverrides(payload, overrides);
          return json({
            deck: effectiveDeck,
            overrides,
            cached,
            scopeMeta: serializeGestaoScopeMeta(scope),
            availableOperators: scope.visibleOperators.map((o) => ({
              id: o.id,
              name: o.name,
              sectorName: o.sectorName,
              avatar: o.avatar ?? null,
            })),
          });
        } catch (err: unknown) {
          console.error("[one-on-one-deck] Erro GET:", err);
          const isScopeErr =
            err instanceof Error && err.message.includes("fora do escopo de gestão");
          return json(
            {
              error: isScopeErr
                ? err.message
                : "Não foi possível montar a prévia da apresentação 1:1.",
            },
            isScopeErr ? 403 : 500,
          );
        }
      },

      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!canUseOneOnOneDeck(session)) {
          return json({ error: "Permissão insuficiente.", code: "FORBIDDEN" }, 403);
        }

        try {
          const body = await request.json().catch(() => ({}));
          const action = String(body?.action || "");
          const url = new URL(request.url);

          if (action === "save_overrides") {
            const deckId = String(body?.deckId || "").trim();
            if (!deckId) return json({ error: "deckId obrigatório." }, 400);
            const overrides: OneOnOneDeckOverrides =
              body?.overrides && typeof body.overrides === "object" ? body.overrides : {};

            const [updated] = await db
              .update(oneOnOneDecks)
              .set({
                editedOverrides: overrides as unknown as Record<string, unknown>,
                updatedAt: new Date(),
              })
              .where(and(eq(oneOnOneDecks.id, deckId), eq(oneOnOneDecks.tenantId, tenantId)))
              .returning({ id: oneOnOneDecks.id });

            if (!updated) {
              return json({ error: "Rascunho de apresentação não encontrado." }, 404);
            }
            return json({ success: true, deckId: updated.id });
          }

          if (action === "regenerate_ai") {
            const mode: DeckMode = body?.mode === "individual" ? "individual" : "team";
            const periodParam = String(body?.period || "month");
            const targetOperatorId = body?.targetOperatorId ? String(body.targetOperatorId) : null;
            const scope = await resolveGestaoScope(session, url.searchParams);

            const { payload, overrides } = await buildOneOnOneDeck({
              tenantId,
              scope,
              periodParam,
              mode,
              targetOperatorId,
              createdBy: session.operator.id,
              skipAi: false,
              forceRegenerate: true,
            });
            return json({
              success: true,
              deck: applyDeckOverrides(payload, overrides),
              overrides,
            });
          }

          return json({ error: "Ação inválida." }, 400);
        } catch (err: unknown) {
          console.error("[one-on-one-deck] Erro POST:", err);
          const isScopeErr =
            err instanceof Error && err.message.includes("fora do escopo de gestão");
          return json(
            {
              error: isScopeErr
                ? err.message
                : "Não foi possível processar a atualização da apresentação 1:1.",
            },
            isScopeErr ? 403 : 500,
          );
        }
      },
    },
  },
});
