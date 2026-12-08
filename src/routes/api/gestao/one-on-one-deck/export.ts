/**
 * /api/gestao/one-on-one-deck/export
 * ─────────────────────────────────────────────────────────────────────────────
 * Gera e retorna o PDF binário nativo 16:9 (960 × 540 pt via pdf-lib) pronto
 * para download imediato da apresentação mensal da equipe ou do PDF privado 1:1.
 *
 * Isolamento: requireSession + tenantId exclusivo da sessão + resolveGestaoScope.
 */

import { createFileRoute } from "@tanstack/react-router";
import { and, eq } from "drizzle-orm";
import { db } from "../../../../db";
import { oneOnOneDecks } from "../../../../db/schema";
import { requireSession } from "../../../../lib/auth-session";
import { resolveGestaoScope } from "../../../../lib/gestao-scope";
import {
  applyDeckOverrides,
  buildOneOnOneDeck,
  type DeckMode,
  type OneOnOneDeckOverrides,
} from "../../../../lib/one-on-one-deck-builder";
import { renderOneOnOneDeckPdf } from "../../../../lib/one-on-one-pdf-renderer";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function sanitizeFilename(input: string): string {
  return (input || "Relatorio")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
}

export const Route = createFileRoute("/api/gestao/one-on-one-deck/export")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        const allowed =
          session.operator.role === "admin" ||
          (session.permissions?.views?.analytics === true &&
            (session.permissions?.analytics?.canAccessPerformance === true ||
              session.permissions?.analytics?.canAccessAiReports === true ||
              session.permissions?.analytics?.canAccessOverview === true ||
              session.permissions?.analytics?.canAccessQuality === true));
        if (!allowed) {
          return new Response(
            JSON.stringify({ error: "Permissão insuficiente.", code: "FORBIDDEN" }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        try {
          const body = await request.json().catch(() => ({}));
          const url = new URL(request.url);
          const mode: DeckMode = body?.mode === "individual" ? "individual" : "team";
          const periodParam = String(body?.period || url.searchParams.get("period") || "month");
          const targetOperatorId = body?.targetOperatorId ? String(body.targetOperatorId) : null;
          const inlineOverrides: OneOnOneDeckOverrides | undefined =
            body?.overrides && typeof body.overrides === "object" ? body.overrides : undefined;

          const scope = await resolveGestaoScope(session, url.searchParams);
          const { payload, overrides: savedOverrides } = await buildOneOnOneDeck({
            tenantId,
            scope,
            periodParam,
            mode,
            targetOperatorId,
            createdBy: session.operator.id,
            skipAi: false,
            forceRegenerate: false,
          });

          const mergedOverrides: OneOnOneDeckOverrides = {
            ...savedOverrides,
            ...inlineOverrides,
            operators: {
              ...(savedOverrides?.operators || {}),
              ...(inlineOverrides?.operators || {}),
            },
          };

          if (inlineOverrides && Object.keys(inlineOverrides).length > 0) {
            await db
              .update(oneOnOneDecks)
              .set({
                editedOverrides: mergedOverrides as unknown as Record<string, unknown>,
                updatedAt: new Date(),
              })
              .where(
                and(eq(oneOnOneDecks.id, payload.deckId), eq(oneOnOneDecks.tenantId, tenantId)),
              )
              .catch(() => {});
          }

          const finalDeck = applyDeckOverrides(payload, mergedOverrides);
          const pdfBytes = await renderOneOnOneDeckPdf(finalDeck);

          const labelSlug = sanitizeFilename(
            mode === "individual" && finalDeck.targetOperatorName
              ? `1on1_${finalDeck.targetOperatorName}_${finalDeck.periodKey}`
              : `Feedback_${finalDeck.scopeLabel}_${finalDeck.periodKey}`,
          );

          return new Response(new Uint8Array(pdfBytes), {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type": "application/pdf",
              "Content-Disposition": `attachment; filename="${labelSlug}.pdf"`,
              "Cache-Control": "no-store",
            },
          });
        } catch (err: unknown) {
          console.error("[one-on-one-deck/export] Erro POST:", err);
          const isScopeErr =
            err instanceof Error && err.message.includes("fora do escopo de gestão");
          return new Response(
            JSON.stringify({
              error: isScopeErr ? err.message : "Não foi possível gerar o PDF 16:9.",
            }),
            {
              status: isScopeErr ? 403 : 500,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            },
          );
        }
      },
    },
  },
});
