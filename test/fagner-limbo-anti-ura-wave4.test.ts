import { describe, expect, it } from "bun:test";
import {
  isAutomatedBotOrUraMessage,
  isClientDecliningTriage,
  isPurePoliteClosingReply,
  resolveIndustrialRoute,
} from "../src/lib/triage/industrial-policy";
import {
  evaluateIndustrialTurnRecovery,
  shouldEscalateExhaustedIndustrialTurnRecovery,
} from "../src/lib/triage/industrial-silence-policy";
import { detectIntegratedPersonnaliteLine } from "../src/lib/triage/industrial-decisor";

describe("Wave 4 — Anti-Limbo URA/Recovery, Desistências, Personnalité e Parceria (02/12/2026)", () => {
  describe("L1: URA com \\u200E ou auto-resposta nunca deve ser reprocessada nem escalada para awaiting_approval pelo SdrRecovery", () => {
    it("detecta URAs reais da campanha 02/12 (Akiva/David, Pieforte, Liga Dental, Pablo, marcos, Copiart)", () => {
      expect(
        isAutomatedBotOrUraMessage({
          text: "\u200EAkiva Cosmetics agradece seu contato. Como podemos ajudar?🫣",
        }),
      ).toBe(true);
      expect(
        isAutomatedBotOrUraMessage({
          text: "\u200EPieforte agradece seu contato. Como podemos ajudar?",
        }),
      ).toBe(true);
      expect(
        isAutomatedBotOrUraMessage({
          text: "\u200ELiga Dental agradece seu contato. Como podemos ajudar?",
        }),
      ).toBe(true);
      expect(
        isAutomatedBotOrUraMessage({
          text: "Olá, obrigado pelo contato. Nosso horário de atendimento é de segunda a sexta-feira, das 7:00 as 12:00 e das 14:00 as 17:30. Retornaremos o contato assim que possível, combinado? Um abraço!",
        }),
      ).toBe(true);
      expect(
        isAutomatedBotOrUraMessage({
          text: "Olá! Obrigado por entrar em contato com a Gráfica e Editora Copiart. Responderemos a sua mensagem o mais breve possível.😊",
        }),
      ).toBe(true);
    });

    it("evaluateIndustrialTurnRecovery ignora última mensagem URA sem contar tentativa nem disparar max_attempts_reached", () => {
      const now = new Date("2026-12-02T17:00:00Z");
      const decision = evaluateIndustrialTurnRecovery({
        now,
        isDebouncerBusy: false,
        conversation: {
          id: "conv-rdc-5511930303273",
          queueState: "automacao",
          operatorId: null,
        },
        flow: {
          id: "fs-sdr-tecfag-conv-rdc-5511930303273",
          startedAt: new Date("2026-12-02T16:50:40Z"),
          outcome: "in_progress",
          completedAt: null,
          metadata: {
            turnRecoveryMessageId: "msg-ura-1",
            turnRecoveryAttempts: 3,
          },
        },
        recentMessages: [
          {
            id: "msg-bot-1",
            senderType: "bot",
            sentAt: new Date("2026-12-02T16:50:45Z"),
            content: "Opa, tudo bem? É o Fagner aqui da TecFag.",
          },
          {
            id: "msg-ura-1",
            senderType: "client",
            sentAt: new Date("2026-12-02T16:50:47Z"),
            content: "\u200EAkiva Cosmetics agradece seu contato. Como podemos ajudar?🫣",
          },
        ],
      });
      expect(decision.shouldRecover).toBe(false);
      expect(decision.reason).toBe("automated_ura_ignored");
      expect(shouldEscalateExhaustedIndustrialTurnRecovery(decision, {})).toBe(false);
    });

    it("assim que o humano real (David) manda áudio depois da URA, o recovery volta a responder normalmente", () => {
      const now = new Date("2026-12-02T17:02:00Z");
      const decision = evaluateIndustrialTurnRecovery({
        now,
        isDebouncerBusy: false,
        conversation: {
          id: "conv-rdc-5511930303273",
          queueState: "automacao",
          operatorId: null,
        },
        flow: {
          id: "fs-sdr-tecfag-conv-rdc-5511930303273",
          startedAt: new Date("2026-12-02T16:50:40Z"),
          outcome: "in_progress",
          completedAt: null,
          metadata: {
            lastIgnoredUraMessageId: "msg-ura-1",
          },
        },
        recentMessages: [
          {
            id: "msg-bot-1",
            senderType: "bot",
            sentAt: new Date("2026-12-02T16:50:45Z"),
            content: "Opa, tudo bem? É o Fagner aqui da TecFag.",
          },
          {
            id: "msg-ura-1",
            senderType: "client",
            sentAt: new Date("2026-12-02T16:50:47Z"),
            content: "\u200EAkiva Cosmetics agradece seu contato. Como podemos ajudar?🫣",
          },
          {
            id: "msg-human-audio",
            senderType: "client",
            sentAt: new Date("2026-12-02T17:00:46Z"),
            content: "[MEDIA:audio]med_0b0a80e3a3bdb09e77c42af170544f36",
          },
        ],
      });
      expect(decision.shouldRecover).toBe(true);
      expect(decision.lastClientMessageId).toBe("msg-human-audio");
    });
  });

  describe("L2: Desistências educadas e agradecimentos puros não poluem awaiting_approval", () => {
    it("detecta victor, Ronaldo, Alberto e Nezio como desistência limpa", () => {
      expect(isClientDecliningTriage("podemos encerrar o atendimento mais pra frente a gente se fala")).toBe(true);
      expect(isClientDecliningTriage("Obrigado. Estou bem servido")).toBe(true);
      expect(isClientDecliningTriage("Oi, boa tarde! Eu já comprei a seladora, obrigado")).toBe(true);
      expect(isClientDecliningTriage("Agradeço seu contato, mais no momento Agradeço!")).toBe(true);
    });

    it("não marca como desistência quem comprou a seladora mas pede peças ou outra máquina", () => {
      expect(
        isClientDecliningTriage("Já comprei a seladora mas preciso de resistência e fita teflon"),
      ).toBe(false);
    });

    it("detecta despedida pura (2D / Nezio) sem confundir com demanda comercial", () => {
      expect(isPurePoliteClosingReply("Obrigada! Igualmente 🥰")).toBe(true);
      expect(isPurePoliteClosingReply("Para vc também!")).toBe(true);
      expect(isPurePoliteClosingReply("Obrigado, quero orçamento de seladora")).toBe(false);
    });
  });

  describe("L3: Linha integrada Personnalité (Raphael / UNIBRANDS — creme de avelã 4 bicos + inkjet)", () => {
    it("confirma PERSONNALITE para 'Linha de fabricação e envase ... envasadora 4 bicos e datador inkjet'", () => {
      const decision = detectIntegratedPersonnaliteLine(
        {
          interest:
            "Linha de fabricação e envase para creme de avelã (incluindo envasadora 4 bicos e datador inkjet)",
          application: "Creme de avelã em potes de 350g",
          production: "Aprox. 12 a 18 potes/min (2 a 3 lotes de 1000kg/dia)",
          customerContext: "Precisamos de uma linha de fabricação e envase de creme de avelã",
        },
        42,
      );
      expect(decision?.status).toBe("confirmed");
      expect(decision?.line).toBe("PERSONNALITE");
      expect(decision?.reason).toBe("integrated_multi_machine_line");
    });
  });

  describe("L4: Proposta de parceria técnica (Rubens Maio / RM Engenharia) roteia para 5C_COMPRAS", () => {
    it("roteia 'visita rápida de 20 minutos para falar de parceria' de prestador de serviços para 5C_COMPRAS", () => {
      const route = resolveIndustrialRoute({
        text: "Boa tarde! Trabalhamos com painéis elétricos, programação de CLP e IHM, assistência técnica e adequação NR-12. Queria fazer uma visita rápida, de 20 minutos, para falar de parceria.",
        collectedData: {},
      });
      expect(route.subflow).toBe("5C_COMPRAS");
      expect(route.targetFunnel).toBe("Compras / Fornecedores");
    });
  });
});
