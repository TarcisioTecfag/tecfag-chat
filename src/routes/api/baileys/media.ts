import { createFileRoute } from "@tanstack/react-router";
import fs from "fs";
import path from "path";
import { db } from "../../../db";
import { mediaFiles, messages } from "../../../db/schema";
import { eq, and } from "drizzle-orm";
import { requireSession } from "../../../lib/auth-session";
import { requireConversationAccess } from "../../../lib/access-control/conversation-access";
import {
  buildContentDispositionAttachment,
  createMediaPresignedUrl,
  isMediaObjectStorageConfigured,
  shouldServeMediaFromObjectStorage,
} from "../../../lib/object-storage";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

async function handleMediaRequest(request: Request, isHead: boolean): Promise<Response> {
  const auth = await requireSession(request);
  if ("response" in auth) return auth.response;
  const { session } = auth;
  const tenantId = session.tenantId;

  const url = new URL(request.url);
  const messageId = url.searchParams.get("messageId");

  if (!messageId) {
    return new Response(JSON.stringify({ error: "messageId é obrigatório" }), {
      status: 400,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  // Consultar registro validando que pertence ao tenant autenticado
  const mediaRecord = await db.query.mediaFiles.findFirst({
    where: (table, { eq: dEq, and: dAnd }) =>
      dAnd(dEq(table.id, messageId), dEq(table.tenantId, tenantId)),
  });

  if (!mediaRecord) {
    return new Response(JSON.stringify({ error: "Mídia não encontrada" }), {
      status: 404,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
  }

  // Older inbound media used the message ID but did not populate conversationId.
  const legacyMessage = !mediaRecord.conversationId
    ? await db.query.messages.findFirst({
        columns: { conversationId: true },
        where: and(eq(messages.id, mediaRecord.id), eq(messages.tenantId, tenantId)),
      })
    : null;
  const conversationId = mediaRecord.conversationId ?? legacyMessage?.conversationId;
  if (!conversationId) {
    return Response.json({ error: "Mídia sem vínculo de atendimento autorizado." }, { status: 404 });
  }
  const denied = await requireConversationAccess(session, conversationId, { includeReadOnlyLookup: true });
  if (denied) return denied;

  const downloadParam = url.searchParams.get("download");
  const isDownload = downloadParam === "1" || downloadParam === "true";
  const requestedFileName = url.searchParams.get("fileName")?.trim() || mediaRecord.fileName || messageId;
  const contentDisposition = isDownload
    ? buildContentDispositionAttachment(requestedFileName)
    : null;

  // Arquitetura híbrida: mídias no Object Storage (Bucket privado) são entregues
  // via redirect 302 para URL pré-assinada de curta duração (zero egress no app).
  if (shouldServeMediaFromObjectStorage(mediaRecord) && mediaRecord.storageKey) {
    if (isMediaObjectStorageConfigured()) {
      const presignedUrl = createMediaPresignedUrl({
        storageKey: mediaRecord.storageKey,
        method: isHead ? "HEAD" : "GET",
        expiresInSeconds: 900,
        contentType: mediaRecord.mimeType || "application/octet-stream",
        contentDisposition,
      });

      return new Response(null, {
        status: 302,
        headers: {
          ...CORS_HEADERS,
          Location: presignedUrl,
          "Cache-Control": "private, no-store",
        },
      });
    }

    if (!mediaRecord.base64Data) {
      return new Response(
        JSON.stringify({ error: "Armazenamento de mídia indisponível no momento." }),
        {
          status: 503,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        },
      );
    }
  }

  const mediaDir = path.join(process.cwd(), "media");
  const filePath = path.join(mediaDir, messageId);
  const mimePath = path.join(mediaDir, `${messageId}.mime`);

  let buffer: Buffer;
  let contentType = mediaRecord.mimeType || "application/octet-stream";

  if (fs.existsSync(filePath)) {
    try {
      buffer = fs.readFileSync(filePath);
      if (fs.existsSync(mimePath)) {
        contentType = fs.readFileSync(mimePath, "utf-8").trim();
      }
    } catch (e: any) {
      console.error(`Erro ao ler mídia do disco:`, e);
      if (mediaRecord.base64Data) {
        buffer = Buffer.from(mediaRecord.base64Data, "base64");
      } else {
        return new Response(JSON.stringify({ error: "Erro ao ler arquivo" }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }
    }
  } else {
    try {
      if (!mediaRecord.base64Data) {
        return new Response(JSON.stringify({ error: "Conteúdo da mídia indisponível" }), {
          status: 404,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }

      buffer = Buffer.from(mediaRecord.base64Data, "base64");

      // Recriar o arquivo em disco localmente para servir como cache
      try {
        if (!fs.existsSync(mediaDir)) {
          fs.mkdirSync(mediaDir, { recursive: true });
        }
        fs.writeFileSync(filePath, buffer);
        fs.writeFileSync(mimePath, contentType);
      } catch (cacheErr) {
        console.error(`Erro ao gravar cache da mídia ${messageId}:`, cacheErr);
      }
    } catch (dbErr: any) {
      console.error(`Erro ao processar mídia no banco ${messageId}:`, dbErr);
      return new Response(JSON.stringify({ error: "Erro ao carregar mídia" }), {
        status: 500,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }
  }

  const totalSize = buffer.length;
  const dispositionHeaders: Record<string, string> = contentDisposition
    ? { "Content-Disposition": contentDisposition }
    : {};

  if (isHead) {
    return new Response(null, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        ...dispositionHeaders,
        "Content-Type": contentType,
        "Content-Length": String(totalSize),
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
      },
    });
  }

  const rangeHeader = request.headers.get("range");

  if (rangeHeader && rangeHeader.startsWith("bytes=")) {
    const parts = rangeHeader.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;

    if (!isNaN(start) && start < totalSize) {
      const safeEnd = Math.min(end, totalSize - 1);
      const chunkSize = safeEnd - start + 1;
      const slice = buffer.subarray(start, safeEnd + 1);

      return new Response(new Uint8Array(slice), {
        status: 206,
        headers: {
          ...CORS_HEADERS,
          ...dispositionHeaders,
          "Content-Type": contentType,
          "Content-Range": `bytes ${start}-${safeEnd}/${totalSize}`,
          "Accept-Ranges": "bytes",
          "Content-Length": String(chunkSize),
          "Cache-Control": "private, no-store",
        },
      });
    }
  }

  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      ...dispositionHeaders,
      "Content-Type": contentType,
      "Content-Length": String(totalSize),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
    },
  });
}

export const Route = createFileRoute("/api/baileys/media")({
  server: {
    handlers: {
      OPTIONS: async () => {
        return new Response(null, {
          status: 204,
          headers: CORS_HEADERS,
        });
      },
      HEAD: async ({ request }) => handleMediaRequest(request, true),
      GET: async ({ request }) => handleMediaRequest(request, false),
    },
  },
});
