import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getAiPersona } from "../src/lib/ai-persona";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import {
  BLACK_NOVEMBER_2026_END_MS,
  EXPIRED_BLACK_PROMO_FALLBACK,
  filterActiveTrustedCommercialHistory,
  guardVtexMessages,
  isBlackNovember2026Ended,
  isExpiredBlackPromoHistoryMessage,
  isUnauthorizedPostBlackPromise,
} from "../src/lib/vtex/turn";
import {
  buildIndustrialFollowUpJudgePrompt,
  sanitizeIndustrialFollowUpMessage,
} from "../src/lib/triage/industrial-followup-ai";

describe("Fagner Pós-Black November 2026 — Encerramento de Campanha & Blindagem Determinística", () => {
  const beforeEnd = new Date("2026-11-30T23:59:59-03:00");
  const afterEnd = new Date("2026-12-01T08:30:00-03:00");

  const blackTemplate =
    "Opa, tudo bem? É o Fagner aqui da TecFag.\n\nVocês já compraram a HZK160 com a gente — e na Black Friday, que vai até 30 de novembro, ela tá por R$ 757,99.";
  const blackDia3Template =
    "Opa, sei que deve estar na correria, principalmente por que é black Friday e tem algumas máquinas chegando a até 70% de desconto de até o fim do mês.";
  const postBlackTemplate =
    "Opa, tudo bem? É o Fagner aqui da TecFag.\n\nVocês já compraram a HZK160 com a gente — e na Black Friday ela estava por R$ 757,99. Quer que eu veja as condições de agora para ela?";

  describe("1. Janela oficial de encerramento da Black 2026", () => {
    it("encerra exatamente após 30/11/2026 23:59:59 BRT", () => {
      expect(BLACK_NOVEMBER_2026_END_MS).toBe(Date.parse("2026-11-30T23:59:59-03:00"));
      expect(isBlackNovember2026Ended(beforeEnd)).toBe(false);
      expect(isBlackNovember2026Ended(afterEnd)).toBe(true);
    });

    it("filtra ofertas da Black e preços de novembro do trustedCommercialHistory após 30/11", () => {
      const normalDecQuote =
        "A seladora FRP500 está com tabela regular de R$ 1.290,00 em dezembro.";
      const novPriceMsg = "Conseguimos fazer a A-03 por R$ 990,00.";

      expect(isExpiredBlackPromoHistoryMessage(blackTemplate, beforeEnd, afterEnd)).toBe(true);
      expect(isExpiredBlackPromoHistoryMessage(blackDia3Template, beforeEnd, afterEnd)).toBe(true);
      expect(isExpiredBlackPromoHistoryMessage(postBlackTemplate, afterEnd, afterEnd)).toBe(true);
      expect(isExpiredBlackPromoHistoryMessage(novPriceMsg, beforeEnd, afterEnd)).toBe(true);
      expect(isExpiredBlackPromoHistoryMessage(normalDecQuote, afterEnd, afterEnd)).toBe(false);

      const filtered = filterActiveTrustedCommercialHistory(
        [
          { content: blackTemplate, sentAt: beforeEnd },
          { content: blackDia3Template, sentAt: beforeEnd },
          { content: postBlackTemplate, sentAt: afterEnd },
          { content: novPriceMsg, sentAt: beforeEnd },
          { content: normalDecQuote, sentAt: afterEnd },
        ],
        afterEnd,
      );
      expect(filtered).toEqual([normalDecQuote]);
    });
  });

  describe("2. guardVtexMessages pós-Black: bloqueia promessa/garantia/preço expirado (caso Paty) e preserva aviso transparente", () => {
    it("bloqueia falas reais que prometem garantir condição da Black ou repetem preço expirado de novembro", () => {
      const unsafeReplies = [
        "Para já deixar sua proposta adiantada com a condição da Black November, por favor, qual o seu CNPJ ou CPF?",
        "Isso mesmo, Paty, a promoção se encerra hoje. Para garantirmos essa condição especial para você, pode me informar o seu CPF, por favor?",
        "Obrigado pelas informações, Paty. Já vou deixar tudo registrado para garantir sua condição da Black November.",
        "Ótimo! A HZK160 está por R$ 757,99 na Black Friday.",
        "Você ainda consegue aproveitar o desconto da Black hoje!",
        "Tenho alguns cupons de desconto para você no cartão e no PIX.",
      ];

      for (const msg of unsafeReplies) {
        expect(isUnauthorizedPostBlackPromise(msg, afterEnd)).toBe(true);
      }

      const guarded = guardVtexMessages(unsafeReplies, [], {
        trustedCommercialHistory: [blackTemplate, blackDia3Template],
        referenceDate: afterEnd,
      });
      expect(guarded).toEqual([EXPIRED_BLACK_PROMO_FALLBACK]);
    });

    it("preserva respostas transparentes informando que a Black encerrou em 30/11 e direcionando para condições atuais", () => {
      const safeReplies = [
        "A campanha da Black Friday encerrou em 30/11, então não consigo garantir aquele preço promocional, mas nosso especialista comercial vai verificar as condições atuais para você.",
        "Entendi que você viu o aviso da Black November! Como a promoção já encerrou em 30/11, não temos mais aqueles descontos, mas posso encaminhar para o consultor conferir as condições vigentes.",
        "As promoções da Black acabaram ontem (30/11). Para eu agilizar seu atendimento com o especialista e ver as condições de hoje, qual o seu CNPJ ou CPF?",
        "Não temos cupons de desconto ativos no momento, mas nosso consultor comercial verifica a melhor condição disponível para o seu projeto.",
      ];

      for (const msg of safeReplies) {
        expect(isUnauthorizedPostBlackPromise(msg, afterEnd)).toBe(false);
      }

      const guarded = guardVtexMessages(safeReplies, [], {
        trustedCommercialHistory: [blackTemplate],
        referenceDate: afterEnd,
      });
      expect(guarded).toEqual(safeReplies);
    });

    it("também bloqueia repetição nua do preço R$ 757,99 oriundo de template da Black quando referência é pós-30/11", () => {
      const guarded = guardVtexMessages(["A HZK160 sai por R$ 757,99."], [], {
        trustedCommercialHistory: [blackTemplate],
        referenceDate: afterEnd,
      });
      expect(guarded).toEqual([
        "Preço, disponibilidade e prazo precisam ser confirmados na consulta da loja ou pela equipe responsável.",
      ]);
    });
  });

  describe("3. Prompt principal do Fagner (buildTecfagFagnerPrompt) e Follow-up IA", () => {
    it("injeta diretriz explícita PÓS-BLACK em 01/12/2026 e remove permissão cega de repetir preço de template expirado", () => {
      const prompt = buildTecfagFagnerPrompt({
        aiPersona: getAiPersona("tecfag"),
        knowledgeContext: "",
        currentDateTimeBrt: "01/12/2026 09:30 BRT",
        referenceDate: afterEnd,
        conversationHistoryText:
          "[01/12/2026 09:29 BRT · há 1 min] [ID MENSAGEM: m1] [Cliente]: Ainda consigo comprar no preço da Black?",
        batchSummary: '[ID MENSAGEM: m1] Cliente: "Ainda consigo comprar no preço da Black?"',
        currentDataSummary: {},
        cnpjDirective: "",
        firstMessageRule: "Primeira mensagem",
        hasPreviousEmoji: false,
        hasPreviousAudio: false,
      });

      expect(prompt).toContain(
        "STATUS DE CAMPANHAS PROMOCIONAIS (REGRA INVIOLÁVEL — PÓS-BLACK FRIDAY / BLACK NOVEMBER 2026)",
      );
      expect(prompt).toContain("JÁ ENCERRARAM oficialmente em 30/11/2026");
      expect(prompt).toContain(
        "**NUNCA** repita o valor promocional antigo do template como preço vigente",
      );
      expect(prompt).not.toContain(
        "NUNCA contradiga valores já citados no template recebido pelo cliente",
      );
    });

    it("industrial-followup-ai injeta aviso pós-Black no prompt e bloqueia follow-ups com preço/promessa da Black", () => {
      const judgePrompt = buildIndustrialFollowUpJudgePrompt({
        tenantId: "tecfag",
        conversationId: "conv-test-black",
        personaName: "Fagner",
        personaCompany: "Tecfag",
        stage: 1,
        channel: "whatsapp",
        silenceMinutes: 90,
        now: afterEnd,
        recentMessages: [{ senderType: "bot", sentAt: beforeEnd, content: blackTemplate }],
      });
      expect(judgePrompt).toContain("Black Friday / Black November 2026 JÁ ENCERROU em 30/11");

      const blockedPromise = sanitizeIndustrialFollowUpMessage(
        "Oi Paty! Vamos garantir sua condição da Black November na Envasadora A-03? Só falta seu CPF.",
        {
          stage: 1,
          now: afterEnd,
          recentMessages: [{ senderType: "bot", sentAt: beforeEnd, content: blackTemplate }],
        },
      );
      expect(blockedPromise.valid).toBe(false);
      expect(blockedPromise.rejectReason).toBe("expired_black_promo_blocked");

      const blockedExpiredPrice = sanitizeIndustrialFollowUpMessage(
        "Oi João! Ainda tem interesse na HZK160 por R$ 757,99? Me passa seu CNPJ para avançarmos.",
        {
          stage: 1,
          now: afterEnd,
          recentMessages: [{ senderType: "bot", sentAt: beforeEnd, content: blackTemplate }],
        },
      );
      expect(blockedExpiredPrice.valid).toBe(false);
      expect(blockedExpiredPrice.rejectReason).toBe("invented_price_blocked");

      const safeFollowUp = sanitizeIndustrialFollowUpMessage(
        "Oi João! Consegue me passar seu CNPJ ou nome da empresa para eu encaminhar seu orçamento da HZK160 com as condições atuais?",
        {
          stage: 1,
          now: afterEnd,
          recentMessages: [{ senderType: "bot", sentAt: beforeEnd, content: blackTemplate }],
        },
      );
      expect(safeFollowUp.valid).toBe(true);
    });

    it("sdr-engine.ts passa referenceDate: promptNow para buildTecfagFagnerPrompt, filterActiveTrustedCommercialHistory e guardVtexMessages", () => {
      const engineSrc = fs.readFileSync(path.resolve("src/lib/valentina/sdr-engine.ts"), "utf8");
      expect(engineSrc).toContain("referenceDate: promptNow");
      expect(engineSrc).toContain("filterActiveTrustedCommercialHistory(");
      expect(engineSrc).toContain("{ trustedCommercialHistory, referenceDate: promptNow }");
    });
  });
});
