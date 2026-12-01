import crypto from "node:crypto";
import { and, asc, eq, gte, isNull, like, lt, lte, ne, or, sql, inArray } from "drizzle-orm";
import { db } from "../../db";
import { channelConfigs, conversations, mediaFiles, messages, pendingInbounds } from "../../db/schema";
import { isMediaObjectStorageConfigured, prepareMediaFileStorage } from "../object-storage";
import { storageMigrationWorker } from "../storage-migration-service";
import { runtimeSingleton } from "../runtime-singleton";
import { runRdMarketingRecovery } from "../rd-marketing/inbox";
import { dispatchStored } from "./dispatch";
import { inboundProcessor } from "./inbound";
import { metaAdapter } from "./adapters/meta";
import { applyMetaStatus } from "./meta-status";
import { describeNonMediaMetaMessage, isMetaMediaType } from "./meta-message-text";
import {
  buildMetaMediaDownloadFailureNotice,
  classifyMetaMediaDownloadError,
  MAX_META_MEDIA_RECOVERY_ATTEMPTS,
} from "./meta-media-error";
import type { WhatsAppProviderType } from "./types";

export interface RecoveryStats {
  stuckOutboundsChecked: number;
  recoveredOutbounds: number;
  exhaustedOutbounds: number;
  stuckInboundsChecked: number;
  recoveredInbounds: number;
  exhaustedInbounds: number;
}
export class WhatsAppRecoveryService {
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private isRunningCycle = false;
  private legacy20MbRecoveryDone = false;
  static getInstance() {
    return runtimeSingleton("WhatsAppRecoveryService", () => new WhatsAppRecoveryService());
  }
  async runRecoveryCycle(timeoutSeconds = 60): Promise<RecoveryStats> {
    const stats = {
      stuckOutboundsChecked: 0,
      recoveredOutbounds: 0,
      exhaustedOutbounds: 0,
      stuckInboundsChecked: 0,
      recoveredInbounds: 0,
      exhaustedInbounds: 0,
    };
    if (this.isRunningCycle) return stats;
    this.isRunningCycle = true;
    try {
      const companies = await db.select({ tenantId: channelConfigs.tenantId }).from(channelConfigs);
      const now = new Date();
      const threshold = new Date(now.getTime() - timeoutSeconds * 1000);
      for (const { tenantId } of companies) {
        const abandoned = await db
          .update(messages)
          .set({
            status: "unknown",
            leaseToken: null,
            leaseUntil: null,
            errorMessage: "Envio interrompido sem confirmação. Verifique antes de reenviar.",
            updatedAt: now,
          })
          .where(
            and(
              eq(messages.tenantId, tenantId),
              eq(messages.direction, "outbound"),
              or(isNull(messages.provider), ne(messages.provider, "livechat")),
              eq(messages.status, "sending"),
              lt(messages.updatedAt, threshold),
              or(isNull(messages.leaseUntil), lte(messages.leaseUntil, now)),
            ),
          )
          .returning({ id: messages.id });
        stats.stuckOutboundsChecked += abandoned.length;
        const queued = await db
          .select({ id: messages.id })
          .from(messages)
          .where(
            and(
              eq(messages.tenantId, tenantId),
              eq(messages.direction, "outbound"),
              or(isNull(messages.provider), ne(messages.provider, "livechat")),
              eq(messages.status, "pending"),
              or(isNull(messages.nextRetryAt), lte(messages.nextRetryAt, now)),
            ),
          )
          .orderBy(asc(messages.sentAt))
          .limit(20);
        for (const row of queued) {
          const result = await dispatchStored(tenantId, row.id);
          if (result?.status === "accepted") stats.recoveredOutbounds++;
          if (result?.status === "failed") stats.exhaustedOutbounds++;
        }
        const inputs = await db
          .select()
          .from(pendingInbounds)
          .where(
            and(
              eq(pendingInbounds.tenantId, tenantId),
              inArray(pendingInbounds.status, ["pending", "processing", "failed"]),
              lt(pendingInbounds.createdAt, threshold),
              or(isNull(pendingInbounds.nextRetryAt), lte(pendingInbounds.nextRetryAt, now)),
            ),
          )
          .orderBy(asc(pendingInbounds.createdAt))
          .limit(20);
        stats.stuckInboundsChecked += inputs.length;
        for (const event of inputs) {
          const identity = and(
            eq(pendingInbounds.tenantId, tenantId),
            eq(pendingInbounds.id, event.id),
          );
          try {
            const claimed = await db
              .update(pendingInbounds)
              .set({ nextRetryAt: new Date(Date.now() + 5 * 60_000) })
              .where(
                and(
                  identity,
                  or(isNull(pendingInbounds.nextRetryAt), lte(pendingInbounds.nextRetryAt, now)),
                ),
              )
              .returning({ id: pendingInbounds.id });
            if (!claimed.length) continue;
            const raw: any = event.payload || {};
            if (raw.kind === "meta_status") {
              if (await applyMetaStatus(tenantId, raw.statusObj, false)) {
                await db
                  .update(pendingInbounds)
                  .set({ status: "processed", processedAt: new Date() })
                  .where(identity);
                stats.recoveredInbounds++;
              }
              continue;
            }
            if (raw.kind === "baileys_message") {
              const { SessionManager } = await import("../baileys/session-manager");
              await SessionManager.forConnection(tenantId, event.whatsappConnectionId).recoverInbound(
                tenantId,
                raw.message,
                raw.historical,
              );
              stats.recoveredInbounds++;
              continue;
            }
            if (!raw.fromPhone && !raw.from && !raw.fromUserId && !raw.from_user_id) {
              await db
                .update(pendingInbounds)
                .set({
                  status: "error",
                  errorMessage: "Evento sem identidade; requer revisão do payload original.",
                })
                .where(identity);
              stats.exhaustedInbounds++;
              continue;
            }
            let media: any;
            if (event.provider === "meta" && isMetaMediaType(raw.type)) {
              const source = raw[raw.type];
              const [config] = await db
                .select({ phone: channelConfigs.metaPhoneNumberId })
                .from(channelConfigs)
                .where(eq(channelConfigs.tenantId, tenantId));
              if (!config?.phone || !source?.id) throw Error("Mídia indisponível");
              const downloaded = await metaAdapter.downloadInboundMedia(
                tenantId,
                config.phone,
                source.id,
              );
              media = {
                mediaType: raw.type,
                mimeType: downloaded.mimeType,
                fileName: source.filename,
                dataBuffer: downloaded.buffer,
              };
            }
            const result = await inboundProcessor.process({
              tenantId,
              provider: event.provider as WhatsAppProviderType,
              externalEventId: event.externalEventId || event.id,
              fromPhone: raw.fromPhone || raw.from || "",
              fromUserId: raw.fromUserId || raw.from_user_id,
              senderName: raw.senderName,
              whatsappUsername: raw.whatsappUsername,
              text:
                typeof raw.text === "string"
                  ? raw.text
                  : raw.text?.body || raw[raw.type]?.caption || describeNonMediaMetaMessage(raw) || "",
              media,
              quotedExternalId: raw.context?.id,
              rawPayload: raw,
              timestamp: raw.timestamp ? new Date(Number(raw.timestamp) * 1000) : event.createdAt,
            });
            if (result.success) stats.recoveredInbounds++;
          } catch (err: any) {
            const raw: any = event.payload || {};
            const isMetaMediaEvent = event.provider === "meta" && isMetaMediaType(raw.type);
            const classified = classifyMetaMediaDownloadError(err);
            const nextAttemptNumber = (event.attempts ?? 0) + 1;

            if (
              isMetaMediaEvent &&
              (classified.permanent || nextAttemptNumber >= MAX_META_MEDIA_RECOVERY_ATTEMPTS)
            ) {
              const source = raw[raw.type] || {};
              const noticeText = buildMetaMediaDownloadFailureNotice({
                mediaType: raw.type,
                category: classified.category,
                caption: source?.caption,
                fileName: source?.filename,
              });
              try {
                await inboundProcessor.process({
                  tenantId,
                  provider: "meta",
                  externalEventId: event.externalEventId || event.id,
                  fromPhone: raw.fromPhone || raw.from || "",
                  fromUserId: raw.fromUserId || raw.from_user_id,
                  senderName: raw.senderName,
                  whatsappUsername: raw.whatsappUsername,
                  text: noticeText,
                  quotedExternalId: raw.context?.id,
                  rawPayload: raw,
                  timestamp: raw.timestamp ? new Date(Number(raw.timestamp) * 1000) : event.createdAt,
                });
              } catch (noticeErr: any) {
                console.warn(
                  `[Recovery] Aviso ao entregar fallback textual de mídia Meta (${event.id}):`,
                  noticeErr?.message || noticeErr,
                );
              }
              await db
                .update(pendingInbounds)
                .set({
                  status: "error",
                  nextRetryAt: null,
                  attempts: sql`${pendingInbounds.attempts}+1`,
                  errorMessage: classified.safeReason,
                })
                .where(identity);
              stats.exhaustedInbounds++;
            } else {
              await db
                .update(pendingInbounds)
                .set({
                  nextRetryAt: new Date(
                    Date.now() + Math.min(60_000 * 2 ** Math.min(event.attempts, 5), 30 * 60_000),
                  ),
                  attempts: sql`${pendingInbounds.attempts}+1`,
                  errorMessage: isMetaMediaEvent
                    ? classified.safeReason
                    : "Dependência indisponível; nova tentativa programada.",
                })
                .where(identity);
            }
          }
        }
      }
    } finally {
      this.isRunningCycle = false;
    }
    return stats;
  }
  /**
   * Recupera uma única vez após boot (quando Object Storage está ativo) mídias Meta recentes
   * (últimos 7 dias) que haviam sido barradas pelo teto legado de 20 MB, baixando agora com
   * o limite de 100 MB direto para o Bucket e substituindo o aviso no chat pelo player real.
   */
  async recoverLegacy20MbMetaMedia(): Promise<{ checked: number; recovered: number; skipped: number }> {
    const summary = { checked: 0, recovered: 0, skipped: 0 };
    if (this.legacy20MbRecoveryDone || !isMediaObjectStorageConfigured()) return summary;
    this.legacy20MbRecoveryDone = true;

    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const configs = await db
      .select({
        tenantId: channelConfigs.tenantId,
        phoneNumberId: channelConfigs.metaPhoneNumberId,
      })
      .from(channelConfigs);

    for (const cfg of configs) {
      if (!cfg.phoneNumberId) continue;
      const tenantId = cfg.tenantId;
      const blockedEvents = await db
        .select()
        .from(pendingInbounds)
        .where(
          and(
            eq(pendingInbounds.tenantId, tenantId),
            eq(pendingInbounds.provider, "meta"),
            like(pendingInbounds.errorMessage, "%limite operacional de 20 MB%"),
            gte(pendingInbounds.createdAt, sevenDaysAgo),
          ),
        )
        .orderBy(asc(pendingInbounds.createdAt))
        .limit(25);

      for (const event of blockedEvents) {
        summary.checked++;
        const identity = and(
          eq(pendingInbounds.tenantId, tenantId),
          eq(pendingInbounds.id, event.id),
        );
        const raw: any = event.payload || {};
        const mediaType = typeof raw.type === "string" ? raw.type : "";
        const source = mediaType && isMetaMediaType(mediaType) ? raw[mediaType] : null;
        if (!source?.id || !event.externalEventId) {
          summary.skipped++;
          continue;
        }

        const [existingMsg] = await db
          .select({
            id: messages.id,
            conversationId: messages.conversationId,
            content: messages.content,
            sentAt: messages.sentAt,
          })
          .from(messages)
          .where(
            and(
              eq(messages.tenantId, tenantId),
              eq(messages.externalId, event.externalEventId),
            ),
          )
          .limit(1);

        if (!existingMsg || !String(existingMsg.content || "").includes("excedeu o limite de 20 MB")) {
          await db
            .update(pendingInbounds)
            .set({ errorMessage: "Mídia >20 MB já recuperada ou substituída" })
            .where(identity);
          summary.skipped++;
          continue;
        }

        try {
          const downloaded = await metaAdapter.downloadInboundMedia(
            tenantId,
            cfg.phoneNumberId,
            String(source.id),
          );
          const rawFileName =
            typeof source.filename === "string" && source.filename.trim()
              ? source.filename.trim()
              : `${mediaType}_${event.externalEventId.split(":").pop() || source.id}`;
          const storage = await prepareMediaFileStorage({
            tenantId,
            buffer: downloaded.buffer,
            mimeType: downloaded.mimeType,
            fileName: rawFileName,
          });
          const mediaFileId = `med_${crypto
            .createHash("sha256")
            .update(`${tenantId}:${event.externalEventId}`)
            .digest("hex")
            .slice(0, 32)}`;

          await db
            .insert(mediaFiles)
            .values({
              id: mediaFileId,
              tenantId,
              conversationId: existingMsg.conversationId,
              fileName: rawFileName,
              mimeType: downloaded.mimeType,
              fileSize: storage.fileSize,
              base64Data: storage.base64Data,
              storageProvider: storage.storageProvider,
              storageKey: storage.storageKey,
              sha256: storage.sha256,
              createdAt: existingMsg.sentAt || event.createdAt,
            })
            .onConflictDoNothing();

          const safeFileName = rawFileName.replace(/:/g, "_");
          const caption = typeof source.caption === "string" ? source.caption.trim() : "";
          const newContent = `[MEDIA:${mediaType}]${mediaFileId}${
            mediaType === "document" ? `:${safeFileName}` : ""
          }${caption ? `\n${caption}` : ""}`;

          await db
            .update(messages)
            .set({ content: newContent, updatedAt: new Date() })
            .where(and(eq(messages.tenantId, tenantId), eq(messages.id, existingMsg.id)));

          const previewByType: Record<string, string> = {
            video: "🎥 Vídeo",
            document: `📄 ${safeFileName}`,
            image: "📷 Imagem",
            audio: "🎤 Áudio",
            sticker: "🏷️ Figurinha",
          };
          const fallbackPreview = previewByType[mediaType] || "📎 Mídia";
          await db
            .update(conversations)
            .set({ lastMessageText: caption || fallbackPreview, updatedAt: new Date() })
            .where(
              and(
                eq(conversations.tenantId, tenantId),
                eq(conversations.id, existingMsg.conversationId),
                like(conversations.lastMessageText, "%excedeu o limite de 20 MB%"),
              ),
            );

          await db
            .update(pendingInbounds)
            .set({
              status: "processed",
              errorMessage: `Recuperado automaticamente para ${storage.storageProvider} (${(storage.fileSize / (1024 * 1024)).toFixed(2)} MB)`,
            })
            .where(identity);

          summary.recovered++;
          console.log(
            `[Recovery/20MB] Mídia recuperada com sucesso (tenant=${tenantId}, type=${mediaType}, conv=${existingMsg.conversationId}, msg=${existingMsg.id}, mediaId=${source.id}, sizeMB=${(storage.fileSize / (1024 * 1024)).toFixed(2)}, provider=${storage.storageProvider}, key=${storage.storageKey})`,
          );
        } catch (err: unknown) {
          const classified = classifyMetaMediaDownloadError(err);
          console.warn(
            `[Recovery/20MB] Falha ao recuperar mídia >20 MB (tenant=${tenantId}, mediaId=${source.id}, category=${classified.category}, permanent=${classified.permanent}): ${classified.safeReason}`,
          );
          if (classified.permanent) {
            await db
              .update(pendingInbounds)
              .set({ errorMessage: `Recuperação encerrada (${classified.category}): ${classified.safeReason}` })
              .where(identity);
          }
          summary.skipped++;
        }
      }
    }

    if (summary.checked > 0) {
      console.log(
        `[Recovery/20MB] Ciclo único concluído: checked=${summary.checked}, recovered=${summary.recovered}, skipped=${summary.skipped}`,
      );
    }
    return summary;
  }

  startRecoveryWorker(intervalMs = 30000) {
    if (this.intervalTimer) return;
    console.log("[Recovery] Worker durável iniciado.");
    const run = () => {
      this.runRecoveryCycle().catch(() =>
        console.error("[Recovery] Falha de ciclo; pendências preservadas."),
      );
      runRdMarketingRecovery().catch(() =>
        console.error("[RD Marketing] Falha no ciclo de recuperação de eventos."),
      );
    };
    void run();
    const legacyTimer = setTimeout(() => {
      this.recoverLegacy20MbMetaMedia().catch((err) =>
        console.warn("[Recovery/20MB] Falha no backfill de mídias >20 MB:", err),
      );
    }, 15_000);
    legacyTimer.unref();

    // Etapa 1 (copy_to_s3 — ZERO exclusão): copia gradualmente mídias legadas para o Bucket S3
    // com concorrência=1, delay de 450ms por item e guardião de RAM. Desativável via DISABLE_STORAGE_BACKFILL=true.
    if (
      isMediaObjectStorageConfigured() &&
      process.env.DISABLE_STORAGE_BACKFILL !== "true" &&
      process.env.NODE_ENV !== "test"
    ) {
      const storageBackfillTimer = setTimeout(() => {
        try {
          const result = storageMigrationWorker.start({
            mode: "copy_to_s3",
            itemDelayMs: 450,
          });
          if (result.started) {
            console.log(
              "[StorageMigration] Backfill Etapa 1 (copy_to_s3, zero exclusão) iniciado em segundo plano.",
            );
          }
        } catch (err) {
          console.warn("[StorageMigration] Aviso ao agendar backfill Etapa 1:", err);
        }
      }, 45_000);
      storageBackfillTimer.unref();
    }

    this.intervalTimer = setInterval(run, intervalMs);
    this.intervalTimer.unref();
  }
  stopRecoveryWorker() {
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.intervalTimer = null;
  }
}
export const whatsAppRecoveryService = WhatsAppRecoveryService.getInstance();
