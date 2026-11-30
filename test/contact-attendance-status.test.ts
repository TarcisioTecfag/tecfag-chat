import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  buildContactConversationForbiddenError,
  resolveContactAttendanceDisplay,
} from "../src/lib/contacts/contact-attendance-status";
import { projectIndustrialMonitoring } from "../src/lib/triage/industrial-monitor";
import type { ConversationPrincipal } from "../src/lib/access-control/conversation-policy";

const root = path.resolve(import.meta.dir, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

function makePrincipal(
  tenantId: string,
  overrides: Partial<ConversationPrincipal> = {},
): ConversationPrincipal {
  return {
    tenantId,
    operator: { id: "op-lucimara", role: "agent", groupId: "group-pos-venda" },
    permissions: {
      views: { chat: true },
      chat: {
        canViewQueueMine: true,
        canViewQueueWaiting: true,
        canViewQueueBot: false,
        canViewQueueClosed: false,
        restrictToOwnChats: true,
        canViewAllChats: false,
      },
    },
    accessGroup: { allowedChannels: ["whatsapp"] },
    ...overrides,
  };
}

describe("resolveContactAttendanceDisplay: Base de Clientes", () => {
  test("exibe explicitamente 'Aguardando aprovação SDR' quando conversa está em automacao com awaiting_approval (mesmo com responsibleName='Na Fila')", () => {
    const monitoring = projectIndustrialMonitoring(
      {
        startedAt: "2026-11-30T13:56:29.900Z",
        outcome: "in_progress",
        metadata: {
          handoffStatus: "awaiting_approval",
          targetFunnel: "Pós-Venda",
          pendingApproval: {
            cycle: "2026-11-30T13:56:29.900Z",
            targetFunnel: "Pós-Venda",
            suggestedOperatorId: "op-deborah",
          },
        },
      },
      { operatorId: null, queueState: "automacao" },
    );
    expect(monitoring.state).toBe("awaiting_approval");

    const display = resolveContactAttendanceDisplay({
      tenantId: "tecfag",
      operatorId: null,
      operatorName: null,
      responsibleName: "Na Fila",
      latestQueueState: "automacao",
      latestTriageState: monitoring.state,
      latestTriageLabel: monitoring.label,
      latestTriageTargetFunnel: monitoring.pendingApproval?.targetFunnel ?? null,
    });

    expect(display.status).toBe("awaiting_sdr_approval");
    expect(display.tone).toBe("awaiting_approval");
    expect(display.label).toBe("Aguardando aprovação SDR");
    expect(display.mobileLabel).toBe("Aguardando aprovação SDR");
    expect(display.tooltip).toContain("Triagem concluída por Fagner");
    expect(display.tooltip).toContain("aguardando aprovação do SDR (destino: Pós-Venda)");
  });

  test("exibe 'Automação (Fagner)' na Tecfag e 'Automação (Valentina)' na Valem quando conversa está em automacao ativa", () => {
    const tecfagDisplay = resolveContactAttendanceDisplay({
      tenantId: "tecfag",
      operatorId: null,
      responsibleName: "Na Fila",
      latestQueueState: "automacao",
      latestTriageState: "collecting",
      latestTriageLabel: "Em triagem",
    });

    expect(tecfagDisplay.status).toBe("automation");
    expect(tecfagDisplay.tone).toBe("automation");
    expect(tecfagDisplay.label).toBe("Automação (Fagner)");
    expect(tecfagDisplay.tooltip).toBe("Atendimento na automação com o Fagner IA.");

    const valemDisplay = resolveContactAttendanceDisplay({
      tenantId: "valem",
      operatorId: null,
      responsibleName: "Na Fila",
      latestQueueState: "automacao",
      latestTriageState: "collecting",
      latestTriageLabel: "Em triagem",
    });

    expect(valemDisplay.status).toBe("automation");
    expect(valemDisplay.label).toBe("Automação (Valentina)");
    expect(valemDisplay.tooltip).toBe("Atendimento na automação com a Valentina IA.");
  });

  test("preserva nome do operador quando há operador atribuído e 'Na Fila' quando sem operador fora da automação", () => {
    const assigned = resolveContactAttendanceDisplay({
      tenantId: "tecfag",
      operatorId: "op-lucimara",
      operatorName: "Lucimara Dal Mora",
      responsibleName: "Lucimara Dal Mora",
      latestQueueState: "meus",
    });
    expect(assigned).toEqual({
      status: "operator",
      tone: "operator",
      label: "Lucimara Dal Mora",
      mobileLabel: "Lucimara Dal Mora",
      tooltip: null,
    });

    const queue = resolveContactAttendanceDisplay({
      tenantId: "tecfag",
      operatorId: null,
      operatorName: null,
      responsibleName: "Na Fila",
      latestQueueState: "fila",
    });
    expect(queue.status).toBe("queue");
    expect(queue.tone).toBe("queue");
    expect(queue.label).toBe("Na Fila");
    expect(queue.mobileLabel).toBe("Na Fila de Espera");
  });
});

describe("buildContactConversationForbiddenError: mensagens 403 claras", () => {
  test("retorna AWAITING_SDR_APPROVAL explicando que a triagem acabou e está parada no SDR", () => {
    const payload = buildContactConversationForbiddenError({
      tenantId: "tecfag",
      session: makePrincipal("tecfag"),
      targetConv: {
        id: "conv-1796046994533-03bl",
        queueState: "automacao",
        operatorId: null,
        whatsappConnectionId: null,
        mainChannel: "whatsapp",
      },
      triageState: "awaiting_approval",
      targetFunnel: "Pós-Venda",
    });

    expect(payload.code).toBe("AWAITING_SDR_APPROVAL");
    expect(payload.error).toContain("concluiu a triagem com o Fagner");
    expect(payload.error).toContain("aguardando aprovação do SDR (destino: Pós-Venda)");
    expect(payload.error).toContain("equipe de SDR");
  });

  test("retorna IN_AUTOMATION_FORBIDDEN respeitando persona do tenant (Fagner vs Valentina)", () => {
    const tecfag = buildContactConversationForbiddenError({
      tenantId: "tecfag",
      session: makePrincipal("tecfag"),
      targetConv: {
        id: "conv-auto-1",
        queueState: "automacao",
        operatorId: null,
        mainChannel: "whatsapp",
      },
      triageState: "collecting",
    });
    expect(tecfag.code).toBe("IN_AUTOMATION_FORBIDDEN");
    expect(tecfag.error).toContain("com o Fagner IA");
    expect(tecfag.error).not.toContain("Valentina");

    const valem = buildContactConversationForbiddenError({
      tenantId: "valem",
      session: makePrincipal("valem"),
      targetConv: {
        id: "conv-auto-2",
        queueState: "automacao",
        operatorId: null,
        mainChannel: "whatsapp",
      },
      triageState: "collecting",
    });
    expect(valem.code).toBe("IN_AUTOMATION_FORBIDDEN");
    expect(valem.error).toContain("com a Valentina IA");
    expect(valem.error).not.toContain("Fagner");
  });

  test("diferencia atendimento de outro operador, fila de espera, histórico finalizado, canal bloqueado e conexão dedicada", () => {
    const otherOp = buildContactConversationForbiddenError({
      tenantId: "tecfag",
      session: makePrincipal("tecfag"),
      targetConv: {
        id: "conv-rdc-5511944512802",
        queueState: "meus",
        operatorId: "op-beatriz",
        mainChannel: "whatsapp",
      },
    });
    expect(otherOp.code).toBe("ASSIGNED_TO_OTHER_OPERATOR");
    expect(otherOp.error).toContain("outro operador");

    const fila = buildContactConversationForbiddenError({
      tenantId: "tecfag",
      session: makePrincipal("tecfag"),
      targetConv: {
        id: "conv-fila-1",
        queueState: "fila",
        operatorId: null,
        mainChannel: "whatsapp",
      },
    });
    expect(fila.code).toBe("QUEUE_ACCESS_FORBIDDEN");

    const closed = buildContactConversationForbiddenError({
      tenantId: "tecfag",
      session: makePrincipal("tecfag"),
      targetConv: {
        id: "conv-closed-1",
        queueState: "finalizados",
        operatorId: null,
        mainChannel: "whatsapp",
      },
    });
    expect(closed.code).toBe("CLOSED_HISTORY_FORBIDDEN");

    const wrongChannel = buildContactConversationForbiddenError({
      tenantId: "tecfag",
      session: makePrincipal("tecfag", { accessGroup: { allowedChannels: ["instagram"] } }),
      targetConv: {
        id: "conv-wa-1",
        queueState: "automacao",
        operatorId: null,
        mainChannel: "whatsapp",
      },
      triageState: "awaiting_approval",
    });
    expect(wrongChannel.code).toBe("CHANNEL_ACCESS_FORBIDDEN");

    const dedicated = buildContactConversationForbiddenError({
      tenantId: "tecfag",
      session: makePrincipal("tecfag"),
      targetConv: {
        id: "conv-wa-corp",
        queueState: "automacao",
        operatorId: null,
        whatsappConnectionId: null,
        mainChannel: "whatsapp",
      },
      preferredConnectionId: "conn-baileys-1",
    });
    expect(dedicated.code).toBe("DEDICATED_CONNECTION_FORBIDDEN");
  });

  test("garante isolamento multi-tenant nas queries de triagem em contacts.ts e conversations.ts", () => {
    const contactsApi = read("src/routes/api/contacts.ts");
    expect(contactsApi).toContain("eq(agentFlowStates.tenantId, tenantId)");
    expect(contactsApi).toContain("latestTriageState");
    expect(contactsApi).toContain("projectIndustrialMonitoring");

    const contactConvApi = read("src/routes/api/contacts/$contactId/conversations.ts");
    expect(contactConvApi).toContain("eq(agentFlowStates.tenantId, tenantId)");
    expect(contactConvApi).toContain("buildContactConversationForbiddenError");
    expect(contactConvApi).toContain("projectIndustrialMonitoring");
  });
});
