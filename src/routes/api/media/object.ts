import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "../../../lib/auth-session";
import {
  createMediaPresignedUrl,
  isMediaObjectStorageConfigured,
  isTenantOwnedStorageKey,
} from "../../../lib/object-storage";

const SAFE_CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;

function sanitizeContentType(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.split(";")[0].trim().toLowerCase();
  return SAFE_CONTENT_TYPE_RE.test(clean) ? clean : undefined;
}

function buildSafeDisposition(fileName: string | null, forceDownload: boolean): string | undefined {
  if (!forceDownload && !fileName) return undefined;
  const mode = forceDownload ? "attachment" : "inline";
  if (!fileName) return mode;
  const cleanName = fileName.replace(/[\r\n"\\]/g, "_").slice(0, 180);
  return `${mode}; filename="${cleanName}"`;
}

async function handleMediaObjectRequest(
  request: Request,
  method: "GET" | "HEAD",
): Promise<Response> {
  const auth = await requireSession(request);
  if ("response" in auth) return auth.response;
  const { session } = auth;
  const tenantId = session.tenantId;

  const url = new URL(request.url);
  const storageKey = (url.searchParams.get("key") || "").trim();
  const kind = (url.searchParams.get("kind") || "attachment").trim().toLowerCase();
  const contentType = sanitizeContentType(url.searchParams.get("ct"));
  const fileName = url.searchParams.get("fn");
  const forceDownload = url.searchParams.get("download") === "1";

  if (!storageKey || !isTenantOwnedStorageKey(tenantId, storageKey)) {
    return new Response(
      JSON.stringify({
        error: "Chave de mídia inválida ou não pertence a este tenant.",
        code: "FORBIDDEN",
      }),
      {
        status: 403,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  if (!isMediaObjectStorageConfigured()) {
    return new Response(
      JSON.stringify({
        error: "Object Storage de mídia não configurado neste ambiente.",
        code: "STORAGE_UNAVAILABLE",
      }),
      {
        status: 503,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const isAvatar = kind === "avatar";
  const presignedUrl = createMediaPresignedUrl({
    storageKey,
    method,
    expiresInSeconds: isAvatar ? 3600 : 900,
    contentType: method === "GET" ? contentType : undefined,
    contentDisposition:
      method === "GET" ? buildSafeDisposition(fileName, forceDownload) : undefined,
  });

  return new Response(null, {
    status: 302,
    headers: {
      Location: presignedUrl,
      "Cache-Control": isAvatar ? "private, max-age=300" : "private, no-store",
      Vary: "Cookie",
    },
  });
}

export const Route = createFileRoute("/api/media/object")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204 }),
      GET: async ({ request }) => handleMediaObjectRequest(request, "GET"),
      HEAD: async ({ request }) => handleMediaObjectRequest(request, "HEAD"),
    },
  },
});
