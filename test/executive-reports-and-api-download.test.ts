import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import type { AuthSession } from "../src/lib/auth-session";
import { normalizeGroupPermissions } from "../src/lib/rbac";
import {
  canAccessExecutiveReport,
  getAllowedCrmReportIds,
  getCrmReportsCatalog,
} from "../src/lib/crm/reports-service";
import {
  buildExecutiveReportFilename,
  buildExecutiveWorkbookBuffer,
  computeBusinessSecondsBetween,
  computeMedian,
  computePercentile,
  formatDurationPtBr,
  sanitizeSafeXlsxText,
  signReportDownloadToken,
  verifyReportDownloadToken,
} from "../src/lib/crm/excel-report-kit";
import {
  generatePostTransferSlaCsvString,
  generatePostTransferSlaJsonString,
  generatePostTransferSlaXlsxBuffer,
  type PostTransferSlaDataset,
} from "../src/lib/crm/reports/post-transfer-sla-report";
import {
  generateTriageFunnelHitlCsvString,
  generateTriageFunnelHitlJsonString,
  generateTriageFunnelHitlXlsxBuffer,
  type TriageFunnelHitlDataset,
} from "../src/lib/crm/reports/triage-funnel-hitl-report";
import {
  generateMarketingAttributionRoiCsvString,
  generateMarketingAttributionRoiJsonString,
  generateMarketingAttributionRoiXlsxBuffer,
  type MarketingAttributionRoiDataset,
} from "../src/lib/crm/reports/marketing-attribution-roi-report";
import {
  generateQualityNpsRecurrencesCsvString,
  generateQualityNpsRecurrencesJsonString,
  generateQualityNpsRecurrencesXlsxBuffer,
  type QualityNpsRecurrencesDataset,
} from "../src/lib/crm/reports/quality-nps-recurrences-report";
import {
  generateStalledPipelineFollowupCsvString,
  generateStalledPipelineFollowupJsonString,
  generateStalledPipelineFollowupXlsxBuffer,
  type StalledPipelineFollowupDataset,
} from "../src/lib/crm/reports/stalled-pipeline-followup-report";
import { ALL_SYSTEM_REPORT_IDS, isValidSystemReportId } from "../src/lib/crm/reports/report-hub";
import { MCP_TOOLS } from "../src/lib/mcp/valem-tecfag-mcp-core";
import { HEAVY_MCP_TOOLS } from "../src/lib/mcp/mcp-guard";
import {
  executeReportMcpTool,
  REPORT_MCP_TOOLS,
} from "../src/lib/mcp/valem-tecfag-mcp-report-tools";

function makeGranularSession(flags: {
  role?: "admin" | "operator";
  canAccessQuality?: boolean;
  canAccessSla?: boolean;
  canAccessAudits?: boolean;
  canAccessMarketingAudit?: boolean;
  canAccessSdr?: boolean;
  canAccessRodizio?: boolean;
  canExportDeals?: boolean;
  canViewAllDeals?: boolean;
  canViewAllChats?: boolean;
}): AuthSession {
  const perms = normalizeGroupPermissions(null);
  perms.valentina.canAccessRodizio = flags.canAccessRodizio ?? false;
  perms.valentina.canManageRodizio = false;
  perms.valentina.canAccessSdr = flags.canAccessSdr ?? false;
  perms.valentina.canManageSdr = false;
  perms.analytics.canAccessSla = flags.canAccessSla ?? false;
  perms.analytics.canAccessQuality = flags.canAccessQuality ?? false;
  perms.monitor.canAccessAudits = flags.canAccessAudits ?? false;
  perms.monitor.canAccessMarketingAudit = flags.canAccessMarketingAudit ?? false;
  perms.crm.canExportDeals = flags.canExportDeals ?? false;
  perms.crm.canViewAllDeals = flags.canViewAllDeals ?? false;
  perms.chat.canViewAllChats = flags.canViewAllChats ?? false;
  return {
    token: "tok",
    tenantId: "tecfag",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    operator: {
      id: "op-1",
      name: "Operador",
      email: "op@tecfag.com.br",
      role: flags.role ?? "operator",
      sector: "Comercial",
      groupId: "grp-1",
      avatar: null,
      status: "online",
      isActive: true,
    },
    accessGroup: null,
    permissions: perms,
  } as unknown as AuthSession;
}

describe("excel-report-kit — horário comercial BRT, estatísticas, token HMAC assinado e ExcelJS", () => {
  test("calcula segundos em horário comercial BRT (seg-sex 08:00-18:00) corretamente", () => {
    // Mesmo dia útil: 09:00 BRT (12:00Z) até 09:12 BRT (12:12Z) = 720s
    const start1 = Date.parse("2026-11-25T12:00:00.000Z"); // quarta 09:00 BRT
    const end1 = Date.parse("2026-11-25T12:12:00.000Z"); // quarta 09:12 BRT
    expect(computeBusinessSecondsBetween(start1, end1)).toBe(720);

    // Transferência fora de expediente: quarta 20:00 BRT (23:00Z) até quinta 08:05 BRT (11:05Z) = 300s (5 min)
    const start2 = Date.parse("2026-11-25T23:00:00.000Z");
    const end2 = Date.parse("2026-11-26T11:05:00.000Z");
    expect(computeBusinessSecondsBetween(start2, end2)).toBe(300);

    // Fim de semana: sexta 17:50 BRT (20:50Z) até segunda 08:10 BRT (11:10Z) = 20 min = 1200s
    const start3 = Date.parse("2026-11-27T20:50:00.000Z"); // sexta 17:50 BRT
    const end3 = Date.parse("2026-11-30T11:10:00.000Z"); // segunda 08:10 BRT
    expect(computeBusinessSecondsBetween(start3, end3)).toBe(1200);

    // Invertido = 0
    expect(computeBusinessSecondsBetween(end1, start1)).toBe(0);
  });

  test("formata durações, mediana, percentil, nome de arquivo e sanitiza formula injection", () => {
    expect(formatDurationPtBr(null)).toBe("—");
    expect(formatDurationPtBr(42)).toBe("42s");
    expect(formatDurationPtBr(750)).toBe("12m 30s");
    expect(formatDurationPtBr(8_100)).toBe("2h 15m");
    expect(formatDurationPtBr(97_200)).toBe("1d 3h");

    expect(computeMedian([10, 30, 20])).toBe(20);
    expect(computeMedian([10, 20, 30, 40])).toBe(25);
    expect(computeMedian([])).toBeNull();
    expect(computePercentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);

    expect(sanitizeSafeXlsxText("=SUM(A1:A9)")).toBe("'=SUM(A1:A9)");
    expect(sanitizeSafeXlsxText("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(sanitizeSafeXlsxText("Normal")).toBe("Normal");

    const fn = buildExecutiveReportFilename(
      "sla_pos_transferencia_h0",
      "tecfag",
      "xlsx",
      "2026-11-01",
      "2026-11-30",
      new Date("2026-12-09T13:00:00.000Z"),
    );
    expect(fn).toBe("relatorio_sla_pos_transferencia_h0_tecfag_2026-11-01_a_2026-11-30_1000.xlsx");
  });

  test("assina e valida token HMAC-SHA256 de download (rejeita assinatura adulterada e expirado)", () => {
    const nowMs = Date.parse("2026-12-09T13:00:00.000Z");
    const signed = signReportDownloadToken({
      tenantId: "tecfag",
      reportId: "post_transfer_sla",
      format: "xlsx",
      filters: { dateFrom: "2026-11-01", dateTo: "2026-11-30" },
      actorName: "MCP Export",
      ttlSeconds: 900,
      nowMs,
    });

    expect(signed.token).toContain(".");
    expect(signed.expiresInSeconds).toBe(900);

    // Token válido dentro do TTL
    const ok = verifyReportDownloadToken(signed.token, nowMs + 60_000);
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.payload.tenantId).toBe("tecfag");
      expect(ok.payload.reportId).toBe("post_transfer_sla");
      expect(ok.payload.format).toBe("xlsx");
      expect(ok.payload.filters).toEqual({ dateFrom: "2026-11-01", dateTo: "2026-11-30" });
    }

    // Token expirado
    const expired = verifyReportDownloadToken(signed.token, nowMs + 901_000);
    expect(expired.valid).toBe(false);

    // Assinatura adulterada
    const [b64Payload, sig] = signed.token.split(".");
    const tamperedSig = `${b64Payload}.${sig.slice(0, -2)}AA`;
    expect(verifyReportDownloadToken(tamperedSig, nowMs + 10_000).valid).toBe(false);

    // Payload adulterado (tentativa de troca de tenant para valem!)
    const forgedPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        tenantId: "valem",
        reportId: "post_transfer_sla",
        format: "xlsx",
        filters: {},
        actorName: "Attacker",
        iat: Math.floor(nowMs / 1000),
        exp: Math.floor(nowMs / 1000) + 900,
      }),
    ).toString("base64url");
    expect(verifyReportDownloadToken(`${forgedPayload}.${sig}`, nowMs + 10_000).valid).toBe(false);

    // Malformado
    expect(verifyReportDownloadToken("invalido", nowMs).valid).toBe(false);
    expect(verifyReportDownloadToken("", nowMs).valid).toBe(false);
  });

  test("buildExecutiveWorkbookBuffer cria arquivo ExcelJS legível com KPIs, hyperlinks e proteção anti-formula", async () => {
    const buffer = await buildExecutiveWorkbookBuffer({
      creator: "Teste Automático",
      sheets: [
        {
          name: "Resumo Teste",
          tabColorArgb: "FF1D4ED8",
          bannerTitle: "RELATÓRIO EXECUTIVO DE TESTE",
          bannerSubtitle: "Tenant: tecfag · Período: Nov/2026",
          guideText: "Como ler esta aba: exemplo de teste.",
          kpis: [
            { label: "TOTAL", value: 42, sublabel: "Registros" },
            { label: "CRÍTICO", value: 5, sublabel: "h=0" },
          ],
          sections: [
            {
              title: "1. TABELA DE EXEMPLO",
              enableAutoFilter: true,
              columns: [
                { header: "Cliente", width: 24 },
                { header: "Valor", width: 16, align: "right", numFmt: "R$ #,##0.00" },
                { header: "Link", width: 32 },
              ],
              rows: [
                [
                  '=HYPERLINK("http://evil")',
                  1500.5,
                  {
                    text: "https://chat.tecfag.com.br/crm?dealId=1",
                    hyperlink: "https://chat.tecfag.com.br/crm?dealId=1",
                  },
                ],
              ],
            },
          ],
        },
      ],
    });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.getWorksheet("Resumo Teste")!;
    expect(ws).toBeTruthy();
    expect(ws.autoFilter).toBeTruthy();
    expect(String(ws.getCell("A1").value)).toBe("RELATÓRIO EXECUTIVO DE TESTE");

    let foundSanitizedFormula = false;
    let foundHyperlink = false;
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        if (typeof cell.value === "string" && cell.value.startsWith("'=HYPERLINK")) {
          foundSanitizedFormula = true;
        }
        if (
          typeof cell.value === "object" &&
          cell.value !== null &&
          "hyperlink" in cell.value &&
          (cell.value as { hyperlink?: string }).hyperlink === "https://chat.tecfag.com.br/crm?dealId=1"
        ) {
          foundHyperlink = true;
        }
      });
    });
    expect(foundSanitizedFormula).toBe(true);
    expect(foundHyperlink).toBe(true);
  });
});

describe("5 Novos Relatórios Executivos — geração real ExcelJS (.xlsx), CSV e JSON", () => {
  test("#1 post_transfer_sla gera workbook Excel com 4 abas, fila h=0, CSV e JSON", async () => {
    const dataset: PostTransferSlaDataset = {
      tenantId: "tecfag",
      companyName: "Tecfag",
      aiPersonaName: "Fagner",
      periodLabel: "01/11/2026 a 30/11/2026",
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      generatedAtIso: "2026-12-09T13:00:00.000Z",
      generatedAtBrt: "09/12/2026 10:00:00",
      summary: {
        totalTransfers: 2,
        respondedCount: 1,
        respondedPct: 50,
        h0Count: 1,
        h0Pct: 50,
        sla15mCount: 1,
        sla15mPct: 100,
        sla60mPct: 100,
        medianBusinessSec: 420,
        p90BusinessSec: 420,
        metaExpiringH0Count: 1,
        metaExpiredH0Count: 0,
        distinctOperators: 2,
        distinctSectors: 2,
      },
      byOperator: [
        {
          operatorId: "op-diana",
          operatorName: "Diana Vieira",
          sectorKey: "personalite",
          sectorLabel: "Personnalité",
          totalTransfers: 1,
          respondedCount: 0,
          h0Count: 1,
          h0Pct: 100,
          sla15mCount: 0,
          sla15mPct: 0,
          medianBusinessSec: null,
          avgBusinessSec: null,
          p90BusinessSec: null,
          maxBusinessSec: null,
          metaExpiredH0Count: 0,
        },
      ],
      bySector: [
        {
          sectorKey: "personalite",
          sectorLabel: "Personnalité",
          totalTransfers: 1,
          respondedCount: 0,
          h0Count: 1,
          h0Pct: 100,
          sla15mPct: 0,
          medianBusinessSec: null,
        },
      ],
      byDay: [
        {
          dateBrt: "25/11/2026",
          dateYmd: "2026-11-25",
          totalTransfers: 2,
          respondedCount: 1,
          h0Count: 1,
          h0Pct: 50,
          sla15mPct: 100,
          medianBusinessSec: 420,
        },
      ],
      h0Records: [
        {
          transfer: {
            id: "tr-h0",
            transferredAtIso: "2026-11-25T14:00:00.000Z",
            transferredAtBrt: "25/11/2026 11:00:00",
            dateBrt: "25/11/2026",
            timeBrt: "11:00:00",
            clientName: "Lead No Vácuo",
            phone: "5511999990001",
            phoneFormatted: "+55 (11) 99999-0001",
            companyName: "Empresa Vácuo Ltda",
            document: "",
            machineOfInterest: "Envasadora Automática",
            machineLine: "Personnalité",
            targetOperatorId: "op-diana",
            targetOperatorName: "Diana Vieira",
            targetOperatorEmail: "diana@tecfag.com.br",
            targetSectorKey: "personalite",
            targetSectorLabel: "Personnalité",
            targetFunnel: "Personnalité",
            approvedByOperatorId: "op-sdr",
            approvedByName: "Camila SDR",
            sourceKind: "sdr_panel_approval",
            sourceKindLabel: "Aprovação Painel SDR",
            channel: "whatsapp_official",
            channelLabel: "WhatsApp Oficial",
            currentQueueState: "meus",
            currentQueueStateLabel: "Em Atendimento",
            currentOperatorName: "Diana Vieira",
            dealId: "deal-h0",
            dealTitle: "Empresa Vácuo",
            dealSource: "Google Ads",
            dealCampaign: "LP Personnalité",
            dealPipelineName: "Personnalité",
            dealStageName: "Qualificação",
            dealStatus: "open",
            dealStatusLabel: "Em andamento",
            dealUrl: "https://chat.tecfag.com.br/crm?dealId=deal-h0",
            conversationId: "conv-h0",
            conversationUrl: "https://chat.tecfag.com.br/chats?conversationId=conv-h0",
            triageFlowId: "flow-h0",
            triageUrl: "https://chat.tecfag.com.br/ia?tab=sdr&flowId=flow-h0",
            dealValue: 45000,
          },
          responded: false,
          firstHumanReplyAtIso: null,
          firstHumanReplyAtBrt: "Sem resposta (h=0)",
          firstHumanReplyBy: "—",
          calendarResponseSeconds: null,
          businessResponseSeconds: null,
          waitSecondsUntilNow: 10_800,
          businessWaitSecondsUntilNow: 7_200,
          slaBand: "h0_unanswered",
          slaBandLabel: "h=0 (Sem Resposta)",
          metaWindowStatus: "expiring_4h",
          metaWindowLabel: "Expirando (2h rest.)",
          metaHoursRemaining: 2,
        },
      ],
      records: [],
      availableSectors: [],
      availableOperators: [],
    };
    dataset.records = [...dataset.h0Records];

    const buf = await generatePostTransferSlaXlsxBuffer(dataset, "Gestor");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Resumo Executivo",
      "Sem Resposta (h=0)",
      "Todos os Transferidos",
      "Evolução Diária SLA",
    ]);

    const csv = generatePostTransferSlaCsvString(dataset);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Lead No Vácuo");
    expect(csv).toContain("h=0 (Sem Resposta)");

    const json = JSON.parse(generatePostTransferSlaJsonString(dataset, "Gestor"));
    expect(json.report).toBe("post_transfer_sla");
    expect(json.summary.h0Count).toBe(1);
  });

  test("#2 triage_funnel_hitl gera workbook Excel com 4 abas, assertividade HITL, CSV e JSON", async () => {
    const dataset: TriageFunnelHitlDataset = {
      tenantId: "tecfag",
      companyName: "Tecfag",
      aiPersonaName: "Fagner",
      periodLabel: "01/11/2026 a 30/11/2026",
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      generatedAtIso: "2026-12-09T13:00:00.000Z",
      generatedAtBrt: "09/12/2026 10:00:00",
      summary: {
        totalEngagedSessions: 10,
        outboundColdExcluded: 4,
        transferredCount: 6,
        transferRatePct: 60,
        awaitingApprovalCount: 1,
        collectingCount: 1,
        autoClosedNonLeadCount: 1,
        abandonedCount: 1,
        siteSessionsCount: 3,
        siteToWhatsappBridgeCount: 2,
        avgFieldsCompletionPct: 82.5,
        hitlReviewedCount: 5,
        hitlSectorAccuracyPct: 100,
        hitlLineAccuracyPct: 80,
        hitlOperatorAccuracyPct: 80,
        hitlFullMatchCount: 4,
        hitlSdrPullCount: 1,
      },
      byBucket: [{ bucketKey: "transferred", label: "Transferido ao Comercial", count: 6, sharePct: 60 }],
      byTargetFunnel: [{ funnel: "Máquinas", count: 6, transferred: 5, sharePct: 60 }],
      byCloseReason: [{ reason: "Currículo / Vaga", count: 1, sharePct: 100 }],
      byDay: [
        {
          dateBrt: "25/11/2026",
          dateYmd: "2026-11-25",
          engaged: 5,
          transferred: 3,
          autoClosed: 1,
          abandoned: 1,
          transferRatePct: 60,
        },
      ],
      hitlRows: [
        {
          flowId: "fl-1",
          startedAtIso: "2026-11-25T13:00:00.000Z",
          startedAtBrt: "25/11/2026 10:00:00",
          dateBrt: "25/11/2026",
          completedAtBrt: "25/11/2026 10:15:00",
          clientName: "João Triado",
          phone: "+55 (14) 99999-1111",
          companyName: "Indústria X",
          channel: "whatsapp_official",
          channelLabel: "WhatsApp Oficial",
          isSiteToWhatsappBridge: false,
          bucket: "transferred",
          bucketLabel: "Transferido ao Comercial",
          outcomeRaw: "transferred",
          currentStep: "done",
          closeReason: "",
          machineOfInterest: "Seladora a Vácuo",
          line: "Semi",
          targetFunnel: "Máquinas",
          targetOperatorName: "Beatriz Ribeiro",
          fieldsCompletionPct: 100,
          hasHitlReview: true,
          approvedByName: "Camila SDR",
          aiSuggestedSector: "Máquinas",
          sdrApprovedSector: "Máquinas",
          aiSuggestedLine: "Semi",
          sdrApprovedLine: "Semi",
          aiSuggestedOperator: "Beatriz Ribeiro",
          sdrApprovedOperator: "Beatriz Ribeiro",
          sectorMatched: true,
          lineMatched: true,
          operatorMatched: true,
          hitlVerdict: "100% Acertou IA",
          conversationId: "conv-1",
          dealId: "deal-1",
          conversationUrl: "https://chat.tecfag.com.br/chats?conversationId=conv-1",
          dealUrl: "https://chat.tecfag.com.br/crm?dealId=deal-1",
          triageUrl: "https://chat.tecfag.com.br/ia?tab=sdr&flowId=fl-1",
        },
      ],
      sessions: [],
    };
    dataset.sessions = [...dataset.hitlRows];

    const buf = await generateTriageFunnelHitlXlsxBuffer(dataset, "Gestor");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Resumo Executivo",
      "Assertividade HITL",
      "Sessões Detalhadas",
      "Descartes & Evolução Diária",
    ]);
    expect(String(wb.getWorksheet("Resumo Executivo")!.getCell("A1").value)).toContain("FAGNER");

    const csv = generateTriageFunnelHitlCsvString(dataset);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("100% Acertou IA");

    const json = JSON.parse(generateTriageFunnelHitlJsonString(dataset, "Gestor"));
    expect(json.report).toBe("triage_funnel_hitl");
    expect(json.summary.hitlSectorAccuracyPct).toBe(100);
  });

  test("#4 marketing_attribution_roi gera workbook Excel com 4 abas, Fonte × Campanha × R$, CSV e JSON", async () => {
    const dataset: MarketingAttributionRoiDataset = {
      tenantId: "tecfag",
      companyName: "Tecfag",
      aiPersonaName: "Fagner",
      periodLabel: "01/11/2026 a 30/11/2026",
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      generatedAtIso: "2026-12-09T13:00:00.000Z",
      generatedAtBrt: "09/12/2026 10:00:00",
      summary: {
        totalDeals: 2,
        openCount: 1,
        openValue: 50_000,
        wonCount: 1,
        wonValue: 85_000,
        lostCount: 0,
        lostValue: 0,
        conversionPct: 50,
        avgWonTicket: 85_000,
        semiCount: 1,
        personnaliteCount: 1,
        withProposalCount: 2,
        distinctSources: 1,
        distinctCampaigns: 1,
        attributionAuditsTotal: 3,
        attributionAutoMerged: 2,
      },
      bySource: [
        {
          source: "Google Ads",
          totalDeals: 2,
          semiCount: 1,
          personnaliteCount: 1,
          wonCount: 1,
          wonValue: 85_000,
          openValue: 50_000,
          lostCount: 0,
          conversionPct: 50,
          avgWonTicket: 85_000,
        },
      ],
      byCampaign: [
        {
          source: "Google Ads",
          campaign: "LP Personnalité Q4",
          totalDeals: 2,
          semiCount: 1,
          personnaliteCount: 1,
          withProposalCount: 2,
          openCount: 1,
          openValue: 50_000,
          wonCount: 1,
          wonValue: 85_000,
          lostCount: 0,
          lostValue: 0,
          conversionPct: 50,
          avgWonTicket: 85_000,
          topMachine: "Envasadora Rotativa",
        },
      ],
      byAttributionAudit: [{ status: "auto_merged", direction: "rd_to_wa", count: 2 }],
      deals: [
        {
          dealId: "deal-mkt-1",
          createdAtBrt: "10/11/2026 09:00:00",
          title: "Indústria Alfa - Envasadora",
          clientName: "Carlos Silva",
          phone: "+55 (11) 98888-7777",
          companyName: "Indústria Alfa",
          source: "Google Ads",
          campaign: "LP Personnalité Q4",
          utmSource: "google",
          utmMedium: "cpc",
          utmCampaign: "personnalite_q4",
          pipelineName: "Personnalité",
          stageName: "Ganho",
          status: "won",
          statusLabel: "Ganho",
          value: 85_000,
          machineLine: "Personnalité",
          machineOfInterest: "Envasadora Rotativa",
          proposalsCount: 1,
          operatorName: "Diana Vieira",
          lossReason: "",
          dealUrl: "https://chat.tecfag.com.br/crm?dealId=deal-mkt-1",
          conversationUrl: "https://chat.tecfag.com.br/chats?conversationId=conv-mkt-1",
        },
      ],
      availablePipelines: [],
      availableSources: ["Google Ads"],
      availableCampaigns: ["LP Personnalité Q4"],
    };

    const buf = await generateMarketingAttributionRoiXlsxBuffer(dataset, "Gestor");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Resumo Executivo",
      "Por Campanha & Fonte",
      "Base de Leads & Atribuição",
      "Auditoria MKT & Duplicidades",
    ]);

    const csv = generateMarketingAttributionRoiCsvString(dataset);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("LP Personnalité Q4");

    const json = JSON.parse(generateMarketingAttributionRoiJsonString(dataset, "Gestor"));
    expect(json.report).toBe("marketing_attribution_roi");
    expect(json.summary.wonValue).toBe(85_000);
  });

  test("#5 quality_nps_recurrences gera workbook Excel com 4 abas, NPS, Matriz Máquina × Recorrência e Peças", async () => {
    const dataset: QualityNpsRecurrencesDataset = {
      tenantId: "tecfag",
      companyName: "Tecfag",
      aiPersonaName: "Fagner",
      periodLabel: "01/11/2026 a 30/11/2026",
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      generatedAtIso: "2026-12-09T13:00:00.000Z",
      generatedAtBrt: "09/12/2026 10:00:00",
      summary: {
        totalAudited: 2,
        withNativeNps: 2,
        npsIndex: 0,
        avgNps: 7.5,
        avgQa: 84,
        promotersCount: 1,
        passivesCount: 0,
        detractorsCount: 1,
        promotersPct: 50,
        detractorsPct: 50,
        resolvedPct: 50,
        longGapCount: 1,
        detractorsSeenCount: 1,
        missingPartsSignalsTotal: 1,
        missingPartsOpenCount: 1,
      },
      byOperator: [
        {
          operatorId: "op-sup-1",
          operatorName: "Raiane Aguiar",
          sectorName: "Suporte Técnico",
          auditedCount: 2,
          withNpsCount: 2,
          npsIndex: 0,
          avgNps: 7.5,
          avgQa: 84,
          promoters: 1,
          passives: 0,
          detractors: 1,
          resolvedPct: 50,
          longGapCount: 1,
        },
      ],
      byCategory: [{ categoryLabel: "Falha de Selagem / Resistência", count: 1, sharePct: 100, avgNps: 5 }],
      machineRecurrenceMatrix: [
        {
          machineModel: "DZ-400",
          categoryLabel: "Falha de Selagem / Resistência",
          count: 1,
          avgNps: 5,
          resolvedPct: 0,
        },
      ],
      missingPartsRanking: [
        {
          partDisplay: "Resistência de Selagem 400mm",
          partType: "peca",
          machineModel: "DZ-400",
          occurrences: 1,
          distinctClients: 1,
          openCount: 1,
          sentToPurchasingCount: 0,
          restockedCount: 0,
        },
      ],
      missingPartsOccurrences: [
        {
          signalId: "sig-1",
          detectedAtBrt: "20/11/2026 15:00:00",
          partNameRaw: "Resistência 400mm",
          partType: "peca",
          machineModel: "DZ-400",
          clientName: "Padaria Central",
          operatorName: "Raiane Aguiar",
          status: "open",
          statusLabel: "Aberta",
          confidence: 95,
          evidenceQuote: "Estamos sem resistência 400mm em estoque",
          conversationUrl: "https://chat.tecfag.com.br/chats?conversationId=conv-q1",
        },
      ],
      audits: [
        {
          auditId: "aud-1",
          conversationId: "conv-q1",
          eventDateBrt: "20/11/2026 15:00:00",
          clientName: "Padaria Central",
          phone: "+55 (14) 98888-0001",
          operatorId: "op-sup-1",
          operatorName: "Raiane Aguiar",
          sectorId: "sec-sup",
          sectorName: "Suporte Técnico",
          auditProfile: "suporte_tecnico",
          npsScore: 5,
          npsBand: "detractor",
          npsBandLabel: "Detrator (0–6)",
          qaScore: 76,
          sentiment: "negativo",
          issueResolved: false,
          recurrenceCategoryLabel: "Falha de Selagem / Resistência",
          recurrenceSubtheme: "Resistência queimada",
          machineModel: "DZ-400",
          hasMissingPart: true,
          frictionFlags: "long_gap, falta_peca",
          managerAckStatus: "Visto",
          summary: "Cliente aguardou peça em falta.",
          actionableInsight: "Repor estoque mínimo de resistência DZ-400.",
          conversationUrl: "https://chat.tecfag.com.br/chats?conversationId=conv-q1",
        },
      ],
      availableSectors: [],
      availableOperators: [],
    };

    const buf = await generateQualityNpsRecurrencesXlsxBuffer(dataset, "Gestor");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Resumo Executivo",
      "Atendimentos Auditados",
      "Matriz Máquina × Recorrência",
      "Peças Faltantes",
    ]);

    const csv = generateQualityNpsRecurrencesCsvString(dataset);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("DZ-400");

    const json = JSON.parse(generateQualityNpsRecurrencesJsonString(dataset, "Gestor"));
    expect(json.report).toBe("quality_nps_recurrences");
    expect(json.summary.missingPartsOpenCount).toBe(1);
  });

  test("#6 stalled_pipeline_followup gera workbook Excel com 4 abas, valor em risco, tarefas atrasadas, CSV e JSON", async () => {
    const dataset: StalledPipelineFollowupDataset = {
      tenantId: "tecfag",
      companyName: "Tecfag",
      aiPersonaName: "Fagner",
      periodLabel: "01/11/2026 a 30/11/2026",
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      minStalledDays: 7,
      generatedAtIso: "2026-12-09T13:00:00.000Z",
      generatedAtBrt: "09/12/2026 10:00:00",
      summary: {
        totalOpenDeals: 3,
        totalOpenValue: 120_000,
        stalledDealsCount: 1,
        stalledPct: 33.3,
        stalledValue: 65_000,
        noFutureTaskCount: 1,
        noFutureTaskPct: 33.3,
        overdueTasksTotal: 1,
        completedTasksInPeriod: 8,
        avgDaysStalled: 18.5,
      },
      byAgingBand: [
        { bandKey: "16_30d", label: "16–30 dias (Parado)", dealsCount: 1, value: 65_000, sharePct: 33.3 },
      ],
      byOperator: [
        {
          operatorId: "op-1",
          operatorName: "Beatriz Ribeiro",
          sectorName: "Máquinas",
          openDealsCount: 3,
          openValue: 120_000,
          stalledDealsCount: 1,
          stalledPct: 33.3,
          stalledValue: 65_000,
          noFutureTaskCount: 1,
          overdueTasksCount: 1,
          completedTasksInPeriod: 8,
          avgDaysStalled: 18.5,
        },
      ],
      byStage: [
        {
          pipelineName: "Máquinas",
          stageName: "Proposta Enviada",
          openDealsCount: 2,
          stalledDealsCount: 1,
          stalledValue: 65_000,
          noFutureTaskPct: 50,
          avgDaysStalled: 18.5,
        },
      ],
      stalledDeals: [
        {
          dealId: "deal-stalled-1",
          title: "Frigorífico Sul - Seladora",
          clientName: "Marcos",
          phone: "+55 (51) 99999-3333",
          companyName: "Frigorífico Sul",
          pipelineId: "pipe-1",
          pipelineName: "Máquinas",
          stageName: "Proposta Enviada",
          coolingDaysLimit: 7,
          operatorId: "op-1",
          operatorName: "Beatriz Ribeiro",
          sectorName: "Máquinas",
          value: 65_000,
          source: "Meta Ads",
          campaign: "Seladoras Q4",
          createdAtBrt: "01/11/2026 10:00:00",
          lastActivityAtBrt: "15/11/2026 10:00:00",
          daysStalled: 24,
          agingBand: "16_30d",
          agingBandLabel: "16–30 dias (Parado)",
          isStalled: true,
          pendingTasksCount: 1,
          overdueTasksCount: 1,
          nextTaskDueBrt: "Sem tarefa futura",
          hasFutureTask: false,
          dealUrl: "https://chat.tecfag.com.br/crm?dealId=deal-stalled-1",
          conversationUrl: "https://chat.tecfag.com.br/chats?conversationId=conv-stalled-1",
        },
      ],
      allOpenDeals: [],
      overdueTasks: [
        {
          taskId: "task-1",
          origin: "crm_activity",
          title: "Cobrar retorno da proposta",
          type: "call",
          dueDateBrt: "20/11/2026 14:00:00",
          daysOverdue: 19,
          operatorName: "Beatriz Ribeiro",
          dealId: "deal-stalled-1",
          dealTitle: "Frigorífico Sul - Seladora",
          clientName: "Marcos",
          dealUrl: "https://chat.tecfag.com.br/crm?dealId=deal-stalled-1",
        },
      ],
      availablePipelines: [],
      availableOperators: [],
    };
    dataset.allOpenDeals = [...dataset.stalledDeals];

    const buf = await generateStalledPipelineFollowupXlsxBuffer(dataset, "Gestor");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Resumo Executivo",
      "Cards Parados",
      "Tarefas Atrasadas",
      "Gargalos por Etapa",
    ]);

    const csv = generateStalledPipelineFollowupCsvString(dataset);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Frigorífico Sul");

    const json = JSON.parse(generateStalledPipelineFollowupJsonString(dataset, "Gestor"));
    expect(json.report).toBe("stalled_pipeline_followup");
    expect(json.summary.stalledValue).toBe(65_000);
  });
});

describe("RBAC Granular, Catálogo 8 Relatórios, MCP Tools e Isolamento Client Bundle", () => {
  test("ALL_SYSTEM_REPORT_IDS contém exatamente os 8 relatórios oficiais", () => {
    expect(ALL_SYSTEM_REPORT_IDS).toHaveLength(8);
    for (const id of ALL_SYSTEM_REPORT_IDS) {
      expect(isValidSystemReportId(id)).toBe(true);
    }
    expect(isValidSystemReportId("inexistente")).toBe(false);
    expect(getCrmReportsCatalog("tecfag").map((r) => r.id)).toEqual([...ALL_SYSTEM_REPORT_IDS]);
  });

  test("RBAC granular respeita cada domínio de permissão individualmente", () => {
    const qualityOnly = makeGranularSession({ canAccessQuality: true });
    expect(canAccessExecutiveReport(qualityOnly, "quality_nps_recurrences")).toBe(true);
    expect(canAccessExecutiveReport(qualityOnly, "marketing_attribution_roi")).toBe(false);
    expect(getAllowedCrmReportIds(qualityOnly)).toEqual(["quality_nps_recurrences"]);

    const mktOnly = makeGranularSession({ canAccessMarketingAudit: true });
    expect(canAccessExecutiveReport(mktOnly, "marketing_attribution_roi")).toBe(true);
    expect(getAllowedCrmReportIds(mktOnly)).toEqual(["marketing_attribution_roi"]);

    const slaOnly = makeGranularSession({ canAccessSla: true });
    expect(canAccessExecutiveReport(slaOnly, "post_transfer_sla")).toBe(true);
    expect(getAllowedCrmReportIds(slaOnly)).toEqual(["post_transfer_sla"]);

    const sdrOnly = makeGranularSession({ canAccessSdr: true });
    expect(canAccessExecutiveReport(sdrOnly, "triage_funnel_hitl")).toBe(true);
    expect(getAllowedCrmReportIds(sdrOnly)).toEqual(["triage_funnel_hitl"]);
  });

  test("MCP registra list_system_reports e export_system_report como leitura e marca export_system_report como heavy", async () => {
    expect(REPORT_MCP_TOOLS.map((t) => t.name)).toEqual([
      "list_system_reports",
      "export_system_report",
    ]);

    const listTool = MCP_TOOLS.find((t) => t.name === "list_system_reports");
    const exportTool = MCP_TOOLS.find((t) => t.name === "export_system_report");
    expect(listTool?.access).toBe("read");
    expect(exportTool?.access).toBe("read");
    expect(HEAVY_MCP_TOOLS.has("export_system_report")).toBe(true);

    // Execução direta do list_system_reports (multi-tenant dinâmico)
    const tecfagParsed = (await executeReportMcpTool({
      toolName: "list_system_reports",
      args: {},
      tenantId: "tecfag",
      actorName: "Chave Teste",
    })) as {
      totalReports: number;
      reports: Array<{ id: string; title: string }>;
      howToDownload: { viaMcp: string; viaRestApiV1: string };
    };
    expect(tecfagParsed.totalReports).toBe(8);
    expect(tecfagParsed.reports[2].title).toContain("Fagner");
    expect(tecfagParsed.howToDownload.viaRestApiV1).toContain(
      "/api/v1/reports/{reportId}/download",
    );

    const valemParsed = (await executeReportMcpTool({
      toolName: "list_system_reports",
      args: {},
      tenantId: "valem",
      actorName: "Chave Valem",
    })) as {
      totalReports: number;
      reports: Array<{ id: string; title: string }>;
    };
    expect(valemParsed.reports[2].title).toContain("Valentina");
    expect(valemParsed.reports[2].title).not.toContain("Fagner");
  });

  test("CrmReportsModal e CrmExecutiveReportPanel nunca importam runtime de excel-report-kit (evita vazar node:crypto no bundle cliente)", () => {
    const clientFiles = [
      "src/components/crm/CrmReportsModal.tsx",
      "src/components/crm/CrmExecutiveReportPanel.tsx",
    ];
    for (const rel of clientFiles) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      // Qualquer import de excel-report-kit em arquivo client DEVE ser `import type`
      const badRuntimeImport = /import\s+(?!type\b)[^;]*from\s+["'][^"']*excel-report-kit["']/;
      expect(src).not.toMatch(badRuntimeImport);
    }
  });
});
