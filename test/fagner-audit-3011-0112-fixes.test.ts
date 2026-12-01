import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getAiPersona } from "../src/lib/ai-persona";
import {
  claimsSendingDocumentFile,
  isClientDecliningTriage,
  isClientRefusingAdditionalQualification,
  isFakeDocumentAttachmentBubble,
  resolveDirectOperatorRequest,
  resolveIndustrialRoute,
  type SystemOperatorCandidate,
} from "../src/lib/triage/industrial-policy";
import { evaluateIndustrialClientMessages } from "../src/lib/triage/industrial-handoff";
import {
  buildIndustrialReplyRewritePrompt,
  sanitizeRewrittenIndustrialMessages,
} from "../src/lib/triage/industrial-reply-rewriter";
import {
  applyKnownClientConfirmationToData,
  buildKnownClientPromptDirective,
  sanitizeKnownCompanyName,
} from "../src/lib/triage/known-client-lookup";
import {
  buildSiteCrossChannelDialogPrompt,
  buildSiteCrossChannelFallbackReply,
} from "../src/lib/livechat/site-cross-channel-dialog";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import {
  executeGracefulShutdown,
  isProcessShuttingDown,
  resetGracefulShutdownForTests,
} from "../src/lib/graceful-shutdown";
import { recoverIndustrialInterruptedTurns } from "../src/lib/valentina/sdr-recovery";

describe("Pacote P0/P1/P2 — Auditoria Fagner 30/11 18h a 01/12 13h55", () => {
  const operatorsMix: SystemOperatorCandidate[] = [
    {
      id: "op-keicy",
      name: "Keicy Cardoso",
      status: "disponivel",
      isOnLeave: false,
      isInActiveFlow: true,
      sectorName: "Peças",
      funnels: ["Peças"],
    },
    {
      id: "op-raiane",
      name: "Raiane Aguiar",
      status: "disponivel",
      isOnLeave: false,
      isInActiveFlow: true,
      sectorName: "Pós venda",
      funnels: ["Pós-Venda", "Assistência Técnica"],
    },
    {
      id: "op-guilherme",
      name: "Guilherme Bertola",
      status: "disponivel",
      isOnLeave: false,
      isInActiveFlow: false, // Carteira limpa / fora da escala ativa!
      sectorName: "Peças",
      funnels: [],
    },
    {
      id: "op-deborah",
      name: "Deborah Alves",
      status: "disponivel",
      isOnLeave: false,
      isInActiveFlow: false, // Carteira limpa / fora da escala ativa!
      sectorName: "Pós venda",
      funnels: [],
    },
  ];

  describe("P0.1 — Bloqueio de oferta e transferência nominal para operadores fora da escala (Guilherme/Deborah)", () => {
    it("NUNCA oferece proativamente (offer_transfer) operador fora da escala ativa (casos Growth / Giovanna)", () => {
      const offerGuilherme = resolveDirectOperatorRequest(
        {
          intent: "offer_transfer",
          citedName: "Guilherme Bertola",
          matchedOperatorId: "op-guilherme",
          matchedOperatorName: "Guilherme Bertola",
        },
        operatorsMix,
      );
      expect(offerGuilherme.status).toBe("past_reference_only");
      expect(offerGuilherme.operator).toBeNull();

      const offerDeborah = resolveDirectOperatorRequest(
        {
          intent: "offer_transfer",
          citedName: "Deborah Alves",
          matchedOperatorId: "op-deborah",
          matchedOperatorName: "Deborah Alves",
        },
        operatorsMix,
      );
      expect(offerDeborah.status).toBe("past_reference_only");
      expect(offerDeborah.operator).toBeNull();
    });

    it("NUNCA faz transferência direta nominal (bypass SDR) para operador fora da escala — envia para revisão humana (caso Iasmin)", () => {
      const directGuilherme = resolveDirectOperatorRequest(
        {
          intent: "direct_transfer",
          citedName: "Guilherme Bertola",
          matchedOperatorId: "op-guilherme",
          matchedOperatorName: "Guilherme Bertola",
        },
        operatorsMix,
      );
      expect(directGuilherme.status).toBe("operator_out_of_flow");

      const route = resolveIndustrialRoute({
        text: "sim por favor",
        collectedData: {
          "NOME COMPLETO": { value: "Iasmin Lopes", status: "filled" },
        },
        directOperator: directGuilherme,
      });
      expect(route.subflow).toBe("5A_CLIENTE");
      expect(route.needsReview).toBe(true);
      expect(route.reason).toBe("direct_operator_out_of_flow");
      expect(route.targetOperator).toBeUndefined();
    });

    it("preserva transferência direta normal para operadores ATIVOS na escala (Keicy / Raiane)", () => {
      const directKeicy = resolveDirectOperatorRequest(
        {
          intent: "direct_transfer",
          citedName: "Keicy",
          matchedOperatorId: "op-keicy",
          matchedOperatorName: "Keicy Cardoso",
        },
        operatorsMix,
      );
      expect(directKeicy.status).toBe("matched");
      expect(directKeicy.operator?.id).toBe("op-keicy");

      const offerRaiane = resolveDirectOperatorRequest(
        {
          intent: "offer_transfer",
          citedName: "Raiane",
          matchedOperatorId: "op-raiane",
          matchedOperatorName: "Raiane Aguiar",
        },
        operatorsMix,
      );
      expect(offerRaiane.status).toBe("offer_transfer");
      expect(offerRaiane.operator?.id).toBe("op-raiane");
    });

    it("sinaliza operadores fora da escala no prompt principal do Fagner (nunca como Disponível)", () => {
      const prompt = buildTecfagFagnerPrompt({
        aiPersona: getAiPersona("tecfag"),
        knowledgeContext: "",
        conversationHistoryText: "",
        batchSummary: "Boa tarde",
        currentDataSummary: {},
        cnpjDirective: "",
        firstMessageRule: "",
        hasPreviousEmoji: false,
        hasPreviousAudio: false,
        systemOperators: operatorsMix,
      });

      expect(prompt).toContain('Nome: "Keicy Cardoso" | Setor: Peças | Status: Disponível');
      expect(prompt).toContain(
        'Nome: "Guilherme Bertola" | Setor: Peças | Status: Fora da escala automática',
      );
      expect(prompt).not.toContain('Nome: "Guilherme Bertola" | Setor: Peças | Status: Disponível');
      expect(prompt).toContain(
        'Nome: "Deborah Alves" | Setor: Pós venda | Status: Fora da escala automática',
      );
      expect(prompt).toContain("RECONTATO COM SAUDAÇÃO GENÉRICA APÓS ATENDIMENTO ENCERRADO");
    });

    it("prompt de reescrita direct_operator_out_of_flow proíbe dizer que o operador está disponível", () => {
      const prompt = buildIndustrialReplyRewritePrompt({
        tenantId: "tecfag",
        conversationId: "conv-iasmin",
        aiPersona: getAiPersona("tecfag"),
        rewriteMode: "direct_operator_out_of_flow",
        conversationHistoryText: "[Cliente]: Quero falar com o Guilherme Bertola",
        batchSummary: "Quero falar com o Guilherme Bertola",
        collectedData: {},
        directOperatorContext: { operatorName: "Guilherme Bertola", citedName: "Guilherme" },
      });
      expect(prompt).toContain("FORA DA ESCALA AUTOMÁTICA");
      expect(prompt).toContain('PROIBIDO dizer que "Guilherme Bertola" está disponível');
    });
  });

  describe("P1.1 — Bloqueio de envio falso de PDF em texto puro (caso Alessandro / AS323)", () => {
    it("detecta balões literais de documento falso e promessas falsas de envio de manual PDF", () => {
      expect(isFakeDocumentAttachmentBubble("📄 Documento: AS323 - MANUAL.pdf")).toBe(true);
      expect(isFakeDocumentAttachmentBubble("[MEDIA:document]manual.pdf")).toBe(true);
      expect(isFakeDocumentAttachmentBubble("Pelas imagens, o código é AS323-04-09.")).toBe(false);

      expect(
        claimsSendingDocumentFile("Vou te enviar o manual da Seladora de Caixas AS323 em PDF."),
      ).toBe(true);
      expect(
        claimsSendingDocumentFile("Estou enviando o manual da AS323 novamente para você."),
      ).toBe(true);
      expect(
        claimsSendingDocumentFile(
          "Nossa equipe de Peças pode enviar o manual completo em PDF assim que direcionarmos seu atendimento.",
        ),
      ).toBe(false);
    });

    it("remove balões de PDF falso em evaluateIndustrialClientMessages e solicita reescrita preservando códigos reais", () => {
      const route = resolveIndustrialRoute({
        text: "Consegue me enviar o manual da AS323?",
        collectedData: {
          "NOME COMPLETO": { value: "Alessandro", status: "filled" },
          EMPRESA: { value: "DIZA COMERCIAL", status: "filled" },
          _KNOWN_COMPANY_CONFIRMED: { value: "true", status: "filled" },
          "MÁQUINA / PEÇA / INTERESSE": { value: "Peças AS323", status: "filled" },
        },
        aiSubflow: "PECAS",
      });

      const evaluated = evaluateIndustrialClientMessages({
        result: { status: "awaiting_approval", operator: null, deal: null },
        route,
        data: {},
        messages: [
          "Pelas imagens, identifiquei as polias AS323-04-09 e AS323-04-10.",
          "Vou te enviar o manual da AS323 em PDF novamente.",
          "📄 Documento: AS323 - MANUAL.pdf",
        ],
      });

      expect(evaluated.messages).toEqual([
        "Pelas imagens, identifiquei as polias AS323-04-09 e AS323-04-10.",
      ]);
      expect(evaluated.needsGeminiRewrite).toBe(true);
      expect(evaluated.rewriteMode).toBe("awaiting_approval");

      const sanitized = sanitizeRewrittenIndustrialMessages(
        "awaiting_approval",
        [
          "📄 Documento: AS323 - MANUAL.pdf",
          "Pelas imagens, identifiquei as polias AS323-04-09 e nossa equipe enviará o manual completo.",
        ],
        false,
      );
      expect(sanitized).toEqual([
        "Pelas imagens, identifiquei as polias AS323-04-09 e nossa equipe enviará o manual completo.",
      ]);
    });
  });

  describe("P1.2 — Sanitização de '+ CNPJ' em nome de empresa (caso Growth Supplements)", () => {
    it("remove sufixos '+ CNPJ' e '- CNPJ' ao sanitizar empresa recorrente", () => {
      expect(
        sanitizeKnownCompanyName(
          "GROWTH SUPPLEMENTS - PRODUTOS ALIMENTICIOS LTDA + 10.832.644/0001-08",
        ),
      ).toBe("GROWTH SUPPLEMENTS - PRODUTOS ALIMENTICIOS LTDA");

      expect(sanitizeKnownCompanyName("ADMAR APARECIDO DA SILVA - 26.424.110/0001-74")).toBe(
        "ADMAR APARECIDO DA SILVA",
      );

      const applied = applyKnownClientConfirmationToData(
        {},
        {
          companyName: "GROWTH SUPPLEMENTS - PRODUTOS ALIMENTICIOS LTDA + 10.832.644/0001-08",
          document: "10.832.644/0001-08",
          source: "crm_account",
        },
      );
      expect(applied.EMPRESA?.value).toBe("GROWTH SUPPLEMENTS - PRODUTOS ALIMENTICIOS LTDA");

      const directive = buildKnownClientPromptDirective({
        knownClient: {
          companyName: "GROWTH SUPPLEMENTS - PRODUTOS ALIMENTICIOS LTDA + 10.832.644/0001-08",
          document: "10.832.644/0001-08",
          source: "crm_account",
        },
        confirmationStatus: "pending",
        currentData: {},
      });
      expect(directive).toContain(
        "Sua empresa é a GROWTH SUPPLEMENTS - PRODUTOS ALIMENTICIOS LTDA, certo?",
      );
      expect(directive).not.toContain("+ 10.832.644/0001-08");
    });
  });

  describe("P1.3 — Recusa de CPF não pode ser confundida com desistência (caso Luana Olivares)", () => {
    it("classifica recusa de compartilhar CPF para orçamento futuro como recusa de qualificação (escala), NÃO desistência", () => {
      const luanaMsg1 =
        "nao tenho interesse na hora agora, somente ano que vem\npreciso somente do orcamento para me palnejar";
      const luanaMsg2 =
        "Fagner, nao tenho interesse em compartilhar o cpf neste momento, como citei anteriormente a compra esta planejada apenas para o começo do mes que vem... é sempre burocratico assim para ter um orçamento?";

      expect(isClientDecliningTriage(luanaMsg1)).toBe(false);
      expect(isClientDecliningTriage(luanaMsg2)).toBe(false);

      expect(isClientRefusingAdditionalQualification(luanaMsg1)).toBe(true);
      expect(isClientRefusingAdditionalQualification(luanaMsg2)).toBe(true);

      // Desistência real continua sendo detectada normalmente
      expect(isClientDecliningTriage("Não tenho interesse, pode encerrar por favor")).toBe(true);
      expect(isClientDecliningTriage("Já comprei no Mercado Livre, obrigado")).toBe(true);
    });
  });

  describe("P1.4 — Pergunta positiva sem ambiguidade de 'não' no Site→WA (caso Eduardo / Colibrí)", () => {
    it("usa pergunta de polaridade positiva no prompt e fallback e instrui interpretar 'não' de pergunta negativa legada", () => {
      const fallbackFirst = buildSiteCrossChannelFallbackReply({
        crossChannelReason: "whatsapp_triage_in_progress",
        contactPhone: "5511977440145",
        alreadyAskedChannelChoice: false,
      });
      expect(fallbackFirst.messagesToSend[0]).toContain("Podemos continuar por lá");
      expect(fallbackFirst.messagesToSend[0]).not.toContain("Teria algum problema");

      const promptFollowup = buildSiteCrossChannelDialogPrompt({
        tenantId: "tecfag",
        siteConversationId: "conv-lc-eduardo",
        whatsappConversationId: "conv-wa-eduardo",
        aiPersona: getAiPersona("tecfag"),
        crossChannelReason: "whatsapp_triage_in_progress",
        clientName: "Eduardo",
        contactPhone: "5511977440145",
        whatsappHistoryExcerpt: "",
        siteHistoryExcerpt: "Fagner: Teria algum problema em continuarmos por lá?",
        latestClientMessage: "não",
        alreadyAskedChannelChoice: true,
      });
      expect(promptFollowup).toContain("SIGNIFICA CONCORDÂNCIA");
      expect(promptFollowup).toContain('decision: "accept_whatsapp"');
    });
  });

  describe("P2.1 — Shutdown gracioso do SdrRecovery (zero storm 112x em deploys Railway)", () => {
    it("interrompe recoverIndustrialInterruptedTurns imediatamente quando processo está em shutdown e plugin registra shutdown task", async () => {
      resetGracefulShutdownForTests();
      expect(isProcessShuttingDown()).toBe(false);
      await executeGracefulShutdown("SIGTERM", { totalTimeoutMs: 500 });
      expect(isProcessShuttingDown()).toBe(true);
      const count = await recoverIndustrialInterruptedTurns();
      expect(count).toBe(0);
      resetGracefulShutdownForTests();

      const pluginSrc = fs.readFileSync(
        path.join(process.cwd(), "server/plugins/industrial-triage-recovery.ts"),
        "utf8",
      );
      expect(pluginSrc).toContain('registerShutdownTask("industrial-triage-recovery", "workers"');
      expect(pluginSrc).toContain("isProcessShuttingDown()");
    });
  });
});
