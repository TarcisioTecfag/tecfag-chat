import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  buildContentDispositionAttachment,
  createMediaPresignedUrl,
  encodeRfc3986,
  resolveMediaFileBuffer,
  shouldServeMediaFromObjectStorage,
  type MediaObjectStorageConfig,
} from "../src/lib/object-storage";
import { buildInternalMediaDownloadUrl } from "../src/lib/chat/message-context-menu";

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
});
