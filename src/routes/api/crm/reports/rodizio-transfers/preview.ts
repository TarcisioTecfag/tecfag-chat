import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireSession } from "../../../../../lib/auth-session";
import { requireRodizioTransfersReportAccess } from "../../../../../lib/crm/reports-service";
import {
  previewRodizioTransfersReport,
  rodizioTransfersReportFilterSchema,
} from "../../../../../lib/crm/rodizio-transfers-report-service";

export const Route = createFileRoute("/api/crm/reports/rodizio-transfers/preview")({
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
          const filterCandidate =
            rawBody && typeof rawBody === "object" && "filters" in rawBody
              ? (rawBody as Record<string, unknown>).filters
              : rawBody;

          const filters = rodizioTransfersReportFilterSchema.parse(filterCandidate || {});
          const preview = await previewRodizioTransfersReport(tenantId, filters, {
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
                error: "Filtros inválidos para prévia do relatório de transferências do rodízio.",
                code: "VALIDATION_ERROR",
                issues: err.issues,
              },
              { status: 400 },
            );
          }
          if (err instanceof Error && /data/i.test(err.message)) {
            return Response.json({ error: err.message, code: "INVALID_DATE" }, { status: 400 });
          }
          console.error("[CRM Rodizio Transfers Report Preview API] Erro no POST:", err);
          return Response.json(
            { error: "Não foi possível calcular a prévia do relatório de transferências." },
            { status: 500 },
          );
        }
      },
    },
  },
});
