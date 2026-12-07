import {
  ensureLinkedDeviceConversationDeal,
  lockContactDeals,
  syncConversationDeals,
} from "../crm/deal-associations";
import {
  findContactByAnyPhone,
  findConversationForContactPhone,
  resolveOrEnsureContactPhoneRow,
  type ContactPhoneItem,
} from "../crm/contact-phones";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { runtimeSingleton, getRuntimeSingleton } from "../runtime-singleton";
import { installGracefulShutdownHandlers, registerShutdownTask } from "../graceful-shutdown";
import makeWASocket, { 
  DisconnectReason, 
  WASocket, 
  initAuthCreds,
  downloadMediaMessage,
  proto,
  Browsers,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
} from "@whiskeysockets/baileys";
import NodeCache from "node-cache";
import pino from "pino";
import fs from "fs";
import path from "path";
import { useDrizzleAuthState } from "./drizzle-auth";
import { multiConnectionEnabled, connectionScope, baileysEventId, personalAttendanceState } from "../whatsapp/connection-policy";
import { readBaileysConfig, updateBaileysConfig, acquireConnectionLease, renewConnectionLease, releaseConnectionLease, conversationConnectionCondition, storeConnectionQr } from "../whatsapp/connections";
import { persistDataUrlToObjectStorage } from "../object-storage";
import {
  captureConnectionPeer,
  findConnectionContact,
  bindConnectionIdentity,
  syncConnectionContact,
  resolveConnectionIdentityAlias,
  isPlaceholderOrPhoneContactName,
  pickWhatsappContactDisplayName,
} from "../whatsapp/connection-contacts";
import { db } from "../../db";
import {
  channelConfigs,
  whatsappConnections,
  whatsappConnectionContacts,
  operators,
  contacts,
  conversations,
  messages,
  mediaFiles,
  responseTimeLogs,
  agentFlowStates,
  pendingInbounds,
} from "../../db/schema";
import { eq, isNull, and, or, inArray, desc, notLike, sql } from "drizzle-orm";
import { SlaEngine } from "../sla-engine";
import { SdrEngine } from "../valentina/sdr-engine";
import { SdrDebouncer } from "../valentina/sdr-debouncer";
import { restartIndustrialCycle } from "../triage/industrial-cycle-restart";
import { urlToBase64, buildPhoneSearchTerms, normalizeCanonicalPhone } from "../utils";
import { sendPushToOperator } from "../push-notifications";
import { shouldIgnoreJid, ignoreReason } from "./jid-validator";
import { getAiPersona, isSdrTenant } from "../ai-persona";
import { prepareMediaFileStorage } from "../object-storage";

type SessionTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type SessionStatus = "disconnected" | "qr_ready" | "connecting" | "connected" | "switching";

export type SessionEvent =
  | { type: "connection_access_changed"; groupId: string }
  | {
      type: "whatsapp_connection_status";
      connectionId?: string;
      status?: SessionStatus;
      phone?: string;
      lastError?: string | null;
      refreshOnly?: boolean;
    }
  | { type: "qr"; qr: string }
  | { type: "status"; status: SessionStatus; phone?: string }
  | { type: "message"; message: any }
  | { type: "contact_avatar"; contactId: string; phone: string; avatar: string }
  | {
      type: "queue_update";
      conversationId: string;
      contactId?: string | null;
      contactName?: string | null;
      walletOperatorId?: string | null;
      queueState: string;
      operatorId: string | null;
      sectorId?: string | null;
      responsibleName?: string;
      version?: number;
    }
  | { type: "contact_updated"; contactId?: string; contact?: any; updates?: any }
  | { type: "chat_updated"; chat: any }
  | {
      type: "sdr_flow_updated";
      conversationId: string;
      funnelStage?: string;
      targetFunnel?: string | null;
      outcome?: string | null;
      handoffStatus?: string;
      subflow?: string | null;
      localCrmDeal?: unknown;
    }
  | {
      type: "sdr_approval_pending";
      conversationId: string;
      clientName: string;
      companyName: string;
      targetFunnel: string | null;
      suggestedOperatorName: string | null;
      suggestedSectorName: string | null;
      preparedAt: string;
    }
  | { type: "message_reaction"; conversationId: string; messageId: string; reactions: Array<{ emoji: string; from: string; at: string }> }
  | { type: "message_status"; conversationId: string; messageId: string; status: string; error?: string | null }
  | { type: "operator_typing"; conversationId: string; operatorId: string; operatorName: string }
  | { type: "presence_update"; id: string; conversationId?: string; presences: Record<string, any> }
  | { type: "force_logout"; operatorId: string; reason?: string }
  | { type: "onboarding_updated"; operatorId?: string }
  | { type: "operators_updated" }
  | { type: "sectors_updated" };

export type SessionListener = (event: SessionEvent) => void;

function phoneIdentityVariants(phone: string): string[] {
  return buildPhoneSearchTerms(phone);
}

const CALL_MISSED_STUB_TYPES = new Set<unknown>([
  40,
  41,
  45,
  46,
  "CALL_MISSED_VOICE",
  "CALL_MISSED_VIDEO",
  "CALL_MISSED_GROUP_VOICE",
  "CALL_MISSED_GROUP_VIDEO",
]);

export function formatWhatsappCallDuration(durationSecs: number): string {
  const total = Math.max(0, Math.round(Number(durationSecs) || 0));
  if (total <= 0) return "0s";
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
  if (mins > 0) return `${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
  return `${secs}s`;
}

export function extractWhatsappCallDetails(
  rawMsg: any,
  isFromMe: boolean,
): {
  text: string;
  isVideo: boolean;
  outcome: "connected" | "missed" | "rejected" | "ongoing" | "accepted_elsewhere";
  durationSecs: number;
} | null {
  const callLog = rawMsg?.message?.callLogMesssage || rawMsg?.message?.callLogMessage;
  const stubType = rawMsg?.messageStubType;
  if (!callLog && !CALL_MISSED_STUB_TYPES.has(stubType)) return null;

  const isVideo = Boolean(
    callLog?.isVideo ||
      stubType === 41 ||
      stubType === 46 ||
      stubType === "CALL_MISSED_VIDEO" ||
      stubType === "CALL_MISSED_GROUP_VIDEO",
  );
  const durationSecs = Math.max(0, Math.round(Number(callLog?.durationSecs ?? 0) || 0));
  const rawOutcome = callLog?.callOutcome;

  let outcome: "connected" | "missed" | "rejected" | "ongoing" | "accepted_elsewhere" = "missed";
  if (rawOutcome === 0 || rawOutcome === "CONNECTED" || durationSecs > 0) {
    outcome = "connected";
  } else if (rawOutcome === 3 || rawOutcome === "REJECTED") {
    outcome = "rejected";
  } else if (rawOutcome === 4 || rawOutcome === "ACCEPTED_ELSEWHERE") {
    outcome = "accepted_elsewhere";
  } else if (rawOutcome === 5 || rawOutcome === "ONGOING") {
    outcome = "ongoing";
  }

  const kindLabel = isVideo ? "Chamada de vídeo" : "Ligação de voz";
  const icon =
    outcome === "connected" || outcome === "accepted_elsewhere" || outcome === "ongoing"
      ? isVideo
        ? "📹"
        : "📞"
      : "📵";

  let text: string;
  if (outcome === "connected") {
    const dirLabel = isFromMe ? "realizada" : "recebida";
    const durSuffix = durationSecs > 0 ? ` (${formatWhatsappCallDuration(durationSecs)})` : "";
    text = `${icon} ${kindLabel} ${dirLabel} — atendida${durSuffix}`;
  } else if (outcome === "rejected") {
    text = `${icon} ${kindLabel} ${isFromMe ? "recusada pelo destinatário" : "recusada"}`;
  } else if (outcome === "accepted_elsewhere") {
    text = `${icon} ${kindLabel} atendida em outro dispositivo`;
  } else if (outcome === "ongoing") {
    text = `${icon} ${kindLabel} ${isFromMe ? "realizada" : "recebida"}`;
  } else {
    text = isFromMe
      ? `${icon} ${kindLabel} realizada — sem resposta`
      : `${icon} ${kindLabel} perdida (não atendida)`;
  }

  return { text, isVideo, outcome, durationSecs };
}

const NON_CHAT_ONLY_MESSAGE_KEYS = new Set([
  "protocolMessage",
  "senderKeyDistributionMessage",
  "reactionMessage",
  "pollUpdateMessage",
  "keepInChatMessage",
  "pinInChatMessage",
  "messageContextInfo",
]);

export function unwrapBaileysMessageContent(rawContent: any): any | null {
  if (!rawContent || typeof rawContent !== "object") return null;
  let current = rawContent;
  for (let depth = 0; depth < 6; depth++) {
    if (current?.deviceSentMessage?.message) {
      current = current.deviceSentMessage.message;
      continue;
    }
    if (current?.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
      continue;
    }
    if (current?.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
      continue;
    }
    if (current?.editedMessage?.message?.protocolMessage?.editedMessage) {
      current = current.editedMessage.message.protocolMessage.editedMessage;
      continue;
    }
    if (current?.editedMessage?.message) {
      current = current.editedMessage.message;
      continue;
    }
    if (current?.associatedChildMessage?.message) {
      current = current.associatedChildMessage.message;
      continue;
    }
    break;
  }
  return current && typeof current === "object" ? current : null;
}

export function normalizeInboundCallMessage(msg: any): any | null {
  if (!msg?.key?.id || !msg?.key?.remoteJid) return null;
  const unwrapped = unwrapBaileysMessageContent(msg.message);
  const hasCallLog = Boolean(
    msg.message?.callLogMesssage ||
      msg.message?.callLogMessage ||
      unwrapped?.callLogMesssage ||
      unwrapped?.callLogMessage,
  );
  const isStubCall = CALL_MISSED_STUB_TYPES.has(msg.messageStubType);
  if (!hasCallLog && !isStubCall) {
    if (!unwrapped) return null;
    const meaningfulKeys = Object.keys(unwrapped).filter(
      (k) => unwrapped[k] != null && !NON_CHAT_ONLY_MESSAGE_KEYS.has(k),
    );
    if (meaningfulKeys.length === 0) return null;
    return unwrapped === msg.message ? msg : { ...msg, message: unwrapped };
  }
  const normalizedId = String(msg.key.id).startsWith("call-")
    ? String(msg.key.id)
    : `call-${msg.key.id}`;
  const callPayload =
    msg.message?.callLogMesssage ||
    msg.message?.callLogMessage ||
    unwrapped?.callLogMesssage ||
    unwrapped?.callLogMessage;
  const isVideo = Boolean(
    callPayload?.isVideo ||
      msg.messageStubType === 41 ||
      msg.messageStubType === 46 ||
      msg.messageStubType === "CALL_MISSED_VIDEO" ||
      msg.messageStubType === "CALL_MISSED_GROUP_VIDEO",
  );
  return {
    ...msg,
    key: {
      ...msg.key,
      id: normalizedId,
    },
    message: callPayload
      ? { callLogMesssage: callPayload }
      : {
          callLogMesssage: {
            isVideo,
            callOutcome: 1, // MISSED
            durationSecs: 0,
          },
        },
  };
}

export class SessionManager {
  private static instance: SessionManager;
  private sessions = new Map<string, WASocket>();
  private sessionStatuses = new Map<string, SessionStatus>();
  private sessionQrs = new Map<string, string>();
  private listeners = new Map<string, Set<SessionListener>>();
  private activeCalls = new Map<
    string,
    {
      chatId: string;
      from: string;
      callerPn?: string;
      isVideo: boolean;
      fromMe: boolean;
      offeredAt: number;
      acceptedAt?: number;
    }
  >();
  // Cache de mensagens para permitir retransmissão (obrigatório para evitar timeouts no sendMessage)
  private msgRetryCounterCaches = new Map<string, NodeCache>();
  // Mutex por tenant: evita duas inicializações simultâneas de sessão
  private initMutex = new Map<string, Promise<WASocket>>();
  // Flag para evitar boot duplo
  private booted = false;
  // Flag de encerramento do processo (Railway deploy/restart)
  private isShuttingDown = false;
  // Cache global de versão WA Web — evita bater no servidor a cada reconexão
  // Compartilhado entre todos os tenants; TTL de 4 horas (14400000 ms)
  private static waVersionCache: {
    version: [number, number, number];
    fetchedAt: number;
  } | null = null;
  private static readonly WA_VERSION_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4h
  // Versão de fallback conhecida — atualizar se o Baileys publicar uma mais recente
  private static readonly WA_VERSION_FALLBACK: [number, number, number] = [2, 3000, 1057683895];
  // Contadores de retry por tenant — usados para backoff exponencial
  private reconnectAttempts = new Map<string, number>();
  // Permite 1 regeneração limpa de QR se um clique manual em "Conectar / QR" receber 401 com credencial revogada
  private manualQrRetryEligible = new Set<string>();

  private leaseToken: string | null = null;
  private leaseTenantId: string | null = null;
  private bootRetryTimers = new Set<ReturnType<typeof setTimeout>>();
  private notifications = new AsyncLocalStorage<{ tenantId: string; events: SessionEvent[]; active: boolean }>();
  private leaseTimer: ReturnType<typeof setInterval> | null = null;
  private leaseCheckRunning = false;
  private leaseRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private leaseRecoveryVersion = 0;
  private contactDirectory = new Map<
    string,
    Map<
      string,
      {
        agendaName?: string;
        verifiedName?: string;
        chatName?: string;
        notifyName?: string;
        phoneJid?: string;
      }
    >
  >();
  private static extraManagers = runtimeSingleton("WhatsappExtraSessionManagers", () => new Map<string, SessionManager>());
  private constructor(private readonly connectionId: string | null = null) {}

  public static forConnection(tenantId: string, connectionId?: string | null): SessionManager {
    if (!connectionId) return SessionManager.getInstance();
    const key = connectionScope(tenantId, connectionId);
    let manager = this.extraManagers.get(key);
    if (!manager) { manager = new SessionManager(connectionId); this.extraManagers.set(key, manager); }
    return manager;
  }

  public static async disposeConnection(tenantId: string, connectionId: string): Promise<void> {
    if (!connectionId) return;
    const key = connectionScope(tenantId, connectionId);
    const manager = this.extraManagers.get(key);
    if (!manager) return;
    manager.cancelLeaseRecovery();
    const pendingInit = manager.initMutex.get(tenantId);
    manager.initMutex.delete(tenantId);
    const sock = manager.sessions.get(tenantId);
    if (sock) {
      manager.sessions.delete(tenantId);
      try {
        await sock.logout();
      } catch {}
      try {
        sock.end(undefined);
      } catch {}
    }
    if (pendingInit) {
      void pendingInit
        .then((s) => {
          try {
            s?.end(undefined);
          } catch {}
        })
        .catch(() => {});
    }
    manager.sessionStatuses.set(tenantId, "disconnected");
    manager.sessionQrs.delete(tenantId);
    manager.contactDirectory.delete(tenantId);
    await manager.stopLease(tenantId, true);
    this.extraManagers.delete(key);
  }

  private normalizeDirectoryJid(rawJid?: string | null): string | null {
    if (!rawJid || typeof rawJid !== "string") return null;
    const trimmed = rawJid.trim();
    if (!trimmed.includes("@")) return null;
    const [userPart, domain] = trimmed.split("@");
    const cleanUser = userPart.split(":")[0].split("-")[0];
    if (!cleanUser || !domain) return null;
    return `${cleanUser}@${domain}`;
  }

  private rememberDirectoryEntry(
    tenantId: string,
    rawJid: string | null | undefined,
    patch: {
      agendaName?: string | null;
      verifiedName?: string | null;
      chatName?: string | null;
      notifyName?: string | null;
      phoneJid?: string | null;
    },
  ) {
    const primaryKey = this.normalizeDirectoryJid(rawJid);
    const altPhoneKey = this.normalizeDirectoryJid(patch.phoneJid);
    if (!primaryKey && !altPhoneKey) return;
    let map = this.contactDirectory.get(tenantId);
    if (!map) {
      map = new Map();
      this.contactDirectory.set(tenantId, map);
    }
    const keys = [primaryKey, altPhoneKey].filter((k): k is string => Boolean(k));
    for (const key of keys) {
      const prev = map.get(key) || {};
      map.set(key, {
        agendaName: patch.agendaName?.trim() || prev.agendaName,
        verifiedName: patch.verifiedName?.trim() || prev.verifiedName,
        chatName: patch.chatName?.trim() || prev.chatName,
        notifyName: patch.notifyName?.trim() || prev.notifyName,
        phoneJid: altPhoneKey || prev.phoneJid,
      });
    }
  }

  private lookupDirectoryName(
    tenantId: string,
    candidateJids: Array<string | null | undefined>,
    phone?: string | null,
  ): string | null {
    const map = this.contactDirectory.get(tenantId);
    if (!map) return null;
    const agendaCandidates: Array<string | undefined> = [];
    const verifiedCandidates: Array<string | undefined> = [];
    const chatCandidates: Array<string | undefined> = [];
    const notifyCandidates: Array<string | undefined> = [];
    for (const rawJid of candidateJids) {
      const key = this.normalizeDirectoryJid(rawJid);
      if (!key) continue;
      const entry = map.get(key);
      if (!entry) continue;
      if (entry.agendaName) agendaCandidates.push(entry.agendaName);
      if (entry.verifiedName) verifiedCandidates.push(entry.verifiedName);
      if (entry.chatName) chatCandidates.push(entry.chatName);
      if (entry.notifyName) notifyCandidates.push(entry.notifyName);
    }
    return pickWhatsappContactDisplayName(
      [...agendaCandidates, ...verifiedCandidates, ...chatCandidates, ...notifyCandidates],
      phone,
    );
  }

  private isOwnAccountJid(tenantId: string, candidateJid?: string | null): boolean {
    if (!candidateJid || typeof candidateJid !== "string") return false;
    const sock = this.sessions.get(tenantId);
    if (!sock?.user) return false;
    const normCandidate = this.normalizeDirectoryJid(candidateJid);
    if (!normCandidate) return false;
    const ownPn = this.normalizeDirectoryJid(sock.user.id);
    const ownLid = this.normalizeDirectoryJid((sock.user as any).lid);
    return (Boolean(ownPn) && normCandidate === ownPn) || (Boolean(ownLid) && normCandidate === ownLid);
  }

  private updateConfig(tenantId: string, values: Partial<typeof channelConfigs.$inferInsert>) {
    return updateBaileysConfig(tenantId, this.connectionId, values, this.leaseToken);
  }

  public async ensureConnectionOwnership(tenantId: string): Promise<boolean> {
    return !this.connectionId || (!!this.leaseToken && await renewConnectionLease(tenantId, this.connectionId, this.leaseToken));
  }

  private async stopLease(tenantId: string, revokeAuth = false, lastError?: string | null) {
    if (this.leaseTimer) clearInterval(this.leaseTimer);
    this.leaseTimer = null;
    const token = this.leaseToken;
    this.leaseToken = null;
    this.leaseTenantId = null;
    if (this.connectionId && token) {
      try { await releaseConnectionLease(tenantId, this.connectionId, token, revokeAuth, lastError); }
      catch { console.error("[WhatsApp] Lease aguardando expiração após indisponibilidade do banco."); }
    }
  }

  private notifyAdditionalConnectionStatus(
    tenantId: string,
    status: SessionStatus,
    extra?: { phone?: string; lastError?: string | null },
  ) {
    if (!this.connectionId) return;
    const shared =
      SessionManager.instance ?? getRuntimeSingleton<SessionManager>("SessionManager");
    shared?.notifyPublic(tenantId, {
      type: "whatsapp_connection_status",
      connectionId: this.connectionId,
      status,
      ...(extra?.phone !== undefined ? { phone: extra.phone } : {}),
      ...(extra?.lastError !== undefined ? { lastError: extra.lastError } : {}),
    });
  }

  private cancelLeaseRecovery() {
    this.leaseRecoveryVersion++;
    if (this.leaseRecoveryTimer) clearTimeout(this.leaseRecoveryTimer);
    this.leaseRecoveryTimer = null;
  }

  private scheduleLeaseRecovery(tenantId: string) {
    if (!this.connectionId || this.isShuttingDown || this.leaseRecoveryTimer || !multiConnectionEnabled(tenantId)) return;
    const version = this.leaseRecoveryVersion;
    const attempt = (this.reconnectAttempts.get(tenantId) ?? 0) + 1;
    this.reconnectAttempts.set(tenantId, attempt);
    const delay = Math.min(3000 * 2 ** Math.min(attempt - 1, 6), 120_000) + Math.floor(Math.random() * 1000);
    this.leaseRecoveryTimer = setTimeout(async () => {
      this.leaseRecoveryTimer = null;
      if (this.isShuttingDown || version !== this.leaseRecoveryVersion || !multiConnectionEnabled(tenantId)) return;
      let attemptVersion = version;
      try {
        const [config] = await db.select({ enabled: whatsappConnections.enabled, provider: whatsappConnections.provider, authEncrypted: whatsappConnections.authEncrypted })
          .from(whatsappConnections).where(and(eq(whatsappConnections.tenantId, tenantId), eq(whatsappConnections.id, this.connectionId!))).limit(1);
        if (version !== this.leaseRecoveryVersion || this.isShuttingDown || !config?.enabled || config.provider !== "baileys" || !config.authEncrypted) return;
        const starting = this.initSession(tenantId); // Reacquires/fences the lease before opening a socket.
        attemptVersion = this.leaseRecoveryVersion;
        await starting;
      } catch {
        if (attemptVersion === this.leaseRecoveryVersion && !this.isShuttingDown) this.scheduleLeaseRecovery(tenantId);
      }
    }, delay);
    this.leaseRecoveryTimer.unref();
  }

  private async checkConnectionLease(tenantId: string) {
    if (!this.connectionId || !this.leaseToken || this.leaseCheckRunning || this.isShuttingDown) return;
    const token = this.leaseToken;
    const version = this.leaseRecoveryVersion;
    this.leaseCheckRunning = true;
    try {
      let owned = false;
      try { owned = await renewConnectionLease(tenantId, this.connectionId, token); } catch { /* fail closed */ }
      if (owned || token !== this.leaseToken || version !== this.leaseRecoveryVersion || this.isShuttingDown) return;
      await this.pauseSession(tenantId, "ownership-loss");
      await this.stopLease(tenantId);
      if (version === this.leaseRecoveryVersion && !this.isShuttingDown) this.scheduleLeaseRecovery(tenantId);
    } finally { this.leaseCheckRunning = false; }
  }

  public static async shutdownIfInitialized(): Promise<void> {
    const sharedInstance =
      SessionManager.instance ?? getRuntimeSingleton<SessionManager>("SessionManager");
    if (sharedInstance) {
      await sharedInstance.shutdown();
      return;
    }
    if (SessionManager.extraManagers.size > 0) {
      await Promise.allSettled([...SessionManager.extraManagers.values()].map((m) => m.shutdown()));
    }
  }

  public async shutdown(): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    this.cancelLeaseRecovery();
    for (const timer of this.bootRetryTimers) clearTimeout(timer);
    this.bootRetryTimers.clear();
    if (!this.connectionId) {
      console.log("[SessionManager] Recebido sinal de encerramento do processo (SIGTERM/SIGINT). Fechando sockets Baileys com segurança...");
      await Promise.allSettled([...SessionManager.extraManagers.values()].map((m) => m.shutdown()));
    }

    for (const [tenantId, sock] of this.sessions.entries()) {
      try {
        console.log(`[SessionManager] Encerrando socket para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""}...`);
        sock.end(undefined);
        if (this.connectionId) await this.stopLease(tenantId);
      } catch (err) {
        console.warn(`[SessionManager] Erro ao fechar socket tenant ${tenantId}:`, err);
      }
    }
    this.sessions.clear();
    // Garante liberação do lease mesmo se o encerramento ocorrer durante handshake/reconexão sem socket ativo em memória.
    if (this.connectionId && this.leaseToken && this.leaseTenantId) {
      await this.stopLease(this.leaseTenantId);
    }
    if (!this.connectionId) {
      console.log("[SessionManager] Sockets Baileys encerrados com segurança.");
    }
  }

  public static getInstance(): SessionManager {
    if (!SessionManager.instance) {
      SessionManager.instance = runtimeSingleton("SessionManager", () => new SessionManager());
      // Auto-boot: reconectar sessões persistidas no banco ao iniciar o servidor
      SessionManager.instance.autoBootFromDB().catch((err) =>
        console.error("[SessionManager] Erro no auto-boot:", err)
      );
    }
    return SessionManager.instance;
  }

  /** Retry takeover after the previous server releases/expires its lease during deployment. */
  private bootAdditionalConnection(tenantId: string, connectionId: string, attempt = 1) {
    if (this.isShuttingDown || !multiConnectionEnabled(tenantId)) return;
    void readBaileysConfig(tenantId, connectionId).then(async (config) => {
      if (!config || !("authEncrypted" in config) || !config.authEncrypted) return;
      await SessionManager.forConnection(tenantId, connectionId).initSession(tenantId);
    }).catch((err: unknown) => {
      if (this.isShuttingDown) return;
      const retryDelaysMs = [5_000, 10_000, 15_000, 30_000];
      const delayMs = retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)];
      if (attempt === 1 || attempt % 3 === 0) {
        const detail = err instanceof Error ? err.message : String(err ?? "");
        console.log(
          `[SessionManager] Conexão ${connectionId} (tenant '${tenantId}') aguardando liberação de lease (${detail || "em uso"}) — nova tentativa em ${Math.round(delayMs / 1000)}s.`,
        );
      }
      const timer = setTimeout(() => {
        this.bootRetryTimers.delete(timer);
        this.bootAdditionalConnection(tenantId, connectionId, attempt + 1);
      }, delayMs);
      this.bootRetryTimers.add(timer);
      timer.unref();
    });
  }

  /**
   * Ao iniciar o servidor, busca todos os tenants que possuem
   * credenciais Baileys salvas no banco e tenta reconectar automaticamente.
   * Isso garante que após restart do Railway (deploy/crash), a sessão
   * volta sozinha sem necessidade de gerar novo QR Code.
   */
  private async autoBootFromDB(): Promise<void> {
    if (this.booted) return;
    this.booted = true;

    try {
      // Aguarda 2s para o banco estar disponível após o boot
      await new Promise((resolve) => setTimeout(resolve, 2000));

      const configs = await db.query.channelConfigs.findMany();
      for (const config of configs) {
        if (!multiConnectionEnabled(config.tenantId)) continue;
        const extras = await db.select().from(whatsappConnections).where(and(eq(whatsappConnections.tenantId, config.tenantId), eq(whatsappConnections.enabled, true)));
        for (const extra of extras) {
          if (extra.authEncrypted) this.bootAdditionalConnection(config.tenantId, extra.id);
        }
      }
      const tenantsWithKeys = configs.filter(
        (c) =>
          c.activeProvider === "baileys" &&
          c.baileysAuthKeys !== null &&
          c.baileysAuthKeys !== undefined,
      );

      if (tenantsWithKeys.length === 0) {
        console.log("[SessionManager] Auto-boot: nenhum tenant com credenciais salvas — aguardando QR manual.");
        return;
      }

      console.log(`[SessionManager] Auto-boot: reconectando ${tenantsWithKeys.length} tenant(s) com credenciais salvas: ${tenantsWithKeys.map((c) => c.tenantId).join(", ")}`);

      for (const config of tenantsWithKeys) {
        console.log(`[SessionManager] Auto-boot: iniciando sessão para tenant ${config.tenantId}...`);
        this.initSession(config.tenantId).catch((err) =>
          console.error(`[SessionManager] Auto-boot: erro ao reconectar tenant ${config.tenantId}:`, err)
        );
        // Pequeno intervalo entre tenants para não sobrecarregar
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch (err) {
      console.error("[SessionManager] Auto-boot: banco indisponível; nova tentativa em 30s.");
      this.booted = false;
      const timer = setTimeout(() => {
        if (!this.isShuttingDown) void this.autoBootFromDB();
      }, 30_000);
      timer.unref();
    }
  }

  public registerListener(tenantId: string, listener: SessionListener, replayCurrent = true) {
    if (!this.listeners.has(tenantId)) {
      this.listeners.set(tenantId, new Set());
    }
    this.listeners.get(tenantId)!.add(listener);

    if (!replayCurrent) return;

    // Enviar status atual imediatamente
    const status = this.sessionStatuses.get(tenantId) || "disconnected";
    listener({ type: "status", status, phone: undefined });

    // Se tiver QR code guardado, enviar imediatamente
    const qr = this.sessionQrs.get(tenantId);
    if (qr && status === "qr_ready") {
      listener({ type: "qr", qr });
    }
  }

  public unregisterListener(tenantId: string, listener: SessionListener) {
    const tenantListeners = this.listeners.get(tenantId);
    if (tenantListeners) {
      tenantListeners.delete(listener);
    }
  }

  private notify(tenantId: string, event: SessionEvent) {
    const buffered = this.notifications.getStore();
    if (buffered?.active && buffered.tenantId === tenantId) { buffered.events.push(event); return; }
    if (this.connectionId && !["qr", "status"].includes(event.type)) SessionManager.getInstance().notifyPublic(tenantId, event);
    const tenantListeners = this.listeners.get(tenantId);
    if (tenantListeners) {
      for (const listener of tenantListeners) {
        try {
          listener(event);
        } catch (e) {
          console.error(`Erro no listener do tenant ${tenantId}:`, e);
        }
      }
    }
  }

  /** Expõe o notify para uso externo (ex: endpoints de sync) */
  public notifyPublic(tenantId: string, event: SessionEvent) {
    this.notify(tenantId, event);
  }

  public getStatus(tenantId: string): SessionStatus {
    return this.sessionStatuses.get(tenantId) || "disconnected";
  }

  public getQr(tenantId: string): string | undefined {
    return this.sessionQrs.get(tenantId);
  }

  public getSession(tenantId: string): WASocket | undefined {
    return this.sessions.get(tenantId);
  }

  /** Subscreve presença para um JID de cliente (para capturar digitando/gravando) */
  public async subscribePresence(tenantId: string, jid: string) {
    const sock = this.sessions.get(tenantId);
    if (!sock || !jid) return;

    try {
      const jidsToSubscribe: string[] = [];

      if (jid.includes("@")) {
        // Validar que o número antes do @ não está vazio (ex: "@s.whatsapp.net" é inválido)
        const numberPart = jid.split("@")[0];
        if (!numberPart || numberPart.length < 5) {
          console.warn(`[Baileys Presence] JID inválido ignorado para tenant ${tenantId}: "${jid}"`);
          return;
        }
        jidsToSubscribe.push(jid);
      } else {
        const digits = normalizeCanonicalPhone(jid);
        if (!digits) {
          console.warn(`[Baileys Presence] Número vazio ignorado para tenant ${tenantId}`);
          return;
        }

        jidsToSubscribe.push(`${digits}@s.whatsapp.net`);

        // Se for um celular brasileiro de 13 dígitos (55 + DDD + 9 + 8 dígitos)
        // ex: 5514981123456 -> também subscreve sem o 9 (551481123456)
        if (digits.startsWith("55") && digits.length === 13 && digits[4] === "9") {
          const withoutNine = `${digits.substring(0, 4)}${digits.substring(5)}`;
          jidsToSubscribe.push(`${withoutNine}@s.whatsapp.net`);
        }
      }

      console.log(`[Baileys Presence] Subscribing presence para tenant ${tenantId}:`, jidsToSubscribe);
      for (const targetJid of jidsToSubscribe) {
        await sock.presenceSubscribe(targetJid).catch(() => {});
      }
    } catch (e) {
      console.error(`[Baileys Presence] Erro ao subscrever presença de ${jid}:`, e);
    }
  }

  /**
   * Força uma sessão completamente limpa: encerra o socket atual, apaga as chaves
   * do banco e inicia uma nova sessão (vai gerar novo QR Code).
   */
  public async resetAndInitSession(tenantId: string): Promise<WASocket> {
    console.log(`[SessionManager] Resetando sessão Baileys para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""}...`);

    // Aguarda a inicialização anterior para não deixar um socket antigo nascer após o reset.
    const pendingInit = this.initMutex.get(tenantId);
    if (pendingInit) await pendingInit.catch(() => undefined);
    this.initMutex.delete(tenantId);

    // Encerrar socket existente
    const existingSock = this.sessions.get(tenantId);
    if (existingSock) {
      this.sessions.delete(tenantId);
      try { existingSock.end(undefined); } catch (_) {}
    }
    this.sessionStatuses.set(tenantId, "disconnected");
    this.sessionQrs.delete(tenantId);

    // Limpar chaves do banco — sessão completamente nova
    try {
      await this.updateConfig(tenantId, { baileysSessionStatus: "disconnected", baileysPairedPhone: null, baileysAuthKeys: null, updatedAt: new Date() });
      console.log(`[SessionManager] Chaves do banco limpas para tenant ${tenantId}`);
    } catch (e) {
      console.error(`[SessionManager] Erro ao limpar chaves no DB:`, e);
    }

    return this.initSession(tenantId);
  }

  /**
   * Inicia (ou reutiliza) a sessão Baileys de um tenant.
   * Usa mutex por tenant para evitar inicializações concorrentes.
   */
  public async initSession(
    tenantId: string,
    options?: { allowFreshQrRetryOn401?: boolean },
  ): Promise<WASocket> {
    this.cancelLeaseRecovery();
    if (options?.allowFreshQrRetryOn401) {
      this.manualQrRetryEligible.add(tenantId);
    }
    // Se já há uma sessão ativa (conectada ou aguardando QR), reutilizar
    const existingStatus = this.sessionStatuses.get(tenantId);
    if (this.sessions.has(tenantId) && existingStatus && existingStatus !== "disconnected") {
      console.log(`[SessionManager] Sessão já ativa (status: ${existingStatus}) para tenant ${tenantId} — reutilizando`);
      return this.sessions.get(tenantId)!;
    }

    // Mutex: evitar duas inicializações simultâneas para o mesmo tenant
    const existingMutex = this.initMutex.get(tenantId);
    if (existingMutex) {
      console.log(`[SessionManager] Inicialização já em progresso para tenant ${tenantId} — aguardando`);
      return existingMutex;
    }

    const initPromise = this._doInitSession(tenantId).catch(async (error) => {
      if (this.connectionId) { await this.pauseSession(tenantId, "ownership-loss"); await this.stopLease(tenantId); }
      throw error;
    });
    this.initMutex.set(tenantId, initPromise);
    const clearInitMutex = () => {
      if (this.initMutex.get(tenantId) === initPromise) this.initMutex.delete(tenantId);
    };
    void initPromise.then(clearInitMutex, clearInitMutex);
    return initPromise;
  }

  private async _doInitSession(tenantId: string): Promise<WASocket> {
    // Encerrar socket antigo se existir
    const oldSock = this.sessions.get(tenantId);
    if (oldSock) {
      this.sessions.delete(tenantId);
      try { oldSock.end(undefined); } catch (_) {}
    }

    console.log(`[SessionManager] Iniciando sessão Baileys para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""}...`);

    // Logger silencioso — logs do Baileys são muito verbosos e poluem o output
    const logger = pino({ level: "silent" });

    // Carregar estado de autenticação do banco
    if (this.connectionId) {
      await readBaileysConfig(tenantId, this.connectionId);
      if (this.leaseToken && !await renewConnectionLease(tenantId, this.connectionId, this.leaseToken)) {
        this.leaseToken = null;
        this.leaseTenantId = null;
      }
      if (!this.leaseToken) {
        this.leaseToken = await acquireConnectionLease(tenantId, this.connectionId);
      }
      this.leaseTenantId = tenantId;
      if (!this.leaseTimer) {
        this.leaseTimer = setInterval(() => {
          void this.checkConnectionLease(tenantId).catch(() => console.error("[WhatsApp] Falha na recuperação de posse; sessão será reavaliada."));
        }, 25_000);
        this.leaseTimer.unref();
      }
    }
    const { state, saveCreds } = await useDrizzleAuthState(tenantId, this.connectionId, this.leaseToken);
    console.log(`[SessionManager] Estado de autenticação pronto para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""}.`);

    // ── Versão do protocolo WhatsApp Web ────────────────────────────────────────
    // Estratégia em 3 camadas para evitar "Too Many Requests" do servidor WA:
    //   1. Cache em memória (TTL 4h) — reutiliza a última versão buscada com sucesso
    //   2. Fetch dinâmico — só acontece se o cache estiver vazio ou expirado
    //   3. Fallback hardcoded — garante que o socket NUNCA falhe por rate-limiting
    //
    // Sessões já pareadas (state.creds.registered=true) aceitam qualquer versão.
    // Sessões novas (QR) precisam da versão mais recente do WA Web, mas preferimos
    // usar o fallback a deixar o tenant sem serviço.
    let version: [number, number, number] = SessionManager.WA_VERSION_FALLBACK;
    const now = Date.now();
    const cached = SessionManager.waVersionCache;
    const cacheValid = cached && now - cached.fetchedAt < SessionManager.WA_VERSION_CACHE_TTL_MS;

    if (cacheValid) {
      version = cached!.version;
      console.log(`[SessionManager] Versão WA obtida do cache para tenant ${tenantId}: ${version.join(".")}`);
    } else {
      try {
        const isNewPairing = !state.creds.registered;
        const fetchVersion = isNewPairing ? fetchLatestWaWebVersion : fetchLatestBaileysVersion;
        const result = (await Promise.race([
          fetchVersion({ signal: AbortSignal.timeout(5000) }),
          new Promise<null>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
        ])) as { version: [number, number, number]; isLatest: boolean; error?: unknown } | null;

        if (result?.version) {
          version = result.version;
          // Salvar no cache global (compartilhado entre todos os tenants)
          SessionManager.waVersionCache = { version, fetchedAt: now };
          console.log(`[SessionManager] Versão ${isNewPairing ? "WhatsApp Web" : "WA"} obtida dinamicamente para tenant ${tenantId}: ${version.join(".")}`);
        } else {
          throw new Error(`Versão atual indisponível: ${String(result?.error ?? "resposta vazia")}`);
        }
      } catch (e) {
        // Em caso de erro (rate-limit, rede, timeout), usar fallback sem travar
        console.warn(`[SessionManager] Não foi possível buscar a versão atual do WhatsApp Web para tenant ${tenantId}:`, e);
        console.warn(`[SessionManager] Usando versão de fallback ${version.join(".")} para tenant ${tenantId} — sessão continuará normalmente.`);
        // Registrar no cache com TTL menor (30min) para tentar novamente em breve
        SessionManager.waVersionCache = { version: SessionManager.WA_VERSION_FALLBACK, fetchedAt: now - (SessionManager.WA_VERSION_CACHE_TTL_MS - 30 * 60 * 1000) };
      }
    }
    // ── Fim: versão do protocolo ─────────────────────────────────────────────

    // Cache de retry de mensagens
    const msgRetryCounterCache = new NodeCache({ stdTTL: 60, useClones: false });
    this.msgRetryCounterCaches.set(tenantId, msgRetryCounterCache);

    const makeSocketFn = (makeWASocket as any).default || makeWASocket;
    const sock = makeSocketFn({
      version,
      browser: Browsers.ubuntu("Chrome"),
      auth: state,
      logger,
      printQRInTerminal: false,
      msgRetryCounterCache,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      getMessage: async (key: proto.IMessageKey) => {
        try {
          // GHSA-mchp-4q3r-rw7m: responder retry receipts somente para mensagens originadas por este dispositivo.
          if (!key?.fromMe) return undefined;
          const stored = await db.query.messages.findFirst({
            where: (t, { eq: dEq, and: dAnd, ne: dNe }) =>
              dAnd(
                dEq(t.tenantId, tenantId),
                this.connectionId ? dEq(t.whatsappConnectionId, this.connectionId) : isNull(t.whatsappConnectionId),
                dEq(t.isInternalNote, false),
                dEq(t.direction, "outbound"),
                dNe(t.senderType, "client"),
                or(
                  dEq(t.id, key.id ?? ""),
                  dEq(t.externalId, key.id ?? ""),
                  dEq(
                    t.externalId,
                    baileysEventId(tenantId, this.connectionId, {
                      id: key.id || "",
                      remoteJid: key.remoteJid || "",
                      fromMe: true,
                    }),
                  ),
                ),
              ),
          });
          if (stored?.content) return { conversation: stored.content } as proto.IMessage;
        } catch (_) {}
        return undefined;
      },
    });

    this.sessions.set(tenantId, sock);
    console.log(`[SessionManager] Socket Baileys inicializado para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""}.`);

    // Persistir credenciais ao serem atualizadas pelo handshake
    sock.ev.on("creds.update", () => {
      if (this.sessions.get(tenantId) === sock) void saveCreds();
    });

    // Handler principal de mudanças de estado da conexão
    sock.ev.on("connection.update", async (update: any) => {
      if (this.sessions.get(tenantId) !== sock) return;
      const { connection, lastDisconnect, qr } = update;
      console.log(`[SessionManager][${tenantId}] connection.update:`, JSON.stringify({ connection, qr: !!qr, statusCode: (lastDisconnect?.error as any)?.output?.statusCode }));

      if (qr) {
        console.log(`[SessionManager] ✅ QR Code gerado para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""}`);
        this.sessionStatuses.set(tenantId, "qr_ready");
        this.sessionQrs.set(tenantId, qr);
        this.notify(tenantId, { type: "status", status: "qr_ready" });
        this.notify(tenantId, { type: "qr", qr });
        try {
          await this.updateConfig(tenantId, {
            baileysSessionStatus: "qr_ready",
            ...(this.connectionId ? { lastError: null } : {}),
            updatedAt: new Date(),
          });
          if (this.connectionId && this.leaseToken) await storeConnectionQr(tenantId, this.connectionId, this.leaseToken, qr);
        } catch (e) { console.error("Erro ao salvar status qr_ready:", e); }
      }

      if (connection === "open") {
        const phone = sock.user?.id?.split(":")[0];
        if (this.connectionId) {
          try {
            if (!phone) throw new Error("O WhatsApp não confirmou o número pareado.");
            await this.updateConfig(tenantId, { baileysPairedPhone: phone, lastError: null });
          } catch (error) {
            const message = error instanceof Error ? error.message : "Número indisponível para esta conexão.";
            await this.disconnectSession(tenantId);
            await db.update(whatsappConnections).set({ lastError: message }).where(and(eq(whatsappConnections.tenantId, tenantId), eq(whatsappConnections.id, this.connectionId)));
            return;
          }
        }
        console.log(`[SessionManager] ✅ Conexão estabelecida para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""} — telefone: ${phone}`);
        this.sessionStatuses.set(tenantId, "connected");
        this.sessionQrs.delete(tenantId);
        // Resetar contador de retry ao conectar com sucesso
        this.reconnectAttempts.delete(tenantId);
        this.manualQrRetryEligible.delete(tenantId);
        this.notify(tenantId, { type: "status", status: "connected", phone });
        try {
          await this.updateConfig(tenantId, { baileysSessionStatus: "connected", baileysPairedPhone: phone, updatedAt: new Date() });
        } catch (e) { console.error("Erro ao salvar status connected:", e); }
        this.notifyAdditionalConnectionStatus(tenantId, "connected", { phone, lastError: null });

        // ── Recovery de conversas interrompidas por deploy ──────────────────────────
        // Aguarda 5s para o socket estabilizar antes de reiniciar processamentos pendentes.
        // Janela: apenas conversas interrompidas nos últimos 30 minutos serão reativadas.
        if (!this.connectionId) setTimeout(() => {
          import("../valentina/sdr-recovery").then(({ recoverInterruptedConversations }) => {
            recoverInterruptedConversations(tenantId).catch((err: any) => {
              console.error(`[SessionManager] Erro no SDR Recovery para tenant ${tenantId}:`, err?.message);
            });
          });
        }, 5000);
        // ── Fim recovery ────────────────────────────────────────────────────────────
      }

      if (connection === "close") {
        if (this.isShuttingDown) {
          console.log(`[SessionManager] Conexão fechada para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""} durante encerramento do processo — ignorando persistência no banco.`);
          return;
        }

        const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
        const disconnectMessage = lastDisconnect?.error?.message;
        const errorData = (lastDisconnect?.error as any)?.data;
        const disconnectReasonType =
          errorData?.attrs?.type ||
          errorData?.type ||
          errorData?.reason ||
          null;
        const loggedOut = statusCode === DisconnectReason.loggedOut;

        // ATENÇÃO: NÃO usar sock.user?.id para decidir se reconectar.
        // Quando o QR é escaneado, o Baileys fecha a conexão QR (código 515 ou similar)
        // e reabre como autenticada — mas sock.user ainda é null nesse momento.
        // Verificar se há credenciais salvas em banco é a forma correta.
        //
        // Regras de reconexão:
        //   401 = loggedOut → NÃO reconectar (sessão expirada/revogada)
        //   440 = connectionReplaced → NÃO reconectar (outra instância assumiu)
        //         Reconectar aqui criaria loop infinito onde as instâncias se matam mutuamente.
        //   408 = timedOut em sessão não registrada aguardando QR ("QR refs attempts ended") →
        //         NÃO reconectar em loop infinito em background; libera o lease e aguarda novo clique manual.
        //   515 = restartRequired → reconectar (normal após scan do QR)
        //   Demais (incluindo 408 em sessão já registrada) → reconectar (queda de rede, timeout, etc.)
        const connectionReplaced = statusCode === 440;
        const wasWaitingQr =
          this.sessionStatuses.get(tenantId) === "qr_ready" ||
          this.sessionQrs.has(tenantId);
        const timedOutCode = DisconnectReason?.timedOut ?? 408;
        const qrRefsExpired =
          statusCode === timedOutCode &&
          !state.creds.registered &&
          (/qr refs attempts ended/i.test(String(disconnectMessage || "")) || wasWaitingQr);
        const shouldReconnect = !loggedOut && !connectionReplaced && !qrRefsExpired;

        if (connectionReplaced) {
          console.warn(`[SessionManager] Conexão substituída (440) para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""} — NÃO reconectando para evitar loop.`);
        }

        console.log(`[SessionManager] Conexão fechada para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""} — statusCode: ${statusCode}, motivo: ${disconnectMessage || "não informado"}${disconnectReasonType ? ` (${disconnectReasonType})` : ""}, loggedOut: ${loggedOut}, sock.user: ${sock.user?.id || "null"}, reconectar: ${shouldReconnect}`);

        this.sessions.delete(tenantId);
        this.sessionStatuses.set(tenantId, "disconnected");
        this.sessionQrs.delete(tenantId);
        this.notify(tenantId, { type: "status", status: "disconnected" });

        if (loggedOut && this.connectionId) {
          const loggedOutError =
            disconnectReasonType === "device_removed" ||
            /conflict/i.test(String(disconnectMessage || ""))
              ? 'WhatsApp desconectado do aparelho (sessão revogada ou inativa por 14 dias). Clique em "Conectar / QR" e leia o QR Code novamente.'
              : 'Sessão expirada pelo WhatsApp (401). Clique em "Conectar / QR" para gerar um novo QR Code.';
          this.cancelLeaseRecovery();
          await this.stopLease(tenantId, true, loggedOutError);
          this.notifyAdditionalConnectionStatus(tenantId, "disconnected", {
            lastError: loggedOutError,
          });
          console.log(`[SessionManager] Logout explícito detectado para tenant ${tenantId} (conexão ${this.connectionId}) — credenciais revogadas limpas e lease liberado.`);
          const shouldRetryFreshQr = this.manualQrRetryEligible.delete(tenantId);
          if (shouldRetryFreshQr && !this.isShuttingDown) {
            console.log(
              `[SessionManager] Regenerando QR Code limpo após 401 na conexão ${this.connectionId} (tenant '${tenantId}')...`,
            );
            setTimeout(() => {
              if (!this.isShuttingDown) {
                void this.initSession(tenantId).catch((retryErr) => {
                  console.error(
                    `[SessionManager] Falha ao regenerar QR após 401 na conexão ${this.connectionId} (tenant '${tenantId}'):`,
                    retryErr,
                  );
                });
              }
            }, 250);
          }
          return;
        }

        try {
          await this.updateConfig(tenantId, {
              baileysSessionStatus: "disconnected",
              // NUNCA apagar baileysAuthKeys nem baileysPairedPhone em eventos de socket close da conexão principal!
              // Durante deploys no Railway ou trocas de rede, o container antigo ou quedas temporárias
              // não podem destruir as credenciais salvas no PostgreSQL.
              // A limpeza das chaves da conexão principal é reservada exclusivamente para ações intencionais de admin
              // via disconnectSession() ou resetAndInitSession().
              updatedAt: new Date(),
            });
        } catch (e) { console.error("Erro ao salvar status disconnected:", e); }

        if (shouldReconnect) {
          if (this.connectionId) {
            this.notifyAdditionalConnectionStatus(tenantId, "disconnected");
          }
          // Checar se o provedor ativo do tenant ainda é Baileys antes de reconectar!
          // Se o tenant foi alternado para Meta, NÃO deve restabelecer socket do Baileys.
          try {
            const cfg = await readBaileysConfig(tenantId, this.connectionId);
            if (cfg?.activeProvider === "meta") {
              console.log(`[SessionManager] Tenant '${tenantId}' configurado para Meta API — auto-reconexão Baileys cancelada.`);
            } else {
              // Backoff exponencial: 3s → 10s → 30s → 60s → 120s (máximo)
              // Evita tempestade de reconexões que causa rate-limit do WhatsApp (sw.js Too Many Requests)
              const attempt = (this.reconnectAttempts.get(tenantId) ?? 0) + 1;
              this.reconnectAttempts.set(tenantId, attempt);
              const backoffMs = Math.min(3000 * Math.pow(3, attempt - 1), 120000);
              console.log(`[SessionManager] Reconectando tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""} em ${Math.round(backoffMs / 1000)}s (tentativa ${attempt})...`);
              setTimeout(() => this.initSession(tenantId), backoffMs);
            }
          } catch (cfgErr) {
            console.warn(`[SessionManager] Falha ao verificar activeProvider do tenant ${tenantId}, agendando reconexão padrão:`, cfgErr);
            const attempt = (this.reconnectAttempts.get(tenantId) ?? 0) + 1;
            this.reconnectAttempts.set(tenantId, attempt);
            const backoffMs = Math.min(3000 * Math.pow(3, attempt - 1), 120000);
            setTimeout(() => this.initSession(tenantId), backoffMs);
          }
        } else {
          this.reconnectAttempts.delete(tenantId);
          this.manualQrRetryEligible.delete(tenantId);
          const closeLastError = qrRefsExpired
            ? 'Tempo limite do QR Code expirado sem leitura. Clique em "Conectar / QR" para gerar um novo código.'
            : undefined;
          if (this.connectionId) {
            this.cancelLeaseRecovery();
            await this.stopLease(tenantId, false, closeLastError);
            this.notifyAdditionalConnectionStatus(
              tenantId,
              "disconnected",
              closeLastError !== undefined ? { lastError: closeLastError } : undefined,
            );
          }
          if (qrRefsExpired) {
            console.log(
              `[SessionManager] QR Code expirado sem leitura (408) para tenant ${tenantId}${this.connectionId ? ` (conexão ${this.connectionId})` : ""} — aguardando novo clique manual em "Conectar / QR".`,
            );
          } else if (loggedOut) {
            console.log(`[SessionManager] Sessão encerrada por logout (401) para tenant ${tenantId} — não reconectando.`);
          }
        }
      }
    });

    // Tratar eventos de mensagens recebidas (incluindo logs de chamadas de voz/vídeo)
    sock.ev.on("messages.upsert", async (event: any) => {
      if (this.sessions.get(tenantId) !== sock) return;
      for (const msg of event.messages) {
        const normalized = normalizeInboundCallMessage(msg);
        if (normalized) {
          const msgTsSec = Number(normalized.messageTimestamp || Date.now() / 1000);
          const isRecentFromMe =
            Boolean(normalized.key?.fromMe) &&
            Number.isFinite(msgTsSec) &&
            Date.now() - msgTsSec * 1000 <= 5 * 60_000;
          const treatAsHistorical = event.type !== "notify" && !isRecentFromMe;
          await this.captureInbound(tenantId, normalized, treatAsHistorical).catch(() =>
            console.error("[Baileys] Evento não processado; recuperação pendente."),
          );
        }
      }
    });
    sock.ev.on("messaging-history.set", async (event: any) => {
      if (this.sessions.get(tenantId) !== sock) return;
      if (Array.isArray(event.chats) && event.chats.length > 0) {
        for (const rawChat of event.chats) {
          if (!rawChat?.id || shouldIgnoreJid(rawChat.id)) continue;
          const pnJid =
            typeof rawChat.pnJid === "string" && rawChat.pnJid.endsWith("@s.whatsapp.net")
              ? rawChat.pnJid
              : rawChat.id.endsWith("@s.whatsapp.net")
                ? rawChat.id
                : null;
          this.rememberDirectoryEntry(tenantId, rawChat.id, {
            chatName: rawChat.name || rawChat.displayName || null,
            notifyName: rawChat.notify || null,
            phoneJid: pnJid,
          });
        }
      }
      if (Array.isArray(event.contacts) && event.contacts.length > 0) {
        await handleContactsSync(event.contacts).catch(() =>
          console.warn("[Baileys] Contato do histórico inicial aguardando sincronização."),
        );
      }
      for (const msg of event.messages || []) {
        const normalized = normalizeInboundCallMessage(msg);
        if (normalized)
          await this.captureInbound(tenantId, normalized, true).catch(() =>
            console.error("[Baileys] Falha ao importar histórico; evento preservado."),
          );
      }
    });

    // Tratar eventos de chamadas (Voz e Vídeo) em tempo real do WhatsApp / Baileys
    sock.ev.on("call", async (calls: any[]) => {
      if (this.sessions.get(tenantId) !== sock || !Array.isArray(calls)) return;
      for (const call of calls) {
        try {
          if (!call?.id || !call?.chatId || call.isGroup || shouldIgnoreJid(call.chatId)) continue;
          const callScopeKey = `${connectionScope(tenantId, this.connectionId)}:${call.id}`;
          const existing = this.activeCalls.get(callScopeKey);
          const ownPhonePrefix = sock.user?.id?.split(":")[0]?.split("@")[0] || "";
          const ownLidPrefix = (sock.user as any)?.lid?.split(":")[0]?.split("@")[0] || "";
          const callerPrefix = String(call.from || "").split(":")[0].split("@")[0];
          const inferredFromMe = Boolean(
            (ownPhonePrefix && callerPrefix === ownPhonePrefix) ||
              (ownLidPrefix && callerPrefix === ownLidPrefix) ||
              (call.from && call.chatId && call.from !== call.chatId),
          );
          const state = {
            chatId: call.chatId,
            from: call.from || existing?.from || call.chatId,
            callerPn: call.callerPn || existing?.callerPn,
            isVideo: Boolean(call.isVideo ?? existing?.isVideo),
            fromMe: existing ? existing.fromMe : inferredFromMe,
            offeredAt:
              existing?.offeredAt ||
              (call.date instanceof Date ? call.date.getTime() : Date.now()),
            acceptedAt: existing?.acceptedAt,
          };

          if (call.status === "offer" || call.status === "ringing" || call.status === "preaccept") {
            this.activeCalls.set(callScopeKey, state);
            continue;
          }

          if (call.status === "accept") {
            state.acceptedAt = state.acceptedAt || Date.now();
            this.activeCalls.set(callScopeKey, state);
            continue;
          }

          if (call.status === "terminate" || call.status === "reject" || call.status === "timeout") {
            this.activeCalls.delete(callScopeKey);
            const wasConnected = Boolean(state.acceptedAt);
            const durationSecs = state.acceptedAt
              ? Math.max(1, Math.round((Date.now() - state.acceptedAt) / 1000))
              : 0;
            const callOutcome = wasConnected
              ? 0 // CONNECTED
              : call.status === "reject"
                ? 3 // REJECTED
                : 1; // MISSED

            const syntheticCallMsg = {
              key: {
                id: String(call.id).startsWith("call-") ? String(call.id) : `call-${call.id}`,
                remoteJid: state.chatId,
                remoteJidAlt: state.callerPn,
                fromMe: state.fromMe,
              },
              messageTimestamp: Math.floor(
                (call.date instanceof Date ? call.date.getTime() : Date.now()) / 1000,
              ),
              message: {
                callLogMesssage: {
                  isVideo: state.isVideo,
                  callOutcome,
                  durationSecs,
                },
              },
            };

            await this.captureInbound(tenantId, syntheticCallMsg, Boolean(call.offline)).catch(() =>
              console.error("[Baileys/Call] Falha ao registrar evento de ligação do WhatsApp."),
            );
          }
        } catch (callErr) {
          console.error("[Baileys/Call] Erro ao processar evento de chamada:", callErr);
        }
      }
    });

    // Tratar eventos de atualização de presença (cliente digitando / gravando áudio)
    sock.ev.on("presence.update", (data: any) => {
      if (data && data.id) {
        if (this.connectionId) {
          const connectionId = this.connectionId;
          void findConnectionContact(db, tenantId, connectionId, data.id).then(async (contact) => {
            if (!contact) return;
            const [conversation] = await db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.tenantId, tenantId), eq(conversations.contactId, contact.id), eq(conversations.whatsappConnectionId, connectionId))).limit(1);
            if (conversation) this.notify(tenantId, { type: "presence_update", conversationId: conversation.id, id: data.id, presences: data.presences || {} });
          }).catch(() => {});
          return;
        }
        console.log(`[Baileys Presence Event] id: ${data.id}, presences:`, JSON.stringify(data.presences));
        this.notify(tenantId, {
          type: "presence_update",
          id: data.id,
          presences: data.presences || {},
        });
      }
    });

    // Tratar eventos de contatos sincronizados ou atualizados (mapeia LIDs para telefones reais)
    const handleContactsSync = async (contactsList: any[]) => {
      console.log(`[Baileys Contacts] Sincronizando/Atualizando ${contactsList.length} contatos para o tenant ${tenantId}`);
      for (const rawContact of contactsList) {
        const jid = rawContact?.id;
        if (!jid || shouldIgnoreJid(jid)) {
          if (jid) console.log(`[Baileys Contacts] JID ignorado (${ignoreReason(jid)}): ${jid}`);
          continue;
        }
        let resolvedSyncPhoneJid: string | undefined = jid.endsWith("@s.whatsapp.net")
          ? jid
          : typeof rawContact.phoneNumber === "string" && rawContact.phoneNumber.endsWith("@s.whatsapp.net")
            ? rawContact.phoneNumber
            : typeof rawContact.phoneNumber === "string" && rawContact.phoneNumber.trim()
              ? `${rawContact.phoneNumber.trim().replace(/\D/g, "")}@s.whatsapp.net`
              : rawContact.pnJid || rawContact.jidAlt || undefined;
        if (!resolvedSyncPhoneJid?.endsWith("@s.whatsapp.net") && jid.endsWith("@lid")) {
          try {
            const mapped = await sock.signalRepository?.lidMapping?.getPNForLID?.(jid);
            if (mapped?.endsWith("@s.whatsapp.net")) resolvedSyncPhoneJid = mapped;
          } catch {}
        }
        this.rememberDirectoryEntry(tenantId, jid, {
          agendaName: rawContact.name || null,
          verifiedName: rawContact.verifiedName || null,
          notifyName: rawContact.notify || null,
          phoneJid: resolvedSyncPhoneJid?.endsWith("@s.whatsapp.net") ? resolvedSyncPhoneJid : null,
        });

        if (this.connectionId) {
          const bestAlias = pickWhatsappContactDisplayName([
            rawContact.name,
            rawContact.verifiedName,
            rawContact.notify,
          ]);
          await syncConnectionContact(
            tenantId,
            this.connectionId,
            jid,
            resolvedSyncPhoneJid,
            bestAlias || rawContact.name || rawContact.verifiedName || rawContact.notify,
          )
            .then((synced) => {
              if (synced?.updatedName) {
                this.notify(tenantId, {
                  type: "contact_updated",
                  contactId: synced.contactId,
                  contact: { id: synced.contactId, name: synced.updatedName },
                });
              }
            })
            .catch(() =>
              console.error("[WhatsApp] Contato da conexão adicional aguardando sincronização."),
            );
          continue;
        }

        // Verifica se há JID alternativo ou número de telefone explícito
        const phoneJid =
          resolvedSyncPhoneJid && resolvedSyncPhoneJid.endsWith("@s.whatsapp.net")
            ? resolvedSyncPhoneJid
            : jid;
        const isResolved = !phoneJid.endsWith("@lid");

        // Extrai o número limpo
        let phone = phoneJid.split("@")[0];
        if (phone.includes("-")) phone = phone.split("-")[0];
        if (phone.includes(":")) phone = phone.split(":")[0];
        const canonicalSyncPhone = isResolved ? normalizeCanonicalPhone(phone) || phone : phone;

        const preferredName = pickWhatsappContactDisplayName(
          [rawContact.name, rawContact.verifiedName, rawContact.notify],
          canonicalSyncPhone,
        );
        const name = preferredName || `Contato (${jid.split("@")[0]})`;

        try {
          // Busca se o contato já existe no banco — PRIMEIRO pelo JID, depois pelo phone.
          let contact = await db.query.contacts.findFirst({
            where: (contactsTable, { eq: dEq, and: dAnd, or: dOr }) =>
              dAnd(
                dEq(contactsTable.tenantId, tenantId),
                dOr(
                  dEq(contactsTable.whatsappJid, jid),
                  dEq(contactsTable.phone, canonicalSyncPhone),
                  dEq(contactsTable.phone, phone),
                ),
              ),
          });

          if (!contact && phone.length >= 8) {
            [contact] = await db
              .select()
              .from(contacts)
              .where(
                and(
                  eq(contacts.tenantId, tenantId),
                  or(
                    sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${phone}`,
                    sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${canonicalSyncPhone}`,
                  ),
                ),
              )
              .limit(1);
          }

          if (!contact) {
            const contactId = `c-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
            await db.insert(contacts).values({
              id: contactId,
              tenantId,
              name,
              phone: isResolved ? canonicalSyncPhone : phone,
              whatsappJid: jid,
              mainChannel: "whatsapp",
              avatar: rawContact.imgUrl || null,
              tags: [],
              createdAt: new Date(),
            });
          } else {
            // Contato existe — atualizar JID, phone e auto-curar nome se era apenas número/placeholder
            const updates: any = {};

            if (contact.whatsappJid !== jid && isResolved) {
              updates.whatsappJid = jid;
            }

            if (!this.connectionId && contact.phone !== canonicalSyncPhone && isResolved) {
              updates.phone = canonicalSyncPhone;
            }

            if (
              preferredName &&
              isPlaceholderOrPhoneContactName(contact.name, contact.phone || canonicalSyncPhone)
            ) {
              updates.name = preferredName;
            }

            if (Object.keys(updates).length > 0) {
              await db
                .update(contacts)
                .set(updates)
                .where(and(eq(contacts.id, contact.id), eq(contacts.tenantId, tenantId)));
              if (updates.name) {
                this.notify(tenantId, {
                  type: "contact_updated",
                  contactId: contact.id,
                  contact: {
                    id: contact.id,
                    name: updates.name,
                    phone: updates.phone ?? contact.phone,
                  },
                });
              }
            }
          }
        } catch (e: any) {
          console.error(`[Baileys Contacts] Erro ao sincronizar contato ${jid}:`, e.message);
        }
      }
    };

    const handleChatsSync = (chatsList: any[]) => {
      if (!Array.isArray(chatsList)) return;
      for (const rawChat of chatsList) {
        if (!rawChat?.id || shouldIgnoreJid(rawChat.id)) continue;
        const pnJid =
          typeof rawChat.pnJid === "string" && rawChat.pnJid.endsWith("@s.whatsapp.net")
            ? rawChat.pnJid
            : rawChat.id.endsWith("@s.whatsapp.net")
              ? rawChat.id
              : null;
        this.rememberDirectoryEntry(tenantId, rawChat.id, {
          chatName: rawChat.name || rawChat.displayName || null,
          notifyName: rawChat.notify || null,
          phoneJid: pnJid,
        });
      }
    };

    sock.ev.on("contacts.upsert", handleContactsSync);
    sock.ev.on("contacts.update", handleContactsSync);
    sock.ev.on("chats.upsert", handleChatsSync);
    sock.ev.on("chats.update", handleChatsSync);

    return sock;
  }

  /**
   * Pausa a sessão Baileys (fecha socket) SEM dar logout e SEM limpar as credenciais/chaves do banco.
   * Usado na troca de canal para Meta, permitindo retorno posterior a Baileys sem re-leitura de QR Code.
   */
  public async pauseSession(tenantId: string, reason: "manual" | "ownership-loss" = "manual") {
    if (reason === "manual") this.cancelLeaseRecovery();
    const sock = this.sessions.get(tenantId);
    if (sock) {
      this.sessions.delete(tenantId);
      try {
        sock.end(undefined);
      } catch (e) {
        console.error(`[SessionManager] Erro ao fechar conexão socket para pausa no tenant '${tenantId}':`, e);
      }
    }

    this.sessionStatuses.set(tenantId, "disconnected");
    this.sessionQrs.delete(tenantId);
    this.notify(tenantId, { type: "status", status: "disconnected" });

    // Sem posse ativa (ownership-loss ou lease ainda não adquirido), não gravar no DB
    // para não sobrescrever a instância proprietária nem disparar erro falso de posse.
    if (reason === "ownership-loss" || (this.connectionId && !this.leaseToken)) {
      return;
    }

    try {
      await this.updateConfig(tenantId, {
          baileysSessionStatus: "disconnected", 
          updatedAt: new Date() 
        });
    } catch (e) {
      console.error(`[SessionManager] Erro ao atualizar status para disconnected no DB (pausa) no tenant '${tenantId}':`, e);
    }
  }

  public async disconnectSession(tenantId: string) {
    this.cancelLeaseRecovery();
    this.manualQrRetryEligible.delete(tenantId);
    const sock = this.sessions.get(tenantId);
    if (sock) {
      this.sessions.delete(tenantId);
      try {
        await sock.logout();
      } catch (e) {
        console.error("Erro ao dar logout no socket:", e);
      }
      try {
        sock.end(undefined);
      } catch (e) {
        console.error("Erro ao fechar conexão:", e);
      }
    }

    this.sessionStatuses.set(tenantId, "disconnected");
    this.sessionQrs.delete(tenantId);
    this.notify(tenantId, { type: "status", status: "disconnected" });

    // Atualizar no banco e deletar chaves
    if (this.connectionId) {
      await this.stopLease(tenantId, true, null);
      this.notifyAdditionalConnectionStatus(tenantId, "disconnected", { lastError: null });
      return;
    }
    try {
      await this.updateConfig(tenantId, {
          baileysSessionStatus: "disconnected", 
          baileysPairedPhone: null,
          baileysAuthKeys: null,
          updatedAt: new Date() 
        });
    } catch (e) {
      console.error("Erro ao limpar dados de sessão no DB:", e);
    }
  }

  private async captureInbound(tenantId: string, rawMsg: any, historical = false) {
    if (!rawMsg.key?.id || !rawMsg.key?.remoteJid || shouldIgnoreJid(rawMsg.key.remoteJid)) return;
    if (this.isOwnAccountJid(tenantId, rawMsg.key.remoteJid)) return;
    const rawAltCandidate =
      rawMsg.key.remoteJidAlt && !this.isOwnAccountJid(tenantId, rawMsg.key.remoteJidAlt)
        ? String(rawMsg.key.remoteJidAlt)
        : undefined;
    const wire = proto.WebMessageInfo.toObject(proto.WebMessageInfo.fromObject(rawMsg), {
      bytes: String,
      longs: String,
    });
    const timestamp = Number(wire.messageTimestamp || Date.now() / 1000);
    historical ||= Date.now() - timestamp * 1000 > 5 * 60_000;
    const activeFromMe = Boolean(rawMsg.key.fromMe) && !historical;
    if (this.connectionId) {
      if (!(await this.ensureConnectionOwnership(tenantId))) return;
      let phoneJid = rawMsg.key.remoteJid.endsWith("@s.whatsapp.net")
        ? rawMsg.key.remoteJid
        : rawAltCandidate?.endsWith("@s.whatsapp.net")
          ? rawAltCandidate
          : undefined;
      if (!phoneJid?.endsWith("@s.whatsapp.net")) {
        phoneJid = await this.getSession(tenantId)?.signalRepository?.lidMapping?.getPNForLID?.(
          rawMsg.key.remoteJid,
        );
      }
      const phone = phoneJid?.endsWith("@s.whatsapp.net")
        ? phoneJid.split("@")[0].split(":")[0]
        : undefined;
      if (
        !(await captureConnectionPeer(tenantId, this.connectionId, rawMsg.key.remoteJid, phone, {
          activeFromMe,
        }))
      )
        return;
    }
    if (rawAltCandidate) (wire as any).__remoteJidAlt = rawAltCandidate;
    const externalEventId = baileysEventId(tenantId, this.connectionId, rawMsg.key);
    const id = "inb_b_" + createHash("sha256").update(externalEventId).digest("hex");
    await db
      .insert(pendingInbounds)
      .values({
        id,
        tenantId,
        provider: "baileys",
        whatsappConnectionId: this.connectionId,
        externalEventId,
        status: "pending",
        attempts: 0,
        nextRetryAt: new Date(),
        payload: {
          kind: "baileys_message",
          connectionId: this.connectionId,
          message: wire,
          historical,
          remoteJidAlt: rawAltCandidate || null,
        },
      })
      .onConflictDoNothing();
    return this.recoverInbound(tenantId, wire, historical);
  }

  public async recoverInbound(tenantId: string, wire: any, historical?: boolean) {
    const externalEventId = baileysEventId(tenantId, this.connectionId, wire.key);
    const processEvent = () => db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}),hashtext(${externalEventId}))`,
      );
      const [event] = await tx
        .select()
        .from(pendingInbounds)
        .where(
          and(
            eq(pendingInbounds.tenantId, tenantId),
            eq(pendingInbounds.externalEventId, externalEventId),
          ),
        );
      if (!event || event.status === "processed") return;
      const [existing] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.tenantId, tenantId),
            this.connectionId ? eq(messages.whatsappConnectionId, this.connectionId) : isNull(messages.whatsappConnectionId),
            this.connectionId ? eq(messages.externalId, externalEventId) : or(eq(messages.externalId, externalEventId), eq(messages.externalId, wire.key.id), eq(messages.id, wire.key.id)),
          ),
        )
        .limit(1);
      if (!existing) {
        const raw: any = proto.WebMessageInfo.fromObject(wire);
        const restoredAlt =
          wire.__remoteJidAlt ||
          (event.payload as any)?.remoteJidAlt ||
          wire.key?.remoteJidAlt ||
          null;
        if (restoredAlt && raw.key) {
          raw.key.remoteJidAlt = restoredAlt;
        }
        raw.__historical = historical ?? Boolean((event.payload as any).historical);
        raw.__externalEventId = externalEventId;
        raw.__localMessageId =
          "msg_b_" + createHash("sha256").update(externalEventId).digest("hex");
        // Serializa efeitos de mensagens do mesmo contato, inclusive histórico e notificações.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}),hashtext(${connectionScope(tenantId, this.connectionId) + wire.key.remoteJid}))`,
        );
        await this.handleIncomingMessage(tenantId, raw, tx);
      }
      await tx
        .update(pendingInbounds)
        .set({ status: "processed", processedAt: new Date(), errorMessage: null })
        .where(and(eq(pendingInbounds.tenantId, tenantId), eq(pendingInbounds.id, event.id)));
    });
    if (!this.connectionId) { await processEvent(); return; }
    const buffered = { tenantId, events: [] as SessionEvent[], active: true };
    try { await this.notifications.run(buffered, processEvent); }
    finally { buffered.active = false; }
    for (const event of buffered.events) this.notify(tenantId, event);
  }

  private async handleIncomingMessage(tenantId: string, rawMsg: any, db: SessionTransaction) {
    const jid = rawMsg.key.remoteJid;
    if (!jid) return;

    // ── FILTRO DE GRUPOS / STATUS / BROADCAST (primeira checagem — antes de qualquer I/O) ──
    // Rejeita grupos (@g.us), status do WhatsApp, listas de transmissão e canais.
    // Este return precisa ser o PRIMEIRO para evitar download de mídia, criação de
    // contato/conversa, disparo do SLA engine e ativação da Valentina SDR desnecessariamente.
    if (shouldIgnoreJid(jid)) {
      console.log(`[Baileys] Mensagem ignorada — ${ignoreReason(jid)} — JID: ${jid}`);
      return;
    }
    // ── FIM FILTRO ───────────────────────────────────────────────────────────────────────────

    const sock = this.sessions.get(tenantId);

    // O WhatsApp pode entregar o cliente pelo LID mesmo quando a conversa foi criada pelo telefone.
    let resolvedPhoneJid = jid;
    if (jid.endsWith("@lid")) {
      const altJid =
        rawMsg.key?.remoteJidAlt && !this.isOwnAccountJid(tenantId, rawMsg.key.remoteJidAlt)
          ? rawMsg.key.remoteJidAlt
          : null;
      const pnJidCandidate =
        rawMsg.pnJid && !this.isOwnAccountJid(tenantId, rawMsg.pnJid) ? rawMsg.pnJid : null;
      const senderPnCandidate =
        !rawMsg.key?.fromMe && rawMsg.senderPn && !this.isOwnAccountJid(tenantId, rawMsg.senderPn)
          ? rawMsg.senderPn
          : null;
      if (altJid && typeof altJid === "string" && altJid.endsWith("@s.whatsapp.net")) {
        resolvedPhoneJid = altJid;
      } else if (pnJidCandidate && typeof pnJidCandidate === "string" && pnJidCandidate.endsWith("@s.whatsapp.net")) {
        resolvedPhoneJid = pnJidCandidate;
      } else if (senderPnCandidate && typeof senderPnCandidate === "string" && senderPnCandidate.endsWith("@s.whatsapp.net")) {
        resolvedPhoneJid = senderPnCandidate;
      } else if (sock) {
        try {
          const mappedPhoneJid = await sock.signalRepository?.lidMapping?.getPNForLID?.(jid);
          if (mappedPhoneJid?.endsWith("@s.whatsapp.net") && !this.isOwnAccountJid(tenantId, mappedPhoneJid)) {
            resolvedPhoneJid = mappedPhoneJid;
          }
        } catch (error) {
          console.warn(`[Baileys] Não foi possível resolver LID para tenant ${tenantId}:`, error);
        }
      }
      if (resolvedPhoneJid.endsWith("@lid")) {
        const cachedDir = this.contactDirectory.get(tenantId)?.get(this.normalizeDirectoryJid(jid) || "");
        if (cachedDir?.phoneJid?.endsWith("@s.whatsapp.net")) {
          resolvedPhoneJid = cachedDir.phoneJid;
        }
      }
    }

    // Extrai o número de telefone limpo (removendo sufixos de grupo e multi-device)
    let phone = resolvedPhoneJid.split("@")[0];
    if (phone.includes("-")) {
      phone = phone.split("-")[0];
    }
    if (phone.includes(":")) {
      phone = phone.split(":")[0];
    }

    if (!rawMsg.key?.fromMe && rawMsg.pushName) {
      this.rememberDirectoryEntry(tenantId, jid, {
        notifyName: rawMsg.pushName,
        phoneJid: resolvedPhoneJid.endsWith("@s.whatsapp.net") ? resolvedPhoneJid : null,
      });
    }

    const preliminaryDirName = this.lookupDirectoryName(
      tenantId,
      [jid, resolvedPhoneJid],
      phone,
    );
    const preliminaryPushName = !rawMsg.key?.fromMe ? rawMsg.pushName : null;
    let preferredContactName = pickWhatsappContactDisplayName(
      [preliminaryDirName, preliminaryPushName],
      phone,
    );
    let name = preferredContactName || `Cliente (${phone})`;
    const messageId = rawMsg.__localMessageId || rawMsg.key.id;
    const eventTime = new Date(Number(rawMsg.messageTimestamp || Date.now() / 1000) * 1000);

    // Cache em disco é opcional; o banco preserva os bytes recebidos.
    const mediaDir = path.join(process.cwd(), "media");

    const messageType = Object.keys(rawMsg.message || {})[0];
    const isMedia = ["imageMessage", "videoMessage", "audioMessage", "documentMessage", "stickerMessage"].includes(messageType) ||
                    rawMsg.message?.viewOnceMessage?.message?.imageMessage ||
                    rawMsg.message?.viewOnceMessage?.message?.videoMessage ||
                    rawMsg.message?.viewOnceMessageV2?.message?.imageMessage ||
                    rawMsg.message?.viewOnceMessageV2?.message?.videoMessage;

    // Obter texto representativo da mensagem (incluindo tratamento de mídias e chamadas de voz/vídeo)
    const callDetails = extractWhatsappCallDetails(rawMsg, !!rawMsg.key?.fromMe);
    let text = "[Mídia/Outro]";
    if (callDetails) {
      text = callDetails.text;
    } else if (rawMsg.message) {
      if (rawMsg.message.conversation) {
        text = rawMsg.message.conversation;
      } else if (rawMsg.message.extendedTextMessage?.text) {
        text = rawMsg.message.extendedTextMessage.text;
      } else if (rawMsg.message.imageMessage) {
        text = "📷 Foto";
      } else if (rawMsg.message.videoMessage) {
        text = "🎥 Vídeo";
      } else if (rawMsg.message.audioMessage) {
        text = "🎵 Áudio/Mensagem de voz";
      } else if (rawMsg.message.documentMessage) {
        const docTitle = rawMsg.message.documentMessage.fileName || rawMsg.message.documentMessage.title || "Documento";
        text = `📄 Documento: ${docTitle}`;
      } else if (rawMsg.message.stickerMessage) {
        text = "💟 Figurinha";
      } else if (rawMsg.message.viewOnceMessage?.message?.imageMessage || rawMsg.message.viewOnceMessageV2?.message?.imageMessage) {
        text = "📷 Foto (Visualização única)";
      } else if (rawMsg.message.viewOnceMessage?.message?.videoMessage || rawMsg.message.viewOnceMessageV2?.message?.videoMessage) {
        text = "🎥 Vídeo (Visualização única)";
      }
    }

    // Extrair informações de resposta (quoted/citar)
    const contextInfo = rawMsg.message?.extendedTextMessage?.contextInfo ||
                        rawMsg.message?.imageMessage?.contextInfo ||
                        rawMsg.message?.videoMessage?.contextInfo ||
                        rawMsg.message?.audioMessage?.contextInfo ||
                        rawMsg.message?.documentMessage?.contextInfo ||
                        rawMsg.message?.stickerMessage?.contextInfo;

    let quotedMessageId: string | null = null;
    let quotedMessageSender: string | null = null;
    let quotedMessageContent: string | null = null;

    if (contextInfo?.quotedMessage) {
      quotedMessageId = contextInfo.stanzaId || null;
      
      const qMsg = contextInfo.quotedMessage;
      quotedMessageContent = qMsg.conversation ||
                             qMsg.extendedTextMessage?.text ||
                             qMsg.imageMessage?.caption ||
                             qMsg.videoMessage?.caption ||
                             (qMsg.imageMessage ? "📷 Foto" : null) ||
                             (qMsg.videoMessage ? "🎥 Vídeo" : null) ||
                             (qMsg.audioMessage ? "🎵 Áudio/Mensagem de voz" : null) ||
                             (qMsg.documentMessage ? "📄 Documento" : null) ||
                             (qMsg.stickerMessage ? "💟 Figurinha" : null) ||
                             "Mensagem";

      // 1. Tentar buscar a mensagem no banco pelo ID para descobrir o autor real
      let foundQuotedMsg = null;
      if (quotedMessageId && !this.connectionId) {
        try {
          foundQuotedMsg = await db.query.messages.findFirst({
            where: (t, { eq: dEq, and: dAnd, or: dOr }) =>
              dAnd(
                dEq(t.tenantId, tenantId), isNull(t.whatsappConnectionId),
                dOr(
                  dEq(t.id, quotedMessageId as string),
                  dEq(t.externalId, quotedMessageId as string)
                )
              )
          });
        } catch (e) {
          console.error("Erro ao buscar mensagem citada no DB:", e);
        }
      }

      if (foundQuotedMsg) {
        if (foundQuotedMsg.senderType === "agent") {
          quotedMessageSender = "Você";
        } else {
          // É do cliente, usar o nome da conversa/contato salvo
          quotedMessageSender = foundQuotedMsg.senderName || "Contato";
        }
      } else {
        // Fallback: usar o participante do contextInfo
        if (contextInfo.participant) {
          const cleanParticipant = contextInfo.participant.split("@")[0].split(":")[0];
          const cleanBot = sock?.user?.id ? sock.user.id.split("@")[0].split(":")[0] : null;
          if (cleanBot && cleanParticipant === cleanBot) {
            quotedMessageSender = "Você";
          } else {
            try {
              const quotedContact = await db.query.contacts.findFirst({
                where: (t, { eq: dEq, and: dAnd }) => dAnd(dEq(t.tenantId, tenantId), dEq(t.phone, cleanParticipant))
              });
              quotedMessageSender = quotedContact ? quotedContact.name : `+${cleanParticipant}`;
            } catch {
              quotedMessageSender = `+${cleanParticipant}`;
            }
          }
        } else {
          quotedMessageSender = "Você"; // Se não especificado, geralmente é do bot
        }
      }
    }

    // Se for mídia, tentar fazer o download físico
    let downloadedAudioBuffer: Buffer | null = null;
    let downloadedAudioMime = "audio/ogg";
    if (isMedia) {
      try {
        console.log(`Baixando mídia para a mensagem ${messageId}...`);
        if (!sock) throw new Error("Sessão indisponível para recuperar mídia; evento preservado.");
        if (sock) {
          const buffer = await downloadMediaMessage(
            rawMsg,
            "buffer",
            {},
            { 
              logger: pino({ level: "silent" }), 
              reuploadRequest: sock.updateMediaMessage 
            }
          );

          if (!buffer?.length) throw new Error("Download de mídia vazio; evento preservado.");
          if (buffer) {

            // Identificar mimetype e formatar tag de mídia
            // Extrair legenda da mídia se houver
            const rawCaption = (
              rawMsg.message?.imageMessage?.caption ||
              rawMsg.message?.videoMessage?.caption ||
              rawMsg.message?.documentMessage?.caption ||
              rawMsg.message?.viewOnceMessage?.message?.imageMessage?.caption ||
              rawMsg.message?.viewOnceMessage?.message?.videoMessage?.caption ||
              rawMsg.message?.viewOnceMessageV2?.message?.imageMessage?.caption ||
              rawMsg.message?.viewOnceMessageV2?.message?.videoMessage?.caption ||
              ""
            ).trim();

            let mime = "application/octet-stream";
            let fileName: string | undefined = undefined;
            if (rawMsg.message.imageMessage) {
              mime = rawMsg.message.imageMessage.mimetype || "image/jpeg";
              text = `[MEDIA:image]${messageId}` + (rawCaption ? `\n${rawCaption}` : "");
            } else if (rawMsg.message.videoMessage) {
              mime = rawMsg.message.videoMessage.mimetype || "video/mp4";
              text = `[MEDIA:video]${messageId}` + (rawCaption ? `\n${rawCaption}` : "");
            } else if (rawMsg.message.audioMessage) {
              mime = rawMsg.message.audioMessage.mimetype || "audio/ogg";
              text = `[MEDIA:audio]${messageId}` + (rawCaption ? `\n${rawCaption}` : "");
              downloadedAudioBuffer = buffer;
              downloadedAudioMime = mime;
            } else if (rawMsg.message.documentMessage) {
              mime = rawMsg.message.documentMessage.mimetype || "application/octet-stream";
              fileName = rawMsg.message.documentMessage.fileName || rawMsg.message.documentMessage.title || "documento";
              text = `[MEDIA:document]${messageId}:${fileName}` + (rawCaption ? `\n${rawCaption}` : "");
            } else if (rawMsg.message.stickerMessage) {
              mime = rawMsg.message.stickerMessage.mimetype || "image/webp";
              text = `[MEDIA:sticker]${messageId}`;
            } else {
              const viewOnceMsg = rawMsg.message.viewOnceMessage?.message || rawMsg.message.viewOnceMessageV2?.message;
              if (viewOnceMsg?.imageMessage) {
                mime = viewOnceMsg.imageMessage.mimetype || "image/jpeg";
                text = `[MEDIA:image]${messageId}` + (rawCaption ? `\n${rawCaption}` : "");
              } else if (viewOnceMsg?.videoMessage) {
                mime = viewOnceMsg.videoMessage.mimetype || "video/mp4";
                text = `[MEDIA:video]${messageId}` + (rawCaption ? `\n${rawCaption}` : "");
              }
            }

            // Persistir a mídia permanentemente no Object Storage (ou fallback PostgreSQL Base64)
            const storage = await prepareMediaFileStorage({
              tenantId,
              buffer,
              mimeType: mime,
              fileName: fileName || null,
            });
            await db.insert(mediaFiles).values({
              id: messageId,
              tenantId,
              fileName: fileName || null,
              mimeType: mime,
              fileSize: storage.fileSize,
              base64Data: storage.base64Data,
              storageProvider: storage.storageProvider,
              storageKey: storage.storageKey,
              sha256: storage.sha256,
              createdAt: new Date(),
            }).onConflictDoNothing();
            console.log(`Mídia ${messageId} persistida (${storage.storageProvider}) com sucesso!`);
            if (storage.storageProvider !== "s3_bucket") {
              try {
                fs.mkdirSync(mediaDir, { recursive: true });
                fs.writeFileSync(path.join(mediaDir, messageId), buffer);
                fs.writeFileSync(path.join(mediaDir, `${messageId}.mime`), mime);
              } catch {
                console.warn(`[Baileys] Cache local indisponível; mídia ${messageId} preservada no banco.`);
              }
            }
          }
        }
      } catch (err) {
        throw err; // Não confirmar o evento antes de preservar os bytes.
      }
    }

    console.log(`[Baileys] Mensagem recebida no tenant ${tenantId}`);

    try {
      // 1. Garantir que o contato existe no banco
      // Com PN resolvido, prioriza o contato da conversa já aberta. O mesmo número
      // pode estar salvo com ou sem DDI; buscar primeiro pelo LID criaria outra conversa.
      let contact: typeof contacts.$inferSelect | undefined;
      let matchedPhone: ContactPhoneItem | null = null;
      if (this.connectionId) contact = await findConnectionContact(db, tenantId, this.connectionId, jid, resolvedPhoneJid.endsWith("@s.whatsapp.net") ? phone : undefined);
      if (!this.connectionId && !jid.endsWith("@lid")) {
        contact = await db.query.contacts.findFirst({
          where: (table, { eq: dEq, and: dAnd }) =>
            dAnd(dEq(table.tenantId, tenantId), dEq(table.whatsappJid, jid))
        });
      }
      if (resolvedPhoneJid.endsWith("@s.whatsapp.net") && typeof findContactByAnyPhone === "function") {
        const foundAny = await findContactByAnyPhone(db, tenantId, phone).catch(() => null);
        if (foundAny?.contact) {
          if (!contact) contact = foundAny.contact;
          if (contact.id === foundAny.contact.id) matchedPhone = foundAny.matchedPhone;
        }
      }
      const phoneVariants = resolvedPhoneJid.endsWith("@s.whatsapp.net")
        ? phoneIdentityVariants(phone)
        : [];
      if (!this.connectionId && !contact && phoneVariants.length > 0) {
        const matchingContacts = await db.select().from(contacts)
          .where(and(
            eq(contacts.tenantId, tenantId),
            or(...phoneVariants.map((candidate) =>
              sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') = ${candidate}`
            ))
          ));
        if (matchingContacts.length > 0) {
          const [activeConversation] = await db.select({ contactId: conversations.contactId })
            .from(conversations)
            .where(and(
              eq(conversations.tenantId, tenantId),
              isNull(conversations.whatsappConnectionId),
              notLike(conversations.id, "conv-lc-%"),
              inArray(conversations.contactId, matchingContacts.map((item) => item.id))
            ))
            .orderBy(desc(conversations.lastMessageTime))
            .limit(1);
          contact = matchingContacts.find((item) => item.id === activeConversation?.contactId)
            || matchingContacts.find((item) => item.whatsappJid === jid)
            || matchingContacts[0];
        }
      }

      if (!this.connectionId && !contact) {
        contact = await db.query.contacts.findFirst({
          where: (table, { eq: dEq, and: dAnd }) =>
            dAnd(dEq(table.tenantId, tenantId), dEq(table.whatsappJid, jid))
        });
      }

      const contactId = contact?.id || `c-${Date.now()}`;
      const profilePicUrl = contact?.avatar || "";
      console.log(`[Baileys Inbound] tenant=${tenantId} jidType=${jid.endsWith("@lid") ? "lid" : "phone"} pnResolved=${resolvedPhoneJid !== jid} contactId=${contactId} existing=${!!contact}`);

      const canonicalPhone = normalizeCanonicalPhone(phone) || phone;
      const isSecondaryMatchedPhone = Boolean(matchedPhone && !matchedPhone.isPrimary);
      const canonicalPhoneJid = resolvedPhoneJid.endsWith("@s.whatsapp.net")
        ? `${canonicalPhone}@s.whatsapp.net`
        : null;
      const dirNameAfterCanonical = this.lookupDirectoryName(
        tenantId,
        [jid, resolvedPhoneJid, canonicalPhoneJid],
        canonicalPhone,
      );
      const identityAlias =
        this.connectionId && typeof resolveConnectionIdentityAlias === "function"
          ? await resolveConnectionIdentityAlias(
              db,
              tenantId,
              this.connectionId,
              [jid, resolvedPhoneJid, ...(canonicalPhoneJid ? [canonicalPhoneJid] : [])],
              canonicalPhone,
            ).catch(() => null)
          : null;
      preferredContactName = pickWhatsappContactDisplayName(
        [dirNameAfterCanonical, identityAlias, !rawMsg.key?.fromMe ? rawMsg.pushName : null],
        canonicalPhone,
      );
      name = preferredContactName || `Cliente (${phone})`;

      if (!contact) {
        // Criar contato se não existir (inicialmente sem foto para velocidade máxima)
        await db.insert(contacts).values({
          id: contactId,
          tenantId,
          name,
          phone: resolvedPhoneJid.endsWith("@s.whatsapp.net") ? canonicalPhone : null,
          whatsappJid: this.connectionId ? null : jid, // Scoped identities for personal transports
          mainChannel: "whatsapp",
          avatar: null,
          tags: [],
          createdAt: new Date(),
        });
      } else {
        const updates: any = {};
        if (!this.connectionId && !contact.whatsappJid && !isSecondaryMatchedPhone) {
          updates.whatsappJid = jid;
        }

        // Se o telefone salvo era o LID (que não foi resolvido) ou estava corrompido e agora conseguimos resolver o número real (apenas no telefone principal)
        const isResolved = !resolvedPhoneJid.endsWith("@lid");
        if (!this.connectionId && !isSecondaryMatchedPhone && contact.phone !== canonicalPhone && isResolved) {
          updates.phone = canonicalPhone;
        }

        if (
          preferredContactName &&
          isPlaceholderOrPhoneContactName(contact.name, contact.phone || canonicalPhone)
        ) {
          updates.name = preferredContactName;
        }

        if (Object.keys(updates).length > 0) {
          await db.update(contacts)
            .set(updates)
            .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
          const updatedContact: typeof contacts.$inferSelect = { ...contact, ...updates };
          contact = updatedContact;
          if (updates.name) {
            this.notify(tenantId, {
              type: "contact_updated",
              contactId,
              contact: {
                id: contactId,
                name: updates.name,
                phone: updates.phone ?? updatedContact.phone,
              },
            });
          }
        }
      }

      if (!matchedPhone && resolvedPhoneJid.endsWith("@s.whatsapp.net") && typeof resolveOrEnsureContactPhoneRow === "function") {
        matchedPhone = await resolveOrEnsureContactPhoneRow(db, tenantId, contactId, {
          phone: canonicalPhone,
        }).catch(() => null);
      }

      if (this.connectionId) {
        await bindConnectionIdentity(
          db,
          tenantId,
          this.connectionId,
          contactId,
          jid,
          preferredContactName || undefined,
        );
        if (resolvedPhoneJid.endsWith("@s.whatsapp.net") && resolvedPhoneJid !== jid) {
          await bindConnectionIdentity(
            db,
            tenantId,
            this.connectionId,
            contactId,
            resolvedPhoneJid,
            preferredContactName || undefined,
          );
        }
        if (rawMsg.key?.fromMe && !rawMsg.__historical) {
          await db
            .insert(whatsappConnectionContacts)
            .values({
              id: `wcc-${createHash("sha256")
                .update(`${tenantId}:${this.connectionId}:${contactId}`)
                .digest("hex")
                .slice(0, 28)}`,
              tenantId,
              connectionId: this.connectionId,
              contactId,
            })
            .onConflictDoNothing();
        }
      }

      // Buscar foto de perfil em background (sem await para não atrasar o processamento de mensagens!)
      if (!this.connectionId && jid && (!contact || !contact.avatar)) {
        const sock = this.sessions.get(tenantId);
        if (sock) {
          // Monta lista de JIDs a tentar em ordem de preferência
          const cleanPhone = normalizeCanonicalPhone(phone);
          const jidsToTry: string[] = [
            jid,                                          // JID real (pode ser @lid ou @s.whatsapp.net)
            `${cleanPhone}@s.whatsapp.net`,               // phone canônico
          ];
          // Se começa com 55 (Brasil), tenta a variação com ou sem o 9º dígito
          if (cleanPhone.startsWith("55")) {
            const ddd = cleanPhone.slice(2, 4);
            const rest = cleanPhone.slice(4);
            if (rest.length === 9 && rest.startsWith("9")) {
              // 9-digit -> tenta também o de 8 dígitos
              jidsToTry.push(`55${ddd}${rest.slice(1)}@s.whatsapp.net`);
            } else if (rest.length === 8) {
              // 8-digit -> tenta também o de 9 dígitos
              jidsToTry.push(`55${ddd}9${rest}@s.whatsapp.net`);
            }
          }

          const tryGetPic = async (): Promise<string | undefined> => {
            for (const tryJid of jidsToTry) {
              try {
                const url = await sock.profilePictureUrl(tryJid, "preview")
                  .catch(() => sock.profilePictureUrl(tryJid, "image"));
                if (url) {
                  console.log(`[Baileys] Foto obtida para ${phone} via JID: ${tryJid}`);
                  return url;
                }
              } catch { /* tenta próximo */ }
            }
            return undefined;
          };

          tryGetPic().then(async (picUrl) => {
            if (picUrl) {
              const base64Avatar = await urlToBase64(picUrl);
              const persistedAvatar = base64Avatar
                ? await persistDataUrlToObjectStorage({
                    tenantId,
                    rawValue: base64Avatar,
                    namespace: "avatars",
                    fileName: `contact-${contactId}.jpg`,
                  })
                : null;
              const avatarToSave = persistedAvatar?.value || base64Avatar || picUrl;
              db.update(contacts)
                .set({ avatar: avatarToSave })
                .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)))
                .then(() => {
                  this.notify(tenantId, {
                    type: "contact_avatar",
                    contactId: contactId,
                    phone: phone,
                    avatar: avatarToSave,
                  });
                })
                .catch((err) => console.error("Erro ao salvar foto de perfil no DB:", err));
            } else {
              console.log(`[Baileys] Foto não disponível para ${phone} (todos os JIDs tentados)`);
            }
          }).catch(() => {});

        }
      }

      // 2. Garantir que a conversa existe no banco (isolada por número quando houver múltiplos números no contato)
      await lockContactDeals(db, tenantId, contactId);
      let conversation =
        matchedPhone && typeof findConversationForContactPhone === "function"
          ? await findConversationForContactPhone(
              db,
              tenantId,
              contactId,
              matchedPhone,
              this.connectionId,
            ).catch(() => null)
          : null;
      if (!conversation && (!matchedPhone || matchedPhone.isPrimary)) {
        conversation = await db.query.conversations.findFirst({
          where: (convsTable, { eq: dEq, and: dAnd }) =>
            dAnd(
              dEq(convsTable.tenantId, tenantId),
              dEq(convsTable.contactId, contactId),
              conversationConnectionCondition(this.connectionId),
            ),
        });
      }

      // IMPORTANTE: convId DEVE ser determinístico quando a conversa ainda não existe.
      // Se usarmos conv-${Date.now()}, duas mensagens rápidas do mesmo contato geram
      // IDs diferentes → duas sessões no debouncer → saudação duplicada.
      const phoneScopeSuffix = isSecondaryMatchedPhone && matchedPhone?.id ? `:${matchedPhone.id}` : "";
      const convId =
        conversation?.id ||
        (this.connectionId
          ? `conv-${createHash("sha256")
              .update(connectionScope(tenantId, this.connectionId) + ":" + contactId + phoneScopeSuffix)
              .digest("hex")}`
          : `conv-${tenantId}-${contactId}${phoneScopeSuffix ? `-${matchedPhone!.id}` : ""}`);
      console.log(`[Baileys Inbound] tenant=${tenantId} messageId=${messageId} conversationId=${convId} existingConversation=${!!conversation}`);
      const isFromMe = !!rawMsg.key.fromMe;

      // ── Comando !reset: Reinicia a triagem da IA SEM apagar o histórico de mensagens ──
      if (!this.connectionId && !rawMsg.__historical && !rawMsg.key.fromMe && text.trim().toLowerCase() === "!reset") {
        console.log(`[Baileys/Reset] Comando !reset acionado para a conversa ${convId} (${phone}) — reiniciando fluxo de triagem sem apagar mensagens.`);

        // 1. Limpar sessão de debounce ativa
        SdrDebouncer.getInstance().clearSession(convId);

        // 2. Arquivar a triagem anterior em previousTriages antes de reiniciar (preserva histórico compilado)
        if (getAiPersona(tenantId).triagePolicy === "industrial") {
          if (!conversation) await db.insert(conversations).values({ id: convId, tenantId, contactId, contactPhoneId: matchedPhone?.id || null, contactPhone: matchedPhone?.phone || (resolvedPhoneJid.endsWith("@s.whatsapp.net") ? canonicalPhone : null), queueState: "automacao" }).onConflictDoNothing();
          const restarted = await restartIndustrialCycle(db, tenantId, convId, { reason: "reset", sourceKey: messageId, receivedAt: eventTime });
          if (!restarted || restarted.replayed) return;
        } else {
        const existingFlows = await db
          .select()
          .from(agentFlowStates)
          .where(and(eq(agentFlowStates.conversationId, convId), eq(agentFlowStates.tenantId, tenantId)));

        const previousTriages: any[] = [];
        for (const ef of existingFlows) {
          const efMeta = (ef.metadata as Record<string, any>) || {};
          if (Array.isArray(efMeta.previousTriages)) {
            for (const pt of efMeta.previousTriages) {
              previousTriages.push(pt);
            }
          }
          previousTriages.push({
            id: ef.id,
            startedAt: ef.startedAt ? new Date(ef.startedAt).toISOString() : null,
            completedAt: (ef.completedAt || ef.lastInteractionAt || new Date()).toISOString(),
            outcome: ef.outcome && ef.outcome !== "in_progress" ? ef.outcome : "reset",
            targetFunnel: efMeta.targetFunnel || null,
            responsibleName: efMeta.allocatedOperatorName || null,
          });
        }

        await db
          .delete(agentFlowStates)
          .where(and(eq(agentFlowStates.conversationId, convId), eq(agentFlowStates.tenantId, tenantId)));

        // 3. Resetar status da conversa no DB para 'automacao' sem operador
        if (conversation) {
          await db
            .update(conversations)
            .set({
              queueState: "automacao",
              operatorId: null,
              unreadCount: 0,
              lastMessageText: "Fluxo de triagem reiniciado via !reset",
              lastMessageTime: eventTime,
              updatedAt: new Date(),
            })
            .where(and(eq(conversations.id, convId), eq(conversations.tenantId, tenantId)));
        }

        // 4. Criar novo agentFlowState limpo preservando previousTriages
        const newFlowId = `fs-sdr-${Date.now()}`;
        await db.insert(agentFlowStates).values({
          id: newFlowId,
          tenantId,
          conversationId: convId,
          agentType: "sdr",
          currentStep: "Em Qualificação",
          collectedData: {},
          metadata: { stepNumber: 1, totalSteps: 7, previousTriages: previousTriages.slice(-20) },
          startedAt: new Date(),
          lastInteractionAt: new Date(),
          outcome: "in_progress",
        });

        await db
          .insert(messages)
          .values({
            id: `sys-reset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            tenantId,
            conversationId: convId,
            senderType: "system",
            senderName: "Sistema",
            content: "Triagem anterior encerrada — Novo ciclo de triagem iniciado",
            isInternalNote: true,
            direction: "outbound",
            provider: "system",
            status: "accepted",
            sentAt: new Date(),
            updatedAt: new Date(),
          })
          .onConflictDoNothing();

        // 5. Notificar a UI via SSE
        }
        this.notify(tenantId, {
          type: "queue_update",
          conversationId: convId,
          queueState: "automacao",
          operatorId: null,
          sectorId: null,
          responsibleName: `${getAiPersona(tenantId).name} IA`,
        });

        // 6. Responder no WhatsApp confirmando o reinício da triagem
        const sock = this.getSession(tenantId);
        if (sock) {
          try {
            const realJid = await resolveRealJid(sock, phone);
            await sock.sendMessage(realJid, {
              text: `🔄 Fluxo de triagem reiniciado com sucesso! A persona ${getAiPersona(tenantId).name} está pronta para um novo atendimento.`,
            });
          } catch (err: any) {
            console.error("[Baileys/Reset] Erro ao enviar resposta no WA:", err?.message);
          }
        }

        return;
      }

      // Se a mensagem veio do próprio operador/WhatsApp conectado (fromMe), zera as mensagens não lidas.
      // Se veio do cliente, incrementa as não lidas.
      const unreadCount = rawMsg.__historical
        ? conversation?.unreadCount || 0
        : isFromMe
          ? 0
          : conversation
            ? conversation.unreadCount + 1
            : 1;

      // Regra de reabertura e carteirização automática de filas:
      let targetQueue = conversation?.queueState || "fila";
      let targetOperatorId = conversation?.operatorId || null;

      if (!rawMsg.__historical && !isFromMe) {
        if (contact?.walletOperatorId) {
          // Se o cliente tem dono de carteira, atribui diretamente a ele e abre em "Meus"
          targetQueue = "meus";
          targetOperatorId = contact.walletOperatorId;
        } else if (conversation?.queueState === "finalizados") {
          // Sem dono e finalizada: reabre na fila geral
          targetQueue = "fila";
          targetOperatorId = null;
        }
      } else if (!rawMsg.__historical) {
        // Se a mensagem veio do operador (WhatsApp Web conectado ou painel)
        if (!conversation) {
          if (contact?.walletOperatorId) {
            targetQueue = "meus";
            targetOperatorId = contact.walletOperatorId;
          } else {
            targetQueue = "fila";
            targetOperatorId = null;
          }
        } else if (conversation.queueState === "fila" || conversation.queueState === "finalizados") {
          if (conversation.operatorId || contact?.walletOperatorId) {
            targetQueue = "meus";
            targetOperatorId = conversation.operatorId || contact?.walletOperatorId || null;
          } else {
            targetQueue = "fila";
            targetOperatorId = null;
          }
        }
      }

      let connectionOwnerId: string | null = null;
      let connectionOwnerName: string | null = null;
      if (this.connectionId) {
        try {
          const [connRow] = await db
            .select({
              ownerOperatorId: whatsappConnections.ownerOperatorId,
              ownerName: operators.name,
            })
            .from(whatsappConnections)
            .leftJoin(
              operators,
              and(
                eq(operators.id, whatsappConnections.ownerOperatorId),
                eq(operators.tenantId, whatsappConnections.tenantId),
              ),
            )
            .where(
              and(
                eq(whatsappConnections.tenantId, tenantId),
                eq(whatsappConnections.id, this.connectionId),
              ),
            )
            .limit(1);
          connectionOwnerId = connRow?.ownerOperatorId || null;
          connectionOwnerName = connRow?.ownerName || null;
        } catch (ownerErr) {
          console.warn("[Baileys] Não foi possível carregar titular da conexão:", ownerErr);
        }

        const personalState = personalAttendanceState(conversation, {
          historical: !!rawMsg.__historical,
          fromMe: isFromMe,
          ownerOperatorId: connectionOwnerId,
        });
        targetQueue = personalState.queueState;
        targetOperatorId = personalState.operatorId;
      } else if (!conversation && !isFromMe && contact?.walletOperatorId) {
        targetQueue = "meus";
        targetOperatorId = contact.walletOperatorId;
      }
      if (!conversation) {
        // Criar conversa
        await db.insert(conversations).values({
          id: convId,
          tenantId,
          contactId,
          contactPhoneId: matchedPhone?.id || null,
          contactPhone: matchedPhone?.phone || (resolvedPhoneJid.endsWith("@s.whatsapp.net") ? canonicalPhone : null),
          whatsappConnectionId: this.connectionId,
          queueState: targetQueue,
          operatorId: targetOperatorId,
          unreadCount,
          lastMessageText: text,
          lastMessageTime: eventTime,
          createdAt: new Date(),
        });
      } else {
        // Atualizar conversa
        await db
          .update(conversations)
          .set({
            unreadCount,
            lastMessageText:
              conversation && conversation.lastMessageTime > eventTime
                ? conversation.lastMessageText
                : text,
            lastMessageTime:
              conversation && conversation.lastMessageTime > eventTime
                ? conversation.lastMessageTime
                : eventTime,
            queueState: targetQueue,
            operatorId: targetOperatorId,
          })
          .where(and(eq(conversations.id, convId), eq(conversations.tenantId, tenantId)));
      }

      if (!this.connectionId && !rawMsg.__historical && !isFromMe && conversation?.queueState === "finalizados" && targetQueue === "fila" && getAiPersona(tenantId).triagePolicy === "industrial") {
        const { isSdrEnabledForTenant } = await import("../triage/sdr-disabled-routing");
        if (await isSdrEnabledForTenant(db, tenantId)) {
          const restarted = await restartIndustrialCycle(db, tenantId, convId, { reason: "reopened", sourceKey: messageId, receivedAt: eventTime });
          if (restarted) {
            targetQueue = restarted.conversation.queueState;
            targetOperatorId = restarted.conversation.operatorId;
          }
        }
      }

      let resolvedCurrentDealId: string | null = null;
      if (typeof ensureLinkedDeviceConversationDeal === "function") {
        const dealOutcome = await ensureLinkedDeviceConversationDeal(db, {
          tenantId,
          conversationId: convId,
          contactId,
          contactName: contact?.name || name,
          contactPhone: resolvedPhoneJid.endsWith("@s.whatsapp.net")
            ? canonicalPhone
            : contact?.phone || null,
          connectionId: this.connectionId,
          operatorId: targetOperatorId || connectionOwnerId,
          operatorName: connectionOwnerName,
          isHistorical: !!rawMsg.__historical,
          eventTime,
          messageId,
          isFromMe,
          callDetails,
        });
        resolvedCurrentDealId = dealOutcome?.currentDealId || null;
      } else {
        await syncConversationDeals(db, tenantId, convId, contactId);
      }

      if (this.connectionId && quotedMessageId) {
        const [quoted] = await db.select({ id: messages.id, senderName: messages.senderName, content: messages.content }).from(messages).where(and(
          eq(messages.tenantId, tenantId), eq(messages.conversationId, convId),
          or(eq(messages.id, quotedMessageId), sql`${messages.metaDetails}->>'wireStanzaId' = ${quotedMessageId}`),
        )).limit(1);
        if (quoted) { quotedMessageId = quoted.id; quotedMessageSender = quoted.senderName; quotedMessageContent = quoted.content; }
      }
      const finalSenderType = isFromMe ? "agent" : "client";
      const finalSenderName = isFromMe
        ? this.connectionId
          ? connectionOwnerName || "Dispositivo vinculado"
          : "Operador"
        : name;

      // 3. Salvar a mensagem (onConflictDoNothing evita erro de chave duplicada
      // quando o WA entrega a mesma mensagem mais de uma vez)
      await db
        .insert(messages)
        .values({
          id: messageId,
          tenantId,
          conversationId: convId,
          provider: "baileys",
          whatsappConnectionId: this.connectionId,
          metaDetails: {
            ...(this.connectionId
              ? {
                  wireStanzaId: rawMsg.key.id,
                  ...(isFromMe
                    ? {
                        origin: "linked_device",
                        authenticatedOperatorId: connectionOwnerId,
                        authenticatedOperatorName: connectionOwnerName,
                      }
                    : {}),
                }
              : {}),
            ...(resolvedCurrentDealId ? { dealId: resolvedCurrentDealId } : {}),
            ...(callDetails ? { call: callDetails } : {}),
          },
          direction: isFromMe ? "outbound" : "inbound",
          externalId: rawMsg.__externalEventId,
          senderType: finalSenderType,
          senderName: finalSenderName,
          content: text,
          isInternalNote: false,
          quotedMessageId,
          quotedMessageSender,
          quotedMessageContent,
          sentAt: eventTime,
        })
        .onConflictDoNothing();

      // ── Transcrição automática de áudios (Baileys — cliente ou dispositivo vinculado) ──
      if (!rawMsg.__historical && downloadedAudioBuffer) {
        const audioBuf = downloadedAudioBuffer;
        const audioMime = downloadedAudioMime;
        void import("../call-transcriber")
          .then(({ transcribeAndPersistMessageAudio }) =>
            transcribeAndPersistMessageAudio({
              tenantId,
              messageId,
              conversationId: convId,
              audioBuffer: audioBuf,
              mimeType: audioMime,
              fileName: `${messageId}.ogg`,
            }),
          )
          .catch((err) => console.warn("[Baileys] Falha ao transcrever áudio automaticamente:", err));
      }

      let sdrDisabledRouted = false;
      if (
        !this.connectionId &&
        !callDetails &&
        !rawMsg.__historical &&
        !isFromMe &&
        finalSenderType === "client" &&
        !targetOperatorId &&
        targetQueue !== "meus" &&
        targetQueue !== "finalizados" &&
        !contact?.walletOperatorId &&
        !(typeof text === "string" && /SITE/i.test(text)) &&
        getAiPersona(tenantId).triagePolicy === "industrial"
      ) {
        try {
          const { routeWhenSdrDisabledInTx, deliverSdrDisabledRoutingEffects } = await import(
            "../triage/sdr-disabled-routing"
          );
          const fallbackRouting = await routeWhenSdrDisabledInTx(db, {
            tenantId,
            conversationId: convId,
            contactId,
            clientName: contact?.name || name,
            noteSentAt: new Date(eventTime.getTime() + 1),
          });
          if (fallbackRouting.routed && fallbackRouting.conversation) {
            sdrDisabledRouted = true;
            targetQueue = fallbackRouting.conversation.queueState;
            targetOperatorId = fallbackRouting.conversation.operatorId;
            if (fallbackRouting.operator && contact) {
              contact = {
                ...contact,
                walletOperatorId: fallbackRouting.operator.id,
                responsibleName: fallbackRouting.operator.name,
              };
            }
            setTimeout(() => {
              deliverSdrDisabledRoutingEffects({
                tenantId,
                routing: fallbackRouting,
                contactId,
                clientName: contact?.name || name,
                interestText: text,
              }).catch((err: any) =>
                console.warn("[Baileys/SdrDisabledRouting] Erro pós-commit:", err?.message),
              );
            }, 0);
          }
        } catch (sdrFallbackErr: any) {
          console.warn(
            "[Baileys/SdrDisabledRouting] Falha ao direcionar para SDR / Análise:",
            sdrFallbackErr?.message,
          );
        }
      }

      // ── SLA Engine & Web Push Notification ─────────
      try {
        const now = new Date();
        if (!rawMsg.__historical && finalSenderType === "client") {
          // Disparar Web Push Notification EXCLUSIVAMENTE para o operador atribuído à conversa (se houver)
          if (targetOperatorId) {
            sendPushToOperator(tenantId, targetOperatorId, {
              title: name || "Nova Mensagem",
              body: text || "Mensagem no WhatsApp",
              conversationId: convId,
              tenantId,
              icon: tenantId === "valem" ? "/logo_valem.jpg" : "/logo_tecfag.png",
              url: `/?chatId=${convId}`,
            }).catch((err) => console.error("[Push] Erro ao enviar notificação no Baileys:", err));
          }

          // Cliente enviou: abre ou atualiza ciclo de SLA unificado (sem duplicar linhas abertas)
          await SlaEngine.getInstance().openClientSlaCycle({
            tenantId,
            conversationId: convId,
            clientMessageId: messageId,
            clientMessageAt: now,
            operatorId: targetOperatorId ?? null,
          });
        } else if (finalSenderType === "agent") {
          // Operador respondeu (pelo painel ou pelo celular vinculado): fecha ciclos de SLA abertos da conversa
          await SlaEngine.getInstance().closeOpenSlaCycles({
            tenantId,
            conversationId: convId,
            agentResponseId: messageId,
            agentResponseAt: now,
            operatorId: targetOperatorId ?? connectionOwnerId ?? null,
          });
        }
      } catch (slaErr: any) {
        // SLA não é crítico — falha silenciosamente para não bloquear mensagens
        console.warn("[SlaEngine/Baileys] Erro ao registrar ciclo SLA:", slaErr?.message);
      }
      // ── Fim SLA Engine ──────────────────────────────────────────────────────

      // ── Sentiment Analyzer: análise de sentimento em mensagens de clientes ──
      if (!this.connectionId && !callDetails && !rawMsg.__historical && finalSenderType === "client" && text && text.trim().length > 5) {
        try {
          const { analyzeSentiment } = await import("../valentina/sentiment-analyzer");
          analyzeSentiment(text, convId, tenantId, { contactName: finalSenderName })
            .catch((e: any) => console.warn("[SentimentAnalyzer] Erro:", e?.message));
        } catch (e: any) {
          console.warn("[SentimentAnalyzer] Import falhou:", e?.message);
        }
      }
      // ── Fim Sentiment Analyzer ────────────────────────────────────────────

      // 4. Notificar a UI via evento SSE
      this.notify(tenantId, {
        type: "message",
        message: {
          id: messageId,
          conversationId: convId,
          senderType: finalSenderType,
          whatsappConnectionId: this.connectionId,
          provider: "baileys",
          contactId,
          contactName: contact?.name || name,
          senderName: finalSenderName,
          content: text,
          phone: phone, // Enviar o telefone real extraído do JID para o frontend
          avatar: isFromMe ? null : profilePicUrl || null, // O avatar no SSE é do contato se for do cliente
          sentAt: eventTime,
          quotedMessageId,
          quotedMessageSender,
          quotedMessageContent,
          queue: targetQueue,
          operatorId: targetOperatorId,
          walletOperatorId:
            contact?.walletOperatorId || (conversation as any)?.walletOperatorId || null,
        },
      });

      if (this.connectionId || callDetails) return; // Personal connections and call logs do not trigger autonomous SDR replies.

      // ── Auto-resposta quando operador atribuído estiver em pausa ou desconectado ──
      if (!rawMsg.__historical && finalSenderType === "client") {
        import("../whatsapp/status-auto-reply").then(({ checkAndSendOperatorStatusAutoReply }) => {
          checkAndSendOperatorStatusAutoReply({
            tenantId,
            conversationId: convId,
            contactId: contact?.id || conversation?.contactId,
            incomingMessageTime: new Date(),
          }).catch((autoErr) => {
            console.error("[Baileys SessionManager] Erro ao verificar auto-resposta de pausa:", autoErr);
          });
        }).catch((impErr) => console.warn("[SessionManager] Import status-auto-reply falhou:", impErr?.message));
      }

      // ── Continuidade site → WhatsApp (somente perfil industrial) ──
      // Roda fora desta transação: o vínculo bloqueia a conversa e aguardaria o commit atual.
      if (
        !rawMsg.__historical &&
        finalSenderType === "client" &&
        typeof text === "string" &&
        /SITE/i.test(text) &&
        getAiPersona(tenantId).triagePolicy === "industrial"
      ) {
        const continuityText = text;
        setTimeout(() => {
          import("../livechat/site-continuity")
            .then(({ linkSiteContinuity }) => linkSiteContinuity(tenantId, convId, continuityText))
            .catch((err: any) => console.error("[Baileys/Continuidade] Falha ao vincular atendimento do site:", err?.message));
        }, 0);
      }

      // ── Processar mensagem no SdrDebouncer (Valentina SDR / 15s Debounce & Multimodal) ─────
      // 🛑 TRAVA DE OPERADOR: Valentina só atende clientes não captados por operadores humanos
      const currentFlow = await db.query.agentFlowStates.findFirst({
        where: (t, { eq: dEq, and: dAnd }) =>
          dAnd(dEq(t.conversationId, convId), dEq(t.tenantId, tenantId))
      });

      const isHandledByOperator = Boolean(
        targetOperatorId !== null ||
        targetQueue === "meus" ||
        targetQueue === "finalizados" ||
        contact?.walletOperatorId ||
        currentFlow?.outcome === "completed" ||
        currentFlow?.outcome === "transferred" ||
        currentFlow?.outcome === "stopped"
      );

      // 🛑 REGRA ARQUITETURAL (AGENTS.md): SDR ativo exclusivamente para valem até go-live do tecfag
      if (
        !rawMsg.__historical &&
        isSdrTenant(tenantId) &&
        finalSenderType === "client" &&
        !isHandledByOperator
      ) {
        let mediaType: "text" | "image" | "audio" | "document" = "text";
        let mediaBase64: string | undefined = undefined;
        let mimeType: string | undefined = undefined;

        const msgObj = rawMsg.message;
        if (msgObj) {
          if (msgObj.imageMessage) {
            mediaType = "image";
            mimeType = msgObj.imageMessage.mimetype || "image/jpeg";
            try {
              const buffer = await downloadMediaMessage(rawMsg, "buffer", {});
              mediaBase64 = buffer.toString("base64");
            } catch (e: any) {
              console.error("[Baileys/Media] Erro ao baixar imagem do WhatsApp:", e?.message);
            }
          } else if (msgObj.audioMessage) {
            mediaType = "audio";
            mimeType = msgObj.audioMessage.mimetype || "audio/ogg";
            try {
              const buffer = await downloadMediaMessage(rawMsg, "buffer", {});
              mediaBase64 = buffer.toString("base64");
            } catch (e: any) {
              console.error("[Baileys/Media] Erro ao baixar áudio do WhatsApp:", e?.message);
            }
          } else if (msgObj.documentMessage) {
            mediaType = "document";
            mimeType = msgObj.documentMessage.mimetype || "application/pdf";
            try {
              const buffer = await downloadMediaMessage(rawMsg, "buffer", {});
              mediaBase64 = buffer.toString("base64");
              console.log(`[Baileys/Media] Documento PDF baixado com sucesso do WhatsApp! Mime: ${mimeType}`);
            } catch (e: any) {
              console.error("[Baileys/Media] Erro ao baixar documento/PDF do WhatsApp:", e?.message);
            }
          }
        }

        SdrDebouncer.getInstance().pushIncomingMessage(tenantId, convId, phone, {
          messageId,
          text,
          mediaType,
          mimeType,
          mediaBase64,
          receivedAt: new Date(),
          rawMsg,
        });
      } else if (isHandledByOperator) {
        console.log(`[Baileys/SDR] 🛑 TRAVA DE OPERADOR ATIVA: Cliente ${phone} em atendimento humano ou triagem finalizada. Valentina silenciada.`);
      }
    } catch (e) {
      throw e; // rollback; payload original continua na inbox para recuperação
    }
  }
}

/**
 * Cache em memória de JIDs já resolvidos via onWhatsApp.
 * Evita chamar sock.onWhatsApp repetidamente para o mesmo número
 * e previne erros de rate-overlimit.
 * TTL: 24 horas (86.400.000 ms).
 */
const socketJidCaches = new WeakMap<WASocket, Map<string, { jid: string; expiresAt: number }>>();
const JID_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h

/**
 * Resolve o JID real registrado no WhatsApp para um dado telefone.
 * Lida com o problema de 8 vs 9 dígitos no Brasil usando o método sock.onWhatsApp.
 * Utiliza cache em memória (TTL 24h) para evitar chamadas desnecessarias ao WA.
 */
export async function resolveRealJid(sock: any, phone: string, fallbackJid?: string): Promise<string> {
  const cleanPhone = normalizeCanonicalPhone(phone);
  if (!cleanPhone) return fallbackJid || `${phone}@s.whatsapp.net`;

  // Verificar cache antes de qualquer chamada de rede
  let jidCache = socketJidCaches.get(sock);
  if (!jidCache) { jidCache = new Map(); socketJidCaches.set(sock, jidCache); }
  const cached = jidCache.get(cleanPhone);
  if (cached && cached.expiresAt > Date.now()) {
    console.log(`[JID Resolver] Cache hit para ${cleanPhone}: ${cached.jid}`);
    return cached.jid;
  }

  const numbersToTry: string[] = [];

  // Se já tiver um fallbackJid, tenta extrair o número
  if (fallbackJid) {
    const fallbackNum = fallbackJid.split("@")[0];
    if (fallbackNum) {
      const canonicalFallback = normalizeCanonicalPhone(fallbackNum);
      if (canonicalFallback) numbersToTry.push(canonicalFallback);
      numbersToTry.push(fallbackNum);
    }
  }

  // Adiciona o telefone canônico (DDI 55 para Brasil ou DDI original para EUA/internacional)
  numbersToTry.push(cleanPhone);

  // Tratamento específico para números do Brasil (DDI 55)
  if (cleanPhone.startsWith("55") && (cleanPhone.length === 12 || cleanPhone.length === 13)) {
    const ddd = cleanPhone.slice(2, 4);
    const rest = cleanPhone.slice(4);

    if (rest.length === 9 && rest.startsWith("9")) {
      // É formato de 9 dígitos. Tenta também o de 8 dígitos.
      const eightDigit = `55${ddd}${rest.slice(1)}`;
      numbersToTry.push(eightDigit);
    } else if (rest.length === 8) {
      // É formato de 8 dígitos. Tenta também o de 9 dígitos.
      const nineDigit = `55${ddd}9${rest}`;
      numbersToTry.push(nineDigit);
    }
  }

  // Remove duplicados mantendo a ordem
  const uniqueNumbers = Array.from(new Set(numbersToTry));

  // Tenta consultar no WhatsApp qual número existe e obter seu JID correto
  for (const num of uniqueNumbers) {
    try {
      const results = await sock.onWhatsApp(num);
      if (results && results.length > 0) {
        const res = results[0];
        if (res && res.exists && res.jid) {
          console.log(`[JID Resolver] JID real resolvido para ${phone}: ${res.jid}`);
          // Salvar no cache para evitar chamadas repetidas ao WA
          jidCache.set(cleanPhone, { jid: res.jid, expiresAt: Date.now() + JID_CACHE_TTL_MS });
          return res.jid;
        }
      }
    } catch (err: any) {
      console.log(`[JID Resolver] Falha ao consultar onWhatsApp para ${num}:`, err.message);
    }
  }

  // Se nada funcionou, retorna o fallback ou constrói o JID canônico (sem forçar 55 em números internacionais)
  if (fallbackJid) return fallbackJid;
  return `${cleanPhone}@s.whatsapp.net`;
}

// Registrar encerramento gracioso dos sockets Baileys no coordenador central (fase 'services').
// Não chama process.exit(0) diretamente para não abortar requisições HTTP, transações SQL ou o pool Postgres.
registerShutdownTask("baileys-session-manager", "services", async () => {
  try {
    await SessionManager.shutdownIfInitialized();
  } catch (err) {
    console.error("[SessionManager] Erro durante encerramento gracioso:", err);
  }
});
installGracefulShutdownHandlers();
