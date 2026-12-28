import { describe, expect, test } from "bun:test";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  buildReturningClientTaskAndNoteContent,
  extractRodizioLeaveEntriesFromConfig,
  isOperatorAvailableForReturningClient,
  RD_RETURNING_CLIENT_ORIGIN,
  RD_RETURNING_CLIENT_TASK_DUE_HOURS,
  RD_RETURNING_CLIENT_TRANSFER_SOURCE,
  resolvePreservedReturningClientAttribution,
  resolveReturningClientNewDealDestination,
  selectReturningClientTargetDeal,
  type ReturningClientDealCandidate,
} from "../src/lib/rd-marketing/returning-client-policy";
import {
  isEligibleCreatedDealForRodizio,
  isEligibleDealTransferForRodizio,
} from "../src/lib/valentina/rodizio-transfer-policy";
import {
  enqueueIncomingLeadAlert,
  extractIncomingLeadAlertFromNotification,
} from "../src/lib/lead-alert-queue";
import { notifyOperatorReturningClient } from "../src/lib/valentina/operator-notifications";

function makeDeal(overrides: Partial<ReturningClientDealCandidate>): ReturningClientDealCandidate {
  return {
    id: "deal-default",
    title: "Cliente Exemplo",
    status: "open",
    pausedReason: null,
    pipelineId: "pipe-cwr",
    stageId: "stg-atender",
    operatorId: "op-diana",
    accountId: "acc-1",
    entryChannel: "rd_webhook",
    source: "Busca Paga | Google",
    campaign: "LP Antiga 2025",
    utmSource: "google",
    utmMedium: "cpc",
    utmCampaign: "campanha-antiga",
    utmContent: null,
    utmTerm: null,
    clickId: "gclid-old",
    landingPage: "https://site.example.com/antiga",
    value: "25000.00",
    lastActivityAt: new Date("2026-12-09T12:00:00.000Z"),
    updatedAt: new Date("2026-12-09T12:00:00.000Z"),
    createdAt: new Date("2026-12-01T12:00:00.000Z"),
    isLinkedToConversation: false,
    ...overrides,
  };
}

describe("RD Marketing — Regra de Retorno de Cliente em Atendimento (Meus)", () => {
  describe("1. Disponibilidade do operador titular (ativo vs inativo/ausente/férias)", () => {
    test("operador ativo e fora de folga está disponível (inclusive SDR)", () => {
      const leaveEntries = extractRodizioLeaveEntriesFromConfig({
        flowOperators: [
          { id: "op-diana", name: "Diana Vieira", isOnLeave: false, leaveDate: null },
          { id: "op-isabella", name: "Isabella Inhesta", isOnLeave: false, leaveDate: null },
          { id: "op-victor", name: "Victor Goes", isOnLeave: true, leaveDate: "2026-12-09" },
        ],
      });

      expect(
        isOperatorAvailableForReturningClient({
          operator: { id: "op-diana", name: "Diana Vieira", status: "disponivel" },
          rodizioEntries: leaveEntries,
          todayBrt: "2026-12-10",
        }),
      ).toEqual({ available: true, reason: "available" });

      expect(
        isOperatorAvailableForReturningClient({
          operator: { id: "op-isabella", name: "Isabella Inhesta", status: "ocupado" },
          rodizioEntries: leaveEntries,
          todayBrt: "2026-12-10",
        }),
      ).toEqual({ available: true, reason: "available" });

      // Folga de ontem não bloqueia hoje
      expect(
        isOperatorAvailableForReturningClient({
          operator: { id: "op-victor", name: "Victor Goes", status: "disponivel" },
          rodizioEntries: leaveEntries,
          todayBrt: "2026-12-10",
        }),
      ).toEqual({ available: true, reason: "available" });
    });

    test("operador inativo/excluído, ausente ou de folga/férias hoje cai de volta para a SDR", () => {
      const leaveEntries = extractRodizioLeaveEntriesFromConfig({
        flowOperators: [
          { id: "op-ferias", name: "Beatriz Ribeiro", isOnLeave: true, leaveDate: "2026-12-10" },
        ],
        operatorsMap: {
          "op-folga-indef": { operatorId: "op-folga-indef", isOnLeave: true, leaveDate: null },
        },
      });

      expect(
        isOperatorAvailableForReturningClient({
          operator: null,
          rodizioEntries: leaveEntries,
          todayBrt: "2026-12-10",
        }),
      ).toEqual({ available: false, reason: "operator_not_found" });

      expect(
        isOperatorAvailableForReturningClient({
          operator: { id: "op-aus", name: "Evelyn Silveira", status: "ausente" },
          rodizioEntries: leaveEntries,
          todayBrt: "2026-12-10",
        }),
      ).toEqual({ available: false, reason: "operator_ausente" });

      expect(
        isOperatorAvailableForReturningClient({
          operator: { id: "op-ferias", name: "Beatriz Ribeiro", status: "disponivel" },
          rodizioEntries: leaveEntries,
          todayBrt: "2026-12-10",
        }),
      ).toEqual({ available: false, reason: "operator_on_leave" });

      expect(
        isOperatorAvailableForReturningClient({
          operator: { id: "op-folga-indef", name: "Denis Menezes", status: "disponivel" },
          rodizioEntries: leaveEntries,
          todayBrt: "2026-12-10",
        }),
      ).toEqual({ available: false, reason: "operator_on_leave" });
    });
  });

  describe("2. Seleção do card alvo (em andamento vs perdido/ganho/pausado/lixeira)", () => {
    test("prioriza o card ativo em andamento vinculado à conversa do responsável", () => {
      const currentOpen = makeDeal({
        id: "deal-diana-current",
        operatorId: "op-diana",
        status: "open",
        pipelineId: "pipe-personnalite",
      });
      const olderOpen = makeDeal({
        id: "deal-diana-old",
        operatorId: "op-diana",
        status: "open",
        lastActivityAt: new Date("2026-12-10T10:00:00.000Z"),
      });
      const sdrZombie = makeDeal({
        id: "deal-isa-zombie",
        operatorId: "op-isabella",
        status: "open",
      });

      const decision = selectReturningClientTargetDeal({
        ownerOperatorId: "op-diana",
        currentDealId: "deal-diana-current",
        deals: [sdrZombie, olderOpen, currentOpen],
      });

      expect(decision.mode).toBe("existing_open_deal");
      if (decision.mode === "existing_open_deal") {
        expect(decision.targetDeal.id).toBe("deal-diana-current");
      }
    });

    test("quando não há currentDealId, escolhe card em andamento do próprio dono e ignora card zumbi na SDR", () => {
      const sdrZombie = makeDeal({
        id: "deal-isa-zombie",
        operatorId: "op-isabella",
        status: "open",
        lastActivityAt: new Date("2026-12-10T15:00:00.000Z"),
      });
      const dianaOpen = makeDeal({
        id: "deal-diana-open",
        operatorId: "op-diana",
        status: "open",
        lastActivityAt: new Date("2026-12-08T15:00:00.000Z"),
        isLinkedToConversation: true,
      });

      const decision = selectReturningClientTargetDeal({
        ownerOperatorId: "op-diana",
        currentDealId: null,
        deals: [sdrZombie, dianaOpen],
      });

      expect(decision.mode).toBe("existing_open_deal");
      if (decision.mode === "existing_open_deal") {
        expect(decision.targetDeal.id).toBe("deal-diana-open");
      }
    });

    test("quando o card está perdido, ganho ou pausado, decide criar novo card herdando referência do anterior", () => {
      for (const status of ["lost", "won", "paused"] as const) {
        const closedDeal = makeDeal({
          id: `deal-${status}`,
          operatorId: "op-diana",
          status,
          pausedReason: status === "paused" ? "Aguardando aprovação de diretoria" : null,
          source: "Busca Orgânica | Google",
          campaign: "Campanha Original",
        });

        const decision = selectReturningClientTargetDeal({
          ownerOperatorId: "op-diana",
          currentDealId: closedDeal.id,
          deals: [closedDeal],
        });

        expect(decision.mode).toBe("create_new_deal");
        if (decision.mode === "create_new_deal") {
          expect(decision.referenceDeal?.id).toBe(`deal-${status}`);
          expect(decision.referenceDeal?.source).toBe("Busca Orgânica | Google");
          expect(decision.referenceDeal?.campaign).toBe("Campanha Original");
        }
      }
    });

    test("ignora cards na Lixeira e não sequestra card aberto de outro vendedor", () => {
      const trashed = makeDeal({
        id: "deal-trash",
        operatorId: "op-diana",
        status: "paused",
        pausedReason: "Lixeira — duplicado",
      });
      const otherSellerOpen = makeDeal({
        id: "deal-posvenda-open",
        operatorId: "op-raiane",
        status: "open",
      });
      const dianaLost = makeDeal({
        id: "deal-diana-lost",
        operatorId: "op-diana",
        status: "lost",
        source: "Busca Paga | Meta",
        campaign: "Campanha Meta Antiga",
      });

      const decision = selectReturningClientTargetDeal({
        ownerOperatorId: "op-diana",
        currentDealId: "deal-trash",
        deals: [trashed, otherSellerOpen, dianaLost],
      });

      expect(decision.mode).toBe("create_new_deal");
      if (decision.mode === "create_new_deal") {
        expect(decision.referenceDeal?.id).toBe("deal-diana-lost");
      }
    });
  });

  describe("3. Preservação estrita de Fonte e Campanha antigas", () => {
    test("mantém fonte, campanha e UTMs antigas do card anterior mesmo chegando nova LP", () => {
      const refDeal = makeDeal({
        status: "lost",
        entryChannel: "whatsapp",
        source: "Busca Paga | Google",
        campaign: "LP Seladora 2025",
        utmSource: "google",
        utmMedium: "cpc",
        utmCampaign: "seladora-2025",
        clickId: "old-gclid",
        landingPage: "https://tecfag.com.br/seladora",
      });

      const preserved = resolvePreservedReturningClientAttribution({
        referenceDeal: refDeal,
        contact: {
          firstSource: "Tráfego Direto",
          firstCampaign: "Botão Site",
        },
        incoming: {
          source: "Busca Paga | Meta",
          campaign: "Nova LP Black 2026",
          utmSource: "facebook",
          utmMedium: "paid",
          utmCampaign: "black-2026",
          clickId: "new-fbclid",
          landingPage: "https://tecfag.com.br/nova-lp",
        },
      });

      expect(preserved.source).toBe("Busca Paga | Google");
      expect(preserved.campaign).toBe("LP Seladora 2025");
      expect(preserved.entryChannel).toBe("whatsapp");
      expect(preserved.utmSource).toBe("google");
      expect(preserved.utmCampaign).toBe("seladora-2025");
      expect(preserved.clickId).toBe("old-gclid");
    });

    test("quando não há card anterior, herda do contato antes de cair para a conversão recebida", () => {
      const preserved = resolvePreservedReturningClientAttribution({
        referenceDeal: null,
        contact: {
          entryChannel: "whatsapp",
          firstSource: "Referência | youtube.com",
          firstCampaign: "Vídeo Demonstrativo",
        },
        incoming: {
          source: "Busca Paga | Google",
          campaign: "Nova LP",
        },
      });

      expect(preserved.source).toBe("Referência | youtube.com");
      expect(preserved.campaign).toBe("Vídeo Demonstrativo");
      expect(preserved.entryChannel).toBe("whatsapp");
    });
  });

  describe("4. Destino do novo card (FUNIL CWR → ATENDER, multi-tenant seguro)", () => {
    const pgDialect = new PgDialect();

    function createMockExecutor(
      pipelines: Array<{ id: string; name: string; orderIndex?: number }>,
      stagesByPipeline: Record<string, Array<{ id: string; name: string; orderIndex: number }>>,
      capturedSql?: string[],
    ) {
      let callIndex = 0;
      return {
        select() {
          const idx = callIndex++;
          return {
            from() {
              return {
                where(cond: SQL) {
                  const built = pgDialect.sqlToQuery(cond);
                  capturedSql?.push(built.sql);
                  expect(built.sql).not.toMatch(/(?:^|\(|and\s+|or\s+)\s*is\s+null\b/i);
                  return {
                    limit() {
                      if (idx === 0) return Promise.resolve(pipelines.slice(0, 1));
                      const allStages = Object.values(stagesByPipeline).flat();
                      return Promise.resolve(allStages.slice(0, 1));
                    },
                    orderBy() {
                      if (idx === 1) {
                        const firstPipeId = pipelines[0]?.id;
                        return Promise.resolve(stagesByPipeline[firstPipeId] || []);
                      }
                      if (idx === 2) {
                        return Promise.resolve(pipelines);
                      }
                      const cwrPipe = pipelines.find((p) => p.name.toLowerCase().includes("cwr"));
                      return Promise.resolve(cwrPipe ? stagesByPipeline[cwrPipe.id] || [] : []);
                    },
                  };
                },
              };
            },
          };
        },
      };
    }

    test("resolve dinamicamente para etapa ATENDER dentro do FUNIL CWR com SQL válido (sem archived_at inexistente)", async () => {
      const capturedSql: string[] = [];
      const exec = createMockExecutor(
        [{ id: "pipe-cwr", name: "FUNIL CWR", orderIndex: 9 }],
        {
          "pipe-cwr": [
            { id: "stg-contatar", name: "CONTATAR", orderIndex: 1 },
            { id: "stg-qualificando", name: "QUALIFICANDO", orderIndex: 4 },
            { id: "stg-atender", name: "ATENDER", orderIndex: 5 },
          ],
        },
        capturedSql,
      );

      const dest = await resolveReturningClientNewDealDestination(exec, "tenant-a", {
        pipelineId: "pipe-cwr",
        stageId: "stg-contatar",
      });

      expect(dest.pipelineId).toBe("pipe-cwr");
      expect(dest.stageId).toBe("stg-atender");
      expect(dest.stageName).toBe("ATENDER");
      expect(capturedSql.length).toBeGreaterThanOrEqual(2);
      expect(capturedSql.every((q) => q.includes('"tenant_id" = $1'))).toBe(true);
    });

    test("faz fallback seguro para funil/etapa do fluxo em tenants sem etapa ATENDER (ex.: Valem) e gera SQL válido em todos os passos", async () => {
      const capturedSql: string[] = [];
      const exec = createMockExecutor(
        [{ id: "pipe-valem", name: "Funil Comercial", orderIndex: 0 }],
        {
          "pipe-valem": [
            { id: "stg-entrada", name: "Entrada", orderIndex: 0 },
            { id: "stg-proposta", name: "Proposta", orderIndex: 1 },
          ],
        },
        capturedSql,
      );

      const dest = await resolveReturningClientNewDealDestination(exec, "tenant-b", {
        pipelineId: "pipe-valem",
        stageId: "stg-entrada",
      });

      expect(dest.pipelineId).toBe("pipe-valem");
      expect(dest.stageId).toBe("stg-entrada");
      expect(capturedSql.length).toBe(4);
      expect(capturedSql.every((q) => q.includes('"tenant_id" = $1'))).toBe(true);
    });
  });

  describe("5. Tarefa (+2h), Observação fixada e Pop-up CLIENTE RETORNOU", () => {
    test("gera tarefa (+2h) e observação pontuando o ocorrido e a preservação da campanha/fonte", () => {
      const now = new Date("2026-12-10T20:00:00.000Z");
      const content = buildReturningClientTaskAndNoteContent({
        mode: "existing_open_deal",
        clientName: "Erick Araujo",
        ownerOperatorName: "Diana Vieira",
        flowName: "Botão Whatsapp | Site Personnalité",
        conversionLabel: "Botão Whatsapp | Site Personnalité",
        incomingSource: "Busca Paga | Google",
        incomingCampaign: "LP Nova Dezembro",
        preservedSource: "Busca Orgânica | Google",
        preservedCampaign: "LP Original Outubro",
        now,
      });

      expect(content.taskTitle).toContain("Cliente retornou via RD");
      expect(content.taskTitle).toContain("Botão Whatsapp | Site Personnalité");
      expect(content.taskDueDate.getTime() - now.getTime()).toBe(
        RD_RETURNING_CLIENT_TASK_DUE_HOURS * 60 * 60 * 1000,
      );
      expect(content.noteDescription).toContain("Busca Orgânica | Google");
      expect(content.noteDescription).toContain("LP Original Outubro");
      expect(content.noteDescription).toContain("LP Nova Dezembro");
      expect(content.noteDescription).toContain("+0 no fluxo de rodízio");
    });

    test("notifyOperatorReturningClient persiste notificação, emite SSE e alimenta a fila do pop-up CLIENTE RETORNOU", async () => {
      const insertedRows: Array<{ id: string; [key: string]: unknown }> = [];
      const emittedEvents: Array<{
        tenantId: string;
        event: { type?: string; operatorId?: string; message?: Record<string, unknown> };
      }> = [];

      const mockDb = {
        insert() {
          return {
            values(row: { id: string; [key: string]: unknown }) {
              return {
                onConflictDoNothing() {
                  return {
                    returning() {
                      if (insertedRows.some((r) => r.id === row.id)) {
                        return Promise.resolve([]);
                      }
                      insertedRows.push(row);
                      return Promise.resolve([{ id: row.id }]);
                    },
                  };
                },
              };
            },
          };
        },
      };

      const ok1 = await notifyOperatorReturningClient(
        {
          tenantId: "tenant-a",
          operatorId: "op-diana",
          operatorName: "Diana Vieira",
          conversationId: "conv-123",
          clientName: "Erick Araujo",
          company: "Araujo Alimentos",
          machine: "Envasadora Automática",
          targetFunnel: "FUNIL PERSONNALITÉ",
          dealId: "deal-123",
          dealTitle: "Erick Araujo - Envasadora",
          taskId: "task-123",
          taskTitle: "Cliente retornou via RD: Botão Whatsapp",
          conversionLabel: "Botão Whatsapp | Site Personnalité",
          returnedDealMode: "existing_open_deal",
          receiptId: "rcpt-001",
          preservedSource: "Busca Paga | Google",
          preservedCampaign: "Campanha Antiga",
        },
        {
          database: mockDb,
          notifyPublic: (tid, ev) => emittedEvents.push({ tenantId: tid, event: ev }),
        },
      );

      // Reenvio com o mesmo receiptId é idempotente e não dispara segundo pop-up
      const ok2 = await notifyOperatorReturningClient(
        {
          tenantId: "tenant-a",
          operatorId: "op-diana",
          operatorName: "Diana Vieira",
          conversationId: "conv-123",
          clientName: "Erick Araujo",
          dealId: "deal-123",
          dealTitle: "Erick Araujo - Envasadora",
          taskTitle: "Cliente retornou via RD: Botão Whatsapp",
          conversionLabel: "Botão Whatsapp | Site Personnalité",
          returnedDealMode: "existing_open_deal",
          receiptId: "rcpt-001",
        },
        {
          database: mockDb,
          notifyPublic: (tid, ev) => emittedEvents.push({ tenantId: tid, event: ev }),
        },
      );

      expect(ok1).toBe(true);
      expect(ok2).toBe(true);
      expect(insertedRows).toHaveLength(1);
      expect(emittedEvents).toHaveLength(1);
      expect(emittedEvents[0].event.type).toBe("operator_ai_notification");
      expect(emittedEvents[0].event.operatorId).toBe("op-diana");

      const alert = extractIncomingLeadAlertFromNotification(emittedEvents[0].event.message, {
        tenantId: "tenant-a",
        operatorId: "op-diana",
      });

      expect(alert).not.toBeNull();
      expect(alert?.transferSource).toBe(RD_RETURNING_CLIENT_TRANSFER_SOURCE);
      expect(alert?.conversionLabel).toBe("Botão Whatsapp | Site Personnalité");
      expect(alert?.returnedDealMode).toBe("existing_open_deal");
      expect(alert?.clientName).toBe("Erick Araujo");
      expect(alert?.company).toBe("Araujo Alimentos");

      const queue = enqueueIncomingLeadAlert([], alert!);
      expect(queue).toHaveLength(1);
      expect(queue[0].transferSource).toBe("rd_client_returned");
    });
  });

  describe("6. Regra de Rodízio (+0 absoluto para retorno de cliente RD)", () => {
    test("nunca contabiliza card criado por retorno RD nem no modo estrito nem no modo legado", () => {
      const sdrSet = new Set(["op-isabella"]);

      // Modo estrito (ex.: industrial) com flag excludeFromRodizio
      expect(
        isEligibleCreatedDealForRodizio({
          strictSdrOnly: true,
          dealId: "deal-return-1",
          creatorOperatorId: "op-isabella",
          initialOwnerOperatorId: "op-diana",
          isAutomatedInbound: true,
          sdrOperatorIds: sdrSet,
          excludeFromRodizio: true,
          createdOrigin: RD_RETURNING_CLIENT_ORIGIN,
        }),
      ).toBe(false);

      // Modo não-estrito (ex.: Valem) com createdOrigin = rd_webhook_returning_client
      expect(
        isEligibleCreatedDealForRodizio({
          strictSdrOnly: false,
          dealId: "deal-return-2",
          creatorOperatorId: "",
          initialOwnerOperatorId: "op-diana",
          isAutomatedInbound: true,
          sdrOperatorIds: sdrSet,
          excludeFromRodizio: false,
          createdOrigin: RD_RETURNING_CLIENT_ORIGIN,
        }),
      ).toBe(false);

      // Transferência com eventOrigin = rd_webhook_returning_client também retorna false
      expect(
        isEligibleDealTransferForRodizio({
          strictSdrOnly: true,
          dealId: "deal-return-3",
          toOperatorId: "op-diana",
          actorOperatorId: "op-isabella",
          eventOrigin: RD_RETURNING_CLIENT_ORIGIN,
          sdrOperatorIds: sdrSet,
        }),
      ).toEqual({ eligible: false, viaSdrPanelApproval: false });

      expect(
        isEligibleDealTransferForRodizio({
          strictSdrOnly: false,
          dealId: "deal-return-4",
          toOperatorId: "op-diana",
          actorOperatorId: "op-isabella",
          eventOrigin: RD_RETURNING_CLIENT_ORIGIN,
          sdrOperatorIds: sdrSet,
        }),
      ).toEqual({ eligible: false, viaSdrPanelApproval: false });
    });
  });
});
