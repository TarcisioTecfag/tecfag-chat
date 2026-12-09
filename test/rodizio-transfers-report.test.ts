import { describe, expect, test } from "bun:test";
import ExcelJS from "exceljs";
import type { AuthSession } from "../src/lib/auth-session";
import { normalizeGroupPermissions } from "../src/lib/rbac";
import {
  canAccessAnyCrmReport,
  canAccessRodizioTransfersReport,
  getAllowedCrmReportIds,
  getCrmReportsCatalog,
} from "../src/lib/crm/reports-service";
import {
  buildRodizioTransfersReportFilename,
  cleanApprovalActorName,
  consolidateTransferCandidates,
  formatPhoneBrReadable,
  generateRodizioTransfersCsvString,
  generateRodizioTransfersJsonString,
  generateRodizioTransfersXlsxBuffer,
  resolveOperatorDisplaySector,
  resolveReportPublicOrigin,
  resolveReportTimeWindow,
  type RawTransferCandidate,
  type RodizioTransfersReportDataset,
} from "../src/lib/crm/rodizio-transfers-report-service";

function makeSession(overrides: {
  role?: "admin" | "operator";
  canAccessRodizio?: boolean;
  canManageRodizio?: boolean;
  canExportDeals?: boolean;
  canViewAllChats?: boolean;
  canViewAllDeals?: boolean;
}): AuthSession {
  const perms = normalizeGroupPermissions(null);
  perms.valentina.canAccessRodizio = overrides.canAccessRodizio ?? false;
  perms.valentina.canManageRodizio = overrides.canManageRodizio ?? false;
  perms.valentina.canAccessSdr = false;
  perms.valentina.canManageSdr = false;
  perms.analytics.canAccessSla = false;
  perms.analytics.canAccessQuality = false;
  perms.monitor.canAccessAudits = false;
  perms.monitor.canAccessMarketingAudit = false;
  perms.crm.canExportDeals = overrides.canExportDeals ?? false;
  perms.chat.canViewAllChats = overrides.canViewAllChats ?? false;
  perms.crm.canViewAllDeals = overrides.canViewAllDeals ?? false;

  return {
    token: "tok-test",
    tenantId: "tecfag",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    operator: {
      id: "op-test",
      name: "Operador Teste",
      email: "teste@empresa.com",
      role: overrides.role ?? "operator",
      sector: "SDR",
      groupId: "grp-1",
      avatar: null,
      status: "online",
      isActive: true,
    },
    accessGroup: null,
    permissions: perms,
  } as unknown as AuthSession;
}

function makeSampleDataset(): RodizioTransfersReportDataset {
  return {
    tenantId: "tecfag",
    companyName: "Tecfag Máquinas",
    aiPersonaName: "Fagner",
    periodLabel: "01/11/2026 a 30/11/2026",
    dateFrom: "2026-11-01",
    dateTo: "2026-11-30",
    transferScope: "sdr_and_panel",
    strictSdrPolicy: true,
    appOrigin: "https://chat.tecfag.com.br",
    generatedAtIso: "2026-12-09T13:00:00.000Z",
    generatedAtBrt: "09/12/2026 10:00:00",
    summary: {
      totalTransfers: 3,
      uniqueLeads: 3,
      distinctOperators: 3,
      distinctSectors: 3,
      distinctApprovers: 2,
      viaPanelApproval: 2,
      viaDirectSdr: 1,
      viaOther: 0,
      currentlyInAttendance: 1,
      currentlyFinalized: 2,
      currentlyQueueOrBot: 0,
      withDealCount: 3,
      withDealPct: 100,
      withMachineCount: 2,
      withMachinePct: 66.7,
      withCompanyCount: 3,
      xlsxAllowed: true,
      xlsxMaxRows: 50_000,
    },
    byOperator: [
      {
        operatorId: "op-diana",
        operatorName: "Diana Vieira",
        operatorEmail: "diana@tecfag.com.br",
        sectorKey: "personalite",
        sectorLabel: "Personnalité",
        rodizioStatus: "Participando",
        isInFlow: true,
        totalTransfers: 1,
        uniqueLeads: 1,
        viaPanelApproval: 1,
        viaDirectSdr: 0,
        viaOther: 0,
        currentlyInAttendance: 0,
        currentlyFinalized: 1,
        withDealCount: 1,
        withMachineCount: 1,
        compensation: 0,
        sharePct: 33.3,
      },
      {
        operatorId: "op-beatriz",
        operatorName: "Beatriz Ribeiro",
        operatorEmail: "beatriz@tecfag.com.br",
        sectorKey: "maquinas",
        sectorLabel: "Máquinas",
        rodizioStatus: "Participando",
        isInFlow: true,
        totalTransfers: 1,
        uniqueLeads: 1,
        viaPanelApproval: 1,
        viaDirectSdr: 0,
        viaOther: 0,
        currentlyInAttendance: 1,
        currentlyFinalized: 0,
        withDealCount: 1,
        withMachineCount: 1,
        compensation: 0,
        sharePct: 33.3,
      },
      {
        operatorId: "op-raiane",
        operatorName: "Raiane Aguiar",
        operatorEmail: "raiane@tecfag.com.br",
        sectorKey: "suporte_tecnico",
        sectorLabel: "Suporte Técnico",
        rodizioStatus: "Participando",
        isInFlow: true,
        totalTransfers: 1,
        uniqueLeads: 1,
        viaPanelApproval: 0,
        viaDirectSdr: 1,
        viaOther: 0,
        currentlyInAttendance: 0,
        currentlyFinalized: 1,
        withDealCount: 1,
        withMachineCount: 0,
        compensation: 0,
        sharePct: 33.3,
      },
    ],
    bySector: [
      {
        sectorKey: "personalite",
        sectorLabel: "Personnalité",
        operatorCount: 1,
        totalTransfers: 1,
        uniqueLeads: 1,
        sharePct: 33.3,
      },
      {
        sectorKey: "maquinas",
        sectorLabel: "Máquinas",
        operatorCount: 1,
        totalTransfers: 1,
        uniqueLeads: 1,
        sharePct: 33.3,
      },
      {
        sectorKey: "suporte_tecnico",
        sectorLabel: "Suporte Técnico",
        operatorCount: 1,
        totalTransfers: 1,
        uniqueLeads: 1,
        sharePct: 33.3,
      },
    ],
    byApprover: [
      {
        approverId: "op-sdr-1",
        approverName: "Camila SDR",
        totalTransfers: 2,
        uniqueLeads: 2,
        viaPanelApproval: 2,
        viaDirectSdr: 0,
        sharePct: 66.7,
        topTargetSector: "Personnalité",
      },
      {
        approverId: "op-sdr-2",
        approverName: "Lucas SDR",
        totalTransfers: 1,
        uniqueLeads: 1,
        viaPanelApproval: 0,
        viaDirectSdr: 1,
        sharePct: 33.3,
        topTargetSector: "Suporte Técnico",
      },
    ],
    byDay: [
      {
        dateBrt: "25/11/2026",
        dateYmd: "2026-11-25",
        weekdayPt: "Quarta-feira",
        totalTransfers: 2,
        uniqueLeads: 2,
        viaPanelApproval: 2,
        viaDirectSdr: 0,
        viaOther: 0,
        sectorsCount: 2,
        operatorsCount: 2,
        topOperatorLabel: "Diana Vieira (1)",
        topSectorLabel: "Personnalité (1)",
        byOperator: [
          {
            operatorId: "op-diana",
            operatorName: "Diana Vieira",
            sectorKey: "personalite",
            sectorLabel: "Personnalité",
            count: 1,
          },
          {
            operatorId: "op-beatriz",
            operatorName: "Beatriz Ribeiro",
            sectorKey: "maquinas",
            sectorLabel: "Máquinas",
            count: 1,
          },
        ],
        operatorsBreakdownText: "Diana Vieira (1) · Beatriz Ribeiro (1)",
      },
      {
        dateBrt: "26/11/2026",
        dateYmd: "2026-11-26",
        weekdayPt: "Quinta-feira",
        totalTransfers: 1,
        uniqueLeads: 1,
        viaPanelApproval: 0,
        viaDirectSdr: 1,
        viaOther: 0,
        sectorsCount: 1,
        operatorsCount: 1,
        topOperatorLabel: "Raiane Aguiar (1)",
        topSectorLabel: "Suporte Técnico (1)",
        byOperator: [
          {
            operatorId: "op-raiane",
            operatorName: "Raiane Aguiar",
            sectorKey: "suporte_tecnico",
            sectorLabel: "Suporte Técnico",
            count: 1,
          },
        ],
        operatorsBreakdownText: "Raiane Aguiar (1)",
      },
    ],
    transfers: [
      {
        id: "tr-1",
        transferredAtIso: "2026-11-25T14:30:00.000Z",
        transferredAtBrt: "25/11/2026 11:30:00",
        dateBrt: "2026-11-25",
        timeBrt: "11:30:00",
        clientName: "Carlos Alberto",
        phone: "5511999998888",
        phoneFormatted: "+55 (11) 99999-8888",
        companyName: "Indústria Alfa Ltda",
        document: "12.345.678/0001-99",
        machineOfInterest: "Envasadora Rotativa 8 Bicos",
        machineLine: "Personnalité",
        targetOperatorId: "op-diana",
        targetOperatorName: "Diana Vieira",
        targetOperatorEmail: "diana@tecfag.com.br",
        targetSectorKey: "personalite",
        targetSectorLabel: "Personnalité",
        targetFunnel: "Personnalité",
        approvedByOperatorId: "op-sdr-1",
        approvedByName: "Camila SDR",
        sourceKind: "sdr_panel_approval",
        sourceKindLabel: "Aprovação Painel SDR",
        channel: "whatsapp_official",
        channelLabel: "WhatsApp Oficial",
        currentQueueState: "finalizados",
        currentQueueStateLabel: "Finalizado",
        currentOperatorName: "Diana Vieira",
        dealId: "deal-rd-1001",
        dealTitle: "Indústria Alfa - Envasadora",
        dealSource: "Busca Paga | google-rede-pesquisa",
        dealCampaign: "LP Tecfag Personnalité",
        dealPipelineName: "Personnalité",
        dealStageName: "Proposta Enviada",
        dealStatus: "open",
        dealStatusLabel: "Em andamento",
        dealUrl: "https://chat.tecfag.com.br/crm?dealId=deal-rd-1001",
        conversationId: "conv-1001",
        conversationUrl: "https://chat.tecfag.com.br/chats?conversationId=conv-1001",
        triageUrl: "https://chat.tecfag.com.br/ia/triagem?conversationId=conv-1001",
        contactId: "cont-1001",
        flowId: "flow-1001",
      },
      {
        id: "tr-2",
        transferredAtIso: "2026-11-25T16:00:00.000Z",
        transferredAtBrt: "25/11/2026 13:00:00",
        dateBrt: "2026-11-25",
        timeBrt: "13:00:00",
        clientName: "=HYPERLINK(\"http://evil\",\"Cliente Formula\")",
        phone: "5511988887777",
        phoneFormatted: "+55 (11) 98888-7777",
        companyName: "Embalagens Beta; S/A",
        document: "",
        machineOfInterest: "Seladora Contínua FR-900",
        machineLine: "Semi-Automática",
        targetOperatorId: "op-beatriz",
        targetOperatorName: "Beatriz Ribeiro",
        targetOperatorEmail: "beatriz@tecfag.com.br",
        targetSectorKey: "maquinas",
        targetSectorLabel: "Máquinas",
        targetFunnel: "Máquinas",
        approvedByOperatorId: "op-sdr-1",
        approvedByName: "Camila SDR",
        sourceKind: "sdr_panel_approval",
        sourceKindLabel: "Aprovação Painel SDR",
        channel: "whatsapp_official",
        channelLabel: "WhatsApp Oficial",
        currentQueueState: "meus",
        currentQueueStateLabel: "Em Atendimento",
        currentOperatorName: "Beatriz Ribeiro",
        dealId: "deal-2002",
        dealTitle: "Embalagens Beta - Seladora",
        dealSource: "Meta Ads",
        dealCampaign: "Black Friday Máquinas",
        dealPipelineName: "Máquinas",
        dealStageName: "Qualificação",
        dealStatus: "open",
        dealStatusLabel: "Em andamento",
        dealUrl: "https://chat.tecfag.com.br/crm?dealId=deal-2002",
        conversationId: "conv-2002",
        conversationUrl: "https://chat.tecfag.com.br/chats?conversationId=conv-2002",
        triageUrl: "https://chat.tecfag.com.br/ia/triagem?conversationId=conv-2002",
        contactId: "cont-2002",
        flowId: "flow-2002",
      },
      {
        id: "tr-3",
        transferredAtIso: "2026-11-26T15:15:00.000Z",
        transferredAtBrt: "26/11/2026 12:15:00",
        dateBrt: "2026-11-26",
        timeBrt: "12:15:00",
        clientName: "Mariana Souza",
        phone: "5531977776666",
        phoneFormatted: "+55 (31) 97777-6666",
        companyName: "Alimentos Gama",
        document: "",
        machineOfInterest: "",
        machineLine: "",
        targetOperatorId: "op-raiane",
        targetOperatorName: "Raiane Aguiar",
        targetOperatorEmail: "raiane@tecfag.com.br",
        targetSectorKey: "suporte_tecnico",
        targetSectorLabel: "Suporte Técnico",
        targetFunnel: "Suporte Técnico",
        approvedByOperatorId: "op-sdr-2",
        approvedByName: "Lucas SDR",
        sourceKind: "sdr_chat_transfer",
        sourceKindLabel: "Transferência SDR (Chat)",
        channel: "site",
        channelLabel: "Site (Live Chat)",
        currentQueueState: "finalizados",
        currentQueueStateLabel: "Finalizado",
        currentOperatorName: "Raiane Aguiar",
        dealId: "deal-3003",
        dealTitle: "Alimentos Gama - Suporte",
        dealSource: "Site Orgânico",
        dealCampaign: "SITE TECFAG",
        dealPipelineName: "Pós-Venda",
        dealStageName: "Atendimento Concluído",
        dealStatus: "won",
        dealStatusLabel: "Ganha",
        dealUrl: "https://chat.tecfag.com.br/crm?dealId=deal-3003",
        conversationId: "conv-3003",
        conversationUrl: "https://chat.tecfag.com.br/chats?conversationId=conv-3003",
        triageUrl: "",
        contactId: "cont-3003",
        flowId: "",
      },
    ],
  };
}

describe("rodizio-transfers-report-service — consolidação e helpers", () => {
  test("consolida eventos Flow + CRM + Chat da mesma transferência em 15 min sem dupla contagem e enriquecendo campos", () => {
    const baseMs = Date.parse("2026-11-25T14:30:00.000Z");
    const candidates: RawTransferCandidate[] = [
      {
        sourcePriority: 1,
        sourceKind: "sdr_panel_approval",
        transferredAtMs: baseMs,
        transferredAtIso: "2026-11-25T14:30:00.000Z",
        targetOperatorId: "op-diana",
        approvedByOperatorId: "op-sdr-1",
        approvedByName: "Camila SDR",
        dealId: "",
        conversationId: "conv-1",
        extraConversationId: "",
        contactId: "cont-1",
        flowId: "flow-1",
        clientName: "Carlos Alberto",
        phone: "5511999998888",
        companyName: "",
        document: "",
        machineOfInterest: "Envasadora Rotativa",
        machineLine: "Personnalité",
        targetFunnel: "Personnalité",
      },
      {
        sourcePriority: 2,
        sourceKind: "sdr_crm_transfer",
        transferredAtMs: baseMs + 45_000, // 45s depois
        transferredAtIso: "2026-11-25T14:30:45.000Z",
        targetOperatorId: "op-diana",
        approvedByOperatorId: "op-sdr-1",
        approvedByName: "Camila SDR",
        dealId: "deal-rd-999",
        conversationId: "conv-1",
        extraConversationId: "",
        contactId: "cont-1",
        flowId: "",
        clientName: "Carlos Alberto",
        phone: "5511999998888",
        companyName: "Indústria Alfa Ltda",
        document: "12345678000199",
        machineOfInterest: "",
        machineLine: "",
        targetFunnel: "Personnalité",
      },
      {
        sourcePriority: 3,
        sourceKind: "sdr_chat_transfer",
        transferredAtMs: baseMs + 60_000, // 1 min depois
        transferredAtIso: "2026-11-25T14:31:00.000Z",
        targetOperatorId: "op-diana",
        approvedByOperatorId: "op-sdr-1",
        approvedByName: "Camila SDR",
        dealId: "",
        conversationId: "conv-1",
        extraConversationId: "",
        contactId: "cont-1",
        flowId: "",
        clientName: "",
        phone: "",
        companyName: "",
        document: "",
        machineOfInterest: "",
        machineLine: "",
        targetFunnel: "",
      },
    ];

    const consolidated = consolidateTransferCandidates(candidates);
    expect(consolidated).toHaveLength(1);
    expect(consolidated[0].sourceKind).toBe("sdr_panel_approval");
    expect(consolidated[0].dealId).toBe("deal-rd-999");
    expect(consolidated[0].companyName).toBe("Indústria Alfa Ltda");
    expect(consolidated[0].machineOfInterest).toBe("Envasadora Rotativa");
    expect(consolidated[0].flowId).toBe("flow-1");
  });

  test("preserva transferências distintas do mesmo lead em dias diferentes ou para operadores diferentes", () => {
    const day1 = Date.parse("2026-11-05T14:00:00.000Z");
    const day2 = Date.parse("2026-11-25T14:00:00.000Z");

    const base: RawTransferCandidate = {
      sourcePriority: 1,
      sourceKind: "sdr_panel_approval",
      transferredAtMs: day1,
      transferredAtIso: "2026-11-05T14:00:00.000Z",
      targetOperatorId: "op-diana",
      approvedByOperatorId: "op-sdr-1",
      approvedByName: "Camila SDR",
      dealId: "deal-1",
      conversationId: "conv-1",
      extraConversationId: "",
      contactId: "cont-1",
      flowId: "flow-1",
      clientName: "Cliente Recorrente",
      phone: "5511999990000",
      companyName: "Empresa X",
      document: "",
      machineOfInterest: "Envasadora",
      machineLine: "Personnalité",
      targetFunnel: "Personnalité",
    };

    const consolidated = consolidateTransferCandidates([
      base,
      {
        ...base,
        transferredAtMs: day2,
        transferredAtIso: "2026-11-25T14:00:00.000Z",
        flowId: "flow-2",
      },
      {
        ...base,
        transferredAtMs: day2 + 60_000,
        transferredAtIso: "2026-11-25T14:01:00.000Z",
        targetOperatorId: "op-beatriz",
        flowId: "flow-3",
      },
    ]);

    expect(consolidated).toHaveLength(3);
  });

  test("resolveReportTimeWindow converte mês inteiro de novembro em BRT para UTC corretamente", () => {
    const win = resolveReportTimeWindow({
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
    });

    expect(win.dateFromYmd).toBe("2026-11-01");
    expect(win.dateToYmd).toBe("2026-11-30");
    expect(win.periodLabel).toBe("01/11/2026 a 30/11/2026");
    expect(win.startDate?.toISOString()).toBe("2026-11-01T03:00:00.000Z");
    expect(win.endDate?.toISOString()).toBe("2026-12-01T02:59:59.999Z");
  });

  test("resolveReportTimeWindow corrige automaticamente datas invertidas e suporta dia único e todo o histórico", () => {
    const swapped = resolveReportTimeWindow({
      dateFrom: "2026-11-30",
      dateTo: "2026-11-01",
    });
    expect(swapped.dateFromYmd).toBe("2026-11-01");
    expect(swapped.dateToYmd).toBe("2026-11-30");

    const single = resolveReportTimeWindow({
      dateFrom: "2026-11-20",
      dateTo: null,
    });
    expect(single.dateFromYmd).toBe("2026-11-20");
    expect(single.dateToYmd).toBe("2026-11-20");
    expect(single.periodLabel).toBe("20/11/2026");

    const allTime = resolveReportTimeWindow({ opDays: 3650 });
    expect(allTime.startDate).toBeNull();
    expect(allTime.endDate).toBeNull();
    expect(allTime.periodLabel).toBe("Todo o histórico");
  });

  test("resolveOperatorDisplaySector diferencia corretamente Personnalité, Máquinas, Pós-Venda e Suporte Técnico", () => {
    expect(
      resolveOperatorDisplaySector({
        name: "Diana Vieira",
        dbSectorName: "Personnalité",
        rawArea: "personalite",
      }),
    ).toEqual({ key: "personalite", label: "Personnalité" });

    expect(
      resolveOperatorDisplaySector({
        name: "Beatriz Ribeiro",
        dbSectorName: "Máquinas",
        rawArea: "maquinas",
      }),
    ).toEqual({ key: "maquinas", label: "Máquinas" });

    expect(
      resolveOperatorDisplaySector({
        name: "Raiane Aguiar",
        dbSectorName: "Pós Venda",
        rawArea: "pos venda",
        allowedSubflows: ["assistencia_tecnica"],
      }),
    ).toEqual({ key: "suporte_tecnico", label: "Suporte Técnico" });

    expect(
      resolveOperatorDisplaySector({
        name: "Operador Projetos",
        dbSectorName: "Projetos",
        rawArea: "projetos",
      }),
    ).toEqual({ key: "projetos", label: "Projetos" });
  });

  test("formata telefones brasileiros, limpa nome de aprovador e resolve public origin com segurança", () => {
    expect(formatPhoneBrReadable("5511999998888")).toBe("+55 (11) 99999-8888");
    expect(formatPhoneBrReadable("551133334444")).toBe("+55 (11) 3333-4444");
    expect(formatPhoneBrReadable("11988887777")).toBe("(11) 98888-7777");

    expect(cleanApprovalActorName("Camila Silva (Painel SDR)")).toBe("Camila Silva");
    expect(cleanApprovalActorName("Painel SDR")).toBe("Painel SDR");

    const req = new Request("http://internal:3000/api/crm/reports/rodizio-transfers/export", {
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "app.tecfag.com.br",
      },
    });
    expect(resolveReportPublicOrigin(req)).toBe("https://app.tecfag.com.br");
    expect(resolveReportPublicOrigin(undefined, "https://chat.valem.com.br/")).toBe(
      "https://chat.valem.com.br",
    );

    expect(
      buildRodizioTransfersReportFilename("tecfag", "xlsx", "2026-11-01", "2026-11-30"),
    ).toMatch(/^relatorio_transferencias_rodizio_tecfag_2026-11-01_a_2026-11-30_\d{4}\.xlsx$/);
  });
});

describe("rodizio-transfers-report-service — geração ExcelJS, CSV e JSON", () => {
  test("gera workbook Excel (.xlsx) válido com 4 abas, links clicáveis, AutoFilter e fórmulas", async () => {
    const dataset = makeSampleDataset();
    const buffer = await generateRodizioTransfersXlsxBuffer(dataset, "Gestor Teste");
    expect(buffer.byteLength).toBeGreaterThan(5_000);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);

    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      "Resumo Executivo",
      "Transferências Detalhadas",
      "Por SDR Aprovador",
      "Evolução Diária",
    ]);

    // 1. Aba Resumo Executivo
    const wsResumo = wb.getWorksheet("Resumo Executivo")!;
    expect(String(wsResumo.getCell("A1").value)).toContain("RELATÓRIO DE TRANSFERÊNCIAS DO RODÍZIO");
    expect(String(wsResumo.getCell("A1").value)).toContain("Fagner");
    // Verifica que existem fórmulas SUM no resumo
    let sumFormulasCount = 0;
    wsResumo.eachRow((row) => {
      row.eachCell((cell) => {
        if (
          typeof cell.value === "object" &&
          cell.value !== null &&
          "formula" in cell.value &&
          String((cell.value as { formula: string }).formula).startsWith("SUM(")
        ) {
          sumFormulasCount += 1;
        }
      });
    });
    expect(sumFormulasCount).toBeGreaterThanOrEqual(4);

    // 2. Aba Transferências Detalhadas
    const wsDetail = wb.getWorksheet("Transferências Detalhadas")!;
    expect(wsDetail.autoFilter).toBeTruthy();

    // Linha 4 é cabeçalho da tabela detalhada
    const headers: string[] = [];
    wsDetail.getRow(4).eachCell((cell) => {
      headers.push(String(cell.value ?? ""));
    });
    expect(headers).toContain("Cliente");
    expect(headers).toContain("Telefone");
    expect(headers).toContain("Empresa");
    expect(headers).toContain("Máquina de Interesse");
    expect(headers).toContain("Operador Destino");
    expect(headers).toContain("Setor do Operador");
    expect(headers).toContain("SDR que Aprovou / Transferiu");
    expect(headers).toContain("Fonte");
    expect(headers).toContain("Campanha");
    expect(headers).toContain("Link do Card");
    expect(headers).toContain("Link da Conversa");

    // Linha 5 = primeiro registro (Carlos Alberto -> Diana Vieira)
    const linkCardCol = headers.indexOf("Link do Card") + 1;
    const linkConvCol = headers.indexOf("Link da Conversa") + 1;
    const clientCol = headers.indexOf("Cliente") + 1;
    const sourceCol = headers.indexOf("Fonte") + 1;
    const campaignCol = headers.indexOf("Campanha") + 1;

    expect(String(wsDetail.getRow(5).getCell(sourceCol).value ?? "")).toBe(
      "Busca Paga | google-rede-pesquisa",
    );
    expect(String(wsDetail.getRow(5).getCell(campaignCol).value ?? "")).toBe(
      "LP Tecfag Personnalité",
    );

    const dealLinkCell = wsDetail.getRow(5).getCell(linkCardCol).value as {
      text?: string;
      hyperlink?: string;
    };
    expect(dealLinkCell.text).toBe("https://chat.tecfag.com.br/crm?dealId=deal-rd-1001");
    expect(dealLinkCell.hyperlink).toBe("https://chat.tecfag.com.br/crm?dealId=deal-rd-1001");

    const convLinkCell = wsDetail.getRow(5).getCell(linkConvCol).value as {
      text?: string;
      hyperlink?: string;
    };
    expect(convLinkCell.text).toBe("https://chat.tecfag.com.br/chats?conversationId=conv-1001");
    expect(convLinkCell.hyperlink).toBe("https://chat.tecfag.com.br/chats?conversationId=conv-1001");

    // Linha 6 = cliente com tentativa de formula injection deve estar sanitizado com apóstrofo
    const sanitizedClientVal = String(wsDetail.getRow(6).getCell(clientCol).value ?? "");
    expect(sanitizedClientVal.startsWith("'=")).toBe(true);

    // 3. Abas Por SDR Aprovador e Evolução Diária por Operador populadas
    const wsApprovers = wb.getWorksheet("Por SDR Aprovador")!;
    expect(wsApprovers.rowCount).toBeGreaterThanOrEqual(6);

    const wsDaily = wb.getWorksheet("Evolução Diária")!;
    expect(String(wsDaily.getCell("A3").value)).toContain("Como ler esta aba:");
    expect(String(wsDaily.getCell("A5").value)).toContain("1. MATRIZ DIÁRIA POR OPERADOR DESTINO");

    // Linha 6 = setores agrupados; Linha 7 = operadores na matriz (Diana, Beatriz, Raiane)
    const dailyOpHeaders: string[] = [];
    wsDaily.getRow(7).eachCell((cell) => {
      dailyOpHeaders.push(String(cell.value ?? ""));
    });
    expect(dailyOpHeaders).toContain("Data (BRT)");
    expect(dailyOpHeaders).toContain("Total do Dia");
    expect(dailyOpHeaders).toContain("Diana Vieira");
    expect(dailyOpHeaders).toContain("Beatriz Ribeiro");
    expect(dailyOpHeaders).toContain("Raiane Aguiar");

    // Verifica que existem fórmulas SUM e AVERAGE na matriz diária + Bloco 2 consolidado
    let dailySumCount = 0;
    let dailyAvgCount = 0;
    let foundSummaryBlock = false;
    wsDaily.eachRow((row) => {
      row.eachCell((cell) => {
        if (typeof cell.value === "string" && cell.value.includes("2. RESUMO CONSOLIDADO POR DIA")) {
          foundSummaryBlock = true;
        }
        if (typeof cell.value === "object" && cell.value !== null && "formula" in cell.value) {
          const f = String((cell.value as { formula: string }).formula);
          if (f.startsWith("SUM(")) dailySumCount += 1;
          if (f.startsWith("AVERAGE(")) dailyAvgCount += 1;
        }
      });
    });
    expect(dailySumCount).toBeGreaterThanOrEqual(6);
    expect(dailyAvgCount).toBeGreaterThanOrEqual(4);
    expect(foundSummaryBlock).toBe(true);
  });

  test("gera workbook Excel (.xlsx) válido mesmo quando não há transferências no período", async () => {
    const empty = makeSampleDataset();
    empty.transfers = [];
    empty.byDay = [];
    empty.byOperator = [];
    empty.bySector = [];
    empty.byApprover = [];
    empty.summary.totalTransfers = 0;
    empty.summary.uniqueLeads = 0;

    const buffer = await generateRodizioTransfersXlsxBuffer(empty, "Gestor Teste");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);

    const wsDaily = wb.getWorksheet("Evolução Diária")!;
    expect(String(wsDaily.getCell("A8").value)).toContain("Nenhuma transferência encontrada");
  });

  test("bloqueia geração .xlsx quando excede limite seguro de linhas", async () => {
    const dataset = makeSampleDataset();
    dataset.summary.xlsxAllowed = false;
    dataset.summary.totalTransfers = 60_000;
    await expect(
      generateRodizioTransfersXlsxBuffer(dataset, "Gestor Teste"),
    ).rejects.toThrow("acima do limite seguro");
  });

  test("gera CSV com BOM UTF-8, delimitador ponto-e-vírgula e todas as URLs completas", () => {
    const dataset = makeSampleDataset();
    const csv = generateRodizioTransfersCsvString(dataset);
    expect(csv.startsWith("\uFEFF")).toBe(true);

    const lines = csv.replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines).toHaveLength(4); // 1 header + 3 transferências
    expect(lines[0]).toContain("Máquina de Interesse");
    expect(lines[0]).toContain("Link do Card");
    expect(lines[0]).toContain("Link da Conversa");
    expect(lines[0]).toContain("SDR que Aprovou / Transferiu");
    expect(lines[0]).toContain(";Fonte;Campanha;");
    expect(lines[1]).toContain("https://chat.tecfag.com.br/crm?dealId=deal-rd-1001");
    expect(lines[1]).toContain("Busca Paga | google-rede-pesquisa");
    expect(lines[1]).toContain("LP Tecfag Personnalité");
    expect(lines[1]).toContain("Diana Vieira");
    expect(lines[1]).toContain("Personnalité");
    expect(lines[2]).toContain('"Embalagens Beta; S/A"');
  });

  test("gera JSON estruturado completo com agregações e lista de transferências", () => {
    const dataset = makeSampleDataset();
    const raw = generateRodizioTransfersJsonString(dataset, "Gestor Teste");
    const parsed = JSON.parse(raw);
    expect(parsed.report).toBe("rodizio_transfers");
    expect(parsed.generatedBy).toBe("Gestor Teste");
    expect(parsed.summary.totalTransfers).toBe(3);
    expect(parsed.byOperator).toHaveLength(3);
    expect(parsed.bySector).toHaveLength(3);
    expect(parsed.byApprover).toHaveLength(2);
    expect(parsed.transfers).toHaveLength(3);
  });
});

describe("reports-service — catálogo com 8 relatórios e controle de acesso RBAC", () => {
  test("catálogo de relatórios expõe os 8 relatórios com persona dinâmica por tenant", () => {
    const tecfagCatalog = getCrmReportsCatalog("tecfag");
    expect(tecfagCatalog.map((r) => r.id)).toEqual([
      "conversations_full_history",
      "deals_full_export",
      "rodizio_transfers",
      "post_transfer_sla",
      "triage_funnel_hitl",
      "marketing_attribution_roi",
      "quality_nps_recurrences",
      "stalled_pipeline_followup",
    ]);
    expect(tecfagCatalog[2].title).toContain("Fagner");
    expect(tecfagCatalog[2].title).not.toContain("Valentina");
    expect(tecfagCatalog[4].title).toContain("Fagner");
    expect(tecfagCatalog[4].title).not.toContain("Valentina");

    const valemCatalog = getCrmReportsCatalog("valem");
    expect(valemCatalog[2].title).toContain("Valentina");
    expect(valemCatalog[2].title).not.toContain("Fagner");
    expect(valemCatalog[4].title).toContain("Valentina");
    expect(valemCatalog[4].title).not.toContain("Fagner");
  });

  test("RBAC concede acesso ao bloco de Rodízio/SLA/Triagem para quem tem acesso ao Rodízio sem abrir conversas nem negociações", () => {
    const rodizioUser = makeSession({ canAccessRodizio: true });
    expect(canAccessRodizioTransfersReport(rodizioUser)).toBe(true);
    expect(canAccessAnyCrmReport(rodizioUser)).toBe(true);
    expect(getAllowedCrmReportIds(rodizioUser)).toEqual([
      "rodizio_transfers",
      "post_transfer_sla",
      "triage_funnel_hitl",
    ]);

    const adminUser = makeSession({ role: "admin" });
    expect(getAllowedCrmReportIds(adminUser)).toEqual([
      "conversations_full_history",
      "deals_full_export",
      "rodizio_transfers",
      "post_transfer_sla",
      "triage_funnel_hitl",
      "marketing_attribution_roi",
      "quality_nps_recurrences",
      "stalled_pipeline_followup",
    ]);

    const restrictedUser = makeSession({});
    expect(canAccessRodizioTransfersReport(restrictedUser)).toBe(false);
    expect(canAccessAnyCrmReport(restrictedUser)).toBe(false);
    expect(getAllowedCrmReportIds(restrictedUser)).toEqual([]);
  });
});
