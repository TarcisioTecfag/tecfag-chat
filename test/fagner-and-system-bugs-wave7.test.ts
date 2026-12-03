import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { detectTriageQualityFlags } from "../src/lib/mcp/valem-tecfag-mcp-triage-tools";
import { resolveCommercialLinePromotionForApproval } from "../src/lib/triage/industrial-approval-store";
import { prepareMachineDecision } from "../src/lib/triage/industrial-decisor";
import {
  isAutomatedBotOrUraMessage,
  isSitePostHandoffStatusOrCourtesyMessage,
} from "../src/lib/triage/industrial-policy";
import {
  classifySweepPendingBucket,
  isActuallyTransferredSweepFlow,
} from "../src/lib/triage/sdr-sweep";
import { getDefaultIndustrialCatalog } from "../src/lib/triage/tecfag-default-catalog";
import { isPhotoGroundedInContext } from "../src/lib/valentina/knowledge-service";

describe("Wave 7 — 5 Bugs Técnicos da Auditoria 03/12 00h – 13h53", () => {
  test("W7.1 (Marcelo Molinari / Pet Shop Avenida / Pricila Lima): URA e auto-resposta de férias silenciadas no webhook gravam lastIgnoredUraMessageId e não geram falso limbo awaiting_ai", () => {
    expect(
      isAutomatedBotOrUraMessage({
        phone: "553588858080",
        text: "\u200EMaster Pão . Marcelo agradece seu contato. Como podemos ajudar?",
      }),
    ).toBe(true);
    expect(
      isAutomatedBotOrUraMessage({
        phone: "5519974041235",
        text: "Olá! Estarei de férias no período de 23/11 a 07/12, retornando normalmente às atividades no dia 08/12.",
      }),
    ).toBe(true);

    // No sweep, tanto via lastIgnoredUraMessageId quanto via conteúdo URA não entra em awaiting_ai
    expect(
      classifySweepPendingBucket({
        monitoringState: "collecting",
        currentStep: "Em Qualificação",
        lastMessageId: "msg-ura-1",
        lastIgnoredUraMessageId: "msg-ura-1",
        lastMessageSender: "client",
        lastMessageContent: "Mensagem qualquer",
      }),
    ).toBe("skip_closed_informative");

    expect(
      classifySweepPendingBucket({
        monitoringState: "collecting",
        currentStep: "Em Qualificação",
        contactPhone: "5519974041235",
        lastMessageSender: "client",
        lastMessageContent:
          "Olá! Estarei de férias no período de 23/11 a 07/12, retornando normalmente às atividades no dia 08/12.",
      }),
    ).toBe("skip_closed_informative");

    // Na auditoria em lote, não emite flag falsa awaiting_ai_reply
    const flags = detectTriageQualityFlags({
      monitoringState: "collecting",
      handoffIssue: null,
      outcome: "in_progress",
      queueState: "automacao",
      metrics: {
        totalMessages: 2,
        clientMessages: 1,
        aiMessages: 1,
        humanAgentMessages: 0,
        firstClientAt: "2026-12-03T13:12:03.000Z",
        firstAiReplyAt: "2026-12-03T13:11:58.000Z",
        firstResponseSeconds: null,
        lastMessageAt: "2026-12-03T13:12:03.000Z",
        lastMessageSender: "client",
        waitingMinutes: 223,
      },
      fieldsPercentage: 0,
      linkedDealsCount: 1,
      hasTargetFunnel: false,
      lastMessageIsIgnoredUra: true,
    });
    expect(flags).not.toContain("awaiting_ai_reply");

    const inboundSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/whatsapp/inbound.ts"),
      "utf8",
    );
    expect(inboundSrc).toContain("lastIgnoredUraMessageId: messageId");
  });

  test("W7.2 (Paulo Ricardo Ramos / Beto Montenegro / Cleider): multi-categoria não zera candidatos e linha comercial preenchida promove destino sem cair em Análise e revisão humana", () => {
    const defaultCatalog = getDefaultIndustrialCatalog();
    const settings = {
      version: 1 as const,
      catalog: defaultCatalog,
      blockedFamilies: [],
      destinations: {},
    };

    // Beto Montenegro ("Envasadora e rotuladora") e Cleider ("Máquina para envasar e selar geladinho")
    // não zeram mais os candidatos por exigir 1 única máquina com ambas as categorias no nome
    const prepBeto = prepareMachineDecision(settings, 1, {
      interest: "Envasadora e rotuladora",
      application: "Doce de leite pastoso",
      production: "300 litros",
      customerContext: "Beto Montenegro",
    });
    expect(prepBeto.decision).toBeNull();
    expect(prepBeto.candidates.length).toBeGreaterThan(0);

    const prepCleider = prepareMachineDecision(settings, 1, {
      interest: "Máquina para envasar e selar geladinho (referência: seladora manual)",
      application: "Geladinho em sachê",
      production: "3 unidades a cada 4 segundos",
      customerContext: "Cleider",
    });
    expect(prepCleider.decision).toBeNull();
    expect(prepCleider.candidates.length).toBeGreaterThan(0);

    // Promoção de linha comercial na aprovação SDR (Paulo Ricardo -> Personnalité, Cleider -> Máquinas)
    const pauloPromo = resolveCommercialLinePromotionForApproval({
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
        catalogRevision: 1,
      },
      hitlClassification: { line: "Personnalité", method: "catalog_match" },
    });
    expect(pauloPromo.promotedLine).toBe("PERSONNALITE");
    expect(pauloPromo.effectiveRoute.targetFunnel).toBe("Personnalité");
    expect(pauloPromo.effectiveRoute.subflow).toBe("PERSONNALITE");
    expect(pauloPromo.effectiveRoute.needsReview).toBe(false);
    expect(pauloPromo.modelSelectionPending).toBe(true);

    // Bloqueios reais (ambiguous_line_conflict, resale_or_tender, not_offered) continuam em revisão!
    const conflictPromo = resolveCommercialLinePromotionForApproval({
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
        confidence: 0.9,
        method: "vertex_catalog_line",
        reason: "ambiguous_line_conflict",
        catalogRevision: 1,
      },
      hitlClassification: { line: "Semi", method: "route_fallback" },
    });
    expect(conflictPromo.promotedLine).toBeNull();
  });

  test("W7.3 (Rejane Silveira / Tallita): pergunta de previsão pós-handoff no Site não reabre ciclo e cancelamento benigno de contexto não gera erro fatal no SdrEngine", () => {
    expect(isSitePostHandoffStatusOrCourtesyMessage("Tem uma previsão de retorno?")).toBe(true);
    expect(
      isSitePostHandoffStatusOrCourtesyMessage("Quando alguém vai me chamar no WhatsApp?"),
    ).toBe(true);
    expect(isSitePostHandoffStatusOrCourtesyMessage("Obrigada!")).toBe(true);
    // Nova demanda real continua reabrindo normalmente
    expect(
      isSitePostHandoffStatusOrCourtesyMessage("Quero orçamento de uma seladora a vácuo DZ400"),
    ).toBe(false);

    const siteAdapterSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/livechat/site-industrial-adapter.ts"),
      "utf8",
    );
    expect(siteAdapterSrc).toContain("isSitePostHandoffStatusOrCourtesyMessage");
    expect(siteAdapterSrc).toContain("isRecentWhatsappHandoff");

    const sdrSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/valentina/sdr-engine.ts"),
      "utf8",
    );
    expect(sdrSrc).toContain("isBenignContextCancellation");
  });

  test("W7.4 (STEFANO / TDM100P): histórico anterior e resposta do bot fundamentada destravam foto explícita de máquina da campanha", () => {
    const sdrSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/valentina/sdr-engine.ts"),
      "utf8",
    );
    expect(sdrSrc).toContain("hasExplicitMachineModelCode(priorConversationHistoryText)");
    expect(sdrSrc).toContain("photoCampaignHistoryContext");

    // Foto real TDM100P é considerada fundamentada quando o histórico anterior cita TDM100P
    expect(
      isPhotoGroundedInContext(
        {
          displayName: "Dosadora com Balança Eletrônica de Bancada para Pós TDM100P",
          sku: "TDM100P",
          compactModel: "tdm100p",
          aliasKeys: ["tdm100p"],
        },
        "Fagner (SDR): Vocês já compraram a TDM100P com a gente na Black Friday.",
      ),
    ).toBe(true);
  });

  test("W7.5 (sdr-sweep): fechamentos sem transferência (Sem interesse / Sem Transferência / Informativo) não inflam transferredCount e disparos frios são separados", () => {
    expect(
      isActuallyTransferredSweepFlow({
        outcome: "completed",
        monitoringState: "closed",
        hasResolvedOperator: false,
        currentStep: "Encerrado (Sem interesse)",
      }),
    ).toBe(false);

    expect(
      isActuallyTransferredSweepFlow({
        outcome: "completed",
        monitoringState: "closed",
        hasResolvedOperator: false,
        currentStep: "Concluído (Sem Transferência)",
      }),
    ).toBe(false);

    expect(
      isActuallyTransferredSweepFlow({
        outcome: "transferred",
        monitoringState: "transferred",
        hasResolvedOperator: true,
        currentStep: "Concluído",
      }),
    ).toBe(true);

    const sweepSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/triage/sdr-sweep.ts"),
      "utf8",
    );
    expect(sweepSrc).toContain("closedWithoutTransferCount");
    expect(sweepSrc).toContain("outboundColdCount");
    expect(sweepSrc).toContain(".limit(2500)");
  });
});
