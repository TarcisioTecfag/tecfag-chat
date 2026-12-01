import crypto from "node:crypto";
import { and, asc, eq, gt, isNotNull, like, ne, sql, type AnyColumn } from "drizzle-orm";
import { db } from "../db";
import {
  contacts,
  crmDealFileChunks,
  crmDealFiles,
  internalMessages,
  knowledgeFiles,
  lcMessages,
  mediaFiles,
  operators,
  tenants,
} from "../db/schema";
import {
  buildAuthenticatedMediaObjectUrl,
  buildContentAddressedMediaKey,
  buildSignedLivechatMediaUrl,
  headMediaObject,
  isMediaObjectStorageConfigured,
  parseDataUrlToBuffer,
  putMediaObjectBuffer,
  type HeadMediaObjectResult,
  type MediaObjectStorageConfig,
} from "./object-storage";
import { runtimeSingleton } from "./runtime-singleton";
import { resolveKnowledgeMimeType } from "./valentina/knowledge-extract";

export type StorageMigrationTableName =
  | "knowledge_files"
  | "crm_deal_files"
  | "lc_messages"
  | "internal_messages"
  | "operators"
  | "contacts"
  | "media_files";

export type StorageMigrationMode = "copy_to_s3" | "purge_verified_db_blobs";

export const ALL_STORAGE_MIGRATION_TABLES: StorageMigrationTableName[] = [
  "knowledge_files",
  "crm_deal_files",
  "lc_messages",
  "internal_messages",
  "operators",
  "contacts",
  "media_files",
];

export const PURGEABLE_STORAGE_MIGRATION_TABLES: StorageMigrationTableName[] = [
  "knowledge_files",
  "crm_deal_files",
  "media_files",
];

const DEFAULT_BATCH_SIZE = 5;
const DEFAULT_ITEM_DELAY_MS = 400;
const DEFAULT_MAX_RSS_MB = 3072;
const MEMORY_GUARD_WAIT_MS = 15_000;
const MAX_CONSECUTIVE_MEMORY_WAITS = 8;

export interface TableMigrationDiagnostic {
  table: StorageMigrationTableName;
  pendingCopy: number;
  inS3: number;
  copiedAwaitingPurge: number;
  relationBytes: number;
  relationSizePretty: string;
}

export interface StorageMigrationDiagnostics {
  storageConfigured: boolean;
  tenantId: string;
  memoryRssMb: number;
  maxRssGuardMb: number;
  totalRelationBytes: number;
  totalRelationSizePretty: string;
  chunksTableBytes: number;
  chunksTableSizePretty: string;
  tables: TableMigrationDiagnostic[];
  worker: StorageMigrationWorkerStatus;
}

export interface TableProgressCounters {
  scanned: number;
  migrated: number;
  purged: number;
  skipped: number;
  verificationFailed: number;
  errors: number;
  bytesProcessed: number;
}

export interface StorageMigrationWorkerStatus {
  state: "idle" | "running" | "pausing" | "paused" | "paused_memory_guard" | "completed" | "error";
  mode: StorageMigrationMode | null;
  tenantFilter: string | null;
  activeTenantId: string | null;
  activeTable: StorageMigrationTableName | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastActivityAt: string | null;
  lastError: string | null;
  memoryRssMb: number;
  itemDelayMs: number;
  totals: TableProgressCounters;
  perTable: Record<StorageMigrationTableName, TableProgressCounters>;
}

export interface StartStorageMigrationOptions {
  mode: StorageMigrationMode;
  tenantId?: string | null;
  tables?: StorageMigrationTableName[];
  confirmPurge?: boolean;
  itemDelayMs?: number;
  maxRssMb?: number;
  maxItemsPerRun?: number;
}

function createEmptyCounters(): TableProgressCounters {
  return {
    scanned: 0,
    migrated: 0,
    purged: 0,
    skipped: 0,
    verificationFailed: 0,
    errors: 0,
    bytesProcessed: 0,
  };
}

function createEmptyPerTable(): Record<StorageMigrationTableName, TableProgressCounters> {
  return {
    knowledge_files: createEmptyCounters(),
    crm_deal_files: createEmptyCounters(),
    lc_messages: createEmptyCounters(),
    internal_messages: createEmptyCounters(),
    operators: createEmptyCounters(),
    contacts: createEmptyCounters(),
    media_files: createEmptyCounters(),
  };
}

export function formatBytesPretty(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  return `${value.toFixed(unitIdx === 0 ? 0 : 2)} ${units[unitIdx]}`;
}

export function getCurrentRssMb(): number {
  return Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
}

export function isMemoryAboveGuard(rssBytes: number, maxRssMb: number): boolean {
  return rssBytes > maxRssMb * 1024 * 1024;
}

/**
 * Remove APENAS o sufixo `[BASE64:...]` de `knowledge_files.content`, preservando
 * intactos `[FORMATO_REAL:...]` e todo o texto extraído pesquisável.
 */
export function stripKnowledgeInlineBase64(rawContent: string | null | undefined): string {
  const raw = String(rawContent || "");
  const startIdx = raw.indexOf("[BASE64:");
  if (startIdx === -1) return raw;
  const endIdx = raw.indexOf("]", startIdx + 8);
  const before = raw.slice(0, startIdx);
  const after = endIdx !== -1 ? raw.slice(endIdx + 1) : "";
  return `${before}${after}`.trim();
}

/**
 * Extrai a string base64 contida em `[BASE64:...]` dentro de `knowledge_files.content`.
 */
export function extractKnowledgeInlineBase64(rawContent: string | null | undefined): string | null {
  const raw = String(rawContent || "");
  const startIdx = raw.indexOf("[BASE64:");
  if (startIdx === -1) return null;
  const endIdx = raw.indexOf("]", startIdx + 8);
  const b64 = (endIdx !== -1 ? raw.slice(startIdx + 8, endIdx) : raw.slice(startIdx + 8)).trim();
  return b64.length > 0 ? b64 : null;
}

/**
 * Executa HEAD no Object Storage e exige existência (`200 OK`) + `Content-Length`
 * idêntico ao tamanho esperado em bytes. Nunca aprova tamanho divergente ou ausente.
 */
export async function verifyUploadedObjectIntegrity(
  storageKey: string,
  expectedBytes: number,
  options?: {
    config?: MediaObjectStorageConfig;
    headFn?: (key: string) => Promise<HeadMediaObjectResult>;
  },
): Promise<{ ok: boolean; reason?: string; head?: HeadMediaObjectResult }> {
  if (!storageKey || !storageKey.trim()) {
    return { ok: false, reason: "storageKey vazia" };
  }
  if (!Number.isFinite(expectedBytes) || expectedBytes <= 0) {
    return { ok: false, reason: "expectedBytes inválido" };
  }
  const head = options?.headFn
    ? await options.headFn(storageKey)
    : await headMediaObject(storageKey, { config: options?.config });

  if (!head.exists) {
    return { ok: false, reason: "Objeto não encontrado no Bucket S3 (HEAD 404)", head };
  }
  if (head.contentLength === null || head.contentLength !== expectedBytes) {
    return {
      ok: false,
      reason: `Content-Length divergente (esperado=${expectedBytes}, bucket=${head.contentLength})`,
      head,
    };
  }
  return { ok: true, head };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

function resolveConfiguredMaxRssMb(override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 256) {
    return override;
  }
  const envVal = Number(process.env.STORAGE_MIGRATION_MAX_RSS_MB || "");
  if (Number.isFinite(envVal) && envVal >= 256) {
    return envVal;
  }
  return DEFAULT_MAX_RSS_MB;
}

function sanitizeTableList(
  requested: StorageMigrationTableName[] | undefined,
  mode: StorageMigrationMode,
): StorageMigrationTableName[] {
  const allowed =
    mode === "purge_verified_db_blobs"
      ? PURGEABLE_STORAGE_MIGRATION_TABLES
      : ALL_STORAGE_MIGRATION_TABLES;
  if (!requested || requested.length === 0) return [...allowed];
  const allowedSet = new Set<StorageMigrationTableName>(allowed);
  const filtered = requested.filter((t): t is StorageMigrationTableName => allowedSet.has(t));
  return filtered.length > 0 ? filtered : [...allowed];
}

function toCount(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function extractFirstResultRow(res: unknown): Record<string, unknown> {
  if (
    res &&
    typeof res === "object" &&
    "rows" in res &&
    Array.isArray((res as { rows?: unknown[] }).rows)
  ) {
    const first = (res as { rows: unknown[] }).rows[0];
    return first && typeof first === "object" ? (first as Record<string, unknown>) : {};
  }
  if (Array.isArray(res) && res[0] && typeof res[0] === "object") {
    return res[0] as Record<string, unknown>;
  }
  return {};
}

async function queryRelationBytesMap(): Promise<Record<string, number>> {
  const tableNames = [
    "media_files",
    "crm_deal_files",
    "crm_deal_file_chunks",
    "knowledge_files",
    "lc_messages",
    "internal_messages",
    "contacts",
    "operators",
  ];
  const resultMap: Record<string, number> = {};
  for (const name of tableNames) {
    try {
      const res = await db.execute(
        sql`SELECT COALESCE(pg_total_relation_size(to_regclass(${`public.${name}`})), 0)::bigint AS bytes`,
      );
      const row = extractFirstResultRow(res);
      resultMap[name] = toCount(row.bytes);
    } catch {
      resultMap[name] = 0;
    }
  }
  return resultMap;
}

/**
 * Diagnóstico 100% somente-leitura (sem locks) do uso atual em Postgres vs Bucket S3
 * para o tenant informado.
 */
export async function getStorageMigrationDiagnostics(
  tenantId: string,
): Promise<StorageMigrationDiagnostics> {
  const [sizes, workerStatus] = await Promise.all([
    queryRelationBytesMap(),
    Promise.resolve(StorageMigrationWorker.getInstance().getStatus()),
  ]);

  const [mediaStats, crmStats, knowledgeStats, lcStats, internalStats, opStats, contactStats] =
    await Promise.all([
      db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE storage_provider <> 's3_bucket' AND base64_data IS NOT NULL AND length(base64_data) > 0)::int AS pending_copy,
        COUNT(*) FILTER (WHERE storage_provider = 's3_bucket' AND storage_key IS NOT NULL)::int AS in_s3,
        COUNT(*) FILTER (WHERE storage_provider = 's3_bucket' AND storage_key IS NOT NULL AND base64_data IS NOT NULL AND length(base64_data) > 0)::int AS copied_awaiting_purge
      FROM media_files
      WHERE tenant_id = ${tenantId}
    `),
      db.execute(sql`
      SELECT
        COUNT(*) FILTER (
          WHERE f.storage_provider <> 's3_bucket'
            AND EXISTS (SELECT 1 FROM crm_deal_file_chunks c WHERE c.file_id = f.id AND c.tenant_id = f.tenant_id)
        )::int AS pending_copy,
        COUNT(*) FILTER (WHERE f.storage_provider = 's3_bucket' AND f.storage_key IS NOT NULL)::int AS in_s3,
        COUNT(*) FILTER (
          WHERE f.storage_provider = 's3_bucket'
            AND f.storage_key IS NOT NULL
            AND EXISTS (SELECT 1 FROM crm_deal_file_chunks c WHERE c.file_id = f.id AND c.tenant_id = f.tenant_id)
        )::int AS copied_awaiting_purge
      FROM crm_deal_files f
      WHERE f.tenant_id = ${tenantId}
    `),
      db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE storage_provider <> 's3_bucket' AND format = 'real' AND content LIKE '%[BASE64:%')::int AS pending_copy,
        COUNT(*) FILTER (WHERE storage_provider = 's3_bucket' AND storage_key IS NOT NULL)::int AS in_s3,
        COUNT(*) FILTER (WHERE storage_provider = 's3_bucket' AND storage_key IS NOT NULL AND content LIKE '%[BASE64:%')::int AS copied_awaiting_purge
      FROM knowledge_files
      WHERE tenant_id = ${tenantId}
    `),
      db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE media_url LIKE 'data:%')::int AS pending_copy,
        COUNT(*) FILTER (WHERE media_url LIKE '/api/livechat/media%')::int AS in_s3
      FROM lc_messages
      WHERE tenant_id = ${tenantId}
    `),
      db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE metadata->'attachedImageInfo'->>'dataUrl' LIKE 'data:%')::int AS pending_copy,
        COUNT(*) FILTER (WHERE metadata->'attachedImageInfo'->>'dataUrl' LIKE '/api/media/object%')::int AS in_s3
      FROM internal_messages
      WHERE tenant_id = ${tenantId}
    `),
      db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE avatar LIKE 'data:%')::int AS pending_copy,
        COUNT(*) FILTER (WHERE avatar LIKE '/api/media/object%')::int AS in_s3
      FROM operators
      WHERE tenant_id = ${tenantId}
    `),
      db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE avatar LIKE 'data:%')::int AS pending_copy,
        COUNT(*) FILTER (WHERE avatar LIKE '/api/media/object%')::int AS in_s3
      FROM contacts
      WHERE tenant_id = ${tenantId}
    `),
    ]);

  const kRow = extractFirstResultRow(knowledgeStats);
  const cRow = extractFirstResultRow(crmStats);
  const lRow = extractFirstResultRow(lcStats);
  const iRow = extractFirstResultRow(internalStats);
  const oRow = extractFirstResultRow(opStats);
  const ctRow = extractFirstResultRow(contactStats);
  const mRow = extractFirstResultRow(mediaStats);

  const chunksBytes = sizes.crm_deal_file_chunks || 0;
  const tables: TableMigrationDiagnostic[] = [
    {
      table: "knowledge_files",
      pendingCopy: toCount(kRow.pending_copy),
      inS3: toCount(kRow.in_s3),
      copiedAwaitingPurge: toCount(kRow.copied_awaiting_purge),
      relationBytes: sizes.knowledge_files || 0,
      relationSizePretty: formatBytesPretty(sizes.knowledge_files || 0),
    },
    {
      table: "crm_deal_files",
      pendingCopy: toCount(cRow.pending_copy),
      inS3: toCount(cRow.in_s3),
      copiedAwaitingPurge: toCount(cRow.copied_awaiting_purge),
      relationBytes: (sizes.crm_deal_files || 0) + chunksBytes,
      relationSizePretty: formatBytesPretty((sizes.crm_deal_files || 0) + chunksBytes),
    },
    {
      table: "lc_messages",
      pendingCopy: toCount(lRow.pending_copy),
      inS3: toCount(lRow.in_s3),
      copiedAwaitingPurge: 0,
      relationBytes: sizes.lc_messages || 0,
      relationSizePretty: formatBytesPretty(sizes.lc_messages || 0),
    },
    {
      table: "internal_messages",
      pendingCopy: toCount(iRow.pending_copy),
      inS3: toCount(iRow.in_s3),
      copiedAwaitingPurge: 0,
      relationBytes: sizes.internal_messages || 0,
      relationSizePretty: formatBytesPretty(sizes.internal_messages || 0),
    },
    {
      table: "operators",
      pendingCopy: toCount(oRow.pending_copy),
      inS3: toCount(oRow.in_s3),
      copiedAwaitingPurge: 0,
      relationBytes: sizes.operators || 0,
      relationSizePretty: formatBytesPretty(sizes.operators || 0),
    },
    {
      table: "contacts",
      pendingCopy: toCount(ctRow.pending_copy),
      inS3: toCount(ctRow.in_s3),
      copiedAwaitingPurge: 0,
      relationBytes: sizes.contacts || 0,
      relationSizePretty: formatBytesPretty(sizes.contacts || 0),
    },
    {
      table: "media_files",
      pendingCopy: toCount(mRow.pending_copy),
      inS3: toCount(mRow.in_s3),
      copiedAwaitingPurge: toCount(mRow.copied_awaiting_purge),
      relationBytes: sizes.media_files || 0,
      relationSizePretty: formatBytesPretty(sizes.media_files || 0),
    },
  ];

  const totalRelationBytes = Object.values(sizes).reduce((acc, v) => acc + v, 0);

  return {
    storageConfigured: isMediaObjectStorageConfigured(),
    tenantId,
    memoryRssMb: getCurrentRssMb(),
    maxRssGuardMb: resolveConfiguredMaxRssMb(),
    totalRelationBytes,
    totalRelationSizePretty: formatBytesPretty(totalRelationBytes),
    chunksTableBytes: chunksBytes,
    chunksTableSizePretty: formatBytesPretty(chunksBytes),
    tables,
    worker: workerStatus,
  };
}

export class StorageMigrationWorker {
  private status: StorageMigrationWorkerStatus = {
    state: "idle",
    mode: null,
    tenantFilter: null,
    activeTenantId: null,
    activeTable: null,
    startedAt: null,
    finishedAt: null,
    lastActivityAt: null,
    lastError: null,
    memoryRssMb: getCurrentRssMb(),
    itemDelayMs: DEFAULT_ITEM_DELAY_MS,
    totals: createEmptyCounters(),
    perTable: createEmptyPerTable(),
  };

  private pauseRequested = false;
  private activePromise: Promise<StorageMigrationWorkerStatus> | null = null;

  static getInstance(): StorageMigrationWorker {
    return runtimeSingleton("StorageMigrationWorker", () => new StorageMigrationWorker());
  }

  getStatus(): StorageMigrationWorkerStatus {
    return {
      ...this.status,
      memoryRssMb: getCurrentRssMb(),
      totals: { ...this.status.totals },
      perTable: {
        knowledge_files: { ...this.status.perTable.knowledge_files },
        crm_deal_files: { ...this.status.perTable.crm_deal_files },
        lc_messages: { ...this.status.perTable.lc_messages },
        internal_messages: { ...this.status.perTable.internal_messages },
        operators: { ...this.status.perTable.operators },
        contacts: { ...this.status.perTable.contacts },
        media_files: { ...this.status.perTable.media_files },
      },
    };
  }

  pause(): StorageMigrationWorkerStatus {
    if (this.status.state === "running") {
      this.pauseRequested = true;
      this.status.state = "pausing";
    }
    return this.getStatus();
  }

  start(options: StartStorageMigrationOptions): {
    started: boolean;
    reason?: string;
    status: StorageMigrationWorkerStatus;
    promise?: Promise<StorageMigrationWorkerStatus>;
  } {
    if (!isMediaObjectStorageConfigured()) {
      return {
        started: false,
        reason: "Object Storage (MEDIA_BUCKET_*) não configurado neste ambiente.",
        status: this.getStatus(),
      };
    }

    if (options.mode === "purge_verified_db_blobs" && options.confirmPurge !== true) {
      return {
        started: false,
        reason:
          "A Etapa 2 (purge_verified_db_blobs) exige confirmação explícita (confirmPurge: true).",
        status: this.getStatus(),
      };
    }

    if (this.status.state === "running" || this.status.state === "pausing") {
      return {
        started: false,
        reason: `Já existe uma migração em execução (${this.status.mode}).`,
        status: this.getStatus(),
        promise: this.activePromise ?? undefined,
      };
    }

    const tables = sanitizeTableList(options.tables, options.mode);
    const itemDelayMs = Math.max(
      50,
      Math.min(10_000, Math.floor(options.itemDelayMs ?? DEFAULT_ITEM_DELAY_MS)),
    );
    const maxRssMb = resolveConfiguredMaxRssMb(options.maxRssMb);

    this.pauseRequested = false;
    this.status = {
      state: "running",
      mode: options.mode,
      tenantFilter: options.tenantId || null,
      activeTenantId: null,
      activeTable: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      lastActivityAt: new Date().toISOString(),
      lastError: null,
      memoryRssMb: getCurrentRssMb(),
      itemDelayMs,
      totals: createEmptyCounters(),
      perTable: createEmptyPerTable(),
    };

    const runPromise = this.executeRun({
      mode: options.mode,
      tenantId: options.tenantId || null,
      tables,
      itemDelayMs,
      maxRssMb,
      maxItemsPerRun: options.maxItemsPerRun,
    });
    this.activePromise = runPromise;

    return {
      started: true,
      status: this.getStatus(),
      promise: runPromise,
    };
  }

  private bumpCounter(
    table: StorageMigrationTableName,
    field: keyof TableProgressCounters,
    delta = 1,
  ): void {
    this.status.perTable[table][field] += delta;
    this.status.totals[field] += delta;
    this.status.lastActivityAt = new Date().toISOString();
  }

  private async throttleAndCheckMemory(
    itemDelayMs: number,
    maxRssMb: number,
  ): Promise<"continue" | "paused" | "paused_memory_guard"> {
    await yieldToEventLoop();
    await sleepMs(itemDelayMs);
    if (this.pauseRequested) return "paused";

    let waits = 0;
    while (isMemoryAboveGuard(process.memoryUsage().rss, maxRssMb)) {
      if (this.pauseRequested) return "paused";
      waits++;
      console.warn(
        `[StorageMigration] Guardião de RAM ativo (${getCurrentRssMb()} MB > ${maxRssMb} MB); aguardando respiro (${waits}/${MAX_CONSECUTIVE_MEMORY_WAITS})...`,
      );
      if (waits >= MAX_CONSECUTIVE_MEMORY_WAITS) {
        return "paused_memory_guard";
      }
      await sleepMs(MEMORY_GUARD_WAIT_MS);
    }
    return "continue";
  }

  private async executeRun(params: {
    mode: StorageMigrationMode;
    tenantId: string | null;
    tables: StorageMigrationTableName[];
    itemDelayMs: number;
    maxRssMb: number;
    maxItemsPerRun?: number;
  }): Promise<StorageMigrationWorkerStatus> {
    console.log(
      `[StorageMigration] Iniciando modo=${params.mode} tenant=${params.tenantId || "ALL"} tables=${params.tables.join(",")} delayMs=${params.itemDelayMs} maxRssMb=${params.maxRssMb}`,
    );

    let processedBudget =
      typeof params.maxItemsPerRun === "number" && params.maxItemsPerRun > 0
        ? params.maxItemsPerRun
        : Number.POSITIVE_INFINITY;

    try {
      const targetTenants: string[] = params.tenantId
        ? [params.tenantId]
        : (await db.select({ id: tenants.id }).from(tenants).orderBy(asc(tenants.id))).map(
            (r) => r.id,
          );

      for (const tenantId of targetTenants) {
        if (this.pauseRequested || processedBudget <= 0) break;
        this.status.activeTenantId = tenantId;

        for (const table of params.tables) {
          if (this.pauseRequested || processedBudget <= 0) break;
          this.status.activeTable = table;

          const outcome =
            params.mode === "copy_to_s3"
              ? await this.runCopyTableForTenant({
                  tenantId,
                  table,
                  itemDelayMs: params.itemDelayMs,
                  maxRssMb: params.maxRssMb,
                  budgetRemaining: processedBudget,
                })
              : await this.runPurgeTableForTenant({
                  tenantId,
                  table,
                  itemDelayMs: params.itemDelayMs,
                  maxRssMb: params.maxRssMb,
                  budgetRemaining: processedBudget,
                });

          processedBudget -= outcome.consumed;

          if (outcome.stopReason === "paused") {
            this.status.state = "paused";
            this.status.finishedAt = new Date().toISOString();
            console.log("[StorageMigration] Execução pausada sob demanda.");
            return this.getStatus();
          }
          if (outcome.stopReason === "paused_memory_guard") {
            this.status.state = "paused_memory_guard";
            this.status.finishedAt = new Date().toISOString();
            console.warn(
              `[StorageMigration] Pausado automaticamente pelo guardião de RAM (${getCurrentRssMb()} MB). Progresso preservado; pode ser retomado com segurança.`,
            );
            return this.getStatus();
          }
        }
      }

      this.status.activeTable = null;
      this.status.activeTenantId = null;
      this.status.state = this.pauseRequested ? "paused" : "completed";
      this.status.finishedAt = new Date().toISOString();
      console.log(
        `[StorageMigration] Ciclo finalizado (${this.status.state}) modo=${params.mode} scanned=${this.status.totals.scanned} migrated=${this.status.totals.migrated} purged=${this.status.totals.purged} skipped=${this.status.totals.skipped} verificationFailed=${this.status.totals.verificationFailed} errors=${this.status.totals.errors} bytes=${formatBytesPretty(this.status.totals.bytesProcessed)}`,
      );
      return this.getStatus();
    } catch (err: unknown) {
      this.status.state = "error";
      this.status.lastError = err instanceof Error ? err.message : String(err);
      this.status.finishedAt = new Date().toISOString();
      console.error("[StorageMigration] Erro inesperado no worker:", err);
      return this.getStatus();
    } finally {
      this.activePromise = null;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ETAPA 1 — CÓPIA VERIFICADA PARA S3 (ZERO EXCLUSÃO NO POSTGRES!)
  // ═══════════════════════════════════════════════════════════════════════════

  private async runCopyTableForTenant(params: {
    tenantId: string;
    table: StorageMigrationTableName;
    itemDelayMs: number;
    maxRssMb: number;
    budgetRemaining: number;
  }): Promise<{ consumed: number; stopReason: "done" | "paused" | "paused_memory_guard" }> {
    const { tenantId, table, itemDelayMs, maxRssMb } = params;
    let cursorId = "";
    let consumed = 0;

    while (consumed < params.budgetRemaining) {
      if (this.pauseRequested) return { consumed, stopReason: "paused" };

      const batchLimit = Math.min(
        DEFAULT_BATCH_SIZE,
        Math.max(1, params.budgetRemaining - consumed),
      );
      const ids = await this.fetchNextCopyBatchIds(tenantId, table, cursorId, batchLimit);
      if (ids.length === 0) break;

      for (const id of ids) {
        cursorId = id;
        consumed++;
        this.bumpCounter(table, "scanned", 1);

        try {
          await this.copySingleRowToS3(tenantId, table, id);
        } catch (err: unknown) {
          this.bumpCounter(table, "errors", 1);
          const errMsg = err instanceof Error ? err.message : String(err);
          this.status.lastError = `${table}/${id}: ${errMsg}`;
          console.warn(
            `[StorageMigration/Copy] Erro ao copiar ${table} id=${id} (tenant=${tenantId}):`,
            errMsg,
          );
        }

        if (this.status.totals.scanned % 50 === 0) {
          console.log(
            `[StorageMigration/Progress] modo=${this.status.mode} tenant=${tenantId} table=${table} scanned=${this.status.totals.scanned} migrated=${this.status.totals.migrated} purged=${this.status.totals.purged} errors=${this.status.totals.errors} bytes=${formatBytesPretty(this.status.totals.bytesProcessed)} rss=${getCurrentRssMb()}MB`,
          );
        }

        const guard = await this.throttleAndCheckMemory(itemDelayMs, maxRssMb);
        if (guard !== "continue") {
          return { consumed, stopReason: guard };
        }
        if (consumed >= params.budgetRemaining) break;
      }
    }

    return { consumed, stopReason: "done" };
  }

  private async fetchNextCopyBatchIds(
    tenantId: string,
    table: StorageMigrationTableName,
    cursorId: string,
    limit: number,
  ): Promise<string[]> {
    const cursorCond = (col: AnyColumn) => (cursorId ? gt(col, cursorId) : undefined);

    if (table === "knowledge_files") {
      const rows = await db
        .select({ id: knowledgeFiles.id })
        .from(knowledgeFiles)
        .where(
          and(
            eq(knowledgeFiles.tenantId, tenantId),
            ne(knowledgeFiles.storageProvider, "s3_bucket"),
            eq(knowledgeFiles.format, "real"),
            like(knowledgeFiles.content, "%[BASE64:%"),
            cursorCond(knowledgeFiles.id),
          ),
        )
        .orderBy(asc(knowledgeFiles.id))
        .limit(limit);
      return rows.map((r) => r.id);
    }

    if (table === "crm_deal_files") {
      const rows = await db
        .select({ id: crmDealFiles.id })
        .from(crmDealFiles)
        .where(
          and(
            eq(crmDealFiles.tenantId, tenantId),
            ne(crmDealFiles.storageProvider, "s3_bucket"),
            sql`EXISTS (SELECT 1 FROM crm_deal_file_chunks c WHERE c.file_id = ${crmDealFiles.id} AND c.tenant_id = ${crmDealFiles.tenantId})`,
            cursorCond(crmDealFiles.id),
          ),
        )
        .orderBy(asc(crmDealFiles.id))
        .limit(limit);
      return rows.map((r) => r.id);
    }

    if (table === "lc_messages") {
      const rows = await db
        .select({ id: lcMessages.id })
        .from(lcMessages)
        .where(
          and(
            eq(lcMessages.tenantId, tenantId),
            like(lcMessages.mediaUrl, "data:%"),
            cursorCond(lcMessages.id),
          ),
        )
        .orderBy(asc(lcMessages.id))
        .limit(limit);
      return rows.map((r) => r.id);
    }

    if (table === "internal_messages") {
      const rows = await db
        .select({ id: internalMessages.id })
        .from(internalMessages)
        .where(
          and(
            eq(internalMessages.tenantId, tenantId),
            sql`${internalMessages.metadata}->'attachedImageInfo'->>'dataUrl' LIKE 'data:%'`,
            cursorCond(internalMessages.id),
          ),
        )
        .orderBy(asc(internalMessages.id))
        .limit(limit);
      return rows.map((r) => r.id);
    }

    if (table === "operators") {
      const rows = await db
        .select({ id: operators.id })
        .from(operators)
        .where(
          and(
            eq(operators.tenantId, tenantId),
            like(operators.avatar, "data:%"),
            cursorCond(operators.id),
          ),
        )
        .orderBy(asc(operators.id))
        .limit(limit);
      return rows.map((r) => r.id);
    }

    if (table === "contacts") {
      const rows = await db
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            eq(contacts.tenantId, tenantId),
            like(contacts.avatar, "data:%"),
            cursorCond(contacts.id),
          ),
        )
        .orderBy(asc(contacts.id))
        .limit(limit);
      return rows.map((r) => r.id);
    }

    // media_files
    const rows = await db
      .select({ id: mediaFiles.id })
      .from(mediaFiles)
      .where(
        and(
          eq(mediaFiles.tenantId, tenantId),
          ne(mediaFiles.storageProvider, "s3_bucket"),
          isNotNull(mediaFiles.base64Data),
          sql`length(${mediaFiles.base64Data}) > 0`,
          cursorCond(mediaFiles.id),
        ),
      )
      .orderBy(asc(mediaFiles.id))
      .limit(limit);
    return rows.map((r) => r.id);
  }

  private async uploadAndVerify(params: {
    tenantId: string;
    buffer: Buffer;
    mimeType: string;
    fileName?: string | null;
    namespace: "media" | "crm-files" | "knowledge" | "livechat" | "internal-chat" | "avatars";
  }): Promise<{ ok: true; storageKey: string; sha256: string } | { ok: false; reason: string }> {
    const hash = crypto.createHash("sha256").update(params.buffer).digest("hex");
    const storageKey = buildContentAddressedMediaKey({
      tenantId: params.tenantId,
      sha256: hash,
      mimeType: params.mimeType,
      fileName: params.fileName,
      namespace: params.namespace,
    });

    await putMediaObjectBuffer({
      storageKey,
      buffer: params.buffer,
      contentType: params.mimeType,
      sha256Hex: hash,
    });

    const verified = await verifyUploadedObjectIntegrity(storageKey, params.buffer.length);
    if (!verified.ok) {
      return { ok: false, reason: verified.reason || "Verificação HEAD falhou" };
    }
    return { ok: true, storageKey, sha256: hash };
  }

  private async copySingleRowToS3(
    tenantId: string,
    table: StorageMigrationTableName,
    id: string,
  ): Promise<void> {
    if (table === "knowledge_files") {
      const [row] = await db
        .select({
          id: knowledgeFiles.id,
          name: knowledgeFiles.name,
          type: knowledgeFiles.type,
          content: knowledgeFiles.content,
          storageProvider: knowledgeFiles.storageProvider,
        })
        .from(knowledgeFiles)
        .where(and(eq(knowledgeFiles.id, id), eq(knowledgeFiles.tenantId, tenantId)))
        .limit(1);

      if (!row || row.storageProvider === "s3_bucket") {
        this.bumpCounter(table, "skipped", 1);
        return;
      }
      const b64 = extractKnowledgeInlineBase64(row.content);
      if (!b64) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }
      const buffer = Buffer.from(b64, "base64");
      if (buffer.length === 0) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }
      const mimeType = resolveKnowledgeMimeType(row.name, row.type);
      const uploaded = await this.uploadAndVerify({
        tenantId,
        buffer,
        mimeType,
        fileName: row.name,
        namespace: "knowledge",
      });
      if (!uploaded.ok) {
        this.bumpCounter(table, "verificationFailed", 1);
        return;
      }
      // Etapa 1: preserva [BASE64:...] intacto no content; apenas aponta para o S3 verificado!
      await db
        .update(knowledgeFiles)
        .set({
          storageProvider: "s3_bucket",
          storageKey: uploaded.storageKey,
          sha256: uploaded.sha256,
          mimeType,
          fileSize: buffer.length,
        })
        .where(and(eq(knowledgeFiles.id, id), eq(knowledgeFiles.tenantId, tenantId)));
      this.bumpCounter(table, "migrated", 1);
      this.bumpCounter(table, "bytesProcessed", buffer.length);
      return;
    }

    if (table === "crm_deal_files") {
      const [fileRow] = await db
        .select({
          id: crmDealFiles.id,
          fileName: crmDealFiles.fileName,
          mimeType: crmDealFiles.mimeType,
          storageProvider: crmDealFiles.storageProvider,
        })
        .from(crmDealFiles)
        .where(and(eq(crmDealFiles.id, id), eq(crmDealFiles.tenantId, tenantId)))
        .limit(1);

      if (!fileRow || fileRow.storageProvider === "s3_bucket") {
        this.bumpCounter(table, "skipped", 1);
        return;
      }

      const chunks = await db
        .select({ chunkBase64: crmDealFileChunks.chunkBase64 })
        .from(crmDealFileChunks)
        .where(and(eq(crmDealFileChunks.fileId, id), eq(crmDealFileChunks.tenantId, tenantId)))
        .orderBy(asc(crmDealFileChunks.chunkIndex));

      if (chunks.length === 0) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }

      const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c.chunkBase64, "base64")));
      if (buffer.length === 0) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }

      const uploaded = await this.uploadAndVerify({
        tenantId,
        buffer,
        mimeType: fileRow.mimeType || "application/octet-stream",
        fileName: fileRow.fileName,
        namespace: "crm-files",
      });
      if (!uploaded.ok) {
        this.bumpCounter(table, "verificationFailed", 1);
        return;
      }

      // Etapa 1: preserva todos os chunks em crm_deal_file_chunks; apenas vincula ao S3 verificado!
      await db
        .update(crmDealFiles)
        .set({
          storageProvider: "s3_bucket",
          storageKey: uploaded.storageKey,
          sha256: uploaded.sha256,
          fileSize: buffer.length,
        })
        .where(and(eq(crmDealFiles.id, id), eq(crmDealFiles.tenantId, tenantId)));
      this.bumpCounter(table, "migrated", 1);
      this.bumpCounter(table, "bytesProcessed", buffer.length);
      return;
    }

    if (table === "lc_messages") {
      const [row] = await db
        .select({
          id: lcMessages.id,
          mediaUrl: lcMessages.mediaUrl,
          fileName: lcMessages.fileName,
        })
        .from(lcMessages)
        .where(and(eq(lcMessages.id, id), eq(lcMessages.tenantId, tenantId)))
        .limit(1);

      const parsed = parseDataUrlToBuffer(row?.mediaUrl);
      if (!row || !parsed) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }

      const uploaded = await this.uploadAndVerify({
        tenantId,
        buffer: parsed.buffer,
        mimeType: parsed.mimeType,
        fileName: row.fileName,
        namespace: "livechat",
      });
      if (!uploaded.ok) {
        this.bumpCounter(table, "verificationFailed", 1);
        return;
      }

      const signedUrl = buildSignedLivechatMediaUrl(uploaded.storageKey, {
        contentType: parsed.mimeType,
        fileName: row.fileName,
      });
      await db
        .update(lcMessages)
        .set({ mediaUrl: signedUrl })
        .where(and(eq(lcMessages.id, id), eq(lcMessages.tenantId, tenantId)));
      this.bumpCounter(table, "migrated", 1);
      this.bumpCounter(table, "bytesProcessed", parsed.buffer.length);
      return;
    }

    if (table === "internal_messages") {
      const [row] = await db
        .select({
          id: internalMessages.id,
          metadata: internalMessages.metadata,
        })
        .from(internalMessages)
        .where(and(eq(internalMessages.id, id), eq(internalMessages.tenantId, tenantId)))
        .limit(1);

      const meta =
        row?.metadata && typeof row.metadata === "object"
          ? { ...(row.metadata as Record<string, unknown>) }
          : null;
      const rawInfo = meta?.attachedImageInfo;
      const info =
        rawInfo && typeof rawInfo === "object" ? (rawInfo as Record<string, unknown>) : null;
      const parsed = parseDataUrlToBuffer(typeof info?.dataUrl === "string" ? info.dataUrl : null);
      if (!row || !meta || !info || !parsed) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }

      const uploaded = await this.uploadAndVerify({
        tenantId,
        buffer: parsed.buffer,
        mimeType: parsed.mimeType,
        fileName: typeof info.name === "string" ? info.name : "Imagem.jpg",
        namespace: "internal-chat",
      });
      if (!uploaded.ok) {
        this.bumpCounter(table, "verificationFailed", 1);
        return;
      }

      const objectUrl = buildAuthenticatedMediaObjectUrl(uploaded.storageKey, {
        kind: "attachment",
        contentType: parsed.mimeType,
      });
      meta.attachedImageInfo = {
        ...info,
        dataUrl: objectUrl,
        storageKey: uploaded.storageKey,
      };
      await db
        .update(internalMessages)
        .set({ metadata: meta })
        .where(and(eq(internalMessages.id, id), eq(internalMessages.tenantId, tenantId)));
      this.bumpCounter(table, "migrated", 1);
      this.bumpCounter(table, "bytesProcessed", parsed.buffer.length);
      return;
    }

    if (table === "operators") {
      const [row] = await db
        .select({ id: operators.id, avatar: operators.avatar })
        .from(operators)
        .where(and(eq(operators.id, id), eq(operators.tenantId, tenantId)))
        .limit(1);

      const parsed = parseDataUrlToBuffer(row?.avatar);
      if (!row || !parsed) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }

      const uploaded = await this.uploadAndVerify({
        tenantId,
        buffer: parsed.buffer,
        mimeType: parsed.mimeType,
        fileName: `operator-${row.id}.jpg`,
        namespace: "avatars",
      });
      if (!uploaded.ok) {
        this.bumpCounter(table, "verificationFailed", 1);
        return;
      }

      const objectUrl = buildAuthenticatedMediaObjectUrl(uploaded.storageKey, {
        kind: "avatar",
        contentType: parsed.mimeType,
      });
      await db
        .update(operators)
        .set({ avatar: objectUrl })
        .where(and(eq(operators.id, id), eq(operators.tenantId, tenantId)));
      this.bumpCounter(table, "migrated", 1);
      this.bumpCounter(table, "bytesProcessed", parsed.buffer.length);
      return;
    }

    if (table === "contacts") {
      const [row] = await db
        .select({ id: contacts.id, avatar: contacts.avatar })
        .from(contacts)
        .where(and(eq(contacts.id, id), eq(contacts.tenantId, tenantId)))
        .limit(1);

      const parsed = parseDataUrlToBuffer(row?.avatar);
      if (!row || !parsed) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }

      const uploaded = await this.uploadAndVerify({
        tenantId,
        buffer: parsed.buffer,
        mimeType: parsed.mimeType,
        fileName: `contact-${row.id}.jpg`,
        namespace: "avatars",
      });
      if (!uploaded.ok) {
        this.bumpCounter(table, "verificationFailed", 1);
        return;
      }

      const objectUrl = buildAuthenticatedMediaObjectUrl(uploaded.storageKey, {
        kind: "avatar",
        contentType: parsed.mimeType,
      });
      await db
        .update(contacts)
        .set({ avatar: objectUrl })
        .where(and(eq(contacts.id, id), eq(contacts.tenantId, tenantId)));
      this.bumpCounter(table, "migrated", 1);
      this.bumpCounter(table, "bytesProcessed", parsed.buffer.length);
      return;
    }

    // media_files
    const [row] = await db
      .select({
        id: mediaFiles.id,
        fileName: mediaFiles.fileName,
        mimeType: mediaFiles.mimeType,
        base64Data: mediaFiles.base64Data,
        storageProvider: mediaFiles.storageProvider,
      })
      .from(mediaFiles)
      .where(and(eq(mediaFiles.id, id), eq(mediaFiles.tenantId, tenantId)))
      .limit(1);

    if (!row || row.storageProvider === "s3_bucket" || !row.base64Data) {
      this.bumpCounter(table, "skipped", 1);
      return;
    }

    const buffer = Buffer.from(row.base64Data, "base64");
    if (buffer.length === 0) {
      this.bumpCounter(table, "skipped", 1);
      return;
    }

    const uploaded = await this.uploadAndVerify({
      tenantId,
      buffer,
      mimeType: row.mimeType || "application/octet-stream",
      fileName: row.fileName,
      namespace: "media",
    });
    if (!uploaded.ok) {
      this.bumpCounter(table, "verificationFailed", 1);
      return;
    }

    // Etapa 1: preserva base64_data intacto no PostgreSQL; apenas ativa leitura via S3 verificado!
    await db
      .update(mediaFiles)
      .set({
        storageProvider: "s3_bucket",
        storageKey: uploaded.storageKey,
        sha256: uploaded.sha256,
        fileSize: buffer.length,
      })
      .where(and(eq(mediaFiles.id, id), eq(mediaFiles.tenantId, tenantId)));
    this.bumpCounter(table, "migrated", 1);
    this.bumpCounter(table, "bytesProcessed", buffer.length);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ETAPA 2 — LIMPEZA CONTROLADA APÓS VERIFICAÇÃO HEAD FRESCA (OPT-IN EXPLICITO)
  // NUNCA EXECUTA VACUUM FULL!
  // ═══════════════════════════════════════════════════════════════════════════

  private async runPurgeTableForTenant(params: {
    tenantId: string;
    table: StorageMigrationTableName;
    itemDelayMs: number;
    maxRssMb: number;
    budgetRemaining: number;
  }): Promise<{ consumed: number; stopReason: "done" | "paused" | "paused_memory_guard" }> {
    const { tenantId, table, itemDelayMs, maxRssMb } = params;
    if (!PURGEABLE_STORAGE_MIGRATION_TABLES.includes(table)) {
      return { consumed: 0, stopReason: "done" };
    }

    let cursorId = "";
    let consumed = 0;

    while (consumed < params.budgetRemaining) {
      if (this.pauseRequested) return { consumed, stopReason: "paused" };

      const batchLimit = Math.min(
        DEFAULT_BATCH_SIZE,
        Math.max(1, params.budgetRemaining - consumed),
      );
      const ids = await this.fetchNextPurgeBatchIds(tenantId, table, cursorId, batchLimit);
      if (ids.length === 0) break;

      for (const id of ids) {
        cursorId = id;
        consumed++;
        this.bumpCounter(table, "scanned", 1);

        try {
          await this.purgeSingleVerifiedRow(tenantId, table, id);
        } catch (err: unknown) {
          this.bumpCounter(table, "errors", 1);
          const errMsg = err instanceof Error ? err.message : String(err);
          this.status.lastError = `purge/${table}/${id}: ${errMsg}`;
          console.warn(
            `[StorageMigration/Purge] Erro ao limpar ${table} id=${id} (tenant=${tenantId}):`,
            errMsg,
          );
        }

        if (this.status.totals.scanned % 50 === 0) {
          console.log(
            `[StorageMigration/Progress] modo=${this.status.mode} tenant=${tenantId} table=${table} scanned=${this.status.totals.scanned} migrated=${this.status.totals.migrated} purged=${this.status.totals.purged} errors=${this.status.totals.errors} bytes=${formatBytesPretty(this.status.totals.bytesProcessed)} rss=${getCurrentRssMb()}MB`,
          );
        }

        const guard = await this.throttleAndCheckMemory(itemDelayMs, maxRssMb);
        if (guard !== "continue") {
          return { consumed, stopReason: guard };
        }
        if (consumed >= params.budgetRemaining) break;
      }
    }

    return { consumed, stopReason: "done" };
  }

  private async fetchNextPurgeBatchIds(
    tenantId: string,
    table: StorageMigrationTableName,
    cursorId: string,
    limit: number,
  ): Promise<string[]> {
    const cursorCond = (col: AnyColumn) => (cursorId ? gt(col, cursorId) : undefined);

    if (table === "knowledge_files") {
      const rows = await db
        .select({ id: knowledgeFiles.id })
        .from(knowledgeFiles)
        .where(
          and(
            eq(knowledgeFiles.tenantId, tenantId),
            eq(knowledgeFiles.storageProvider, "s3_bucket"),
            isNotNull(knowledgeFiles.storageKey),
            like(knowledgeFiles.content, "%[BASE64:%"),
            cursorCond(knowledgeFiles.id),
          ),
        )
        .orderBy(asc(knowledgeFiles.id))
        .limit(limit);
      return rows.map((r) => r.id);
    }

    if (table === "crm_deal_files") {
      const rows = await db
        .select({ id: crmDealFiles.id })
        .from(crmDealFiles)
        .where(
          and(
            eq(crmDealFiles.tenantId, tenantId),
            eq(crmDealFiles.storageProvider, "s3_bucket"),
            isNotNull(crmDealFiles.storageKey),
            sql`EXISTS (SELECT 1 FROM crm_deal_file_chunks c WHERE c.file_id = ${crmDealFiles.id} AND c.tenant_id = ${crmDealFiles.tenantId})`,
            cursorCond(crmDealFiles.id),
          ),
        )
        .orderBy(asc(crmDealFiles.id))
        .limit(limit);
      return rows.map((r) => r.id);
    }

    // media_files
    const rows = await db
      .select({ id: mediaFiles.id })
      .from(mediaFiles)
      .where(
        and(
          eq(mediaFiles.tenantId, tenantId),
          eq(mediaFiles.storageProvider, "s3_bucket"),
          isNotNull(mediaFiles.storageKey),
          isNotNull(mediaFiles.base64Data),
          sql`length(${mediaFiles.base64Data}) > 0`,
          cursorCond(mediaFiles.id),
        ),
      )
      .orderBy(asc(mediaFiles.id))
      .limit(limit);
    return rows.map((r) => r.id);
  }

  private async purgeSingleVerifiedRow(
    tenantId: string,
    table: StorageMigrationTableName,
    id: string,
  ): Promise<void> {
    if (table === "knowledge_files") {
      const [row] = await db
        .select({
          id: knowledgeFiles.id,
          storageProvider: knowledgeFiles.storageProvider,
          storageKey: knowledgeFiles.storageKey,
          fileSize: knowledgeFiles.fileSize,
          content: knowledgeFiles.content,
        })
        .from(knowledgeFiles)
        .where(and(eq(knowledgeFiles.id, id), eq(knowledgeFiles.tenantId, tenantId)))
        .limit(1);

      if (!row || row.storageProvider !== "s3_bucket" || !row.storageKey) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }
      const b64 = extractKnowledgeInlineBase64(row.content);
      if (!b64) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }
      const expectedBytes = row.fileSize || Buffer.from(b64, "base64").length;
      const verified = await verifyUploadedObjectIntegrity(row.storageKey, expectedBytes);
      if (!verified.ok) {
        console.warn(
          `[StorageMigration/Purge] BLOQUEADO knowledge_files/${id}: ${verified.reason}. Blob preservado no DB.`,
        );
        this.bumpCounter(table, "verificationFailed", 1);
        return;
      }

      const cleanedContent = stripKnowledgeInlineBase64(row.content);
      await db
        .update(knowledgeFiles)
        .set({ content: cleanedContent })
        .where(
          and(
            eq(knowledgeFiles.id, id),
            eq(knowledgeFiles.tenantId, tenantId),
            eq(knowledgeFiles.storageProvider, "s3_bucket"),
            eq(knowledgeFiles.storageKey, row.storageKey),
          ),
        );
      this.bumpCounter(table, "purged", 1);
      this.bumpCounter(table, "bytesProcessed", expectedBytes);
      return;
    }

    if (table === "crm_deal_files") {
      const [row] = await db
        .select({
          id: crmDealFiles.id,
          storageProvider: crmDealFiles.storageProvider,
          storageKey: crmDealFiles.storageKey,
          fileSize: crmDealFiles.fileSize,
        })
        .from(crmDealFiles)
        .where(and(eq(crmDealFiles.id, id), eq(crmDealFiles.tenantId, tenantId)))
        .limit(1);

      if (!row || row.storageProvider !== "s3_bucket" || !row.storageKey) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }

      const chunkSizeRes = await db.execute(sql`
        SELECT COALESCE(SUM(byte_length), 0)::bigint AS total_bytes, COUNT(*)::int AS cnt
        FROM crm_deal_file_chunks
        WHERE file_id = ${id} AND tenant_id = ${tenantId}
      `);
      const statsRow = extractFirstResultRow(chunkSizeRes);
      if (toCount(statsRow?.cnt) === 0) {
        this.bumpCounter(table, "skipped", 1);
        return;
      }
      const expectedBytes = toCount(statsRow?.total_bytes) || row.fileSize;
      const verified = await verifyUploadedObjectIntegrity(row.storageKey, expectedBytes);
      if (!verified.ok) {
        console.warn(
          `[StorageMigration/Purge] BLOQUEADO crm_deal_files/${id}: ${verified.reason}. Chunks preservados no DB.`,
        );
        this.bumpCounter(table, "verificationFailed", 1);
        return;
      }

      await db
        .delete(crmDealFileChunks)
        .where(and(eq(crmDealFileChunks.fileId, id), eq(crmDealFileChunks.tenantId, tenantId)));
      this.bumpCounter(table, "purged", 1);
      this.bumpCounter(table, "bytesProcessed", expectedBytes);
      return;
    }

    // media_files
    const [row] = await db
      .select({
        id: mediaFiles.id,
        storageProvider: mediaFiles.storageProvider,
        storageKey: mediaFiles.storageKey,
        fileSize: mediaFiles.fileSize,
        base64Data: mediaFiles.base64Data,
      })
      .from(mediaFiles)
      .where(and(eq(mediaFiles.id, id), eq(mediaFiles.tenantId, tenantId)))
      .limit(1);

    if (!row || row.storageProvider !== "s3_bucket" || !row.storageKey || !row.base64Data) {
      this.bumpCounter(table, "skipped", 1);
      return;
    }

    const expectedBytes = row.fileSize || Buffer.from(row.base64Data, "base64").length;
    const verified = await verifyUploadedObjectIntegrity(row.storageKey, expectedBytes);
    if (!verified.ok) {
      console.warn(
        `[StorageMigration/Purge] BLOQUEADO media_files/${id}: ${verified.reason}. base64_data preservado no DB.`,
      );
      this.bumpCounter(table, "verificationFailed", 1);
      return;
    }

    await db
      .update(mediaFiles)
      .set({ base64Data: null })
      .where(
        and(
          eq(mediaFiles.id, id),
          eq(mediaFiles.tenantId, tenantId),
          eq(mediaFiles.storageProvider, "s3_bucket"),
          eq(mediaFiles.storageKey, row.storageKey),
        ),
      );
    this.bumpCounter(table, "purged", 1);
    this.bumpCounter(table, "bytesProcessed", expectedBytes);
  }
}

export const storageMigrationWorker = StorageMigrationWorker.getInstance();
