import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getAiPersona } from "../src/lib/ai-persona";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import {
  buildTenantDirectivesSection,
  isTenantDirectiveKnowledgeDoc,
} from "../src/lib/valentina/knowledge-service";
import {
  filterActiveTrustedCommercialHistory,
  guardVtexMessages,
  isExpiredPromotionalHistoryMessage,
} from "../src/lib/vtex/turn";
import {
  buildIndustrialFollowUpJudgePrompt,
  sanitizeIndustrialFollowUpMessage,
} from "../src/lib/triage/industrial-followup-ai";

describe("Fagner — Diretrizes Comerciais Dinâmicas via Base de Conhecimento (100% Gemini, zero fallback hardcoded)", () => {
  const nov30 = new Date("2026-11-30T23:59:59-03:00");
  const dec01 = new Date("2026-12-01T08:30:00-03:00");

  const blackTemplate =
    "Opa, tudo bem? É o Fagner aqui da TecFag.\n\nVocês já compraram a HZK160 com a gente — e na Black Friday, que vai até 30 de novembro, ela tá por R$ 757,99.";
  const blackDia3Template =
    "Opa, sei que deve estar na correria, principalmente por que é black Friday e tem algumas máquinas chegando a até 70% de desconto de até o fim do mês.";

  describe("1. Injeção sempre ativa de Diretrizes Comerciais da Base de Conhecimento (sem hardcode de campanha)", () => {
    it("identifica documentos de pastas de diretrizes/políticas/campanhas e monta seção dinâmica para o Gemini", () => {
      expect(isTenantDirectiveKnowledgeDoc({ folderName: "DIRETRIZES COMERCIAIS" })).toBe(true);
      expect(isTenantDirectiveKnowledgeDoc({ folderName: "Políticas Comerciais" })).toBe(true);
      expect(isTenantDirectiveKnowledgeDoc({ folderName: "Campanhas Vigentes" })).toBe(true);
      expect(isTenantDirectiveKnowledgeDoc({ folderName: "MANUAIS" })).toBe(false);
      expect(isTenantDirectiveKnowledgeDoc({ folderName: "Geral" })).toBe(false);

      const section = buildTenantDirectivesSection([
        {
          name: "Diretriz_Pos_Black_November_2026.md",
          folderName: "DIRETRIZES COMERCIAIS",
          content: "Black Friday 2026 encerrada oficialmente em 30/11/2026.",
        },
        {
          name: "[PAMQSLMN030] PCS300A - MANUAL.pdf",
          folderName: "MANUAIS",
          content: "Manual técnico da seladora PCS300A.",
        },
      ]);

      expect(section).toContain("DIRETRIZES COMERCIAIS & CAMPANHAS ATIVAS NA BASE DO TENANT");
      expect(section).toContain("Diretriz_Pos_Black_November_2026.md");
      expect(section).toContain("Black Friday 2026 encerrada oficialmente em 30/11/2026.");
      expect(section).not.toContain("PCS300A");
    });

    it("getKnowledgeBaseContext injeta tenantDirectivesSection ANTES da guarda !suppressIndustrialModels", () => {
      const ksSrc = fs.readFileSync(path.resolve("src/lib/valentina/knowledge-service.ts"), "utf8");
      const directiveIdx = ksSrc.indexOf(
        "const tenantDirectivesSection = buildTenantDirectivesSection(cached.indexedDocs);",
      );
      const suppressIdx = ksSrc.indexOf(
        "if (nonDirectiveDocs.length > 0 && !suppressIndustrialModels)",
      );
      expect(directiveIdx).toBeGreaterThan(-1);
      expect(suppressIdx).toBeGreaterThan(directiveIdx);
    });
  });

  describe("2. Expiração puramente genérica por calendário no histórico comercial (zero fallback pronto)", () => {
    it("expira ofertas com data-limite vencida ou de mês anterior sem nenhum hardcode de Black 2026", () => {
      const normalDecQuote = "A seladora FRP500 está com tabela regular de R$ 1.290,00.";
      const natalActive = "Na campanha de Natal até 25/12, a FRP500 sai por R$ 990,00.";

      expect(isExpiredPromotionalHistoryMessage(blackTemplate, nov30, nov30)).toBe(false);
      expect(isExpiredPromotionalHistoryMessage(blackTemplate, nov30, dec01)).toBe(true);
      expect(isExpiredPromotionalHistoryMessage(blackDia3Template, nov30, dec01)).toBe(true);
      expect(isExpiredPromotionalHistoryMessage(natalActive, dec01, dec01)).toBe(false);
      expect(
        isExpiredPromotionalHistoryMessage(
          natalActive,
          dec01,
          new Date("2026-12-26T09:00:00-03:00"),
        ),
      ).toBe(true);
      expect(isExpiredPromotionalHistoryMessage(normalDecQuote, dec01, dec01)).toBe(false);

      const filtered = filterActiveTrustedCommercialHistory(
        [
          { content: blackTemplate, sentAt: nov30 },
          { content: blackDia3Template, sentAt: nov30 },
          { content: natalActive, sentAt: dec01 },
          { content: normalDecQuote, sentAt: dec01 },
        ],
        dec01,
      );
      expect(filtered).toEqual([natalActive, normalDecQuote]);
    });

    it("NÃO injeta nenhuma frase pronta/fallback genérico de Black no meio da conversa", () => {
      const turnSrc = fs.readFileSync(path.resolve("src/lib/vtex/turn.ts"), "utf8");
      expect(turnSrc).not.toContain("EXPIRED_BLACK_PROMO_FALLBACK");
      expect(turnSrc).not.toContain("BLACK_NOVEMBER_2026_END_MS");

      const naturalGeminiReplies = [
        "Entendi! A promoção da Black encerrou ontem (30/11), então já voltamos às condições normais, mas posso encaminhar para o especialista verificar a melhor opção de hoje pra você.",
        "Para eu adiantar seu atendimento com o consultor, qual o seu CNPJ ou CPF?",
      ];
      expect(
        guardVtexMessages(naturalGeminiReplies, [], {
          trustedCommercialHistory: [blackTemplate],
          referenceDate: dec01,
        }),
      ).toEqual(naturalGeminiReplies);

      // Ainda impede repetir valor numérico R$ de oferta vencida
      const blockedExpiredPrice = guardVtexMessages(["A HZK160 sai por R$ 757,99."], [], {
        trustedCommercialHistory: [blackTemplate],
        referenceDate: dec01,
      });
      expect(blockedExpiredPrice[0]).toContain("precisam ser confirmados");
    });
  });

  describe("3. Prompt 100% genérico para o Gemini (sem nome/data de campanha congelada no código)", () => {
    it("buildTecfagFagnerPrompt orienta o Gemini a seguir a Base de Conhecimento e datas reais sem hardcode de Black 2026", () => {
      const prompt = buildTecfagFagnerPrompt({
        aiPersona: getAiPersona("tecfag"),
        knowledgeContext:
          "📌 DIRETRIZES COMERCIAIS & CAMPANHAS ATIVAS NA BASE DO TENANT:\nBlack Friday 2026 encerrou em 30/11.",
        currentDateTimeBrt: "01/12/2026 09:30 BRT",
        referenceDate: dec01,
        conversationHistoryText:
          "[01/12/2026 09:29 BRT · há 1 min] [ID MENSAGEM: m1] [Cliente]: Ainda consigo comprar no preço da Black?",
        batchSummary: '[ID MENSAGEM: m1] Cliente: "Ainda consigo comprar no preço da Black?"',
        currentDataSummary: {},
        cnpjDirective: "",
        firstMessageRule: "Primeira mensagem",
        hasPreviousEmoji: false,
        hasPreviousAudio: false,
      });

      expect(prompt).toContain("VIGÊNCIA DE CAMPANHAS, PROMOÇÕES E DESCONTOS");
      expect(prompt).toContain(
        "NUNCA AFIRME/PROMETA E NUNCA NEGUE CATEGORICAMENTE QUALQUER DESCONTO",
      );
      expect(prompt).toContain("verificar se consegue alguma condição melhor");
      expect(prompt).toContain("DIRETRIZES COMERCIAIS");
      expect(prompt).toContain("Black Friday 2026 encerrou em 30/11.");
      expect(prompt).not.toContain("30/11/2026");
      expect(prompt).not.toContain(
        "NUNCA contradiga valores já citados no template recebido pelo cliente",
      );
    });

    it("industrial-followup-ai usa regra genérica de vigência sem hardcode de Black 2026", () => {
      const judgePrompt = buildIndustrialFollowUpJudgePrompt({
        tenantId: "tecfag",
        conversationId: "conv-test-promo",
        personaName: "Fagner",
        personaCompany: "Tecfag",
        stage: 1,
        channel: "whatsapp",
        silenceMinutes: 90,
        now: dec01,
        recentMessages: [{ senderType: "bot", sentAt: nov30, content: blackTemplate }],
      });
      expect(judgePrompt).toContain("campanhas promocionais com data-limite já vencida");
      expect(judgePrompt).not.toContain("Black November 2026");

      const blockedExpiredPrice = sanitizeIndustrialFollowUpMessage(
        "Oi João! Ainda tem interesse na HZK160 por R$ 757,99? Me passa seu CNPJ para avançarmos.",
        {
          stage: 1,
          now: dec01,
          recentMessages: [{ senderType: "bot", sentAt: nov30, content: blackTemplate }],
        },
      );
      expect(blockedExpiredPrice.valid).toBe(false);
      expect(blockedExpiredPrice.rejectReason).toBe("invented_price_blocked");
    });
  });
});
