import { describe, expect, it } from "bun:test";
import {
  filterApprovalOperatorsForSector,
  mapFlowAreaIdToDestinationKey,
  resolveLiveApprovalCrmDestination,
  type ApprovalDestinationOption,
  type ApprovalOperatorOption,
  type ApprovalPipelineOption,
  type ApprovalSectorOption,
  type ApprovalStageOption,
} from "../src/lib/triage/industrial-approval-selection";
import {
  emptyIndustrialSettings,
  industrialSettingsSchema,
  setIndustrialSectorDestination,
} from "../src/lib/triage/industrial-settings";
import { autoMatchIndustrialDestinations } from "../src/lib/triage/tecfag-default-catalog";

const SECTORS: ApprovalSectorOption[] = [
  {
    id: "sec-maquinas",
    name: "Máquinas",
    operatorIds: [
      "op-melissa",
      "op-denise",
      "op-evelyn",
      "op-beatriz",
      "op-victor",
      "op-inativo-maq",
    ],
  },
  {
    id: "sec-personnalite",
    name: "Personnalité",
    operatorIds: ["op-diana", "op-jhordan", "op-adriano", "op-lucas"],
  },
  {
    id: "sec-pecas",
    name: "Peças",
    operatorIds: ["op-keicy", "op-guilherme"],
  },
  {
    id: "sec-suporte",
    name: "Suporte Técnico",
    operatorIds: ["op-maria", "op-raiane", "op-matheus"],
  },
  {
    id: "sec-pos-venda",
    name: "Pós venda",
    operatorIds: ["op-lucimara", "op-deborah"],
  },
  {
    id: "sec-projetos",
    name: "Projetos",
    operatorIds: ["op-proj-1"],
  },
  {
    id: "sec-sdr",
    name: "Sdr",
    operatorIds: ["op-isabella", "op-rafaela"],
  },
];

const mkOp = (
  partial: Partial<ApprovalOperatorOption> & { id: string; name: string },
): ApprovalOperatorOption => ({
  email: `${partial.id}@tecfag.com.br`,
  role: "operator",
  status: "online",
  avatar: null,
  area: null,
  funnels: [],
  isParticipating: false,
  isOnLeave: false,
  leadsReceivedCount: 0,
  compensation: 0,
  activeChatsNow: 0,
  ...partial,
});

const OPERATORS: ApprovalOperatorOption[] = [
  mkOp({
    id: "op-melissa",
    name: "Melissa Gomes",
    area: "maquinas",
    funnels: ["Máquinas"],
    isParticipating: true,
    isOnLeave: false,
    leadsReceivedCount: 13,
    activeChatsNow: 63,
  }),
  mkOp({
    id: "op-denise",
    name: "Denise Gomes",
    area: "maquinas",
    funnels: ["Máquinas"],
    isParticipating: true,
    isOnLeave: false,
    leadsReceivedCount: 24,
    activeChatsNow: 18,
  }),
  mkOp({
    id: "op-evelyn",
    name: "Evelyn Silveira",
    area: "maquinas",
    funnels: ["Máquinas"],
    isParticipating: true,
    isOnLeave: true,
    leadsReceivedCount: 10,
    activeChatsNow: 12,
  }),
  mkOp({
    id: "op-beatriz",
    name: "Beatriz Ribeiro",
    area: "maquinas",
    funnels: ["Máquinas"],
    isParticipating: true,
    isOnLeave: false,
    leadsReceivedCount: 38,
    activeChatsNow: 20,
  }),
  mkOp({
    id: "op-victor",
    name: "Victor Goes",
    area: "maquinas",
    funnels: ["Máquinas"],
    isParticipating: true,
    isOnLeave: false,
    leadsReceivedCount: 44,
    activeChatsNow: 25,
  }),
  mkOp({
    id: "op-inativo-maq",
    name: "Sem Fluxo Maq",
    area: "maquinas",
    funnels: ["Máquinas"],
    isParticipating: false,
    isOnLeave: false,
  }),
  mkOp({
    id: "op-diana",
    name: "Diana Vieira",
    area: "personalite",
    funnels: ["Personnalité"],
    isParticipating: true,
    leadsReceivedCount: 5,
  }),
  mkOp({
    id: "op-jhordan",
    name: "Jhordan Rueda",
    area: "personalite",
    funnels: ["Personnalité"],
    isParticipating: true,
    leadsReceivedCount: 8,
  }),
  mkOp({
    id: "op-adriano",
    name: "Adriano Ordonho",
    area: null,
    funnels: [],
    isParticipating: false,
  }),
  mkOp({ id: "op-lucas", name: "R. Lucas", area: null, funnels: [], isParticipating: false }),
  mkOp({
    id: "op-keicy",
    name: "Keicy Cardoso",
    area: "pecas",
    funnels: ["Peças"],
    isParticipating: true,
    leadsReceivedCount: 7,
  }),
  mkOp({
    id: "op-guilherme",
    name: "Guilherme Bertola",
    area: null,
    funnels: [],
    isParticipating: false,
  }),
  mkOp({
    id: "op-maria",
    name: "Maria Vitoria",
    area: "tecnica",
    funnels: ["Assistência Técnica"],
    isParticipating: true,
    leadsReceivedCount: 4,
  }),
  mkOp({
    id: "op-raiane",
    name: "Raiane Aguiar",
    area: "pos_venda",
    funnels: ["Pós-Venda", "Assistência Técnica"],
    isParticipating: true,
    leadsReceivedCount: 6,
  }),
  mkOp({
    id: "op-matheus",
    name: "Matheus Henrique",
    area: null,
    funnels: [],
    isParticipating: false,
  }),
  mkOp({
    id: "op-lucimara",
    name: "Lucimara Dal Mora",
    area: null,
    funnels: [],
    isParticipating: false,
  }),
  mkOp({
    id: "op-deborah",
    name: "Deborah Alves",
    area: null,
    funnels: [],
    isParticipating: false,
  }),
  mkOp({
    id: "op-proj-1",
    name: "Engenheiro Projetos",
    area: null,
    funnels: [],
    isParticipating: false,
  }),
  mkOp({
    id: "op-isabella",
    name: "Isabella Inhesta",
    area: "outros",
    funnels: ["Análise e revisão humana"],
    isParticipating: true,
  }),
  mkOp({ id: "op-rafaela", name: "Rafaela Lima", area: null, funnels: [], isParticipating: false }),
];

const PIPELINES: ApprovalPipelineOption[] = [
  { id: "pipe-maquinas-legacy", name: "FUNIL MÁQUINAS" },
  { id: "pipe-cwr", name: "FUNIL CWR" },
  { id: "pipe-personnalite-legacy", name: "FUNIL PERSONNALITÉ" },
  { id: "pipe-pecas", name: "FUNIL PEÇAS" },
  { id: "pipe-financeiro", name: "FUNIL FINANCEIRO" },
  { id: "pipe-suporte", name: "FUNIL SUPORTE TÉCNICO" },
  { id: "pipe-projetos", name: "FUNIL PROJETOS" },
];

const STAGES: ApprovalStageOption[] = [
  { id: "stg-maq-leads", name: "LEADS RECEBIDOS", pipelineId: "pipe-maquinas-legacy" },
  { id: "stg-cwr-qual", name: "QUALIFICANDO", pipelineId: "pipe-cwr" },
  { id: "stg-cwr-atender", name: "ATENDER", pipelineId: "pipe-cwr" },
  { id: "stg-pers-leads", name: "LEADS RECEBIDOS", pipelineId: "pipe-personnalite-legacy" },
  { id: "stg-pecas-leads", name: "LEADS RECEBIDOS", pipelineId: "pipe-pecas" },
  { id: "stg-fin-contato", name: "CONTATO", pipelineId: "pipe-financeiro" },
  { id: "stg-sup-triagem", name: "TRIAGEM", pipelineId: "pipe-suporte" },
  { id: "stg-proj-abordagem", name: "ABORDAGEM", pipelineId: "pipe-projetos" },
];

const DESTINATIONS: Record<string, ApprovalDestinationOption> = {
  MAQUINAS: {
    key: "MAQUINAS",
    label: "Máquinas",
    sectorId: "sec-maquinas",
    pipelineId: "pipe-cwr",
    stageId: "stg-cwr-atender",
  },
  PERSONNALITE: {
    key: "PERSONNALITE",
    label: "Personnalité",
    sectorId: "sec-personnalite",
    pipelineId: "pipe-cwr",
    stageId: "stg-cwr-atender",
  },
  PECAS: {
    key: "PECAS",
    label: "Peças",
    sectorId: "sec-pecas",
    pipelineId: "pipe-pecas",
    stageId: "stg-pecas-leads",
  },
  "3_AT": {
    key: "3_AT",
    label: "Assistência Técnica",
    sectorId: "sec-suporte",
    pipelineId: "pipe-suporte",
    stageId: "stg-sup-triagem",
  },
  POS_VENDA: {
    key: "POS_VENDA",
    label: "Pós-Venda",
    sectorId: "sec-pos-venda",
    pipelineId: "pipe-suporte",
    stageId: "stg-sup-triagem",
  },
  REVIEW: {
    key: "REVIEW",
    label: "Análise e revisão humana",
    sectorId: "sec-sdr",
    pipelineId: null,
    stageId: null,
  },
};

describe("Filtro de operadores por Setor + Fluxo na Aprovação SDR", () => {
  it("filtra apenas operadores ativos no fluxo de Máquinas e oculta ausentes (isOnLeave) e inativos", () => {
    const res = filterApprovalOperatorsForSector({
      sectorId: "sec-maquinas",
      sectors: SECTORS,
      operators: OPERATORS,
      destinations: DESTINATIONS,
      showAll: false,
      suggestedOperatorId: "op-melissa",
    });

    const ids = res.visibleItems.map((i) => i.operator.id);
    expect(ids).toEqual(["op-melissa", "op-denise", "op-beatriz", "op-victor"]);
    expect(ids).not.toContain("op-evelyn"); // em folga
    expect(ids).not.toContain("op-inativo-maq"); // fora do fluxo
    expect(ids).not.toContain("op-diana"); // outro setor/fluxo
    expect(res.recommendedOperatorId).toBe("op-melissa");
    expect(res.isEmptyDueToNoFlow).toBe(false);
    expect(res.hiddenCount).toBe(OPERATORS.length - 4);
  });

  it("quando operador sugerido anterior é desativado ou entra em folga, auto-seleciona o próximo elegível do rodízio", () => {
    const opsWithMelissaDisabled = OPERATORS.map((op) =>
      op.id === "op-melissa" ? { ...op, isParticipating: false } : op,
    );
    const res = filterApprovalOperatorsForSector({
      sectorId: "sec-maquinas",
      sectors: SECTORS,
      operators: opsWithMelissaDisabled,
      destinations: DESTINATIONS,
      showAll: false,
      suggestedOperatorId: "op-melissa",
    });

    const ids = res.visibleItems.map((i) => i.operator.id);
    expect(ids).toEqual(["op-denise", "op-beatriz", "op-victor"]);
    expect(res.recommendedOperatorId).toBe("op-denise");
  });

  it("em Personnalité e Peças oculta membros do setor fora do fluxo (Adriano, R. Lucas, Guilherme)", () => {
    const pers = filterApprovalOperatorsForSector({
      sectorId: "sec-personnalite",
      sectors: SECTORS,
      operators: OPERATORS,
      destinations: DESTINATIONS,
      showAll: false,
    });
    expect(pers.visibleItems.map((i) => i.operator.id)).toEqual(["op-diana", "op-jhordan"]);
    expect(pers.recommendedOperatorId).toBe("op-diana");

    const pecas = filterApprovalOperatorsForSector({
      sectorId: "sec-pecas",
      sectors: SECTORS,
      operators: OPERATORS,
      destinations: DESTINATIONS,
      showAll: false,
    });
    expect(pecas.visibleItems.map((i) => i.operator.id)).toEqual(["op-keicy"]);
    expect(pecas.recommendedOperatorId).toBe("op-keicy");
  });

  it("inclui Raiane Aguiar em Pós venda (mesmo pertencendo ao setor Suporte Técnico) e também em Suporte Técnico", () => {
    const posVenda = filterApprovalOperatorsForSector({
      sectorId: "sec-pos-venda",
      sectors: SECTORS,
      operators: OPERATORS,
      destinations: DESTINATIONS,
      showAll: false,
    });
    expect(posVenda.visibleItems.map((i) => i.operator.id)).toEqual(["op-raiane"]);
    expect(posVenda.recommendedOperatorId).toBe("op-raiane");

    const suporte = filterApprovalOperatorsForSector({
      sectorId: "sec-suporte",
      sectors: SECTORS,
      operators: OPERATORS,
      destinations: DESTINATIONS,
      showAll: false,
    });
    expect(suporte.visibleItems.map((i) => i.operator.id)).toEqual(["op-maria", "op-raiane"]);
  });

  it("em setor sem fluxo configurado (Projetos) sinaliza vazio no filtro padrão e prioriza membros do setor ao ativar Mostrar todos", () => {
    const filtered = filterApprovalOperatorsForSector({
      sectorId: "sec-projetos",
      sectors: SECTORS,
      operators: OPERATORS,
      destinations: DESTINATIONS,
      showAll: false,
    });
    expect(filtered.visibleItems).toHaveLength(0);
    expect(filtered.isEmptyDueToNoFlow).toBe(true);
    expect(filtered.recommendedOperatorId).toBe("");

    const expanded = filterApprovalOperatorsForSector({
      sectorId: "sec-projetos",
      sectors: SECTORS,
      operators: OPERATORS,
      destinations: DESTINATIONS,
      showAll: true,
    });
    expect(expanded.visibleItems.length).toBe(OPERATORS.length);
    expect(expanded.visibleItems[0].operator.id).toBe("op-proj-1");
  });

  it("preserva operador solicitado nominalmente mesmo quando está fora do fluxo", () => {
    const res = filterApprovalOperatorsForSector({
      sectorId: "sec-personnalite",
      sectors: SECTORS,
      operators: OPERATORS,
      destinations: DESTINATIONS,
      showAll: false,
      suggestedOperatorId: "op-adriano",
      isDirectOperatorRequest: true,
    });
    expect(res.visibleItems[0].operator.id).toBe("op-adriano");
    expect(res.visibleItems[0].isDirectRequestMatch).toBe(true);
    expect(res.recommendedOperatorId).toBe("op-adriano");
  });
});

describe("Resolução ao vivo de Funil CRM + Etapa de Entrada (incluindo cards já pendentes)", () => {
  it("sobrescreve snapshot antigo FUNIL MÁQUINAS/LEADS RECEBIDOS pelo destino ao vivo FUNIL CWR/ATENDER", () => {
    const resolved = resolveLiveApprovalCrmDestination({
      sectorId: "sec-maquinas",
      destinationKey: "MAQUINAS",
      destinations: DESTINATIONS,
      sectorDestinations: {
        "sec-projetos": { pipelineId: "pipe-projetos", stageId: "stg-proj-abordagem" },
      },
      pipelines: PIPELINES,
      stages: STAGES,
      fallbackPipelineId: "pipe-maquinas-legacy",
      fallbackStageId: "stg-maq-leads",
    });

    expect(resolved.pipelineId).toBe("pipe-cwr");
    expect(resolved.stageId).toBe("stg-cwr-atender");
    expect(resolved.source).toBe("live_destination");
  });

  it("resolve setor extra Projetos via sectorDestinations para FUNIL PROJETOS / ABORDAGEM", () => {
    const resolved = resolveLiveApprovalCrmDestination({
      sectorId: "sec-projetos",
      destinations: DESTINATIONS,
      sectorDestinations: {
        "sec-projetos": { pipelineId: "pipe-projetos", stageId: "stg-proj-abordagem" },
      },
      pipelines: PIPELINES,
      stages: STAGES,
    });

    expect(resolved.pipelineId).toBe("pipe-projetos");
    expect(resolved.stageId).toBe("stg-proj-abordagem");
    expect(resolved.source).toBe("live_sector_destination");
  });

  it("mapeia todas as 7 pastas de Fluxos para sua IndustrialDestinationKey correspondente", () => {
    expect(mapFlowAreaIdToDestinationKey("maquinas")).toBe("MAQUINAS");
    expect(mapFlowAreaIdToDestinationKey("personalite")).toBe("PERSONNALITE");
    expect(mapFlowAreaIdToDestinationKey("pecas")).toBe("PECAS");
    expect(mapFlowAreaIdToDestinationKey("financeiro")).toBe("FINANCEIRO");
    expect(mapFlowAreaIdToDestinationKey("tecnica")).toBe("3_AT");
    expect(mapFlowAreaIdToDestinationKey("pos_venda")).toBe("POS_VENDA");
    expect(mapFlowAreaIdToDestinationKey("outros")).toBe("REVIEW");
    expect(mapFlowAreaIdToDestinationKey("sdr")).toBe("REVIEW");
  });
});

describe("Schema industrialSettingsSchema + autoMatchIndustrialDestinations", () => {
  it("aceita sectorDestinations opcional mantendo strictness e compatibilidade retroativa", () => {
    const base = emptyIndustrialSettings();
    expect(industrialSettingsSchema.safeParse(base).success).toBe(true);

    const withExtra = setIndustrialSectorDestination(base, "sec-projetos", {
      pipelineId: "pipe-projetos",
      stageId: "stg-proj-abordagem",
    });
    expect(industrialSettingsSchema.safeParse(withExtra).success).toBe(true);
    expect(withExtra.sectorDestinations?.["sec-projetos"]).toEqual({
      pipelineId: "pipe-projetos",
      stageId: "stg-proj-abordagem",
    });

    // Remoção limpa o campo
    const cleared = setIndustrialSectorDestination(withExtra, "sec-projetos", null);
    expect(cleared.sectorDestinations).toBeUndefined();
    expect(industrialSettingsSchema.safeParse(cleared).success).toBe(true);

    // Rejeita etapa ausente e chave desconhecida
    expect(
      industrialSettingsSchema.safeParse({
        ...base,
        sectorDestinations: { "sec-projetos": { pipelineId: "pipe-projetos" } },
      }).success,
    ).toBe(false);
    expect(
      industrialSettingsSchema.safeParse({
        ...base,
        unknownKey: true,
      }).success,
    ).toBe(false);
  });

  it("autoMatchIndustrialDestinations prioriza FUNIL CWR / ATENDER para Máquinas e Personnalité e vincula Projetos", () => {
    const matched = autoMatchIndustrialDestinations(
      {
        sectors: [
          ...SECTORS.map((s) => ({ id: s.id, name: s.name })),
          { id: "sec-financeiro", name: "Financeiro" },
        ],
        pipelines: PIPELINES,
        stages: STAGES,
      },
      emptyIndustrialSettings(),
      true,
    );

    expect(matched.destinations.MAQUINAS?.pipelineId).toBe("pipe-cwr");
    expect(matched.destinations.MAQUINAS?.stageId).toBe("stg-cwr-atender");
    expect(matched.destinations.PERSONNALITE?.pipelineId).toBe("pipe-cwr");
    expect(matched.destinations.PERSONNALITE?.stageId).toBe("stg-cwr-atender");
    expect(matched.destinations.PECAS?.pipelineId).toBe("pipe-pecas");
    expect(matched.destinations.PECAS?.stageId).toBe("stg-pecas-leads");
    expect(matched.destinations.FINANCEIRO?.pipelineId).toBe("pipe-financeiro");
    expect(matched.destinations.FINANCEIRO?.stageId).toBe("stg-fin-contato");
    expect(matched.destinations["3_AT"]?.pipelineId).toBe("pipe-suporte");
    expect(matched.destinations["3_AT"]?.stageId).toBe("stg-sup-triagem");
    expect(matched.destinations.POS_VENDA?.pipelineId).toBe("pipe-suporte");
    expect(matched.destinations.POS_VENDA?.stageId).toBe("stg-sup-triagem");
    expect(matched.sectorDestinations?.["sec-projetos"]).toEqual({
      pipelineId: "pipe-projetos",
      stageId: "stg-proj-abordagem",
    });
  });

  it("autoMatchIndustrialDestinations faz fallback para FUNIL MÁQUINAS quando outro tenant não possui FUNIL CWR", () => {
    const matched = autoMatchIndustrialDestinations(
      {
        sectors: [{ id: "sec-maquinas", name: "Máquinas" }],
        pipelines: [{ id: "pipe-maquinas-legacy", name: "FUNIL MÁQUINAS" }],
        stages: [
          { id: "stg-maq-leads", name: "LEADS RECEBIDOS", pipelineId: "pipe-maquinas-legacy" },
        ],
      },
      emptyIndustrialSettings(),
      true,
    );

    expect(matched.destinations.MAQUINAS?.pipelineId).toBe("pipe-maquinas-legacy");
    expect(matched.destinations.MAQUINAS?.stageId).toBe("stg-maq-leads");
  });
});
