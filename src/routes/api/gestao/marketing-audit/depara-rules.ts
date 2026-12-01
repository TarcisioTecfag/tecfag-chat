import { createFileRoute } from "@tanstack/react-router";
import { asc, eq } from "drizzle-orm";
import { db } from "../../../../db";
import { rdMarketingFlows } from "../../../../db/schema";
import { requirePermission, requireSession } from "../../../../lib/auth-session";
import {
  createPhraseDeparaRule,
  deletePhraseDeparaRule,
  listPhraseDeparaRules,
  matchPhraseAgainstDeparaRules,
  normalizePhraseForDepara,
  seedDefaultPhraseDeparaRules,
  updatePhraseDeparaRule,
  type CreatePhraseDeparaRuleInput,
  type UpdatePhraseDeparaRuleInput,
} from "../../../../lib/marketing/phrase-depara-matcher";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export const Route = createFileRoute("/api/gestao/marketing-audit/depara-rules")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        const denied = requirePermission(
          session,
          (perms) =>
            perms?.views?.monitor !== false && perms?.monitor?.canAccessMarketingAudit === true,
          "Permissão insuficiente para visualizar regras De-Para.",
        );
        if (denied) return denied;

        const url = new URL(request.url);
        const queryTenantId = url.searchParams.get("tenantId");
        if (queryTenantId && queryTenantId !== tenantId) {
          return jsonResponse(
            { error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" },
            403,
          );
        }

        try {
          const [rules, flowRows] = await Promise.all([
            listPhraseDeparaRules(tenantId),
            db
              .select({
                id: rdMarketingFlows.id,
                settings: rdMarketingFlows.settings,
              })
              .from(rdMarketingFlows)
              .where(eq(rdMarketingFlows.tenantId, tenantId))
              .orderBy(asc(rdMarketingFlows.createdAt)),
          ]);

          const rdFlows = flowRows.map((flow) => ({
            id: flow.id,
            name: flow.settings?.name?.trim() || flow.id,
            enabled: Boolean(flow.settings?.enabled),
          }));

          return jsonResponse({ rules, rdFlows });
        } catch (err: unknown) {
          console.error("[GET /api/gestao/marketing-audit/depara-rules] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao listar regras De-Para.",
              code: "INTERNAL_ERROR",
            },
            500,
          );
        }
      },

      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        const denied = requirePermission(
          session,
          (perms) =>
            perms?.views?.monitor !== false && perms?.monitor?.canManageMarketingAudit === true,
          "Permissão insuficiente para gerenciar regras De-Para.",
        );
        if (denied) return denied;

        let body: Record<string, unknown>;
        try {
          const parsed = await request.json();
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return jsonResponse({ error: "Payload JSON inválido.", code: "BAD_REQUEST" }, 400);
          }
          body = parsed as Record<string, unknown>;
        } catch {
          return jsonResponse({ error: "Corpo JSON inválido.", code: "BAD_REQUEST" }, 400);
        }

        if (
          typeof body.tenantId === "string" &&
          body.tenantId.trim() &&
          body.tenantId.trim() !== tenantId
        ) {
          return jsonResponse(
            { error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" },
            403,
          );
        }

        try {
          if (body.action === "seed_defaults") {
            const seeded = await seedDefaultPhraseDeparaRules(tenantId);
            return jsonResponse(seeded, 200);
          }

          if (body.action === "simulate") {
            const text = typeof body.text === "string" ? body.text : "";
            const normalized = normalizePhraseForDepara(text);
            const rules = await listPhraseDeparaRules(tenantId, {
              onlyEnabled: body.includeDisabled === true ? false : true,
            });
            const match = matchPhraseAgainstDeparaRules(text, rules);
            return jsonResponse({ normalized, match }, 200);
          }

          const input: CreatePhraseDeparaRuleInput = {
            phrase: typeof body.phrase === "string" ? body.phrase : "",
            ruleType: body.ruleType === "fixed_source" ? "fixed_source" : "rd_conversion",
            primaryCampaign: typeof body.primaryCampaign === "string" ? body.primaryCampaign : "",
            secondaryCampaign:
              body.secondaryCampaign === null || body.secondaryCampaign === undefined
                ? null
                : String(body.secondaryCampaign),
            rdFlowIds: Array.isArray(body.rdFlowIds)
              ? body.rdFlowIds.filter((id): id is string => typeof id === "string")
              : undefined,
            fixedSource:
              body.fixedSource === null || body.fixedSource === undefined
                ? null
                : String(body.fixedSource),
            ambiguousRequiresReview: Boolean(body.ambiguousRequiresReview),
            priority: body.priority !== undefined ? Number(body.priority) : undefined,
            enabled: body.enabled !== undefined ? Boolean(body.enabled) : true,
            notes: body.notes === null || body.notes === undefined ? null : String(body.notes),
          };

          const rule = await createPhraseDeparaRule(tenantId, input);
          return jsonResponse({ rule }, 201);
        } catch (err: unknown) {
          const msg =
            err instanceof Error && err.message ? err.message : "Erro ao processar regra De-Para.";
          const isValidation =
            msg.includes("Informe") || msg.includes("obrigatório") || msg.includes("inválid");
          return jsonResponse(
            { error: msg, code: isValidation ? "BAD_REQUEST" : "INTERNAL_ERROR" },
            isValidation ? 400 : 500,
          );
        }
      },

      PATCH: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        const denied = requirePermission(
          session,
          (perms) =>
            perms?.views?.monitor !== false && perms?.monitor?.canManageMarketingAudit === true,
          "Permissão insuficiente para atualizar regras De-Para.",
        );
        if (denied) return denied;

        let body: Record<string, unknown>;
        try {
          const parsed = await request.json();
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return jsonResponse({ error: "Payload JSON inválido.", code: "BAD_REQUEST" }, 400);
          }
          body = parsed as Record<string, unknown>;
        } catch {
          return jsonResponse({ error: "Corpo JSON inválido.", code: "BAD_REQUEST" }, 400);
        }

        if (
          typeof body.tenantId === "string" &&
          body.tenantId.trim() &&
          body.tenantId.trim() !== tenantId
        ) {
          return jsonResponse(
            { error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" },
            403,
          );
        }

        const id = typeof body.id === "string" ? body.id.trim() : "";
        if (!id) {
          return jsonResponse({ error: "Campo 'id' é obrigatório.", code: "BAD_REQUEST" }, 400);
        }

        const patch: UpdatePhraseDeparaRuleInput = {};
        if (body.phrase !== undefined) patch.phrase = String(body.phrase);
        if (body.ruleType !== undefined) {
          patch.ruleType = body.ruleType === "fixed_source" ? "fixed_source" : "rd_conversion";
        }
        if (body.primaryCampaign !== undefined)
          patch.primaryCampaign = String(body.primaryCampaign);
        if (body.secondaryCampaign !== undefined) {
          patch.secondaryCampaign =
            body.secondaryCampaign === null ? null : String(body.secondaryCampaign);
        }
        if (Array.isArray(body.rdFlowIds)) {
          patch.rdFlowIds = body.rdFlowIds.filter((fid): fid is string => typeof fid === "string");
        }
        if (body.fixedSource !== undefined) {
          patch.fixedSource = body.fixedSource === null ? null : String(body.fixedSource);
        }
        if (body.ambiguousRequiresReview !== undefined) {
          patch.ambiguousRequiresReview = Boolean(body.ambiguousRequiresReview);
        }
        if (body.priority !== undefined) patch.priority = Number(body.priority);
        if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
        if (body.notes !== undefined) {
          patch.notes = body.notes === null ? null : String(body.notes);
        }

        try {
          const updated = await updatePhraseDeparaRule(tenantId, id, patch);
          if (!updated) {
            return jsonResponse({ error: "Regra De-Para não encontrada.", code: "NOT_FOUND" }, 404);
          }
          return jsonResponse({ rule: updated });
        } catch (err: unknown) {
          const msg =
            err instanceof Error && err.message ? err.message : "Erro ao atualizar regra De-Para.";
          const isValidation = msg.includes("inválid") || msg.includes("vazia");
          return jsonResponse(
            { error: msg, code: isValidation ? "BAD_REQUEST" : "INTERNAL_ERROR" },
            isValidation ? 400 : 500,
          );
        }
      },

      DELETE: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        const denied = requirePermission(
          session,
          (perms) =>
            perms?.views?.monitor !== false && perms?.monitor?.canManageMarketingAudit === true,
          "Permissão insuficiente para remover regras De-Para.",
        );
        if (denied) return denied;

        const url = new URL(request.url);
        const queryTenantId = url.searchParams.get("tenantId");
        if (queryTenantId && queryTenantId !== tenantId) {
          return jsonResponse(
            { error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" },
            403,
          );
        }

        let id = (url.searchParams.get("id") || "").trim();
        if (!id) {
          try {
            const body = (await request.json()) as Record<string, unknown>;
            if (
              typeof body?.tenantId === "string" &&
              body.tenantId.trim() &&
              body.tenantId.trim() !== tenantId
            ) {
              return jsonResponse(
                { error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" },
                403,
              );
            }
            if (typeof body?.id === "string") id = body.id.trim();
          } catch {
            // DELETE sem body
          }
        }

        if (!id) {
          return jsonResponse({ error: "Parâmetro 'id' é obrigatório.", code: "BAD_REQUEST" }, 400);
        }

        try {
          const deleted = await deletePhraseDeparaRule(tenantId, id);
          if (!deleted) {
            return jsonResponse({ error: "Regra De-Para não encontrada.", code: "NOT_FOUND" }, 404);
          }
          return jsonResponse({ deleted: true, id });
        } catch (err: unknown) {
          console.error("[DELETE /api/gestao/marketing-audit/depara-rules] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao remover regra De-Para.",
              code: "INTERNAL_ERROR",
            },
            500,
          );
        }
      },
    },
  },
});
