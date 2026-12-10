import { afterEach, describe, expect, it } from "bun:test";
import http from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CrmConcurrencyError, handleCrmError } from "../src/lib/crm/crm-service";
import { isPreTransmissionConnectError } from "../src/lib/whatsapp/adapters/meta";
import {
  closeWebSocketServerGracefully,
  executeGracefulShutdown,
  registerHttpServerForShutdown,
  resetGracefulShutdownForTests,
} from "../src/lib/graceful-shutdown";
import { loadAccessSource, routeStub } from "./helpers/access-harness.mjs";

const ROOT = path.resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

function makeRailwayConnectTimeoutError(): TypeError {
  const errV4 = Object.assign(new Error("connect ETIMEDOUT 157.240.222.19:443"), {
    errno: -110,
    code: "ETIMEDOUT",
    syscall: "connect",
  });
  const errV6 = Object.assign(new Error("connect ETIMEDOUT 2a03:2880:f011:1:face:b00c:0:2:443"), {
    errno: -110,
    code: "ETIMEDOUT",
    syscall: "connect",
  });
  const aggregate = Object.assign(new AggregateError([errV4, errV6], ""), {
    code: "ETIMEDOUT",
  });
  return new TypeError("fetch failed", { cause: aggregate });
}

describe("System/Infra Fixes (Auditoria 09-12 a 10-12-2026 — S1 a S5)", () => {
  afterEach(() => {
    resetGracefulShutdownForTests();
  });

  it("S1: PATCH /api/crm/deals/:dealId retorna HTTP 409 sem ReferenceError quando ocorre CrmConcurrencyError", async () => {
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(" "));
    };

    try {
      const session = {
        tenantId: "tenant-alpha",
        operator: { id: "op-1", name: "Operador Teste", role: "admin" },
        permissions: {
          crm: {
            canViewCrm: true,
            canViewAllDeals: true,
            canMoveStages: true,
            canCloseDeals: true,
            canEditDeals: true,
            canDeleteDeals: true,
          },
        },
      };

      const mod = loadAccessSource("src/routes/api/crm/deals/$dealId.ts", {
        "@tanstack/react-router": routeStub,
        "../../../../lib/auth-session": {
          requireSession: async () => ({ session }),
        },
        "../../../../lib/access-control/crm-record-access": {
          requireCrmDealAccess: async () => null,
          requireCrmTransitionAccess: async () => null,
        },
        "../../../../lib/access-control/conversation-access": {
          conversationReadCondition: () => null,
        },
        "../../../../lib/crm/closed-at-policy": {
          DealClosedAtValidationError: class extends Error {
            code = "INVALID_CLOSED_AT";
          },
          isExplicitClosedAtRequest: () => false,
          parseDealClosedAtInput: () => new Date(),
        },
        "../../../../lib/crm/crm-service": {
          CrmConcurrencyError,
          handleCrmError,
          crmService: {
            updateDeal: async () => {
              throw new CrmConcurrencyError(
                "Esta negociação foi atualizada por outro usuário. Recarregue e tente novamente.",
              );
            },
          },
        },
      });

      const res: Response = await mod.Route.server.handlers.PATCH({
        request: new Request("http://test.local/api/crm/deals/deal-409-test", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Novo título", expectedVersion: 1 }),
        }),
        params: { dealId: "deal-409-test" },
      });

      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.code).toBe("CONCURRENCY_CONFLICT");
      expect(
        warnings.some((w) => w.includes("Conflito otimista 409 no PATCH (deal-409-test)")),
      ).toBe(true);
    } finally {
      console.warn = origWarn;
    }
  });

  it("S2a: POST /api/whatsapp/send rejeita arquivo de 0 bytes (400) e anexo reutilizado sem conteúdo no storage (410)", async () => {
    const session = {
      tenantId: "tenant-alpha",
      operator: { id: "op-1", name: "Operador Teste", role: "admin" },
      permissions: { chat: { canSendInternalNotes: true } },
    };

    let mediaRow: Record<string, unknown> | null = null;
    const convRow = {
      id: "conv-1",
      contactId: "contact-1",
      contactPhoneId: null,
      contactPhone: "5511999999999",
      whatsappConnectionId: null,
      tenantId: "tenant-alpha",
      operatorId: "op-1",
      queueState: "meus",
    };

    const mockDb = {
      select: (fields?: Record<string, unknown>) => ({
        from: (table: string) => ({
          where: () => {
            if (table === "conversations") return Promise.resolve([convRow]);
            return {
              limit: () => {
                if (table === "mediaFiles") {
                  return Promise.resolve(mediaRow ? [mediaRow] : []);
                }
                return Promise.resolve([]);
              },
            };
          },
        }),
      }),
      transaction: async () => true,
    };

    const fsStub = { existsSync: () => false, promises: {} };
    const pathStub = { default: path, ...path };
    const mod = loadAccessSource("src/routes/api/whatsapp/send.ts", {
      "@tanstack/react-router": routeStub,
      fs: { default: fsStub, ...fsStub },
      path: pathStub,
      "drizzle-orm": { eq: () => ({}), and: () => ({}) },
      "../../../db": { db: mockDb },
      "../../../db/schema": {
        conversations: "conversations",
        contacts: "contacts",
        contactPhones: "contactPhones",
        mediaFiles: "mediaFiles",
        channelConfigs: "channelConfigs",
        messages: "messages",
      },
      "../../../lib/auth-session": { requireSession: async () => ({ session }) },
      "../../../lib/access-control/conversation-access": {
        requireConversationWriteAccess: async () => null,
        requireConversationAccess: async () => null,
        requireDedicatedChannelSendCompliance: async () => null,
      },
      "../../../lib/whatsapp/connections": {
        resolveConversationConnection: async () => ({ provider: "meta", status: "connected" }),
      },
      "../../../lib/whatsapp/connection-contacts": { connectionPeerJid: () => "" },
      "../../../lib/whatsapp/outbound": { outboundQueue: { enqueueAndSend: async () => ({}) } },
      "../../../lib/whatsapp/dispatch": { storedResult: () => ({}) },
      "../../../lib/whatsapp/adapters/meta": { metaAdapter: {} },
      "../../../lib/whatsapp/meta-template-common": {},
      "../../../lib/whatsapp/meta-templates": {},
      "../../../lib/whatsapp/audio-convert": {},
      "../../../lib/whatsapp/video-convert": {
        META_VIDEO_OUTPUT_MIME: "video/mp4",
        metaVideoNeedsConversion: () => false,
        convertAndCompressVideoToMp4: async (b: Buffer) => b,
      },
      "../../../lib/livechat/site-channel-policy": {
        isSiteConversationId: () => false,
        SITE_PROVIDER: "site",
      },
      "../../../lib/livechat/site-delivery": {},
      "../../../lib/valentina/sdr-debouncer": {
        SdrDebouncer: { getInstance: () => ({ clearSession: () => {} }) },
      },
      "../../../lib/crm/deal-associations": {
        syncConversationDeals: async () => true,
        DEAL_REQUIRED_MESSAGE: "deal required",
      },
      "../../../lib/crm/conversation-deal-context": {
        resolveOutboundDealAccess: async () => ({ allowed: true }),
      },
      "../../../lib/object-storage": { prepareMediaFileStorage: async () => ({}) },
    });

    // 1. Multipart 0 bytes -> 400 EMPTY_MEDIA_FILE
    const form = new FormData();
    form.set("conversationId", "conv-1");
    form.set("file", new File([], "vazio.pdf", { type: "application/pdf" }));
    const resEmpty: Response = await mod.Route.server.handlers.POST({
      request: new Request("http://test.local/api/whatsapp/send", {
        method: "POST",
        body: form,
      }),
    });
    expect(resEmpty.status).toBe(400);
    expect((await resEmpty.json()).code).toBe("EMPTY_MEDIA_FILE");

    // 2. Anexo reutilizado sem base64Data, sem storageKey e sem disco -> 410 MEDIA_UNAVAILABLE
    mediaRow = {
      conversationId: "conv-1",
      fileSize: 4096,
      base64Data: null,
      storageKey: null,
      storageProvider: "postgres_base64",
    };
    const resMissing: Response = await mod.Route.server.handlers.POST({
      request: new Request("http://test.local/api/whatsapp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv-1",
          mediaUrl: "/api/baileys/media?messageId=media-missing-1",
          mediaType: "document",
        }),
      }),
    });
    expect(resMissing.status).toBe(410);
    expect((await resMissing.json()).code).toBe("MEDIA_UNAVAILABLE");

    // 3. Anexo reutilizado com fileSize === 0 -> 410 MEDIA_UNAVAILABLE
    mediaRow = {
      conversationId: "conv-1",
      fileSize: 0,
      base64Data: "",
      storageKey: "tenant-alpha/media/00/empty.pdf",
      storageProvider: "s3_bucket",
    };
    const resZero: Response = await mod.Route.server.handlers.POST({
      request: new Request("http://test.local/api/whatsapp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv-1",
          mediaUrl: "/api/baileys/media?messageId=media-zero-1",
          mediaType: "document",
        }),
      }),
    });
    expect(resZero.status).toBe(410);
    expect((await resZero.json()).code).toBe("MEDIA_UNAVAILABLE");
  });

  it("S2b: MetaAdapter marca falha transitória de leitura S3 como retryable=true e mídia vazia/ausente como retryable=false com diagnóstico", async () => {
    const errors: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args.map((a) => String(a)).join(" "));
    };

    try {
      let currentMediaRecord: Record<string, unknown> | null = null;
      let s3Configured = true;

      const fsStub = { existsSync: () => false, promises: {} };
      const pathStub = { default: path, ...path };
      const metaMod = loadAccessSource("src/lib/whatsapp/adapters/meta.ts", {
        fs: { default: fsStub, ...fsStub },
        path: pathStub,
        "drizzle-orm": { eq: () => ({}), and: () => ({}) },
        "../../../db": {
          db: {
            select: () => ({
              from: (table: string) => ({
                where: () => {
                  if (table === "channelConfigs") {
                    return Promise.resolve([
                      {
                        tenantId: "tenant-alpha",
                        metaPhoneNumberId: "123456789",
                        metaAccessToken: "token-abc",
                        metaBusinessAccountId: "waba-1",
                      },
                    ]);
                  }
                  if (table === "mediaFiles") {
                    return Promise.resolve(currentMediaRecord ? [currentMediaRecord] : []);
                  }
                  return Promise.resolve([]);
                },
              }),
            }),
          },
        },
        "../../../db/schema": {
          channelConfigs: "channelConfigs",
          mediaFiles: "mediaFiles",
          messages: "messages",
        },
        "../meta-policy": { getMetaServiceWindow: async () => ({ open: true }) },
        "../audio-convert": {
          convertAudioToOggOpus: async (b: Buffer) => b,
          metaAudioNeedsConversion: () => false,
          META_AUDIO_OUTPUT_MIME: "audio/ogg",
        },
        "../video-convert": {
          convertAndCompressVideoToMp4: async (b: Buffer) => b,
          metaVideoNeedsConversion: () => false,
          META_VIDEO_OUTPUT_MIME: "video/mp4",
        },
        "../meta-templates": {},
        "../meta-template-common": {},
        "../../utils": { normalizeCanonicalPhone: (p: string) => p.replace(/\D/g, "") },
        "../../object-storage": {
          isMediaObjectStorageConfigured: () => s3Configured,
          prepareMediaFileStorage: async () => ({}),
          resolveMediaFileBuffer: async () => null,
        },
        "../meta-media-error": {
          MAX_META_INBOUND_MEDIA_BYTES: 100 * 1024 * 1024,
          MAX_META_INBOUND_MEDIA_MB: 100,
        },
      });

      const adapter = new metaMod.MetaAdapter({ connectRetryDelayMs: 0 });

      // Caso A: registro no S3 com fileSize > 0 cuja leitura falhou transitoriamente -> retryable: true
      currentMediaRecord = {
        id: "media-s3-transient",
        tenantId: "tenant-alpha",
        storageProvider: "s3_bucket",
        storageKey: "tenant-alpha/media/aa/bb/catalogo.pdf",
        base64Data: null,
        fileSize: 24576,
        mimeType: "application/pdf",
      };
      s3Configured = true;

      const transientRes = await adapter.send("tenant-alpha", {
        conversationId: "conv-1",
        recipientPhone: "5511999999999",
        mediaUrl: "/api/baileys/media?messageId=media-s3-transient",
        mediaType: "document",
        fileName: "catalogo.pdf",
      });
      expect(transientRes.status).toBe("failed");
      expect(transientRes.retryable).toBe(true);
      expect(
        errors.some(
          (e) =>
            e.includes("mediaId=media-s3-transient") &&
            e.includes("hasStorageKey=true") &&
            e.includes("retryable=true"),
        ),
      ).toBe(true);

      // Caso B: registro legado sem storageKey/base64 (ou 0 bytes) -> permanente (retryable: false)
      currentMediaRecord = {
        id: "media-empty-legacy",
        tenantId: "tenant-alpha",
        storageProvider: "postgres_base64",
        storageKey: null,
        base64Data: null,
        fileSize: 0,
        mimeType: "application/pdf",
      };

      const permanentRes = await adapter.send("tenant-alpha", {
        conversationId: "conv-1",
        recipientPhone: "5511999999999",
        mediaUrl: "/api/baileys/media?messageId=media-empty-legacy",
        mediaType: "document",
        fileName: "vazio.pdf",
      });
      expect(permanentRes.status).toBe("failed");
      expect(permanentRes.retryable).toBe(false);
      expect(
        errors.some(
          (e) =>
            e.includes("mediaId=media-empty-legacy") &&
            e.includes("fileSize=0") &&
            e.includes("retryable=false"),
        ),
      ).toBe(true);
    } finally {
      console.error = origError;
    }
  });

  it("S3a: isPreTransmissionConnectError diferencia falhas TCP/DNS pré-envio de timeouts/resets pós-envio", () => {
    // Pré-transmissão seguros para retry
    expect(isPreTransmissionConnectError(makeRailwayConnectTimeoutError())).toBe(true);

    const syntheticAggregate = Object.assign(new AggregateError([], ""), {
      code: "ETIMEDOUT",
      stack: "AggregateError [ETIMEDOUT]:\n    at internalConnectMultiple (node:net:1135:18)",
    });
    expect(
      isPreTransmissionConnectError(new TypeError("fetch failed", { cause: syntheticAggregate })),
    ).toBe(true);

    for (const code of [
      "UND_ERR_CONNECT_TIMEOUT",
      "ECONNREFUSED",
      "ENOTFOUND",
      "EAI_AGAIN",
      "EHOSTUNREACH",
      "ENETUNREACH",
    ]) {
      const wrapped = new TypeError("fetch failed", {
        cause: Object.assign(new Error(`boom ${code}`), { code }),
      });
      expect(isPreTransmissionConnectError(wrapped)).toBe(true);
    }

    // Pós-transmissão ou incertos -> JAMAIS retry automático (risco de duplicação)
    const abortTimeout = new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
    expect(isPreTransmissionConnectError(abortTimeout)).toBe(false);
    expect(isPreTransmissionConnectError(new DOMException("Aborted", "AbortError"))).toBe(false);

    for (const code of [
      "ECONNRESET",
      "EPIPE",
      "UND_ERR_HEADERS_TIMEOUT",
      "UND_ERR_BODY_TIMEOUT",
      "UND_ERR_SOCKET",
    ]) {
      const wrapped = new TypeError("fetch failed", {
        cause: Object.assign(new Error(`post ${code}`), { code }),
      });
      expect(isPreTransmissionConnectError(wrapped)).toBe(false);
    }

    // ETIMEDOUT de leitura (syscall: 'read') não pode ser tratado como pré-transmissão
    const readTimeout = new TypeError("fetch failed", {
      cause: Object.assign(new Error("read ETIMEDOUT"), { code: "ETIMEDOUT", syscall: "read" }),
    });
    expect(isPreTransmissionConnectError(readTimeout)).toBe(false);
  });

  it("S3b: MetaAdapter.send faz 1 retry seguro em ETIMEDOUT pré-transmissão, devolve retryable=true se falhar 2x e preserva unknown pós-envio", async () => {
    const origFetch = globalThis.fetch;
    const origWarn = console.warn;
    const origError = console.error;
    console.warn = () => {};
    console.error = () => {};

    try {
      const fsStub = { existsSync: () => false, promises: {} };
      const pathStub = { default: path, ...path };
      const metaMod = loadAccessSource("src/lib/whatsapp/adapters/meta.ts", {
        fs: { default: fsStub, ...fsStub },
        path: pathStub,
        "drizzle-orm": { eq: () => ({}), and: () => ({}) },
        "../../../db": {
          db: {
            select: () => ({
              from: () => ({
                where: () =>
                  Promise.resolve([
                    {
                      tenantId: "tenant-alpha",
                      metaPhoneNumberId: "99887766",
                      metaAccessToken: "token-xyz",
                      metaBusinessAccountId: "waba-1",
                    },
                  ]),
              }),
            }),
          },
        },
        "../../../db/schema": {
          channelConfigs: "channelConfigs",
          mediaFiles: "mediaFiles",
          messages: "messages",
        },
        "../meta-policy": { getMetaServiceWindow: async () => ({ open: true }) },
        "../audio-convert": {},
        "../video-convert": {},
        "../meta-templates": {},
        "../meta-template-common": {},
        "../../utils": { normalizeCanonicalPhone: (p: string) => p.replace(/\D/g, "") },
        "../../object-storage": {
          isMediaObjectStorageConfigured: () => false,
          prepareMediaFileStorage: async () => ({}),
          resolveMediaFileBuffer: async () => null,
        },
        "../meta-media-error": {
          MAX_META_INBOUND_MEDIA_BYTES: 100 * 1024 * 1024,
          MAX_META_INBOUND_MEDIA_MB: 100,
        },
      });

      const adapter = new metaMod.MetaAdapter({ connectRetryDelayMs: 0 });
      const msg = {
        conversationId: "conv-retry-1",
        recipientPhone: "5511988887777",
        text: "Olá, teste de conectividade!",
      };

      // 1) 1ª tentativa falha com AggregateError [ETIMEDOUT], 2ª tentativa sucede -> accepted
      let attempts = 0;
      globalThis.fetch = (async () => {
        attempts++;
        if (attempts === 1) throw makeRailwayConnectTimeoutError();
        return new Response(JSON.stringify({ messages: [{ id: "wamid.retry.ok" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      const recovered = await adapter.send("tenant-alpha", msg);
      expect(attempts).toBe(2);
      expect(recovered.status).toBe("accepted");
      expect(recovered.externalId).toBe("wamid.retry.ok");

      // 2) Ambas tentativas falham com AggregateError [ETIMEDOUT] -> failed + retryable=true (NÃO unknown!)
      attempts = 0;
      globalThis.fetch = (async () => {
        attempts++;
        throw makeRailwayConnectTimeoutError();
      }) as typeof fetch;

      const bothFailed = await adapter.send("tenant-alpha", msg);
      expect(attempts).toBe(2);
      expect(bothFailed.status).toBe("failed");
      expect(bothFailed.retryable).toBe(true);

      // 3) Timeout pós-envio (UND_ERR_HEADERS_TIMEOUT) -> SEM retry + status=unknown + retryable=false
      attempts = 0;
      globalThis.fetch = (async () => {
        attempts++;
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("Headers Timeout Error"), {
            code: "UND_ERR_HEADERS_TIMEOUT",
          }),
        });
      }) as typeof fetch;

      const uncertain = await adapter.send("tenant-alpha", msg);
      expect(attempts).toBe(1);
      expect(uncertain.status).toBe("unknown");
      expect(uncertain.retryable).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
      console.warn = origWarn;
      console.error = origError;
    }
  });

  it("S4: GracefulShutdown força terminate em WebSockets travados, usa closeAllConnections no drain HTTP e registra SSE MCP/Baileys", async () => {
    // 1) WebSocket cliente não responsivo (ignora close(1001), só libera no terminate)
    let closeCalled = false;
    let terminateCalled = false;
    let serverCloseCallback: (() => void) | null = null;
    const fakeWs = {
      close: () => {
        closeCalled = true;
      },
      terminate: () => {
        terminateCalled = true;
        serverCloseCallback?.();
      },
    };
    const fakeWss = {
      clients: new Set([fakeWs]),
      close: (cb?: () => void) => {
        serverCloseCallback = cb ?? null;
      },
    };

    const wsStart = Date.now();
    await closeWebSocketServerGracefully(fakeWss, { graceMs: 30, hardTimeoutMs: 200 });
    expect(closeCalled).toBe(true);
    expect(terminateCalled).toBe(true);
    expect(Date.now() - wsStart).toBeLessThan(180);

    // 2) drainHttpServer aciona closeAllConnections quando conexão fica pendurada além do timeout
    let closeAllCalled = false;
    let requestArrived!: () => void;
    const arrivedPromise = new Promise<void>((r) => {
      requestArrived = r;
    });
    const activeResponses = new Set<http.ServerResponse>();
    const server = http.createServer((_req, res) => {
      activeResponses.add(res);
      res.on("close", () => activeResponses.delete(res));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(": open\n\n");
      requestArrived();
      // Intencionalmente nunca chama res.end() para simular stream travado
    });
    const origCloseAll =
      typeof server.closeAllConnections === "function"
        ? server.closeAllConnections.bind(server)
        : null;
    server.closeAllConnections = () => {
      closeAllCalled = true;
      for (const r of activeResponses) {
        try {
          r.destroy();
        } catch {
          // ignore
        }
      }
      origCloseAll?.();
    };

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    registerHttpServerForShutdown(server);

    const clientReq = http.get(`http://127.0.0.1:${port}/hung-stream`, (res) => {
      res.resume();
    });
    clientReq.on("error", () => {});
    await arrivedPromise;

    const start = Date.now();
    await executeGracefulShutdown("SIGTERM", {
      phaseTimeoutsMs: { workers: 100, http: 350, services: 100, database: 100 },
      totalTimeoutMs: 1_500,
    });
    const elapsed = Date.now() - start;
    clientReq.destroy();

    expect(closeAllCalled).toBe(true);
    expect(server.listening).toBe(false);
    expect(elapsed).toBeLessThan(1_000);

    // 3) Confirma integração nos endpoints SSE (mcp.ts e baileys/connect.ts) e plugin websocket.ts
    const mcpSrc = readSrc("src/routes/api/mcp.ts");
    const baileysConnectSrc = readSrc("src/routes/api/baileys/connect.ts");
    const wsPluginSrc = readSrc("server/plugins/websocket.ts");
    expect(mcpSrc).toContain("registerActiveSseCloser(close)");
    expect(baileysConnectSrc).toContain("registerActiveSseCloser(close)");
    expect(wsPluginSrc).toContain("closeWebSocketServerGracefully(wss)");
    expect(wsPluginSrc).toContain("closeWebSocketServerGracefully(lcWss)");
  });

  it("S5: Todos os 6 pontos de inserção de notas internas gravam provider explícito ('system' ou 'internal') sem cair no default 'baileys'", () => {
    const dealContextSrc = readSrc("src/lib/crm/conversation-deal-context.ts");
    const autoInsertIdx = dealContextSrc.indexOf("id: `context-auto-${changeId}`");
    expect(autoInsertIdx).toBeGreaterThan(-1);
    expect(dealContextSrc.slice(autoInsertIdx, autoInsertIdx + 350)).toContain(
      'provider: "system"',
    );

    const outboundSrc = readSrc("src/lib/whatsapp/outbound.ts");
    const internalBranchIdx = outboundSrc.indexOf("if (isInternalNote)");
    expect(internalBranchIdx).toBeGreaterThan(-1);
    expect(outboundSrc.slice(internalBranchIdx, internalBranchIdx + 500)).toContain(
      'provider: payload.senderType === "system" ? "system" : "internal"',
    );

    const chatsSrc = readSrc("src/routes/api/chats.ts");
    expect(chatsSrc).toContain(
      '...(isInternalNote ? { provider: senderType === "system" ? "system" : "internal" } : {}),',
    );

    const tagTaskSrc = readSrc("src/routes/api/chats/tag-task.ts");
    const tagInsertIdx = tagTaskSrc.indexOf("await tx.insert(messages).values({");
    expect(tagInsertIdx).toBeGreaterThan(-1);
    const tagInsertEnd = tagTaskSrc.indexOf("});", tagInsertIdx);
    expect(tagTaskSrc.slice(tagInsertIdx, tagInsertEnd)).toContain('provider: "system"');

    const updateQueueSrc = readSrc("src/routes/api/chats/update-queue.ts");
    const sysQueueIdx = updateQueueSrc.indexOf("if (systemMessageText)");
    expect(sysQueueIdx).toBeGreaterThan(-1);
    const sysQueueEnd = updateQueueSrc.indexOf("});", sysQueueIdx);
    expect(updateQueueSrc.slice(sysQueueIdx, sysQueueEnd)).toContain('provider: "system"');

    const evidenceSrc = readSrc("src/routes/api/commercial/directives/$directiveId/evidence.ts");
    const evidenceInsertIdx = evidenceSrc.indexOf("await tx.insert(messages).values({");
    expect(evidenceInsertIdx).toBeGreaterThan(-1);
    const evidenceInsertEnd = evidenceSrc.indexOf("});", evidenceInsertIdx);
    expect(evidenceSrc.slice(evidenceInsertIdx, evidenceInsertEnd)).toContain('provider: "system"');
  });
});
