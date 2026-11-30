import { createFileRoute } from "@tanstack/react-router";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../../db";
import { operators } from "../../../db/schema";
import { requireSession } from "../../../lib/auth-session";
import { PENDING_QUEUE_ANNOUNCEMENT_KEY } from "../../../lib/chat-pending-queue";

const ALLOWED_ANNOUNCEMENT_KEYS = new Set<string>([PENDING_QUEUE_ANNOUNCEMENT_KEY]);

export const Route = createFileRoute("/api/auth/announcements")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;

        try {
          const body = (await request.json().catch(() => ({}))) as { key?: unknown };
          const key = typeof body?.key === "string" ? body.key.trim() : "";
          if (!key || !ALLOWED_ANNOUNCEMENT_KEYS.has(key)) {
            return Response.json(
              { error: "Chave de aviso inválida.", code: "INVALID_ANNOUNCEMENT_KEY" },
              { status: 400 },
            );
          }

          const nowIso = new Date().toISOString();
          const patchObj = { [key]: nowIso };

          const [updated] = await db
            .update(operators)
            .set({
              seenFeatureAnnouncements: sql`COALESCE(${operators.seenFeatureAnnouncements}, '{}'::jsonb) || ${JSON.stringify(patchObj)}::jsonb`,
            })
            .where(
              and(eq(operators.id, session.operator.id), eq(operators.tenantId, session.tenantId)),
            )
            .returning({
              seenFeatureAnnouncements: operators.seenFeatureAnnouncements,
            });

          return Response.json(
            {
              success: true,
              key,
              seenAt: nowIso,
              seenFeatureAnnouncements:
                updated?.seenFeatureAnnouncements &&
                typeof updated.seenFeatureAnnouncements === "object"
                  ? updated.seenFeatureAnnouncements
                  : { ...(session.operator.seenFeatureAnnouncements || {}), ...patchObj },
            },
            { status: 200, headers: { "Cache-Control": "no-store" } },
          );
        } catch (err: unknown) {
          console.error("[api/auth/announcements POST] Erro ao salvar confirmação:", err);
          return Response.json(
            { error: "Falha ao registrar confirmação do aviso." },
            { status: 500 },
          );
        }
      },
    },
  },
});
