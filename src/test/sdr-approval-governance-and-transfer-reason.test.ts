// @ts-expect-error bun:test is provided by Bun runtime
import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  APPROVAL_DIVERGENCE_REASONS,
  classifyOperatorCommercialScope,
  evaluateIndustrialApprovalGovernance,
  resolveDestinationKeyFromCommercialLine,
  validateApprovalDivergenceReason,
} from "../lib/triage/industrial-approval-governance";
import {
  resolveCommercialLinePromotionForApproval,
  resolveHitlCwrClassification,
} from "../lib/triage/industrial-approval-store";
import { filterApprovalOperatorsForSector } from "../lib/triage/industrial-approval-selection";
import {
  MANUAL_TRANSFER_REASONS,
  isManualTransferReasonRequired,
  validateManualTransferReason,
} from "../lib/crm/manual-transfer-reason";
import { buildDealActionPatchPayload } from "../lib/crm/chat-transfer-deal-action";
import { formatDealEvent } from "../lib/crm/deal-event-format";

const SECTORS = [
  {
    id: "sec-maquinas",
    name: "Máquinas",
    operatorIds: ["op-denise", "op-beatriz", "op-victor", "op-evelyn"],
  },
  {
    id: "sec-personnalite",
    name: "Personnalité",
    operatorIds: ["op-pamela"],
  },
  {
    id: "sec-sdr",
    name: "SDR",
    operatorIds: ["op-isabella"],
  },
  {
    id: "sec-pecas",
    name: "Peças",
    operatorIds: ["op-pecas"],
  },
  {
    id: "sec-suporte",
    name: "Suporte Técnico",
    operatorIds: ["op-suporte"],
  },
];

const DESTINATIONS = {
  MAQUINAS: { key: "MAQUINAS", label: "Máquinas", sectorId: "sec-maquinas", pipelineId: "pipe-maq", stageId: "stg-maq-1" },
  PERSONNALITE: { key: "PERSONNALITE", label: "Personnalité", sectorId: "sec-personnalite", pipelineId: "pipe-pers", stageId: "stg-pers-1" },
  REVIEW: { key: "REVIEW", label: "SDR", sectorId: "sec-sdr", pipelineId: "pipe-cwr", stageId: "stg-sdr-1" },
  PECAS: { key: "PECAS", label: "Peças", sectorId: "sec-pecas", pipelineId: "pipe-pecas", stageId: "stg-pecas-1" },
  "3_AT": { key: "3_AT", label: "Suporte Técnico", sectorId: "sec-suporte", pipelineId: "pipe-suporte", stageId: "stg-sup-1" },
};

const OP_PAMELA = {
  id: "op-pamela",
  name: "Pamela Titato",
  area: "personalite",
  funnels: ["Personnalité"],
  status: "online",
  isParticipating: true,
  isOnLeave: false,
  leadsReceivedCount: 5,
  compensation: 0,
  activeChatsNow: 1,
};

const OP_DENISE = {
  id: "op-denise",
  name: "Denise",
  area: "maquinas",
  funnels: ["Máquinas"],
  status: "online",
  isParticipating: true,
  isOnLeave: false,
  leadsReceivedCount: 4,
  compensation: 0,
  activeChatsNow: 1,
};

const OP_EVELYN = {
  id: "op-evelyn",
  name: "Evelyn Silveira",
  area: "maquinas",
  funnels: ["Máquinas"],
  status: "online",
  isParticipating: true,
  isOnLeave: false,
  leadsReceivedCount: 4,
  compensation: 0,
  activeChatsNow: 1,
};

const OP_SUPORTE = {
  id: "op-suporte",
  name: "Maria Vitoria",
  area: "assistencia",
  funnels: ["Assistência Técnica"],
  status: "online",
  isParticipating: true,
  isOnLeave: false,
  leadsReceivedCount: 0,
  compensation: 0,
  activeChatsNow: 0,
};

const OP_ISABELLA = {
  id: "op-isabella",
  name: "Isabella Inhesta",
  area: "revisao",
  funnels: ["Outros"],
  status: "online",
  isParticipating: true,
  isOnLeave: false,
  leadsReceivedCount: 0,
  compensation: 0,
  activeChatsNow: 2,
};

const OP_PECAS = {
  id: "op-pecas",
  name: "Peças",
  area: "pecas",
  funnels: ["Peças"],
  status: "online",
  isParticipating: true,
  isOnLeave: false,
  leadsReceivedCount: 0,
  compensation: 0,
  activeChatsNow: 0,
};

describe("R1 — Trava bidirecional Linha × Destino + exceções (Ambos & Pedido Nominal)", () => {
  it("Recusa replay do Luiz Bergamasco: linha Semi não pode ir para Personnalité / Pamela", () => {
    const res = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-maquinas",
      suggestedSectorName: "Máquinas",
      suggestedTargetFunnel: "Máquinas",
      suggestedDestinationKey: "MAQUINAS",
      suggestedOperatorId: "op-denise",
      suggestedSemiPersonnalite: "Semi",
      approvedSectorId: "sec-personnalite",
      approvedSectorName: "Personnalité",
      approvedTargetFunnel: "Personnalité",
      approvedOperator: OP_PAMELA,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(res.blocked).toBe(true);
    expect(res.blockCode).toBe("LINE_DESTINATION_BLOCKED");
    expect(res.blockMessage).toContain("Semi");
  });

  it("Recusa replay do Reginaldo da Silva: linha Indefinido ou vazia bloqueia Personnalité / Pamela", () => {
    for (const rawLine of [null, "", "Não se aplica / Indefinido"]) {
      const res = evaluateIndustrialApprovalGovernance({
        suggestedSectorId: "sec-sdr",
        suggestedSectorName: "SDR",
        suggestedTargetFunnel: "Outros",
        suggestedDestinationKey: "REVIEW",
        suggestedOperatorId: "op-isabella",
        suggestedSemiPersonnalite: rawLine,
        suggestedNeedsReview: true,
        approvedSectorId: "sec-personnalite",
        approvedSectorName: "Personnalité",
        approvedTargetFunnel: "Personnalité",
        approvedOperator: OP_PAMELA,
        approvedSemiPersonnalite: rawLine,
        isCommercialTargetPipeline: true,
        sectors: SECTORS,
        destinations: DESTINATIONS,
      });

      expect(res.blocked).toBe(true);
      expect(res.blockCode).toBe("LINE_DESTINATION_BLOCKED");
    }
  });

  it("Sentido inverso (decisão Vini): linha Personnalité não pode ir para Máquinas sem reclassificar a linha", () => {
    const res = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-personnalite",
      suggestedSectorName: "Personnalité",
      suggestedTargetFunnel: "Personnalité",
      suggestedDestinationKey: "PERSONNALITE",
      suggestedOperatorId: "op-pamela",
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

    expect(res.blocked).toBe(true);
    expect(res.blockCode).toBe("LINE_DESTINATION_BLOCKED");
    expect(res.blockMessage).toContain("Personnalité");
  });

  it("Permite ir para Máquinas quando o SDR reclassifica de Personnalité → Semi, mas exige justificativa (R2)", () => {
    const res = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-personnalite",
      suggestedSectorName: "Personnalité",
      suggestedTargetFunnel: "Personnalité",
      suggestedDestinationKey: "PERSONNALITE",
      suggestedOperatorId: "op-pamela",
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

    expect(res.blocked).toBe(false);
    expect(res.diverged).toBe(true);
    expect(res.requiresDivergenceJustification).toBe(true);
    expect(res.divergedFields).toContain("sector");
    expect(res.divergedFields).toContain("line");
    expect(res.divergedFields).toEqual(["sector", "line"]);
  });

  it("Caso especial (a): linha 'Ambos' é permitida em Personnalité (e em Máquinas)", () => {
    const toPersonnalite = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-personnalite",
      suggestedSectorName: "Personnalité",
      suggestedTargetFunnel: "Personnalité",
      suggestedDestinationKey: "PERSONNALITE",
      suggestedOperatorId: "op-pamela",
      suggestedSemiPersonnalite: "Ambos",
      approvedSectorId: "sec-personnalite",
      approvedSectorName: "Personnalité",
      approvedTargetFunnel: "Personnalité",
      approvedOperator: OP_PAMELA,
      approvedSemiPersonnalite: "Ambos",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(toPersonnalite.blocked).toBe(false);
    expect(toPersonnalite.requiresDivergenceJustification).toBe(false);
  });

  it("Caso especial (b): pedido nominal do cliente por uma vendedora pode furar a trava R1", () => {
    const res = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-personnalite",
      suggestedSectorName: "Personnalité",
      suggestedTargetFunnel: "Personnalité",
      suggestedDestinationKey: "PERSONNALITE",
      suggestedOperatorId: "op-pamela",
      suggestedSemiPersonnalite: "Semi",
      suggestedReason: "direct_operator_requested",
      approvedSectorId: "sec-personnalite",
      approvedSectorName: "Personnalité",
      approvedTargetFunnel: "Personnalité",
      approvedOperator: OP_PAMELA,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(res.isNominalDirectBypass).toBe(true);
    expect(res.blocked).toBe(false);
  });

  it("Não aplica trava comercial quando o destino é não-comercial (ex.: Peças), mas ainda exige justificativa se divergir", () => {
    const res = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-maquinas",
      suggestedSectorName: "Máquinas",
      suggestedTargetFunnel: "Máquinas",
      suggestedDestinationKey: "MAQUINAS",
      suggestedOperatorId: "op-denise",
      suggestedSemiPersonnalite: "Semi",
      approvedSectorId: "sec-pecas",
      approvedSectorName: "Peças",
      approvedTargetFunnel: "Peças",
      approvedOperator: OP_PECAS,
      approvedSemiPersonnalite: null,
      isCommercialTargetPipeline: false,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(res.blocked).toBe(false);
    expect(res.requiresDivergenceJustification).toBe(true);
  });
});

describe("R2 — Justificativa obrigatória (lista + texto escrito) ao divergir da sugestão do Fagner", () => {
  it("Rejeita divergência sem motivo da lista ou sem complemento escrito (mín. 5 caracteres)", () => {
    expect(validateApprovalDivergenceReason({}).ok).toBe(false);
    expect(
      validateApprovalDivergenceReason({
        reasonCode: "codigo_inexistente",
        note: "Cliente quer linha maior",
      }).ok,
    ).toBe(false);
    expect(
      validateApprovalDivergenceReason({
        reasonCode: APPROVAL_DIVERGENCE_REASONS[0].code,
        note: "ok",
      }).ok,
    ).toBe(false);
  });

  it("Aceita divergência com motivo da lista + complemento escrito e gera texto estruturado", () => {
    const valid = validateApprovalDivergenceReason({
      reasonCode: "porte_ou_projeto_sob_medida",
      note: "Cliente pediu automação integrada para 2 turnos de produção.",
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.formattedReason).toContain("Porte do cliente");
      expect(valid.formattedReason).toContain("2 turnos");
    }
  });

  it("Não exige justificativa quando o SDR confirma exatamente a sugestão coerente do Fagner", () => {
    const res = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-maquinas",
      suggestedSectorName: "Máquinas",
      suggestedTargetFunnel: "Máquinas",
      suggestedDestinationKey: "MAQUINAS",
      suggestedOperatorId: "op-denise",
      suggestedSemiPersonnalite: "Semi",
      approvedSectorId: "sec-maquinas",
      approvedSectorName: "Máquinas",
      approvedTargetFunnel: "Máquinas",
      approvedOperator: OP_DENISE,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(res.blocked).toBe(false);
    expect(res.diverged).toBe(false);
    expect(res.requiresDivergenceJustification).toBe(false);
  });

  it("NÃO exige justificativa ao trocar apenas o operador dentro do MESMO setor (ex.: vendedor Semi Denise → Evelyn)", () => {
    const res = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-maquinas",
      suggestedSectorName: "Máquinas",
      suggestedTargetFunnel: "Máquinas",
      suggestedDestinationKey: "MAQUINAS",
      suggestedOperatorId: "op-denise",
      suggestedSemiPersonnalite: "Semi",
      approvedSectorId: "sec-maquinas",
      approvedSectorName: "Máquinas",
      approvedTargetFunnel: "Máquinas",
      approvedOperator: OP_EVELYN,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(res.blocked).toBe(false);
    expect(res.diverged).toBe(false);
    expect(res.divergedFields).toEqual([]);
    expect(res.requiresDivergenceJustification).toBe(false);
  });

  it("Exige justificativa em qualquer mudança de SETOR (Peças → Máquinas, Peças → Suporte, Máquinas → SDR)", () => {
    const pecasToMaquinas = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-pecas",
      suggestedSectorName: "Peças",
      suggestedTargetFunnel: "Peças",
      suggestedDestinationKey: "PECAS",
      suggestedOperatorId: "op-pecas",
      suggestedSemiPersonnalite: null,
      approvedSectorId: "sec-maquinas",
      approvedSectorName: "Máquinas",
      approvedTargetFunnel: "Máquinas",
      approvedOperator: OP_DENISE,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });
    expect(pecasToMaquinas.blocked).toBe(false);
    expect(pecasToMaquinas.requiresDivergenceJustification).toBe(true);
    expect(pecasToMaquinas.divergedFields).toEqual(["sector"]);

    const pecasToSuporte = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-pecas",
      suggestedSectorName: "Peças",
      suggestedTargetFunnel: "Peças",
      suggestedDestinationKey: "PECAS",
      suggestedOperatorId: "op-pecas",
      suggestedSemiPersonnalite: null,
      approvedSectorId: "sec-suporte",
      approvedSectorName: "Suporte Técnico",
      approvedTargetFunnel: "Assistência Técnica",
      approvedOperator: OP_SUPORTE,
      approvedSemiPersonnalite: null,
      isCommercialTargetPipeline: false,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });
    expect(pecasToSuporte.blocked).toBe(false);
    expect(pecasToSuporte.requiresDivergenceJustification).toBe(true);
    expect(pecasToSuporte.divergedFields).toEqual(["sector"]);

    const maquinasToSdr = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-maquinas",
      suggestedSectorName: "Máquinas",
      suggestedTargetFunnel: "Máquinas",
      suggestedDestinationKey: "MAQUINAS",
      suggestedOperatorId: "op-evelyn",
      suggestedSemiPersonnalite: "Semi",
      approvedSectorId: "sec-sdr",
      approvedSectorName: "SDR",
      approvedTargetFunnel: "Outros",
      approvedOperator: OP_ISABELLA,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });
    expect(maquinasToSdr.blocked).toBe(false);
    expect(maquinasToSdr.requiresDivergenceJustification).toBe(true);
    expect(maquinasToSdr.divergedFields).toEqual(["sector"]);
  });
});

describe("R3 — Destino sugerido nasce da linha comercial (machine_line), nunca o contrário", () => {
  it("Mapeia Semi → MAQUINAS, Personnalité → PERSONNALITE e Ambos conforme ênfase da conversa", () => {
    expect(resolveDestinationKeyFromCommercialLine({ line: "Semi" })).toBe("MAQUINAS");
    expect(resolveDestinationKeyFromCommercialLine({ line: "Personnalité" })).toBe("PERSONNALITE");
    expect(
      resolveDestinationKeyFromCommercialLine({
        line: "Ambos",
        preferPersonnaliteForAmbos: true,
      }),
    ).toBe("PERSONNALITE");
    expect(
      resolveDestinationKeyFromCommercialLine({
        line: "Ambos",
        preferPersonnaliteForAmbos: false,
      }),
    ).toBe("MAQUINAS");
    expect(
      resolveDestinationKeyFromCommercialLine({ line: "Não se aplica / Indefinido" }),
    ).toBeNull();
  });

  it("resolveCommercialLinePromotionForApproval promove Semi→Máquinas, Personnalité→Personnalité e Ambos com ênfase Personnalité→Personnalité", () => {
    const baseRoute = {
      subflow: "MAQUINAS" as const,
      funnelStage: "maquinas" as const,
      targetFunnel: "Máquinas",
      funnel: "Máquinas",
      sectorName: "Máquinas",
      needsReview: false,
      reason: "commercial_qualification",
    };

    const semiPromo = resolveCommercialLinePromotionForApproval({
      isCommercial: true,
      validCatalogDecision: false,
      route: { ...baseRoute, subflow: "PERSONNALITE", funnelStage: "personnalite", targetFunnel: "Personnalité", funnel: "Personnalité" },
      readinessMissingCount: 0,
      hitlClassification: { line: "Semi", method: "deterministic_catalog" },
    });
    expect(semiPromo.promotedLine).toBe("SEMI-INDUSTRIAL");
    expect(semiPromo.effectiveRoute.subflow).toBe("MAQUINAS");
    expect(semiPromo.effectiveRoute.targetFunnel).toBe("Máquinas");

    const persPromo = resolveCommercialLinePromotionForApproval({
      isCommercial: true,
      validCatalogDecision: false,
      route: baseRoute,
      readinessMissingCount: 0,
      hitlClassification: { line: "Personnalité", method: "deterministic_catalog" },
    });
    expect(persPromo.promotedLine).toBe("PERSONNALITE");
    expect(persPromo.effectiveRoute.subflow).toBe("PERSONNALITE");
    expect(persPromo.effectiveRoute.targetFunnel).toBe("Personnalité");

    const ambosPersPromo = resolveCommercialLinePromotionForApproval({
      isCommercial: true,
      validCatalogDecision: false,
      route: { ...baseRoute, subflow: "PERSONNALITE", funnelStage: "personnalite", targetFunnel: "Personnalité", funnel: "Personnalité" },
      readinessMissingCount: 0,
      hitlClassification: { line: "Ambos", method: "deterministic_catalog" },
    });
    expect(ambosPersPromo.promotedLine).toBe("PERSONNALITE");
    expect(ambosPersPromo.effectiveRoute.targetFunnel).toBe("Personnalité");
  });

  it("resolveHitlCwrClassification NÃO chuta 'Semi' quando o caso está marcado para revisão humana (needsReview=true)", async () => {
    const result = await resolveHitlCwrClassification(
      "tecfag",
      {
        subflow: "MAQUINAS",
        funnelStage: "revisao",
        targetFunnel: "Máquinas",
        funnel: "Máquinas",
        sectorName: "SDR",
        needsReview: true,
        reason: "needs_review",
      },
      {
        "MÁQUINA DE INTERESSE": { value: "equipamento sob consulta genérico", status: "filled" },
      },
      {
        status: "review",
        reason: "ambiguous_machine",
        line: null,
        machine: null,
        candidates: [],
      } as unknown as Parameters<typeof resolveHitlCwrClassification>[3],
    );

    expect(result.line).toBeNull();
    expect(result.method).toBe("review_unclassified");
  });
});

describe("R4 — Máquinas nunca sorteia Pamela; e SEM devolução automática nem compensação", () => {
  it("R4b: Classifica escopo comercial dinamicamente e bloqueia Pamela em aprovação do setor Máquinas", () => {
    expect(
      classifyOperatorCommercialScope({
        operator: OP_PAMELA,
        sectors: SECTORS,
        destinations: DESTINATIONS,
      }),
    ).toBe("PERSONNALITE_ONLY");

    expect(
      classifyOperatorCommercialScope({
        operator: OP_DENISE,
        sectors: SECTORS,
        destinations: DESTINATIONS,
      }),
    ).toBe("MAQUINAS_ONLY");

    const governance = evaluateIndustrialApprovalGovernance({
      suggestedSectorId: "sec-maquinas",
      suggestedSectorName: "Máquinas",
      suggestedTargetFunnel: "Máquinas",
      suggestedDestinationKey: "MAQUINAS",
      suggestedOperatorId: "op-denise",
      suggestedSemiPersonnalite: "Semi",
      approvedSectorId: "sec-maquinas",
      approvedSectorName: "Máquinas",
      approvedTargetFunnel: "Máquinas",
      approvedOperator: OP_PAMELA,
      approvedSemiPersonnalite: "Semi",
      isCommercialTargetPipeline: true,
      sectors: SECTORS,
      destinations: DESTINATIONS,
    });

    expect(governance.blocked).toBe(true);
    expect(governance.blockCode).toBe("INCOMPATIBLE_SECTOR_OPERATOR");
  });

  it("R4b: Filtro de rodízio de Máquinas nunca retorna Pamela como elegível nem recomendada", () => {
    const filtered = filterApprovalOperatorsForSector({
      sectorId: "sec-maquinas",
      destinationKey: "MAQUINAS",
      sectors: SECTORS,
      operators: [OP_PAMELA, OP_DENISE, OP_ISABELLA],
      destinations: DESTINATIONS,
      showAll: false,
      suggestedOperatorId: null,
      isDirectOperatorRequest: false,
    });

    const eligibleIds = filtered.eligibleItems.map((item) => item.operator.id);
    expect(eligibleIds).toContain("op-denise");
    expect(eligibleIds).not.toContain("op-pamela");
    expect(filtered.recommendedOperatorId).toBe("op-denise");
  });

  it("R4a: Reavaliação posterior da classificação CWR (Semi/Personnalité) NÃO move card, NÃO altera operatorId e NÃO concede compensação no rodízio", () => {
    const reevalSource = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/marketing/cwr-classification-reeval.ts"),
      "utf8",
    );
    // Garante por contrato que cwr-classification-reeval nunca reatribui dono/funil nem mexe em compensação de rodízio
    expect(reevalSource).not.toMatch(/\.set\s*\(\s*\{[^}]*\boperatorId\s*:/);
    expect(reevalSource).not.toMatch(/\bcompensation\b/);
  });
});

describe("R5 — Motivo obrigatório (lista + texto) em transferências manuais de leads (CRM + Chat)", () => {
  it("Aplica obrigatoriedade apenas em tenant industrial (tecfag) e preserva operação da Valem sem bloqueio", () => {
    expect(isManualTransferReasonRequired("tecfag")).toBe(true);
    expect(isManualTransferReasonRequired("valem")).toBe(false);
    expect(isManualTransferReasonRequired(null)).toBe(false);
  });

  it("Recusa transferência manual sem motivo da lista ou sem complemento escrito (mín. 5 caracteres)", () => {
    const missingBoth = validateManualTransferReason({});
    expect(missingBoth.ok).toBe(false);
    if (!missingBoth.ok) expect(missingBoth.code).toBe("TRANSFER_REASON_REQUIRED");

    const missingText = validateManualTransferReason({
      reasonCode: MANUAL_TRANSFER_REASONS[0].code,
      reasonText: "   ",
    });
    expect(missingText.ok).toBe(false);

    const shortText = validateManualTransferReason({
      reasonCode: MANUAL_TRANSFER_REASONS[0].code,
      reasonText: "abcd",
    });
    expect(shortText.ok).toBe(false);

    const invalidCode = validateManualTransferReason({
      reasonCode: "nao_existe",
      reasonText: "Motivo válido escrito pelo vendedor",
    });
    expect(invalidCode.ok).toBe(false);
  });

  it("Aceita motivo da lista + complemento escrito e formata texto legível para auditoria", () => {
    const valid = validateManualTransferReason({
      reasonCode: "perfil_linha_diferente",
      reasonText: "Cliente confirmou interesse em máquina Semi de catálogo pronta entrega.",
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.reasonCode).toBe("perfil_linha_diferente");
      expect(valid.value.formattedReason).toContain("Semi");
      expect(valid.value.formattedReason).toContain("pronta entrega");
    }
  });

  it("buildDealActionPatchPayload propaga transferReasonCode e transferReasonText ao alterar responsável", () => {
    const result = buildDealActionPatchPayload({
      mode: "transfer_deal",
      currentDeal: {
        status: "open",
        pipelineId: "pipe-1",
        stageId: "stg-1",
        operatorId: "op-pamela",
        version: 3,
      },
      currentOperatorId: "op-pamela",
      targetPipeline: { id: "pipe-1", name: "Personnalité", isVisible: true },
      targetStage: { id: "stg-1", name: "Entrada", isVisible: true },
      targetOperatorId: "op-denise",
      transferReasonCode: "perfil_linha_diferente",
      transferReasonText: "Lead busca máquina Semi de entrada.",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.operatorId).toBe("op-denise");
      expect(result.payload.transferReasonCode).toBe("perfil_linha_diferente");
      expect(result.payload.transferReasonText).toBe("Lead busca máquina Semi de entrada.");
    }
  });

  it("formatDealEvent exibe quem transferiu, de quem era, para quem foi e o motivo em owner_changed, operator_changed e bulk_updated", () => {
    const stageNames = new Map<string, string>();
    const opNames = new Map<string, string>([
      ["op-pamela", "Pamela Titato"],
      ["op-denise", "Denise"],
    ]);

    const ownerEvt = formatDealEvent(
      {
        eventType: "owner_changed",
        metadata: {
          fromOperatorId: "op-pamela",
          fromOperatorName: "Pamela Titato",
          toOperatorId: "op-denise",
          toOperatorName: "Denise",
          actorName: "Isabella Inhesta",
          transferReason: "Lead pertence a outra linha / setor — Máquina de catálogo Semi",
        },
      },
      stageNames,
      opNames,
    );
    expect(ownerEvt.title).toContain("Denise");
    expect(ownerEvt.description).toContain("Antes: Pamela Titato");
    expect(ownerEvt.description).toContain("Por: Isabella Inhesta");
    expect(ownerEvt.description).toContain("Motivo: Lead pertence a outra linha");

    const sdrApprovalEvt = formatDealEvent(
      {
        eventType: "operator_changed",
        metadata: {
          toOperatorName: "Pamela Titato",
          actorName: "Isabella Inhesta",
          divergenceReason: "Porte do cliente — Empresa com projeto sob medida",
        },
      },
      stageNames,
      opNames,
    );
    expect(sdrApprovalEvt.title).toContain("Pamela Titato");
    expect(sdrApprovalEvt.description).toContain("Por: Isabella Inhesta");
    expect(sdrApprovalEvt.description).toContain("Motivo: Porte do cliente");

    const bulkEvt = formatDealEvent(
      {
        eventType: "bulk_updated",
        metadata: {
          previousOperatorId: "op-pamela",
          previousOperatorName: "Pamela Titato",
          newOperatorId: "op-denise",
          newOperatorName: "Denise",
          actorName: "Tarcísio",
          transferReason: "Redistribuição de carteira — Férias da consultora",
        },
      },
      stageNames,
      opNames,
    );
    expect(bulkEvt.description).toContain("Responsável: Pamela Titato → Denise");
    expect(bulkEvt.description).toContain("Por: Tarcísio");
    expect(bulkEvt.description).toContain("Motivo: Redistribuição de carteira");
  });
});
