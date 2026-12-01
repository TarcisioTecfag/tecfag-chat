import { createFileRoute } from "@tanstack/react-router";
import { asc, eq } from "drizzle-orm";
import { db } from "../../../../db";
import { crmPipelines, rdMarketingFlows } from "../../../../db/schema";
import { requirePermission, requireSession } from "../../../../lib/auth-session";
import {
  ensureCwrCustomFields,
  invalidateCwrCustomFieldsCache,
  resolveCwrCustomFieldRefs,
  type CwrCustomFieldRefs,
} from "../../../../lib/marketing/cwr-custom-fields";
import {
  getMarketingAuditSettings,
  upsertMarketingAuditSettings,
  type MarketingAuditSettingsPatch,
} from "../../../../lib/marketing/marketing-audit-settings";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function serializeCwrFields(refs: CwrCustomFieldRefs) {
  return {
    tenantId: refs.tenantId,
    cwrPipelineId: refs.cwrPipelineId,
    scopedPipelineIds: refs.scopedPipelineIds,
    semiPersonnaliteField: refs.semiPersonnaliteField,
    machineInterestField: refs.machineInterestField,
    ready: Boolean(refs.semiPersonnaliteField && refs.machineInterestField),
    semiPersonnaliteFieldId: refs.semiPersonnaliteField?.id ?? null,
    machineInterestFieldId: refs.machineInterestField?.id ?? null,
  };
}

function pickSettingsPatch(body: Record<string, unknown>): MarketingAuditSettingsPatch {
  const patch: MarketingAuditSettingsPatch = {};
  if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
  if (typeof body.attributionEnabled === "boolean")
    patch.attributionEnabled = body.attributionEnabled;
  if (typeof body.attributionAutoMerge === "boolean")
    patch.attributionAutoMerge = body.attributionAutoMerge;
  if (body.windowBeforeSeconds !== undefined)
    patch.windowBeforeSeconds = Number(body.windowBeforeSeconds);
  if (body.windowAfterSeconds !== undefined)
    patch.windowAfterSeconds = Number(body.windowAfterSeconds);
  if (body.delayedRdLookbackMinutes !== undefined) {
    patch.delayedRdLookbackMinutes = Number(body.delayedRdLookbackMinutes);
  }
  if (typeof body.cwrClassificationEnabled === "boolean") {
    patch.cwrClassificationEnabled = body.cwrClassificationEnabled;
  }
  if (body.cwrConfidenceThreshold !== undefined) {
    patch.cwrConfidenceThreshold = Number(body.cwrConfidenceThreshold);
  }
  if (typeof body.triggerOnValueChange === "boolean")
    patch.triggerOnValueChange = body.triggerOnValueChange;
  if (typeof body.triggerOnProductsChange === "boolean") {
    patch.triggerOnProductsChange = body.triggerOnProductsChange;
  }
  if (typeof body.triggerOnOwnerChange === "boolean")
    patch.triggerOnOwnerChange = body.triggerOnOwnerChange;
  if (typeof body.triggerOnDealWon === "boolean") patch.triggerOnDealWon = body.triggerOnDealWon;
  if (body.reevalDebounceSeconds !== undefined) {
    patch.reevalDebounceSeconds = Number(body.reevalDebounceSeconds);
  }
  if (body.bulkIgnoreThreshold !== undefined)
    patch.bulkIgnoreThreshold = Number(body.bulkIgnoreThreshold);
  if (body.cwrPipelineId !== undefined) {
    patch.cwrPipelineId = body.cwrPipelineId === null ? null : String(body.cwrPipelineId);
  }
  if (body.semiPersonnaliteFieldId !== undefined) {
    patch.semiPersonnaliteFieldId =
      body.semiPersonnaliteFieldId === null ? null : String(body.semiPersonnaliteFieldId);
  }
  if (body.machineInterestFieldId !== undefined) {
    patch.machineInterestFieldId =
      body.machineInterestFieldId === null ? null : String(body.machineInterestFieldId);
  }
  return patch;
}

export const Route = createFileRoute("/api/gestao/marketing-audit/settings")({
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
          "Permissão insuficiente para visualizar configurações da Auditoria MKT.",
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
          const [settings, refs, flowRows, pipelineRows] = await Promise.all([
            getMarketingAuditSettings(tenantId),
            resolveCwrCustomFieldRefs(tenantId, { skipCache: true }),
            db
              .select({
                id: rdMarketingFlows.id,
                settings: rdMarketingFlows.settings,
              })
              .from(rdMarketingFlows)
              .where(eq(rdMarketingFlows.tenantId, tenantId))
              .orderBy(asc(rdMarketingFlows.createdAt)),
            db
              .select({
                id: crmPipelines.id,
                name: crmPipelines.name,
              })
              .from(crmPipelines)
              .where(eq(crmPipelines.tenantId, tenantId))
              .orderBy(asc(crmPipelines.orderIndex), asc(crmPipelines.createdAt)),
          ]);

          const rdFlows = flowRows.map((flow) => ({
            id: flow.id,
            name: flow.settings?.name?.trim() || flow.id,
            enabled: Boolean(flow.settings?.enabled),
          }));

          return jsonResponse({
            settings,
            cwrFields: serializeCwrFields(refs),
            rdFlows,
            pipelines: pipelineRows,
          });
        } catch (err: unknown) {
          console.error("[GET /api/gestao/marketing-audit/settings] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao carregar configurações da Auditoria MKT.",
              code: "INTERNAL_ERROR",
            },
            500,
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
          "Permissão insuficiente para alterar configurações da Auditoria MKT.",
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
          const patch = pickSettingsPatch(body);
          let settings = await upsertMarketingAuditSettings(tenantId, patch, session.operator.id);

          let refs: CwrCustomFieldRefs;
          if (body.provisionCwrFields === true) {
            refs = await ensureCwrCustomFields(tenantId, {
              operatorId: session.operator.id,
            });
            settings = await getMarketingAuditSettings(tenantId);
          } else {
            invalidateCwrCustomFieldsCache(tenantId);
            refs = await resolveCwrCustomFieldRefs(tenantId, { skipCache: true });
          }

          return jsonResponse({
            settings,
            cwrFields: serializeCwrFields(refs),
          });
        } catch (err: unknown) {
          console.error("[PATCH /api/gestao/marketing-audit/settings] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao salvar configurações da Auditoria MKT.",
              code: "INTERNAL_ERROR",
            },
            500,
          );
        }
      },
    },
  },
});
