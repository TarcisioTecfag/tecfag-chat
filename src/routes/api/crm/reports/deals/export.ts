import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireSession } from "../../../../../lib/auth-session";
import { getAllowedPipelineIds } from "../../../../../lib/rbac";
import { recordCrmAction } from "../../../../../lib/crm/action-history";
import { requireDealsReportAccess } from "../../../../../lib/crm/reports-service";
import {
  buildDealsReportFilename,
  createDealsCsvStream,
  createDealsJsonStream,
  CrmDealsReportLimitError,
  dealReportExportRequestSchema,
  generateDealsXlsxBuffer,
} from "../../../../../lib/crm/deals-report-service";

export const Route = createFileRoute("/api/crm/reports/deals/export")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;

          const denied = requireDealsReportAccess(session);
          if (denied) return denied;

          const rawBody = await request.json().catch(() => ({}));
          const parsed = dealReportExportRequestSchema.parse(rawBody || {});
          const { format, filters } = parsed;

          const authorizedPipelineIds = getAllowedPipelineIds(session);
          const filename = buildDealsReportFilename(tenantId, format);
          const filterAuditSummary = {
            pipelineId: filters.pipelineId || null,
            stageId: filters.stageId || null,
            stageName: filters.stageName || null,
            statuses: filters.statuses,
            operatorId: filters.operatorId || null,
            campaign: filters.campaign || null,
            source: filters.source || null,
            lossReason: filters.lossReason || null,
            search: filters.search || null,
            dateTarget: filters.dateTarget,
            dateFrom: filters.dateFrom || null,
            dateTo: filters.dateTo || null,
            includeLegacy: filters.includeLegacy,
            includeTestDeals: filters.includeTestDeals,
            sections: {
              customFields: filters.includeCustomFields,
              notes: filters.includeNotes,
              activities: filters.includeActivities,
              files: filters.includeFiles,
              productsAndProposals: filters.includeProductsAndProposals,
              emailsAndBriefings: filters.includeEmailsAndBriefings,
              contactsAndConversations: filters.includeContactsAndConversations,
              eventsHistory: filters.includeEventsHistory,
            },
            identifiersCount: filters.identifiers.length,
          };

          if (format === "xlsx") {
            const generated = await generateDealsXlsxBuffer(
              tenantId,
              filters,
              session.operator.name,
              undefined,
              authorizedPipelineIds,
            );

            await recordCrmAction({
              tenantId,
              operatorId: session.operator.id,
              operatorName: session.operator.name,
              action: "export",
              entityType: "deal",
              itemCount: generated.totalDeals,
              details: {
                reportId: "deals_full_export",
                reportTitle: "Extração Completa de Negociações do CRM",
                filename,
                format,
                totalDeals: generated.totalDeals,
                totalSubRows: generated.totalSubRows,
                sheets: generated.sheetNames,
                filters: filterAuditSummary,
              },
            }).catch((auditErr) => {
              console.warn("[CRM Deals Report Export] Falha ao gravar auditoria XLSX:", auditErr);
            });

            return new Response(new Uint8Array(generated.buffer), {
              status: 200,
              headers: {
                "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "Content-Disposition": `attachment; filename="${filename}"`,
                "Cache-Control": "no-store",
                "X-Report-Filename": filename,
                "X-Report-Deals": String(generated.totalDeals),
              },
            });
          }

          const onStreamComplete = async (stats: {
            totalConversations: number;
            totalMessages: number;
            cancelled: boolean;
          }) => {
            await recordCrmAction({
              tenantId,
              operatorId: session.operator.id,
              operatorName: session.operator.name,
              action: "export",
              entityType: "deal",
              itemCount: stats.totalConversations,
              details: {
                reportId: "deals_full_export",
                reportTitle: "Extração Completa de Negociações do CRM",
                filename,
                format,
                totalDeals: stats.totalConversations,
                cancelled: stats.cancelled,
                filters: filterAuditSummary,
              },
            });
          };

          if (format === "json") {
            const stream = createDealsJsonStream(
              tenantId,
              filters,
              undefined,
              authorizedPipelineIds,
              onStreamComplete,
            );

            return new Response(stream, {
              status: 200,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Content-Disposition": `attachment; filename="${filename}"`,
                "Cache-Control": "no-store",
                "X-Report-Filename": filename,
              },
            });
          }

          const csvStream = createDealsCsvStream(
            tenantId,
            filters,
            undefined,
            authorizedPipelineIds,
            onStreamComplete,
          );

          return new Response(csvStream, {
            status: 200,
            headers: {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": `attachment; filename="${filename}"`,
              "Cache-Control": "no-store",
              "X-Report-Filename": filename,
            },
          });
        } catch (err) {
          if (err instanceof CrmDealsReportLimitError) {
            return Response.json(
              {
                error: err.message,
                code: err.code,
                totalDeals: err.totalDeals,
                estimatedRows: err.estimatedRows,
                maxDeals: err.maxDeals,
                maxTotalRows: err.maxTotalRows,
              },
              { status: err.statusCode },
            );
          }
          if (err instanceof z.ZodError) {
            return Response.json(
              {
                error: "Parâmetros inválidos para exportação de negociações.",
                code: "VALIDATION_ERROR",
                issues: err.issues,
              },
              { status: 400 },
            );
          }
          if (err instanceof Error && /data inicial|data final/i.test(err.message)) {
            return Response.json({ error: err.message, code: "INVALID_DATE" }, { status: 400 });
          }
          console.error("[CRM Deals Report Export API] Erro no POST:", err);
          return Response.json({ error: "Não foi possível gerar o relatório." }, { status: 500 });
        }
      },
    },
  },
});
