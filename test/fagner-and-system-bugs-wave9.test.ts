import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getAiPersona } from "../src/lib/ai-persona";
import {
  resolveCommercialLinePromotionForApproval,
  resolveSkippedRodizioOperatorId,
} from "../src/lib/triage/industrial-approval-store";
import {
  evaluateIndustrialClientMessages,
  repairOrphanAnaphoricConnectorsInMessages,
  stripLeadingOrphanAnaphoricConnector,
} from "../src/lib/triage/industrial-handoff";
import {
  extractThirdPartyContactReferral,
  isBillingOrCompanyRegistrationBlock,
  isEcommerceCheckoutIssue,
  isVagueIndustrialProductionValue,
  resolveIndustrialRoute,
} from "../src/lib/triage/industrial-policy";
import {
  buildTecfagFagnerPrompt,
  evaluateIndustrialMachineSuggestionGate,
} from "../src/lib/valentina/sdr-tecfag-prompt";

describe("Wave 9 — 7 Fixes Técnicos da Auditoria 03/12 18h – 04/12 10h52", () => {
  test("W9.1 (Renan Phillipe / BK ENGENHARIA): bloco de 'Dados para emissão' não dispara falso-positivo de third_party_contact_referral e captura de telefone preserva parêntese do DDD", () => {
    const renanMsg = [
      "Dados para emissão:",
      "Razão Social: BK ENGENHARIA E METROLOGIA LTDA",
      "Nome Fantasia: BUCAR ENGENHARIA",
      "CNPJ: 14.349.591/0001-11",
      "Insc. Estadual: 08.054.866/001-67",
      "End.: SCIA Quadra 14 Conjunto 1, Lote 16, Guará, Brasília – DF CEP: 71250-105",
      "Telefone: (61) 4102-2822 / 0800 887-1633",
      "Site: http://www.bucarengenharia.com.br",
      "Email: engenharia@bucarengenharia.com.br",
    ].join("\n");

    expect(isBillingOrCompanyRegistrationBlock(renanMsg)).toBe(true);
    expect(extractThirdPartyContactReferral(renanMsg)).toBeNull();

    // Se o cliente de fato pedir para falar com terceiro (mesmo com parêntese no DDD), continua detectando COM o '(' preservado!
    const realReferral = extractThirdPartyContactReferral(
      "Pode falar direto com o comprador Marcos no (61) 4102-2822",
    );
    expect(realReferral).not.toBeNull();
    expect(realReferral?.source).toBe("text_referral");
    expect(realReferral?.contactName).toBe("Marcos");
    expect(realReferral?.phone).toBe("(61) 4102-2822");

    // vCard nativo continua 100% preservado
    const vcard = extractThirdPartyContactReferral("👤 Thiago — +55 (19) 97403-6492");
    expect(vcard).not.toBeNull();
    expect(vcard?.source).toBe("vcard");
    expect(vcard?.phone).toBe("+55 (19) 97403-6492");
  });

  test("W9.2 (Tamires / Esmael / Jonathan / Dayan): volume numérico sem unidade temporal não libera sugestão prematura, prompt proíbe chute de modelo e decisor calibra rosqueadora 800/h e esteiras", () => {
    // Tamires disse "2.000 KG" sem dia/mês -> gate não deve considerar produtividade completa pelo batch isolado
    const gateWithoutUnit = evaluateIndustrialMachineSuggestionGate({
      currentDataSummary: {
        "NOME COMPLETO": "Tamires Romano",
        "CNPJ OU CPF": "12.799.986/0001-90",
        "RAMO / O QUE EMBALA": "Grãos e farináceos",
      },
      batchSummary: "Minha produção gira em torno de 2.000 KG",
    });
    expect(gateWithoutUnit.hasVolume).toBe(false);
    expect(gateWithoutUnit.isFullCollectionComplete).toBe(false);

    // Com unidade temporal clara ("2.000 kg por mês"), libera normalmente
    const gateWithUnit = evaluateIndustrialMachineSuggestionGate({
      currentDataSummary: {
        "NOME COMPLETO": "Tamires Romano",
        "CNPJ OU CPF": "12.799.986/0001-90",
        "RAMO / O QUE EMBALA": "Grãos e farináceos",
      },
      batchSummary: "Minha produção gira em torno de 2.000 kg por mês",
    });
    expect(gateWithUnit.hasVolume).toBe(true);
    expect(gateWithUnit.isFullCollectionComplete).toBe(true);
    expect(gateWithUnit.directive).toContain("NÃO é obrigatório citar um modelo específico");

    const prompt = buildTecfagFagnerPrompt({
      aiPersona: getAiPersona("tecfag"),
      knowledgeContext: "",
      conversationHistoryText: "",
      batchSummary: "Olá",
      currentDataSummary: {},
      cnpjDirective: "",
      firstMessageRule: "",
      hasPreviousEmoji: false,
    });
    expect(prompt).toContain("REGRA DE UNIDADE TEMPORAL OBRIGATÓRIA EM QUANTIDADES NUMÉRICAS");
    expect(prompt).toContain("NUNCA CHUTE MODELO NO FECHAMENTO");
    expect(prompt).toContain("salgados congelados");

    const decisorRuntimeSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/triage/industrial-decisor-runtime.ts"),
      "utf8",
    );
    expect(decisorRuntimeSrc).toContain(
      "esteira transportadora simples de lona ou roletes motorizados avulsos",
    );
    expect(decisorRuntimeSrc).toContain("válvula spray / body splash");
  });

  test("W9.3 (Jorge Campos / Fabio Vieira): site-whatsapp-handoff calcula resolveHitlCwrClassification e aciona promoção comercial W7.2", () => {
    const siteHandoffSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/livechat/site-whatsapp-handoff.ts"),
      "utf8",
    );
    expect(siteHandoffSrc).toContain("resolveHitlCwrClassification");
    expect(siteHandoffSrc).toContain("hitlClassification,");
    expect(siteHandoffSrc).toContain("suggestedSemiPersonnalite: hitlClassification.line");
    expect(siteHandoffSrc).toContain("cwrClassificationSuggestion:");

    // Simula Jorge Campos (Site -> WA) com unconfirmed_model_match mas hitlClassification inferido via catálogo/rota
    const jorgePromo = resolveCommercialLinePromotionForApproval({
      isCommercial: true,
      validCatalogDecision: false,
      route: {
        subflow: "MAQUINAS",
        funnelStage: "maquinas",
        targetFunnel: "Análise e revisão humana",
        funnel: "Análise e revisão humana",
        needsReview: true,
        reason: "classification_pending",
      },
      readinessMissingCount: 0,
      machineDecision: {
        status: "review",
        machineId: null,
        line: null,
        confidence: 0,
        method: "vertex_catalog",
        reason: "unconfirmed_model_match",
        catalogRevision: 3,
      },
      hitlClassification: { line: "Semi", method: "catalog_match" },
    });
    expect(jorgePromo.promotedLine).toBe("SEMI-INDUSTRIAL");
    expect(jorgePromo.effectiveRoute.targetFunnel).toBe("Máquinas");
    expect(jorgePromo.effectiveRoute.needsReview).toBe(false);
    expect(jorgePromo.modelSelectionPending).toBe(true);
  });

  test("W9.4 (Alessandra Moraes): remove conectivo órfão 'Para isso,' sem referente no balão anterior e roteia erro de checkout/cartão no site para POS_VENDA", () => {
    // 1. Reparo de conectivo órfão no balão 2 quando balão 1 é apenas empatia
    expect(
      stripLeadingOrphanAnaphoricConnector(
        "Para isso, pode me informar seu nome completo, por favor?",
      ),
    ).toBe("Pode me informar seu nome completo, por favor?");
    const alessandraMessages = [
      "Entendi. Lamento por esse imprevisto no final da sua compra.",
      "Para isso, pode me informar seu nome completo, por favor?",
    ];
    expect(repairOrphanAnaphoricConnectorsInMessages(alessandraMessages)).toEqual([
      "Entendi. Lamento por esse imprevisto no final da sua compra.",
      "Pode me informar seu nome completo, por favor?",
    ]);

    // Quando o balão anterior declara ação/objetivo ("Vou verificar..."), preserva "Para isso," intacto!
    const validPurposeMessages = [
      "Entendi. Vou verificar o status da sua compra para você.",
      "Para isso, pode me informar seu nome completo, por favor?",
    ];
    expect(repairOrphanAnaphoricConnectorsInMessages(validPurposeMessages)).toEqual(
      validPurposeMessages,
    );

    const evaluated = evaluateIndustrialClientMessages({
      result: { status: "collecting", operator: null, deal: null },
      route: {
        subflow: "POS_VENDA",
        funnelStage: "pos_venda",
        targetFunnel: "Pós-Venda",
        funnel: "Pós-Venda",
        needsReview: false,
        reason: "declared_route",
      },
      data: {
        "MÁQUINA / PEÇA / INTERESSE": { value: "Erro no checkout do site", status: "filled" },
      },
      messages: alessandraMessages,
    });
    expect(evaluated.needsGeminiRewrite).toBe(false);
    expect(evaluated.messages).toEqual([
      "Entendi. Lamento por esse imprevisto no final da sua compra.",
      "Pode me informar seu nome completo, por favor?",
    ]);

    // 2. Roteamento de erro no checkout do site -> POS_VENDA (não 2C_OUTROS Financeiro)
    const checkoutText =
      "Acabei de fazer uma compra e depois de concluída o site voltou a parte dos dados do cartão";
    expect(isEcommerceCheckoutIssue(checkoutText)).toBe(true);
    const route = resolveIndustrialRoute({
      text: checkoutText,
      aiSubflow: "2C_OUTROS",
      collectedData: {},
    });
    expect(route.subflow).toBe("POS_VENDA");
    expect(route.targetFunnel).toBe("Pós-Venda");

    // Estorno real após devolução continua em 2C_OUTROS (Financeiro)
    expect(isEcommerceCheckoutIssue("Já devolvi a máquina e quero estorno no cartão")).toBe(false);
    const refundRoute = resolveIndustrialRoute({
      text: "Já devolvi a máquina e quero estorno no cartão",
      aiSubflow: "2C_OUTROS",
      collectedData: {},
    });
    expect(refundRoute.subflow).toBe("2C_OUTROS");
    expect(refundRoute.targetFunnel).toBe("Financeiro");
  });

  test("W9.5 (Mary Coutinho / João Carlos): aceita volume qualitativo pequeno sem travar e orienta restrição de dosadoras para salgados congelados", () => {
    expect(
      isVagueIndustrialProductionValue(
        "Produção pequena — quantidade não é tão grande diariamente",
      ),
    ).toBe(false);
    expect(isVagueIndustrialProductionValue("Produção pequena")).toBe(false);
    expect(isVagueIndustrialProductionValue("Baixo volume diário")).toBe(false);
    // Palavras isoladas realmente vagas continuam bloqueadas
    expect(isVagueIndustrialProductionValue("muito")).toBe(true);
    expect(isVagueIndustrialProductionValue("bastante")).toBe(true);

    const maryGate = evaluateIndustrialMachineSuggestionGate({
      currentDataSummary: {
        "NOME COMPLETO": "MARY COUTINHO",
        "CNPJ OU CPF": "169 523 888 10",
        "RAMO / O QUE EMBALA": "Roupas para locação (ternos, camisas)",
      },
      batchSummary:
        "Preciso de uma seladora pequena pois a quantidade não é tão grande diariamente",
    });
    expect(maryGate.hasVolume).toBe(true);
    expect(maryGate.isFullCollectionComplete).toBe(true);
  });

  test("W9.6 (Rodízio Personnalité / Jhordan Rueda): registra recentSkippedAt tanto em override no mesmo funil quanto em puxada comercial para Sdr", () => {
    // Mesmo funil com troca de operador (Denise -> Evelyn em Máquinas)
    expect(
      resolveSkippedRodizioOperatorId({
        suggestedOperatorId: "op-denise",
        approvedOperatorId: "op-evelyn",
        suggestedFunnel: "Máquinas",
        approvedFunnel: "Máquinas",
      }),
    ).toBe("op-denise");

    // Lead Personnalité sugerido a Jhordan e puxado para Sdr (Isabella) -> gira pré-sugestão!
    expect(
      resolveSkippedRodizioOperatorId({
        suggestedOperatorId: "op-jhordan",
        approvedOperatorId: "op-isabella",
        suggestedFunnel: "Personnalité",
        approvedFunnel: "Sdr",
      }),
    ).toBe("op-jhordan");

    // Lead Máquinas sugerido a Evelyn e puxado para Sdr -> gira pré-sugestão!
    expect(
      resolveSkippedRodizioOperatorId({
        suggestedOperatorId: "op-evelyn",
        approvedOperatorId: "op-isabella",
        suggestedFunnel: "Máquinas",
        approvedFunnel: "Sdr",
      }),
    ).toBe("op-evelyn");

    // Mudança de funil operacional não-SDR (ex.: Máquinas -> Peças) NÃO penaliza vendedor sugerido
    expect(
      resolveSkippedRodizioOperatorId({
        suggestedOperatorId: "op-denise",
        approvedOperatorId: "op-keicy",
        suggestedFunnel: "Máquinas",
        approvedFunnel: "Peças",
      }),
    ).toBeNull();

    // Mesmo operador aprovado -> null
    expect(
      resolveSkippedRodizioOperatorId({
        suggestedOperatorId: "op-jhordan",
        approvedOperatorId: "op-jhordan",
        suggestedFunnel: "Personnalité",
        approvedFunnel: "Personnalité",
      }),
    ).toBeNull();
  });

  test("W9.7 (Railway logs): Deal Conversations API loga 404 NOT_FOUND como warn compacto sem stacktrace console.error", () => {
    const convApiSrc = fs.readFileSync(
      path.join(process.cwd(), "src/routes/api/crm/deals/$dealId/conversations.ts"),
      "utf8",
    );
    expect(convApiSrc).toContain('err?.statusCode === 404 || err?.code === "NOT_FOUND"');
    expect(convApiSrc).toContain("[Deal Conversations API] Recurso não encontrado no POST:");
  });
});
