import crypto from "node:crypto";
import fs from "node:fs";

export interface MediaObjectStorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

export interface PresignMediaUrlParams {
  storageKey: string;
  method?: "GET" | "HEAD";
  expiresInSeconds?: number;
  contentType?: string | null;
  contentDisposition?: string | null;
  now?: Date;
  config?: MediaObjectStorageConfig;
}

export interface MediaStorageRecordLike {
  base64Data?: string | null;
  mimeType?: string | null;
  storageProvider?: string | null;
  storageKey?: string | null;
}

export interface ResolvedMediaBuffer {
  buffer: Buffer;
  mimeType: string;
  source: "disk" | "postgres_base64" | "s3_bucket";
}

export interface PreparedMediaFileStorage {
  fileSize: number;
  base64Data: string | null;
  storageProvider: "s3_bucket" | "postgres_base64";
  storageKey: string | null;
  sha256: string;
}

export interface PutMediaObjectParams {
  storageKey: string;
  buffer: Buffer;
  contentType?: string | null;
  sha256Hex?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  now?: Date;
  config?: MediaObjectStorageConfig;
}

export interface PutMediaObjectResult {
  storageKey: string;
  sha256: string;
  size: number;
  etag: string | null;
}

export type MediaStorageNamespace =
  "media" | "crm-files" | "knowledge" | "livechat" | "internal-chat" | "avatars";

export interface HeadMediaObjectResult {
  exists: boolean;
  contentLength: number | null;
  contentType: string | null;
  etag: string | null;
}

const DEFAULT_PRESIGN_EXPIRY_SECONDS = 900; // 15 min
const MAX_PRESIGN_EXPIRY_SECONDS = 604_800; // 7 dias (limite AWS SigV4)
const DEFAULT_FETCH_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_POSTGRES_FALLBACK_BYTES = 15 * 1024 * 1024; // 15 MB
const DEFAULT_PUT_MAX_ATTEMPTS = 3;

const MIME_TO_EXTENSION: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/bmp": ".bmp",
  "video/mp4": ".mp4",
  "video/3gpp": ".3gp",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "video/x-matroska": ".mkv",
  "video/x-msvideo": ".avi",
  "audio/ogg": ".ogg",
  "audio/opus": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/aac": ".aac",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/webm": ".webm",
  "audio/amr": ".amr",
  "application/pdf": ".pdf",
  "application/zip": ".zip",
  "application/x-rar-compressed": ".rar",
  "application/vnd.rar": ".rar",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "application/json": ".json",
};

export function getMediaObjectStorageConfig(): MediaObjectStorageConfig | null {
  const endpoint = (process.env.MEDIA_BUCKET_ENDPOINT || "").trim();
  const bucket = (process.env.MEDIA_BUCKET_NAME || "").trim();
  const accessKeyId = (process.env.MEDIA_BUCKET_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY || "").trim();
  const region = (process.env.MEDIA_BUCKET_REGION || "auto").trim() || "auto";
  const forcePathStyle =
    (process.env.MEDIA_BUCKET_FORCE_PATH_STYLE || "").trim().toLowerCase() === "true";

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  return {
    endpoint,
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    forcePathStyle,
  };
}

export function isMediaObjectStorageConfigured(): boolean {
  return getMediaObjectStorageConfig() !== null;
}

export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sha256Hex(value: string | Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const dateStamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
  const timeStamp = `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
  return {
    amzDate: `${dateStamp}T${timeStamp}Z`,
    dateStamp,
  };
}

function encodeS3ObjectKeyPath(storageKey: string): string {
  const trimmed = storageKey.replace(/^\/+/, "");
  if (!trimmed) {
    throw new Error("storageKey não pode estar vazio.");
  }
  return trimmed
    .split("/")
    .map((segment) => encodeRfc3986(segment))
    .join("/");
}

/**
 * Monta um cabeçalho `Content-Disposition: attachment` compatível com
 * nomes ASCII e acentuados UTF-8 (RFC 5987), seguro contra header injection.
 */
export function buildContentDispositionAttachment(rawFileName?: string | null): string {
  const cleaned =
    (rawFileName || "arquivo")
      .replace(/[\r\n\t\0]/g, " ")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 180) || "arquivo";

  const asciiFallback =
    cleaned
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\x20-\x7E]/g, "_")
      .replace(/["\\]/g, "_")
      .trim() || "arquivo";

  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc3986(cleaned)}`;
}

function resolveS3Target(
  config: MediaObjectStorageConfig,
  storageKey: string,
): { protocol: string; host: string; canonicalUri: string; urlBase: string } {
  const parsedEndpoint = new URL(config.endpoint);
  const encodedKey = encodeS3ObjectKeyPath(storageKey);

  let host: string;
  let canonicalUri: string;

  if (config.forcePathStyle) {
    host = parsedEndpoint.host;
    canonicalUri = `/${encodeRfc3986(config.bucket)}/${encodedKey}`;
  } else {
    const alreadyPrefixed = parsedEndpoint.hostname
      .toLowerCase()
      .startsWith(`${config.bucket.toLowerCase()}.`);
    host = alreadyPrefixed ? parsedEndpoint.host : `${config.bucket}.${parsedEndpoint.host}`;
    canonicalUri = `/${encodedKey}`;
  }

  return {
    protocol: parsedEndpoint.protocol,
    host,
    canonicalUri,
    urlBase: `${parsedEndpoint.protocol}//${host}${canonicalUri}`,
  };
}

function resolveMediaExtension(mimeType?: string | null, fileName?: string | null): string {
  const baseMime = (mimeType || "").split(";")[0].trim().toLowerCase();
  if (baseMime && MIME_TO_EXTENSION[baseMime]) {
    return MIME_TO_EXTENSION[baseMime];
  }
  const trimmedName = (fileName || "").trim();
  const dotIdx = trimmedName.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < trimmedName.length - 1) {
    const ext = trimmedName.slice(dotIdx).toLowerCase();
    if (/^\.[a-z0-9]{1,8}$/.test(ext)) {
      return ext;
    }
  }
  return ".bin";
}

/**
 * Monta chave S3 isolada por tenant e endereçada por conteúdo (SHA-256),
 * garantindo idempotência em retentativas e deduplicação automática no Bucket.
 */
export function buildContentAddressedMediaKey(params: {
  tenantId: string;
  sha256: string;
  mimeType?: string | null;
  fileName?: string | null;
  namespace?: MediaStorageNamespace;
}): string {
  const safeTenant = String(params.tenantId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!safeTenant) {
    throw new Error("tenantId é obrigatório para construir chave de Object Storage.");
  }
  const cleanHash = String(params.sha256 || "")
    .trim()
    .toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanHash)) {
    throw new Error("SHA-256 inválido para chave de Object Storage.");
  }
  const ns = params.namespace ?? "media";
  const ext = resolveMediaExtension(params.mimeType, params.fileName);
  return `${safeTenant}/${ns}/objects/${cleanHash.slice(0, 2)}/${cleanHash.slice(2, 4)}/${cleanHash}${ext}`;
}

/**
 * Valida estritamente se `storageKey` pertence ao `tenantId` informado e não contém
 * path traversal ou caracteres inválidos.
 */
export function isTenantOwnedStorageKey(tenantId: string, storageKey: string): boolean {
  const safeTenant = String(tenantId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_");
  const cleanKey = String(storageKey || "").trim();
  if (!safeTenant || !cleanKey) return false;
  if (cleanKey.includes("..") || cleanKey.includes("\\") || /[\r\n\0]/.test(cleanKey)) {
    return false;
  }
  if (!cleanKey.startsWith(`${safeTenant}/`)) return false;
  return /^[a-zA-Z0-9._/-]+$/.test(cleanKey);
}

/**
 * Converte uma string `data:<mime>;base64,<payload>` em Buffer e MIME normalizado.
 * Retorna `null` para URLs comuns ou strings inválidas.
 */
export function parseDataUrlToBuffer(
  raw: string | null | undefined,
): { buffer: Buffer; mimeType: string } | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]+)$/i);
  if (!match) return null;
  const mimeType = (match[1] || "application/octet-stream").trim().toLowerCase();
  const payload = match[2].replace(/\s+/g, "");
  if (!payload) return null;
  const buffer = Buffer.from(payload, "base64");
  if (buffer.length === 0) return null;
  return { buffer, mimeType };
}

function getPublicMediaSigningSecret(): string {
  const explicit =
    (process.env.MEDIA_PUBLIC_SIGNING_SECRET || "").trim() ||
    (process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY || "").trim() ||
    (process.env.WHATSAPP_CONNECTION_ENCRYPTION_KEY || "").trim() ||
    (process.env.DATABASE_URL || "").trim();
  if (explicit) return explicit;
  return "local-dev-livechat-media-signing-secret";
}

export function signPublicStorageKey(storageKey: string): string {
  return crypto
    .createHmac("sha256", getPublicMediaSigningSecret())
    .update(String(storageKey || "").trim(), "utf8")
    .digest("hex")
    .slice(0, 32);
}

export function verifySignedPublicStorageKey(storageKey: string, sig: string): boolean {
  const cleanKey = String(storageKey || "").trim();
  const cleanSig = String(sig || "")
    .trim()
    .toLowerCase();
  if (!cleanKey || !/^[a-f0-9]{32}$/.test(cleanSig)) return false;
  const expected = signPublicStorageKey(cleanKey);
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(cleanSig, "utf8"));
  } catch {
    return false;
  }
}

export function buildAuthenticatedMediaObjectUrl(
  storageKey: string,
  options?: { kind?: "avatar" | "attachment"; contentType?: string | null },
): string {
  const params = new URLSearchParams({ key: storageKey });
  if (options?.kind) params.set("kind", options.kind);
  if (options?.contentType) params.set("ct", options.contentType);
  return `/api/media/object?${params.toString()}`;
}

export function buildSignedLivechatMediaUrl(
  storageKey: string,
  options?: { contentType?: string | null; fileName?: string | null },
): string {
  const params = new URLSearchParams({
    key: storageKey,
    sig: signPublicStorageKey(storageKey),
  });
  if (options?.contentType) params.set("ct", options.contentType);
  if (options?.fileName) params.set("fn", options.fileName);
  return `/api/livechat/media?${params.toString()}`;
}

/**
 * Executa HEAD assinado no Object Storage para confirmar existência e tamanho exato (Content-Length)
 * de um objeto antes de concluir migrações/backfills.
 */
export async function headMediaObject(
  storageKey: string,
  options?: { timeoutMs?: number; maxAttempts?: number; config?: MediaObjectStorageConfig },
): Promise<HeadMediaObjectResult> {
  const cleanKey = String(storageKey || "").trim();
  if (!cleanKey) {
    return { exists: false, contentLength: null, contentType: null, etag: null };
  }
  const config = options?.config ?? getMediaObjectStorageConfig();
  if (!config) {
    return { exists: false, contentLength: null, contentType: null, etag: null };
  }

  const maxAttempts = Math.max(
    1,
    Math.min(5, Math.floor(options?.maxAttempts ?? DEFAULT_PUT_MAX_ATTEMPTS)),
  );
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const signedUrl = createMediaPresignedUrl({
      storageKey: cleanKey,
      method: "HEAD",
      expiresInSeconds: 120,
      config,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 15_000);
    try {
      const res = await fetch(signedUrl, { method: "HEAD", signal: controller.signal });
      if (res.status === 404) {
        return { exists: false, contentLength: null, contentType: null, etag: null };
      }
      if (res.ok) {
        const rawLen = res.headers.get("content-length");
        const parsedLen = rawLen !== null && rawLen !== "" ? Number(rawLen) : NaN;
        return {
          exists: true,
          contentLength: Number.isFinite(parsedLen) ? parsedLen : null,
          contentType: res.headers.get("content-type"),
          etag: res.headers.get("etag"),
        };
      }
      const err = new Error(`HEAD Object Storage falhou: HTTP ${res.status}`);
      lastError = err;
      if (!isRetryableS3Status(res.status) || attempt >= maxAttempts) {
        throw err;
      }
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err || "Erro no HEAD S3"));
      const nonRetryableHttp = /HTTP\s+4(?!08|25|29)\d\d/.test(lastError.message);
      if (nonRetryableHttp || attempt >= maxAttempts) {
        throw lastError;
      }
    } finally {
      clearTimeout(timer);
    }

    await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
  }

  throw lastError || new Error("HEAD Object Storage falhou após retentativas.");
}

/**
 * Gera cabeçalhos assinados AWS Signature V4 (Authorization Header) para PUT de objeto S3.
 */
export function signS3PutHeaders(params: {
  storageKey: string;
  contentType: string;
  payloadSha256Hex: string;
  now?: Date;
  config: MediaObjectStorageConfig;
}): {
  url: string;
  headers: Record<string, string>;
} {
  const { host, canonicalUri, urlBase } = resolveS3Target(params.config, params.storageKey);
  const cleanContentType =
    (params.contentType || "application/octet-stream").replace(/[\r\n]+/g, " ").trim() ||
    "application/octet-stream";
  const { amzDate, dateStamp } = formatAmzDate(params.now ?? new Date());
  const credentialScope = `${dateStamp}/${params.config.region}/s3/aws4_request`;

  const canonicalHeaders =
    `content-type:${cleanContentType}\n` +
    `host:${host}\n` +
    `x-amz-content-sha256:${params.payloadSha256Hex}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";

  const canonicalRequest = [
    "PUT",
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    params.payloadSha256Hex,
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${params.config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.config.region);
  const kService = hmacSha256(kRegion, "s3");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${params.config.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: urlBase,
    headers: {
      "Content-Type": cleanContentType,
      "x-amz-content-sha256": params.payloadSha256Hex,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
  };
}

function isRetryableS3Status(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * Envia um Buffer diretamente para o Object Storage privado (S3 / Railway Storage Bucket / Tigris)
 * via PUT assinado com AWS Signature V4 (com verificação SHA-256 e retentativas em falhas transitórias).
 */
export async function putMediaObjectBuffer(
  params: PutMediaObjectParams,
): Promise<PutMediaObjectResult> {
  const config = params.config ?? getMediaObjectStorageConfig();
  if (!config) {
    throw new Error("Object Storage (MEDIA_BUCKET_*) não configurado.");
  }

  const payloadHash = (params.sha256Hex || sha256Hex(params.buffer)).toLowerCase();
  const cleanContentType =
    (params.contentType || "application/octet-stream").replace(/[\r\n]+/g, " ").trim() ||
    "application/octet-stream";
  const maxAttempts = Math.max(
    1,
    Math.min(5, Math.floor(params.maxAttempts ?? DEFAULT_PUT_MAX_ATTEMPTS)),
  );
  const adaptiveTimeoutMs =
    params.timeoutMs ??
    Math.max(
      30_000,
      Math.min(180_000, 30_000 + Math.ceil(params.buffer.length / (512 * 1024)) * 1000),
    );

  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const signed = signS3PutHeaders({
      storageKey: params.storageKey,
      contentType: cleanContentType,
      payloadSha256Hex: payloadHash,
      now: params.now ?? new Date(),
      config,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), adaptiveTimeoutMs);

    try {
      const response = await fetch(signed.url, {
        method: "PUT",
        headers: {
          ...signed.headers,
          "Content-Length": String(params.buffer.length),
        },
        body: new Uint8Array(params.buffer),
        signal: controller.signal,
      });

      if (response.ok) {
        return {
          storageKey: params.storageKey,
          sha256: payloadHash,
          size: params.buffer.length,
          etag: response.headers.get("etag"),
        };
      }

      const bodySnippet = (await response.text().catch(() => ""))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200);
      const err = new Error(
        `Falha ao enviar mídia para Object Storage: HTTP ${response.status}${bodySnippet ? ` (${bodySnippet})` : ""}`,
      );
      lastError = err;

      if (!isRetryableS3Status(response.status) || attempt >= maxAttempts) {
        throw err;
      }
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err || "Erro no upload S3"));
      const nonRetryableHttp = /HTTP\s+4(?!08|25|29)\d\d/.test(lastError.message);
      if (nonRetryableHttp || attempt >= maxAttempts) {
        throw lastError;
      }
    } finally {
      clearTimeout(timer);
    }

    const backoffMs = 500 * attempt;
    await new Promise((resolve) => setTimeout(resolve, backoffMs));
  }

  throw lastError || new Error("Falha ao enviar mídia para Object Storage.");
}

/**
 * Prepara os campos de persistência de `media_files` priorizando o Object Storage (Bucket S3)
 * quando configurado (`MEDIA_BUCKET_*`).
 *
 * - Produção com Bucket configurado: grava no Bucket (`storageProvider: "s3_bucket"`, `base64Data: null`),
 *   com retentativas automáticas. Em indisponibilidade extrema do Bucket, preserva continuidade operacional
 *   fazendo fallback para `postgres_base64` apenas para arquivos pequenos (<= 15 MB) e lançando erro
 *   transitório para arquivos maiores (evitando inflar o PostgreSQL).
 * - Ambientes locais/testes sem `MEDIA_BUCKET_*`: mantém fallback transparente em `postgres_base64`.
 */
export async function prepareMediaFileStorage(params: {
  tenantId: string;
  buffer: Buffer;
  mimeType?: string | null;
  fileName?: string | null;
  namespace?: MediaStorageNamespace;
  config?: MediaObjectStorageConfig | null;
  maxPostgresFallbackBytes?: number;
  timeoutMs?: number;
  maxAttempts?: number;
}): Promise<PreparedMediaFileStorage> {
  const hash = sha256Hex(params.buffer);
  const fileSize = params.buffer.length;
  const config = params.config === undefined ? getMediaObjectStorageConfig() : params.config;

  if (!config) {
    return {
      fileSize,
      base64Data: params.buffer.toString("base64"),
      storageProvider: "postgres_base64",
      storageKey: null,
      sha256: hash,
    };
  }

  const storageKey = buildContentAddressedMediaKey({
    tenantId: params.tenantId,
    sha256: hash,
    mimeType: params.mimeType,
    fileName: params.fileName,
    namespace: params.namespace ?? "media",
  });

  try {
    await putMediaObjectBuffer({
      storageKey,
      buffer: params.buffer,
      contentType: params.mimeType,
      sha256Hex: hash,
      timeoutMs: params.timeoutMs,
      maxAttempts: params.maxAttempts,
      config,
    });

    return {
      fileSize,
      base64Data: null,
      storageProvider: "s3_bucket",
      storageKey,
      sha256: hash,
    };
  } catch (err: unknown) {
    const maxFallbackBytes = params.maxPostgresFallbackBytes ?? DEFAULT_MAX_POSTGRES_FALLBACK_BYTES;
    if (fileSize <= maxFallbackBytes) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[MediaObjectStorage] Upload S3 falhou após retentativas (tenant=${params.tenantId}, bytes=${fileSize}); usando fallback postgres_base64 para manter operação contínua:`,
        errMsg,
      );
      return {
        fileSize,
        base64Data: params.buffer.toString("base64"),
        storageProvider: "postgres_base64",
        storageKey: null,
        sha256: hash,
      };
    }
    throw err;
  }
}

/**
 * Converte um Data URL Base64 (`data:image/...;base64,...`) para objeto no Bucket S3
 * e devolve a URL curta autenticada (ou assinada para livechat). Em caso de URL já pronta,
 * ambiente sem Bucket ou falha transitória, devolve o valor original sem interromper o fluxo.
 */
export async function persistDataUrlToObjectStorage(params: {
  tenantId: string;
  rawValue: string | null | undefined;
  namespace: Extract<MediaStorageNamespace, "avatars" | "internal-chat" | "livechat">;
  fileName?: string | null;
  config?: MediaObjectStorageConfig | null;
}): Promise<{
  value: string | null;
  storageKey: string | null;
  migrated: boolean;
  byteSize: number;
}> {
  const raw = params.rawValue;
  if (!raw || typeof raw !== "string") {
    return { value: raw ?? null, storageKey: null, migrated: false, byteSize: 0 };
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith("data:")) {
    return { value: trimmed, storageKey: null, migrated: false, byteSize: 0 };
  }
  const config = params.config === undefined ? getMediaObjectStorageConfig() : params.config;
  if (!config) {
    return { value: trimmed, storageKey: null, migrated: false, byteSize: 0 };
  }
  const parsed = parseDataUrlToBuffer(trimmed);
  if (!parsed) {
    return { value: trimmed, storageKey: null, migrated: false, byteSize: 0 };
  }

  try {
    const hash = sha256Hex(parsed.buffer);
    const storageKey = buildContentAddressedMediaKey({
      tenantId: params.tenantId,
      sha256: hash,
      mimeType: parsed.mimeType,
      fileName: params.fileName,
      namespace: params.namespace,
    });
    await putMediaObjectBuffer({
      storageKey,
      buffer: parsed.buffer,
      contentType: parsed.mimeType,
      sha256Hex: hash,
      config,
    });

    const url =
      params.namespace === "livechat"
        ? buildSignedLivechatMediaUrl(storageKey, {
            contentType: parsed.mimeType,
            fileName: params.fileName,
          })
        : buildAuthenticatedMediaObjectUrl(storageKey, {
            kind: params.namespace === "avatars" ? "avatar" : "attachment",
            contentType: parsed.mimeType,
          });

    return {
      value: url,
      storageKey,
      migrated: true,
      byteSize: parsed.buffer.length,
    };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[MediaObjectStorage] Aviso ao migrar dataUrl (${params.namespace}, tenant=${params.tenantId}); preservando valor original:`,
      errMsg,
    );
    return { value: trimmed, storageKey: null, migrated: false, byteSize: parsed.buffer.length };
  }
}

/**
 * Gera uma URL pré-assinada AWS Signature V4 (Query String) para Object Storage
 * compatível com S3 (Railway Storage Bucket / Tigris / R2 / AWS S3), sem
 * dependências externas.
 */
export function createMediaPresignedUrl(params: PresignMediaUrlParams): string {
  const config = params.config ?? getMediaObjectStorageConfig();
  if (!config) {
    throw new Error("Object Storage (MEDIA_BUCKET_*) não configurado.");
  }

  const method = params.method ?? "GET";
  const expiresInSeconds = Math.max(
    1,
    Math.min(
      MAX_PRESIGN_EXPIRY_SECONDS,
      Math.floor(params.expiresInSeconds ?? DEFAULT_PRESIGN_EXPIRY_SECONDS),
    ),
  );

  const { host, canonicalUri, urlBase } = resolveS3Target(config, params.storageKey);

  const { amzDate, dateStamp } = formatAmzDate(params.now ?? new Date());
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;

  const queryPairs: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${config.accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresInSeconds)],
    ["X-Amz-SignedHeaders", "host"],
  ];

  if (method === "GET") {
    const ct = params.contentType?.trim();
    if (ct) {
      queryPairs.push(["response-content-type", ct]);
    }
    const cd = params.contentDisposition?.trim();
    if (cd) {
      queryPairs.push(["response-content-disposition", cd]);
    }
  }

  const encodedQueryPairs = queryPairs
    .map(([k, v]): [string, string] => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));

  const canonicalQueryString = encodedQueryPairs.map(([k, v]) => `${k}=${v}`).join("&");

  const canonicalHeaders = `host:${host}\n`;
  const signedHeaders = "host";
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, config.region);
  const kService = hmacSha256(kRegion, "s3");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  return `${urlBase}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

export function shouldServeMediaFromObjectStorage(
  record:
    | Pick<MediaStorageRecordLike, "storageProvider" | "storageKey" | "base64Data">
    | null
    | undefined,
): boolean {
  if (!record?.storageKey?.trim()) return false;
  if (record.storageProvider === "s3_bucket") return true;
  return !record.base64Data;
}

const RETRYABLE_MEDIA_FETCH_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/**
 * Baixa o conteúdo binário de uma mídia hospedada no Object Storage para
 * consumidores server-side (transcrição de áudio, hidratação IA, reenvio WhatsApp, CRM),
 * com retry automático em falhas transitórias (HTTP 408/429/5xx ou timeout).
 */
export async function fetchMediaObjectBuffer(
  storageKey: string,
  options?: {
    maxBytes?: number;
    timeoutMs?: number;
    config?: MediaObjectStorageConfig;
    maxAttempts?: number;
    retryBaseDelayMs?: number;
  },
): Promise<Buffer | null> {
  const cleanKey = storageKey.trim();
  if (!cleanKey) return null;

  const config = options?.config ?? getMediaObjectStorageConfig();
  if (!config) return null;

  const maxAttempts = Math.max(1, Math.min(options?.maxAttempts ?? 3, 5));
  const retryBaseDelayMs = Math.max(0, options?.retryBaseDelayMs ?? 350);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const signedUrl = createMediaPresignedUrl({
      storageKey: cleanKey,
      method: "GET",
      expiresInSeconds: 120,
      config,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(signedUrl, {
        method: "GET",
        signal: controller.signal,
      });
      if (!response.ok) {
        const retryable = RETRYABLE_MEDIA_FETCH_STATUSES.has(response.status);
        console.warn(
          `[MediaObjectStorage] Falha HTTP ${response.status} ao buscar ${cleanKey} (tentativa ${attempt}/${maxAttempts})`,
        );
        if (retryable && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, retryBaseDelayMs * attempt));
          continue;
        }
        return null;
      }

      const declaredLen = Number(response.headers.get("content-length") || "0");
      if (options?.maxBytes && declaredLen > options.maxBytes) {
        return null;
      }

      const arrayBuf = await response.arrayBuffer();
      if (options?.maxBytes && arrayBuf.byteLength > options.maxBytes) {
        return null;
      }

      return Buffer.from(arrayBuf);
    } catch (err) {
      console.warn(
        `[MediaObjectStorage] Erro ao baixar objeto ${cleanKey} (tentativa ${attempt}/${maxAttempts}):`,
        err,
      );
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, retryBaseDelayMs * attempt));
        continue;
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

/**
 * Resolve o Buffer binário de uma mídia respeitando a arquitetura híbrida:
 * 1) Cache em disco local (opcional)
 * 2) `base64Data` persistido no PostgreSQL (mídias existentes)
 * 3) `storageKey` no Object Storage privado (mídias migradas/novas no Bucket)
 */
export async function resolveMediaFileBuffer(
  record: MediaStorageRecordLike | null | undefined,
  options?: {
    localDiskPath?: string;
    localMimePath?: string;
    defaultMimeType?: string;
    maxBytes?: number;
    timeoutMs?: number;
    config?: MediaObjectStorageConfig;
  },
): Promise<ResolvedMediaBuffer | null> {
  const defaultMime = options?.defaultMimeType || "application/octet-stream";

  if (options?.localDiskPath && fs.existsSync(options.localDiskPath)) {
    try {
      const diskBuf = fs.readFileSync(options.localDiskPath);
      if (diskBuf.length > 0 && (!options.maxBytes || diskBuf.length <= options.maxBytes)) {
        let diskMime = record?.mimeType || defaultMime;
        if (options.localMimePath && fs.existsSync(options.localMimePath)) {
          const readMime = fs.readFileSync(options.localMimePath, "utf-8").trim();
          if (readMime) diskMime = readMime;
        }
        return { buffer: diskBuf, mimeType: diskMime, source: "disk" };
      }
    } catch {
      // Fallback para banco/bucket
    }
  }

  if (record?.base64Data) {
    const buf = Buffer.from(record.base64Data, "base64");
    if (buf.length > 0 && (!options?.maxBytes || buf.length <= options.maxBytes)) {
      return {
        buffer: buf,
        mimeType: record.mimeType || defaultMime,
        source: "postgres_base64",
      };
    }
  }

  if (record?.storageKey) {
    const bucketBuf = await fetchMediaObjectBuffer(record.storageKey, {
      maxBytes: options?.maxBytes,
      timeoutMs: options?.timeoutMs,
      config: options?.config,
    });
    if (bucketBuf && bucketBuf.length > 0) {
      return {
        buffer: bucketBuf,
        mimeType: record.mimeType || defaultMime,
        source: "s3_bucket",
      };
    }
  }

  return null;
}
