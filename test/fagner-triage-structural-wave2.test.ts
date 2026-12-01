import { describe, expect, it } from "bun:test";
import {
  botAlreadyAskedExplicitDocumentNumber,
  isClientDecliningTriage,
  isNonDemandInterestPlaceholder,
  isResaleOrTenderCommercialRequest,
  isThirdPartyWrongNumberOrDebtCollection,
  requestsHuman,
  resolveIndustrialRoute,
  resolvePendingDirectOperatorOfferReply,
  type SystemOperatorCandidate,
} from "../src/lib/triage/industrial-policy";
import {
  buildKnownClientPromptDirective,
  looksLikePersonalNameUsedAsCompany,
  sanitizeKnownCompanyName,
} from "../src/lib/triage/known-client-lookup";
import {
  machineCategories,
  resolveEffectiveCatalogLine,
} from "../src/lib/triage/industrial-decisor";
import { expandIndustrialSynonymTerms } from "../src/lib/triage/industrial-catalog-enrichment";
import { buildIndustrialFollowUpJudgePrompt } from "../src/lib/triage/industrial-followup-ai";
import { guardVtexMessages } from "../src/lib/vtex/turn";
import { shouldSuppressRdTemplateForExistingSdrFlow } from "../src/lib/rd-marketing/sdr-template-dispatch";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import { getAiPersona } from "../src/lib/ai-persona";

const ACTIVE_OPERATORS: SystemOperatorCandidate[] = [
  {
    id: "op-jhordan",
    name: "Jhordan Rueda",
    sectorName: "Máquinas",
    funnels: ["Máquinas"],
    status: "online",
    isOnLeave: false,
    isInActiveFlow: true,
  },
  {
    id: "op-victor",
    name: "Victor Goes",
    sectorName: "Máquinas",
    funnels: ["Máquinas"],
    status: "ausente",
    isOnLeave: true,
    isInActiveFlow: true,
  },
  {
    id: "op-guilherme",
    name: "Guilherme Bertola",
    sectorName: "Máquinas",
    funnels: ["Máquinas"],
    status: "online",
    isOnLeave: false,
    isInActiveFlow: false,
  },
];

describe("Wave 2 — Correções Estruturais da Triagem Fagner (auditoria de 128 sessões)", () => {
  describe("T1: Pedidos de Assistência Técnica / Técnico não podem ser sequestrados por requestsHuman()", () => {
    it("não classifica 'Gostaria de falar com a assistência técnica' (Leonardo Duarte) como pedido de humano 5A_CLIENTE", () => {
      const msg = "Gostaria de falar com a assistência técnica";
      expect(requestsHuman(msg)).toBe(false);
      const route = resolveIndustrialRoute({
        text: msg,
        collectedData: {},
      });
      expect(route.subflow).toBe("3_AT");
      expect(route.targetFunnel).toBe("Assistência Técnica");
      expect(route.needsReview).toBe(false);
    });

    it("roteia 'Gostaria de falar com tecnico / Estou passando as embalagens e está estourando' (CRISTIANE) para 3_AT", () => {
      const msg = "Gostaria de falar com tecnico. Estou passando as embalagens e está estourando";
      expect(requestsHuman(msg)).toBe(false);
      const route = resolveIndustrialRoute({
        text: msg,
        collectedData: {},
      });
      expect(route.subflow).toBe("3_AT");
      expect(route.targetFunnel).toBe("Assistência Técnica");
      expect(route.needsReview).toBe(false);
    });

    it("mantém detecção real de pedido nominal ('falar com o Victor') e humano genérico ('falar com atendente')", () => {
      expect(requestsHuman("Quero falar com o Victor")).toBe(true);
      expect(requestsHuman("Quero falar com um atendente humano")).toBe(true);
    });
  });

  describe("T2: Pedir CNPJ/CPF direto (sem armadilha 'empresa ou CNPJ' nem 'empresa ou cidade' no follow-up)", () => {
    it("diferencia quando o bot pediu CNPJ/CPF vs. apenas nome da empresa (Alirio / Marcos)", () => {
      expect(
        botAlreadyAskedExplicitDocumentNumber([
          "Para eu registrar seu atendimento, qual é o nome da sua empresa?",
        ]),
      ).toBe(false);
      expect(
        botAlreadyAskedExplicitDocumentNumber([
          "Para agilizar seu cadastro, qual é o seu CNPJ ou CPF?",
        ]),
      ).toBe(true);
    });

    it("follow-up AI nunca sugere substituir CNPJ/CPF por 'nome da empresa ou cidade' (Everton / Danilo)", () => {
      const prompt = buildIndustrialFollowUpJudgePrompt({
        tenantId: "tecfag",
        conversationId: "conv-test-followup",
        personaName: "Fagner",
        personaCompany: "Tecfag",
        stage: 1,
        channel: "whatsapp",
        silenceMinutes: 62,
        now: new Date("2026-12-01T14:00:00-03:00"),
        subflow: "MAQUINAS",
        targetFunnel: "Máquinas",
        collectedData: {
          "NOME COMPLETO": { value: "Danilo", status: "filled" },
          "MÁQUINA / PEÇA / INTERESSE": { value: "Envasadora A3", status: "filled" },
        },
        missingFields: ["document"],
        recentMessages: [
          {
            senderType: "bot",
            sentAt: new Date("2026-12-01T12:55:00-03:00"),
            content: "Para agilizar a proposta, qual é o seu CNPJ ou CPF?",
          },
        ],
      });
      expect(prompt).toContain("NÃO ofereça 'nome da empresa ou cidade' como substituto");
      expect(prompt).toContain("NUNCA diga 'pode passar só o nome da empresa ou a cidade'");
    });
  });

  describe("T3: Calibração de catálogo e Decisor (Bráulio A3, Midia bisnagas, Jose Maria peneira vibratória)", () => {
    it("mantém Envasadora Manual A3 / A-03 e modelos manuais de bancada em SEMI-INDUSTRIAL", () => {
      const a3 = resolveEffectiveCatalogLine({
        id: "cat-a3",
        name: "A3 - Envasadora por Pressão 50ml",
        code: "A3",
        sku: "A-03",
        line: "PERSONNALITE",
        production: "",
        description: "",
        aliases: [],
        active: true,
      });
      expect(a3.line).toBe("SEMI-INDUSTRIAL");
      expect(a3.corrected).toBe(true);
    });

    it("reconhece categorias e sinônimos de bisnagas/bisnagueira e peneira vibratória", () => {
      expect(machineCategories("Bisnagueira automática para 10.000 bisnagas/dia")).toContain(
        "envasadora",
      );
      expect(machineCategories("Peneira vibratória mesh 50 para farinha de vegetais")).toContain(
        "peneira",
      );
      expect(expandIndustrialSynonymTerms(["bisnagas"])).toContain("bisnagueira");
      expect(expandIndustrialSynonymTerms(["peneira"])).toContain("vibratoria");
    });
  });

  describe("T4: Confirmação curta após oferta de transferência nominal (caso Weslley -> Jhordan Rueda)", () => {
    it("resolve 'Pode sim por favor' para Jhordan Rueda mesmo se o LLM omitir directOperatorRequest", () => {
      const resolved = resolvePendingDirectOperatorOfferReply({
        pendingOffer: {
          operatorId: "op-jhordan",
          operatorName: "Jhordan Rueda",
          citedName: "Jhordan",
          kind: "offer_transfer",
        },
        clientText: "Pode sim por favor",
        aiDecision: null,
        systemOperators: ACTIVE_OPERATORS,
      });
      expect(resolved?.status).toBe("matched");
      expect(resolved?.operator?.id).toBe("op-jhordan");
      expect(resolved?.operator?.name).toBe("Jhordan Rueda");
    });

    it("resolve confirmação de aguardar operador ausente (confirm_absent_transfer)", () => {
      const resolved = resolvePendingDirectOperatorOfferReply({
        pendingOffer: {
          operatorId: "op-victor",
          operatorName: "Victor Goes",
          citedName: "Victor",
          kind: "operator_absent",
        },
        clientText: "Prefiro aguardar sim, obrigado",
        aiDecision: null,
        systemOperators: ACTIVE_OPERATORS,
      });
      expect(resolved?.status).toBe("matched");
      expect(resolved?.operator?.id).toBe("op-victor");
      expect(resolved?.operator?.isAbsent).toBe(true);
    });

    it("não transfere se cliente recusar ou pedir outro consultor", () => {
      const rejected = resolvePendingDirectOperatorOfferReply({
        pendingOffer: {
          operatorId: "op-jhordan",
          operatorName: "Jhordan Rueda",
          citedName: "Jhordan",
          kind: "offer_transfer",
        },
        clientText: "Não precisa, pode ser outro consultor",
        aiDecision: null,
        systemOperators: ACTIVE_OPERATORS,
      });
      expect(rejected).toBeNull();
    });

    it("continua bloqueando operador fora da escala ativa (isInActiveFlow === false)", () => {
      const blocked = resolvePendingDirectOperatorOfferReply({
        pendingOffer: {
          operatorId: "op-guilherme",
          operatorName: "Guilherme Bertola",
          citedName: "Guilherme",
          kind: "offer_transfer",
        },
        clientText: "Sim por favor",
        aiDecision: null,
        systemOperators: ACTIVE_OPERATORS,
      });
      expect(blocked?.status).toBe("operator_out_of_flow");
    });
  });

  describe("T5: Encerramento de operação (Henrique bbq), recusa de maquinaria (Warlley) e cobrança de terceiros (Andryelle)", () => {
    it("detecta encerramento de operação e 'maquinaria não daria' como desistência limpa", () => {
      expect(
        isClientDecliningTriage(
          "Encerramos nossa operação. Continuamos apenas com os eventos e uso em casa mesmo.",
        ),
      ).toBe(true);
      expect(
        isClientDecliningTriage(
          "Aqui meu envasamento é manual mesmo, meu sorvete tem pedaços de fruta. Maquinaria não daria.",
        ),
      ).toBe(true);
    });

    it("rejeita meta-rótulos de recusa/engano como produto ativo (hasProduct)", () => {
      expect(isNonDemandInterestPlaceholder("Recusa de oferta Black Friday (VM300TE/A)")).toBe(
        true,
      );
      expect(isNonDemandInterestPlaceholder("Contato equivocado (cobrança)")).toBe(true);
      expect(isNonDemandInterestPlaceholder("Seladora a vácuo VM300TE/A")).toBe(false);
    });

    it("detecta cobrança de terceiros / número errado sem bloquear boleto real de cliente Tecfag", () => {
      expect(
        isThirdPartyWrongNumberOrDebtCollection(
          "Olá, aqui é da Paschoalotto assessoria de cobrança referente ao financiamento Stellantis. Caso não conheça o titular desconsidere.",
        ),
      ).toBe(true);
      expect(
        isThirdPartyWrongNumberOrDebtCollection(
          "Preciso da segunda via do boleto da seladora que comprei na Tecfag",
        ),
      ).toBe(false);
    });
  });

  describe("T6: guardVtexMessages sem falso positivo em ofertas ativas (Expedito/Everton/Marco) + saneamento de URL inventada (Bruno)", () => {
    const activeBlackMsg =
      "Opa, tudo bem? Vocês já compraram a DGYF500A com a gente — e na Black Friday, que vai até 30 de novembro, ela tá por R$ 958,86.";

    it("preserva menção natural de oferta ativa e prazo/condição da campanha no mesmo dia", () => {
      const replies = [
        "A DGYF-500A está disponível na condição de Black Friday por R$ 958,86 até hoje, 30 de novembro.",
        "O prazo da oferta vai até hoje e o frete é calculado de acordo com o seu CEP.",
      ];
      const out = guardVtexMessages(replies, [], {
        trustedCommercialHistory: [activeBlackMsg],
        referenceDate: "2026-11-30T17:22:00Z",
      });
      expect(out).toEqual(replies);
    });

    it("continua bloqueando preço inventado e afirmação real de estoque/pronta entrega", () => {
      const blocked = guardVtexMessages(
        [
          "Ela sai por R$ 500,00 hoje.",
          "Temos essa máquina disponível em estoque à pronta entrega.",
        ],
        [],
        {
          trustedCommercialHistory: [activeBlackMsg],
          referenceDate: "2026-11-30T17:22:00Z",
        },
      );
      expect(blocked[0]).toBe(
        "Preço, disponibilidade e prazo precisam ser confirmados na consulta da loja ou pela equipe responsável.",
      );
    });

    it("remove URL alucinada no formato impossível /p/<slug> da loja VTEX (caso Bruno)", () => {
      const out = guardVtexMessages([
        "Você pode conferir mais detalhes no link: https://www.tecfag.com.br/p/seladora-por-inducao-manual-dgyf-500a. Qual a produção diária?",
      ]);
      expect(out[0]).not.toContain("/p/seladora-por-inducao-manual-dgyf-500a");
      expect(out[0]).toContain("Qual a produção diária?");
    });
  });

  describe("T7: Confirmação de cliente conhecido — Alvaro (primeiro nome), Eli (CNPJ solto no fim)", () => {
    it("impede perguntar 'sua empresa é a Alvaro, certo?' quando companyName é subconjunto do nome pessoal", () => {
      expect(looksLikePersonalNameUsedAsCompany("Alvaro", "Alvaro S Neto")).toBe(true);
      expect(looksLikePersonalNameUsedAsCompany("Danilo Geladinhos", "Danilo")).toBe(false);
      const directive = buildKnownClientPromptDirective({
        knownClient: {
          companyName: "Alvaro",
          contactName: "Alvaro S Neto",
          document: null,
          source: "contact_company",
        },
        confirmationStatus: "pending",
        currentData: {},
      });
      expect(directive).toBe("");
    });

    it("limpa CNPJ solto ao final da razão social MEI (51.811.910 Eli Gomes da Silva)", () => {
      expect(
        sanitizeKnownCompanyName("51.811.910 ELI GOMES DA SILVA 51.811.910/0001-95"),
      ).toBe("51.811.910 ELI GOMES DA SILVA");
      expect(
        sanitizeKnownCompanyName("GROWTH SUPPLEMENTS LTDA + 10.832.644/0001-08"),
      ).toBe("GROWTH SUPPLEMENTS LTDA");
    });
  });

  describe("T8: Supressão de template RD Marketing quando triagem já está ativa ou em awaiting_approval (Polônia)", () => {
    it("suprime disparo automático se o fluxo já está em awaiting_approval", () => {
      const res = shouldSuppressRdTemplateForExistingSdrFlow({
        flow: {
          outcome: "in_progress",
          lastInteractionAt: new Date("2026-12-01T01:22:00Z"),
          metadata: { handoffStatus: "awaiting_approval", pendingApproval: { targetFunnel: "Personnalité" } },
        },
        manualTrigger: false,
        nowMs: new Date("2026-12-01T11:39:00Z").getTime(),
      });
      expect(res.suppress).toBe(true);
      expect(res.reason).toBe("awaiting_sdr_approval");
    });

    it("suprime disparo automático se há triagem ativa nas últimas 24h, mas libera após 24h ou disparo manual", () => {
      const active = shouldSuppressRdTemplateForExistingSdrFlow({
        flow: {
          outcome: "in_progress",
          lastInteractionAt: new Date("2026-12-01T09:00:00Z"),
          metadata: { handoffStatus: "collecting" },
        },
        manualTrigger: false,
        nowMs: new Date("2026-12-01T12:00:00Z").getTime(),
      });
      expect(active.suppress).toBe(true);
      expect(active.reason).toBe("active_sdr_triage");

      const manual = shouldSuppressRdTemplateForExistingSdrFlow({
        flow: {
          outcome: "in_progress",
          lastInteractionAt: new Date("2026-12-01T09:00:00Z"),
          metadata: { handoffStatus: "awaiting_approval" },
        },
        manualTrigger: true,
        nowMs: new Date("2026-12-01T12:00:00Z").getTime(),
      });
      expect(manual.suppress).toBe(false);
    });
  });

  describe("T9: Diretrizes de prompt — Áudio do cliente (Eduardo), Revenda (Marileia), Link VTEX (Bruno) e oferta pendente (Weslley)", () => {
    it("detecta orçamento para revenda/licitação e inclui diretrizes corretas no prompt Tecfag", () => {
      expect(
        isResaleOrTenderCommercialRequest(
          "Solicito orçamento do item FRM980ZQS com melhor desconto para revenda, NCM e ST",
        ),
      ).toBe(true);

      const prompt = buildTecfagFagnerPrompt({
        aiPersona: getAiPersona("tecfag"),
        knowledgeContext: "",
        conversationHistoryText: "",
        batchSummary: "Pode mandar áudio?",
        currentDataSummary: {},
        cnpjDirective: "",
        firstMessageRule: "",
        hasPreviousEmoji: false,
        hasPreviousAudio: false,
        systemOperators: ACTIVE_OPERATORS,
        pendingDirectOperatorOffer: {
          operatorId: "op-jhordan",
          operatorName: "Jhordan Rueda",
          citedName: "Jhordan",
          kind: "offer_transfer",
        },
      });
      expect(prompt).toContain("Pode mandar áudio sim! Eu consigo ouvir e entender perfeitamente");
      expect(prompt).toContain("ORÇAMENTO PARA REVENDA OU LICITAÇÃO");
      expect(prompt).toContain("NUNCA invente ou monte URLs/links de produto da loja");
      expect(prompt).toContain("OFERTA DE TRANSFERÊNCIA DIRETA PENDENTE DO TURNO ANTERIOR");
      expect(prompt).toContain("Jhordan Rueda");
    });
  });
});
