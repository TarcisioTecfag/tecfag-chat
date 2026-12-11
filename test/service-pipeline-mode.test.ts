import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  DEFAULT_PIPELINE_SERVICE_CONFIG,
  computeEffectiveResolutionSeconds,
  computeInitialSlaDueAt,
  computeServiceSlaSnapshot,
  computeSlaTransitionPatch,
  extractServiceTriageContextText,
  formatProtocolNumber,
  formatSlaCompactDuration,
  getServicePriorityMeta,
  inferServicePriorityFromTriageText,
  isRetentionOutcome,
  isServicePipeline,
  normalizePipelineMode,
  normalizeServiceConfig,
  normalizeServicePriority,
  resolveSlaDurationHours,
} from "../src/lib/crm/service-pipeline-policy";
import { resolveServiceDealInitializationInTx } from "../src/lib/crm/service-deal-initializer";
import {
  STANDARD_CATALOG_ITEMS,
  isCatalogKind,
} from "../src/lib/crm/catalogs";
import {
  HISTORICAL_SERVICE_OUTCOME,
  buildServiceCsatMessage,
  buildServiceCsatThankYouMessage,
  isContactOptedOutForCsat,
  isEligibleForServiceCsat,
  parseCsatReply,
} from "../src/lib/crm/service-csat-engine";
import {
  REPORT_BUILDER_VERSION,
  buildFallbackAnalysis,
  type RawKpis,
} from "../src/lib/report-builder";

describe("0083_service_pipeline_mode migration & idempotency (PGlite)", () => {
  test("está registrada no script de migração de boot", () => {
    const scriptPath = resolve(process.cwd(), "scripts/apply-platform-access-migration.mjs");
    const scriptContent = readFileSync(scriptPath, "utf8");
    expect(scriptContent).toContain("0083_service_pipeline_mode");
    expect(scriptContent).toContain("0083_service_pipeline_mode.sql");
  });

  test("executa 2x com idempotência, ativa apenas funis de suporte/pós-venda e regulariza histórico sem afetar comerciais nem valem", async () => {
    const migrationSql = readFileSync(
      resolve(process.cwd(), "src/db/migrations/0083_service_pipeline_mode.sql"),
      "utf8",
    );
    const pg = new PGlite();

    await pg.exec(`
      CREATE TABLE crm_pipelines (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        order_index INTEGER NOT NULL DEFAULT 0,
        is_default BOOLEAN NOT NULL DEFAULT false,
        color TEXT NOT NULL DEFAULT '#0284c7',
        cooling_days INTEGER NOT NULL DEFAULT 10,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE crm_stages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        pipeline_id TEXT NOT NULL,
        name TEXT NOT NULL,
        order_index INTEGER NOT NULL DEFAULT 0,
        is_win_stage BOOLEAN NOT NULL DEFAULT false,
        is_loss_stage BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE crm_stage_settings (
        stage_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        cooling_enabled BOOLEAN NOT NULL DEFAULT true,
        cooling_days INTEGER NOT NULL DEFAULT 10,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE crm_deals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        title TEXT NOT NULL,
        pipeline_id TEXT NOT NULL,
        stage_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        value NUMERIC(12, 2),
        closed_at TIMESTAMP,
        won_at TIMESTAMP,
        lost_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      -- Pipelines de tecfag e valem
      INSERT INTO crm_pipelines (id, tenant_id, name) VALUES
        ('pipe-tecfag-sup', 'tecfag', 'FUNIL SUPORTE TÉCNICO'),
        ('pipe-tecfag-pos', 'tecfag', 'Pós-Venda Clientes'),
        ('pipe-tecfag-com', 'tecfag', 'FUNIL MÁQUINAS'),
        ('pipe-tecfag-test', 'tecfag', 'FUNIL DE TESTE SUPORTE'),
        ('pipe-valem-com', 'valem', 'Funil Comercial Valem');

      -- Etapas
      INSERT INTO crm_stages (id, tenant_id, pipeline_id, name, is_win_stage, is_loss_stage) VALUES
        ('st-sup-triagem', 'tecfag', 'pipe-tecfag-sup', 'TRIAGEM', false, false),
        ('st-sup-fin', 'tecfag', 'pipe-tecfag-sup', 'FINALIZADOS', false, false),
        ('st-pos-open', 'tecfag', 'pipe-tecfag-pos', 'EM ATENDIMENTO', false, false),
        ('st-pos-concl', 'tecfag', 'pipe-tecfag-pos', 'Concluídos', false, false),
        ('st-com-fin', 'tecfag', 'pipe-tecfag-com', 'FINALIZADOS', false, false),
        ('st-valem-fin', 'valem', 'pipe-valem-com', 'FINALIZADOS', false, false);

      -- Cards
      INSERT INTO crm_deals (id, tenant_id, title, pipeline_id, stage_id, status, created_at, updated_at) VALUES
        ('deal-sup-hist', 'tecfag', 'Chamado antigo finalizado', 'pipe-tecfag-sup', 'st-sup-fin', 'open', '2026-09-01 10:00:00', '2026-09-05 16:30:00'),
        ('deal-sup-open', 'tecfag', 'Chamado em andamento', 'pipe-tecfag-sup', 'st-sup-triagem', 'open', '2026-12-01 09:00:00', '2026-12-01 09:30:00'),
        ('deal-com-open', 'tecfag', 'Venda comercial em etapa final', 'pipe-tecfag-com', 'st-com-fin', 'open', '2026-11-01 10:00:00', '2026-11-02 10:00:00'),
        ('deal-valem-open', 'valem', 'Pedido Valem aberto', 'pipe-valem-com', 'st-valem-fin', 'open', '2026-11-10 10:00:00', '2026-11-12 10:00:00');
    `);

    // 1a execução
    await pg.exec(migrationSql);
    // 2a execução (deve ser 100% idempotente)
    await pg.exec(migrationSql);

    const pipesRes = await pg.query<{ id: string; mode: string; service_config: Record<string, unknown> }>(
      `SELECT id, mode, service_config FROM crm_pipelines ORDER BY id`,
    );
    const pipeMap = new Map(pipesRes.rows.map((r) => [r.id, r]));

    expect(pipeMap.get("pipe-tecfag-sup")?.mode).toBe("service");
    expect(pipeMap.get("pipe-tecfag-sup")?.service_config?.csatEnabled).toBe(false);
    expect(pipeMap.get("pipe-tecfag-sup")?.service_config?.protocolPrefix).toBe("ATD");
    expect(pipeMap.get("pipe-tecfag-sup")?.service_config?.defaultSlaHours).toBe(48);

    expect(pipeMap.get("pipe-tecfag-pos")?.mode).toBe("service");
    expect(pipeMap.get("pipe-tecfag-com")?.mode).toBe("commercial");
    expect(pipeMap.get("pipe-tecfag-test")?.mode).toBe("commercial");
    expect(pipeMap.get("pipe-valem-com")?.mode).toBe("commercial");

    const stagesRes = await pg.query<{ id: string; is_win_stage: boolean }>(
      `SELECT id, is_win_stage FROM crm_stages ORDER BY id`,
    );
    const stageMap = new Map(stagesRes.rows.map((r) => [r.id, r.is_win_stage]));
    expect(stageMap.get("st-sup-fin")).toBe(true);
    expect(stageMap.get("st-pos-concl")).toBe(true);
    expect(stageMap.get("st-sup-triagem")).toBe(false);
    expect(stageMap.get("st-com-fin")).toBe(false);
    expect(stageMap.get("st-valem-fin")).toBe(false);

    const dealsRes = await pg.query<{
      id: string;
      status: string;
      closed_at: Date | null;
      won_at: Date | null;
      resolution_outcome: string | null;
    }>(`SELECT id, status, closed_at, won_at, resolution_outcome FROM crm_deals ORDER BY id`);
    const dealMap = new Map(dealsRes.rows.map((r) => [r.id, r]));

    // Histórico em FINALIZADOS do Suporte Técnico foi regularizado para won
    const histDeal = dealMap.get("deal-sup-hist");
    expect(histDeal?.status).toBe("won");
    expect(histDeal?.closed_at).not.toBeNull();
    expect(histDeal?.won_at).not.toBeNull();
    expect(histDeal?.resolution_outcome).toBe(HISTORICAL_SERVICE_OUTCOME);

    // Chamado em TRIAGEM continua aberto
    expect(dealMap.get("deal-sup-open")?.status).toBe("open");
    expect(dealMap.get("deal-sup-open")?.closed_at).toBeNull();

    // Comerciais e tenant valem intocados
    expect(dealMap.get("deal-com-open")?.status).toBe("open");
    expect(dealMap.get("deal-valem-open")?.status).toBe("open");

    await pg.close();
  });
});

describe("service-pipeline-policy (SLA, protocolos, prioridades e retenção)", () => {
  test("normaliza modalidade, configuração e prioridades corretamente", () => {
    expect(normalizePipelineMode("service")).toBe("service");
    expect(normalizePipelineMode("commercial")).toBe("commercial");
    expect(normalizePipelineMode(null)).toBe("commercial");
    expect(isServicePipeline({ mode: "service" })).toBe(true);
    expect(isServicePipeline({ mode: "commercial" })).toBe(false);

    const defaults = normalizeServiceConfig({});
    expect(defaults).toEqual(DEFAULT_PIPELINE_SERVICE_CONFIG);
    expect(defaults.csatEnabled).toBe(false);

    const custom = normalizeServiceConfig({
      protocolPrefix: " os-1 ",
      defaultSlaHours: 24,
      pauseSlaOnWaiting: false,
      csatEnabled: true,
      csatCooldownHours: 48,
      conversionTargetPipelineIds: ["pipe-a", "pipe-a", ""],
    });
    expect(custom.protocolPrefix).toBe("OS-1");
    expect(custom.defaultSlaHours).toBe(24);
    expect(custom.pauseSlaOnWaiting).toBe(false);
    expect(custom.csatEnabled).toBe(true);
    expect(custom.csatCooldownHours).toBe(48);
    expect(custom.conversionTargetPipelineIds).toEqual(["pipe-a"]);

    expect(formatProtocolNumber("atd", 1)).toBe("ATD-0001");
    expect(formatProtocolNumber("OS", 12345)).toBe("OS-12345");

    expect(normalizeServicePriority("critica")).toBe("critica");
    expect(normalizeServicePriority("desconhecida")).toBe("normal");
    expect(getServicePriorityMeta("critica").shortLabel).toBe("Crítica");
  });

  test("calcula duração de SLA em horas ou dias com fallback no funil", () => {
    expect(
      resolveSlaDurationHours(
        { slaEnabled: true, slaDuration: 6, slaUnit: "hours" },
        { defaultSlaHours: 48 },
      ),
    ).toBe(6);
    expect(
      resolveSlaDurationHours(
        { slaEnabled: true, slaDuration: 3, slaUnit: "days" },
        { defaultSlaHours: 48 },
      ),
    ).toBe(72);
    expect(
      resolveSlaDurationHours(
        { slaEnabled: false, slaDuration: 3, slaUnit: "days" },
        { defaultSlaHours: 36 },
      ),
    ).toBe(36);
    expect(resolveSlaDurationHours(null, {})).toBe(48);
  });

  test("pausa e retoma relógio de SLA estendendo prazo e descontando no TMA líquido", () => {
    const createdAt = new Date("2026-12-01T10:00:00.000Z");
    const initialDue = computeInitialSlaDueAt(createdAt, 24)!;
    expect(initialDue.toISOString()).toBe("2026-12-02T10:00:00.000Z");

    // Pausa 2h após abertura
    const pausedAt = new Date("2026-12-01T12:00:00.000Z");
    const pausePatch = computeSlaTransitionPatch({
      previousStatus: "open",
      nextStatus: "paused",
      slaDueAt: initialDue,
      slaPausedAt: null,
      slaPausedTotalSeconds: 0,
      pauseSlaOnWaiting: true,
      now: pausedAt,
    });
    expect(pausePatch.slaPausedAt?.toISOString()).toBe(pausedAt.toISOString());

    // Retoma 10h depois
    const resumedAt = new Date("2026-12-01T22:00:00.000Z");
    const resumePatch = computeSlaTransitionPatch({
      previousStatus: "paused",
      nextStatus: "open",
      slaDueAt: initialDue,
      slaPausedAt: pausedAt,
      slaPausedTotalSeconds: 0,
      pauseSlaOnWaiting: true,
      now: resumedAt,
    });
    expect(resumePatch.slaPausedAt).toBeNull();
    expect(resumePatch.slaPausedTotalSeconds).toBe(10 * 3600);
    // Prazo foi estendido de 02/12 10:00 para 02/12 20:00
    expect(resumePatch.slaDueAt?.toISOString()).toBe("2026-12-02T20:00:00.000Z");

    // Finaliza em 02/12 00:00 (14h totais, 10h pausadas = 4h líquidas)
    const closedAt = new Date("2026-12-02T00:00:00.000Z");
    const effectiveSec = computeEffectiveResolutionSeconds({
      createdAt,
      closedAt,
      slaPausedTotalSeconds: resumePatch.slaPausedTotalSeconds,
    });
    expect(effectiveSec).toBe(4 * 3600);

    // Snapshot de SLA finalizado dentro do prazo estendido
    const metSnap = computeServiceSlaSnapshot({
      status: "won",
      createdAt,
      slaDueAt: resumePatch.slaDueAt,
      closedAt,
    });
    expect(metSnap.state).toBe("met");
  });

  test("classifica corretamente estados de SLA (ok, warning, breached, paused, missed)", () => {
    const createdAt = new Date("2026-12-01T00:00:00.000Z");
    const dueAt = new Date("2026-12-02T00:00:00.000Z"); // 24h

    expect(
      computeServiceSlaSnapshot(
        {
          status: "open",
          createdAt,
          slaDueAt: dueAt,
        },
        { now: new Date("2026-12-01T08:00:00.000Z") }, // faltam 16h (>25%)
      ).state,
    ).toBe("ok");

    expect(
      computeServiceSlaSnapshot(
        {
          status: "open",
          createdAt,
          slaDueAt: dueAt,
        },
        { now: new Date("2026-12-01T21:00:00.000Z") }, // faltam 3h (<=25%)
      ).state,
    ).toBe("warning");

    expect(
      computeServiceSlaSnapshot(
        {
          status: "open",
          createdAt,
          slaDueAt: dueAt,
        },
        { now: new Date("2026-12-02T05:00:00.000Z") }, // 5h atrasado
      ).state,
    ).toBe("breached");

    expect(
      computeServiceSlaSnapshot(
        {
          status: "paused",
          createdAt,
          slaDueAt: dueAt,
          slaPausedAt: new Date("2026-12-01T10:00:00.000Z"),
        },
        { now: new Date("2026-12-05T00:00:00.000Z") },
      ).state,
    ).toBe("paused");

    expect(
      computeServiceSlaSnapshot({
        status: "won",
        createdAt,
        slaDueAt: dueAt,
        closedAt: new Date("2026-12-02T02:00:00.000Z"),
      }).state,
    ).toBe("missed");

    // Card legado sem slaDueAt não dispara atraso retroativo
    const legacySnap = computeServiceSlaSnapshot(
      {
        status: "open",
        createdAt: new Date("2026-11-01T00:00:00.000Z"),
        slaDueAt: null,
      },
      { now: new Date("2026-12-08T00:00:00.000Z") },
    );
    expect(legacySnap.state).toBe("none");
    expect(legacySnap.isOverdue).toBe(false);
    expect(legacySnap.shortLabel).toBe("Sem SLA");

    expect(formatSlaCompactDuration(3 * 3600)).toBe("3h");
    expect(isRetentionOutcome("Devolução revertida (cliente retido)")).toBe(true);
    expect(isRetentionOutcome("Resolvido remotamente")).toBe(false);
    expect(isRetentionOutcome("Resolvido remotamente", true)).toBe(true);
  });
});

describe("catálogos de Pós-Venda / Suporte Técnico", () => {
  test("registra resolution_outcome, cancel_reason e pause_reason com opções padrão", () => {
    expect(isCatalogKind("resolution_outcome")).toBe(true);
    expect(isCatalogKind("cancel_reason")).toBe(true);
    expect(isCatalogKind("pause_reason")).toBe(true);
    expect(STANDARD_CATALOG_ITEMS.resolution_outcome.length).toBeGreaterThanOrEqual(5);
    expect(STANDARD_CATALOG_ITEMS.cancel_reason.length).toBeGreaterThanOrEqual(4);
    expect(STANDARD_CATALOG_ITEMS.pause_reason.length).toBeGreaterThanOrEqual(4);
  });
});

describe("Onda 3 — service-csat-engine (guardrails, parser e mensagens)", () => {
  test("bloqueia envio quando qualquer guardrail falhar e libera apenas quando elegível", () => {
    const baseEligible = {
      pipelineMode: "service",
      csatEnabled: true,
      dealStatus: "won",
      resolutionOutcome: "Resolvido remotamente",
      csatSentAt: null,
      hasActiveWhatsappConversation: true,
      isLiveChatConversation: false,
      provider: "meta" as const,
      withinMeta24hWindow: true,
      contactOptedOut: false,
      withinCooldown: false,
    };

    expect(isEligibleForServiceCsat(baseEligible)).toEqual({
      eligible: true,
      reason: "eligible",
    });

    expect(
      isEligibleForServiceCsat({ ...baseEligible, pipelineMode: "commercial" }).eligible,
    ).toBe(false);
    expect(
      isEligibleForServiceCsat({ ...baseEligible, csatEnabled: false }).reason,
    ).toBe("csat_disabled");
    expect(
      isEligibleForServiceCsat({ ...baseEligible, dealStatus: "open" }).reason,
    ).toBe("deal_not_finalized");
    expect(
      isEligibleForServiceCsat({
        ...baseEligible,
        resolutionOutcome: HISTORICAL_SERVICE_OUTCOME,
      }).reason,
    ).toBe("historical_backfill_blocked");
    expect(
      isEligibleForServiceCsat({ ...baseEligible, csatSentAt: new Date() }).reason,
    ).toBe("csat_already_sent");
    expect(
      isEligibleForServiceCsat({
        ...baseEligible,
        hasActiveWhatsappConversation: false,
      }).reason,
    ).toBe("no_active_whatsapp_conversation");
    expect(
      isEligibleForServiceCsat({ ...baseEligible, isLiveChatConversation: true }).reason,
    ).toBe("livechat_conversation_not_whatsapp");
    expect(
      isEligibleForServiceCsat({ ...baseEligible, contactOptedOut: true }).reason,
    ).toBe("contact_opted_out");
    expect(
      isEligibleForServiceCsat({ ...baseEligible, withinCooldown: true }).reason,
    ).toBe("contact_in_cooldown");
    expect(
      isEligibleForServiceCsat({ ...baseEligible, withinMeta24hWindow: false }).reason,
    ).toBe("meta_24h_window_closed");
    // Baileys não exige janela Meta 24h
    expect(
      isEligibleForServiceCsat({
        ...baseEligible,
        provider: "baileys",
        withinMeta24hWindow: false,
      }).eligible,
    ).toBe(true);

    expect(isContactOptedOutForCsat({ tags: ["VIP", "Não Perturbe"] })).toBe(true);
    expect(isContactOptedOutForCsat({ tags: ["sem-csat"] })).toBe(true);
    expect(isContactOptedOutForCsat({ customFields: { csatOptOut: true } })).toBe(true);
    expect(isContactOptedOutForCsat({ tags: ["Cliente Ativo"] })).toBe(false);
  });

  test("parseCsatReply aceita notas 1–5 claras e rejeita mensagens comuns com números", () => {
    expect(parseCsatReply("5")).toEqual({ score: 5, comment: null });
    expect(parseCsatReply(" 4! ")).toEqual({ score: 4, comment: null });
    expect(parseCsatReply("⭐ 5 ⭐")).toEqual({ score: 5, comment: null });
    expect(parseCsatReply("5/5")).toEqual({ score: 5, comment: null });
    expect(parseCsatReply("4 de 5")).toEqual({ score: 4, comment: null });
    expect(parseCsatReply("5 estrelas")).toEqual({ score: 5, comment: null });
    expect(parseCsatReply("nota 5")).toEqual({ score: 5, comment: null });
    expect(parseCsatReply("nota 4 - ótimo atendimento")).toEqual({
      score: 4,
      comment: "ótimo atendimento",
    });
    expect(parseCsatReply("Nota 3: demorou um pouco")).toEqual({
      score: 3,
      comment: "demorou um pouco",
    });
    expect(parseCsatReply("2/5 resolveu mas demorou")).toEqual({
      score: 2,
      comment: "resolveu mas demorou",
    });
    expect(parseCsatReply("1 - não resolveu o problema")).toEqual({
      score: 1,
      comment: "não resolveu o problema",
    });
    expect(parseCsatReply("5\nExcelente suporte técnico!")).toEqual({
      score: 5,
      comment: "Excelente suporte técnico!",
    });
    expect(parseCsatReply("dou nota 5, parabéns")).toEqual({
      score: 5,
      comment: "parabéns",
    });

    // Falsos positivos que DEVEM retornar null
    expect(parseCsatReply("quero comprar 3 peças")).toBeNull();
    expect(parseCsatReply("tenho 2 máquinas paradas")).toBeNull();
    expect(parseCsatReply("CEP 30110-000")).toBeNull();
    expect(parseCsatReply("5 unidades da seladora")).toBeNull();
    expect(parseCsatReply("2 dias atrás")).toBeNull();
    expect(parseCsatReply("1,5 metros de correia")).toBeNull();
    expect(parseCsatReply("2.5 kg")).toBeNull();
    expect(parseCsatReply("nota fiscal 2")).toBeNull();
    expect(parseCsatReply("0")).toBeNull();
    expect(parseCsatReply("6")).toBeNull();
    expect(parseCsatReply("10")).toBeNull();
    expect(parseCsatReply("5511999999999")).toBeNull();
    expect(parseCsatReply("sim")).toBeNull();
    expect(parseCsatReply("oi, tudo bem?")).toBeNull();
    expect(parseCsatReply("")).toBeNull();
  });

  test("mensagens CSAT respeitam persona do tenant sem hardcode cruzado", () => {
    const tecfagMsg = buildServiceCsatMessage({
      tenantId: "tecfag",
      protocolNumber: "ATD-0042",
      contactName: "Carlos Silva",
    });
    expect(tecfagMsg).toContain("#ATD-0042");
    expect(tecfagMsg).toContain("Carlos");
    expect(tecfagMsg).toContain("Grupo Tecfag");
    expect(tecfagMsg).not.toContain("Valem");

    const customMsg = buildServiceCsatMessage({
      tenantId: "valem",
      protocolNumber: "OS-0007",
      contactName: "Maria",
      dealTitle: "Troca de válvula",
      customTemplate: "Olá {{cliente}}, avalie {{protocolo}} ({{titulo}}) na {{empresa}}.",
    });
    expect(customMsg).toBe(
      "Olá Maria, avalie #OS-0007 (Troca de válvula) na Valem Valvulas e Embalagens.",
    );

    const lowThanks = buildServiceCsatThankYouMessage({
      tenantId: "tecfag",
      score: 2,
      protocolNumber: "ATD-0042",
    });
    expect(lowThanks).toContain("supervisão");
    expect(lowThanks).toContain("Grupo Tecfag");
  });
});

describe("Onda 2 — report-builder v4 com métricas de Pós-Venda", () => {
  test("REPORT_BUILDER_VERSION é 4 e fallback pos_venda exibe métricas reais de serviço sem R$", () => {
    expect(REPORT_BUILDER_VERSION).toBe(4);

    const kpis: RawKpis = {
      volume: 42,
      totalChats: 42,
      closed: 36,
      unansweredChats: 1,
      sla: 88,
      hasSlaSample: true,
      overdueSlaCount: 4,
      frt: 120,
      hasFrtSample: true,
      qa: 8.6,
      hasQaSample: true,
      satisfied: 85,
      neutral: 10,
      frustrated: 5,
      hasSentimentSample: true,
      totalAudits: 15,
      frictionAuditsCount: 1,
      dealsCreatedCount: 0,
      dealsCreatedValue: 0,
      dealsWonCount: 0,
      dealsWonValue: 0,
      dealsLostCount: 0,
      dealsLostValue: 0,
      openPipelineCount: 0,
      openPipelineValue: 0,
      topLossReasons: [],
      cardsOpenedCount: 25,
      cardsResolvedCount: 20,
      cardsTouchedCount: 30,
      openBacklogCount: 18,
      resolutionRatePct: 80,
      stageDistribution: [
        { stageName: "TRIAGEM", count: 6 },
        { stageName: "SUPORTE", count: 12 },
      ],
      serviceAvgResolutionHours: 14.5,
      serviceSlaCompliancePct: 91,
      serviceSlaSampleCount: 20,
      serviceOverdueOpenCount: 2,
      serviceRetentionSavedCount: 4,
      serviceConversionsGeneratedCount: 3,
      serviceReopenedCount: 1,
      serviceCsatAvg: 4.7,
      serviceCsatCount: 12,
      tasksCompletedCount: 8,
      tasksOverdueCount: 1,
      topConsultants: [],
      alertConsultants: [],
      sources: ["CRM Pós-Venda"],
    };

    const fallback = buildFallbackAnalysis(kpis, kpis, "daily", "pos_venda");
    expect(fallback.summary).toContain("14.5h");
    expect(fallback.summary).toContain("4 retenção");
    expect(fallback.summary).toContain("3 oportunidade");
    expect(fallback.summary).toContain("CSAT 4.7/5");
    expect(fallback.summary).toContain("2 com SLA vencido");
    expect(fallback.summary).not.toContain("R$");
  });
});

describe("Integração Fagner / Triagem SDR com Modalidade Pós-Venda", () => {
  test("infere prioridade operacional corretamente a partir dos dados coletados na triagem", () => {
    expect(
      inferServicePriorityFromTriageText("Minha seladora parou de funcionar e a produção está parada"),
    ).toBe("critica");
    expect(
      inferServicePriorityFromTriageText("Linha parada desde cedo, envasadora não liga"),
    ).toBe("critica");
    expect(
      inferServicePriorityFromTriageText("A máquina está com ruído mas não está parada"),
    ).toBe("normal");
    expect(
      inferServicePriorityFromTriageText("Pedido muito atrasado, ainda não chegou e preciso com urgência"),
    ).toBe("alta");
    expect(
      inferServicePriorityFromTriageText("Equipamento chegou com avaria e vazamento de óleo"),
    ).toBe("alta");
    expect(
      inferServicePriorityFromTriageText("Preciso do manual em PDF da seladora BS-450"),
    ).toBe("normal");

    const extracted = extractServiceTriageContextText(
      {
        "NOME COMPLETO": { value: "João Silva", status: "filled" },
        "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora parou de funcionar", status: "filled" },
        "CNPJ OU CPF": { value: "Aguardando...", status: "pending" },
        _RECEITA_FEDERAL: { value: "emergencia ignorada", status: "filled" },
      },
      ["Assistência Técnica"],
    );
    expect(extracted).toContain("Seladora parou de funcionar");
    expect(extracted).not.toContain("Aguardando");
    expect(extracted).not.toContain("emergencia ignorada");
    expect(inferServicePriorityFromTriageText(extracted)).toBe("critica");
  });

  test("resolveServiceDealInitializationInTx gera protocolo atômico, SLA e prioridade em PGlite preservando idempotência, funis comerciais e isolamento de tenant", async () => {
    const pg = new PGlite();
    await pg.exec(`
      CREATE TABLE crm_pipelines (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        order_index INTEGER NOT NULL DEFAULT 0,
        is_default BOOLEAN NOT NULL DEFAULT false,
        color TEXT NOT NULL DEFAULT '#0284c7',
        cooling_days INTEGER NOT NULL DEFAULT 10,
        mode TEXT NOT NULL DEFAULT 'commercial',
        service_config JSONB NOT NULL DEFAULT '{}'::jsonb,
        protocol_sequence INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE crm_stage_settings (
        stage_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        cooling_enabled BOOLEAN NOT NULL DEFAULT true,
        cooling_days INTEGER NOT NULL DEFAULT 10,
        sla_enabled BOOLEAN NOT NULL DEFAULT false,
        sla_duration INTEGER,
        sla_unit TEXT NOT NULL DEFAULT 'hours',
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      INSERT INTO crm_pipelines (id, tenant_id, name, mode, service_config, protocol_sequence) VALUES
        ('pipe-tecfag-sup', 'tecfag', 'FUNIL SUPORTE TÉCNICO', 'service', '{"protocolPrefix":"ATD","defaultSlaHours":48}'::jsonb, 0),
        ('pipe-tecfag-com', 'tecfag', 'FUNIL MÁQUINAS', 'commercial', '{}'::jsonb, 0),
        ('pipe-valem-com', 'valem', 'Funil Valem', 'commercial', '{}'::jsonb, 0);

      INSERT INTO crm_stage_settings (stage_id, tenant_id, sla_enabled, sla_duration, sla_unit) VALUES
        ('st-triagem', 'tecfag', true, 12, 'hours'),
        ('st-suporte', 'tecfag', false, NULL, 'hours');
    `);

    const db = drizzle(pg);
    const baseNow = new Date("2026-12-08T12:00:00.000Z");

    // 1. Chamado vindo do Fagner para etapa com SLA específico (12h) + relato de máquina parada -> critica + ATD-0001
    const first = await resolveServiceDealInitializationInTx(db, {
      tenantId: "tecfag",
      pipelineId: "pipe-tecfag-sup",
      stageId: "st-triagem",
      now: baseNow,
      collectedData: {
        "NOME COMPLETO": { value: "Carlos", status: "filled" },
        "MÁQUINA / PEÇA / INTERESSE": { value: "Envasadora parou de funcionar, produção parada", status: "filled" },
      },
    });
    expect(first.isServicePipeline).toBe(true);
    expect(first.protocolNumber).toBe("ATD-0001");
    expect(first.servicePriority).toBe("critica");
    expect(first.slaDueAt?.toISOString()).toBe("2026-12-09T00:00:00.000Z"); // +12h
    expect(first.patch).toEqual({
      protocolNumber: "ATD-0001",
      servicePriority: "critica",
      slaDueAt: new Date("2026-12-09T00:00:00.000Z"),
    });

    // 2. Segundo chamado em etapa sem SLA próprio -> usa defaultSlaHours (48h) + ATD-0002 + prioridade normal
    const second = await resolveServiceDealInitializationInTx(db, {
      tenantId: "tecfag",
      pipelineId: "pipe-tecfag-sup",
      stageId: "st-suporte",
      now: baseNow,
      collectedData: {
        "MÁQUINA / PEÇA / INTERESSE": { value: "Solicitação de manual técnico", status: "filled" },
      },
    });
    expect(second.isServicePipeline).toBe(true);
    expect(second.protocolNumber).toBe("ATD-0002");
    expect(second.servicePriority).toBe("normal");
    expect(second.slaDueAt?.toISOString()).toBe("2026-12-10T12:00:00.000Z"); // +48h

    // 3. Idempotência: chamado já inicializado não consome novo protocolo nem sobrescreve prioridade/SLA
    const idempotent = await resolveServiceDealInitializationInTx(db, {
      tenantId: "tecfag",
      pipelineId: "pipe-tecfag-sup",
      stageId: "st-triagem",
      now: baseNow,
      existingProtocolNumber: "ATD-0001",
      existingServicePriority: "alta",
      existingSlaDueAt: new Date("2026-12-09T18:00:00.000Z"),
      collectedData: {
        "MÁQUINA / PEÇA / INTERESSE": { value: "Solicitação simples", status: "filled" },
      },
    });
    expect(idempotent.isServicePipeline).toBe(true);
    expect(idempotent.protocolNumber).toBe("ATD-0001");
    expect(idempotent.servicePriority).toBe("alta");
    expect(idempotent.slaDueAt?.toISOString()).toBe("2026-12-09T18:00:00.000Z");
    expect(idempotent.patch).toEqual({});

    // 4. Funil comercial e isolamento entre tenants (valem tentando acessar funil de tecfag) -> no-op absoluto
    const commercial = await resolveServiceDealInitializationInTx(db, {
      tenantId: "tecfag",
      pipelineId: "pipe-tecfag-com",
      stageId: "st-triagem",
      now: baseNow,
    });
    expect(commercial.isServicePipeline).toBe(false);
    expect(commercial.patch).toEqual({});

    const crossTenant = await resolveServiceDealInitializationInTx(db, {
      tenantId: "valem",
      pipelineId: "pipe-tecfag-sup",
      stageId: "st-triagem",
      now: baseNow,
    });
    expect(crossTenant.isServicePipeline).toBe(false);
    expect(crossTenant.patch).toEqual({});

    // Sequência permaneceu exatamente em 2 (nenhuma chamada idempotente ou cross-tenant incrementou)
    const seqCheck = await pg.query<{ protocol_sequence: number }>(
      "SELECT protocol_sequence FROM crm_pipelines WHERE id = 'pipe-tecfag-sup'",
    );
    expect(seqCheck.rows[0]?.protocol_sequence).toBe(2);

    await pg.close();
  });

  test("todos os pontos de escrita do Fagner e movimentação cross-funil usam resolveServiceDealInitializationInTx", () => {
    const files = [
      "src/lib/valentina/sdr-crm-local.ts",
      "src/lib/triage/industrial-cwr-crm.ts",
      "src/lib/triage/industrial-approval-store.ts",
      "src/lib/crm/crm-service.ts",
    ];
    for (const rel of files) {
      const content = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(content).toContain("resolveServiceDealInitializationInTx");
    }

    const siteHandoff = readFileSync(
      resolve(process.cwd(), "src/lib/livechat/site-whatsapp-handoff.ts"),
      "utf8",
    );
    expect(siteHandoff).toContain("collectedData: input.data");

    const sdrLocal = readFileSync(
      resolve(process.cwd(), "src/lib/valentina/sdr-crm-local.ts"),
      "utf8",
    );
    expect(sdrLocal).toContain("Chamado criado automaticamente");
    expect(sdrLocal).toContain('inArray(crmDeals.status, ["open", "paused"])');
  });
});

describe("0084_backfill_service_protocol_numbers migration & sidebar UI (PGlite)", () => {
  test("está registrada no script de migração de boot logo após 0083", () => {
    const scriptPath = resolve(process.cwd(), "scripts/apply-platform-access-migration.mjs");
    const scriptContent = readFileSync(scriptPath, "utf8");
    const idx83 = scriptContent.indexOf("0083_service_pipeline_mode");
    const idx84 = scriptContent.indexOf("0084_backfill_service_protocol_numbers");
    expect(idx83).toBeGreaterThan(-1);
    expect(idx84).toBeGreaterThan(idx83);
    expect(scriptContent).toContain("0084_backfill_service_protocol_numbers.sql");
  });

  test("gera protocolos oficiais em todos os cards legados de funis service sem colisão, sem alterar updated_at e 100% idempotente", async () => {
    const migration83 = readFileSync(
      resolve(process.cwd(), "src/db/migrations/0083_service_pipeline_mode.sql"),
      "utf8",
    );
    const migration84 = readFileSync(
      resolve(process.cwd(), "src/db/migrations/0084_backfill_service_protocol_numbers.sql"),
      "utf8",
    );
    const pg = new PGlite();

    await pg.exec(`
      CREATE TABLE crm_pipelines (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        order_index INTEGER NOT NULL DEFAULT 0,
        is_default BOOLEAN NOT NULL DEFAULT false,
        color TEXT NOT NULL DEFAULT '#0284c7',
        cooling_days INTEGER NOT NULL DEFAULT 10,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE crm_stages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        pipeline_id TEXT NOT NULL,
        name TEXT NOT NULL,
        order_index INTEGER NOT NULL DEFAULT 0,
        is_win_stage BOOLEAN NOT NULL DEFAULT false,
        is_loss_stage BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE crm_stage_settings (
        stage_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        cooling_enabled BOOLEAN NOT NULL DEFAULT true,
        cooling_days INTEGER NOT NULL DEFAULT 10,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );

      CREATE TABLE crm_deals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        title TEXT NOT NULL,
        pipeline_id TEXT NOT NULL,
        stage_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        value NUMERIC(12, 2),
        closed_at TIMESTAMP,
        won_at TIMESTAMP,
        lost_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);

    await pg.exec(migration83);

    await pg.exec(`
      INSERT INTO crm_pipelines (id, tenant_id, name, mode, service_config, protocol_sequence) VALUES
        ('pipe-tecfag-sup', 'tecfag', 'FUNIL SUPORTE TÉCNICO', 'service', '{"protocolPrefix":"ATD","defaultSlaHours":48}'::jsonb, 2),
        ('pipe-tecfag-os', 'tecfag', 'Pós-Venda Especial', 'service', '{"protocolPrefix":" os-1 ","defaultSlaHours":24}'::jsonb, 9999),
        ('pipe-tecfag-lag', 'tecfag', 'Assistência Técnica', 'service', '{"protocolPrefix":"ATD","defaultSlaHours":48}'::jsonb, 4),
        ('pipe-tecfag-com', 'tecfag', 'FUNIL MÁQUINAS', 'commercial', '{}'::jsonb, 0),
        ('pipe-valem-com', 'valem', 'Funil Comercial Valem', 'commercial', '{}'::jsonb, 0);

      INSERT INTO crm_stages (id, tenant_id, pipeline_id, name) VALUES
        ('st-sup', 'tecfag', 'pipe-tecfag-sup', 'SUPORTE'),
        ('st-os', 'tecfag', 'pipe-tecfag-os', 'ABERTO'),
        ('st-lag', 'tecfag', 'pipe-tecfag-lag', 'ABERTO'),
        ('st-com', 'tecfag', 'pipe-tecfag-com', 'ATENDER'),
        ('st-valem', 'valem', 'pipe-valem-com', 'ATENDER');

      INSERT INTO crm_deals (id, tenant_id, title, pipeline_id, stage_id, status, protocol_number, created_at, updated_at) VALUES
        -- Já possuem protocolo: devem ser preservados intactos
        ('deal-sup-new-1', 'tecfag', 'Chamado novo 1', 'pipe-tecfag-sup', 'st-sup', 'open', 'ATD-0001', '2026-12-10 10:00:00', '2026-12-10 10:00:00'),
        ('deal-sup-new-2', 'tecfag', 'Chamado novo 2', 'pipe-tecfag-sup', 'st-sup', 'open', 'ATD-0002', '2026-12-10 11:00:00', '2026-12-10 11:00:00'),
        -- Legados sem protocolo (ou string em branco): ordem cronológica created_at ASC, id ASC
        ('deal-sup-old-1', 'tecfag', 'CRISTINA legado aberto', 'pipe-tecfag-sup', 'st-sup', 'open', NULL, '2026-09-30 10:46:00', '2026-09-30 12:37:00'),
        ('deal-sup-old-2', 'tecfag', 'Legado finalizado', 'pipe-tecfag-sup', 'st-sup', 'won', '', '2026-10-08 11:34:00', '2026-10-16 14:27:00'),
        ('deal-sup-old-3', 'tecfag', 'Legado pausado', 'pipe-tecfag-sup', 'st-sup', 'paused', '   ', '2026-11-01 09:00:00', '2026-11-02 09:00:00'),
        -- Pipeline com prefixo customizado e sequência >= 10000 (sem truncar LPAD)
        ('deal-os-1', 'tecfag', 'OS antiga 1', 'pipe-tecfag-os', 'st-os', 'open', NULL, '2026-08-01 08:00:00', '2026-08-02 08:00:00'),
        ('deal-os-2', 'tecfag', 'OS antiga 2', 'pipe-tecfag-os', 'st-os', 'won', NULL, '2026-08-05 08:00:00', '2026-08-06 08:00:00'),
        -- Pipeline onde já existe ATD-0010 mas protocol_sequence ficou em 4 -> deve continuar em ATD-0011
        ('deal-lag-existing', 'tecfag', 'Existente 10', 'pipe-tecfag-lag', 'st-lag', 'open', 'ATD-0010', '2026-12-01 08:00:00', '2026-12-01 08:00:00'),
        ('deal-lag-old', 'tecfag', 'Legado lag', 'pipe-tecfag-lag', 'st-lag', 'open', NULL, '2026-07-01 08:00:00', '2026-07-01 09:00:00'),
        -- Comerciais e tenant valem: devem permanecer intocados
        ('deal-com-1', 'tecfag', 'Venda comercial', 'pipe-tecfag-com', 'st-com', 'open', NULL, '2026-09-01 10:00:00', '2026-09-01 10:00:00'),
        ('deal-valem-1', 'valem', 'Pedido Valem', 'pipe-valem-com', 'st-valem', 'open', NULL, '2026-09-01 10:00:00', '2026-09-01 10:00:00');
    `);

    // 1a execução
    await pg.exec(migration84);
    // 2a execução (idempotente)
    await pg.exec(migration84);

    const dealsRes = await pg.query<{
      id: string;
      protocol_number: string | null;
      updated_at: Date;
    }>(`SELECT id, protocol_number, updated_at FROM crm_deals ORDER BY id`);
    const dealMap = new Map(dealsRes.rows.map((r) => [r.id, r]));

    // Existentes preservados
    expect(dealMap.get("deal-sup-new-1")?.protocol_number).toBe("ATD-0001");
    expect(dealMap.get("deal-sup-new-2")?.protocol_number).toBe("ATD-0002");

    // Legados numerados em ordem cronológica após base_sequence=2
    expect(dealMap.get("deal-sup-old-1")?.protocol_number).toBe("ATD-0003");
    expect(dealMap.get("deal-sup-old-2")?.protocol_number).toBe("ATD-0004");
    expect(dealMap.get("deal-sup-old-3")?.protocol_number).toBe("ATD-0005");

    // updated_at dos legados preservado exatamente
    expect(dealMap.get("deal-sup-old-1")?.updated_at.toISOString().startsWith("2026-09-30")).toBe(true);
    expect(dealMap.get("deal-sup-old-2")?.updated_at.toISOString().startsWith("2026-10-16")).toBe(true);

    // Prefixo customizado + sequência >= 10000 sem truncamento
    expect(dealMap.get("deal-os-1")?.protocol_number).toBe("OS1-10000");
    expect(dealMap.get("deal-os-2")?.protocol_number).toBe("OS1-10001");

    // Sequência defasada respeita maior protocolo existente no funil
    expect(dealMap.get("deal-lag-existing")?.protocol_number).toBe("ATD-0010");
    expect(dealMap.get("deal-lag-old")?.protocol_number).toBe("ATD-0011");

    // Funis comerciais e tenant valem intocados
    expect(dealMap.get("deal-com-1")?.protocol_number).toBeNull();
    expect(dealMap.get("deal-valem-1")?.protocol_number).toBeNull();

    // protocol_sequence atualizado corretamente em cada funil
    const pipesRes = await pg.query<{ id: string; protocol_sequence: number }>(
      `SELECT id, protocol_sequence FROM crm_pipelines ORDER BY id`,
    );
    const seqMap = new Map(pipesRes.rows.map((r) => [r.id, r.protocol_sequence]));
    expect(seqMap.get("pipe-tecfag-sup")).toBe(5);
    expect(seqMap.get("pipe-tecfag-os")).toBe(10001);
    expect(seqMap.get("pipe-tecfag-lag")).toBe(11);
    expect(seqMap.get("pipe-tecfag-com")).toBe(0);
    expect(seqMap.get("pipe-valem-com")).toBe(0);

    // Próximo chamado criado via resolveServiceDealInitializationInTx continua em ATD-0006 sem colisão
    const db = drizzle(pg);
    const nextDeal = await resolveServiceDealInitializationInTx(db, {
      tenantId: "tecfag",
      pipelineId: "pipe-tecfag-sup",
      stageId: "st-sup",
      now: new Date("2026-12-11T12:00:00.000Z"),
    });
    expect(nextDeal.protocolNumber).toBe("ATD-0006");

    await pg.close();
  });

  test("DealDetailModal exibe campo Protocolo na coluna lateral Chamado / Atendimento com SystemTooltip e cópia", () => {
    const modalSource = readFileSync(
      resolve(process.cwd(), "src/components/crm/DealDetailModal.tsx"),
      "utf8",
    );
    expect(modalSource).toContain("Número de Protocolo (modo Pós-Venda / Suporte)");
    expect(modalSource).toContain("Copiar número de protocolo");
    expect(modalSource).toContain("Sem protocolo oficial");
  });
});
