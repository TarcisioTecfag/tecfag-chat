import { createFileRoute } from "@tanstack/react-router";
import {
  createMediaPresignedUrl,
  isMediaObjectStorageConfigured,
  verifySignedPublicStorageKey,
} from "../../../lib/object-storage";

/**
 * Rota pública assinada (HMAC-SHA256) para mídias do canal LiveChat do site.
 *
 * Segurança:
 * - Restringe estritamente `key` ao namespace `<tenant>/livechat/objects/<aa>/<bb>/<sha256>[.<ext>]`.
 * - Jamais permite acesso a outros namespaces (`media`, `crm-files`, `knowledge`, `internal-chat`, `avatars`).
 * - Exige assinatura HMAC válida (`sig`) verificada com `timingSafeEqual`.
 */
const LIVECHAT_STORAGE_KEY_RE =
  /^[a-zA-Z0-9_-]{2,40}\/livechat\/objects\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{64}(?:\.[a-z0-9]{1,8})?$/;
const SAFE_CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

function sanitizeContentType(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.split(";")[0].trim().toLowerCase();
  return SAFE_CONTENT_TYPE_RE.test(clean) ? clean : undefined;
}

function buildSafeDisposition(fileName: string | null): string | undefined {
  if (!fileName) return undefined;
  const cleanName = fileName.replace(/[\r\n"\\]/g, "_").slice(0, 180);
  return cleanName ? `inline; filename="${cleanName}"` : undefined;
}

async function handleLivechatMediaRequest(
  request: Request,
  method: "GET" | "HEAD",
): Promise<Response> {
  const url = new URL(request.url);
  const storageKey = (url.searchParams.get("key") || "").trim();
  const sig = (url.searchParams.get("sig") || "").trim();
  const contentType = sanitizeContentType(url.searchParams.get("ct"));
  const fileName = url.searchParams.get("fn");

  if (!LIVECHAT_STORAGE_KEY_RE.test(storageKey) || !verifySignedPublicStorageKey(storageKey, sig)) {
    return new Response("Assinatura ou chave de mídia inválida", {
      status: 403,
      headers: corsHeaders,
    });
  }

  if (!isMediaObjectStorageConfigured()) {
    return new Response("Object Storage indisponível", {
      status: 503,
      headers: corsHeaders,
    });
  }

  const presignedUrl = createMediaPresignedUrl({
    storageKey,
    method,
    expiresInSeconds: 900,
    contentType: method === "GET" ? contentType : undefined,
    contentDisposition: method === "GET" ? buildSafeDisposition(fileName) : undefined,
  });

  return new Response(null, {
    status: 302,
    headers: {
      ...corsHeaders,
      Location: presignedUrl,
      "Cache-Control": "public, max-age=300",
    },
  });
}

export const Route = createFileRoute("/api/livechat/media")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),
      GET: async ({ request }) => handleLivechatMediaRequest(request, "GET"),
      HEAD: async ({ request }) => handleLivechatMediaRequest(request, "HEAD"),
    },
  },
});
