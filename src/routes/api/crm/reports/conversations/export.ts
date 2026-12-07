import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireSession } from "../../../../../lib/auth-session";
import { recordCrmAction } from "../../../../../lib/crm/action-history";
import {
  buildConversationReportFilename,
  conversationReportExportRequestSchema,
  createConversationsCsvStream,
  createConversationsJsonStream,
  CrmReportLimitError,
  generateConversationsXlsxBuffer,
  requireCrmReportsAccess,
} from "../../../../../lib/crm/reports-service";

export const Route = createFileRoute("/api/crm/reports/conversations/export")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const { session } = auth;
          const tenantId = session.tenantId;

          const denied = requireCrmReportsAccess(session);
          if (denied) return denied;

          const rawBody = await request.json().catch(() => ({}));
          const parsed = conversationReportExportRequestSchema.parse(rawBody || {});
          const { format, filters } = parsed;

          const filename = buildConversationReportFilename(tenantId, format);
          const filterAuditSummary = {
            pipelineId: filters.pipelineId || null,
            stageId: filters.stageId || null,
            stageName: filters.stageName || null,
            dealStatus: filters.dealStatus,
            campaign: filters.campaign || null,
            source: filters.source || null,
            dealQuery: filters.dealQuery || null,
            queueStates: filters.queueStates,
            channel: filters.channel,
            operatorId: filters.operatorId || null,
            sectorId: filters.sectorId || null,
            search: filters.search || null,
            dateTarget: filters.dateTarget,
            dateFrom: filters.dateFrom || null,
            dateTo: filters.dateTo || null,
            senderTypes: filters.senderTypes,
            includeInternalNotes: filters.includeInternalNotes,
            includeSystemMessages: filters.includeSystemMessages,
            includeEmptyConversations: filters.includeEmptyConversations,
            identifiersCount: filters.identifiers.length,
          };

          if (format === "xlsx") {
            const generated = await generateConversationsXlsxBuffer(
              tenantId,
              filters,
              session.operator.name,
            );

            await recordCrmAction({
              tenantId,
              operatorId: session.operator.id,
              operatorName: session.operator.name,
              action: "export",
              entityType: "conversation",
              itemCount: generated.totalConversations,
              details: {
                reportId: "conversations_full_history",
                reportTitle: "Histórico Completo de Conversas e Mensagens",
                filename,
                format,
                totalConversations: generated.totalConversations,
                totalMessages: generated.totalMessages,
                filters: filterAuditSummary,
              },
            }).catch((auditErr) => {
              console.warn("[CRM Reports Export] Falha ao gravar auditoria XLSX:", auditErr);
            });

            return new Response(new Uint8Array(generated.buffer), {
              status: 200,
              headers: {
                "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "Content-Disposition": `attachment; filename="${filename}"`,
                "Cache-Control": "no-store",
                "X-Report-Filename": filename,
                "X-Report-Conversations": String(generated.totalConversations),
                "X-Report-Messages": String(generated.totalMessages),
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
              entityType: "conversation",
              itemCount: stats.totalConversations,
              details: {
                reportId: "conversations_full_history",
                reportTitle: "Histórico Completo de Conversas e Mensagens",
                filename,
                format,
                totalConversations: stats.totalConversations,
                totalMessages: stats.totalMessages,
                cancelled: stats.cancelled,
                filters: filterAuditSummary,
              },
            });
          };

          if (format === "json") {
            const stream = createConversationsJsonStream(
              tenantId,
              filters,
              undefined,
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

          // Formato padrão de streaming ilimitado compatível com Excel: CSV (UTF-8 BOM + ';')
          const csvStream = createConversationsCsvStream(
            tenantId,
            filters,
            undefined,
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
          if (err instanceof CrmReportLimitError) {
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
                error: "Parâmetros inválidos para exportação do relatório.",
                code: "VALIDATION_ERROR",
                issues: err.issues,
              },
              { status: 400 },
            );
          }
          if (err instanceof Error && /data inicial|data final/i.test(err.message)) {
            return Response.json({ error: err.message, code: "INVALID_DATE" }, { status: 400 });
          }
          console.error("[CRM Reports Export API] Erro no POST:", err);
          return Response.json({ error: "Não foi possível gerar o relatório." }, { status: 500 });
        }
      },
    },
  },
});
