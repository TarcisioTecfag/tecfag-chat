/**
 * /api/gestao/recurrence-categories
 * ─────────────────────────────────────────────────────────────────────────────
 * CRUD da taxonomia de Recorrências por tenant (Pós-Venda, Suporte, Peças, Adm).
 * Isolado 100% por session.tenantId; gestores de setor ou admins podem gerenciar.
 */

import { createFileRoute } from "@tanstack/react-router";
import { and, eq } from "drizzle-orm";
import { db } from "../../../db";
import { recurrenceCategories } from "../../../db/schema";
import { requireSession, type AuthSessionContext } from "../../../lib/auth-session";
import { resolveGestaoScope } from "../../../lib/gestao-scope";
import { invalidateAllGestaoCachesForTenant } from "../../../lib/gestao-response-cache";
import {
  ensureDefaultRecurrenceCategories,
  slugifyRecurrenceKey,
} from "../../../lib/recurrence-taxonomy";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function canManageCategories(session: AuthSessionContext): Promise<boolean> {
  if (session?.operator?.role === "admin") return true;
  if (session?.permissions?.monitor?.canManageAudits === true) return true;
  if (session?.permissions?.security?.canManageSectors === true) return true;
  const scope = await resolveGestaoScope(session, null);
  return scope.isManager;
}

export const Route = createFileRoute("/api/gestao/recurrence-categories")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        const categories = await ensureDefaultRecurrenceCategories(tenantId);
        return json({ categories });
      },

      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!(await canManageCategories(session))) {
          return json(
            {
              error: "Apenas administradores ou gestores podem cadastrar categorias.",
              code: "FORBIDDEN",
            },
            403,
          );
        }

        const body = await request.json().catch(() => ({}));
        const label = String(body?.label || "")
          .trim()
          .slice(0, 80);
        if (label.length < 2) {
          return json({ error: "Informe um nome válido para a categoria." }, 400);
        }
        const description = String(body?.description || "")
          .trim()
          .slice(0, 300);
        const color =
          typeof body?.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color.trim())
            ? body.color.trim()
            : "#2563eb";
        const key = slugifyRecurrenceKey(body?.key || label);
        const appliesToProfiles = Array.isArray(body?.appliesToProfiles)
          ? body.appliesToProfiles.map(String)
          : ["pos_venda", "pecas", "geral"];

        const existing = await ensureDefaultRecurrenceCategories(tenantId);
        if (existing.some((c) => c.key === key)) {
          return json({ error: `Já existe uma categoria com a chave "${key}".` }, 409);
        }

        const now = new Date();
        const id = `rcat-${tenantId}-${key}-${Date.now().toString(36)}`;
        const [created] = await db
          .insert(recurrenceCategories)
          .values({
            id,
            tenantId,
            key,
            label,
            description,
            appliesToProfiles,
            color,
            sortOrder: (existing.length + 1) * 10,
            isActive: true,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        invalidateAllGestaoCachesForTenant(tenantId);
        return json({ category: created }, 201);
      },

      PATCH: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!(await canManageCategories(session))) {
          return json(
            { error: "Permissão insuficiente para editar categorias.", code: "FORBIDDEN" },
            403,
          );
        }

        const body = await request.json().catch(() => ({}));
        const id = String(body?.id || "").trim();
        if (!id) return json({ error: "ID da categoria é obrigatório." }, 400);

        const patch: Partial<typeof recurrenceCategories.$inferInsert> = {
          updatedAt: new Date(),
        };
        if (typeof body?.label === "string" && body.label.trim().length >= 2) {
          patch.label = body.label.trim().slice(0, 80);
        }
        if (typeof body?.description === "string") {
          patch.description = body.description.trim().slice(0, 300);
        }
        if (typeof body?.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color.trim())) {
          patch.color = body.color.trim();
        }
        if (typeof body?.isActive === "boolean") {
          patch.isActive = body.isActive;
        }
        if (Array.isArray(body?.appliesToProfiles)) {
          patch.appliesToProfiles = body.appliesToProfiles.map(String);
        }

        const [updated] = await db
          .update(recurrenceCategories)
          .set(patch)
          .where(and(eq(recurrenceCategories.id, id), eq(recurrenceCategories.tenantId, tenantId)))
          .returning();

        if (!updated) {
          return json({ error: "Categoria não encontrada." }, 404);
        }

        invalidateAllGestaoCachesForTenant(tenantId);
        return json({ category: updated });
      },

      DELETE: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!(await canManageCategories(session))) {
          return json({ error: "Permissão insuficiente.", code: "FORBIDDEN" }, 403);
        }

        const url = new URL(request.url);
        const id = (url.searchParams.get("id") || "").trim();
        if (!id) return json({ error: "ID obrigatório." }, 400);

        // Soft-disable para preservar histórico de auditorias já classificadas
        const [updated] = await db
          .update(recurrenceCategories)
          .set({ isActive: false, updatedAt: new Date() })
          .where(and(eq(recurrenceCategories.id, id), eq(recurrenceCategories.tenantId, tenantId)))
          .returning();

        if (!updated) return json({ error: "Categoria não encontrada." }, 404);

        invalidateAllGestaoCachesForTenant(tenantId);
        return json({ success: true, category: updated });
      },
    },
  },
});
