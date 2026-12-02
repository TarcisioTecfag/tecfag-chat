import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  assessIndustrialReadiness,
  canFinishIndustrialTriage,
  claimsBotWillContactThirdParty,
  extractThirdPartyContactReferral,
  INDUSTRIAL_REVIEW_FUNNEL,
  isAskingOnlyUnrequiredDocumentInAt,
  type IndustrialRoute,
} from "../src/lib/triage/industrial-policy";
import {
  DEFAULT_STUCK_READY_ESCALATION_MS,
  shouldEscalateStuckReadyFlow,
} from "../src/lib/triage/industrial-silence-policy";
import {
  buildIndustrialReplyRewritePrompt,
  sanitizeRewrittenIndustrialMessages,
} from "../src/lib/triage/industrial-reply-rewriter";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import { getAiPersona } from "../src/lib/ai-persona";

describe("Fix anti-limbo — Fabricio Gomes (ready sem aprovação) & Carolina_Elfen / Thiago (contato de terceiro)", () => {
  describe("Caso 1 — Limbo 'ready' sem pendingApproval (Fabricio Gomes / 3_AT)", () => {
    it("detecta fluxo preso em readyForHandoff=true sem pendingApproval após 15 min em automacao", () => {
      const now = new Date("2026-12-01T18:40:00.000Z"); // 15h40 BRT
      const stuckAt = new Date("2026-12-01T18:23:53.000Z"); // 15h23 BRT (~16 min atrás)

      expect(DEFAULT_STUCK_READY_ESCALATION_MS).toBe(15 * 60_000);
      expect(
        shouldEscalateStuckReadyFlow({
          now,
          conversation: { queueState: "automacao", operatorId: null },
          flow: {
            outcome: "in_progress",
            completedAt: null,
            startedAt: new Date("2026-12-01T17:12:24.000Z"),
            lastInteractionAt: stuckAt,
            metadata: {
              subflow: "3_AT",
              targetFunnel: "Assistência Técnica",
              readyForHandoff: true,
              handoffStatus: "collecting",
            },
          },
        }),
      ).toBe(true);
    });

    it("NÃO escala antes dos 15 min de tolerância nem quando já está em awaiting_approval, com operador ou finalizado", () => {
      const now = new Date("2026-12-01T18:30:00.000Z");
      const recentAt = new Date("2026-12-01T18:23:53.000Z"); // apenas ~6 min atrás

      expect(
        shouldEscalateStuckReadyFlow({
          now,
          conversation: { queueState: "automacao", operatorId: null },
          flow: {
            outcome: "in_progress",
            completedAt: null,
            lastInteractionAt: recentAt,
            metadata: { readyForHandoff: true, handoffStatus: "collecting" },
          },
        }),
      ).toBe(false);

      const oldAt = new Date("2026-12-01T17:00:00.000Z");
      expect(
        shouldEscalateStuckReadyFlow({
          now,
          conversation: { queueState: "automacao", operatorId: null },
          flow: {
            outcome: "in_progress",
            completedAt: null,
            lastInteractionAt: oldAt,
            metadata: {
              readyForHandoff: true,
              handoffStatus: "awaiting_approval",
              pendingApproval: { suggestedOperatorId: "op-1" },
            },
          },
        }),
      ).toBe(false);

      expect(
        shouldEscalateStuckReadyFlow({
          now,
          conversation: { queueState: "meus", operatorId: "op-1" },
          flow: {
            outcome: "in_progress",
            completedAt: null,
            lastInteractionAt: oldAt,
            metadata: { readyForHandoff: true },
          },
        }),
      ).toBe(false);

      expect(
        shouldEscalateStuckReadyFlow({
          now,
          conversation: { queueState: "automacao", operatorId: null },
          flow: {
            outcome: "in_progress",
            completedAt: null,
            lastInteractionAt: oldAt,
            metadata: { readyForHandoff: true, informativeAutoClosed: true },
          },
        }),
      ).toBe(false);
    });

    it("identifica pergunta indevida pedindo apenas CNPJ/CPF em 3_AT já pronto (caso exato Fabricio Gomes)", () => {
      expect(
        isAskingOnlyUnrequiredDocumentInAt([
          "Certo, Fabricio. Registrado: Do Valle Molhos.",
          "Para eu finalizar o registro e direcionar para um especialista te dar esse apoio com a envasadora, só preciso do CNPJ da empresa, por favor.",
        ]),
      ).toBe(true);

      // Se perguntar modelo ou nome em 3_AT, NÃO é bloqueado como pergunta só de documento
      expect(
        isAskingOnlyUnrequiredDocumentInAt([
          "Qual é o modelo da sua máquina e qual problema ela apresenta?",
        ]),
      ).toBe(false);

      expect(
        isAskingOnlyUnrequiredDocumentInAt([
          "Perfeito! Já encaminhei seu caso para nossa equipe de Assistência Técnica.",
        ]),
      ).toBe(false);
    });
  });

  describe("Caso 2 — Contato/vCard de terceiro / comprador (Carolina_Elfen → Thiago)", () => {
    it("extrai vCard real do WhatsApp (👤 Thiago — +55 19 97403-6492) e texto indicando comprador", () => {
      const vcard = extractThirdPartyContactReferral(
        "Ola, tudo bem?\nTe encaminharei o contato do meu comprador\n👤 Thiago — +55 19 97403-6492",
      );
      expect(vcard).not.toBeNull();
      expect(vcard?.source).toBe("vcard");
      expect(vcard?.contactName).toBe("Thiago");
      expect(vcard?.phone).toBe("+55 19 97403-6492");
      expect(vcard?.summary).toBe("Thiago (+55 19 97403-6492)");

      const textRef = extractThirdPartyContactReferral(
        "Pode falar direto com o comprador Marcos no 19 99888-7766",
      );
      expect(textRef).not.toBeNull();
      expect(textRef?.source).toBe("text_referral");
      expect(textRef?.contactName).toBe("Marcos");
      expect(textRef?.phone).toBe("19 99888-7766");
    });

    it("NÃO dispara falso positivo quando cliente passa o próprio telefone ou CNPJ/CPF", () => {
      expect(
        extractThirdPartyContactReferral(
          "Meu número de WhatsApp é 11 98765-4321, pode me chamar lá",
        ),
      ).toBeNull();
      expect(
        extractThirdPartyContactReferral("Nosso CNPJ de compras é 14.050.364/0001-90"),
      ).toBeNull();
      expect(extractThirdPartyContactReferral("CPF do comprador 123.456.789-00")).toBeNull();
      expect(
        extractThirdPartyContactReferral("Ligue no 0800 947 5000 para falar com o gerente"),
      ).toBeNull();
    });

    it("detecta promessa falsa do bot de chamar terceiro e sanitiza no modo third_party_contact_referral", () => {
      expect(
        claimsBotWillContactThirdParty([
          "Combinado, obrigado. Vou entrar em contato com o Thiago para dar andamento.",
        ]),
      ).toBe(true);
      expect(
        claimsBotWillContactThirdParty([
          "Posso entrar em contato diretamente com o Thiago por esse número?",
        ]),
      ).toBe(true);
      expect(
        claimsBotWillContactThirdParty([
          "Obrigado por encaminhar! Nossa equipe comercial vai entrar em contato com o Thiago.",
        ]),
      ).toBe(false);

      const sanitized = sanitizeRewrittenIndustrialMessages(
        "third_party_contact_referral",
        [
          "Vou entrar em contato com o Thiago para dar andamento.",
          "Obrigado pelo contato! Já direcionei para nossa equipe comercial entrar em contato com o Thiago.",
          "Qual o seu nome e da sua empresa, por favor?",
        ],
        false,
      );
      expect(sanitized).toEqual([
        "Obrigado pelo contato! Já direcionei para nossa equipe comercial entrar em contato com o Thiago.",
      ]);
    });

    it("permite concluir triagem imediatamente com reason third_party_contact_referral sem travar por campos faltantes", () => {
      const route: IndustrialRoute = {
        subflow: "5A_CLIENTE",
        funnelStage: "outros",
        targetFunnel: INDUSTRIAL_REVIEW_FUNNEL,
        needsReview: true,
        reason: "third_party_contact_referral",
      };
      const readiness = assessIndustrialReadiness(route, {});
      expect(readiness.ready).toBe(true);
      expect(readiness.missing).toEqual([]);
      expect(readiness.action).toBe("review");
      expect(
        canFinishIndustrialTriage({
          route,
          data: {},
          isCompleted: false,
          hasPendingQuestion: false,
        }),
      ).toBe(true);
    });

    it("prompt do Fagner e rewriter incluem regras explícitas para 3_AT e contato de terceiro/comprador", () => {
      const prompt = buildTecfagFagnerPrompt({
        aiPersona: getAiPersona("tecfag"),
        knowledgeContext: "",
        conversationHistoryText: "",
        batchSummary: "👤 Thiago — +55 19 97403-6492",
        currentDataSummary: {},
        cnpjDirective: "",
        firstMessageRule: "",
        hasPreviousEmoji: false,
        hasPreviousAudio: false,
      });
      expect(prompt).toContain("CONTATO ATIVO COM TERCEIRO / COMPRADOR");
      expect(prompt).toContain("third_party_contact_referral");
      expect(prompt).toContain("NUNCA exija nem peça CNPJ, CPF");

      const rewritePrompt = buildIndustrialReplyRewritePrompt({
        tenantId: "tecfag",
        conversationId: "conv-elfen",
        aiPersona: getAiPersona("tecfag"),
        rewriteMode: "third_party_contact_referral",
        conversationHistoryText: "[Cliente]: 👤 Thiago — +55 19 97403-6492",
        batchSummary: "Pode seguir!",
        collectedData: {},
        thirdPartyContactContext: {
          contactName: "Thiago",
          phone: "+55 19 97403-6492",
        },
      });
      expect(rewritePrompt).toContain("Thiago (+55 19 97403-6492)");
      expect(rewritePrompt).toContain("PROIBIDO prometer que VOCÊ");
    });

    it("sdr-recovery.ts e sdr-followup-engine.ts integram a proteção contra limbo ready e contato de terceiro", () => {
      const recoverySrc = fs.readFileSync(
        path.join(process.cwd(), "src/lib/valentina/sdr-recovery.ts"),
        "utf8",
      );
      const followupSrc = fs.readFileSync(
        path.join(process.cwd(), "src/lib/valentina/sdr-followup-engine.ts"),
        "utf8",
      );
      const escalationSrc = fs.readFileSync(
        path.join(process.cwd(), "src/lib/triage/industrial-recovery-escalation.ts"),
        "utf8",
      );

      expect(recoverySrc).toContain("shouldEscalateStuckReadyFlow");
      expect(recoverySrc).toContain("stuck_ready_without_approval");
      expect(followupSrc).toContain("extractThirdPartyContactReferral");
      expect(followupSrc).toContain("stuck_ready_without_approval");
      expect(followupSrc).toContain("third_party_contact_referral");
      expect(escalationSrc).toContain("canPreserveReadyRoute");
    });
  });
});
