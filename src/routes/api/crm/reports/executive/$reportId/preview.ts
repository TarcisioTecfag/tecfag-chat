import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireSession } from "../../../../../../lib/auth-session";
import { requireExecutiveReportAccess } from "../../../../../../lib/crm/reports-service";
import {
  executiveReportFilterSchema,
  isExecutiveReportId,
} from "../../../../../../lib/crm/excel-report-kit";
import { previewExecutiveReportById } from "../../../../../../lib/crm/reports/report-hub";

const previewBodySchema = z.object({
  filters: executiveReportFilterSchema.default({}),
});

export const Route = createFileRoute("/api/crm/reports/executive/$reportId/preview")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;

          const reportId = String(params.reportId || "").trim();
          if (!isExecutiveReportId(reportId)) {
            return Response.json(
              { error: "Relatório executivo não encontrado.", code: "NOT_FOUND" },
              { status: 404 },
            );
          }

          const denied = requireExecutiveReportAccess(session, reportId);
          if (denied) return denied;

          const rawBody = await request.json().catch(() => ({}));
          const parsed = previewBodySchema.parse(rawBody || {});
          const preview = await previewExecutiveReportById(reportId, tenantId, parsed.filters, {
            request,
          });

          return Response.json(preview, {
            status: 200,
            headers: { "Cache-Control": "no-store" },
          });
        } catch (err) {
          if (err instanceof z.ZodError) {
            return Response.json(
              {
                error: "Filtros inválidos para prévia do relatório.",
                details: err.issues.map((i) => i.message),
              },
              { status: 400 },
            );
          }
          console.error("[CRM Executive Report Preview API] Erro no POST:", err);
          return Response.json(
            { error: "Não foi possível calcular a prévia do relatório." },
            { status: 500 },
          );
        }
      },
    },
  },
});
