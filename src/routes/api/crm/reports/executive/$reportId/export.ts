import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireSession } from "../../../../../../lib/auth-session";
import { recordCrmAction } from "../../../../../../lib/crm/action-history";
import {
  getCrmReportsCatalog,
  requireExecutiveReportAccess,
} from "../../../../../../lib/crm/reports-service";
import {
  executiveReportExportRequestSchema,
  isExecutiveReportId,
} from "../../../../../../lib/crm/excel-report-kit";
import { renderExecutiveReportById } from "../../../../../../lib/crm/reports/report-hub";

export const Route = createFileRoute("/api/crm/reports/executive/$reportId/export")({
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
          const parsed = executiveReportExportRequestSchema.parse(rawBody || {});
          const { format, filters } = parsed;

          const rendered = await renderExecutiveReportById(
            reportId,
            tenantId,
            format,
            filters,
            session.operator.name,
            { request },
          );

          const catalogItem = getCrmReportsCatalog(tenantId).find((r) => r.id === reportId);
          await recordCrmAction({
            tenantId,
            operatorId: session.operator.id,
            operatorName: session.operator.name,
            action: "export",
            entityType: "deal",
            itemCount: rendered.totalRows,
            details: {
              reportId,
              reportTitle: catalogItem?.title || reportId,
              filename: rendered.filename,
              format,
              totalRows: rendered.totalRows,
              periodLabel: rendered.periodLabel,
              dateFrom: rendered.dateFrom,
              dateTo: rendered.dateTo,
            },
          }).catch((auditErr) => {
            console.warn("[CRM Executive Report Export] Falha ao gravar auditoria:", auditErr);
          });

          return new Response(rendered.body, {
            status: 200,
            headers: {
              "Content-Type": rendered.contentType,
              "Content-Disposition": `attachment; filename="${rendered.filename}"`,
              "Cache-Control": "no-store",
              "X-Report-Filename": rendered.filename,
              "X-Report-Rows": String(rendered.totalRows),
            },
          });
        } catch (err) {
          if (err instanceof z.ZodError) {
            return Response.json(
              {
                error: "Parâmetros inválidos para exportação do relatório.",
                details: err.issues.map((i) => i.message),
              },
              { status: 400 },
            );
          }
          console.error("[CRM Executive Report Export API] Erro no POST:", err);
          return Response.json(
            { error: "Não foi possível gerar o arquivo do relatório." },
            { status: 500 },
          );
        }
      },
    },
  },
});
