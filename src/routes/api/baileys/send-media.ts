import { resolveConversationConnection } from "../../../lib/whatsapp/connections";
import { createFileRoute } from "@tanstack/react-router";
import { SessionManager, resolveRealJid } from "../../../lib/baileys/session-manager";
import { db } from "../../../db";
import { messages, conversations, contacts, mediaFiles, channelConfigs } from "../../../db/schema";
import { eq, and } from "drizzle-orm";

import { requireSession } from "../../../lib/auth-session";
import { convertAudioToOggOpus, metaAudioNeedsConversion } from "../../../lib/whatsapp/audio-convert";
import { requireConversationWriteAccess } from "../../../lib/access-control/conversation-access";
import { prepareMediaFileStorage } from "../../../lib/object-storage";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export const Route = createFileRoute("/api/baileys/send-media")({
  server: {
    handlers: {
      OPTIONS: async () =>
        new Response(null, { status: 204, headers: corsHeaders }),

      POST: async ({ request }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const session = auth.session;

          const formData = await request.formData();
          const tenantId = session.tenantId; // Sempre derivado da sessão autenticada
          const conversationId = formData.get("conversationId") as string;
          const senderName = session.operator.name;
          const file = formData.get("file") as File | null;

          if (!file || !conversationId) {
            return new Response(
              JSON.stringify({ error: "file e conversationId são obrigatórios" }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }
          const denied = await requireConversationWriteAccess(session, conversationId);
          if (denied) return denied;
          const selectedConnection = await resolveConversationConnection(session.tenantId, conversationId);
          if (selectedConnection.connectionId) return Response.json({ error: "Use o envio universal para este número.", code: "USE_UNIVERSAL_SEND" }, { status: 409 });

          const [config] = await db.select({ activeProvider: channelConfigs.activeProvider, connectionStatus: channelConfigs.connectionStatus })
            .from(channelConfigs).where(eq(channelConfigs.tenantId, tenantId));
          if (config?.activeProvider !== "baileys" || config.connectionStatus === "switching") {
            return Response.json({ error: "Canal Baileys não está ativo." }, { status: 409 });
          }
          const [conv] = await db.select({ contactId: conversations.contactId, operatorId: conversations.operatorId, queueState: conversations.queueState })
            .from(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)));
          if (!conv) return Response.json({ error: "Conversa não encontrada." }, { status: 404 });
          if (conv.queueState !== "meus" || conv.operatorId !== session.operator.id) {
            return Response.json({ error: "Sem permissão para responder nesta conversa." }, { status: 403 });
          }
          if (!conv.contactId) return Response.json({ error: "Conversa sem contato." }, { status: 400 });
          const [contact] = await db.select({ phone: contacts.phone, whatsappJid: contacts.whatsappJid })
            .from(contacts).where(and(eq(contacts.id, conv.contactId), eq(contacts.tenantId, tenantId)));
          if (!contact?.phone) return Response.json({ error: "Contato sem telefone." }, { status: 400 });

          const sessionManager = SessionManager.getInstance();
          const sock = sessionManager.getSession(tenantId);

          if (!sock || sessionManager.getStatus(tenantId) !== "connected") {
            return new Response(
              JSON.stringify({ error: "WhatsApp não conectado" }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          // Resolver o JID pelo conversationId → contato
          let jid: string;
          if (contact?.whatsappJid) {
            jid = contact.whatsappJid;
            console.log(`[Baileys SendMedia] Usando JID salvo do contato: ${jid}`);
          } else {
            // Resolve o JID real via onWhatsApp e salva no banco de dados para envios futuros
            const cleanPhone = contact.phone.replace(/\D/g, "");
            jid = await resolveRealJid(sock, cleanPhone);
            console.log(`[Baileys SendMedia] JID resolvido via WhatsApp: ${jid}`);

            if (jid) {
              try {
                await db.update(contacts)
                  .set({ whatsappJid: jid })
                  .where(and(eq(contacts.id, conv.contactId), eq(contacts.tenantId, tenantId)));
                console.log(`[Baileys SendMedia] JID ${jid} salvo no contato ${conv.contactId}`);
              } catch (err: any) {
                console.error(`[Baileys SendMedia] Erro ao salvar JID no contato:`, err.message);
              }
            }
          }

          const mime = file.type || "application/octet-stream";
          const fileName = file.name || "arquivo";
          const arrayBuffer = await file.arrayBuffer();
          const buffer = Buffer.from(arrayBuffer);

          // Determinar tipo de mensagem Baileys pelo MIME ou extensão do arquivo
          const ext = fileName.split(".").pop()?.toLowerCase() || "";
          const isAudio = mime.startsWith("audio/") || ["mp3","ogg","webm","m4a","aac","oga","opus","wav"].includes(ext);
          const isSticker = mime === "image/webp" || ext === "webp";
          const isImage = mime.startsWith("image/") && !isSticker;
          const isVideo = mime.startsWith("video/") && !isAudio;

          // Normalizar e converter áudio para OGG/Opus (obrigatório para reprodução no WhatsApp)
          let audioMime = mime;
          let audioBuffer: Buffer = buffer as any;
          if (isAudio) {
            if (metaAudioNeedsConversion(mime) || ext === "webm" || mime.includes("webm")) {
              try {
                audioBuffer = (await convertAudioToOggOpus(buffer as any)) as any;
                audioMime = "audio/ogg; codecs=opus";
                console.log(`[Baileys SendMedia] Áudio convertido com sucesso para OGG/Opus (${audioBuffer.length} bytes)`);
              } catch (convErr) {
                console.warn("[Baileys SendMedia] Conversão para OGG/Opus falhou, mantendo buffer original:", convErr);
                audioMime = "audio/ogg; codecs=opus";
              }
            } else if (ext === "ogg" || ext === "oga" || mime.includes("ogg")) {
              audioMime = "audio/ogg; codecs=opus";
            } else {
              audioMime = mime.startsWith("audio/") ? mime : "audio/mp4";
            }
          }

          // Determinar tipo de mensagem Baileys pelo MIME
          let sentMsg: any;
          if (isSticker) {
            sentMsg = await sock.sendMessage(jid, {
              sticker: buffer,
            });
          } else if (isImage) {
            sentMsg = await sock.sendMessage(jid, {
              image: buffer,
              mimetype: mime,
              caption: "",
            });
          } else if (isVideo) {
            sentMsg = await sock.sendMessage(jid, {
              video: buffer,
              mimetype: mime,
              caption: "",
            });
          } else if (isAudio) {
            sentMsg = await sock.sendMessage(jid, {
              audio: audioBuffer,
              mimetype: audioMime,
              ptt: true, // true = mensagem de voz, false = arquivo de áudio
            });
          } else {
            // Qualquer outro tipo: PDF, Excel, Word, etc.
            sentMsg = await sock.sendMessage(jid, {
              document: buffer,
              mimetype: mime,
              fileName,
            });
          }

          // Salvar no DB
          if (conversationId && sentMsg?.key.id) {
            let mediaType = "document";
            if (isSticker) mediaType = "sticker";
            else if (mime.startsWith("image/")) mediaType = "image";
            else if (mime.startsWith("video/")) mediaType = "video";
            else if (mime.startsWith("audio/")) mediaType = "audio";

            const dbContent = mediaType === "document"
              ? `[MEDIA:document]${sentMsg.key.id}:${fileName}`
              : `[MEDIA:${mediaType}]${sentMsg.key.id}`;

            const displayContent = isSticker
              ? "💟 Figurinha"
              : mime.startsWith("image/")
              ? "📷 Imagem"
              : mime.startsWith("video/")
              ? "🎥 Vídeo"
              : mime.startsWith("audio/")
              ? "🎵 Áudio"
              : `📄 ${fileName}`;

            await db.insert(messages).values({
              id: sentMsg.key.id,
              tenantId,
              conversationId,
              senderType: "agent",
              senderName: senderName || "Operador",
              content: dbContent,
              isInternalNote: false,
              sentAt: new Date(),
            }).onConflictDoNothing();

            await db.update(conversations)
              .set({
                lastMessageText: displayContent,
                lastMessageTime: new Date(),
                supervisorAttentionAt: null,
                supervisorAttentionOperatorId: null,
                supervisorAttentionMessage: null,
                supervisorAttentionBy: null,
                supervisorAttentionMessageId: null,
              })
              .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)));

            void import("../../../lib/commercial/tma")
              .then(({ recordCommercialFirstResponse }) =>
                recordCommercialFirstResponse(tenantId, conversationId, session.operator.id, sentMsg.key.id),
              )
              .catch(() => {});

            // Persistir a mídia permanentemente no Object Storage (ou fallback PostgreSQL Base64)
            let storageProvider: "s3_bucket" | "postgres_base64" = "postgres_base64";
            try {
              const storage = await prepareMediaFileStorage({
                tenantId,
                buffer,
                mimeType: mime,
                fileName: fileName || null,
              });
              storageProvider = storage.storageProvider;
              await db.insert(mediaFiles).values({
                id: sentMsg.key.id,
                tenantId,
                conversationId: conversationId || null,
                fileName: fileName || null,
                mimeType: mime,
                fileSize: storage.fileSize,
                base64Data: storage.base64Data,
                storageProvider: storage.storageProvider,
                storageKey: storage.storageKey,
                sha256: storage.sha256,
                createdAt: new Date(),
              }).onConflictDoNothing();
              console.log(`Mídia enviada ${sentMsg.key.id} persistida (${storage.storageProvider}) com sucesso!`);
            } catch (dbErr) {
              console.error(`Erro ao salvar mídia enviada ${sentMsg.key.id}:`, dbErr);
            }

            // Salvar no cache local em disco apenas quando não está no Object Storage
            if (storageProvider !== "s3_bucket") {
              try {
                const fs = await import("fs");
                const path = await import("path");
                const mediaDir = path.join(process.cwd(), "media");
                if (!fs.existsSync(mediaDir)) {
                  fs.mkdirSync(mediaDir, { recursive: true });
                }
                fs.writeFileSync(path.join(mediaDir, sentMsg.key.id), buffer);
                fs.writeFileSync(path.join(mediaDir, `${sentMsg.key.id}.mime`), mime);
              } catch (fsErr) {
                console.error("Erro ao salvar cache local de mídia enviada:", fsErr);
              }
            }
          }

          return new Response(
            JSON.stringify({ success: true, messageId: sentMsg?.key.id }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        } catch (e: any) {
          console.error("[send-media] Erro ao enviar mídia:", e);
          return new Response(
            JSON.stringify({ error: e.message }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
      },
    },
  },
});
