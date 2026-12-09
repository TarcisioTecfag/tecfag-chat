import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireSession } from "../../../../../lib/auth-session";
import { recordCrmAction } from "../../../../../lib/crm/action-history";
import { requireRodizioTransfersReportAccess } from "../../../../../lib/crm/reports-service";
import {
  buildRodizioTransfersReportDataset,
  buildRodizioTransfersReportFilename,
  generateRodizioTransfersCsvString,
  generateRodizioTransfersJsonString,
  generateRodizioTransfersXlsxBuffer,
  rodizioTransfersReportExportRequestSchema,
  RodizioTransfersReportLimitError,
} from "../../../../../lib/crm/rodizio-transfers-report-service";

export const Route = createFileRoute("/api/crm/reports/rodizio-transfers/export")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;

          const denied = requireRodizioTransfersReportAccess(session);
          if (denied) return denied;

          const rawBody = await request.json().catch(() => ({}));
          const parsed = rodizioTransfersReportExportRequestSchema.parse(rawBody || {});
          const { format, filters } = parsed;

          const dataset = await buildRodizioTransfersReportDataset(tenantId, filters, {
            request,
          });
          const filename = buildRodizioTransfersReportFilename(
            tenantId,
            format,
            dataset.dateFrom,
            dataset.dateTo,
          );

          const filterAuditSummary = {
            dateFrom: dataset.dateFrom,
            dateTo: dataset.dateTo,
            periodLabel: dataset.periodLabel,
            transferScope: filters.transferScope,
            sectorKey: filters.sectorKey || null,
            operatorId: filters.operatorId || null,
            approvedByOperatorId: filters.approvedByOperatorId || null,
            channel: filters.channel,
            search: filters.search || null,
            includeTestContacts: filters.includeTestContacts,
          };

          const logExportAudit = async () => {
            await recordCrmAction({
              tenantId,
              operatorId: session.operator.id,
              operatorName: session.operator.name,
              action: "export",
              entityType: "conversation",
              itemCount: dataset.summary.totalTransfers,
              details: {
                reportId: "rodizio_transfers",
                reportTitle: `Transferências do Rodízio & SDR (${dataset.aiPersonaName})`,
                filename,
                format,
                totalTransfers: dataset.summary.totalTransfers,
                uniqueLeads: dataset.summary.uniqueLeads,
                distinctOperators: dataset.summary.distinctOperators,
                distinctSectors: dataset.summary.distinctSectors,
                filters: filterAuditSummary,
              },
            }).catch((auditErr) => {
              console.warn(
                "[CRM Rodizio Transfers Report Export] Falha ao gravar auditoria:",
                auditErr,
              );
            });
          };

          if (format === "xlsx") {
            const buffer = await generateRodizioTransfersXlsxBuffer(
              dataset,
              session.operator.name,
            );
            await logExportAudit();

            return new Response(new Uint8Array(buffer), {
              status: 200,
              headers: {
                "Content-Type":
                  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "Content-Disposition": `attachment; filename="${filename}"`,
                "Cache-Control": "no-store",
                "X-Report-Filename": filename,
                "X-Report-Transfers": String(dataset.summary.totalTransfers),
                "X-Report-Unique-Leads": String(dataset.summary.uniqueLeads),
              },
            });
          }

          if (format === "json") {
            const jsonStr = generateRodizioTransfersJsonString(dataset, session.operator.name);
            await logExportAudit();

            return new Response(jsonStr, {
              status: 200,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Content-Disposition": `attachment; filename="${filename}"`,
                "Cache-Control": "no-store",
                "X-Report-Filename": filename,
                "X-Report-Transfers": String(dataset.summary.totalTransfers),
                "X-Report-Unique-Leads": String(dataset.summary.uniqueLeads),
              },
            });
          }

          const csvStr = generateRodizioTransfersCsvString(dataset);
          await logExportAudit();

          return new Response(csvStr, {
            status: 200,
            headers: {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": `attachment; filename="${filename}"`,
              "Cache-Control": "no-store",
              "X-Report-Filename": filename,
              "X-Report-Transfers": String(dataset.summary.totalTransfers),
              "X-Report-Unique-Leads": String(dataset.summary.uniqueLeads),
            },
          });
        } catch (err) {
          if (err instanceof RodizioTransfersReportLimitError) {
            return Response.json(
              {
                error: err.message,
                code: err.code,
                totalRows: err.totalRows,
                maxRows: err.maxRows,
              },
              { status: err.statusCode },
            );
          }
          if (err instanceof z.ZodError) {
            return Response.json(
              {
                error: "Parâmetros inválidos para exportação do relatório de transferências.",
                code: "VALIDATION_ERROR",
                issues: err.issues,
              },
              { status: 400 },
            );
          }
          if (err instanceof Error && /data/i.test(err.message)) {
            return Response.json({ error: err.message, code: "INVALID_DATE" }, { status: 400 });
          }
          console.error("[CRM Rodizio Transfers Report Export API] Erro no POST:", err);
          return Response.json(
            { error: "Não foi possível gerar o relatório de transferências do rodízio." },
            { status: 500 },
          );
        }
      },
    },
  },
});
