import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getAiPersona } from "../src/lib/ai-persona";
import {
  detectUnauthorizedPortfolioDenial,
  guardIndustrialPortfolioDenial,
  shouldBlockSilentDeclineAfterPortfolioDenial,
} from "../src/lib/triage/industrial-portfolio-guard";
import {
  enrichCatalogEntriesWithCrmProducts,
  expandIndustrialSynonymTerms,
  hasManufacturingProcessingIntent,
} from "../src/lib/triage/industrial-catalog-enrichment";
import {
  prepareMachineDecision,
  resolveEffectiveCatalogLine,
} from "../src/lib/triage/industrial-decisor";
import type { IndustrialSettings } from "../src/lib/triage/industrial-settings";
import { TECFAG_DEFAULT_CATALOG } from "../src/lib/triage/tecfag-default-catalog";
import {
  searchIndustrialCatalogEntries,
  type CatalogEntry,
} from "../src/lib/valentina/knowledge-service";
import {
  buildTecfagFagnerPrompt,
  hasExplicitMachineModelCode,
} from "../src/lib/valentina/sdr-tecfag-prompt";

describe("Blindagem definitiva anti-negativa de portfólio do Fagner (caso Márcia / bolacha / Personnalité)", () => {
  describe("1. Guarda determinístico pós-LLM (industrial-portfolio-guard)", () => {
    it("intercepta exatamente a resposta incorreta enviada à Márcia e substitui por continuidade consultiva", () => {
      const marciaBadReply = [
        "Entendido, Márcia.",
        "Para esclarecer, nossa especialidade no Grupo Tecfag são as soluções para a etapa de *embalagem* dos produtos, após a fabricação.",
        "Equipamentos para o processamento, como a fabricação da massa e a formação das bolachas, nós não comercializamos.",
        "Você também busca uma máquina para embalar as bolachas depois de prontas?",
      ];

      const res = guardIndustrialPortfolioDenial({
        messages: marciaBadReply,
        hasMatchedBlockedFamily: false,
        subflow: "MAQUINAS",
        missingFields: ["production", "document"],
        collectedData: {
          "NOME COMPLETO": { value: "Márcia", status: "filled" },
          EMPRESA: { value: "Crosta Sottile", status: "filled" },
        },
        hasCatalogMatches: true,
      });

      expect(res.intercepted).toBe(true);
      expect(res.reasons.length).toBeGreaterThan(0);
      const joined = res.messages.join(" ");
      expect(joined.toLowerCase()).not.toContain("não comercializamos");
      expect(joined.toLowerCase()).not.toContain("etapa de");
      expect(joined.toLowerCase()).not.toContain("embalar as bolachas depois de prontas");
      expect(joined).toContain("Márcia");
      expect(joined).toContain("produção aproximada");
      expect(res.shouldForceSpecialistReview).toBe(false);
    });

    it("intercepta negativas diretas, invertidas e alegações de 'fora do portfólio / catálogo'", () => {
      const samples = [
        "Infelizmente não trabalhamos com máquinas de fabricação de biscoitos.",
        "Esse tipo de equipamento de processamento nós não vendemos.",
        "Esse modelo não faz parte do nosso portfólio.",
        "O código EB 100 não foi localizado no nosso catálogo.",
        "Atuamos exclusivamente para a etapa de embalagem dos produtos, não para fabricação.",
      ];

      for (const sample of samples) {
        const check = detectUnauthorizedPortfolioDenial(sample);
        expect(check.denied).toBe(true);
      }
    });

    it("PERMITE negativa quando há família explicitamente bloqueada (ex.: Paintball)", () => {
      const blockedReply = [
        "Com transparência, não comercializamos máquinas para fabricação de bolinhas de paintball.",
      ];
      const res = guardIndustrialPortfolioDenial({
        messages: blockedReply,
        hasMatchedBlockedFamily: true,
        subflow: "MAQUINAS",
      });

      expect(res.intercepted).toBe(false);
      expect(res.messages).toEqual(blockedReply);
    });

    it("NÃO gera falso positivo em esclarecimentos legítimos (embalagens/insumos prontos, frete grátis, subfluxos não-comerciais)", () => {
      expect(
        detectUnauthorizedPortfolioDenial(
          "Não comercializamos embalagens prontas nem bobinas personalizadas, nós vendemos as máquinas de embalagem.",
        ).denied,
      ).toBe(false);

      expect(
        detectUnauthorizedPortfolioDenial(
          "Não trabalhamos com sacos plásticos ou frascos vazios, mas temos a seladora ideal para o seu produto.",
        ).denied,
      ).toBe(false);

      expect(
        detectUnauthorizedPortfolioDenial(
          "Não trabalhamos com frete grátis, o frete é calculado pelo consultor.",
        ).denied,
      ).toBe(false);

      const nonCommercial = guardIndustrialPortfolioDenial({
        messages: [
          "Não fazemos manutenção de equipamentos fora da garantia sem avaliação técnica.",
        ],
        hasMatchedBlockedFamily: false,
        subflow: "3_AT",
      });
      expect(nonCommercial.intercepted).toBe(false);
    });

    it("bloqueia encerramento silencioso ('Não obrigado') quando o turno anterior do bot teve negativa/pivô de embalagem", () => {
      const blocked = shouldBlockSilentDeclineAfterPortfolioDenial({
        recentBotMessages: [
          "Para esclarecer, nossa especialidade no Grupo Tecfag são as soluções para a etapa de *embalagem* dos produtos, após a fabricação.",
          "Equipamentos para o processamento, como a fabricação da massa e a formação das bolachas, nós não comercializamos.",
          "Você também busca uma máquina para embalar as bolachas depois de prontas?",
        ],
        clientMessage: "Não obrigado",
      });
      expect(blocked).toBe(true);

      // Respeita desistência legítima sem negativa anterior
      const allowedNormal = shouldBlockSilentDeclineAfterPortfolioDenial({
        recentBotMessages: ["Qual seria a produção aproximada por dia?"],
        clientMessage: "Não obrigado",
      });
      expect(allowedNormal).toBe(false);

      // Respeita desistência explícita ("já comprei") mesmo após qualquer turno
      const allowedBought = shouldBlockSilentDeclineAfterPortfolioDenial({
        recentBotMessages: [
          "Você também busca uma máquina para embalar as bolachas depois de prontas?",
        ],
        clientMessage: "Já comprei no concorrente, obrigado",
      });
      expect(allowedBought).toBe(false);

      // Permite encerramento se a família for bloqueada oficialmente
      const allowedBlockedFamily = shouldBlockSilentDeclineAfterPortfolioDenial({
        recentBotMessages: ["Não comercializamos máquinas para bolinhas de paintball."],
        clientMessage: "Não obrigado",
        hasMatchedBlockedFamily: true,
      });
      expect(allowedBlockedFamily).toBe(false);
    });
  });

  describe("2. Sinônimos, boost de fabricação e hidratação do catálogo com crm_products", () => {
    it("expande sinônimos bidirecionais (bolacha ↔ biscoito ↔ cookie, pingadeira ↔ extrusora)", () => {
      const expanded = expandIndustrialSynonymTerms(["bolacha"]);
      expect(expanded).toContain("biscoito");
      expect(expanded).toContain("biscoitos");
      expect(expanded).toContain("cookie");
      expect(hasManufacturingProcessingIntent("quero fabricar bolacha e dar forma")).toBe(true);
    });

    it("busca 'fabricar e dar forma as bolachas' encontra máquinas de fabricação de biscoito no topo — mesmo com catálogo DB sem descrições", () => {
      // Simula catálogo salvo no DB antes da hidratação (description vazia e aliases vazios, só com "BISCOITO" no nome)
      const bareDbCatalog: CatalogEntry[] = TECFAG_DEFAULT_CATALOG.map((item) =>
        [
          "PAMQGPAU088",
          "PAMQGPAU092",
          "PAMQGPAU093",
          "PAMQGPAU095",
          "PAMQGPAU096",
          "PAMQGPAU122",
          "PAMQGPAU123",
        ].includes(item.code)
          ? { ...item, description: "", aliases: [] }
          : item,
      );

      const result = searchIndustrialCatalogEntries(
        "Quero fabricar bolacha. Fabricar e dar forma as bolachas",
        bareDbCatalog,
        [],
        10,
      );

      expect(result).toContain("EQUIPAMENTOS ENCONTRADOS NO CATÁLOGO OFICIAL");
      expect(result).toContain("PAMQGPAU092");
      expect(result).toContain("PAMQGPAU095");
      expect(result).toContain("PAMQGPAU122");
      // As máquinas de fabricação devem aparecer ANTES das Flow Pack de embalagem
      const idxFabricacao = result.indexOf("PAMQGPAU092");
      const idxFlowPack = result.indexOf("PAMQFPAU032");
      expect(idxFabricacao).toBeGreaterThan(-1);
      if (idxFlowPack !== -1) {
        expect(idxFabricacao).toBeLessThan(idxFlowPack);
      }
    });

    it("catálogo padrão enriquecido traz Flavor Line / Flavor Plus Line / Laminadora com descrições reais", () => {
      const result = searchIndustrialCatalogEntries(
        "Flavor Line bolacha biscoito",
        TECFAG_DEFAULT_CATALOG,
        [],
        10,
      );
      expect(result).toContain("Flavor Line");
      expect(result).toContain("PAMQGPAU092");
      expect(result).toContain("Até 90 kg/h");
    });

    it("NÃO quebra o caso Glaucio (paintball) — segue retornando 0 matches e sem falsos positivos", () => {
      const paintball = searchIndustrialCatalogEntries(
        "Olá! Gostaria de saber mais sobre as soluções da Tecfag Personnalité. Vcs vendem máquina para produção de bolinhas de Paintball?",
        TECFAG_DEFAULT_CATALOG,
        [],
        10,
      );
      expect(paintball).toContain("NENHUMA máquina do catálogo oficial correspondeu");
      expect(paintball).toContain('NUNCA afirme que "não comercializamos"');
      expect(paintball).not.toContain("SOFTECH110");
    });

    it("com trava suppressModelListingUntilQualified ativa, informa explicitamente que trabalhamos com linhas de fabricação/processamento Personnalité", () => {
      const suppressed = searchIndustrialCatalogEntries(
        "Quero fabricar e dar forma as bolachas",
        TECFAG_DEFAULT_CATALOG,
        [],
        10,
        { suppressModelListingUntilQualified: true },
      );
      expect(suppressed).toContain("Trabalhamos SIM com equipamentos industriais");
      expect(suppressed).toContain("fabricação e processamento na divisão Personnalité");
      expect(suppressed).not.toContain("PAMQGPAU092");
    });

    it("enrichCatalogEntriesWithCrmProducts hidrata description e aliases vazios sem sobrescrever customizações nem reativar inativos", () => {
      const baseCatalog: CatalogEntry[] = [
        {
          id: "m-flavor",
          name: "MAQUINA PARA FABRICACAO DE BISCOITO UMA CAMADA",
          code: "PAMQGPAU092",
          sku: "923",
          line: "PERSONNALITE",
          description: "",
          aliases: [],
          active: true,
        },
        {
          id: "m-custom",
          name: "Seladora Customizada",
          code: "PAMQSL001",
          line: "SEMI-INDUSTRIAL",
          description: "Descrição customizada pelo admin com mais de trinta caracteres.",
          aliases: ["Seladora Admin"],
          active: true,
        },
        {
          id: "m-inactive",
          name: "ASSADEIRA DE BISCOITO",
          code: "PAMQGPAU094",
          line: "PERSONNALITE",
          description: "",
          aliases: [],
          active: false,
        },
      ];

      const crmRows = [
        {
          name: "Flavor Line - Extrusora e Dosadora para Fabricação de Biscoito 1 cor",
          sku: "PAMQGPAU092",
          description:
            "A Dosadora de Biscoitos fabrica biscoitos, bolachas e cookies pressionando a massa através de moldes.",
          isActive: true,
        },
        {
          name: "Seladora Diferente CRM",
          sku: "PAMQSL001",
          description: "Texto que NÃO deve sobrescrever a descrição customizada do admin.",
          isActive: true,
        },
        {
          name: "Assadeira CRM",
          sku: "PAMQGPAU094",
          description: "Item inativo não deve ser reativado nem alterado.",
          isActive: true,
        },
      ];

      const enriched = enrichCatalogEntriesWithCrmProducts(baseCatalog, crmRows);
      expect(enriched[0].description).toContain("bolachas e cookies");
      expect(enriched[0].aliases).toContain("Flavor Line");
      expect(enriched[0].aliases).toContain(
        "Flavor Line - Extrusora e Dosadora para Fabricação de Biscoito 1 cor",
      );
      // Preserva descrição customizada
      expect(enriched[1].description).toBe(
        "Descrição customizada pelo admin com mais de trinta caracteres.",
      );
      expect(enriched[1].aliases).toContain("Seladora Admin");
      // Mantém inativo intocado
      expect(enriched[2].active).toBe(false);
      expect(enriched[2].description).toBe("");
    });
  });

  describe("3. Persona, prompt, códigos com espaço e Decisor Industrial", () => {
    it("persona tecfag inclui linhas de fabricação/processamento Personnalité e preserva isolamento total de valem", () => {
      const fagner = getAiPersona("tecfag");
      expect(fagner.name).toBe("Fagner");
      expect(fagner.segment).toContain("fabricação e processamento");
      expect(fagner.segment).toContain("biscoitos/bolachas");

      const valentina = getAiPersona("valem");
      expect(valentina.name).toBe("Valentina");
      expect(valentina.segment).toContain("válvulas aerosol/spray");
      expect(valentina.triagePolicy).toBeUndefined();
    });

    it("hasExplicitMachineModelCode reconhece 'EB 100' e 'Linha Personnalité / EB 100' sem confundir 'sacos 20' ou 'potes 500'", () => {
      expect(hasExplicitMachineModelCode("EB 100")).toBe(true);
      expect(hasExplicitMachineModelCode("Linha Personnalité / EB 100")).toBe(true);
      expect(hasExplicitMachineModelCode("sacos 20")).toBe(false);
      expect(hasExplicitMachineModelCode("potes 500")).toBe(false);
      expect(hasExplicitMachineModelCode("quero 100")).toBe(false);
    });

    it("prompt do Fagner proíbe negar portfólio sem família bloqueada e explicita fabricação Personnalité", () => {
      const prompt = buildTecfagFagnerPrompt({
        aiPersona: getAiPersona("tecfag"),
        knowledgeContext: "🏭 CATÁLOGO OFICIAL — LINHA CONFIRMADA",
        conversationHistoryText: "",
        batchSummary: "Fabricar e dar forma as bolachas",
        currentDataSummary: {
          "NOME COMPLETO": "Márcia",
          EMPRESA: "Crosta Sottile",
          "MÁQUINA / PEÇA / INTERESSE": "Linha Personnalité / EB 100",
        },
        cnpjDirective: "",
        firstMessageRule: "",
        hasPreviousEmoji: false,
        hasPreviousAudio: false,
      });

      expect(prompt).toContain(
        'PROIBIÇÃO ABSOLUTA DE NEGAR PORTFÓLIO OU RESTRINGIR A "SOMENTE EMBALAGEM"',
      );
      expect(prompt).toContain("fabricação e processamento");
      expect(prompt).toContain("EB 100");
    });

    it("Decisor Industrial ranqueia máquinas Personnalité de fabricação de biscoitos para 'fabricar e dar forma as bolachas' e 'extrusora de bolacha'", () => {
      const settings: IndustrialSettings = {
        version: 1,
        catalog: TECFAG_DEFAULT_CATALOG,
        blockedFamilies: [],
        destinations: {},
      };

      const marciaPrep = prepareMachineDecision(settings, 1, {
        interest: "Linha Personnalité / EB 100 / Máquina para fabricar e dar forma a bolachas",
        application: "Bolacha (processamento/fabricação)",
        production: "100 kg/h",
        customerContext:
          "Olá! Gostaria de saber mais sobre a Tecfag Personnalité. EB 100. Quero fabricar e dar forma as bolachas.",
      });
      expect(marciaPrep.decision).toBeNull();
      expect(marciaPrep.candidates.length).toBeGreaterThan(0);
      const topCodes = marciaPrep.candidates.slice(0, 10).map((m) => m.code);
      expect(topCodes).toContain("PAMQGPAU092");
      expect(topCodes).toContain("PAMQGPAU122");
      expect(topCodes).toContain("PAMQGPAU095");

      const extrusoraPrep = prepareMachineDecision(settings, 1, {
        interest: "Extrusora de bolacha",
        application: "Bolachas amanteigadas",
        production: "80 kg/h",
        customerContext: "Preciso de uma extrusora de bolacha",
      });
      expect(extrusoraPrep.candidates.some((m) => m.code === "PAMQGPAU092")).toBe(true);
      expect(extrusoraPrep.candidates.some((m) => m.code === "PAMQGPAU122")).toBe(true);

      const flavorLine = TECFAG_DEFAULT_CATALOG.find((m) => m.code === "PAMQGPAU092")!;
      expect(resolveEffectiveCatalogLine(flavorLine).line).toBe("PERSONNALITE");
    });

    it("integração e isolamento multi-tenant: sdr-engine aplica guarda anti-negativa e hidratação CRM filtra estritamente por tenantId", () => {
      const sdrEngineSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/valentina/sdr-engine.ts"),
        "utf8",
      );
      const knowledgeSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/valentina/knowledge-service.ts"),
        "utf8",
      );
      const decisorRuntimeSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/triage/industrial-decisor-runtime.ts"),
        "utf8",
      );

      expect(sdrEngineSrc).toContain("guardIndustrialPortfolioDenial");
      expect(sdrEngineSrc).toContain("shouldBlockSilentDeclineAfterPortfolioDenial");
      expect(knowledgeSrc).toContain("eq(crmProducts.tenantId, tenantId)");
      expect(decisorRuntimeSrc).toContain("eq(crmProducts.tenantId, tenantId)");
    });
  });
});
