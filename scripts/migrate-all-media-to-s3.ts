/**
 * CLI operacional para diagnóstico e backfill em 2 etapas para Object Storage S3 (`valem-media`).
 *
 * Exemplos de uso:
 *   npx tsx scripts/migrate-all-media-to-s3.ts --diagnostics --tenant=tecfag
 *   npx tsx scripts/migrate-all-media-to-s3.ts --diagnostics --tenant=valem
 *   npx tsx scripts/migrate-all-media-to-s3.ts --mode=copy --tenant=tecfag --delay-ms=400
 *   npx tsx scripts/migrate-all-media-to-s3.ts --mode=purge-verified --confirm --tenant=tecfag --tables=knowledge_files,crm_deal_files
 *
 * Garantias:
 * - Etapa 1 (`--mode=copy`): ZERO exclusão em media_files/crm_deal_file_chunks/knowledge_files.
 * - Etapa 2 (`--mode=purge-verified --confirm`): exige confirmação explícita e executa HEAD
 *   fresco no Bucket S3 verificando 200 OK + Content-Length exato antes de limpar cada linha.
 * - NUNCA executa VACUUM FULL.
 */
import "dotenv/config";
import { asc } from "drizzle-orm";
import { db } from "../src/db";
import { tenants } from "../src/db/schema";
import {
  ALL_STORAGE_MIGRATION_TABLES,
  getStorageMigrationDiagnostics,
  storageMigrationWorker,
  type StorageMigrationMode,
  type StorageMigrationTableName,
} from "../src/lib/storage-migration-service";

function parseArgs(argv: string[]) {
  const args: Record<string, string | boolean> = {};
  for (const raw of argv) {
    if (!raw.startsWith("--")) continue;
    const eqIdx = raw.indexOf("=");
    if (eqIdx === -1) {
      args[raw.slice(2)] = true;
    } else {
      args[raw.slice(2, eqIdx)] = raw.slice(eqIdx + 1);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const tenantArg = typeof args.tenant === "string" ? args.tenant.trim() : "";
  const diagnosticsOnly = Boolean(args.diagnostics) || !args.mode;

  if (diagnosticsOnly) {
    const targetTenants = tenantArg
      ? [tenantArg]
      : (await db.select({ id: tenants.id }).from(tenants).orderBy(asc(tenants.id))).map(
          (r) => r.id,
        );

    for (const tenantId of targetTenants) {
      const diag = await getStorageMigrationDiagnostics(tenantId);
      console.log(`\n═══ DIAGNÓSTICO OBJECT STORAGE (tenant=${tenantId}) ═══`);
      console.log(
        `Storage configurado: ${diag.storageConfigured ? "SIM" : "NÃO"} | RAM RSS: ${diag.memoryRssMb} MB (guard: ${diag.maxRssGuardMb} MB)`,
      );
      console.log(
        `Tamanho físico total das tabelas monitoradas: ${diag.totalRelationSizePretty} (chunks CRM: ${diag.chunksTableSizePretty})`,
      );
      console.table(
        diag.tables.map((t) => ({
          tabela: t.table,
          pendente_copia: t.pendingCopy,
          no_s3: t.inS3,
          aguardando_limpeza: t.copiedAwaitingPurge,
          tamanho_pg: t.relationSizePretty,
        })),
      );
    }
    process.exit(0);
  }

  const rawMode = String(args.mode || "")
    .trim()
    .toLowerCase();
  let mode: StorageMigrationMode;
  if (rawMode === "copy" || rawMode === "copy_to_s3") {
    mode = "copy_to_s3";
  } else if (rawMode === "purge-verified" || rawMode === "purge_verified_db_blobs") {
    mode = "purge_verified_db_blobs";
  } else {
    console.error("Modo inválido. Use --mode=copy ou --mode=purge-verified --confirm.");
    process.exit(1);
  }

  const confirmPurge = args.confirm === true;
  if (mode === "purge_verified_db_blobs" && !confirmPurge) {
    console.error(
      "BLOQUEADO: --mode=purge-verified exige --confirm explicitamente para liberar blobs já verificados no S3.",
    );
    process.exit(1);
  }

  const validSet = new Set<string>(ALL_STORAGE_MIGRATION_TABLES);
  const tables =
    typeof args.tables === "string"
      ? args.tables
          .split(",")
          .map((s) => s.trim())
          .filter((s): s is StorageMigrationTableName => validSet.has(s))
      : undefined;

  const delayMs = args["delay-ms"] ? Number(args["delay-ms"]) : 400;
  const maxItems = args["max-items"] ? Number(args["max-items"]) : undefined;
  const maxRssMb = args["max-rss-mb"] ? Number(args["max-rss-mb"]) : undefined;

  const started = storageMigrationWorker.start({
    mode,
    tenantId: tenantArg || null,
    tables,
    confirmPurge,
    itemDelayMs: Number.isFinite(delayMs) ? delayMs : 400,
    maxItemsPerRun: maxItems && Number.isFinite(maxItems) ? maxItems : undefined,
    maxRssMb: maxRssMb && Number.isFinite(maxRssMb) ? maxRssMb : undefined,
  });

  if (!started.started || !started.promise) {
    console.error("Não foi possível iniciar:", started.reason);
    process.exit(1);
  }

  const finalStatus = await started.promise;
  console.log("\n═══ RESUMO FINAL ═══");
  console.log(JSON.stringify(finalStatus, null, 2));
  process.exit(finalStatus.state === "error" ? 1 : 0);
}

main().catch((err) => {
  console.error("[migrate-all-media-to-s3] Erro fatal:", err);
  process.exit(1);
});
