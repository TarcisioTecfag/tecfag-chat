import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  enrichCatalogEntriesWithCrmProducts,
  extractCommercialBrandLead,
  hasExplicitCatalogModelToken,
  isGenericCatalogCategoryPhrase,
} from "../src/lib/triage/industrial-catalog-enrichment";
import { prepareMachineDecision } from "../src/lib/triage/industrial-decisor";
import { TECFAG_DEFAULT_CATALOG } from "../src/lib/triage/tecfag-default-catalog";
import type { IndustrialSettings } from "../src/lib/triage/industrial-settings";
import {
  evaluateIndustrialApprovalGovernance,
  resolveGovernanceQuickReclassifyAction,
} from "../src/lib/triage/industrial-approval-governance";

const vtexSeed = JSON.parse(
  fs.readFileSync(
    path.resolve(process.cwd(), "scripts/data/tecfag-vtex-products-seed.json"),
    "utf8",
  ),
);
const vtexProducts: Array<{
  name: string;
  sku?: string | null;
  description?: string | null;
  category?: string | null;
  isActive?: boolean | null;
}> = Array.isArray(vtexSeed) ? vtexSeed : vtexSeed.products || [];

describe("Ponto 1 — Blindagem contra sequestro exact_catalog por aliases genéricos (caso Silvério Silva / FL2000B)", () => {
  it("extractCommercialBrandLead rejeita categorias genéricas compostas e preserva marcas comerciais legítimas", () => {
    // Categorias genéricas compostas que NÃO podem virar alias
    expect(extractCommercialBrandLead("Seladora de Indução - FL2000B")).toBeNull();
    expect(extractCommercialBrandLead("Túnel de Encolhimento - BS-20")).toBeNull();
    expect(extractCommercialBrandLead("Rotuladora Semiautomática - MT50")).toBeNull();
    expect(extractCommercialBrandLead("Arqueadora Semiautomática - SM10H")).toBeNull();
    expect(extractCommercialBrandLead("Misturador Ribbon Blender - YDLH 500")).toBeNull();
    expect(extractCommercialBrandLead("Empacotadora Horizontal Flow Pack - DXDZ350D")).toBeNull();
    expect(extractCommercialBrandLead("Seladora de Pedal 50cm - FRP500")).toBeNull();
    expect(
      extractCommercialBrandLead("Formadora e Seladora de Caixas de Papelão - AS923B"),
    ).toBeNull();
    expect(extractCommercialBrandLead("Checkweigher com Detector de Metais - MMD5")).toBeNull();

    // Marcas/linhas comerciais legítimas que DEVEM continuar sendo extraídas
    expect(
      extractCommercialBrandLead(
        "Flavor Line - Extrusora e Dosadora para Fabricação de Biscoito 1 cor",
      ),
    ).toBe("Flavor Line");
    expect(
      extractCommercialBrandLead(
        "Flavor Plus Line - Máquina para Fabricação de Biscoitos 2 Sabores",
      ),
    ).toBe("Flavor Plus Line");
    expect(
      extractCommercialBrandLead(
        "Performance PH29 – Prensa Rotativa para Comprimidos e Efervescentes",
      ),
    ).toBe("Performance PH29");
    expect(extractCommercialBrandLead("Biocup - Formadora de Copos Automática")).toBe("Biocup");
  });

  it("hasExplicitCatalogModelToken distingue códigos de modelo de medidas físicas", () => {
    expect(hasExplicitCatalogModelToken("FL2000B")).toBe(true);
    expect(hasExplicitCatalogModelToken("Seladora de Indução - FL2000B")).toBe(true);
    expect(hasExplicitCatalogModelToken("DGYF-500A")).toBe(true);
    expect(hasExplicitCatalogModelToken("TC-20")).toBe(true);
    expect(hasExplicitCatalogModelToken("TDM100P")).toBe(true);

    expect(hasExplicitCatalogModelToken("Seladora de Indução")).toBe(false);
    expect(hasExplicitCatalogModelToken("Seladora de Pedal 50cm")).toBe(false);
    expect(hasExplicitCatalogModelToken("Envasadora 500ml 220V")).toBe(false);
    expect(isGenericCatalogCategoryPhrase("Seladora de Indução")).toBe(true);
    expect(isGenericCatalogCategoryPhrase("Flavor Line")).toBe(false);
  });

  it("Replay exato do caso Silvério Silva (seladora de indução, 10-60 mm, 200 frascos/dia): NÃO crava # FL2000B via exact_catalog e envia DGYF-500A + demais candidatas ao Decisor IA", () => {
    const enrichedCatalog = enrichCatalogEntriesWithCrmProducts(
      TECFAG_DEFAULT_CATALOG,
      vtexProducts,
      TECFAG_DEFAULT_CATALOG,
    );

    const fl2000b = enrichedCatalog.find((m) => m.id === "catalog-463");
    expect(fl2000b).toBeDefined();
    expect(fl2000b?.aliases || []).not.toContain("Seladora de Indução");
    expect(fl2000b?.aliases || []).toContain("Seladora de Indução - FL2000B");

    const settings: IndustrialSettings = {
      version: 1,
      catalog: enrichedCatalog,
      blockedFamilies: [],
      destinations: {},
    };

    const prepared = prepareMachineDecision(settings, 3, {
      interest: "Seladora de indução",
      application: "Cosmético em frascos com diâmetro de bocal de 10 a 60 mm",
      production: "200 frascos/dia",
      customerContext:
        "Olá! Gostaria de saber mais sobre as soluções da Tecfag. Qual o valor da seladora de indução 10 mm a 60 mm Cosmético 200 Dia",
    });

    // NÃO pode curto-circuitar como exact_catalog para FL2000B (Personnalité)
    expect(prepared.decision).toBeNull();
    expect(prepared.candidates.length).toBeGreaterThan(1);
    // DGYF-500A (SEMI-INDUSTRIAL) está presente nas candidatas para o Decisor IA avaliar
    expect(
      prepared.candidates.some((m) => m.id === "catalog-119" && m.line === "SEMI-INDUSTRIAL"),
    ).toBe(true);
  });

  it("Quando o cliente pede explicitamente 'FL2000B' pelo modelo, o exact_catalog continua funcionando normalmente", () => {
    const enrichedCatalog = enrichCatalogEntriesWithCrmProducts(
      TECFAG_DEFAULT_CATALOG,
      vtexProducts,
      TECFAG_DEFAULT_CATALOG,
    );
    const settings: IndustrialSettings = {
      version: 1,
      catalog: enrichedCatalog,
      blockedFamilies: [],
      destinations: {},
    };

    const prepared = prepareMachineDecision(settings, 3, {
      interest: "Seladora de indução FL2000B",
      application: "Cosméticos em frascos 50mm",
      production: "5000 frascos/dia",
      customerContext: "Quero orçamento da seladora de indução FL2000B",
    });

    expect(prepared.decision?.status).toBe("confirmed");
    expect(prepared.decision?.method).toBe("exact_catalog");
    expect(prepared.decision?.machineId).toBe("catalog-463");
    expect(prepared.decision?.line).toBe("PERSONNALITE");
  });

  it("Camada defensiva no prepareMachineDecision ignora alias genérico mesmo se já persistido no catálogo do banco", () => {
    const settingsWithLegacyPersistedAlias: IndustrialSettings = {
      version: 1,
      catalog: [
        {
          id: "catalog-463",
          name: "# FL2000B",
          sku: "464",
          code: "PAMQSLSA069",
          line: "PERSONNALITE",
          production: "Até 2-12 m/min",
          description: "Seladora automática contínua de indução.",
          aliases: ["Seladora de Indução", "Seladora de Indução - FL2000B"],
          active: true,
        },
        {
          id: "catalog-119",
          name: "Seladora de Indução Magnética Manual - DGYF-500A",
          sku: "470",
          code: "PAMQSLSA006",
          line: "SEMI-INDUSTRIAL",
          production: "12-30 pcs/min",
          description: "Seladora manual por indução para 10 a 70 mm.",
          aliases: [],
          active: true,
        },
      ],
      blockedFamilies: [],
      destinations: {},
    };

    const prepared = prepareMachineDecision(settingsWithLegacyPersistedAlias, 3, {
      interest: "Seladora de indução",
      application: "Cosmético 10 a 60 mm",
      production: "200 frascos/dia",
      customerContext: "Qual o valor da seladora de indução",
    });

    expect(prepared.decision).toBeNull();
    expect(prepared.candidates.map((c) => c.id)).toContain("catalog-119");
    expect(prepared.candidates.map((c) => c.id)).toContain("catalog-463");
  });
});

describe("Ponto 2 — Atalho de reclassificação rápida no alerta R1 (mantendo R1/R2 100% intactas)", () => {
  const SECTORS = [
    { id: "sec-maquinas", name: "Máquinas", operatorIds: ["op-denise"] },
    { id: "sec-personnalite", name: "Personnalité", operatorIds: ["op-jhordan"] },
  ];
  const DESTINATIONS = {
    MAQUINAS: { key: "MAQUINAS", sectorId: "sec-maquinas" },
    PERSONNALITE: { key: "PERSONNALITE", sectorId: "sec-personnalite" },
  };
  const OP_DENISE = {
    id: "op-denise",
    name: "Denise Gomes",
    area: "maquinas",
    funnels: ["Máquinas"],
  };
  const OP_JHORDAN = {
    id: "op-jhordan",
    name: "Jhordan Rueda",
    area: "personalite",
    funnels: ["Personnalité"],
  };

  it("Caso Silvério/Isabella (Máquinas + Denise com linha ainda em Personnalité): sugere atalho Reclassificar para 'Semi' + 'Ambos'", () => {
    const gov = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-personnalite",
      suggestedSectorName: "Personnalité",
      suggestedTargetFunnel: "Personnalité",
      suggestedDestinationKey: "PERSONNALITE",
      suggestedOperatorId: "op-jhordan",
      suggestedSemiPersonnalite: "Personnalité",
      approvedSectorId: "sec-maquinas",
      approvedSectorName: "Máquinas",
      approvedTargetFunnel: "Máquinas",
      approvedOperator: OP_DENISE,
      approvedSemiPersonnalite: "Personnalité",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(gov.blocked).toBe(true);
    expect(gov.blockCode).toBe("LINE_DESTINATION_BLOCKED");

    const quick = resolveGovernanceQuickReclassifyAction(gov);
    expect(quick).toEqual({
      targetLine: "Semi",
      label: 'Reclassificar para "Semi"',
      allowAmbos: true,
    });

    // Após clicar no atalho (SEMI - PERSONNALITÉ → "Semi"), R1 destrava e R2 exige justificativa
    const afterClick = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-personnalite",
      suggestedSectorName: "Personnalité",
      suggestedTargetFunnel: "Personnalité",
      suggestedDestinationKey: "PERSONNALITE",
      suggestedOperatorId: "op-jhordan",
      suggestedSemiPersonnalite: "Personnalité",
      approvedSectorId: "sec-maquinas",
      approvedSectorName: "Máquinas",
      approvedTargetFunnel: "Máquinas",
      approvedOperator: OP_DENISE,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });
    expect(afterClick.blocked).toBe(false);
    expect(afterClick.requiresDivergenceJustification).toBe(true);
    expect(resolveGovernanceQuickReclassifyAction(afterClick)).toBeNull();
  });

  it("Sentido inverso (Personnalité + Jhordan com linha ainda em Semi): sugere atalho Reclassificar para 'Personnalité' + 'Ambos'", () => {
    const gov = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-maquinas",
      suggestedSectorName: "Máquinas",
      suggestedTargetFunnel: "Máquinas",
      suggestedDestinationKey: "MAQUINAS",
      suggestedOperatorId: "op-denise",
      suggestedSemiPersonnalite: "Semi",
      approvedSectorId: "sec-personnalite",
      approvedSectorName: "Personnalité",
      approvedTargetFunnel: "Personnalité",
      approvedOperator: OP_JHORDAN,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(gov.blocked).toBe(true);
    expect(gov.blockCode).toBe("LINE_DESTINATION_BLOCKED");
    expect(resolveGovernanceQuickReclassifyAction(gov)).toEqual({
      targetLine: "Personnalité",
      label: 'Reclassificar para "Personnalité"',
      allowAmbos: true,
    });
  });

  it("NÃO oferece atalho quando o bloqueio é R4b (INCOMPATIBLE_SECTOR_OPERATOR)", () => {
    const gov = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-maquinas",
      suggestedSectorName: "Máquinas",
      suggestedTargetFunnel: "Máquinas",
      suggestedDestinationKey: "MAQUINAS",
      suggestedOperatorId: "op-denise",
      suggestedSemiPersonnalite: "Semi",
      approvedSectorId: "sec-maquinas",
      approvedSectorName: "Máquinas",
      approvedTargetFunnel: "Máquinas",
      approvedOperator: OP_JHORDAN,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(gov.blocked).toBe(true);
    expect(gov.blockCode).toBe("INCOMPATIBLE_SECTOR_OPERATOR");
    expect(resolveGovernanceQuickReclassifyAction(gov)).toBeNull();
  });

  it("IndustrialApprovalPanel usa Design System (SystemTooltip, zero title nativo) e protege troca manual de setor contra snap-back legado", () => {
    const panelSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/valentina/IndustrialApprovalPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).toContain("resolveGovernanceQuickReclassifyAction");
    expect(panelSrc).toContain("handleQuickReclassifyLine");
    expect(panelSrc).toContain("userEditedSectorRef");
    expect(panelSrc).toContain("divergenceBoxRef");
    expect(panelSrc).not.toMatch(/\btitle\s*=/);
  });
});
