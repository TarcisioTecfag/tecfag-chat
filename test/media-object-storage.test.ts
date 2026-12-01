import { describe, expect, it } from "bun:test";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  buildContentAddressedMediaKey,
  buildContentDispositionAttachment,
  createMediaPresignedUrl,
  encodeRfc3986,
  prepareMediaFileStorage,
  putMediaObjectBuffer,
  resolveMediaFileBuffer,
  shouldServeMediaFromObjectStorage,
  signS3PutHeaders,
  type MediaObjectStorageConfig,
} from "../src/lib/object-storage";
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
});
