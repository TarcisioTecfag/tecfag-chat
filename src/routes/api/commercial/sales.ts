import { createFileRoute } from "@tanstack/react-router";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { db } from "../../../db";
import { commercialConsultantProfiles } from "../../../db/schema";
import { requireSession } from "../../../lib/auth-session";
import { requireCrmPermission } from "../../../lib/rbac";
import {
  CommercialSalesPeriodError,
  getCommercialConsultantSales,
} from "../../../lib/commercial/sales-service";

export const Route = createFileRoute("/api/commercial/sales")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        const permError = requireCrmPermission(session, "canViewCrm");
        if (permError) return permError;

        const url = new URL(request.url);
        const queryOperatorId = url.searchParams.get("operatorId")?.trim();
        const queryMonth = url.searchParams.get("month")?.trim() || null;

        let targetOperatorId = session.operator.id;

        if (queryOperatorId && queryOperatorId !== session.operator.id) {
          if (session.operator.role !== "admin") {
            return new Response(
              JSON.stringify({
                error: "Permissão insuficiente para visualizar as vendas de outro consultor.",
                code: "FORBIDDEN",
              }),
              { status: 403, headers: { "Content-Type": "application/json" } },
            );
          }
          targetOperatorId = queryOperatorId;
        }

        const [consultantProfile] = await db
          .select({
            division: commercialConsultantProfiles.division,
          })
          .from(commercialConsultantProfiles)
          .where(
            and(
              eq(commercialConsultantProfiles.tenantId, tenantId),
              eq(commercialConsultantProfiles.operatorId, targetOperatorId),
              isNotNull(commercialConsultantProfiles.division),
              ne(commercialConsultantProfiles.division, ""),
            ),
          )
          .limit(1);

        if (!consultantProfile || !consultantProfile.division) {
          return new Response(
            JSON.stringify({
              error:
                "O histórico de vendas do Portal é exclusivo para consultores comerciais cadastrados no Gestão Comercial.",
              code: "NOT_A_CONSULTANT",
              isConsultant: false,
            }),
            {
              status: 403,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        try {
          const payload = await getCommercialConsultantSales(tenantId, targetOperatorId, {
            month: queryMonth,
          });
          return new Response(JSON.stringify(payload), {
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
          });
        } catch (error) {
          if (error instanceof CommercialSalesPeriodError) {
            return new Response(JSON.stringify({ error: error.message, code: "INVALID_PERIOD" }), {
              status: 400,
              headers: { "Content-Type": "application/json" },
            });
          }
          console.error("[commercial/sales] Falha ao carregar vendas do consultor:", error);
          return new Response(
            JSON.stringify({ error: "Não foi possível carregar as vendas realizadas." }),
            {
              status: 500,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
      },
    },
  },
});
