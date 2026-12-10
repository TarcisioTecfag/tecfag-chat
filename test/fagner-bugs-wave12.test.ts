import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  botRecentlyAskedDocumentVerification,
  detectInvalidDocumentCandidateInText,
  isClientOptOutOrWrongContactWithoutReferral,
  messagesAskToVerifyInvalidDocument,
  messagesFalselyConfirmInvalidDocument,
} from "../src/lib/triage/industrial-policy";
import {
  hydrateMediaAttachmentsFromDb,
  isSafeTruncatableTextAttachment,
  isVertexInlineDataSupported,
  prepareVertexAttachmentPart,
} from "../src/lib/valentina/media-hydration";
import {
  buildKnownClientPromptDirective,
  evaluateKnownCompanyConfirmation,
  extractExplicitDeclaredCompanyInText,
  formatCompanyNameForCustomerSpeech,
} from "../src/lib/triage/known-client-lookup";
import { summarizeSiteTriageNote } from "../src/lib/livechat/site-whatsapp-handoff";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import { getAiPersona } from "../src/lib/ai-persona";

const ROOT = path.resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("Wave 12 — Correções do Motor Fagner (Auditoria 09/12 08h – 10/12 08h BRT)", () => {
  test("C-1 (Diego Giacomelli): 'Tinha 1 número errado mesmo' + CNPJ válido NÃO aciona falso opt-out", () => {
    expect(
      isClientOptOutOrWrongContactWithoutReferral("07.986.618/0001-11 Tinha 1 número errado mesmo"),
    ).toBe(false);
    expect(isClientOptOutOrWrongContactWithoutReferral("Tinha 1 número errado mesmo")).toBe(false);
    expect(isClientOptOutOrWrongContactWithoutReferral("Digitei o número errado no CNPJ")).toBe(
      false,
    );
    expect(
      isClientOptOutOrWrongContactWithoutReferral("Desculpe, número errado", {
        botAskedDocumentVerificationRecently: true,
      }),
    ).toBe(false);

    expect(
      botRecentlyAskedDocumentVerification([
        "Conferi aqui o CNPJ informado (0798661800011) e parece que faltou ou trocou algum dígito na digitação.",
      ]),
    ).toBe(true);
    expect(botRecentlyAskedDocumentVerification(["Olá! Como posso ajudar você hoje?"])).toBe(false);

    // Opt-outs reais e telefone incorreto legítimo continuam 100% bloqueados
    expect(
      isClientOptOutOrWrongContactWithoutReferral("Número errado, não conheço essa empresa"),
    ).toBe(true);
    expect(isClientOptOutOrWrongContactWithoutReferral("Tira meu nome da lista por favor")).toBe(
      true,
    );
    expect(isClientOptOutOrWrongContactWithoutReferral("Saí da empresa mês passado")).toBe(true);
  });

  test("C-2 (Fastlar SAC — Orcamento.js): allowlist MIME bloqueia scripts de inlineData, trunca texto plano e preserva PDF/imagem/áudio", async () => {
    expect(isVertexInlineDataSupported("application/javascript", "Orcamento.js")).toBe(false);
    expect(isVertexInlineDataSupported("text/javascript", "Orcamento.js")).toBe(false);
    expect(isVertexInlineDataSupported("application/pdf", "Orcamento.js")).toBe(false);
    expect(isVertexInlineDataSupported("application/zip", "arquivos.zip")).toBe(false);

    expect(isVertexInlineDataSupported("application/pdf", "proposta.pdf")).toBe(true);
    expect(isVertexInlineDataSupported("image/jpeg", "etiqueta.jpg")).toBe(true);
    expect(isVertexInlineDataSupported("audio/ogg; codecs=opus", "voz.ogg")).toBe(true);
    expect(isSafeTruncatableTextAttachment("text/plain", "lista.txt")).toBe(true);
    expect(isSafeTruncatableTextAttachment("text/javascript", "Orcamento.js")).toBe(false);

    // 1) Orcamento.js gigante -> ZERO inlineData, apenas metadado curto seguro
    const giantJsB64 = Buffer.from("const x = 1;\n".repeat(100_000)).toString("base64");
    const jsPrepared = prepareVertexAttachmentPart({
      mediaType: "document",
      mimeType: "application/javascript",
      fileName: "Orcamento.js",
      mediaBase64: giantJsB64,
      attachmentIndex: 1,
    });
    expect(jsPrepared.blockedForInlineData).toBe(true);
    expect(jsPrepared.parts.some((p) => Boolean(p.inlineData))).toBe(false);
    expect(jsPrepared.parts[0]?.text).toContain("Orcamento.js");

    // 2) Arquivo .txt longo -> texto truncado em 24k chars, sem inlineData
    const longTxtB64 = Buffer.from("A".repeat(40_000)).toString("base64");
    const txtPrepared = prepareVertexAttachmentPart({
      mediaType: "document",
      mimeType: "text/plain",
      fileName: "itens.txt",
      mediaBase64: longTxtB64,
      attachmentIndex: 2,
    });
    expect(txtPrepared.blockedForInlineData).toBe(true);
    expect(txtPrepared.reason).toBe("plain_text_truncated");
    expect(txtPrepared.parts.some((p) => Boolean(p.inlineData))).toBe(false);
    expect((txtPrepared.parts[0]?.text || "").length).toBeLessThan(25_000);

    // 3) PDF válido -> inlineData preservado
    const pdfPrepared = prepareVertexAttachmentPart({
      mediaType: "document",
      mimeType: "application/pdf",
      fileName: "cartao-cnpj.pdf",
      mediaBase64: Buffer.from("%PDF-1.4 sample").toString("base64"),
      attachmentIndex: 3,
    });
    expect(pdfPrepared.blockedForInlineData).toBe(false);
    expect(pdfPrepared.parts.some((p) => p.inlineData?.mimeType === "application/pdf")).toBe(true);

    // 4) hydrateMediaAttachmentsFromDb não hidrata base64 de .js mas mantém metadado seguro
    const mockDb = {
      select: () => ({
        from: () => ({
          where: async () => [
            {
              id: "med_js_1",
              fileName: "Orcamento.js",
              mimeType: "application/javascript",
              base64Data: giantJsB64,
              storageKey: null,
            },
          ],
        }),
      }),
    };
    const hydrated = await hydrateMediaAttachmentsFromDb({
      db: mockDb,
      tenantId: "tenant-alpha",
      batchItems: [{ messageId: "m-1", text: "[MEDIA:document]med_js_1:Orcamento.js" }],
    });
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0].fileName).toBe("Orcamento.js");
    expect(hydrated[0].mediaBase64).toBe("");

    // 5) Vertex AI não repete HTTP 400 sem thinkingConfig quando o erro é token overflow
    const vertexSrc = readSrc("src/lib/vertex-ai.ts");
    expect(vertexSrc).toContain("exceeds the maximum number of tokens");
  });

  test("C-4 (Igor pedido VTEX + CLAUDEMIR CPF inválido): ignora pedido '# 1680070522422-01' e barra falso 'Anotei seu CPF'", () => {
    // Pedido VTEX nunca pode ser confundido com CNPJ inválido
    expect(
      detectInvalidDocumentCandidateInText("Igor Matos Abreu, pedido: # 1680070522422-01", {
        botAskedDocumentRecently: true,
      }),
    ).toBeNull();
    expect(detectInvalidDocumentCandidateInText("Meu pedido é #1680070522422-01")).toBeNull();
    expect(detectInvalidDocumentCandidateInText("Código de rastreio 1680070522422")).toBeNull();

    // CPF/CNPJ inválidos reais continuam detectados
    expect(
      detectInvalidDocumentCandidateInText("Meu CPF é 886.460.709-53", {
        botAskedDocumentRecently: true,
      }),
    ).toEqual({ kind: "cpf", digits: "88646070953" });
    expect(
      detectInvalidDocumentCandidateInText("CNPJ: 1999952300011", {
        botAskedDocumentRecently: true,
      }),
    ).toEqual({ kind: "cnpj", digits: "1999952300011" });

    // Caso CLAUDEMIR: detecta confirmação falsa na forma verbo-antes-de-substantivo ("Anotei seu CPF")
    expect(
      messagesFalselyConfirmInvalidDocument([
        "Perfeito, Claudemir! Anotei seu CPF e já vou direcionar para o especialista.",
      ]),
    ).toBe(true);
    expect(
      messagesAskToVerifyInvalidDocument(["Anotei seu CPF, mas confira os dígitos depois."]),
    ).toBe(false);
    expect(
      messagesAskToVerifyInvalidDocument([
        "Conferi aqui o CPF informado (88646070953) e parece que trocou algum dígito. Consegue conferir e me enviar novamente?",
      ]),
    ).toBe(true);
  });

  test("C-5 (Gabriel fallback Meta #100 + BCUBE conflito inter-setorial): resumo rápido no topo e alerta no fallback Site→WA", () => {
    const note = summarizeSiteTriageNote(
      {
        tenantId: "tenant-alpha",
        siteConversationId: "conv-lc-1",
        siteFlowId: "fs-1",
        cycle: "2026-12-09T18:40:00.000Z",
        route: {
          subflow: "PECAS",
          funnelStage: "pecas",
          targetFunnel: "Peças",
          needsReview: false,
          reason: "parts_request",
        },
        data: {
          EMPRESA: { value: "BCUBE LOGISTIC LTDA", status: "filled" },
          "CNPJ OU CPF": { value: "12.345.678/0001-95", status: "filled" },
          "MÁQUINA / PEÇA / INTERESSE": {
            value: "4 peças para arqueadeira",
            status: "filled",
          },
        },
        clientName: "Fabiana",
        companyName: "BCUBE LOGISTIC LTDA",
        contactId: "c-1",
      },
      "fagner_site_continuacao_v1",
      false,
      null,
      {
        activeOperatorName: "Raiane Aguiar",
        activeOperatorSectors: ["Suporte Técnico"],
        suggestedOperatorName: "Keicy Cardoso",
        dealId: "deal-pecas-1",
      },
    );

    const lines = note.split("\n");
    expect(lines[0]).toContain("ALERTA INTER-SETORIAL");
    expect(lines[1]).toContain("Resumo rápido do Site");
    expect(lines[1]).toContain("Destino sugerido: Peças");
    expect(lines[1]).toContain("BCUBE LOGISTIC LTDA");
    expect(lines[1]).toContain("12.345.678/0001-95");
    expect(lines[1]).toContain("4 peças para arqueadeira");

    const approvalStoreSrc = readSrc("src/lib/triage/industrial-approval-store.ts");
    expect(approvalStoreSrc).toContain("siteWhatsappFallbackReason?: string | null");
    expect(approvalStoreSrc).toContain("sys-site-wa-fb-");
    expect(approvalStoreSrc).toContain('provider: "system"');
  });

  test("C-6 (Patricia Tirotti, Teppey, Jacqueline e Portfólio Frios/Queijos): nome empresarial fiel e transparência técnica", () => {
    // Patricia Tirotti: cliente digitou Razão Social explícita -> não trocar por Fantasia legado divergente
    expect(
      formatCompanyNameForCustomerSpeech(
        "PATRICIA TIROTTI LTDA",
        "SISTEMAX SERVICOS ADMINISTRATIVOS",
        { clientMentionedText: "PATRICIA TIROTTI LTDA, CNPJ 19.561.013/0001-68" },
      ),
    ).toBe("PATRICIA TIROTTI LTDA");

    // Quando o cliente NÃO digitou a Razão Social, continua preferindo Fantasia limpo normalmente
    expect(
      formatCompanyNameForCustomerSpeech(
        "PATRICIA TIROTTI LTDA",
        "SISTEMAX SERVICOS ADMINISTRATIVOS",
        { clientMentionedText: "19.561.013/0001-68" },
      ),
    ).toBe("SISTEMAX SERVICOS ADMINISTRATIVOS");

    // Teppey: declaração explícita de outra empresa ("falo da Frescatto") rejeita vínculo histórico distinto
    expect(
      extractExplicitDeclaredCompanyInText("Bom dia, falo da Frescatto, quero cotar uma seladora"),
    ).toBe("Frescatto");
    expect(extractExplicitDeclaredCompanyInText("Olá, falo daqui de Bauru")).toBeNull();

    const teppeyConfirmation = evaluateKnownCompanyConfirmation({
      clientText: "Bom dia, falo da Frescatto, gostaria de orçamento de máquina",
      knownClient: {
        companyName: "FRIGORIFICO JAHU LTDA",
        document: "44.000.000/0001-00",
        contactName: "Teppey",
        source: "crm_account",
      },
    });
    expect(teppeyConfirmation).toBe("rejected");

    // Jacqueline Ferreira: nome pessoal igual ao contato mesmo com CNPJ não pergunta "Sua empresa é a Jacqueline Ferreira, certo?"
    const jacquelineDirective = buildKnownClientPromptDirective({
      knownClient: {
        companyName: "Jacqueline Ferreira",
        contactName: "Jacqueline Ferreira",
        document: "30.436.288/0001-02",
        source: "crm_account",
      },
      confirmationStatus: "pending",
      currentData: {},
    });
    expect(jacquelineDirective).not.toContain(
      'dizendo exatamente: "Sua empresa é a Jacqueline Ferreira, certo?"',
    );
    expect(jacquelineDirective).toContain(
      'NUNCA pergunte "Sua empresa é a Jacqueline Ferreira, certo?"',
    );
    expect(jacquelineDirective).toContain("cadastro no seu nome (Jacqueline Ferreira)");

    // Prompt industrial: transparência para queijos/mussarela/calabresa/frios + anti-redundância
    const prompt = buildTecfagFagnerPrompt({
      aiPersona: getAiPersona("tecfag"),
      knowledgeContext: "",
      conversationHistoryText: "",
      batchSummary: "Quero uma dosadora para mussarela ralada e calabresa",
      currentDataSummary: {},
      cnpjDirective: "",
      firstMessageRule: "",
      hasPreviousEmoji: false,
    });
    expect(prompt).toContain("mussarela ralada/fatiada");
    expect(prompt).toContain("calabresa");
    expect(prompt).toContain("MHW10");
    expect(prompt).toContain("Exceção anti-redundância");
  });
});
