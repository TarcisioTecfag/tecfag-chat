import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "../../../lib/auth-session";
import {
  ALL_STORAGE_MIGRATION_TABLES,
  getStorageMigrationDiagnostics,
  storageMigrationWorker,
  type StorageMigrationMode,
  type StorageMigrationTableName,
} from "../../../lib/storage-migration-service";

const VALID_TABLES_SET = new Set<string>(ALL_STORAGE_MIGRATION_TABLES);

function forbiddenResponse() {
  return new Response(
    JSON.stringify({
      error:
        "Permissão insuficiente. Apenas administradores podem operar a migração de Object Storage.",
      code: "FORBIDDEN",
    }),
    {
      status: 403,
      headers: { "Content-Type": "application/json" },
    },
  );
}

export const Route = createFileRoute("/api/admin/storage-migration")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204 }),

      /**
       * GET /api/admin/storage-migration
       * Diagnóstico somente-leitura (tamanho das tabelas + contagem pendente vs S3 + status do worker)
       * estritamente escopado ao tenant da sessão do administrador autenticado.
       */
      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        if (session.operator.role !== "admin") {
          return forbiddenResponse();
        }

        const tenantId = session.tenantId;
        const diagnostics = await getStorageMigrationDiagnostics(tenantId);
        return new Response(JSON.stringify(diagnostics), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          },
        });
      },

      /**
       * POST /api/admin/storage-migration
       * Controla o worker de backfill em 2 etapas seguras:
       * - action: "diagnostics" | "start" | "pause"
       * - mode: "copy_to_s3" (Etapa 1, ZERO exclusão) | "purge_verified_db_blobs" (Etapa 2, exige confirmPurge: true)
       */
      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        if (session.operator.role !== "admin") {
          return forbiddenResponse();
        }

        const tenantId = session.tenantId;
        const body = (await request.json().catch(() => ({}))) as {
          action?: string;
          mode?: string;
          confirmPurge?: boolean;
          tables?: unknown;
          itemDelayMs?: number;
          maxRssMb?: number;
          maxItemsPerRun?: number;
        };

        const action = String(body.action || "diagnostics")
          .trim()
          .toLowerCase();

        if (action === "diagnostics") {
          const diagnostics = await getStorageMigrationDiagnostics(tenantId);
          return new Response(JSON.stringify(diagnostics), {
            status: 200,
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
          });
        }

        if (action === "pause") {
          const status = storageMigrationWorker.pause();
          return new Response(JSON.stringify({ ok: true, status }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }

        if (action === "start") {
          const modeRaw = String(body.mode || "copy_to_s3").trim();
          if (modeRaw !== "copy_to_s3" && modeRaw !== "purge_verified_db_blobs") {
            return new Response(
              JSON.stringify({
                error: "mode inválido. Use 'copy_to_s3' ou 'purge_verified_db_blobs'.",
                code: "BAD_REQUEST",
              }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            );
          }

          if (modeRaw === "purge_verified_db_blobs" && body.confirmPurge !== true) {
            return new Response(
              JSON.stringify({
                error:
                  "A Etapa 2 (purge_verified_db_blobs) exige confirmação explícita com confirmPurge: true.",
                code: "CONFIRMATION_REQUIRED",
              }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            );
          }

          const tables = Array.isArray(body.tables)
            ? body.tables.filter(
                (t): t is StorageMigrationTableName =>
                  typeof t === "string" && VALID_TABLES_SET.has(t),
              )
            : undefined;

          const result = storageMigrationWorker.start({
            mode: modeRaw as StorageMigrationMode,
            tenantId,
            tables,
            confirmPurge: body.confirmPurge === true,
            itemDelayMs: typeof body.itemDelayMs === "number" ? body.itemDelayMs : undefined,
            maxRssMb: typeof body.maxRssMb === "number" ? body.maxRssMb : undefined,
            maxItemsPerRun:
              typeof body.maxItemsPerRun === "number" ? body.maxItemsPerRun : undefined,
          });

          return new Response(
            JSON.stringify({
              started: result.started,
              reason: result.reason,
              status: result.status,
            }),
            {
              status: result.started ? 202 : 409,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        return new Response(
          JSON.stringify({
            error: "action inválida. Use 'diagnostics', 'start' ou 'pause'.",
            code: "BAD_REQUEST",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      },
    },
  },
});
