import { and, eq, inArray } from "drizzle-orm";
import { mediaFiles } from "../../db/schema";
import { fetchMediaObjectBuffer } from "../object-storage";

export type HydratableMediaType = "image" | "audio" | "document";

export interface ParsedMediaTag {
  mediaType: HydratableMediaType;
  mediaId: string;
  fileName?: string;
  caption: string;
}

export interface HydratedMediaAttachment {
  messageId: string;
  mediaId: string;
  mediaType: HydratableMediaType;
  mimeType: string;
  fileName?: string;
  mediaBase64: string;
}

const VERTEX_INLINE_SUPPORTED_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/aac",
  "audio/flac",
  "audio/webm",
  "audio/amr",
  "audio/opus",
  "video/mp4",
  "video/mpeg",
  "video/mov",
  "video/quicktime",
  "video/avi",
  "video/webm",
  "video/3gpp",
  "application/pdf",
]);

const BLOCKED_SCRIPT_OR_BINARY_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".html",
  ".htm",
  ".css",
  ".xml",
  ".sql",
  ".sh",
  ".bat",
  ".ps1",
  ".exe",
  ".dll",
  ".msi",
  ".zip",
  ".rar",
  ".7z",
  ".tar",
  ".gz",
]);

const SAFE_PLAIN_TEXT_MIMES = new Set(["text/plain", "text/csv", "application/json"]);
const SAFE_PLAIN_TEXT_EXTENSIONS = new Set([".txt", ".csv", ".json"]);

function normalizeBaseMime(mimeType?: string | null): string {
  return String(mimeType || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
}

function extractFileExtension(fileName?: string | null): string {
  const clean = String(fileName || "").trim().toLowerCase();
  const lastDot = clean.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === clean.length - 1) return "";
  return clean.slice(lastDot);
}

/**
 * W12 / C-2 (caso Fastlar SAC — `Orcamento.js` com 1,72M tokens na Vertex AI):
 * Allowlist estrita de MIME types e extensões aceitos com segurança em `inlineData` na Vertex AI.
 * Bloqueia scripts/código (`.js`, `.html`, `.xml`, etc.) e arquivos compactados/binários não multimodais.
 */
export function isVertexInlineDataSupported(
  mimeType?: string | null,
  fileName?: string | null,
): boolean {
  const ext = extractFileExtension(fileName);
  if (ext && BLOCKED_SCRIPT_OR_BINARY_EXTENSIONS.has(ext)) return false;
  const baseMime = normalizeBaseMime(mimeType);
  if (!baseMime) return false;
  if (baseMime === "application/pdf" && ext && ext !== ".pdf") return false;
  return VERTEX_INLINE_SUPPORTED_MIMES.has(baseMime);
}

export function isSafeTruncatableTextAttachment(
  mimeType?: string | null,
  fileName?: string | null,
): boolean {
  const ext = extractFileExtension(fileName);
  if (ext && BLOCKED_SCRIPT_OR_BINARY_EXTENSIONS.has(ext)) return false;
  const baseMime = normalizeBaseMime(mimeType);
  if (baseMime && SAFE_PLAIN_TEXT_MIMES.has(baseMime)) {
    return !ext || SAFE_PLAIN_TEXT_EXTENSIONS.has(ext);
  }
  return Boolean(ext && SAFE_PLAIN_TEXT_EXTENSIONS.has(ext));
}

export interface VertexAttachmentPartResult {
  parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
  blockedForInlineData: boolean;
  reason?: string;
}

/**
 * Converte um anexo recebido em partes seguras para Vertex AI:
 * - Mídia suportada (imagem, áudio, vídeo, PDF) dentro do teto de bytes -> `inlineData`
 * - Texto simples (`.txt`, `.csv`, `.json`) -> trecho textual truncado em até `maxTextChars` (24k)
 * - Scripts/código/binários não suportados (ex.: `Orcamento.js`) ou acima do teto -> somente metadado textual
 */
export function prepareVertexAttachmentPart(params: {
  mediaType?: string | null;
  mimeType?: string | null;
  fileName?: string | null;
  mediaBase64?: string | null;
  attachmentIndex: number;
  sourceLabel?: string;
  maxTextChars?: number;
  maxInlineBase64Chars?: number;
}): VertexAttachmentPartResult {
  const maxTextChars = params.maxTextChars ?? 24_000;
  const maxInlineBase64Chars = params.maxInlineBase64Chars ?? 8_000_000;
  const baseMime = normalizeBaseMime(params.mimeType);
  const rawMime = String(params.mimeType || "").trim() || "application/octet-stream";
  const safeFileName = String(params.fileName || "").trim() || `anexo-${params.attachmentIndex}`;
  const sourceSuffix = params.sourceLabel ? ` (${params.sourceLabel})` : "";
  const mediaBase64 = String(params.mediaBase64 || "");

  if (
    mediaBase64 &&
    mediaBase64.length <= maxInlineBase64Chars &&
    isVertexInlineDataSupported(baseMime, safeFileName)
  ) {
    return {
      parts: [
        {
          text: `[Anexo ${params.attachmentIndex} enviado pelo cliente${sourceSuffix} — tipo: ${params.mediaType || "document"} (${rawMime}). Leia/analise diretamente este conteúdo visual/textual/auditivo e descreva em mediaDescription.]`,
        },
        {
          inlineData: {
            mimeType: baseMime || rawMime,
            data: mediaBase64,
          },
        },
      ],
      blockedForInlineData: false,
    };
  }

  if (mediaBase64 && isSafeTruncatableTextAttachment(baseMime, safeFileName)) {
    try {
      const decoded = Buffer.from(mediaBase64, "base64")
        .toString("utf8")
        .replace(/\u0000/g, "")
        .trim();
      const truncated = decoded.length > maxTextChars;
      const snippet = decoded.slice(0, maxTextChars);
      return {
        parts: [
          {
            text: `[Anexo textual ${params.attachmentIndex} enviado pelo cliente${sourceSuffix} — arquivo "${safeFileName}" (${rawMime})${truncated ? `, truncado nos primeiros ${maxTextChars} caracteres` : ""}]:\n${snippet}`,
          },
        ],
        blockedForInlineData: true,
        reason: truncated ? "plain_text_truncated" : "plain_text_inlined",
      };
    } catch {
      // Fallback para placeholder abaixo
    }
  }

  const reason =
    mediaBase64.length > maxInlineBase64Chars
      ? "exceeds_inline_size_limit"
      : "unsupported_mime_or_script";

  return {
    parts: [
      {
        text: `[Anexo ${params.attachmentIndex} recebido do cliente${sourceSuffix}: arquivo "${safeFileName}" (${rawMime}). Este formato/tamanho não é legível diretamente pela IA (motivo: ${reason}) — NÃO tente adivinhar o conteúdo; informe com gentileza que não conseguiu abrir este formato de arquivo, peça em PDF, imagem ou texto, ou encaminhe para Análise e revisão humana (5A_CLIENTE) caso o cliente já tenha fornecido os dados essenciais.]`,
      },
    ],
    blockedForInlineData: true,
    reason,
  };
}

const MEDIA_TAG_REGEX =
  /^\[MEDIA:(image|audio|document|sticker)\]([a-zA-Z0-9._-]+)(?::([^\r\n]*))?(?:\r?\n([\s\S]*))?$/i;

/**
 * Extrai tipo e ID de mídia de conteúdos persistidos no formato `[MEDIA:image]med_xxx`
 * ou `[MEDIA:document]med_xxx:arquivo.pdf`.
 */
export function parseMediaTagFromContent(content: string | null | undefined): ParsedMediaTag | null {
  const raw = String(content || "").trim();
  if (!raw) return null;
  const match = raw.match(MEDIA_TAG_REGEX);
  if (!match) return null;
  const rawType = match[1].toLowerCase();
  const mediaType: HydratableMediaType =
    rawType === "sticker" ? "image" : (rawType as HydratableMediaType);
  const fileName = (match[3] || "").trim() || undefined;
  return {
    mediaType,
    mediaId: match[2].trim(),
    ...(fileName ? { fileName } : {}),
    caption: (match[4] || "").trim(),
  };
}

function defaultMimeForType(mediaType: HydratableMediaType): string {
  if (mediaType === "image") return "image/jpeg";
  if (mediaType === "audio") return "audio/ogg";
  return "application/pdf";
}

/**
 * Hidrata anexos de mídia (imagens, áudios e PDFs) a partir da tabela `media_files` (isolada por `tenantId`)
 * quando o turno atual (ex.: `trigger_ai` após handoff proativo, recovery ou foto em turno anterior ainda sem
 * `mediaInterpretation`) não recebeu os bytes em memória pelo webhook em tempo real.
 */
export async function hydrateMediaAttachmentsFromDb(params: {
  db: any;
  tenantId: string;
  batchItems: Array<{
    messageId?: string;
    text?: string;
    mediaType?: string;
    mediaBase64?: string;
  }>;
  historyMsgs?: Array<{
    id?: string;
    senderType?: string;
    content?: string | null;
    mediaInterpretation?: string | null;
  }>;
  maxAttachments?: number;
  maxBase64Chars?: number;
}): Promise<HydratedMediaAttachment[]> {
  const maxAttachments = params.maxAttachments ?? 3;
  const maxBase64Chars = params.maxBase64Chars ?? 8_000_000;

  const candidates: Array<{
    messageId: string;
    mediaId: string;
    mediaType: HydratableMediaType;
    fileName?: string;
  }> = [];
  const seenMediaIds = new Set<string>();

  // 1) Primeiro, itens do lote atual que vieram como texto "[MEDIA:...]id" sem mediaBase64
  for (const item of params.batchItems || []) {
    if (item.mediaBase64) continue;
    const parsed = parseMediaTagFromContent(item.text);
    if (!parsed || seenMediaIds.has(parsed.mediaId)) continue;
    seenMediaIds.add(parsed.mediaId);
    candidates.push({
      messageId: item.messageId || "",
      mediaId: parsed.mediaId,
      mediaType: parsed.mediaType,
      ...(parsed.fileName ? { fileName: parsed.fileName } : {}),
    });
  }

  // 2) Depois, mensagens recentes do cliente no ciclo atual sem mediaInterpretation (ex.: foto antes de texto)
  const recentHistory = [...(params.historyMsgs || [])].reverse();
  for (const msg of recentHistory) {
    if (candidates.length >= maxAttachments) break;
    if (msg.senderType !== "client") continue;
    if (msg.mediaInterpretation && String(msg.mediaInterpretation).trim().length > 0) continue;
    const parsed = parseMediaTagFromContent(msg.content);
    if (!parsed || seenMediaIds.has(parsed.mediaId)) continue;
    seenMediaIds.add(parsed.mediaId);
    candidates.push({
      messageId: msg.id || "",
      mediaId: parsed.mediaId,
      mediaType: parsed.mediaType,
      ...(parsed.fileName ? { fileName: parsed.fileName } : {}),
    });
  }

  const bounded = candidates.slice(0, maxAttachments);
  if (bounded.length === 0) return [];

  const mediaIds = bounded.map((c) => c.mediaId);
  const rows = await params.db
    .select({
      id: mediaFiles.id,
      fileName: mediaFiles.fileName,
      mimeType: mediaFiles.mimeType,
      base64Data: mediaFiles.base64Data,
      storageKey: mediaFiles.storageKey,
    })
    .from(mediaFiles)
    .where(and(eq(mediaFiles.tenantId, params.tenantId), inArray(mediaFiles.id, mediaIds)));

  const candidateById = new Map(bounded.map((c) => [c.mediaId, c]));
  const byId = new Map<string, { mimeType: string; fileName?: string; base64Data: string }>();
  const maxRawBytes = Math.floor(maxBase64Chars * 0.75);
  for (const row of rows || []) {
    if (!row?.id) continue;
    const cand = candidateById.get(row.id);
    const effectiveFileName =
      (typeof row.fileName === "string" && row.fileName.trim()) || cand?.fileName || undefined;
    const effectiveMime = row.mimeType || (cand ? defaultMimeForType(cand.mediaType) : "");

    // W12 / C-2: Evita baixar/hidratar megabytes de scripts ou formatos não suportados pela Vertex AI
    // (ex.: Orcamento.js), preservando apenas os metadados para o placeholder seguro.
    const canInlineOrReadText =
      isVertexInlineDataSupported(effectiveMime, effectiveFileName) ||
      isSafeTruncatableTextAttachment(effectiveMime, effectiveFileName);
    if (!canInlineOrReadText) {
      byId.set(row.id, {
        mimeType: effectiveMime,
        ...(effectiveFileName ? { fileName: effectiveFileName } : {}),
        base64Data: "",
      });
      continue;
    }

    if (row.base64Data && String(row.base64Data).length <= maxBase64Chars) {
      byId.set(row.id, {
        mimeType: row.mimeType || "",
        ...(effectiveFileName ? { fileName: effectiveFileName } : {}),
        base64Data: row.base64Data,
      });
    } else if (row.storageKey) {
      const buf = await fetchMediaObjectBuffer(row.storageKey, { maxBytes: maxRawBytes });
      if (buf && buf.length > 0) {
        const b64 = buf.toString("base64");
        if (b64.length <= maxBase64Chars) {
          byId.set(row.id, {
            mimeType: row.mimeType || "",
            ...(effectiveFileName ? { fileName: effectiveFileName } : {}),
            base64Data: b64,
          });
        }
      }
    }
  }

  const hydrated: HydratedMediaAttachment[] = [];
  for (const cand of bounded) {
    const file = byId.get(cand.mediaId);
    if (!file) continue;
    hydrated.push({
      messageId: cand.messageId,
      mediaId: cand.mediaId,
      mediaType: cand.mediaType,
      mimeType: file.mimeType || defaultMimeForType(cand.mediaType),
      ...(file.fileName || cand.fileName ? { fileName: file.fileName || cand.fileName } : {}),
      mediaBase64: file.base64Data,
    });
  }
  return hydrated;
}
