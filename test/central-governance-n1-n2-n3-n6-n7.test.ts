import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  extractAuditOriginFromStoredRecord,
  isGenericAuditActorName,
  resolveAuditOrigin,
  runWithAuditContext,
} from "../src/lib/audit/audit-context";
import { evaluateAutomaticAllocationCoherence } from "../src/lib/triage/industrial-approval-governance";
import {
  evaluateDealWalletCoherence,
  normalizeCanonicalWalletSector,
  resolveOperatorWalletSectors,
} from "../src/lib/crm/wallet-sanitation-service";
import {
  classifyBrtQueueEntryBand,
  formatQueueEntryBandLabel,
} from "../src/lib/crm/reports/triage-funnel-hitl-report";
import { computeBusinessSecondsBetween } from "../src/lib/crm/excel-report-kit";
import { computeIsoWeekKeyBrt } from "../src/lib/crm/reports/triage-assertiveness-weekly";
import { SUPPORTED_WEBHOOK_EVENTS, validateWebhookEvents } from "../src/lib/webhooks/dispatcher";
import { MCP_MARKETING_AUDIT_TOOLS } from "../src/lib/mcp/valem-tecfag-mcp-marketing-audit-tools";

const ROOT = path.resolve(import.meta.dir, "..");

describe("N3 (Item 11) — Nome real do autor na auditoria CRM", () => {
  test("isGenericAuditActorName detecta nomes genéricos e preserva nomes humanos reais", () => {
    expect(isGenericAuditActorName("Operador")).toBe(true);
    expect(isGenericAuditActorName(" operador ")).toBe(true);
    expect(isGenericAuditActorName("Sistema")).toBe(true);
    expect(isGenericAuditActorName("System")).toBe(true);
    expect(isGenericAuditActorName("")).toBe(true);
    expect(isGenericAuditActorName(null)).toBe(true);
    expect(isGenericAuditActorName("Isabella Inhesta")).toBe(false);
    expect(isGenericAuditActorName("Pamela Titato")).toBe(false);
  });

  test("resolveAuditOrigin prefere nome real do contexto sobre 'Operador' ou 'Sistema'", () => {
    const resolved = runWithAuditContext(
      {
        actorType: "human",
        sourceChannel: "crm_ui",
        actorOperatorId: "op-isa",
        actorName: "Isabella Inhesta",
      },
      () =>
        resolveAuditOrigin({
          tenantId: "tecfag",
          operatorId: "op-isa",
          operatorName: "Operador",
          metadata: { actorName: "Sistema" },
        }),
    );

    expect(resolved.actorName).toBe("Isabella Inhesta");
    expect(resolved.actorType).toBe("human");
    expect(resolved.actorOperatorId).toBe("op-isa");
  });

  test("extractAuditOriginFromStoredRecord substitui 'Operador'/'Sistema' armazenado pelo nome real humano", () => {
    const res = extractAuditOriginFromStoredRecord(
      {
        actorType: "human",
        sourceChannel: "crm_ui",
        operatorId: "op-1",
        operatorName: "Pamela Titato",
        details: { actorName: "Operador" },
      },
      "tecfag",
    );
    expect(res.actorName).toBe("Pamela Titato");

    const mcpRes = extractAuditOriginFromStoredRecord(
      {
        actorType: "system",
        sourceChannel: "mcp",
        mcpKeyLabel: "Central Vini",
        details: { actorName: "MCP (Central Vini)" },
      },
      "tecfag",
    );
    expect(mcpRes.actorName).toBe("MCP (Central Vini)");
  });

  test("crm-service não envia mais 'Operador' hardcoded e migração N3 está registrada", () => {
    const crmServiceSrc = fs.readFileSync(path.join(ROOT, "src/lib/crm/crm-service.ts"), "utf8");
    expect(crmServiceSrc).not.toContain('operatorName: params.operatorId ? "Operador" : "Sistema"');

    const actionHistorySrc = fs.readFileSync(
      path.join(ROOT, "src/lib/crm/action-history.ts"),
      "utf8",
    );
    expect(actionHistorySrc).toContain("resolveRealOperatorName");
    expect(actionHistorySrc).toContain("eq(operators.tenantId, tenantId)");

    const migrationSrc = fs.readFileSync(
      path.join(ROOT, "scripts/apply-platform-access-migration.mjs"),
      "utf8",
    );
    expect(migrationSrc).toContain("backfill_crm_action_history_real_operator_names_2026_12_11_v1");
  });
});

describe("N2 (Item 10) — Trava de coerência já na alocação automática da triagem", () => {
  const sectors = [
    { id: "sec-maq", name: "Máquinas", operatorIds: ["op-victor", "op-beatriz"] },
    { id: "sec-pers", name: "Personnalité", operatorIds: ["op-pamela", "op-denis"] },
    { id: "sec-pecas", name: "Peças", operatorIds: ["op-keicy", "op-guilherme"] },
    { id: "sec-sdr", name: "SDR", operatorIds: ["op-isabella"] },
  ];

  const opVictor = {
    id: "op-victor",
    name: "Victor Goes",
    area: "maquinas",
    funnels: ["Máquinas"],
  };
  const opPamela = {
    id: "op-pamela",
    name: "Pamela Titato",
    area: "personnalite",
    funnels: ["Personnalité"],
  };
  const opKeicy = { id: "op-keicy", name: "Keicy Cardoso", area: "pecas", funnels: ["Peças"] };

  test("bloqueia nos dois sentidos comerciais (Semi → Personnalité e Personnalité → Máquinas)", () => {
    const semiToPers = evaluateAutomaticAllocationCoherence({
      destinationKey: "PERSONNALITE",
      targetFunnel: "Personnalité",
      targetSectorId: "sec-pers",
      targetSectorName: "Personnalité",
      commercialLine: "Semi",
      operator: opPamela,
      sectors,
    });
    expect(semiToPers.coherent).toBe(false);
    expect(semiToPers.code).toBe("AUTO_LINE_DESTINATION_MISMATCH");

    const undefToPers = evaluateAutomaticAllocationCoherence({
      destinationKey: "PERSONNALITE",
      targetFunnel: "Personnalité",
      targetSectorId: "sec-pers",
      targetSectorName: "Personnalité",
      commercialLine: null,
      operator: opPamela,
      sectors,
    });
    expect(undefToPers.coherent).toBe(false);
    expect(undefToPers.code).toBe("AUTO_LINE_DESTINATION_MISMATCH");

    const persToMaq = evaluateAutomaticAllocationCoherence({
      destinationKey: "MAQUINAS",
      targetFunnel: "Máquinas",
      targetSectorId: "sec-maq",
      targetSectorName: "Máquinas",
      commercialLine: "Personnalité",
      operator: opVictor,
      sectors,
    });
    expect(persToMaq.coherent).toBe(false);
    expect(persToMaq.code).toBe("AUTO_LINE_DESTINATION_MISMATCH");
  });

  test("bloqueia vazamento entre operador e setor (inclusive setores não-comerciais como Peças)", () => {
    const pamelaInMaq = evaluateAutomaticAllocationCoherence({
      destinationKey: "MAQUINAS",
      targetFunnel: "Máquinas",
      targetSectorId: "sec-maq",
      targetSectorName: "Máquinas",
      commercialLine: "Semi",
      operator: opPamela,
      sectors,
    });
    expect(pamelaInMaq.coherent).toBe(false);
    expect(pamelaInMaq.code).toBe("AUTO_OPERATOR_SECTOR_MISMATCH");

    const victorInPecas = evaluateAutomaticAllocationCoherence({
      destinationKey: "PECAS",
      targetFunnel: "Peças",
      targetSectorId: "sec-pecas",
      targetSectorName: "Peças",
      commercialLine: null,
      operator: opVictor,
      sectors,
    });
    expect(victorInPecas.coherent).toBe(false);
    expect(victorInPecas.code).toBe("AUTO_NON_COMMERCIAL_LEAK");
  });

  test("libera combinações coerentes e exceção nominal explícita", () => {
    expect(
      evaluateAutomaticAllocationCoherence({
        destinationKey: "MAQUINAS",
        targetFunnel: "Máquinas",
        targetSectorId: "sec-maq",
        targetSectorName: "Máquinas",
        commercialLine: "Semi",
        operator: opVictor,
        sectors,
      }).coherent,
    ).toBe(true);

    expect(
      evaluateAutomaticAllocationCoherence({
        destinationKey: "PERSONNALITE",
        targetFunnel: "Personnalité",
        targetSectorId: "sec-pers",
        targetSectorName: "Personnalité",
        commercialLine: "Personnalité",
        operator: opPamela,
        sectors,
      }).coherent,
    ).toBe(true);

    expect(
      evaluateAutomaticAllocationCoherence({
        destinationKey: "PECAS",
        targetFunnel: "Peças",
        targetSectorId: "sec-pecas",
        targetSectorName: "Peças",
        commercialLine: null,
        operator: opKeicy,
        sectors,
      }).coherent,
    ).toBe(true);

    expect(
      evaluateAutomaticAllocationCoherence({
        destinationKey: "PERSONNALITE",
        targetFunnel: "Personnalité",
        targetSectorId: "sec-pers",
        targetSectorName: "Personnalité",
        commercialLine: "Semi",
        operator: opPamela,
        sectors,
        isDirectNominalRequest: true,
      }).coherent,
    ).toBe(true);
  });
});

describe("N6 (Item 14) & N1 (Item 9) — Fila de Saneamento Somente Leitura e Cobertura", () => {
  test("detecta os padrões reais da auditoria global (Peças em Máquinas, Máquinas em Peças, SDR em Peças, Semi em Personnalité)", () => {
    const sectors = [
      { id: "s1", name: "Máquinas", operatorIds: ["op-victor"] },
      { id: "s2", name: "Peças", operatorIds: ["op-guilherme", "op-keicy"] },
      { id: "s3", name: "Personnalité", operatorIds: ["op-pamela"] },
    ];

    const victorWallets = resolveOperatorWalletSectors("op-victor", sectors);
    expect(victorWallets).toEqual(["MAQUINAS"]);

    // Victor Goes (Máquinas) com card de Peças
    const pecasInVictor = evaluateDealWalletCoherence({
      operatorWalletSectors: victorWallets,
      classifiedLine: null,
      sectorCurrent: "Peças",
      pipelineName: "FUNIL PEÇAS",
    });
    expect(pecasInVictor.isMisaligned).toBe(true);
    expect(pecasInVictor.expectedSector).toBe("PECAS");

    // Guilherme Bertola (Peças) com card de Máquinas
    const guilhermeWallets = resolveOperatorWalletSectors("op-guilherme", sectors);
    const maqInGuilherme = evaluateDealWalletCoherence({
      operatorWalletSectors: guilhermeWallets,
      classifiedLine: "Semi",
      sectorCurrent: "Máquinas",
      pipelineName: "FUNIL CWR",
    });
    expect(maqInGuilherme.isMisaligned).toBe(true);
    expect(maqInGuilherme.expectedSector).toBe("MAQUINAS");

    // Keicy (Peças) com card ainda em Pré-Venda / SDR
    const keicyWallets = resolveOperatorWalletSectors("op-keicy", sectors);
    const sdrInKeicy = evaluateDealWalletCoherence({
      operatorWalletSectors: keicyWallets,
      classifiedLine: null,
      sectorCurrent: "Pré-Venda",
      pipelineName: "FUNIL SDR",
    });
    expect(sdrInKeicy.isMisaligned).toBe(true);
    expect(sdrInKeicy.expectedSector).toBe("SDR");

    // Pamela (Personnalité) com card Semi
    const pamelaWallets = resolveOperatorWalletSectors("op-pamela", sectors);
    const semiInPamela = evaluateDealWalletCoherence({
      operatorWalletSectors: pamelaWallets,
      classifiedLine: "Semi",
      sectorCurrent: "Personnalité",
      pipelineName: "FUNIL CWR",
    });
    expect(semiInPamela.isMisaligned).toBe(true);
    expect(semiInPamela.expectedSector).toBe("MAQUINAS");

    // Coerentes não geram falso positivo
    expect(
      evaluateDealWalletCoherence({
        operatorWalletSectors: pamelaWallets,
        classifiedLine: "Personnalité",
        sectorCurrent: "Personnalité",
        pipelineName: "FUNIL CWR",
      }).isMisaligned,
    ).toBe(false);
    expect(
      evaluateDealWalletCoherence({
        operatorWalletSectors: victorWallets,
        classifiedLine: null,
        sectorCurrent: null,
        pipelineName: "FUNIL CWR",
      }).isMisaligned,
    ).toBe(false);
    expect(normalizeCanonicalWalletSector("Assistência Técnica")).toBe("SUPORTE");
  });

  test("serviço N6/N1 é estritamente somente leitura (Item 23), multi-tenant e UI respeita Design System", () => {
    const serviceSrc = fs.readFileSync(
      path.join(ROOT, "src/lib/crm/wallet-sanitation-service.ts"),
      "utf8",
    );
    expect(serviceSrc).not.toContain(".update(");
    expect(serviceSrc).not.toContain(".delete(");
    expect(serviceSrc).toContain("eq(crmDeals.tenantId, tenantId)");

    const uiSanitation = fs.readFileSync(
      path.join(ROOT, "src/components/monitoring/marketing-audit/SanitationQueueSubtab.tsx"),
      "utf8",
    );
    expect(uiSanitation).not.toMatch(/<select[\s>]/);
    expect(uiSanitation).not.toMatch(/\btitle=/);

    const uiBackfill = fs.readFileSync(
      path.join(ROOT, "src/components/monitoring/marketing-audit/BackfillSubtab.tsx"),
      "utf8",
    );
    expect(uiBackfill).toContain("/api/gestao/marketing-audit/classification-coverage");
    expect(uiBackfill).not.toMatch(/<select[\s>]/);
    expect(uiBackfill).not.toMatch(/\btitle=/);
  });

  test("tools MCP N6, N1 e N7 estão registradas como read-only", () => {
    const sanitationTool = MCP_MARKETING_AUDIT_TOOLS.find(
      (t) => t.name === "get_wallet_sanitation_queue",
    );
    const coverageTool = MCP_MARKETING_AUDIT_TOOLS.find(
      (t) => t.name === "get_classification_coverage_by_operator",
    );
    const digestTool = MCP_MARKETING_AUDIT_TOOLS.find(
      (t) => t.name === "get_triage_assertiveness_digest",
    );

    expect(sanitationTool?.access).toBe("read");
    expect(coverageTool?.access).toBe("read");
    expect(digestTool?.access).toBe("read");
  });
});

describe("N7 (Item 15) — Alerta de divergência, Tempo Útil BRT (Item 17) e Resumo Semanal", () => {
  test("classifica corretamente faixas de horário de entrada BRT e mede tempo útil 08h–18h seg–sex", () => {
    // 2026-12-07 é Segunda-feira
    const mon10Brt = Date.parse("2026-12-07T10:00:00-03:00");
    const mon20Brt = Date.parse("2026-12-07T20:00:00-03:00");
    const tue0819Brt = Date.parse("2026-12-08T08:19:00-03:00");
    const sat11Brt = Date.parse("2026-12-12T11:00:00-03:00");

    expect(classifyBrtQueueEntryBand(mon10Brt)).toBe("business_hours");
    expect(classifyBrtQueueEntryBand(mon20Brt)).toBe("after_hours");
    expect(classifyBrtQueueEntryBand(sat11Brt)).toBe("weekend");
    expect(formatQueueEntryBandLabel("business_hours")).toBe("Horário Comercial");
    expect(formatQueueEntryBandLabel("after_hours")).toBe("Fora de Expediente");
    expect(formatQueueEntryBandLabel("weekend")).toBe("Fim de Semana");

    // Lead entrou às 20h da segunda e foi aprovado às 08h19 da terça → 19 min úteis (1140s)
    expect(computeBusinessSecondsBetween(mon20Brt, tue0819Brt)).toBe(19 * 60);
    expect(computeIsoWeekKeyBrt(new Date(mon10Brt))).toMatch(/^2026-W\d{2}$/);
  });

  test("eventos webhook de alerta de divergência e relatório semanal estão registrados", () => {
    expect(SUPPORTED_WEBHOOK_EVENTS).toContain("triage.approval_diverged");
    expect(SUPPORTED_WEBHOOK_EVENTS).toContain("triage.weekly_assertiveness_report");
    expect(
      validateWebhookEvents(["triage.approval_diverged", "triage.weekly_assertiveness_report"]),
    ).toEqual(["triage.approval_diverged", "triage.weekly_assertiveness_report"]);
  });
});
