import { describe, it, expect } from "bun:test";
import {
  buildSdrOperatorIdSet,
  isEligibleDealTransferForRodizio,
  isEligibleCreatedDealForRodizio,
  isEligibleAttendanceTransferForRodizio,
  isSdrPanelApprovalActorName,
  resolveFlowStateHandoffForRodizio,
} from "../src/lib/valentina/rodizio-transfer-policy";

describe("Política Estrita de Origem — Painel Leads por Operador (SDR + Aprovação Painel SDR)", () => {
  const OP_SDR_ISABELLA = "op-sdr-isabella";
  const OP_SDR_RAFAELA = "op-sdr-rafaela";
  const OP_SDR_GROUP_ONLY = "op-sdr-group";
  const OP_MAQUINAS_BEATRIZ = "op-maq-beatriz";
  const OP_MAQUINAS_DENISE = "op-maq-denise";
  const OP_SUPORTE_MARIA = "op-sup-maria";
  const OP_PECAS_KEICY = "op-pec-keicy";
  const OP_ADMIN_TARCISIO = "op-admin-tarcisio";

  const sdrSet = buildSdrOperatorIdSet({
    dbOps: [
      { id: OP_SDR_ISABELLA, groupId: "grp-sdr" },
      { id: OP_SDR_RAFAELA, groupId: "grp-vendedor" },
      { id: OP_SDR_GROUP_ONLY, groupId: "grp-sdr" },
      { id: OP_MAQUINAS_BEATRIZ, groupId: "grp-vendedor" },
      { id: OP_MAQUINAS_DENISE, groupId: "grp-vendedor" },
      { id: OP_SUPORTE_MARIA, groupId: "grp-suporte" },
      { id: OP_PECAS_KEICY, groupId: "grp-vendedor" },
      { id: OP_ADMIN_TARCISIO, groupId: "grp-admin" },
    ],
    dbSectors: [
      { name: "Sdr", operatorIds: [OP_SDR_ISABELLA, OP_SDR_RAFAELA] },
      { name: "Máquinas", operatorIds: [OP_MAQUINAS_BEATRIZ, OP_MAQUINAS_DENISE] },
      { name: "Suporte Técnico", operatorIds: [OP_SUPORTE_MARIA] },
      { name: "Peças", operatorIds: [OP_PECAS_KEICY] },
      { name: "Administradores", operatorIds: [OP_ADMIN_TARCISIO] },
    ],
    dbAccessGroups: [
      { id: "grp-sdr", name: "Equipe SDR" },
      { id: "grp-vendedor", name: "Vendedor" },
      { id: "grp-suporte", name: "Suporte" },
      { id: "grp-admin", name: "Administradores" },
    ],
    flowOps: [
      { id: OP_SDR_ISABELLA, area: "outros", funnels: ["Análise e revisão humana"] },
      { id: OP_MAQUINAS_BEATRIZ, area: "maquinas", funnels: ["Máquinas"] },
      { id: OP_SUPORTE_MARIA, area: "tecnica", funnels: ["Assistência Técnica"] },
      { id: OP_PECAS_KEICY, area: "pecas", funnels: ["Peças"] },
    ],
    opSectorById: new Map([
      [OP_SDR_ISABELLA, "sdr"],
      [OP_SDR_RAFAELA, "sdr"],
      [OP_MAQUINAS_BEATRIZ, "maquinas"],
      [OP_MAQUINAS_DENISE, "maquinas"],
      [OP_SUPORTE_MARIA, "pos venda"],
      [OP_PECAS_KEICY, "pecas"],
    ]),
    resolveOpId: (id) => String(id || ""),
  });

  it("identifica corretamente apenas operadores SDR (setor, grupo ou escala SDR/Análise)", () => {
    expect(sdrSet.has(OP_SDR_ISABELLA)).toBe(true);
    expect(sdrSet.has(OP_SDR_RAFAELA)).toBe(true);
    expect(sdrSet.has(OP_SDR_GROUP_ONLY)).toBe(true);

    expect(sdrSet.has(OP_MAQUINAS_BEATRIZ)).toBe(false);
    expect(sdrSet.has(OP_MAQUINAS_DENISE)).toBe(false);
    expect(sdrSet.has(OP_SUPORTE_MARIA)).toBe(false);
    expect(sdrSet.has(OP_PECAS_KEICY)).toBe(false);
    expect(sdrSet.has(OP_ADMIN_TARCISIO)).toBe(false);
  });

  it("crm_deal_events (modo estrito): aceita SOMENTE aprovação no painel SDR ou transferência feita por SDR", () => {
    // 1. Aprovação no painel SDR feita por Admin -> ACEITA
    expect(
      isEligibleDealTransferForRodizio({
        strictSdrOnly: true,
        dealId: "deal-100",
        toOperatorId: OP_MAQUINAS_BEATRIZ,
        actorOperatorId: OP_ADMIN_TARCISIO,
        fromOperatorId: null,
        eventOrigin: "sdr_human_approval",
        sdrOperatorIds: sdrSet,
      }),
    ).toEqual({ eligible: true, viaSdrPanelApproval: true });

    // 2. Aprovação no painel SDR roteando para a própria SDR (Isabella -> Isabella) -> ACEITA
    expect(
      isEligibleDealTransferForRodizio({
        strictSdrOnly: true,
        dealId: "deal-101",
        toOperatorId: OP_SDR_ISABELLA,
        actorOperatorId: OP_SDR_ISABELLA,
        fromOperatorId: null,
        eventOrigin: "sdr_human_approval",
        sdrOperatorIds: sdrSet,
      }),
    ).toEqual({ eligible: true, viaSdrPanelApproval: true });

    // 3. Transferência manual no CRM feita por SDR (Rafaela -> Beatriz) -> ACEITA
    expect(
      isEligibleDealTransferForRodizio({
        strictSdrOnly: true,
        dealId: "deal-102",
        toOperatorId: OP_MAQUINAS_BEATRIZ,
        actorOperatorId: OP_SDR_RAFAELA,
        fromOperatorId: OP_SDR_RAFAELA,
        eventOrigin: null,
        sdrOperatorIds: sdrSet,
      }),
    ).toEqual({ eligible: true, viaSdrPanelApproval: false });

    // 4. Vendedor transfere card para outro vendedor (Beatriz -> Denise) -> REJEITADA (poluição)
    expect(
      isEligibleDealTransferForRodizio({
        strictSdrOnly: true,
        dealId: "deal-103",
        toOperatorId: OP_MAQUINAS_DENISE,
        actorOperatorId: OP_MAQUINAS_BEATRIZ,
        fromOperatorId: OP_MAQUINAS_BEATRIZ,
        eventOrigin: null,
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(false);

    // 5. Admin troca dono do card no CRM fora do painel SDR (mesmo tirando de uma SDR!) -> REJEITADA (poluição)
    expect(
      isEligibleDealTransferForRodizio({
        strictSdrOnly: true,
        dealId: "deal-104",
        toOperatorId: OP_PECAS_KEICY,
        actorOperatorId: OP_ADMIN_TARCISIO,
        fromOperatorId: OP_SDR_ISABELLA,
        eventOrigin: null,
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(false);

    // 6. Auto-atribuição da SDR fora do painel SDR -> REJEITADA
    expect(
      isEligibleDealTransferForRodizio({
        strictSdrOnly: true,
        dealId: "deal-105",
        toOperatorId: OP_SDR_ISABELLA,
        actorOperatorId: OP_SDR_ISABELLA,
        fromOperatorId: OP_MAQUINAS_BEATRIZ,
        eventOrigin: null,
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(false);

    // 7. Legado RD Station (deal-rd-*) -> sempre REJEITADA
    expect(
      isEligibleDealTransferForRodizio({
        strictSdrOnly: true,
        dealId: "deal-rd-999",
        toOperatorId: OP_MAQUINAS_BEATRIZ,
        actorOperatorId: OP_SDR_ISABELLA,
        eventOrigin: "sdr_human_approval",
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(false);
  });

  it("crm_deals criação (modo estrito): aceita APENAS card criado por SDR p/ outro operador; bloqueia RD, Baileys e não-SDR", () => {
    // SDR cria card atribuindo a Beatriz -> ACEITA
    expect(
      isEligibleCreatedDealForRodizio({
        strictSdrOnly: true,
        dealId: "deal-200",
        creatorOperatorId: OP_SDR_ISABELLA,
        initialOwnerOperatorId: OP_MAQUINAS_BEATRIZ,
        isAutomatedInbound: false,
        sdrOperatorIds: sdrSet,
      }),
    ).toBe(true);

    // RD Marketing / Baileys inbound automático -> REJEITADA (poluição)
    expect(
      isEligibleCreatedDealForRodizio({
        strictSdrOnly: true,
        dealId: "deal-201",
        creatorOperatorId: "",
        initialOwnerOperatorId: OP_MAQUINAS_BEATRIZ,
        isAutomatedInbound: true,
        sdrOperatorIds: sdrSet,
      }),
    ).toBe(false);

    // Admin ou Vendedor cria card para outro vendedor -> REJEITADA (poluição)
    expect(
      isEligibleCreatedDealForRodizio({
        strictSdrOnly: true,
        dealId: "deal-202",
        creatorOperatorId: OP_ADMIN_TARCISIO,
        initialOwnerOperatorId: OP_PECAS_KEICY,
        isAutomatedInbound: false,
        sdrOperatorIds: sdrSet,
      }),
    ).toBe(false);

    // SDR cria card para si mesma -> REJEITADA
    expect(
      isEligibleCreatedDealForRodizio({
        strictSdrOnly: true,
        dealId: "deal-203",
        creatorOperatorId: OP_SDR_ISABELLA,
        initialOwnerOperatorId: OP_SDR_ISABELLA,
        isAutomatedInbound: false,
        sdrOperatorIds: sdrSet,
      }),
    ).toBe(false);
  });

  it("attendance_events (modo estrito): aceita transferências de chat feitas por SDR ou Aprovação Painel SDR; bloqueia repasses entre colegas/admin", () => {
    expect(isSdrPanelApprovalActorName("Tarcisio Pereira (Aprovação Fagner)")).toBe(true);
    expect(isSdrPanelApprovalActorName("Isabella Inhesta (Aprovacao Fagner)")).toBe(true);
    expect(isSdrPanelApprovalActorName("Beatriz Ribeiro")).toBe(false);

    // 1. Aprovação no painel SDR por Admin (inclusive saindo de automacao -> attendance.started) -> ACEITA
    expect(
      isEligibleAttendanceTransferForRodizio({
        strictSdrOnly: true,
        eventType: "attendance.started",
        queueState: "meus",
        toOperatorId: OP_SUPORTE_MARIA,
        actorOperatorId: OP_ADMIN_TARCISIO,
        actorName: "Tarcisio Pereira (Aprovação Fagner)",
        sdrOperatorIds: sdrSet,
      }),
    ).toEqual({ eligible: true, viaSdrPanelApproval: true });

    // 2. SDR transfere chat manualmente de 'meus' para Suporte Técnico -> ACEITA
    expect(
      isEligibleAttendanceTransferForRodizio({
        strictSdrOnly: true,
        eventType: "attendance.transferred",
        queueState: "meus",
        toOperatorId: OP_SUPORTE_MARIA,
        actorOperatorId: OP_SDR_ISABELLA,
        actorName: "Isabella Inhesta",
        sdrOperatorIds: sdrSet,
      }),
    ).toEqual({ eligible: true, viaSdrPanelApproval: false });

    // 3. SDR transfere chat da fila/automação direto para Peças (attendance.started) -> ACEITA
    expect(
      isEligibleAttendanceTransferForRodizio({
        strictSdrOnly: true,
        eventType: "attendance.started",
        queueState: "meus",
        toOperatorId: OP_PECAS_KEICY,
        actorOperatorId: OP_SDR_RAFAELA,
        actorName: "Rafaela Lima",
        sdrOperatorIds: sdrSet,
      }),
    ).toEqual({ eligible: true, viaSdrPanelApproval: false });

    // 4. SDR redireciona para Baileys dedicado criando nova conversa (attendance.created) -> ACEITA
    expect(
      isEligibleAttendanceTransferForRodizio({
        strictSdrOnly: true,
        eventType: "attendance.created",
        queueState: "meus",
        toOperatorId: OP_MAQUINAS_BEATRIZ,
        actorOperatorId: OP_SDR_ISABELLA,
        actorName: "Isabella Inhesta",
        sdrOperatorIds: sdrSet,
      }),
    ).toEqual({ eligible: true, viaSdrPanelApproval: false });

    // 5. Vendedor transfere chat para Suporte Técnico / Peças (Beatriz -> Maria Vitória) -> REJEITADA (poluição)
    expect(
      isEligibleAttendanceTransferForRodizio({
        strictSdrOnly: true,
        eventType: "attendance.transferred",
        queueState: "meus",
        toOperatorId: OP_SUPORTE_MARIA,
        actorOperatorId: OP_MAQUINAS_BEATRIZ,
        actorName: "Beatriz Ribeiro",
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(false);

    // 6. Admin transfere chat manualmente fora do painel SDR -> REJEITADA (poluição)
    expect(
      isEligibleAttendanceTransferForRodizio({
        strictSdrOnly: true,
        eventType: "attendance.transferred",
        queueState: "meus",
        toOperatorId: OP_PECAS_KEICY,
        actorOperatorId: OP_ADMIN_TARCISIO,
        actorName: "Tarcisio Pereira",
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(false);

    // 7. SDR captura/reativa chat para si mesma fora do painel SDR -> REJEITADA
    expect(
      isEligibleAttendanceTransferForRodizio({
        strictSdrOnly: true,
        eventType: "attendance.started",
        queueState: "meus",
        toOperatorId: OP_SDR_ISABELLA,
        actorOperatorId: OP_SDR_ISABELLA,
        actorName: "Isabella Inhesta",
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(false);

    // 8. Encerramento ou envio para fila -> REJEITADA
    expect(
      isEligibleAttendanceTransferForRodizio({
        strictSdrOnly: true,
        eventType: "attendance.closed",
        queueState: "finalizados",
        toOperatorId: OP_MAQUINAS_BEATRIZ,
        actorOperatorId: OP_SDR_ISABELLA,
        actorName: "Isabella Inhesta",
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(false);
  });

  it("agent_flow_states (modo estrito): aceita APENAS fluxos com aprovação do Painel SDR; bloqueia captura manual, assumir manualmente e bypass nominal", () => {
    // 1. Aprovação oficial no Painel SDR -> ACEITA (com timestamp de aprovação e targetConversationId)
    const approved = resolveFlowStateHandoffForRodizio({
      strictSdrOnly: true,
      outcome: "transferred",
      convOperatorId: OP_MAQUINAS_BEATRIZ,
      metadata: {
        handoffStatus: "transferred",
        allocatedOperatorId: OP_MAQUINAS_BEATRIZ,
        approvedBy: {
          operatorId: OP_SDR_ISABELLA,
          operatorName: "Isabella Inhesta",
          approvedAt: "2026-12-03T13:20:00.000Z",
        },
        handoffReceipt: {
          committedAt: "2026-12-03T13:20:00.000Z",
          result: {
            status: "transferred",
            operator: { id: OP_MAQUINAS_BEATRIZ, name: "Beatriz Ribeiro" },
            targetConversationId: "conv-dedicated-beatriz",
          },
        },
      },
    });
    expect(approved).toEqual({
      eligible: true,
      operatorId: OP_MAQUINAS_BEATRIZ,
      approvedAtIso: "2026-12-03T13:20:00.000Z",
      targetConversationId: "conv-dedicated-beatriz",
    });

    // 2. Captura manual em update-queue.ts (grava outcome='transferred' sem approvedBy) -> REJEITADA
    expect(
      resolveFlowStateHandoffForRodizio({
        strictSdrOnly: true,
        outcome: "transferred",
        convOperatorId: OP_MAQUINAS_BEATRIZ,
        metadata: { followUpStage: 0 },
      }).eligible,
    ).toBe(false);

    // 3. "Assumir Manualmente" (handoffStatus='superseded') -> REJEITADA
    expect(
      resolveFlowStateHandoffForRodizio({
        strictSdrOnly: true,
        outcome: "transferred",
        convOperatorId: OP_SDR_ISABELLA,
        metadata: {
          handoffStatus: "superseded",
          allocatedOperatorId: OP_SDR_ISABELLA,
        },
      }).eligible,
    ).toBe(false);

    // 4. Bypass nominal direto sem aprovação SDR (direct_operator_requested) -> REJEITADA
    expect(
      resolveFlowStateHandoffForRodizio({
        strictSdrOnly: true,
        outcome: "transferred",
        convOperatorId: OP_MAQUINAS_BEATRIZ,
        metadata: {
          handoffStatus: "transferred",
          routeReason: "direct_operator_requested",
          allocatedOperatorId: OP_MAQUINAS_BEATRIZ,
          handoffReceipt: {
            committedAt: "2026-12-03T14:00:00.000Z",
            result: {
              status: "transferred",
              operator: { id: OP_MAQUINAS_BEATRIZ, name: "Beatriz Ribeiro" },
            },
          },
        },
      }).eligible,
    ).toBe(false);
  });

  it("modo não-industrial (Valem / Valentina): preserva integralmente o comportamento legado sem interrupção", () => {
    expect(
      isEligibleDealTransferForRodizio({
        strictSdrOnly: false,
        dealId: "deal-valem-1",
        toOperatorId: OP_MAQUINAS_DENISE,
        actorOperatorId: OP_MAQUINAS_BEATRIZ,
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(true);

    expect(
      isEligibleCreatedDealForRodizio({
        strictSdrOnly: false,
        dealId: "deal-valem-2",
        creatorOperatorId: "",
        initialOwnerOperatorId: OP_MAQUINAS_BEATRIZ,
        isAutomatedInbound: true,
        sdrOperatorIds: sdrSet,
      }),
    ).toBe(true);

    expect(
      isEligibleAttendanceTransferForRodizio({
        strictSdrOnly: false,
        eventType: "attendance.transferred",
        toOperatorId: OP_SUPORTE_MARIA,
        actorOperatorId: OP_MAQUINAS_BEATRIZ,
        sdrOperatorIds: sdrSet,
      }).eligible,
    ).toBe(true);

    expect(
      resolveFlowStateHandoffForRodizio({
        strictSdrOnly: false,
        outcome: "transferred",
        convOperatorId: OP_MAQUINAS_BEATRIZ,
        metadata: { allocatedOperatorId: OP_MAQUINAS_BEATRIZ },
      }).eligible,
    ).toBe(true);
  });
});
