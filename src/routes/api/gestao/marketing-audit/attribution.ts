import { createFileRoute } from "@tanstack/react-router";
import { and, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../../../db";
import {
  contacts,
  crmConversationDeals,
  crmDeals,
  marketingAttributionAudits,
  marketingPhraseDeparaRules,
  operators,
  rdMarketingConversionCaptures,
  waInboundPhraseCaptures,
} from "../../../../db/schema";
import { requirePermission, requireSession } from "../../../../lib/auth-session";
import { resolveAttributionAudit } from "../../../../lib/marketing/rd-wa-attribution-engine";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isMissingTableError(err: unknown): boolean {
  const anyErr = err as { code?: string; cause?: { code?: string } } | null;
  return anyErr?.code === "42P01" || anyErr?.cause?.code === "42P01";
}

export const Route = createFileRoute("/api/gestao/marketing-audit/attribution")({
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
          "Permissão insuficiente para visualizar auditoria de atribuição.",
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

        const status = (url.searchParams.get("status") || "").trim();
        const direction = (url.searchParams.get("direction") || "").trim();
        const search = (url.searchParams.get("search") || "").trim();
        const limit = Math.min(
          Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1),
          200,
        );
        const offset = Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);

        try {
          const conditions: Array<SQL | undefined> = [
            eq(marketingAttributionAudits.tenantId, tenantId),
          ];

          if (status && status !== "all") {
            conditions.push(eq(marketingAttributionAudits.status, status));
          }
          if (direction && direction !== "all") {
            conditions.push(eq(marketingAttributionAudits.direction, direction));
          }
          if (search) {
            const like = `%${search}%`;
            conditions.push(
              or(
                ilike(marketingAttributionAudits.id, like),
                ilike(marketingAttributionAudits.winnerDealId, like),
                ilike(marketingAttributionAudits.loserDealId, like),
                ilike(marketingAttributionAudits.reviewNote, like),
                sql`CAST(${marketingAttributionAudits.appliedAttribution} AS TEXT) ILIKE ${like}`,
                sql`EXISTS (
                  SELECT 1 FROM crm_deals d
                  WHERE d.tenant_id = ${tenantId}
                    AND d.id IN (${marketingAttributionAudits.winnerDealId}, ${marketingAttributionAudits.loserDealId})
                    AND d.title ILIKE ${like}
                )`,
                sql`EXISTS (
                  SELECT 1 FROM contacts c
                  WHERE c.tenant_id = ${tenantId}
                    AND c.id IN (${marketingAttributionAudits.winnerContactId}, ${marketingAttributionAudits.loserContactId})
                    AND (c.name ILIKE ${like} OR c.phone ILIKE ${like})
                )`,
                sql`EXISTS (
                  SELECT 1 FROM marketing_phrase_depara_rules r
                  WHERE r.tenant_id = ${tenantId}
                    AND r.id = ${marketingAttributionAudits.ruleId}
                    AND (r.phrase ILIKE ${like} OR r.primary_campaign ILIKE ${like})
                )`,
              )!,
            );
          }

          const whereClause = and(...conditions);

          const [rows, countRows] = await Promise.all([
            db
              .select()
              .from(marketingAttributionAudits)
              .where(whereClause)
              .orderBy(
                desc(marketingAttributionAudits.createdAt),
                desc(marketingAttributionAudits.id),
              )
              .limit(limit)
              .offset(offset),
            db
              .select({ total: sql<number>`COUNT(*)::int` })
              .from(marketingAttributionAudits)
              .where(whereClause),
          ]);

          const total = Number(countRows[0]?.total || 0);
          if (rows.length === 0) {
            return jsonResponse({ items: [], total });
          }

          const dealIds = Array.from(
            new Set(
              rows
                .flatMap((r) => [r.winnerDealId, r.loserDealId])
                .filter((id): id is string => Boolean(id)),
            ),
          );
          const contactIds = Array.from(
            new Set(
              rows
                .flatMap((r) => [r.winnerContactId, r.loserContactId])
                .filter((id): id is string => Boolean(id)),
            ),
          );
          const ruleIds = Array.from(
            new Set(rows.map((r) => r.ruleId).filter((id): id is string => Boolean(id))),
          );
          const waCaptureIds = Array.from(
            new Set(rows.map((r) => r.waCaptureId).filter((id): id is string => Boolean(id))),
          );
          const rdCaptureIds = Array.from(
            new Set(rows.map((r) => r.rdCaptureId).filter((id): id is string => Boolean(id))),
          );
          const reviewerIds = Array.from(
            new Set(rows.map((r) => r.reviewedBy).filter((id): id is string => Boolean(id))),
          );

          const [dealRows, contactRows, ruleRows, waCapRows, rdCapRows, operatorRows] =
            await Promise.all([
              dealIds.length > 0
                ? db
                    .select({ id: crmDeals.id, title: crmDeals.title })
                    .from(crmDeals)
                    .where(and(eq(crmDeals.tenantId, tenantId), inArray(crmDeals.id, dealIds)))
                : Promise.resolve([]),
              contactIds.length > 0
                ? db
                    .select({ id: contacts.id, name: contacts.name, phone: contacts.phone })
                    .from(contacts)
                    .where(and(eq(contacts.tenantId, tenantId), inArray(contacts.id, contactIds)))
                : Promise.resolve([]),
              ruleIds.length > 0
                ? db
                    .select({
                      id: marketingPhraseDeparaRules.id,
                      phrase: marketingPhraseDeparaRules.phrase,
                      ruleType: marketingPhraseDeparaRules.ruleType,
                      primaryCampaign: marketingPhraseDeparaRules.primaryCampaign,
                      secondaryCampaign: marketingPhraseDeparaRules.secondaryCampaign,
                    })
                    .from(marketingPhraseDeparaRules)
                    .where(
                      and(
                        eq(marketingPhraseDeparaRules.tenantId, tenantId),
                        inArray(marketingPhraseDeparaRules.id, ruleIds),
                      ),
                    )
                : Promise.resolve([]),
              waCaptureIds.length > 0
                ? db
                    .select({
                      id: waInboundPhraseCaptures.id,
                      rawText: waInboundPhraseCaptures.rawText,
                      phone: waInboundPhraseCaptures.phone,
                      ddd: waInboundPhraseCaptures.ddd,
                      pushName: waInboundPhraseCaptures.pushName,
                    })
                    .from(waInboundPhraseCaptures)
                    .where(
                      and(
                        eq(waInboundPhraseCaptures.tenantId, tenantId),
                        inArray(waInboundPhraseCaptures.id, waCaptureIds),
                      ),
                    )
                : Promise.resolve([]),
              rdCaptureIds.length > 0
                ? db
                    .select({
                      id: rdMarketingConversionCaptures.id,
                      leadName: rdMarketingConversionCaptures.leadName,
                      phone: rdMarketingConversionCaptures.phone,
                      flowName: rdMarketingConversionCaptures.flowName,
                    })
                    .from(rdMarketingConversionCaptures)
                    .where(
                      and(
                        eq(rdMarketingConversionCaptures.tenantId, tenantId),
                        inArray(rdMarketingConversionCaptures.id, rdCaptureIds),
                      ),
                    )
                : Promise.resolve([]),
              reviewerIds.length > 0
                ? db
                    .select({ id: operators.id, name: operators.name })
                    .from(operators)
                    .where(
                      and(eq(operators.tenantId, tenantId), inArray(operators.id, reviewerIds)),
                    )
                : Promise.resolve([]),
            ]);

          // Para auditorias ainda sem winnerDealId salvo, resolve eventual card já vinculado à conversa
          const convIdsMissingDeal = Array.from(
            new Set(
              rows
                .filter((r) => !r.winnerDealId && Boolean(r.conversationId))
                .map((r) => r.conversationId as string),
            ),
          );
          const convDealFallbackMap = new Map<string, { id: string; title: string }>();
          if (convIdsMissingDeal.length > 0) {
            const linkedRows = await db
              .select({
                conversationId: crmConversationDeals.conversationId,
                dealId: crmDeals.id,
                title: crmDeals.title,
              })
              .from(crmConversationDeals)
              .innerJoin(
                crmDeals,
                and(eq(crmDeals.id, crmConversationDeals.dealId), eq(crmDeals.tenantId, tenantId)),
              )
              .where(
                and(
                  eq(crmConversationDeals.tenantId, tenantId),
                  inArray(crmConversationDeals.conversationId, convIdsMissingDeal),
                ),
              )
              .orderBy(desc(crmConversationDeals.isActive), desc(crmDeals.updatedAt));
            for (const lr of linkedRows) {
              if (!convDealFallbackMap.has(lr.conversationId)) {
                convDealFallbackMap.set(lr.conversationId, { id: lr.dealId, title: lr.title });
              }
            }
          }

          const dealMap = new Map(dealRows.map((d) => [d.id, d.title]));
          const contactMap = new Map(contactRows.map((c) => [c.id, c]));
          const ruleMap = new Map(ruleRows.map((r) => [r.id, r]));
          const waCapMap = new Map(waCapRows.map((w) => [w.id, w]));
          const rdCapMap = new Map(rdCapRows.map((r) => [r.id, r]));
          const operatorMap = new Map(operatorRows.map((o) => [o.id, o.name]));

          const items = rows.map((row) => {
            const winnerContact = row.winnerContactId
              ? contactMap.get(row.winnerContactId)
              : undefined;
            const loserContact = row.loserContactId
              ? contactMap.get(row.loserContactId)
              : undefined;
            const rule = row.ruleId ? ruleMap.get(row.ruleId) : undefined;
            const waCap = row.waCaptureId ? waCapMap.get(row.waCaptureId) : undefined;
            const rdCap = row.rdCaptureId ? rdCapMap.get(row.rdCaptureId) : undefined;
            const convFallbackDeal =
              !row.winnerDealId && row.conversationId
                ? convDealFallbackMap.get(row.conversationId)
                : undefined;

            return {
              ...row,
              winnerDealId: row.winnerDealId ?? convFallbackDeal?.id ?? null,
              winnerDealTitle: row.winnerDealId
                ? (dealMap.get(row.winnerDealId) ?? null)
                : (convFallbackDeal?.title ?? null),
              loserDealTitle: row.loserDealId ? (dealMap.get(row.loserDealId) ?? null) : null,
              winnerContactName: winnerContact?.name ?? null,
              winnerContactPhone: winnerContact?.phone ?? null,
              loserContactName: loserContact?.name ?? null,
              loserContactPhone: loserContact?.phone ?? null,
              rulePhrase: rule?.phrase ?? null,
              ruleType: rule?.ruleType ?? null,
              rulePrimaryCampaign: rule?.primaryCampaign ?? null,
              ruleSecondaryCampaign: rule?.secondaryCampaign ?? null,
              waRawText: waCap?.rawText ?? null,
              waPhone: waCap?.phone ?? null,
              waDdd: waCap?.ddd ?? null,
              waPushName: waCap?.pushName ?? null,
              rdLeadName: rdCap?.leadName ?? null,
              rdPhone: rdCap?.phone ?? null,
              rdFlowName: rdCap?.flowName ?? null,
              reviewedByName: row.reviewedBy ? (operatorMap.get(row.reviewedBy) ?? null) : null,
            };
          });

          return jsonResponse({ items, total });
        } catch (err: unknown) {
          if (isMissingTableError(err)) {
            return jsonResponse({ items: [], total: 0 });
          }
          console.error("[GET /api/gestao/marketing-audit/attribution] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao listar auditoria de atribuição.",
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
          "Permissão insuficiente para resolver auditorias de atribuição.",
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

        const auditId = typeof body.auditId === "string" ? body.auditId.trim() : "";
        const action = typeof body.action === "string" ? body.action.trim() : "";

        if (!auditId) {
          return jsonResponse(
            { error: "Campo 'auditId' é obrigatório.", code: "BAD_REQUEST" },
            400,
          );
        }
        if (action !== "approve" && action !== "reject" && action !== "apply_phrase_only") {
          return jsonResponse(
            {
              error: "Ação inválida. Use 'approve', 'reject' ou 'apply_phrase_only'.",
              code: "BAD_REQUEST",
            },
            400,
          );
        }

        try {
          const updated = await resolveAttributionAudit(
            tenantId,
            auditId,
            action,
            session.operator.id,
            {
              selectedRdCaptureId:
                typeof body.selectedRdCaptureId === "string" && body.selectedRdCaptureId.trim()
                  ? body.selectedRdCaptureId.trim()
                  : undefined,
              selectedWaCaptureId:
                typeof body.selectedWaCaptureId === "string" && body.selectedWaCaptureId.trim()
                  ? body.selectedWaCaptureId.trim()
                  : undefined,
              selectedWinnerDealId:
                typeof body.selectedWinnerDealId === "string" && body.selectedWinnerDealId.trim()
                  ? body.selectedWinnerDealId.trim()
                  : undefined,
              selectedCampaign:
                typeof body.selectedCampaign === "string" && body.selectedCampaign.trim()
                  ? body.selectedCampaign.trim()
                  : undefined,
              note: typeof body.note === "string" ? body.note : undefined,
              operatorName: session.operator.name,
            },
          );

          return jsonResponse({ audit: updated });
        } catch (err: unknown) {
          const msg =
            err instanceof Error && err.message
              ? err.message
              : "Erro ao resolver auditoria de atribuição.";
          const isNotFound = msg.includes("não encontrada") || msg.includes("não encontrado");
          return jsonResponse(
            { error: msg, code: isNotFound ? "NOT_FOUND" : "BAD_REQUEST" },
            isNotFound ? 404 : 400,
          );
        }
      },
    },
  },
});
