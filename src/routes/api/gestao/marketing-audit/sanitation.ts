import { createFileRoute } from "@tanstack/react-router";
import { requirePermission, requireSession } from "../../../../lib/auth-session";
import {
  buildWalletSanitationQueue,
  type CanonicalWalletSector,
} from "../../../../lib/crm/wallet-sanitation-service";
import { generateCsvStringFromTabular } from "../../../../lib/crm/excel-report-kit";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const VALID_SECTORS = new Set<string>([
  "MAQUINAS",
  "PERSONNALITE",
  "PECAS",
  "POS_VENDA",
  "SUPORTE",
  "FINANCEIRO",
  "SDR",
  "OUTROS",
]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export const Route = createFileRoute("/api/gestao/marketing-audit/sanitation")({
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
          "Permissão insuficiente para visualizar a fila de saneamento de carteiras.",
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

        const rawStatus = (url.searchParams.get("status") || "all").trim().toLowerCase();
        const status =
          rawStatus === "open" ||
          rawStatus === "lost" ||
          rawStatus === "won" ||
          rawStatus === "paused"
            ? rawStatus
            : "all";
        const operatorId = (url.searchParams.get("operatorId") || "").trim() || null;
        const rawWalletSector = (url.searchParams.get("walletSector") || "").trim().toUpperCase();
        const walletSector = VALID_SECTORS.has(rawWalletSector)
          ? (rawWalletSector as CanonicalWalletSector)
          : null;
        const rawExpectedSector = (url.searchParams.get("expectedSector") || "")
          .trim()
          .toUpperCase();
        const expectedSector = VALID_SECTORS.has(rawExpectedSector)
          ? (rawExpectedSector as CanonicalWalletSector)
          : null;
        const search = (url.searchParams.get("search") || "").trim() || null;
        const format = (url.searchParams.get("format") || "json").trim().toLowerCase();
        const limit =
          format === "csv"
            ? 500
            : Math.min(
                Math.max(parseInt(url.searchParams.get("limit") || "100", 10) || 100, 1),
                500,
              );
        const offset = Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);

        try {
          const result = await buildWalletSanitationQueue(
            tenantId,
            {
              status,
              operatorId,
              walletSector,
              expectedSector,
              search,
              limit,
              offset,
            },
            { request },
          );

          if (format === "csv") {
            const headers = [
              "ID do Card",
              "Título",
              "Status",
              "Valor (R$)",
              "Vendedor Atual",
              "Setor da Carteira",
              "Setor Esperado",
              "Funil Atual",
              "Etapa Atual",
              "Setor Registrado",
              "Linha (SEMI/Personnalité)",
              "Máquina de Interesse",
              "Motivo do Desalinhamento",
              "Link do Card",
            ];
            const rows = result.items.map((item) => [
              item.dealId,
              item.title,
              item.status,
              item.value !== null ? item.value.toFixed(2).replace(".", ",") : "",
              item.operatorName,
              item.walletSectorLabel,
              item.expectedSectorLabel,
              item.pipelineName,
              item.stageName,
              item.sectorCurrent || "",
              item.classifiedLine || "Sem classificação",
              item.machineOfInterest || "",
              item.mismatchReason,
              item.dealUrl,
            ]);
            const csv = generateCsvStringFromTabular(headers, rows);
            const filename = `fila_saneamento_carteiras_${new Date().toISOString().slice(0, 10)}.csv`;
            return new Response(csv, {
              status: 200,
              headers: {
                ...corsHeaders,
                "Content-Type": "text/csv; charset=utf-8",
                "Content-Disposition": `attachment; filename="${filename}"`,
              },
            });
          }

          return jsonResponse(result);
        } catch (err) {
          console.error("[API /gestao/marketing-audit/sanitation] Erro:", err);
          return jsonResponse(
            {
              error:
                err instanceof Error && err.message
                  ? err.message
                  : "Erro ao carregar fila de saneamento de carteiras.",
            },
            500,
          );
        }
      },
    },
  },
});
