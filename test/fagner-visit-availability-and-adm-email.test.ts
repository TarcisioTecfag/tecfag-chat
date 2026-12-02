import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import {
  INDUSTRIAL_SUPPLIERS_EMAIL,
  assessIndustrialReadiness,
  canFinishIndustrialTriage,
  claimsVisitSchedulingOrAvailability,
  hasVisitSchedulingOrAvailabilityViolation,
  isIndustrialInformativeSubflow,
  resolveIndustrialRoute,
} from "../src/lib/triage/industrial-policy";
import { evaluateIndustrialClientMessages } from "../src/lib/triage/industrial-handoff";
import {
  buildIndustrialReplyRewritePrompt,
  sanitizeRewrittenIndustrialMessages,
} from "../src/lib/triage/industrial-reply-rewriter";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";

const fagnerPersona = {
  name: "Fagner",
  company: "Grupo Tecfag",
  segment: "Máquinas e equipamentos industriais de embalagem",
  tone: "consultivo, cordial e objetivo",
  gender: "male" as const,
  triagePolicy: "industrial" as const,
};

describe("Fagner — Proibição de anotar/agendar visitas e checar disponibilidade + apontamento adm@tecfag.com.br (caso Rubens Maio)", () => {
  describe("1. Roteamento 5C_COMPRAS (adm@tecfag.com.br) para prestadores de serviço e visitas de parceria", () => {
    it("roteia exatamente o caso real Rubens Maio (RM Engenharia e Soluções) para 5C_COMPRAS sem abrir revisão humana nem 3_AT", () => {
      const msgRubens =
        "Boa tarde! Aqui é o Rubens Maio, engenheiro da RM Engenharia e Soluções, de Santa Cruz do Rio Pardo. Trabalhamos com painéis elétricos, programação de CLP e IHM, assistência técnica e adequação NR-12 em máquinas de embalagem.\n\nVou estar em Bauru na segunda (07/12). Vocês podem me passar o contato do responsável técnico ou da engenharia? Queria fazer uma visita rápida, de 20 minutos, para falar de parceria.";

      const route = resolveIndustrialRoute({
        text: msgRubens,
        aiSubflow: "5A_CLIENTE",
        collectedData: {},
      });

      expect(route.subflow).toBe("5C_COMPRAS");
      expect(route.funnelStage).toBe("outros");
      expect(route.targetFunnel).toBe("Compras / Fornecedores");
      expect(route.needsReview).toBe(false);
      expect(isIndustrialInformativeSubflow(route.subflow)).toBe(true);

      const readiness = assessIndustrialReadiness(route, {});
      expect(readiness.ready).toBe(true);
      expect(readiness.action).toBe("inform");
      expect(readiness.createsDeal).toBe(false);
      expect(
        canFinishIndustrialTriage({
          route,
          data: {},
          isCompleted: false,
          hasPendingQuestion: false,
        }),
      ).toBe(true);
    });

    it("roteia outras variações de prestador técnico/fornecedor querendo visitar ou falar com engenharia para 5C_COMPRAS", () => {
      const cases = [
        "Olá, prestamos serviços de automação industrial e adequação NR-12 e gostaríamos de fazer uma visita rápida para apresentar nossa empresa",
        "Sou engenheiro, trabalhamos com painéis elétricos e programação de CLP. Pode me passar o contato do responsável da engenharia?",
        "Queremos apresentar uma parceria técnica de manutenção industrial com vocês",
        "Somos uma empresa de engenharia e gostaríamos de agendar uma visita comercial para apresentar nossos serviços",
        "Boa tarde, somos representantes de sensores industriais e queremos fazer uma visita de apresentação",
      ];

      for (const text of cases) {
        const route = resolveIndustrialRoute({ text, collectedData: {} });
        expect(route.subflow).toBe("5C_COMPRAS");
        expect(route.targetFunnel).toBe("Compras / Fornecedores");
      }
    });

    it("NÃO gera falso positivo para clientes reais querendo visitar showroom/testar máquinas ou pedindo visita técnica em máquina Tecfag", () => {
      const showroomClient = resolveIndustrialRoute({
        text: "Boa tarde! Trabalhamos com doces artesanais e queria fazer uma visita ao showroom em Bauru para conhecer e testar uma seladora a vácuo",
        collectedData: {},
      });
      expect(showroomClient.subflow).toBe("MAQUINAS");

      const maintenanceClient = resolveIndustrialRoute({
        text: "Minha seladora Tecfag quebrou e não esquenta, preciso de uma visita técnica na minha fábrica",
        collectedData: {},
      });
      expect(maintenanceClient.subflow).toBe("3_AT");

      const partsClient = resolveIndustrialRoute({
        text: "Trabalhamos com embalagens e preciso comprar peças de reposição (resistência e fita teflon) para minha seladora",
        collectedData: {},
      });
      expect(partsClient.subflow).toBe("PECAS");
    });
  });

  describe("2. Detector programático claimsVisitSchedulingOrAvailability / hasVisitSchedulingOrAvailabilityViolation", () => {
    it("bloqueia literalmente as duas falas indevidas do caso Rubens Maio (pedir horário, prometer verificar disponibilidade e anotar visita)", () => {
      const turn1Bad =
        "Entendi, Sr. Rubens. Para agilizar, poderia me informar qual o melhor horário para essa visita na segunda-feira (07/12)? Assim, consigo verificar a disponibilidade do nosso responsável técnico ou da engenharia.";
      const turn2Bad = "Certo, Sr. Rubens. Anotado: segunda-feira (07/12), às 11h.";

      expect(claimsVisitSchedulingOrAvailability(turn1Bad)).toBe(true);
      expect(claimsVisitSchedulingOrAvailability(turn2Bad)).toBe(true);
      expect(hasVisitSchedulingOrAvailabilityViolation([turn1Bad])).toBe(true);
      expect(
        hasVisitSchedulingOrAvailabilityViolation([
          turn2Bad,
          "E sim, o endereço está correto: Rua Leo Greatti Neto, 1-130, no Distrito Industrial III em Bauru/SP.",
        ]),
      ).toBe(true);
    });

    it("bloqueia outras variações de anotação/agendamento de visita ou consulta de disponibilidade em 1ª pessoa", () => {
      const violations = [
        "Perfeito! Deixei sua visita agendada para terça-feira às 14h.",
        "Visita confirmada para amanhã às 9h30.",
        "Vou verificar a disponibilidade da nossa engenharia para te receber.",
        "Posso consultar a agenda do responsável técnico e te retorno.",
        "Qual seria o melhor horário para a visita aqui na Tecfag?",
        "Horário anotado para sexta-feira às 10h!",
        "Vamos agendar sua visita para quinta-feira.",
      ];

      for (const msg of violations) {
        expect(claimsVisitSchedulingOrAvailability(msg)).toBe(true);
      }
    });

    it("NÃO gera falso positivo em respostas transparentes de recusa de agendamento, triagem normal ou delegação à equipe humana", () => {
      const safeReplies = [
        "Como assistente virtual, não anoto nem agendo visitas e não tenho acesso à disponibilidade da equipe. Nossa equipe comercial verifica a disponibilidade diretamente com você.",
        "Não realizamos agendamento de visitas por aqui. Para propostas de parceria ou apresentação de serviços, pedimos gentilmente que envie as informações para adm@tecfag.com.br.",
        "Perfeito. Anotei aqui: linguiça e queijo, com uma produção de até 100 pacotes por dia.",
        "E sim, o endereço está correto: Rua Leo Greatti Neto, 1-130, no Distrito Industrial III em Bauru/SP.",
        "Nossa equipe comercial confirma a disponibilidade de estoque e o prazo na proposta.",
        "A nossa equipe de engenharia vai verificar a disponibilidade e alinhar diretamente com você.",
        "Entendido! Fico no aguardo quando você retornar na segunda-feira.",
      ];

      for (const msg of safeReplies) {
        expect(claimsVisitSchedulingOrAvailability(msg)).toBe(false);
      }
    });
  });

  describe("3. Guardas de saída (evaluateIndustrialClientMessages + sanitizeRewrittenIndustrialMessages)", () => {
    it("em 5C_COMPRAS, descarta anotação de visita/disponibilidade e força reescrita exigindo adm@tecfag.com.br", () => {
      const route = resolveIndustrialRoute({
        text: "Queria fazer uma visita rápida para falar de parceria de painéis elétricos",
        collectedData: {},
      });
      const evaluated = evaluateIndustrialClientMessages({
        result: { status: "resolved", operator: null, deal: null },
        route,
        data: {},
        messages: [
          "Certo, Sr. Rubens. Anotado: segunda-feira (07/12), às 11h.",
          "E sim, o endereço está correto: Rua Leo Greatti Neto, 1-130, no Distrito Industrial III em Bauru/SP.",
        ],
      });

      expect(evaluated.needsGeminiRewrite).toBe(true);
      expect(evaluated.rewriteMode).toBe("resolved");
      expect(evaluated.safeBubbles).toEqual([
        "E sim, o endereço está correto: Rua Leo Greatti Neto, 1-130, no Distrito Industrial III em Bauru/SP.",
      ]);
    });

    it("em collecting ou awaiting_approval (ex.: cliente comercial querendo visitar showroom), remove balão que anota visita ou promete verificar disponibilidade e aciona reescrita Gemini", () => {
      const commercialRoute = resolveIndustrialRoute({
        text: "Quero visitar o showroom em Bauru segunda-feira para ver uma seladora a vácuo",
        collectedData: {},
      });

      const evalCollecting = evaluateIndustrialClientMessages({
        result: { status: "collecting", operator: null, deal: null },
        route: commercialRoute,
        data: {},
        messages: [
          "Entendi! Qual o melhor horário para essa visita na segunda-feira? Assim consigo verificar a disponibilidade da equipe.",
        ],
      });
      expect(evalCollecting.needsGeminiRewrite).toBe(true);
      expect(evalCollecting.rewriteMode).toBe("collecting_missing_fields");
      expect(evalCollecting.safeBubbles).toEqual([]);

      const evalApproval = evaluateIndustrialClientMessages({
        result: { status: "awaiting_approval", operator: null, deal: null },
        route: commercialRoute,
        data: {
          "NOME COMPLETO": { value: "João Silva", status: "filled" },
          "CNPJ OU CPF": { value: "12345678000195", status: "filled" },
          "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora a vácuo", status: "filled" },
          "RAMO / O QUE EMBALA": { value: "Queijos", status: "filled" },
          "VOLUME / PRODUÇÃO": { value: "200 pacotes/dia", status: "filled" },
        },
        messages: [
          "Certo, João. Anotado: segunda-feira (07/12), às 11h.",
          "Já estou encaminhando seus dados para nossa equipe dar continuidade.",
        ],
      });
      expect(evalApproval.needsGeminiRewrite).toBe(true);
      expect(evalApproval.rewriteMode).toBe("awaiting_approval");
      expect(evalApproval.safeBubbles).toEqual([
        "Já estou encaminhando seus dados para nossa equipe dar continuidade.",
      ]);
    });

    it("sanitizeRewrittenIndustrialMessages descarta qualquer tentativa remanescente de anotar visita ou checar disponibilidade", () => {
      const sanitized = sanitizeRewrittenIndustrialMessages(
        "resolved",
        [
          "Anotado: segunda-feira (07/12), às 11h.",
          `Não realizamos agendamento de visitas por aqui. Para propostas de parceria, envie sua apresentação para ${INDUSTRIAL_SUPPLIERS_EMAIL}.`,
        ],
        false,
        "5C_COMPRAS",
      );

      expect(sanitized).toEqual([
        `Não realizamos agendamento de visitas por aqui. Para propostas de parceria, envie sua apresentação para ${INDUSTRIAL_SUPPLIERS_EMAIL}.`,
      ]);
    });
  });

  describe("4. Prompts (sdr-tecfag-prompt, industrial-reply-rewriter, industrial-final-classifier) e hook em sdr-engine", () => {
    it("prompt principal do Fagner proíbe explicitamente anotar/agendar visitas e verificar disponibilidade e reforça adm@tecfag.com.br", () => {
      const prompt = buildTecfagFagnerPrompt({
        aiPersona: fagnerPersona,
        knowledgeContext: "",
        conversationHistoryText: "",
        batchSummary: "Queria fazer uma visita para falar de parceria",
        currentDataSummary: {},
        cnpjDirective: "",
        firstMessageRule: "",
        hasPreviousEmoji: false,
        hasPreviousAudio: false,
      });

      expect(prompt).toContain(
        "PROIBIÇÃO ABSOLUTA DE ANOTAR/AGENDAR VISITAS OU VERIFICAR DISPONIBILIDADE DE AGENDA",
      );
      expect(prompt).toContain("NÃO tem acesso à agenda nem conhecimento sobre a disponibilidade");
      expect(prompt).toContain(INDUSTRIAL_SUPPLIERS_EMAIL);
      expect(prompt).toContain("painéis elétricos, CLP/IHM, adequação NR-12");
    });

    it("prompt do rewriter proíbe visitas/disponibilidade e exige adm@tecfag.com.br em 5C_COMPRAS", () => {
      const rewritePrompt = buildIndustrialReplyRewritePrompt({
        tenantId: "tecfag",
        conversationId: "conv-rubens",
        aiPersona: fagnerPersona,
        rewriteMode: "resolved",
        subflow: "5C_COMPRAS",
        conversationHistoryText: "",
        batchSummary: "Queria fazer uma visita rápida para falar de parceria",
        collectedData: {},
      });

      expect(rewritePrompt).toContain("REGRA INVIOLÁVEL DE VISITAS E DISPONIBILIDADE");
      expect(rewritePrompt).toContain("não realizamos agendamento ou anotação de visitas");
      expect(rewritePrompt).toContain(INDUSTRIAL_SUPPLIERS_EMAIL);
    });

    it("industrial-final-classifier suporta 5C_COMPRAS e 5B_CURRICULO e sdr-engine aciona auditoria em violação de visita", () => {
      const root = process.cwd();
      const classifierSrc = fs.readFileSync(
        path.join(root, "src/lib/triage/industrial-final-classifier.ts"),
        "utf8",
      );
      expect(classifierSrc).toContain('"5C_COMPRAS"');
      expect(classifierSrc).toContain('"5B_CURRICULO"');
      expect(classifierSrc).toContain("adm@tecfag.com.br");

      const sdrEngineSrc = fs.readFileSync(
        path.join(root, "src/lib/valentina/sdr-engine.ts"),
        "utf8",
      );
      expect(sdrEngineSrc).toContain("hasVisitSchedulingOrAvailabilityViolation");
      expect(sdrEngineSrc).toContain("hasVisitViolationInTurn");
    });
  });
});
