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

const DEFAULT_PRESIGN_EXPIRY_SECONDS = 900; // 15 min
const MAX_PRESIGN_EXPIRY_SECONDS = 604_800; // 7 dias (limite AWS SigV4)
const DEFAULT_FETCH_TIMEOUT_MS = 25_000;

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

  const parsedEndpoint = new URL(config.endpoint);
  const encodedKey = encodeS3ObjectKeyPath(params.storageKey);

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

  return `${parsedEndpoint.protocol}//${host}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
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

/**
 * Baixa o conteúdo binário de uma mídia hospedada no Object Storage para
 * consumidores server-side (transcrição de áudio, hidratação IA, reenvio WhatsApp, CRM).
 */
export async function fetchMediaObjectBuffer(
  storageKey: string,
  options?: {
    maxBytes?: number;
    timeoutMs?: number;
    config?: MediaObjectStorageConfig;
  },
): Promise<Buffer | null> {
  const cleanKey = storageKey.trim();
  if (!cleanKey) return null;

  const config = options?.config ?? getMediaObjectStorageConfig();
  if (!config) return null;

  const signedUrl = createMediaPresignedUrl({
    storageKey: cleanKey,
    method: "GET",
    expiresInSeconds: 120,
    config,
  });

  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(signedUrl, {
      method: "GET",
      signal: controller.signal,
    });
    if (!response.ok) {
      console.warn(`[MediaObjectStorage] Falha HTTP ${response.status} ao buscar ${cleanKey}`);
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
    console.warn(`[MediaObjectStorage] Erro ao baixar objeto ${cleanKey}:`, err);
    return null;
  } finally {
    clearTimeout(timer);
  }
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
