import { describe, expect, it } from "bun:test";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  buildAuthenticatedMediaObjectUrl,
  buildContentAddressedMediaKey,
  buildContentDispositionAttachment,
  buildSignedLivechatMediaUrl,
  createMediaPresignedUrl,
  encodeRfc3986,
  headMediaObject,
  isTenantOwnedStorageKey,
  parseDataUrlToBuffer,
  persistDataUrlToObjectStorage,
  prepareMediaFileStorage,
  putMediaObjectBuffer,
  resolveMediaFileBuffer,
  shouldServeMediaFromObjectStorage,
  signPublicStorageKey,
  signS3PutHeaders,
  verifySignedPublicStorageKey,
  type MediaObjectStorageConfig,
} from "../src/lib/object-storage";
import { buildDealFileHttpResponse, resolveDealFileSource } from "../src/lib/crm/deal-file-storage";
import {
  extractKnowledgeInlineBase64,
  isMemoryAboveGuard,
  StorageMigrationWorker,
  stripKnowledgeInlineBase64,
  verifyUploadedObjectIntegrity,
} from "../src/lib/storage-migration-service";
import { buildInternalMediaDownloadUrl } from "../src/lib/chat/message-context-menu";
import {
  MAX_META_INBOUND_MEDIA_BYTES,
  MAX_META_INBOUND_MEDIA_MB,
} from "../src/lib/whatsapp/meta-media-error";

const root = path.resolve(import.meta.dir, "..");

describe("Object Storage Híbrido para Mídias (SigV4 + Redirect 302 + Fallback PostgreSQL)", () => {
  it("gera assinatura idêntica ao vetor oficial AWS Signature V4 (S3 Presigned GET)", () => {
    // Vetor oficial da documentação AWS S3 SigV4 Query Parameters:
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
    const awsTestConfig: MediaObjectStorageConfig = {
      endpoint: "https://s3.amazonaws.com",
      bucket: "examplebucket",
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      forcePathStyle: false,
    };

    const signed = createMediaPresignedUrl({
      storageKey: "test.txt",
      method: "GET",
      expiresInSeconds: 86400,
      now: new Date("2013-05-24T00:00:00Z"),
      config: awsTestConfig,
    });

    expect(signed).toBe(
      "https://examplebucket.s3.amazonaws.com/test.txt" +
        "?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
        "&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request" +
        "&X-Amz-Date=20130524T000000Z" +
        "&X-Amz-Expires=86400" +
        "&X-Amz-SignedHeaders=host" +
        "&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });

  it("monta URL virtual-host para Railway Storage Bucket com response-content-type e attachment UTF-8", () => {
    const config: MediaObjectStorageConfig = {
      endpoint: "https://t3.storageapi.dev",
      bucket: "demo-media-bucket",
      region: "auto",
      accessKeyId: "tid_test_key",
      secretAccessKey: "tsec_test_secret",
    };

    const disposition = buildContentDispositionAttachment("Proposta Comercial — São Paulo.pdf");
    expect(disposition).toContain('attachment; filename="Proposta Comercial _ Sao Paulo.pdf"');
    expect(disposition).toContain(
      "filename*=UTF-8''Proposta%20Comercial%20%E2%80%94%20S%C3%A3o%20Paulo.pdf",
    );

    const signed = createMediaPresignedUrl({
      storageKey: "tenant-x/rdc/objects/ab/cd/123456.pdf",
      method: "GET",
      expiresInSeconds: 900,
      contentType: "application/pdf",
      contentDisposition: disposition,
      now: new Date("2026-12-01T12:00:00Z"),
      config,
    });

    const parsed = new URL(signed);
    expect(parsed.hostname).toBe("demo-media-bucket.t3.storageapi.dev");
    expect(parsed.pathname).toBe("/tenant-x/rdc/objects/ab/cd/123456.pdf");
    expect(parsed.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(parsed.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(parsed.searchParams.get("response-content-type")).toBe("application/pdf");
    expect(parsed.searchParams.get("response-content-disposition")).toBe(disposition);
    expect(parsed.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]{64}$/);
  });

  it("codifica caracteres RFC 3986 corretamente e protege Content-Disposition contra header injection", () => {
    expect(encodeRfc3986("foto (1)!'*.webp")).toBe("foto%20%281%29%21%27%2A.webp");
    const safe = buildContentDispositionAttachment("evil\r\nX-Injected: 1\nfile.pdf");
    expect(safe).not.toContain("\r");
    expect(safe).not.toContain("\n");
    expect(safe.startsWith('attachment; filename="')).toBe(true);
  });

  it("decide corretamente entre servir do PostgreSQL (base64_data) e do Object Storage (s3_bucket)", () => {
    expect(
      shouldServeMediaFromObjectStorage({
        storageProvider: "postgres_base64",
        storageKey: null,
        base64Data: "SGVsbG8=",
      }),
    ).toBe(false);

    expect(
      shouldServeMediaFromObjectStorage({
        storageProvider: "s3_bucket",
        storageKey: "t/rdc/objects/aa/bb/hash.webp",
        base64Data: null,
      }),
    ).toBe(true);

    expect(
      shouldServeMediaFromObjectStorage({
        storageProvider: "postgres_base64",
        storageKey: "t/rdc/objects/aa/bb/hash.mp4",
        base64Data: null,
      }),
    ).toBe(true);
  });

  it("resolveMediaFileBuffer suporta base64Data legado e busca binária no Bucket via URL assinada", async () => {
    const legacy = await resolveMediaFileBuffer({
      base64Data: Buffer.from("conteudo-postgres").toString("base64"),
      mimeType: "audio/ogg",
      storageProvider: "postgres_base64",
      storageKey: null,
    });
    expect(legacy?.source).toBe("postgres_base64");
    expect(legacy?.mimeType).toBe("audio/ogg");
    expect(legacy?.buffer.toString("utf8")).toBe("conteudo-postgres");

    // Servidor HTTP local simulando endpoint S3 path-style
    const payload = Buffer.from("conteudo-bucket-binario");
    let capturedPath = "";
    const server = http.createServer((req, res) => {
      capturedPath = req.url || "";
      res.writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Content-Length": String(payload.length),
      });
      res.end(payload);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const bucketResult = await resolveMediaFileBuffer(
        {
          base64Data: null,
          mimeType: "audio/mpeg",
          storageProvider: "s3_bucket",
          storageKey: "t/rdc/objects/00/11/sample.mp3",
        },
        {
          config: {
            endpoint: `http://127.0.0.1:${port}`,
            bucket: "test-bucket",
            region: "auto",
            accessKeyId: "key",
            secretAccessKey: "secret",
            forcePathStyle: true,
          },
        },
      );

      expect(bucketResult?.source).toBe("s3_bucket");
      expect(bucketResult?.mimeType).toBe("audio/mpeg");
      expect(bucketResult?.buffer.toString("utf8")).toBe("conteudo-bucket-binario");
      expect(capturedPath).toContain("/test-bucket/t/rdc/objects/00/11/sample.mp3?");
      expect(capturedPath).toContain("X-Amz-Signature=");
    } finally {
      server.close();
    }
  });

  it("buildInternalMediaDownloadUrl anexa download=1 e fileName apenas em rotas internas /api/baileys/media", () => {
    expect(
      buildInternalMediaDownloadUrl("/api/baileys/media?messageId=msg_rdc_1", "proposta.pdf"),
    ).toBe("/api/baileys/media?messageId=msg_rdc_1&download=1&fileName=proposta.pdf");

    expect(
      buildInternalMediaDownloadUrl("/api/valentina/catalog-images?action=rawImage", "foto.jpg"),
    ).toBe("/api/valentina/catalog-images?action=rawImage");
  });

  it("rota /api/baileys/media preserva isolamento multi-tenant, RBAC de conversa e usa 302 para o Bucket", () => {
    const src = readFileSync(path.join(root, "src/routes/api/baileys/media.ts"), "utf8");
    expect(src).toContain("requireSession(request)");
    expect(src).toContain("const tenantId = session.tenantId;");
    expect(src).toContain("requireConversationAccess(session, conversationId)");
    expect(src).toContain("shouldServeMediaFromObjectStorage");
    expect(src).toContain("createMediaPresignedUrl");
    expect(src).toContain("status: 302");
    expect(src).toContain('"Cache-Control": "private, no-store"');
    expect(src).not.toMatch(/["'](valem|tecfag)["']/i);
  });

  it("transcribe-audio devolve tanto transcription quanto mediaInterpretation e a UI lê ambos", () => {
    const apiSrc = readFileSync(
      path.join(root, "src/routes/api/chats/transcribe-audio.ts"),
      "utf8",
    );
    const chatPanelSrc = readFileSync(path.join(root, "src/components/chat/ChatPanel.tsx"), "utf8");
    const miniChatSrc = readFileSync(
      path.join(root, "src/components/crm/CrmChatWidget.tsx"),
      "utf8",
    );

    expect(apiSrc).toContain("resolveMediaFileBuffer");
    expect(apiSrc).toContain("mediaInterpretation: cachedTranscript");
    expect(apiSrc).toContain("mediaInterpretation: transcription");
    expect(chatPanelSrc).toContain("data?.transcription");
    expect(miniChatSrc).toContain("data?.transcription");
  });

  it("buildContentAddressedMediaKey isola chaves por tenant e infere extensão por MIME/nome", () => {
    const hash = crypto.createHash("sha256").update("video-teste").digest("hex");
    const keyA = buildContentAddressedMediaKey({
      tenantId: "tenant-alpha",
      sha256: hash,
      mimeType: "video/mp4",
      fileName: "maquina.mov",
    });
    const keyB = buildContentAddressedMediaKey({
      tenantId: "tenant-beta",
      sha256: hash,
      mimeType: "application/octet-stream",
      fileName: "proposta.PDF",
    });

    expect(keyA).toBe(
      `tenant-alpha/media/objects/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}.mp4`,
    );
    expect(keyB).toBe(
      `tenant-beta/media/objects/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}.pdf`,
    );
    expect(keyA.startsWith("tenant-alpha/")).toBe(true);
    expect(keyB.startsWith("tenant-beta/")).toBe(true);
    expect(() =>
      buildContentAddressedMediaKey({ tenantId: "", sha256: hash, mimeType: "image/jpeg" }),
    ).toThrow();
  });

  it("signS3PutHeaders gera Authorization AWS4-HMAC-SHA256 com headers ordenados e SHA-256 do payload", () => {
    const config: MediaObjectStorageConfig = {
      endpoint: "https://t3.storageapi.dev",
      bucket: "demo-bucket",
      region: "auto",
      accessKeyId: "tid_key_1",
      secretAccessKey: "tsec_secret_1",
    };
    const payloadHash = crypto.createHash("sha256").update("hello-s3").digest("hex");
    const signed = signS3PutHeaders({
      storageKey: "tenant-x/media/objects/aa/bb/file.mp4",
      contentType: "video/mp4",
      payloadSha256Hex: payloadHash,
      now: new Date("2026-12-01T14:00:00Z"),
      config,
    });

    expect(signed.url).toBe(
      "https://demo-bucket.t3.storageapi.dev/tenant-x/media/objects/aa/bb/file.mp4",
    );
    expect(signed.headers["Content-Type"]).toBe("video/mp4");
    expect(signed.headers["x-amz-content-sha256"]).toBe(payloadHash);
    expect(signed.headers["x-amz-date"]).toBe("20261201T140000Z");
    expect(signed.headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=tid_key_1\/20261201\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/,
    );
  });

  it("putMediaObjectBuffer e prepareMediaFileStorage fazem PUT assinado, retry em 408/503 e round-trip com resolveMediaFileBuffer", async () => {
    const store = new Map<string, { body: Buffer; contentType: string }>();
    let putAttempts = 0;

    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "PUT") {
        putAttempts++;
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        req.on("end", () => {
          if (putAttempts === 1) {
            res.writeHead(408, { "Content-Type": "application/xml" });
            res.end("<Error><Code>RequestCanceled</Code></Error>");
            return;
          }
          const body = Buffer.concat(chunks);
          const expectedHash = crypto.createHash("sha256").update(body).digest("hex");
          expect(req.headers["x-amz-content-sha256"]).toBe(expectedHash);
          expect(String(req.headers.authorization || "")).toContain("AWS4-HMAC-SHA256");
          store.set(reqUrl.pathname, {
            body,
            contentType: String(req.headers["content-type"] || "application/octet-stream"),
          });
          res.writeHead(200, { ETag: `"${expectedHash.slice(0, 16)}"` });
          res.end();
        });
        return;
      }

      if (req.method === "GET") {
        const entry = store.get(reqUrl.pathname);
        if (!entry) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": entry.contentType,
          "Content-Length": String(entry.body.length),
        });
        res.end(entry.body);
        return;
      }

      res.writeHead(405);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const config: MediaObjectStorageConfig = {
      endpoint: `http://127.0.0.1:${port}`,
      bucket: "test-bucket",
      region: "auto",
      accessKeyId: "key",
      secretAccessKey: "secret",
      forcePathStyle: true,
    };

    try {
      const sampleVideo = Buffer.from("fake-mp4-video-binary-payload-25mb-equivalent");
      const prepared = await prepareMediaFileStorage({
        tenantId: "tenant-media-a",
        buffer: sampleVideo,
        mimeType: "video/mp4",
        fileName: "video-cliente.mp4",
        config,
      });

      expect(putAttempts).toBe(2);
      expect(prepared.storageProvider).toBe("s3_bucket");
      expect(prepared.base64Data).toBeNull();
      expect(prepared.fileSize).toBe(sampleVideo.length);
      expect(prepared.storageKey).toMatch(
        /^tenant-media-a\/media\/objects\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{64}\.mp4$/,
      );

      const resolved = await resolveMediaFileBuffer(
        {
          base64Data: prepared.base64Data,
          mimeType: "video/mp4",
          storageProvider: prepared.storageProvider,
          storageKey: prepared.storageKey,
        },
        { config },
      );
      expect(resolved?.source).toBe("s3_bucket");
      expect(resolved?.buffer.equals(sampleVideo)).toBe(true);

      // Sem config (ambiente local/dev): fallback transparente para postgres_base64
      const localPrepared = await prepareMediaFileStorage({
        tenantId: "tenant-media-a",
        buffer: sampleVideo,
        mimeType: "video/mp4",
        fileName: "video-cliente.mp4",
        config: null,
      });
      expect(localPrepared.storageProvider).toBe("postgres_base64");
      expect(localPrepared.storageKey).toBeNull();
      expect(localPrepared.base64Data).toBe(sampleVideo.toString("base64"));

      // Quando o Bucket falha: arquivo pequeno faz fallback para postgres_base64; arquivo grande lança erro
      const brokenConfig: MediaObjectStorageConfig = {
        ...config,
        endpoint: "http://127.0.0.1:1",
      };
      const smallFallback = await prepareMediaFileStorage({
        tenantId: "tenant-media-a",
        buffer: Buffer.from("pequeno"),
        mimeType: "image/jpeg",
        config: brokenConfig,
        maxAttempts: 1,
        timeoutMs: 1000,
        maxPostgresFallbackBytes: 100,
      });
      expect(smallFallback.storageProvider).toBe("postgres_base64");
      expect(smallFallback.base64Data).toBe(Buffer.from("pequeno").toString("base64"));

      await expect(
        prepareMediaFileStorage({
          tenantId: "tenant-media-a",
          buffer: Buffer.alloc(200, 1),
          mimeType: "video/mp4",
          config: brokenConfig,
          maxAttempts: 1,
          timeoutMs: 1000,
          maxPostgresFallbackBytes: 100,
        }),
      ).rejects.toThrow();

      // Garante também uso direto de putMediaObjectBuffer
      const directKey = buildContentAddressedMediaKey({
        tenantId: "tenant-media-b",
        sha256: prepared.sha256,
        mimeType: "video/mp4",
      });
      const direct = await putMediaObjectBuffer({
        storageKey: directKey,
        buffer: sampleVideo,
        contentType: "video/mp4",
        config,
      });
      expect(direct.storageKey).toBe(directKey);
      expect(direct.size).toBe(sampleVideo.length);
    } finally {
      server.close();
    }
  });

  it("todos os pontos de gravação de media_files usam prepareMediaFileStorage e Meta inbound suporta até 100 MB", () => {
    expect(MAX_META_INBOUND_MEDIA_MB).toBe(100);
    expect(MAX_META_INBOUND_MEDIA_BYTES).toBe(100 * 1024 * 1024);

    const writerFiles = [
      "src/lib/whatsapp/inbound.ts",
      "src/lib/whatsapp/adapters/meta.ts",
      "src/lib/baileys/session-manager.ts",
      "src/routes/api/whatsapp/send.ts",
      "src/routes/api/baileys/send-media.ts",
      "src/routes/api/chats.ts",
      "src/lib/valentina/industrial-outbound.ts",
      "src/lib/valentina/sdr-channel-sender.ts",
      "src/lib/valentina/sdr-engine.ts",
      "src/lib/livechat/site-delivery.ts",
      "src/lib/livechat/site-industrial-adapter.ts",
    ];

    for (const relPath of writerFiles) {
      const content = readFileSync(path.join(root, relPath), "utf8");
      expect(content).toContain("prepareMediaFileStorage");
    }

    const metaAdapterSrc = readFileSync(
      path.join(root, "src/lib/whatsapp/adapters/meta.ts"),
      "utf8",
    );
    expect(metaAdapterSrc).toContain("MAX_META_INBOUND_MEDIA_BYTES");
    expect(metaAdapterSrc).not.toContain("const maxBytes = 20 * 1024 * 1024");
  });

  it("namespaces isolam objetos por tenant e isTenantOwnedStorageKey bloqueia cross-tenant e path traversal", () => {
    const hash = crypto.createHash("sha256").update("payload-ns").digest("hex");
    const crmKey = buildContentAddressedMediaKey({
      tenantId: "tenant-alpha",
      sha256: hash,
      mimeType: "application/pdf",
      namespace: "crm-files",
    });
    const kbKey = buildContentAddressedMediaKey({
      tenantId: "tenant-alpha",
      sha256: hash,
      mimeType: "image/png",
      namespace: "knowledge",
    });
    const avKey = buildContentAddressedMediaKey({
      tenantId: "tenant-alpha",
      sha256: hash,
      mimeType: "image/jpeg",
      namespace: "avatars",
    });

    expect(crmKey).toContain("tenant-alpha/crm-files/objects/");
    expect(kbKey).toContain("tenant-alpha/knowledge/objects/");
    expect(avKey).toContain("tenant-alpha/avatars/objects/");

    expect(isTenantOwnedStorageKey("tenant-alpha", crmKey)).toBe(true);
    expect(isTenantOwnedStorageKey("tenant-beta", crmKey)).toBe(false);
    expect(isTenantOwnedStorageKey("tenant-alpha", "tenant-alpha/../tenant-beta/file.pdf")).toBe(false);
    expect(isTenantOwnedStorageKey("tenant-alpha", "tenant-alpha\\secret.pdf")).toBe(false);
    expect(isTenantOwnedStorageKey("tenant-alpha", "")).toBe(false);
  });

  it("signPublicStorageKey / verifySignedPublicStorageKey protege URLs públicas do LiveChat com HMAC", () => {
    const hash = crypto.createHash("sha256").update("livechat-file").digest("hex");
    const key = buildContentAddressedMediaKey({
      tenantId: "tenant-site",
      sha256: hash,
      mimeType: "image/webp",
      namespace: "livechat",
    });
    const sig = signPublicStorageKey(key);
    expect(sig).toMatch(/^[a-f0-9]{32}$/);
    expect(verifySignedPublicStorageKey(key, sig)).toBe(true);
    expect(verifySignedPublicStorageKey(`${key}.tampered`, sig)).toBe(false);
    expect(verifySignedPublicStorageKey(key, "0".repeat(32))).toBe(false);
    expect(verifySignedPublicStorageKey(key, "short")).toBe(false);

    const signedUrl = buildSignedLivechatMediaUrl(key, {
      contentType: "image/webp",
      fileName: "foto.webp",
    });
    expect(signedUrl).toContain("/api/livechat/media?");
    expect(signedUrl).toContain(`sig=${sig}`);

    const authUrl = buildAuthenticatedMediaObjectUrl(key, {
      kind: "avatar",
      contentType: "image/webp",
    });
    expect(authUrl).toContain("/api/media/object?");
    expect(authUrl).toContain("kind=avatar");
  });

  it("parseDataUrlToBuffer, persistDataUrlToObjectStorage e headMediaObject operam em round-trip com S3 mock", async () => {
    const rawBytes = Buffer.from("fake-avatar-jpeg-bytes-123456");
    const dataUrl = `data:image/jpeg;base64,${rawBytes.toString("base64")}`;
    const parsed = parseDataUrlToBuffer(dataUrl);
    expect(parsed?.mimeType).toBe("image/jpeg");
    expect(parsed?.buffer.equals(rawBytes)).toBe(true);
    expect(parseDataUrlToBuffer("https://example.com/avatar.jpg")).toBeNull();

    const store = new Map<string, { body: Buffer; contentType: string }>();
    let headAttempts = 0;
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "PUT") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(Buffer.from(c)));
        req.on("end", () => {
          const body = Buffer.concat(chunks);
          store.set(reqUrl.pathname, {
            body,
            contentType: String(req.headers["content-type"] || "application/octet-stream"),
          });
          res.writeHead(200, { ETag: '"ok-etag"' });
          res.end();
        });
        return;
      }
      if (req.method === "HEAD") {
        headAttempts++;
        if (headAttempts === 1) {
          res.writeHead(408);
          res.end();
          return;
        }
        const entry = store.get(reqUrl.pathname);
        if (!entry) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": entry.contentType,
          "Content-Length": String(entry.body.length),
          ETag: '"ok-etag"',
        });
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const config: MediaObjectStorageConfig = {
      endpoint: `http://127.0.0.1:${port}`,
      bucket: "test-bucket",
      region: "auto",
      accessKeyId: "k",
      secretAccessKey: "s",
      forcePathStyle: true,
    };

    try {
      const persistedAvatar = await persistDataUrlToObjectStorage({
        tenantId: "tenant-x",
        rawValue: dataUrl,
        namespace: "avatars",
        fileName: "op.jpg",
        config,
      });
      expect(persistedAvatar.migrated).toBe(true);
      expect(persistedAvatar.storageKey).toContain("tenant-x/avatars/objects/");
      expect(persistedAvatar.value).toContain("/api/media/object?");

      const headOk = await headMediaObject(persistedAvatar.storageKey!, { config });
      expect(headOk.exists).toBe(true);
      expect(headOk.contentLength).toBe(rawBytes.length);

      const headMissing = await headMediaObject("tenant-x/avatars/objects/00/00/missing.jpg", {
        config,
      });
      expect(headMissing.exists).toBe(false);

      const verifiedOk = await verifyUploadedObjectIntegrity(
        persistedAvatar.storageKey!,
        rawBytes.length,
        { config },
      );
      expect(verifiedOk.ok).toBe(true);

      const verifiedMismatch = await verifyUploadedObjectIntegrity(
        persistedAvatar.storageKey!,
        rawBytes.length + 1,
        { config },
      );
      expect(verifiedMismatch.ok).toBe(false);
      expect(verifiedMismatch.reason).toContain("Content-Length divergente");

      const persistedLivechat = await persistDataUrlToObjectStorage({
        tenantId: "tenant-x",
        rawValue: dataUrl,
        namespace: "livechat",
        fileName: "foto.jpg",
        config,
      });
      expect(persistedLivechat.migrated).toBe(true);
      expect(persistedLivechat.value).toContain("/api/livechat/media?");

      // URL que já não é data: permanece intacta
      const passthrough = await persistDataUrlToObjectStorage({
        tenantId: "tenant-x",
        rawValue: "/api/media/object?key=already",
        namespace: "avatars",
        config,
      });
      expect(passthrough.migrated).toBe(false);
      expect(passthrough.value).toBe("/api/media/object?key=already");
    } finally {
      server.close();
    }
  });

  it("crm_deal_files redireciona 302 para S3 quando storageProvider === 's3_bucket'", async () => {
    const prevEndpoint = process.env.MEDIA_BUCKET_ENDPOINT;
    const prevBucket = process.env.MEDIA_BUCKET_NAME;
    const prevAccess = process.env.MEDIA_BUCKET_ACCESS_KEY_ID;
    const prevSecret = process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY;

    process.env.MEDIA_BUCKET_ENDPOINT = "https://t3.storageapi.dev";
    process.env.MEDIA_BUCKET_NAME = "demo-media-bucket";
    process.env.MEDIA_BUCKET_ACCESS_KEY_ID = "tid_key";
    process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY = "tsec_secret";

    try {
      const sampleFile = {
        id: "df-1",
        dealId: "deal-1",
        fileName: "proposta.pdf",
        fileSize: 1024,
        mimeType: "application/pdf",
        storagePath: "uploads/crm/df-1.pdf",
        storageProvider: "s3_bucket",
        storageKey: "tenant-crm/crm-files/objects/aa/bb/0123456789abcdef.pdf",
        metadata: {},
      };
      const resolved = await resolveDealFileSource("tenant-crm", sampleFile);
      expect(resolved?.kind).toBe("s3_redirect");

      const resp = await buildDealFileHttpResponse({
        request: new Request("https://app.example.com/api/crm/deals/deal-1/files?fileId=df-1&download=1"),
        tenantId: "tenant-crm",
        file: sampleFile,
        isDownload: true,
        corsHeaders: {},
        headOnly: false,
      });
      expect(resp.status).toBe(302);
      const location = resp.headers.get("location") || "";
      expect(location).toContain("demo-media-bucket.t3.storageapi.dev");
      expect(location).toContain("tenant-crm/crm-files/objects/aa/bb/0123456789abcdef.pdf");
      expect(location).toContain("X-Amz-Signature=");
    } finally {
      if (prevEndpoint === undefined) delete process.env.MEDIA_BUCKET_ENDPOINT;
      else process.env.MEDIA_BUCKET_ENDPOINT = prevEndpoint;
      if (prevBucket === undefined) delete process.env.MEDIA_BUCKET_NAME;
      else process.env.MEDIA_BUCKET_NAME = prevBucket;
      if (prevAccess === undefined) delete process.env.MEDIA_BUCKET_ACCESS_KEY_ID;
      else process.env.MEDIA_BUCKET_ACCESS_KEY_ID = prevAccess;
      if (prevSecret === undefined) delete process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY;
      else process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY = prevSecret;
    }
  });

  it("helpers de limpeza de knowledge_files preservam [FORMATO_REAL:...] e texto; Etapa 2 bloqueia purge sem confirmPurge", async () => {
    const raw = "[FORMATO_REAL:/knowledge-media/kf-1.png] Seladora FR900[BASE64:QUJDRA==]";
    expect(extractKnowledgeInlineBase64(raw)).toBe("QUJDRA==");
    expect(stripKnowledgeInlineBase64(raw)).toBe(
      "[FORMATO_REAL:/knowledge-media/kf-1.png] Seladora FR900",
    );
    expect(isMemoryAboveGuard(2000 * 1024 * 1024, 1800)).toBe(true);
    expect(isMemoryAboveGuard(900 * 1024 * 1024, 1800)).toBe(false);

    // Verifica que verifyUploadedObjectIntegrity rejeita 404 com headFn mockado
    const missingCheck = await verifyUploadedObjectIntegrity("tenant/media/objects/a/b/c.jpg", 10, {
      headFn: async () => ({ exists: false, contentLength: null, contentType: null, etag: null }),
    });
    expect(missingCheck.ok).toBe(false);

    // Verifica que StorageMigrationWorker exige confirmPurge === true para Etapa 2
    const prevEndpoint = process.env.MEDIA_BUCKET_ENDPOINT;
    const prevBucket = process.env.MEDIA_BUCKET_NAME;
    const prevAccess = process.env.MEDIA_BUCKET_ACCESS_KEY_ID;
    const prevSecret = process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY;
    process.env.MEDIA_BUCKET_ENDPOINT = "https://t3.storageapi.dev";
    process.env.MEDIA_BUCKET_NAME = "demo";
    process.env.MEDIA_BUCKET_ACCESS_KEY_ID = "k";
    process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY = "s";
    try {
      const worker = new StorageMigrationWorker();
      const denied = worker.start({
        mode: "purge_verified_db_blobs",
        confirmPurge: false,
      });
      expect(denied.started).toBe(false);
      expect(denied.reason).toContain("confirmPurge: true");
    } finally {
      if (prevEndpoint === undefined) delete process.env.MEDIA_BUCKET_ENDPOINT;
      else process.env.MEDIA_BUCKET_ENDPOINT = prevEndpoint;
      if (prevBucket === undefined) delete process.env.MEDIA_BUCKET_NAME;
      else process.env.MEDIA_BUCKET_NAME = prevBucket;
      if (prevAccess === undefined) delete process.env.MEDIA_BUCKET_ACCESS_KEY_ID;
      else process.env.MEDIA_BUCKET_ACCESS_KEY_ID = prevAccess;
      if (prevSecret === undefined) delete process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY;
      else process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY = prevSecret;
    }
  });

  it("rotas novas de mídia (/api/media/object, /api/livechat/media e /api/admin/storage-migration) seguem isolamento e segurança", () => {
    const mediaObjSrc = readFileSync(path.join(root, "src/routes/api/media/object.ts"), "utf8");
    expect(mediaObjSrc).toContain("requireSession(request)");
    expect(mediaObjSrc).toContain("const tenantId = session.tenantId;");
    expect(mediaObjSrc).toContain("isTenantOwnedStorageKey(tenantId, storageKey)");
    expect(mediaObjSrc).not.toMatch(/["'](valem|tecfag)["']/i);

    const livechatMediaSrc = readFileSync(
      path.join(root, "src/routes/api/livechat/media.ts"),
      "utf8",
    );
    expect(livechatMediaSrc).toContain("verifySignedPublicStorageKey");
    expect(livechatMediaSrc).toContain("/livechat/objects/");

    const adminMigSrc = readFileSync(
      path.join(root, "src/routes/api/admin/storage-migration.ts"),
      "utf8",
    );
    expect(adminMigSrc).toContain("requireSession(request)");
    expect(adminMigSrc).toContain('session.operator.role !== "admin"');
    expect(adminMigSrc).toContain("confirmPurge");
    expect(adminMigSrc).not.toMatch(/["'](valem|tecfag)["']/i);

    const migServiceSrc = readFileSync(
      path.join(root, "src/lib/storage-migration-service.ts"),
      "utf8",
    );
    const migServiceCodeOnly = migServiceSrc
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(migServiceCodeOnly).not.toMatch(/VACUUM\s+FULL/i);
  });
});
