// @ts-expect-error bun:test is provided by Bun runtime
import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  buildDealFileHttpResponse,
  parseHttpByteRange,
  reassembleBufferFromBase64Chunks,
  resolveDealFileMimeType,
  resolveDealFileSource,
  splitBufferIntoBase64Chunks,
} from "../deal-file-storage";
import { CrmNotFoundError, handleCrmError } from "../crm-service";
import {
  ensureDownloadParamOnFileUrl,
  ensureProxyParamOnFileUrl,
  stripDownloadParamFromFileUrl,
} from "../../../components/crm/DealFilePreviewModal";

const SAVED_BUCKET_ENV = {
  MEDIA_BUCKET_ENDPOINT: process.env.MEDIA_BUCKET_ENDPOINT,
  MEDIA_BUCKET_NAME: process.env.MEDIA_BUCKET_NAME,
  MEDIA_BUCKET_ACCESS_KEY_ID: process.env.MEDIA_BUCKET_ACCESS_KEY_ID,
  MEDIA_BUCKET_SECRET_ACCESS_KEY: process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY,
  MEDIA_BUCKET_REGION: process.env.MEDIA_BUCKET_REGION,
};

function setMockBucketEnv() {
  process.env.MEDIA_BUCKET_ENDPOINT = "https://t3.storageapi.dev";
  process.env.MEDIA_BUCKET_NAME = "valem-media-test";
  process.env.MEDIA_BUCKET_ACCESS_KEY_ID = "test-access-key";
  process.env.MEDIA_BUCKET_SECRET_ACCESS_KEY = "test-secret-key";
  process.env.MEDIA_BUCKET_REGION = "auto";
}

function restoreBucketEnv() {
  for (const [key, value] of Object.entries(SAVED_BUCKET_ENV)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

describe("CRM Deal File Durable Storage & HTTP Range Streaming", () => {
  afterEach(() => {
    restoreBucketEnv();
  });

  it("divide e remonta binários grandes (ex: vídeo MP4 em múltiplos blocos) byte a byte mesmo fora de ordem", () => {
    const original = Buffer.alloc(5 * 1024 * 1024 + 321); // ~5MB + bytes quebrados
    for (let i = 0; i < original.length; i += 1) {
      original[i] = (i * 31 + 17) & 0xff;
    }

    const chunks = splitBufferIntoBase64Chunks(original, 2 * 1024 * 1024);
    expect(chunks.length).toBe(3);
    expect(chunks[0].byteLength).toBe(2 * 1024 * 1024);
    expect(chunks[1].byteLength).toBe(2 * 1024 * 1024);
    expect(chunks[2].byteLength).toBe(1024 * 1024 + 321);

    // Embaralha a ordem para garantir que reassemble ordena estritamente por chunkIndex
    const shuffled = [chunks[2], chunks[0], chunks[1]];
    const restored = reassembleBufferFromBase64Chunks(shuffled);

    expect(restored.length).toBe(original.length);
    expect(restored.equals(original)).toBe(true);
  });

  it("interpreta cabeçalhos HTTP Range (RFC 9110) para streaming e avanço de vídeos MP4", () => {
    const total = 8_309_653; // Tamanho exato do 1794321310006.mp4

    expect(parseHttpByteRange(null, total)).toEqual({ kind: "none" });
    expect(parseHttpByteRange("bytes=0-1023", total)).toEqual({
      kind: "valid",
      start: 0,
      end: 1023,
      chunkLength: 1024,
    });
    expect(parseHttpByteRange("bytes=8300000-", total)).toEqual({
      kind: "valid",
      start: 8_300_000,
      end: 8_309_652,
      chunkLength: 9653,
    });
    // Suffix range usado por players MP4 para ler o átomo moov no fim do arquivo
    expect(parseHttpByteRange("bytes=-500", total)).toEqual({
      kind: "valid",
      start: 8_309_153,
      end: 8_309_652,
      chunkLength: 500,
    });
    expect(parseHttpByteRange("bytes=9000000-9000100", total)).toEqual({
      kind: "unsatisfiable",
    });
  });

  it("normaliza MIME types quando o navegador envia vazio ou application/octet-stream", () => {
    expect(resolveDealFileMimeType("1794321310006.mp4", "")).toBe("video/mp4");
    expect(resolveDealFileMimeType("1794249255998.png", "application/octet-stream")).toBe("image/png");
    expect(resolveDealFileMimeType("proposta.pdf", "application/pdf")).toBe("application/pdf");
  });

  it("alterna URLs de visualização inline (player de vídeo), proxy textual e download forçado (?download=1)", () => {
    const dlUrl = "/api/crm/deals/deal-123/files/dfile-456?download=1";
    const inlineUrl = stripDownloadParamFromFileUrl(dlUrl);
    expect(inlineUrl).toBe("/api/crm/deals/deal-123/files/dfile-456");
    expect(ensureDownloadParamOnFileUrl(inlineUrl)).toBe(dlUrl);
    expect(ensureDownloadParamOnFileUrl(dlUrl)).toBe(dlUrl);
    expect(ensureProxyParamOnFileUrl(inlineUrl)).toBe("/api/crm/deals/deal-123/files/dfile-456?proxy=1");
    expect(ensureProxyParamOnFileUrl("/api/crm/deals/deal-123/files?fileId=dfile-456")).toBe(
      "/api/crm/deals/deal-123/files?fileId=dfile-456&proxy=1"
    );
  });

  it("regressão: getDealFiles e getDealFileById selecionam storageProvider, storageKey e sha256", () => {
    const crmServicePath = path.join(process.cwd(), "src", "lib", "crm", "crm-service.ts");
    const source = fs.readFileSync(crmServicePath, "utf8");

    const getDealFilesBlock = source.slice(
      source.indexOf("async getDealFiles("),
      source.indexOf("async getDealFileById("),
    );
    const getDealFileByIdBlock = source.slice(
      source.indexOf("async getDealFileById("),
      source.indexOf("async deleteDealFile("),
    );

    for (const block of [getDealFilesBlock, getDealFileByIdBlock]) {
      expect(block).toContain("storageProvider: crmDealFiles.storageProvider");
      expect(block).toContain("storageKey: crmDealFiles.storageKey");
      expect(block).toContain("sha256: crmDealFiles.sha256");
    }
  });

  it("resolve arquivo CRM salvo no Object Storage S3 e entrega GET via 302, HEAD same-origin (sem CORS) e proxy textual", async () => {
    setMockBucketEnv();
    const s3File = {
      id: "dfile-1796846418957-sb7ynn",
      dealId: "deal-rd-6acc2da82ccfa50001d194d9",
      fileName: "20261207_102537.jpg",
      fileSize: 169059,
      mimeType: "image/jpeg",
      storagePath: "/app/uploads/crm/tecfag/deal-rd-6acc2da82ccfa50001d194d9/dfile-1796846418957-sb7ynn_20261207_102537.jpg",
      storageProvider: "s3_bucket",
      storageKey: "tecfag/crm-files/objects/ab/cd/abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789.jpg",
      metadata: { persistedInBucket: true },
    };

    const resolved = await resolveDealFileSource("tecfag", s3File);
    expect(resolved).toEqual({
      kind: "s3_redirect",
      storageKey: s3File.storageKey,
      totalSize: 169059,
    });

    // 1. GET normal (<img> / nova guia): 302 Found zero-egress para URL pré-assinada S3
    const getRes = await buildDealFileHttpResponse({
      request: new Request("https://tecfagchat.up.railway.app/api/crm/deals/deal-1/files/dfile-1"),
      tenantId: "tecfag",
      file: s3File,
      isDownload: false,
      corsHeaders: {},
    });
    expect(getRes.status).toBe(302);
    const loc = getRes.headers.get("Location") || "";
    expect(loc).toContain("valem-media-test.t3.storageapi.dev");
    expect(loc).toContain("X-Amz-Signature=");
    expect(loc).not.toContain("response-content-disposition=");

    // 2. GET ?download=1: 302 Found com response-content-disposition attachment
    const dlRes = await buildDealFileHttpResponse({
      request: new Request("https://tecfagchat.up.railway.app/api/crm/deals/deal-1/files/dfile-1?download=1"),
      tenantId: "tecfag",
      file: s3File,
      isDownload: true,
      corsHeaders: {},
    });
    expect(dlRes.status).toBe(302);
    expect(dlRes.headers.get("Location") || "").toContain("response-content-disposition=");

    // 3. HEAD (downloadDealFileSafely): 200 OK same-origin sem redirect 302 cross-origin (evita bloqueio CORS)
    const headRes = await buildDealFileHttpResponse({
      request: new Request("https://tecfagchat.up.railway.app/api/crm/deals/deal-1/files/dfile-1?download=1", {
        method: "HEAD",
      }),
      tenantId: "tecfag",
      file: s3File,
      isDownload: true,
      corsHeaders: {},
      headOnly: true,
      headObjectFn: async () => ({
        exists: true,
        contentLength: 169059,
        contentType: "image/jpeg",
        etag: '"abc"',
      }),
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("Location")).toBeNull();
    expect(headRes.headers.get("Content-Length")).toBe("169059");
    expect(headRes.headers.get("Content-Type")).toBe("image/jpeg");

    // 4. HEAD com falha transitória no bucket S3: responde 503 em vez de 404 enganoso
    const headErrRes = await buildDealFileHttpResponse({
      request: new Request("https://tecfagchat.up.railway.app/api/crm/deals/deal-1/files/dfile-1", {
        method: "HEAD",
      }),
      tenantId: "tecfag",
      file: s3File,
      isDownload: false,
      corsHeaders: {},
      headOnly: true,
      headObjectFn: async () => {
        throw new Error("HEAD Object Storage falhou: HTTP 503");
      },
    });
    expect(headErrRes.status).toBe(503);

    // 5. GET ?proxy=1 (preview textual TXT/CSV via fetch): 200 OK same-origin sem CORS
    const csvFile = {
      ...s3File,
      fileName: "relatorio.csv",
      mimeType: "text/csv",
      fileSize: 18,
    };
    const proxyRes = await buildDealFileHttpResponse({
      request: new Request("https://tecfagchat.up.railway.app/api/crm/deals/deal-1/files/dfile-1?proxy=1"),
      tenantId: "tecfag",
      file: csvFile,
      isDownload: false,
      corsHeaders: {},
      proxy: true,
      fetchObjectFn: async () => Buffer.from("col1,col2\nval1,val2", "utf8"),
    });
    expect(proxyRes.status).toBe(200);
    expect(proxyRes.headers.get("Location")).toBeNull();
    expect(await proxyRes.text()).toBe("col1,col2\nval1,val2");
  });

  it("handleCrmError retorna 404 NOT_FOUND para arquivo não encontrado (masculino e CrmNotFoundError)", async () => {
    const res1 = handleCrmError(new CrmNotFoundError("Arquivo dfile-1 não encontrado para a negociação deal-1."));
    expect(res1.status).toBe(404);
    expect((await res1.json()).code).toBe("NOT_FOUND");

    const res2 = handleCrmError(new Error("Arquivo dfile-2 não encontrado para a negociação deal-1."));
    expect(res2.status).toBe(404);
    expect((await res2.json()).code).toBe("NOT_FOUND");
  });
});
