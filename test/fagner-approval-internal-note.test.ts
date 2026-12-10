import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  buildDeterministicApprovalNoteSections,
  deterministicIndustrialApprovalNoteId,
  ensureIndustrialApprovalInternalNote,
  formatIndustrialApprovalInternalNote,
  isCommercialSubcategoryApplicable,
  type IndustrialApprovalNoteInput,
} from "../src/lib/triage/industrial-approval-note";
import type { PendingApprovalSuggestion } from "../src/lib/triage/industrial-approval-store";
import type { IndustrialRoute } from "../src/lib/triage/industrial-policy";
import type { IndustrialDatabase } from "../src/lib/triage/industrial-rodizio-store";

const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");

function makeBaseSuggestion(
  overrides: Partial<PendingApprovalSuggestion> = {},
): PendingApprovalSuggestion {
  return {
    version: 1,
    cycle: "2026-12-10T15:00:00.000Z",
    preparedAt: "2026-12-10T15:05:00.000Z",
    subflow: "MAQUINAS",
    targetFunnel: "Máquinas",
    destinationKey: "MAQUINAS",
    suggestedSectorId: "sec-maquinas",
    suggestedSectorName: "Máquinas",
    suggestedOperatorId: "op-evelyn",
    suggestedOperatorName: "Evelyn Silveira",
    suggestedOperatorIsAbsent: false,
    suggestedBySectorFallback: false,
    operatorSelectionBasis: "rodizio_sector",
    suggestedPipelineId: "pipe-cwr",
    suggestedPipelineName: "FUNIL CWR",
    suggestedStageId: "stg-contatando",
    suggestedStageName: "CONTATANDO",
    reason: "declared_route",
    needsReview: false,
    highCapitalSocialAlert: false,
    capitalSocial: null,
    modelSelectionPending: false,
    machineDecisionReason: null,
    machineDecisionStatus: "confirmed",
    machineDecisionMethod: "vertex_catalog",
    lineCorrectedFromCatalog: false,
    suggestedSemiPersonnalite: "Semi",
    originalSuggestedSemiPersonnalite: "Semi",
    suggestedMachineOfInterest: "Envasadora Semiautomática DGF-1000",
    suggestedCatalogMachineId: "cat-dgf-1000",
    classificationConfidence: 0.95,
    classificationMethod: "machine_decision_confirmed",
    dealId: "deal-001",
    clientName: "Pedro Gomes",
    companyName: "Cera & Arte Velas",
    ...overrides,
  };
}

describe("Nota Interna Automática Formatada — Encerramento de Triagem Fagner para Aprovação SDR", () => {
  test("fluxo comercial Semi gera nota formatada completa com resumo, máquina e justificativa de setor, pessoa e subcategoria", () => {
    const route: IndustrialRoute = {
      subflow: "MAQUINAS",
      funnelStage: "maquinas",
      targetFunnel: "Máquinas",
      needsReview: false,
      reason: "declared_route",
    };
    const input: IndustrialApprovalNoteInput = {
      tenantId: "tecfag",
      conversationId: "conv-semi-1",
      cycle: "2026-12-10T15:00:00.000Z",
      suggestion: makeBaseSuggestion(),
      collectedData: {
        "NOME COMPLETO": { value: "Pedro Gomes", status: "filled" },
        EMPRESA: { value: "Cera & Arte Velas", status: "filled" },
        "CNPJ OU CPF": { value: "36512663896", status: "filled" },
        "MÁQUINA / PEÇA / INTERESSE": { value: "Envasadora de líquidos quentes", status: "filled" },
        "RAMO / O QUE EMBALA": { value: "Cera para velas aromáticas", status: "filled" },
        "VOLUME / PRODUÇÃO": { value: "500 frascos por dia", status: "filled" },
      },
      route,
      machineDecision: {
        status: "confirmed",
        machineId: "cat-dgf-1000",
        line: "SEMI-INDUSTRIAL",
        confidence: 0.96,
        method: "vertex_catalog",
        reason: "Envasadora pneumática semiautomática compatível com 500 frascos/dia.",
        catalogRevision: 12,
      },
      cycleMessages: [
        {
          senderType: "client",
          content: "Oi, preciso de uma envasadora para cera quente de vela.",
        },
        { senderType: "bot", content: "Qual seria a produção diária estimada?" },
        { senderType: "client", content: "Cerca de 500 frascos por dia." },
      ],
    };

    const sections = buildDeterministicApprovalNoteSections(input, "Fagner");
    expect(sections.showSubcategory).toBe(true);
    expect(sections.subcategoryLabel).toBe("Semi");

    const text = formatIndustrialApprovalInternalNote(sections, "Fagner");
    expect(text).toContain("Resumo da Triagem — Aprovação SDR");
    expect(text).toContain("**Resumo do que foi conversado**");
    expect(text).toContain("**Máquina ou situação solicitada**");
    expect(text).toContain("Envasadora Semiautomática DGF-1000");
    expect(text).toContain("Cera para velas aromáticas");
    expect(text).toContain("500 frascos por dia");
    expect(text).toContain("**Justificativa do Fagner para a sugestão**");
    expect(text).toContain("**Setor / Funil sugerido (Máquinas):**");
    expect(text).toContain("**Pessoa sugerida (Evelyn Silveira):**");
    expect(text).toContain("rodízio");
    expect(text).toContain("**Subcategoria (Semi):**");
    expect(text).toContain("500 frascos/dia");
  });

  test("fluxo comercial Personnalité inclui alerta de capital social elevado e modelo pendente na subcategoria", () => {
    const route: IndustrialRoute = {
      subflow: "PERSONNALITE",
      funnelStage: "personalite",
      targetFunnel: "Personnalité",
      needsReview: false,
      reason: "declared_route",
    };
    const input: IndustrialApprovalNoteInput = {
      tenantId: "tecfag",
      conversationId: "conv-pers-1",
      cycle: "2026-12-10T15:10:00.000Z",
      suggestion: makeBaseSuggestion({
        subflow: "PERSONNALITE",
        targetFunnel: "Personnalité",
        destinationKey: "PERSONNALITE",
        suggestedSectorId: "sec-personnalite",
        suggestedSectorName: "Personnalité",
        suggestedOperatorId: "op-denis",
        suggestedOperatorName: "Denis Menezes",
        operatorSelectionBasis: "rodizio_funnel",
        suggestedSemiPersonnalite: "Personnalité",
        originalSuggestedSemiPersonnalite: "Personnalité",
        suggestedMachineOfInterest: "Linha automática envasadora + rotuladora + rosqueadora",
        highCapitalSocialAlert: true,
        capitalSocial: 2_500_000,
        modelSelectionPending: true,
        classificationMethod: "machine_decision_confirmed",
      }),
      collectedData: {
        "NOME COMPLETO": { value: "Mariana Costa", status: "filled" },
        EMPRESA: { value: "Cosméticos Alpha Ltda", status: "filled" },
        "MÁQUINA / PEÇA / INTERESSE": {
          value: "Linha automática completa para body splash",
          status: "filled",
        },
        "RAMO / O QUE EMBALA": { value: "Body splash e cosméticos", status: "filled" },
        "VOLUME / PRODUÇÃO": { value: "12.000 frascos/dia", status: "filled" },
      },
      route,
      machineDecision: {
        status: "confirmed",
        machineId: null,
        candidateMachineIds: ["cat-p1", "cat-p2"],
        line: "PERSONNALITE",
        confidence: 0.9,
        method: "vertex_catalog_line",
        reason: "catalog_line_confirmed_model_tbd",
        catalogRevision: 12,
      },
      sourceChannel: "site_to_whatsapp",
    };

    const sections = buildDeterministicApprovalNoteSections(input, "Fagner");
    const text = formatIndustrialApprovalInternalNote(sections, "Fagner");

    expect(text).toContain("migrada para o WhatsApp");
    expect(text).toContain("**Setor / Funil sugerido (Personnalité):**");
    expect(text).toContain("**Pessoa sugerida (Denis Menezes):**");
    expect(text).toContain("rodízio do funil");
    expect(text).toContain("**Subcategoria (Personnalité):**");
    expect(text).toContain("modelo exato");
    expect(text).toContain("capital social elevado");
    expect(text).not.toContain("catalog_line_confirmed_model_tbd");
  });

  test("fluxo comercial em revisão traduz códigos técnicos (ambiguous_line_conflict) sem vazar snake_case", () => {
    const route: IndustrialRoute = {
      subflow: "MAQUINAS",
      funnelStage: "outros",
      targetFunnel: "Análise e revisão humana",
      needsReview: true,
      reason: "specialist_review",
    };
    const input: IndustrialApprovalNoteInput = {
      tenantId: "tecfag",
      conversationId: "conv-rev-1",
      cycle: "2026-12-10T15:20:00.000Z",
      suggestion: makeBaseSuggestion({
        subflow: "MAQUINAS",
        targetFunnel: "Análise e revisão humana",
        destinationKey: "REVIEW",
        suggestedSectorId: "sec-sdr",
        suggestedSectorName: "SDR",
        suggestedOperatorId: "op-isabella",
        suggestedOperatorName: "Isabella Inhesta",
        operatorSelectionBasis: "sector_fallback",
        suggestedBySectorFallback: true,
        needsReview: true,
        suggestedSemiPersonnalite: null,
        machineDecisionStatus: "review",
        machineDecisionReason: "ambiguous_line_conflict",
        classificationMethod: "review_unclassified",
      }),
      collectedData: {
        "NOME COMPLETO": { value: "Carlos Eduardo", status: "filled" },
        "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora de bandejas", status: "filled" },
      },
      route,
      machineDecision: {
        status: "review",
        machineId: null,
        line: null,
        confidence: 0.4,
        method: "rule",
        reason: "ambiguous_line_conflict",
        catalogRevision: 12,
      },
    };

    const sections = buildDeterministicApprovalNoteSections(input, "Fagner");
    const text = formatIndustrialApprovalInternalNote(sections, "Fagner");

    expect(sections.showSubcategory).toBe(true);
    expect(sections.subcategoryLabel).toBe("Indefinida (revisão humana)");
    expect(text).toContain("tanto na linha Semi quanto na linha Personnalité");
    expect(text).toContain("membros ativos do setor");
    expect(text).not.toContain("ambiguous_line_conflict");
  });

  test("fluxo não-comercial (Assistência Técnica / Peças / Pós-Venda) omite subcategoria Semi/Personnalité e detalha situação", () => {
    const route: IndustrialRoute = {
      subflow: "3_AT",
      funnelStage: "assistencia_tecnica",
      targetFunnel: "Assistência Técnica",
      needsReview: false,
      reason: "direct_operator_requested",
      targetOperator: {
        id: "op-maria",
        name: "Maria Vitoria",
        isAbsent: true,
        primaryFunnel: "Assistência Técnica",
      },
    };
    const suggestion = makeBaseSuggestion({
      subflow: "3_AT",
      targetFunnel: "Assistência Técnica",
      destinationKey: "ASSISTENCIA_TECNICA",
      suggestedSectorId: "sec-at",
      suggestedSectorName: "Assistência Técnica",
      suggestedOperatorId: "op-maria",
      suggestedOperatorName: "Maria Vitoria",
      suggestedOperatorIsAbsent: true,
      operatorSelectionBasis: "direct_request",
      suggestedSemiPersonnalite: null,
      originalSuggestedSemiPersonnalite: null,
      suggestedMachineOfInterest: null,
      machineDecisionStatus: null,
      machineDecisionReason: null,
      classificationMethod: "non_commercial_subflow",
    });

    expect(isCommercialSubcategoryApplicable({ suggestion, route, machineDecision: null })).toBe(
      false,
    );

    const sections = buildDeterministicApprovalNoteSections(
      {
        tenantId: "tecfag",
        conversationId: "conv-at-1",
        cycle: "2026-12-10T15:25:00.000Z",
        suggestion,
        collectedData: {
          "NOME COMPLETO": { value: "Sergio de Moraes", status: "filled" },
          SOLICITAÇÃO: {
            value: "Seladora contínua sem aquecer a barra de selagem",
            status: "filled",
          },
          "MODELO DA MÁQUINA": { value: "FRB-770I Tecfag", status: "filled" },
        },
        route,
        machineDecision: null,
        cycleMessages: [
          {
            senderType: "client",
            content: "[MEDIA:image]img-1:foto.jpg\nMinha seladora parou de esquentar",
            mediaInterpretation: "Foto de seladora contínua Tecfag FRB-770I",
          },
        ],
      },
      "Fagner",
    );

    const text = formatIndustrialApprovalInternalNote(sections, "Fagner");
    expect(sections.showSubcategory).toBe(false);
    expect(text).toContain("Seladora contínua sem aquecer a barra de selagem");
    expect(text).toContain("FRB-770I Tecfag");
    expect(text).toContain("Maria Vitoria (ausente/folga hoje)");
    expect(text).toContain("Solicitado nominalmente pelo cliente");
    expect(text).not.toContain("**Subcategoria");
  });

  test("ensureIndustrialApprovalInternalNote preserva isolamento multi-tenant (ignora Valem) e executa idempotência + IA + espelho CRM + SSE", async () => {
    const baseInput: IndustrialApprovalNoteInput = {
      tenantId: "valem",
      conversationId: "conv-valem-1",
      cycle: "2026-12-10T15:30:00.000Z",
      suggestion: makeBaseSuggestion(),
      collectedData: {},
      route: {
        subflow: "MAQUINAS",
        funnelStage: "maquinas",
        targetFunnel: "Máquinas",
        needsReview: false,
        reason: "declared_route",
      },
    };

    const valemResult = await ensureIndustrialApprovalInternalNote(
      {} as unknown as IndustrialDatabase,
      baseInput,
      {
        disableAi: true,
      },
    );
    expect(valemResult.created).toBe(false);
    expect(valemResult.skippedReason).toBe("non_industrial_tenant");

    // Mock DB em memória para testar persistência completa, espelhamento CRM, SSE e idempotência no tenant industrial
    const storedMessages: Array<Record<string, unknown>> = [];
    const storedDealActivities: Array<Record<string, unknown>> = [];
    const emittedEvents: Array<{ tenantId: string; event: Record<string, unknown> }> = [];

    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => (storedMessages.length > 0 ? [storedMessages[0]] : []),
            orderBy: () => ({
              limit: async () => [],
            }),
          }),
        }),
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => ({
          onConflictDoNothing: () => {
            const isMsg = "isInternalNote" in vals;
            if (isMsg) {
              const duplicate = storedMessages.some((m) => m.id === vals.id);
              if (!duplicate) storedMessages.push(vals);
              return {
                returning: async () =>
                  duplicate ? [] : [{ id: vals.id, content: vals.content, sentAt: vals.sentAt }],
              };
            }
            if (!storedDealActivities.some((a) => a.id === vals.id)) {
              storedDealActivities.push(vals);
            }
            return Promise.resolve([]);
          },
        }),
      }),
    } as unknown as IndustrialDatabase;

    const tecfagInput: IndustrialApprovalNoteInput = {
      ...baseInput,
      tenantId: "tecfag",
      conversationId: "conv-tf-note-1",
      cycleMessages: [
        {
          senderType: "client",
          content: "Preciso de uma envasadora para 500 frascos de cera por dia.",
          sentAt: new Date("2026-12-10T15:01:00.000Z"),
        },
        {
          senderType: "bot",
          content: "Perfeito, já anotei tudo! Em breve nossa equipe dá continuidade.",
          sentAt: new Date("2026-12-10T15:04:00.000Z"),
        },
      ],
    };

    const expectedId = deterministicIndustrialApprovalNoteId(
      tecfagInput.tenantId,
      tecfagInput.conversationId,
      tecfagInput.cycle,
    );

    const createdRes = await ensureIndustrialApprovalInternalNote(mockDb, tecfagInput, {
      generateSummaryJson: async () => ({
        conversationSummary:
          "Pedro Gomes (Cera & Arte Velas) entrou em contato buscando uma envasadora de líquidos quentes para cera de vela, com produção estimada de 500 frascos/dia.",
        requestedMachineOrSituation: "Envasadora Semiautomática DGF-1000 para cera de vela",
        sectorJustification:
          "Demanda comercial qualificada para compra de equipamento padrão de linha de máquinas.",
        personJustification: "Evelyn Silveira é a próxima da fila no rodízio do setor Máquinas.",
        subcategoryJustification:
          "Enquadrada em Semi pois o volume de 500 frascos/dia é atendido por envasadora pneumática semiautomática do catálogo.",
      }),
      notifyPublic: (tenantId, event) => {
        emittedEvents.push({ tenantId, event });
      },
    });

    expect(createdRes.created).toBe(true);
    expect(createdRes.usedAi).toBe(true);
    expect(createdRes.noteId).toBe(expectedId);
    expect(storedMessages).toHaveLength(1);
    expect(storedMessages[0].isInternalNote).toBe(true);
    expect(storedMessages[0].senderType).toBe("bot");
    expect(storedMessages[0].senderName).toBe("Fagner");
    expect(storedMessages[0].provider).toBe("internal");
    expect((storedMessages[0].metaDetails as Record<string, unknown>).industrialApprovalNote).toBe(
      true,
    );
    expect(storedMessages[0].content).toContain("Pedro Gomes (Cera & Arte Velas)");
    expect(storedMessages[0].content).toContain("**Subcategoria (Semi):**");

    // Espelhamento na negociação vinculada com prefixo `chat-` (compatível com deduplicação da timeline CRM)
    expect(storedDealActivities).toHaveLength(1);
    expect(storedDealActivities[0].id).toBe(`chat-${expectedId}`);
    expect(storedDealActivities[0].dealId).toBe("deal-001");
    expect(storedDealActivities[0].type).toBe("note");

    // Eventos SSE emitidos em tempo real
    expect(emittedEvents.some((e) => e.event.type === "message")).toBe(true);
    expect(emittedEvents.some((e) => e.event.type === "sdr_flow_updated")).toBe(true);

    // Segunda execução idempotente não duplica nem aciona IA novamente
    let aiCalledAgain = false;
    const secondRes = await ensureIndustrialApprovalInternalNote(mockDb, tecfagInput, {
      generateSummaryJson: async () => {
        aiCalledAgain = true;
        return {};
      },
      notifyPublic: () => {},
    });
    expect(secondRes.created).toBe(false);
    expect(secondRes.skippedReason).toBe("already_exists");
    expect(aiCalledAgain).toBe(false);
    expect(storedMessages).toHaveLength(1);
  });

  test("fallback determinístico funciona quando Vertex AI lança erro ou devolve payload inválido", async () => {
    const storedMessages: Array<Record<string, unknown>> = [];
    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
            orderBy: () => ({ limit: async () => [] }),
          }),
        }),
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => ({
          onConflictDoNothing: () => {
            if ("isInternalNote" in vals) {
              storedMessages.push(vals);
              return {
                returning: async () => [
                  { id: vals.id, content: vals.content, sentAt: vals.sentAt },
                ],
              };
            }
            return Promise.resolve([]);
          },
        }),
      }),
    } as unknown as IndustrialDatabase;

    const res = await ensureIndustrialApprovalInternalNote(
      mockDb,
      {
        tenantId: "tecfag",
        conversationId: "conv-fallback-1",
        cycle: "2026-12-10T15:40:00.000Z",
        suggestion: makeBaseSuggestion({ dealId: null }),
        collectedData: {
          "NOME COMPLETO": { value: "João Silva", status: "filled" },
          "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora contínua", status: "filled" },
        },
        route: {
          subflow: "MAQUINAS",
          funnelStage: "maquinas",
          targetFunnel: "Máquinas",
          needsReview: false,
          reason: "declared_route",
        },
        cycleMessages: [{ senderType: "client", content: "Quero orçamento de seladora contínua." }],
      },
      {
        generateSummaryJson: async () => {
          throw new Error("Vertex timeout simulated");
        },
        notifyPublic: () => {},
      },
    );

    expect(res.created).toBe(true);
    expect(res.usedAi).toBe(false);
    expect(storedMessages).toHaveLength(1);
    expect(storedMessages[0].content).toContain("**Resumo do que foi conversado**");
    expect(storedMessages[0].content).toContain("**Máquina ou situação solicitada**");
    expect(storedMessages[0].content).toContain("**Justificativa do Fagner para a sugestão**");
  });

  test("integração estrutural: todos os pontos de envio para aprovação SDR e UI de exibição estão conectados", () => {
    const sdrEngineSrc = readRepoFile("src/lib/valentina/sdr-engine.ts");
    const siteHandoffSrc = readRepoFile("src/lib/livechat/site-whatsapp-handoff.ts");
    const recoverySrc = readRepoFile("src/lib/triage/industrial-recovery-escalation.ts");
    const followupSrc = readRepoFile("src/lib/valentina/sdr-followup-engine.ts");
    const approvalStoreSrc = readRepoFile("src/lib/triage/industrial-approval-store.ts");
    const sdrTabSrc = readRepoFile("src/components/valentina/SdrTab.tsx");

    expect(sdrEngineSrc).toContain("ensureIndustrialApprovalInternalNote");
    expect(sdrEngineSrc).toContain("dispatchPendingApprovalNote");
    expect(siteHandoffSrc).toContain("ensureIndustrialApprovalInternalNote");
    expect(recoverySrc).toContain("ensureIndustrialApprovalInternalNote");
    expect(followupSrc).toContain("ensureIndustrialApprovalInternalNote");
    expect(approvalStoreSrc).toContain("operatorSelectionBasis");
    expect(sdrTabSrc).toContain("Anotação Interna —");
    expect(sdrTabSrc).toContain("Invisível ao cliente");
  });
});
