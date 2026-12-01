import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  formatSitePartialWhatsappFallbackReason,
  resolveSitePartialRescueContext,
} from "../src/lib/livechat/site-partial-rescue";
import {
  DEFAULT_MID_TRIAGE_TEMPLATE_NAME,
  DEFAULT_SITE_ABANDONMENT_FALLBACK_TEMPLATE_NAME,
  resolveSiteMidTriageTemplateCandidates,
} from "../src/lib/livechat/site-mid-triage-whatsapp";
import {
  assessIndustrialReadiness,
  computeIndustrialTriageProgress,
} from "../src/lib/triage/industrial-policy";
import { projectIndustrialMonitoring } from "../src/lib/triage/industrial-monitor";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const readRepoFile = (relPath: string) => fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");

describe("Resgate Parcial de Abandono do Site — Ponte WhatsApp Automática + Fallback Honesto + Badges SDR/Site", () => {
  it("1. Preserva subfluxo e campos faltantes reais no abandono do Site (casos reais Carlos Milani e Inaryelle)", () => {
    const carlosData = {
      "NOME COMPLETO": { value: "Carlos Milani", status: "filled" as const },
      EMAIL: { value: "carlosalbertomilani@terra.com.br", status: "filled" as const },
      TELEFONE: { value: "5511974474999", status: "filled" as const },
      "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora com impressão", status: "filled" as const },
      "SETOR / FUNIL DE DESTINO": { value: "Máquinas", status: "filled" as const },
    };
    const carlosCtx = resolveSitePartialRescueContext(
      {
        subflow: "MAQUINAS",
        funnelStage: "maquinas",
        targetFunnel: "Máquinas",
        missingFields: ["document", "application", "production"],
      },
      carlosData,
    );
    expect(carlosCtx.hasRealInterest).toBe(true);
    expect(carlosCtx.routeForWhatsapp?.subflow).toBe("MAQUINAS");
    expect(carlosCtx.routeForFallbackApproval.subflow).toBe("MAQUINAS");
    expect(carlosCtx.routeForFallbackApproval.reason).toBe("site_partial_abandonment");
    expect(carlosCtx.routeForFallbackApproval.needsReview).toBe(true);
    expect(carlosCtx.missingFields).toEqual(["document", "application", "production"]);

    // Nunca finge 100% concluído no fallback de aprovação
    const readiness = assessIndustrialReadiness(carlosCtx.routeForFallbackApproval, carlosData);
    expect(readiness.ready).toBe(false);
    expect(readiness.action).toBe("review");
    expect(readiness.missing).toEqual(["document", "application", "production"]);

    const progress = computeIndustrialTriageProgress({
      subflow: carlosCtx.routeForFallbackApproval.subflow,
      funnelStage: carlosCtx.routeForFallbackApproval.funnelStage,
      targetFunnel: carlosCtx.routeForFallbackApproval.targetFunnel,
      collectedData: carlosData,
      isCompleted: false,
    });
    expect(progress.percentage).toBeLessThan(100);
    expect(progress.filledCount).toBe(3);
    expect(progress.totalCount).toBe(7);

    // Caso Inaryelle (Peças) sem meta.missingFields salvo: calcula automaticamente o campo faltante
    const inaryelleData = {
      "NOME COMPLETO": { value: "Inaryelle Costa Akazzo Calçados", status: "filled" as const },
      EMPRESA: { value: "Akazzo Calçados", status: "filled" as const },
      TELEFONE: { value: "553799060929", status: "filled" as const },
      "MÁQUINA / PEÇA / INTERESSE": { value: "Contra Faca FX800", status: "filled" as const },
    };
    const inaryelleCtx = resolveSitePartialRescueContext({ subflow: "PECAS" }, inaryelleData);
    expect(inaryelleCtx.hasRealInterest).toBe(true);
    expect(inaryelleCtx.routeForWhatsapp?.subflow).toBe("PECAS");
    expect(inaryelleCtx.missingFields).toEqual(["document"]);

    // Visitante só com saudação sem interesse real (ex.: Fabio Duarte) não dispara resgate
    const greetingOnly = resolveSitePartialRescueContext(
      {},
      { "NOME COMPLETO": { value: "Fabio Duarte", status: "filled" } },
    );
    expect(greetingOnly.hasRealInterest).toBe(false);
  });

  it("2. Prioriza template fagner_site_continuacao_v1 (sem 'Conforme combinamos') no abandono parcial e preserva ordem original no pedido do cliente", () => {
    const settings = {
      whatsappTemplateId: "1157917813601928",
      whatsappMidTriageTemplateId: "1029918603473177",
    };

    const abandonmentCandidates = resolveSiteMidTriageTemplateCandidates(
      settings,
      "partial_abandonment",
    );
    expect(abandonmentCandidates[0]).toBe("1157917813601928");
    expect(abandonmentCandidates[1]).toBe(DEFAULT_SITE_ABANDONMENT_FALLBACK_TEMPLATE_NAME);
    expect(abandonmentCandidates[2]).toBe("1029918603473177");

    const clientRequestedCandidates = resolveSiteMidTriageTemplateCandidates(
      settings,
      "client_requested",
    );
    expect(clientRequestedCandidates[0]).toBe("1029918603473177");
    expect(clientRequestedCandidates[1]).toBe(DEFAULT_MID_TRIAGE_TEMPLATE_NAME);
    expect(clientRequestedCandidates[2]).toBe("1157917813601928");
  });

  it("3. projectIndustrialMonitoring expõe partialAbandonment, whatsappFallbackReason e missingFields preservados", () => {
    const startedAt = "2026-11-30T18:41:46.503Z";
    const projected = projectIndustrialMonitoring(
      {
        startedAt,
        outcome: "in_progress",
        metadata: {
          subflow: "MAQUINAS",
          targetFunnel: "Análise e revisão humana",
          routeReason: "site_partial_abandonment",
          needsReview: true,
          missingFields: ["document", "application", "production"],
          handoffStatus: "awaiting_approval",
          pendingApproval: {
            version: 1,
            cycle: startedAt,
            preparedAt: "2026-11-30T18:58:17.234Z",
            subflow: "MAQUINAS",
            targetFunnel: "Análise e revisão humana",
            destinationKey: "REVIEW",
            reason: "site_partial_abandonment",
            needsReview: true,
            partialAbandonment: true,
            whatsappFallbackReason: "missing_phone",
          },
        },
      },
      { operatorId: null, queueState: "automacao" },
    );

    expect(projected.state).toBe("awaiting_approval");
    expect(projected.missingFields).toEqual(["document", "application", "production"]);
    expect(projected.pendingApproval?.partialAbandonment).toBe(true);
    expect(projected.pendingApproval?.whatsappFallbackReason).toBe("missing_phone");
    expect(formatSitePartialWhatsappFallbackReason("missing_phone")).toContain("telefone válido");
    expect(formatSitePartialWhatsappFallbackReason("meta_template_send_failed")).toContain("Meta");
  });

  it("4. Contrato arquitetural: motor de follow-up tenta ponte WhatsApp primeiro, agent-monitor-store isola tenant e UI exibe badges com SystemTooltip", () => {
    const followupSrc = readRepoFile("src/lib/valentina/sdr-followup-engine.ts");
    expect(followupSrc).toContain('triggerMode: "partial_abandonment"');
    expect(followupSrc).toContain("executeMidTriageSiteToWhatsApp");
    expect(followupSrc).toContain("sitePartialContext.routeForFallbackApproval");
    expect(followupSrc).toContain("missingFields: sitePartialContext.missingFields");
    expect(followupSrc).toContain("ensureCwrDealOnContacting");

    const monitorSrc = readRepoFile("src/lib/triage/agent-monitor-store.ts");
    expect(monitorSrc).toContain("pendingApprovalsByChannel");
    expect(monitorSrc).toContain("eq(conversations.tenantId, tenantId)");

    const viewSrc = readRepoFile("src/components/valentina/ValentinaView.tsx");
    expect(viewSrc).toContain("pendingApprovalCounts");
    expect(viewSrc).toContain("onPendingApprovalCountsChange");
    expect(viewSrc).toContain("SystemTooltip");

    const panelSrc = readRepoFile("src/components/valentina/IndustrialApprovalPanel.tsx");
    expect(panelSrc).toContain("isPartialSiteAbandonment");
    expect(panelSrc).toContain("Visitante abandonou o Site — resgate parcial");
    expect(panelSrc).toContain("formatSitePartialWhatsappFallbackReason");
  });
});
