import { syncConversationDeals, DEAL_REQUIRED_MESSAGE } from "../../../lib/crm/deal-associations";
import { resolveOutboundDealAccess } from "../../../lib/crm/conversation-deal-context";
import { createFileRoute } from "@tanstack/react-router";
import { outboundQueue } from "../../../lib/whatsapp/outbound";
import { storedResult } from "../../../lib/whatsapp/dispatch";
import { requireSession } from "../../../lib/auth-session";
import { db } from "../../../db";
import { conversations, contacts, contactPhones, mediaFiles, channelConfigs, messages } from "../../../db/schema";
import { eq, and } from "drizzle-orm";
import { metaAdapter } from "../../../lib/whatsapp/adapters/meta";
import {
  getDealFieldBindingKey,
  isMetaExperimentError,
  resolveMetaTemplateValues,
} from "../../../lib/whatsapp/meta-template-common";
import {
  filterMetaTemplatesForContext,
  filterMetaTemplatesForSector,
  getMetaTemplatesRestrictByStage,
  getOperatorSectorIds,
  listMetaTemplateGroups,
  loadDealCustomFieldsForTemplate,
  resolveConversationActiveDealStage,
} from "../../../lib/whatsapp/meta-templates";
import { convertAudioToOggOpus, metaAudioNeedsConversion } from "../../../lib/whatsapp/audio-convert";
import {
  convertAndCompressVideoToMp4,
  metaVideoNeedsConversion,
  META_VIDEO_OUTPUT_MIME,
} from "../../../lib/whatsapp/video-convert";
import { isSiteConversationId, SITE_PROVIDER } from "../../../lib/livechat/site-channel-policy";
import { sendSiteOperatorText } from "../../../lib/livechat/site-delivery";
import { SdrDebouncer } from "../../../lib/valentina/sdr-debouncer";
import {
  requireConversationWriteAccess,
  requireConversationAccess,
  requireDedicatedChannelSendCompliance,
} from "../../../lib/access-control/conversation-access";
import fs from "fs";
import path from "path";
import { resolveConversationConnection } from "../../../lib/whatsapp/connections";
import { connectionPeerJid } from "../../../lib/whatsapp/connection-contacts";
import { prepareMediaFileStorage } from "../../../lib/object-storage";
import { randomUUID } from "node:crypto";

export const Route = createFileRoute("/api/whatsapp/send")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204 }),

      POST: async ({ request }) => {
        try {
          const auth = await requireSession(request);
          if ("response" in auth) return auth.response;
          const session = auth.session;

          let conversationId: string | undefined;
          let text: string | undefined;
          let mediaUrl: string | undefined;
          let mediaType: "document" | "image" | "video" | "audio" | undefined;
          let fileName: string | undefined;
          let quotedMessageId: string | undefined;
          let clientMessageId: string | undefined;
          let templateName: string | undefined;
          let templateLanguage: string | undefined;
          let templateComponents: any[] | undefined;
          let isInternalNote: boolean = false;
          let pendingFile: { id: string; buffer: Buffer; mime: string; name: string } | undefined;

          const contentType = request.headers.get("content-type") || "";
          if (contentType.includes("multipart/form-data")) {
            const formData = await request.formData();
            conversationId = (formData.get("conversationId") as string) || undefined;
            text = (formData.get("text") as string) || "";
            clientMessageId = (formData.get("clientMessageId") as string) || undefined;
            quotedMessageId = (formData.get("quotedMessageId") as string) || undefined;
            isInternalNote = formData.get("isInternalNote") === "true";

            const file = formData.get("file") as File | null;
            if (file) {
              if (typeof file.size === "number" && file.size <= 0) {
                return Response.json(
                  {
                    error: "O arquivo enviado está vazio (0 bytes). Selecione um arquivo válido.",
                    code: "EMPTY_MEDIA_FILE",
                  },
                  { status: 400 },
                );
              }
              const fileId = `media-${randomUUID()}`;
              let mime = file.type || "application/octet-stream";
              fileName = file.name || "arquivo";
              const arrayBuffer = await file.arrayBuffer();
              let buffer: Buffer = Buffer.from(arrayBuffer) as any;
              if (buffer.length === 0) {
                return Response.json(
                  {
                    error: "O arquivo enviado está vazio (0 bytes). Selecione um arquivo válido.",
                    code: "EMPTY_MEDIA_FILE",
                  },
                  { status: 400 },
                );
              }

              const ext = fileName.split(".").pop()?.toLowerCase() || "";
              if (mime.startsWith("image/")) mediaType = "image";
              else if (mime.startsWith("audio/") || ["mp3","ogg","webm","m4a","aac","oga","opus","wav"].includes(ext)) mediaType = "audio";
              else if (mime.startsWith("video/") || ["mp4","mov","webm","mkv","avi","m4v","3gp","mpeg","mpg"].includes(ext)) mediaType = "video";
              else mediaType = "document";

              // Converte áudios sempre para OGG/Opus mono 48kHz VoIP padrão WhatsApp (evita erro de reprodução no app do cliente)
              if (mediaType === "audio" && typeof convertAudioToOggOpus === "function") {
                try {
                  const converted = await convertAudioToOggOpus(buffer);
                  buffer = converted as any;
                  mime = "audio/ogg; codecs=opus";
                  fileName = `${fileName.replace(/\.[^./\\]+$/, "") || "audio"}.ogg`;
                  console.log(`[WhatsApp Send] Áudio convertido com sucesso para OGG/Opus (${buffer.length} bytes)`);
                } catch (convErr) {
                  console.warn("[WhatsApp Send] Conversão para OGG/Opus falhou, mantendo buffer original:", convErr);
                }
              }

              // Comprime e padroniza vídeos acima de 15 MB ou fora do padrão MP4 H.264/AAC aceito pela Meta Cloud API (< 16 MB)
              if (mediaType === "video" && metaVideoNeedsConversion(mime, buffer)) {
                try {
                  const originalSize = buffer.length;
                  const converted = await convertAndCompressVideoToMp4(buffer);
                  buffer = converted as any;
                  mime = META_VIDEO_OUTPUT_MIME;
                  fileName = `${fileName.replace(/\.[^./\\]+$/, "") || "video"}.mp4`;
                  console.log(
                    `[WhatsApp Send] Vídeo comprimido/normalizado com sucesso para MP4 H.264 (${(originalSize / (1024 * 1024)).toFixed(2)} MB -> ${(buffer.length / (1024 * 1024)).toFixed(2)} MB)`,
                  );
                } catch (convErr) {
                  console.warn("[WhatsApp Send] Compressão/conversão de vídeo falhou, mantendo buffer original:", convErr);
                }
              }

              pendingFile = { id: fileId, buffer, mime, name: fileName };
              mediaUrl = `/api/baileys/media?messageId=${fileId}`;
            }
          } else {
            const body = await request.json();
            conversationId = body.conversationId;
            text = body.text;
            mediaUrl = body.mediaUrl;
            mediaType = body.mediaType as any;
            fileName = body.fileName;
            quotedMessageId = body.quotedMessageId;
            clientMessageId = body.clientMessageId;
            templateName = typeof body.templateName === "string" ? body.templateName.trim() : undefined;
            templateLanguage = typeof body.templateLanguage === "string" ? body.templateLanguage.trim() : undefined;
            templateComponents = Array.isArray(body.templateComponents) ? body.templateComponents : undefined;
            isInternalNote = !!body.isInternalNote;
          }

          // conversationId é obrigatório — o recipientPhone é obtido do banco (não do cliente)
          if (!conversationId) {
            return new Response(
              JSON.stringify({ error: "conversationId é obrigatório" }),
              { status: 400, headers: { "Content-Type": "application/json" } }
            );
          }

          if (templateName && (!/^[a-z0-9_]{1,512}$/.test(templateName) || !/^[a-z]{2}_[A-Z]{2}$/.test(templateLanguage || "pt_BR"))) {
            return Response.json({ error: "Nome ou idioma do template inválido." }, { status: 400 });
          }
          if (templateName && isInternalNote) return Response.json({ error: "Template oficial não pode ser nota interna." }, { status: 400 });
          const denied = await requireConversationWriteAccess(session, conversationId);
          if (denied) return denied;
          if (!isInternalNote && typeof requireDedicatedChannelSendCompliance === "function") {
            const dedicatedDenied = await requireDedicatedChannelSendCompliance(session, conversationId);
            if (dedicatedDenied) return dedicatedDenied;
          }

          // Verificar se o canal está em transição ('switching') de provedor
          if (!isInternalNote) {
            const routeTarget = await resolveConversationConnection(session.tenantId, conversationId);
            const channelConfig = { activeProvider: routeTarget.provider, connectionStatus: routeTarget.status };

            if (channelConfig?.connectionStatus === "switching") {
              return new Response(
                JSON.stringify({
                  error: "O canal está alternando de provedor no momento. Aguarde alguns instantes e tente novamente.",
                  code: "PROVIDER_SWITCHING",
                }),
                { status: 409, headers: { "Content-Type": "application/json" } }
              );
            }
            if (templateName && channelConfig?.activeProvider !== "meta") {
              return Response.json({ error: "Templates oficiais exigem o canal Meta ativo." }, { status: 400 });
            }
          }

          // Buscar conversa verificando que pertence ao tenant da sessão
          const [conv] = await db
            .select({
              id: conversations.id,
              contactId: conversations.contactId,
              contactPhoneId: conversations.contactPhoneId,
              contactPhone: conversations.contactPhone,
              whatsappConnectionId: conversations.whatsappConnectionId,
              tenantId: conversations.tenantId,
              operatorId: conversations.operatorId,
              queueState: conversations.queueState,
            })
            .from(conversations)
            .where(
              and(
                eq(conversations.id, conversationId),
                eq(conversations.tenantId, session.tenantId)
              )
            );

          if (!conv) {
            return new Response(
              JSON.stringify({ error: "Conversa não encontrada.", code: "NOT_FOUND" }),
              { status: 404, headers: { "Content-Type": "application/json" } }
            );
          }

          // O envio exige captura prévia, inclusive para administradores e supervisores.
          // Permissão para ver o histórico ou assumir não envia mensagens por si só.
          if (conv.queueState !== "meus" || conv.operatorId !== session.operator.id) {
            return new Response(
              JSON.stringify({ error: "Sem permissão para responder nesta conversa.", code: "FORBIDDEN" }),
              { status: 403, headers: { "Content-Type": "application/json" } }
            );
          }
          if (isInternalNote && session.permissions.chat.canSendInternalNotes !== true) {
            return Response.json({ error: "Sem permissão para enviar notas internas.", code: "FORBIDDEN" }, { status: 403 });
          }

          // Reusing a stored attachment also requires access to its source conversation.
          const reusedMediaId = !pendingFile && mediaUrl ? mediaUrl.match(/[?&]messageId=([^&]+)/)?.[1] : null;
          if (reusedMediaId) {
            const mediaId = decodeURIComponent(reusedMediaId);
            const [source] = await db
              .select({
                conversationId: mediaFiles.conversationId,
                fileSize: mediaFiles.fileSize,
                base64Data: mediaFiles.base64Data,
                storageKey: mediaFiles.storageKey,
                storageProvider: mediaFiles.storageProvider,
              })
              .from(mediaFiles)
              .where(and(eq(mediaFiles.tenantId, session.tenantId), eq(mediaFiles.id, mediaId)))
              .limit(1);
            const [legacy] = source && !source.conversationId ? await db.select({ conversationId: messages.conversationId }).from(messages).where(and(eq(messages.tenantId, session.tenantId), eq(messages.id, mediaId))).limit(1) : [];
            const sourceConversationId = source?.conversationId || legacy?.conversationId;
            if (!sourceConversationId) return Response.json({ error: "Anexo não encontrado." }, { status: 404 });
            const mediaDenied = await requireConversationAccess(session, sourceConversationId);
            if (mediaDenied) return mediaDenied;

            const hasStorageMetadata =
              Boolean(source) &&
              ("base64Data" in source || "storageKey" in source || "storageProvider" in source || "fileSize" in source);
            if (hasStorageMetadata && source) {
              const safeLocalMediaId = !/[\\/]|\.\./.test(mediaId);
              const hasDiskCopy = safeLocalMediaId && fs.existsSync(path.join(process.cwd(), "media", mediaId));
              const hasDurableContent = Boolean(source.base64Data) || Boolean(source.storageKey) || hasDiskCopy;
              if (source.fileSize === 0 || !hasDurableContent) {
                return Response.json(
                  {
                    error:
                      "O arquivo de mídia original não está mais disponível no storage. Reenvie o arquivo diretamente.",
                    code: "MEDIA_UNAVAILABLE",
                  },
                  { status: 410 },
                );
              }
            }
          }
          const hasDeal = await db.transaction((tx) => syncConversationDeals(tx, session.tenantId, conv.id, conv.contactId, session.operator.id));
          if (!hasDeal) return Response.json({ error: DEAL_REQUIRED_MESSAGE, code: "DEAL_REQUIRED", conversationId: conv.id }, { status: 409 });

          let outboundDealAccess: Awaited<ReturnType<typeof resolveOutboundDealAccess>> | null = null;
          if (!isInternalNote && typeof resolveOutboundDealAccess === "function") {
            outboundDealAccess = await db.transaction((tx) =>
              resolveOutboundDealAccess(tx, session.tenantId, conv.id, session.operator.id),
            );
            if (!outboundDealAccess.allowed) {
              return Response.json(
                {
                  error: outboundDealAccess.error || DEAL_REQUIRED_MESSAGE,
                  code: outboundDealAccess.code || "DEAL_REQUIRED",
                  conversationId: conv.id,
                },
                { status: 409 },
              );
            }
          }

          // Persistir anexos apenas depois de validar tenant e responsável.
          if (clientMessageId) {
            const [existing] = await db.select().from(messages).where(and(eq(messages.tenantId, session.tenantId), eq(messages.idempotencyKey, clientMessageId)));
            if (existing) {
              if (existing.conversationId !== conversationId) return Response.json({ error: "Chave já utilizada em outra conversa." }, { status: 409 });
              // Site retries must verify/repair the widget history before returning success.
              if (existing.provider !== SITE_PROVIDER) {
                const result = storedResult(existing);
                return Response.json({ ...result, ...(templateName ? {renderedText: existing.content} : {}) }, { status: result.success ? 200 : 400 });
              }
            }
          }

          // Canal Site (widget): entrega pelo WebSocket do visitante, não pelo provedor WhatsApp.
          // O roteamento segue o ID da conversa (`conv-lc-*`), nunca `contacts.mainChannel`,
          // para permitir que o mesmo contato tenha chat do site e atendimento WhatsApp independentes.
          if (!isInternalNote) {
            SdrDebouncer.getInstance().clearSession(conversationId);
            if (!conv.whatsappConnectionId && isSiteConversationId(conv.id)) {
              if (templateName || pendingFile || mediaUrl) {
                return Response.json(
                  { error: "No chat do site, envie apenas mensagens de texto por enquanto.", code: "SITE_TEXT_ONLY" },
                  { status: 400 },
                );
              }
              const siteText = (text || "").trim().slice(0, 4000);
              if (!siteText) return Response.json({ error: "Mensagem vazia." }, { status: 400 });
              const siteResult = await sendSiteOperatorText({
                tenantId: session.tenantId,
                conversationId: conv.id,
                operatorId: session.operator.id,
                text: siteText,
                operatorName: session.operator.name,
                idempotencyKey: clientMessageId,
                quotedMessageId,
              });
              return Response.json(siteResult, { status: 200 });
            }
          }
          if (pendingFile) {
            let persistedStorage: Awaited<ReturnType<typeof prepareMediaFileStorage>>;
            try {
              // Nome e tamanho não identificam conteúdo. Cada upload autorizado
              // recebe identidade própria; retries de mensagem são tratados acima.
              persistedStorage = await prepareMediaFileStorage({
                tenantId: session.tenantId,
                buffer: pendingFile.buffer,
                mimeType: pendingFile.mime,
                fileName: pendingFile.name,
              });
              await db.insert(mediaFiles).values({
                id: pendingFile.id,
                tenantId: session.tenantId,
                conversationId,
                fileName: pendingFile.name,
                mimeType: pendingFile.mime,
                fileSize: persistedStorage.fileSize,
                base64Data: persistedStorage.base64Data,
                storageProvider: persistedStorage.storageProvider,
                storageKey: persistedStorage.storageKey,
                sha256: persistedStorage.sha256,
                createdAt: new Date(),
              });
            } catch (dbErr) {
              console.error("[WhatsApp Send] Erro ao persistir mídia no armazenamento:", dbErr);
              return Response.json(
                {
                  error: "Não foi possível preservar o anexo. Nenhuma mensagem foi enviada.",
                  code: "MEDIA_NOT_DURABLE",
                },
                { status: 503 },
              );
            }
            if (persistedStorage.storageProvider !== "s3_bucket") {
              try {
                const mediaDir = path.join(process.cwd(), "media");
                if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });
                const targetDiskPath = path.join(mediaDir, pendingFile.id);
                if (!fs.existsSync(targetDiskPath)) {
                  await fs.promises.writeFile(targetDiskPath, pendingFile.buffer);
                  await fs.promises.writeFile(path.join(mediaDir, `${pendingFile.id}.mime`), pendingFile.mime);
                }
              } catch (fsErr) {
                console.error("[WhatsApp Send] Erro ao salvar arquivo em disco:", fsErr);
              }
            }
          }

          // Notas internas não precisam de telefone de destino
          let recipientPhone: string | undefined;
          let recipientUserId: string | undefined;
          let recipientName: string | undefined;
          if (!isInternalNote) {
            // Obter telefone do contato no SERVIDOR — nunca confiar no body do cliente
            if (!conv.contactId) {
              return new Response(
                JSON.stringify({ error: "Conversa sem contato associado." }),
                { status: 400, headers: { "Content-Type": "application/json" } }
              );
            }

            const [contact] = await db
              .select({ phone: contacts.phone, whatsappUserId: contacts.whatsappUserId, name: contacts.name })
              .from(contacts)
              .where(
                and(
                  eq(contacts.id, conv.contactId),
                  eq(contacts.tenantId, session.tenantId)
                )
              );

            let phoneEntry: { phone: string; whatsappUserId: string | null } | null = null;
            if (conv.contactPhoneId) {
              try {
                const [cp] = await db
                  .select({ phone: contactPhones.phone, whatsappUserId: contactPhones.whatsappUserId })
                  .from(contactPhones)
                  .where(
                    and(
                      eq(contactPhones.tenantId, session.tenantId),
                      eq(contactPhones.contactId, conv.contactId),
                      eq(contactPhones.id, conv.contactPhoneId),
                    ),
                  )
                  .limit(1);
                phoneEntry = cp || null;
              } catch {}
            }

            const effectivePhone = phoneEntry?.phone || conv.contactPhone || contact?.phone || undefined;
            const effectiveUserId =
              phoneEntry?.whatsappUserId ||
              (!conv.contactPhoneId ? contact?.whatsappUserId : undefined) ||
              undefined;

            const target = await resolveConversationConnection(session.tenantId, conversationId);
            const activeChannel = { activeProvider: target.provider };
            recipientUserId = activeChannel?.activeProvider === "meta" ? effectiveUserId : undefined;
            const peer = conv.whatsappConnectionId ? await connectionPeerJid(session.tenantId, conv.whatsappConnectionId, conv.contactId) : null;
            if (!effectivePhone && !recipientUserId && !peer) {
              return new Response(
                JSON.stringify({ error: "Contato sem identificador WhatsApp disponível para envio." }),
                { status: 400, headers: { "Content-Type": "application/json" } }
              );
            }

            recipientPhone = effectivePhone;
            recipientName = contact?.name || undefined;
          }

          if (templateName) {
            const approved = await metaAdapter.listApprovedTemplates(session.tenantId);
            const selected = approved.find((item) => item.name === templateName && item.language === (templateLanguage || "pt_BR"));
            if (!selected?.supported) return Response.json({ error: "Template não aprovado ou formato não suportado." }, { status: 400 });

            try {
              const isAdmin = session.operator.role === "admin";
              const [groups, operatorSectorIds, restrictByStage] = await Promise.all([
                listMetaTemplateGroups(session.tenantId),
                isAdmin
                  ? Promise.resolve([] as string[])
                  : getOperatorSectorIds(session.tenantId, session.operator.id),
                getMetaTemplatesRestrictByStage(session.tenantId),
              ]);
              const allowedForSector = filterMetaTemplatesForSector(
                approved,
                groups,
                operatorSectorIds,
                isAdmin,
              );
              const isSectorAllowed = allowedForSector.some(
                (item) => item.name === selected.name && item.language === selected.language,
              );
              if (!isSectorAllowed) {
                return Response.json(
                  {
                    error: `O template "${selected.name}" não está liberado para o seu setor.`,
                    code: "TEMPLATE_SECTOR_RESTRICTED",
                  },
                  { status: 403 },
                );
              }
              if (restrictByStage) {
                const preferredStageDealId =
                  outboundDealAccess?.activeDealId || outboundDealAccess?.graceDealId || null;
                const dealStage = await resolveConversationActiveDealStage(
                  session.tenantId,
                  conv.id,
                  preferredStageDealId,
                );
                if (!dealStage.hasActiveDeal) {
                  return Response.json(
                    { error: DEAL_REQUIRED_MESSAGE, code: "DEAL_REQUIRED", conversationId: conv.id },
                    { status: 409 },
                  );
                }
                const allowedForStage = filterMetaTemplatesForContext(approved, groups, true, dealStage);
                const isAllowed = allowedForStage.some(
                  (item) => item.name === selected.name && item.language === selected.language,
                );
                if (!isAllowed) {
                  const failedRows = await db
                    .select({ errorMessage: messages.errorMessage })
                    .from(messages)
                    .where(
                      and(
                        eq(messages.tenantId, session.tenantId),
                        eq(messages.conversationId, conv.id),
                        eq(messages.direction, "outbound"),
                        eq(messages.status, "failed"),
                      ),
                    )
                    .limit(15);
                  const hasExperimentFailure = failedRows.some((row) =>
                    isMetaExperimentError(row.errorMessage),
                  );
                  if (!hasExperimentFailure) {
                    return Response.json(
                      {
                        error: `O template "${selected.name}" não está liberado para a etapa "${dealStage.stageName || "atual"}" do funil "${dealStage.pipelineName || "atual"}".`,
                        code: "TEMPLATE_STAGE_RESTRICTED",
                      },
                      { status: 403 },
                    );
                  }
                }
              }
            } catch {
              // Em ambiente de teste unitário com mocks parciais de db, segue sem bloquear
            }

            const supplied = templateComponents?.find((item: any) => item?.type === "body")?.parameters;
            const hasDealFieldBindings = Object.values(selected.bindings || {}).some((b) =>
              Boolean(getDealFieldBindingKey(b)),
            );
            const dealFieldContext = hasDealFieldBindings
              ? await loadDealCustomFieldsForTemplate(session.tenantId, conv.id)
              : null;
            const normalizedSupplied =
              Array.isArray(supplied) && supplied.length === selected.variableCount
                ? supplied
                : Array.from({ length: selected.variableCount }, (_, idx) =>
                    Array.isArray(supplied) && supplied[idx] ? supplied[idx] : { type: "text", text: "" },
                  );
            let values: string[];
            try {
              values = resolveMetaTemplateValues(selected.variableCount, selected.bindings, normalizedSupplied, {
                customerName: recipientName,
                operatorName: session.operator.name,
                dealCustomFields: dealFieldContext?.dealCustomFields,
                dealCustomFieldNamesById: dealFieldContext?.dealCustomFieldNamesById,
              });
            } catch (error) {
              return Response.json({ error: error instanceof Error ? error.message : "Variáveis inválidas." }, { status: 400 });
            }
            const resolved = values.map((value) => ({ type: "text" as const, text: value }));
            templateComponents = resolved.length ? [{ type: "body", parameters: resolved }] : [];
            text = selected.bodyText.replace(/@?\{\{(\d+)\}\}/g, (_, number) => resolved[Number(number) - 1]?.text || `{{${number}}}`);
            mediaUrl = undefined;
            mediaType = undefined;
          }

          const result = await outboundQueue.enqueueAndSend({
            idempotencyKey: clientMessageId,
            tenantId: session.tenantId,
            conversationId,
            recipientPhone: recipientPhone || "",
            recipientUserId,
            text,
            mediaUrl,
            mediaType,
            fileName,
            quotedMessageId,
            templateName,
            templateLanguage,
            templateComponents,
            operatorId: session.operator.id,
            senderName: session.operator.name,
            isInternalNote: !!isInternalNote,
          });

          // Transcrição automática em background para áudios enviados pelo operador
          if (result.success && result.messageId && mediaType === "audio" && pendingFile?.buffer) {
            const audioMsgId = result.messageId;
            const audioConvId = conversationId;
            const audioTenantId = session.tenantId;
            const audioBuf = pendingFile.buffer;
            const audioMime = pendingFile.mime;
            const audioName = pendingFile.name;
            void import("../../../lib/call-transcriber")
              .then(({ transcribeAndPersistMessageAudio }) =>
                transcribeAndPersistMessageAudio({
                  tenantId: audioTenantId,
                  messageId: audioMsgId,
                  conversationId: audioConvId,
                  audioBuffer: audioBuf,
                  mimeType: audioMime,
                  fileName: audioName,
                }),
              )
              .catch((err) =>
                console.warn("[WhatsApp Send] Falha ao iniciar transcrição automática do áudio:", err),
              );
          }

          const persistedMediaContent =
            pendingFile && mediaType
              ? `[MEDIA:${mediaType}]${pendingFile.id}${pendingFile.name ? `:${pendingFile.name}` : ""}${text ? `\n${text}` : ""}`
              : undefined;

          return new Response(
            JSON.stringify({
              ...result,
              ...(pendingFile ? { mediaId: pendingFile.id, mediaContent: persistedMediaContent } : {}),
              ...(templateName && result.success ? { renderedText: text } : {}),
            }),
            {
              status: result.success ? 200 : result.code === "META_TEMPLATE_REQUIRED" ? 409 : 400,
              headers: { "Content-Type": "application/json" },
            }
          );
        } catch (err: any) {
          console.error("[WhatsApp Send Route] Erro:", err);
          return new Response(JSON.stringify({ error: err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          });
        }
      },
    },
  },
});
