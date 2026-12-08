import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PDFDocument } from "pdf-lib";
import {
  buildRecentMonthOptions,
  classifyNpsBand,
  computeMedianSeconds,
  computeNpsSummary,
  resolveGestaoPeriod,
} from "../src/lib/gestao-period";
import { normalizePartName, slugifyRecurrenceKey } from "../src/lib/recurrence-taxonomy";
import {
  inferSectorReportProfile,
  resolveGestaoScopeFromData,
  resolveScopeReportProfile,
} from "../src/lib/gestao-scope";
import {
  applyDeckOverrides,
  hydrateDeckOperatorAvatars,
  type OneOnOneDeckPayload,
} from "../src/lib/one-on-one-deck-builder";
import { renderOneOnOneDeckPdf, safeWinAnsi } from "../src/lib/one-on-one-pdf-renderer";

describe("Onda 1–4: Períodos Comparativos, NPS IA, Mediana, Recorrências, Escopo & PDF 16:9", () => {
  test("resolveGestaoPeriod calcula mês fechado, semana atual/passada e MTD comparáveis", () => {
    const fixedNow = new Date("2026-12-08T14:00:00.000-03:00");

    const nov = resolveGestaoPeriod("month:2026-11", fixedNow);
    expect(nov.isClosedMonth).toBe(true);
    expect(nov.daysCount).toBe(30);
    expect(nov.currentLabel).toBe("Novembro de 2026");
    expect(nov.previousLabel).toBe("Outubro de 2026");
    expect(nov.comparisonBadge).toBe("vs. Out/2026");
    expect(nov.previousStart).not.toBeNull();
    expect(nov.previousEnd).not.toBeNull();

    const thisWeek = resolveGestaoPeriod("this_week", fixedNow);
    expect(thisWeek.periodKey).toBe("this_week");
    expect(thisWeek.daysCount).toBe(2); // Terça (Seg + Ter)
    expect(thisWeek.comparisonBadge).toBe("vs. semana anterior");

    const lastWeek = resolveGestaoPeriod("last_week", fixedNow);
    expect(lastWeek.daysCount).toBe(7);
    expect(lastWeek.comparisonBadge).toBe("vs. semana retrasada");

    const mtd = resolveGestaoPeriod("month", fixedNow);
    expect(mtd.daysCount).toBe(8);
    expect(mtd.comparisonBadge).toBe("vs. Nov/2026 (MTD)");

    const months = buildRecentMonthOptions(12, fixedNow);
    expect(months.length).toBe(12);
    expect(months[0].value).toBe("month:2026-12");
    expect(months[1].value).toBe("month:2026-11");
  });

  test("computeMedianSeconds ignora outliers >24h de forma estatisticamente fiel e computeNpsSummary calcula índice clássico", () => {
    // 4 tempos rápidos + 1 outlier de 50 horas: média explode, mediana fica em 15min (900s)
    const times = [600, 720, 900, 1200, 180000];
    expect(computeMedianSeconds(times)).toBe(900);
    expect(computeMedianSeconds([300, 900])).toBe(600);
    expect(computeMedianSeconds([0, -10, null, undefined])).toBeNull();

    // NPS clássico: 6 promotores (9-10), 2 neutros (7-8), 2 detratores (0-6) => (60% - 20%) = +40
    const nps = computeNpsSummary([10, 10, 9, 9, 9, 9, 8, 7, 5, 3]);
    expect(nps.sampleCount).toBe(10);
    expect(nps.promoters).toBe(6);
    expect(nps.passives).toBe(2);
    expect(nps.detractors).toBe(2);
    expect(nps.npsIndex).toBe(40);
    expect(nps.zone).toBe("aperfeicoamento");
    expect(classifyNpsBand(9)).toBe("promoter");
    expect(classifyNpsBand(7)).toBe("passive");
    expect(classifyNpsBand(6)).toBe("detractor");
  });

  test("normalizePartName agrupa variações de acento, unidade e plural sem fragmentar ranking", () => {
    expect(normalizePartName("Resistências de Selagem 300 mm")).toBe(
      normalizePartName("resistencia de selagem 300mm"),
    );
    expect(normalizePartName("Borrachas de Vedação")).toBe(
      normalizePartName("borracha de vedacao"),
    );
    expect(slugifyRecurrenceKey("Cotação de Frete / Transporte")).toBe(
      "cotacao_de_frete_transporte",
    );
  });

  test("gestao-scope reconhece perfil 'pecas' e bloqueia gestor travado de acessar Comercial/Financeiro", () => {
    expect(inferSectorReportProfile("Peças")).toBe("pecas");
    expect(inferSectorReportProfile("Suporte Técnico")).toBe("pos_venda");
    expect(inferSectorReportProfile("Financeiro")).toBe("financeiro");
    expect(inferSectorReportProfile("Comercial")).toBe("comercial");

    const sectorsData = [
      {
        id: "s-pv",
        name: "Pós-Venda",
        operatorIds: ["op-a"],
        managerIds: ["op-pat"],
        reportProfile: "pos_venda",
      },
      {
        id: "s-sup",
        name: "Suporte Técnico",
        operatorIds: ["op-b"],
        managerIds: ["op-pat"],
        reportProfile: "pos_venda",
      },
      {
        id: "s-pec",
        name: "Peças",
        operatorIds: ["op-c"],
        managerIds: ["op-pat"],
        reportProfile: "pecas",
      },
      {
        id: "s-com",
        name: "Comercial",
        operatorIds: ["op-d"],
        managerIds: ["op-dir"],
        reportProfile: "comercial",
      },
      {
        id: "s-fin",
        name: "Financeiro",
        operatorIds: ["op-e"],
        managerIds: ["op-dir"],
        reportProfile: "financeiro",
      },
    ];
    expect(resolveScopeReportProfile(sectorsData, ["s-pv", "s-sup", "s-pec"])).toBe("pos_venda");

    const scope = resolveGestaoScopeFromData({
      tenantId: "tecfag",
      viewerOperatorId: "op-pat",
      viewerOperatorName: "Patrícia",
      viewerRestrictFlag: true,
      sectors: sectorsData,
      operators: [
        { id: "op-pat", name: "Patrícia" },
        { id: "op-a", name: "Raiane" },
        { id: "op-b", name: "Tiago" },
        { id: "op-c", name: "Keicy" },
        { id: "op-d", name: "Victor" },
        { id: "op-e", name: "Financeiro 1" },
      ],
      searchParams: new URLSearchParams("scope=all&sectorIds=s-com,s-fin&operatorId=op-d"),
    });

    expect(scope.isLocked).toBe(true);
    expect(scope.mode).toBe("managed");
    expect([...scope.selectedSectorIds].sort()).toEqual(["s-pec", "s-pv", "s-sup"]);
    expect(scope.allowedOperatorIds?.has("op-d")).toBe(false);
    expect(scope.allowedOperatorIds?.has("op-e")).toBe(false);
    expect(scope.requestedOperatorId).toBeNull();
  });

  test("Migration 0082 executa idempotentemente em PGlite real e preserva status manual em re-auditoria", async () => {
    const pg = new PGlite();
    await pg.exec(`
      CREATE TABLE tenants (id TEXT PRIMARY KEY);
      CREATE TABLE operators (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL);
      CREATE TABLE contacts (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL);
      CREATE TABLE sectors (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, report_profile TEXT NOT NULL DEFAULT 'comercial');
      CREATE TABLE conversations (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL);
      CREATE TABLE ai_conversation_audits (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        audited_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      INSERT INTO tenants (id) VALUES ('tecfag'), ('valem');
      INSERT INTO operators (id, tenant_id) VALUES ('op-1', 'tecfag'), ('op-v1', 'valem');
      INSERT INTO contacts (id, tenant_id) VALUES ('ct-1', 'tecfag');
      INSERT INTO sectors (id, tenant_id, name, report_profile) VALUES
        ('sec-pecas', 'tecfag', 'Peças e Reposição', 'comercial'),
        ('sec-valem', 'valem', 'Comercial Valem', 'comercial');
      INSERT INTO conversations (id, tenant_id) VALUES ('conv-1', 'tecfag');
      INSERT INTO ai_conversation_audits (id, tenant_id, conversation_id, status) VALUES ('aud-1', 'tecfag', 'conv-1', 'done');
    `);

    const sql0082 = readFileSync(
      new URL(
        "../src/db/migrations/0082_quality_nps_recurrences_missing_parts.sql",
        import.meta.url,
      ),
      "utf8",
    );

    // Executa 2x seguidas para garantir 100% de idempotência
    await pg.exec(sql0082);
    await pg.exec(sql0082);

    const secCheck = await pg.query<{ id: string; report_profile: string }>(
      `SELECT id, report_profile FROM sectors ORDER BY id`,
    );
    expect(secCheck.rows).toEqual([
      { id: "sec-pecas", report_profile: "pecas" },
      { id: "sec-valem", report_profile: "comercial" },
    ]);

    // Testa upsert de peça faltante preservando status alterado manualmente pelo gestor
    await pg.exec(`
      INSERT INTO ai_missing_parts_signals (
        id, tenant_id, conversation_id, audit_id, operator_id, sector_id, contact_id,
        contact_name, part_name_raw, part_name_normalized, part_type, machine_model,
        evidence_quote, confidence, status
      ) VALUES (
        'mp-1', 'tecfag', 'conv-1', 'aud-1', 'op-1', 'sec-pecas', 'ct-1',
        'Cliente A', 'Resistência 300mm', 'resistencia 300mm', 'peca', 'DZ-600',
        'Infelizmente não temos em pronta entrega.', 0.92, 'open'
      );
      UPDATE ai_missing_parts_signals SET status = 'sent_to_purchasing' WHERE id = 'mp-1';
      INSERT INTO ai_missing_parts_signals (
        id, tenant_id, conversation_id, audit_id, operator_id, sector_id, contact_id,
        contact_name, part_name_raw, part_name_normalized, part_type, machine_model,
        evidence_quote, confidence, status
      ) VALUES (
        'mp-1-dup', 'tecfag', 'conv-1', 'aud-1', 'op-1', 'sec-pecas', 'ct-1',
        'Cliente A', 'Resistência 300mm', 'resistencia 300mm', 'peca', 'DZ-600',
        'Infelizmente não temos essa resistência em pronta entrega.', 0.95, 'open'
      )
      ON CONFLICT (tenant_id, conversation_id, part_name_normalized)
      DO UPDATE SET evidence_quote = EXCLUDED.evidence_quote, confidence = EXCLUDED.confidence;
    `);

    const mpRows = await pg.query<{ status: string; confidence: number }>(
      `SELECT status, confidence FROM ai_missing_parts_signals WHERE tenant_id = 'tecfag'`,
    );
    expect(mpRows.rows.length).toBe(1);
    expect(mpRows.rows[0].status).toBe("sent_to_purchasing");
    expect(mpRows.rows[0].confidence).toBeCloseTo(0.95, 2);

    // Isolamento multi-tenant: valem não vê sinais de tecfag
    const valemRows = await pg.query(
      `SELECT * FROM ai_missing_parts_signals WHERE tenant_id = 'valem'`,
    );
    expect(valemRows.rows.length).toBe(0);

    await pg.close();
  });

  test("renderOneOnOneDeckPdf gera PDF binário 16:9 (960x540pt) válido nos modos team e individual sem emojis/erros WinAnsi", async () => {
    expect(safeWinAnsi("Atenção ✅ → ≥ 90% · Máquina DZ-600")).toBe(
      "Atenção  -> >= 90% · Máquina DZ-600",
    );

    const baseDeck: OneOnOneDeckPayload = {
      deckId: "deck-test-1",
      tenantId: "tecfag",
      companyName: "Grupo Tecfag",
      personaName: "Fagner",
      scopeKey: "sectors:s-pv,s-sup",
      scopeLabel: "Pós-Venda & Suporte Técnico",
      periodKey: "month:2026-11",
      periodLabel: "Novembro de 2026",
      previousPeriodLabel: "Outubro de 2026",
      mode: "team",
      targetOperatorId: null,
      targetOperatorName: null,
      generatedAt: "2026-12-08T12:00:00.000Z",
      aiSynthesized: true,
      executive: {
        totalHandled: 412,
        prevTotalHandled: 350,
        handledDeltaPct: 18,
        totalCompleted: 389,
        overallSlaPct: 93.4,
        withinSlaCount: 385,
        totalSlaSamples: 412,
        overallMedianSeconds: 540,
        prevMedianSeconds: 660,
        overallAvgSeconds: 1840,
        npsIndex: 64,
        prevNpsIndex: 55,
        avgNps10: 8.7,
        promotersPct: 72,
        passivesPct: 20,
        detractorsPct: 8,
        auditedCount: 120,
        resolutionRatePct: 91,
        over24hTotal: 3,
        summaryLine:
          "Volume cresceu 18% frente a Outubro de 2026 com NPS IA em 64 e mediana de 9 min.",
      },
      operators: [
        {
          operatorId: "op-1",
          operatorName: "Raiane Aguiar",
          sectorName: "Pós-Venda",
          handledCurrent: 220,
          handledPrevious: 180,
          handledDelta: 40,
          sharePct: 53.4,
          completedCurrent: 210,
          slaPct: 95,
          slaSampleCount: 220,
          avgResponseSeconds: 920,
          medianResponseSeconds: 480,
          over24hCount: 1,
          npsIndex: 74,
          avgNps10: 9.1,
          avgQaScore: 91,
          auditedCount: 65,
          promoters: 52,
          passives: 9,
          detractors: 4,
          topCategories: [{ label: "Entrega / Rastreio", count: 31 }],
          strengths: "Maior volume do mês com NPS 74 e mediana de 8 min 🚀.",
          attention: "4 casos detratores ligados a atraso de transportadora.",
          focus: "Acompanhar preventivamente pedidos em atraso acima de 48h.",
        },
        {
          operatorId: "op-2",
          operatorName: "Tiago Suporte",
          sectorName: "Suporte Técnico",
          handledCurrent: 192,
          handledPrevious: 170,
          handledDelta: 22,
          sharePct: 46.6,
          completedCurrent: 179,
          slaPct: 91,
          slaSampleCount: 192,
          avgResponseSeconds: 2100,
          medianResponseSeconds: 600,
          over24hCount: 2,
          npsIndex: 52,
          avgNps10: 8.2,
          avgQaScore: 84,
          auditedCount: 55,
          promoters: 35,
          passives: 14,
          detractors: 6,
          topCategories: [{ label: "Defeito Técnico", count: 29 }],
          strengths: "Resolução técnica consistente em DZ-600 e TDM100P.",
          attention: "2 ciclos acima de 24h elevaram a média para 35 min.",
          focus: "Revisar retorno de videochamadas pendentes no fim do expediente.",
        },
      ],
      recurrences: {
        totalClassified: 120,
        byCategory: [
          { label: "Entrega / Rastreio", count: 42, sharePct: 35 },
          { label: "Defeito Técnico", count: 38, sharePct: 31.7 },
          { label: "Cotação de Frete", count: 24, sharePct: 20 },
        ],
        byMachine: [
          { machineModel: "DZ-600", count: 19, topProblem: "Defeito Técnico" },
          { machineModel: "TDM100P", count: 14, topProblem: "Dúvida de Operação" },
        ],
        missingPartsTop: [
          { partName: "Resistência de Selagem 300mm", machineModel: "DZ-600", count: 7 },
        ],
      },
      highlights: [
        {
          title: "Maior volume do período",
          operatorName: "Raiane Aguiar",
          detail: "220 atendimentos (+40 vs. Outubro) com 95% de SLA.",
        },
      ],
      criticalCases: [
        {
          conversationId: "conv-1",
          operatorId: "op-1",
          operatorName: "Raiane Aguiar",
          contactName: "Indústria Alfa",
          categoryLabel: "Entrega / Rastreio",
          machineModel: "DZ-600",
          reasonLabel: "NPS 5/10 (Detrator)",
          durationSeconds: null,
          npsScore: 5,
        },
      ],
      cyclePriorities: [
        { title: "Reduzir atrasos >24h", detail: "Revisar 3 casos prolongados com a liderança." },
        {
          title: "Atuar em DZ-600",
          detail: "Criar guia rápido de regulagem para diminuir chamados.",
        },
        {
          title: "Repor Resistência 300mm",
          detail: "Encaminhar lista de 7 demandas ao setor de Compras.",
        },
      ],
      methodology: {
        scopeNote: "Recorte Pós-Venda & Suporte em Novembro de 2026.",
        timingNote: "Média e mediana sobre tempos positivos.",
        qualityNote: "NPS Implícito IA e Recorrências avaliados via Vertex AI.",
      },
    };

    const editedDeck = applyDeckOverrides(baseDeck, {
      operators: {
        "op-1": { focus: "Foco customizado pela Patrícia para a reunião 1:1." },
      },
    });
    expect(editedDeck.operators[0].focus).toBe(
      "Foco customizado pela Patrícia para a reunião 1:1.",
    );

    // 1. Modo Team
    const teamPdfBytes = await renderOneOnOneDeckPdf(editedDeck);
    const teamPdf = await PDFDocument.load(teamPdfBytes);
    expect(teamPdf.getPageCount()).toBeGreaterThanOrEqual(10);
    const firstSize = teamPdf.getPage(0).getSize();
    expect(firstSize.width).toBe(960);
    expect(firstSize.height).toBe(540);

    // 2. Modo Individual (Privado — apenas 1 operador)
    const indivDeck: OneOnOneDeckPayload = {
      ...editedDeck,
      mode: "individual",
      targetOperatorId: "op-1",
      targetOperatorName: "Raiane Aguiar",
      operators: [editedDeck.operators[0]],
      criticalCases: editedDeck.criticalCases.filter((c) => c.operatorId === "op-1"),
    };
    const indivPdfBytes = await renderOneOnOneDeckPdf(indivDeck);
    const indivPdf = await PDFDocument.load(indivPdfBytes);
    expect(indivPdf.getPageCount()).toBeGreaterThanOrEqual(4);
    expect(indivPdf.getPageCount()).toBeLessThanOrEqual(6);
  });

  test("Regressão postgres.js: nenhuma query passa sql`COALESCE(...)` para gte/lte com Date e conv-rdc finalizados com msgs novas são incluídos", () => {
    const qualitySrc = readFileSync(
      new URL("../src/routes/api/gestao/quality-analytics.ts", import.meta.url),
      "utf8",
    );
    const deckSrc = readFileSync(
      new URL("../src/lib/one-on-one-deck-builder.ts", import.meta.url),
      "utf8",
    );
    const auditSrc = readFileSync(new URL("../src/lib/audit-service.ts", import.meta.url), "utf8");
    const reportSrc = readFileSync(
      new URL("../src/lib/report-builder.ts", import.meta.url),
      "utf8",
    );

    // 1. Nunca usar gte(auditTimeExpr, Date) ou lte(auditTimeExpr, Date) — postgres.js rejeita Date bruto em SQL cru
    expect(qualitySrc).not.toMatch(/\b(gte|lte)\(\s*auditTimeExpr\b/);
    expect(deckSrc).not.toMatch(/\b(gte|lte)\(\s*auditTimeExpr\b/);
    expect(qualitySrc).toContain(".toISOString()}::timestamptz");
    expect(deckSrc).toContain(".toISOString()}::timestamptz");

    // 2. Clientes recorrentes conv-rdc-* com mensagens reais (provider <> 'rd_conversas') não devem ser bloqueados quando finalizados
    expect(qualitySrc).toContain("COALESCE(m.provider, '') <> 'rd_conversas'");
    expect(qualitySrc).not.toContain(
      "NOT (c.id LIKE 'conv-rdc-%' AND c.queue_state = 'finalizados')",
    );
    expect(deckSrc).not.toContain(
      "LIKE 'conv-rdc-%' AND ${conversations.queueState} = 'finalizados'",
    );
    expect(auditSrc).not.toContain(
      "NOT (c.id LIKE 'conv-rdc-%' AND c.queue_state = 'finalizados')",
    );

    // 3. report-builder não referencia openPipelineCount não declarado
    expect(reportSrc).not.toMatch(/if\s*\(\s*openPipelineCount\s*>/);
  });

  test("hydrateDeckOperatorAvatars e renderOneOnOneDeckPdf incorporam fotos circulares (WebP/PNG), caem em iniciais e bloqueiam avatar cross-tenant", async () => {
    const sharp = (await import("sharp")).default;
    const sampleWebp = await sharp({
      create: {
        width: 96,
        height: 96,
        channels: 4,
        background: { r: 172, g: 28, b: 40, alpha: 1 },
      },
    })
      .webp()
      .toBuffer();
    const webpDataUrl = `data:image/webp;base64,${sampleWebp.toString("base64")}`;

    const cachedDeckWithoutAvatars: OneOnOneDeckPayload = {
      deckId: "deck-avatar-test",
      tenantId: "tecfag",
      companyName: "Grupo Tecfag",
      personaName: "Fagner",
      scopeKey: "sectors:s-sup",
      scopeLabel: "Suporte Técnico",
      periodKey: "month:2026-12",
      periodLabel: "Dezembro de 2026",
      previousPeriodLabel: "Novembro de 2026",
      mode: "team",
      targetOperatorId: null,
      targetOperatorName: null,
      generatedAt: "2026-12-08T13:20:00.000Z",
      aiSynthesized: false,
      executive: {
        totalHandled: 80,
        prevTotalHandled: 60,
        handledDeltaPct: 33,
        totalCompleted: 72,
        overallSlaPct: 88,
        withinSlaCount: 70,
        totalSlaSamples: 80,
        overallMedianSeconds: 180,
        prevMedianSeconds: 240,
        overallAvgSeconds: 420,
        npsIndex: 42,
        prevNpsIndex: 30,
        avgNps10: 8.1,
        promotersPct: 55,
        passivesPct: 32,
        detractorsPct: 13,
        auditedCount: 40,
        resolutionRatePct: 90,
        over24hTotal: 0,
        summaryLine: "Resumo de teste com fotos de operadores.",
      },
      operators: [
        {
          operatorId: "op-mv",
          operatorName: "Maria Vitoria",
          sectorName: "Suporte Técnico",
          handledCurrent: 47,
          handledPrevious: 35,
          handledDelta: 12,
          sharePct: 58.8,
          completedCurrent: 42,
          slaPct: 91,
          slaSampleCount: 47,
          avgResponseSeconds: 300,
          medianResponseSeconds: 120,
          over24hCount: 0,
          npsIndex: 50,
          avgNps10: 8.6,
          avgQaScore: 86,
          auditedCount: 20,
          promoters: 12,
          passives: 6,
          detractors: 2,
          topCategories: [{ label: "Suporte", count: 15 }],
          strengths: "Ótimo volume.",
          attention: "Sem desvios.",
          focus: "Manter ritmo.",
        },
        {
          operatorId: "op-kc",
          operatorName: "Keicy Cardoso",
          sectorName: "Peças",
          handledCurrent: 33,
          handledPrevious: 25,
          handledDelta: 8,
          sharePct: 41.2,
          completedCurrent: 30,
          slaPct: 84,
          slaSampleCount: 33,
          avgResponseSeconds: 240,
          medianResponseSeconds: 120,
          over24hCount: 0,
          npsIndex: 30,
          avgNps10: 7.5,
          avgQaScore: 78,
          auditedCount: 20,
          promoters: 8,
          passives: 10,
          detractors: 2,
          topCategories: [{ label: "Peças", count: 12 }],
          strengths: "Agilidade.",
          attention: "Acompanhar estoque.",
          focus: "Confirmar prazos.",
        },
      ],
      recurrences: {
        totalClassified: 27,
        byCategory: [{ label: "Suporte", count: 15, sharePct: 55.6 }],
        byMachine: [{ machineModel: "DZ-600", count: 8, topProblem: "Suporte" }],
        missingPartsTop: [],
      },
      highlights: [
        {
          title: "Maior volume do período",
          operatorName: "Maria Vitoria",
          detail: "47 atendimentos conduzidos (58.8% da equipe).",
        },
        {
          title: "Resposta mais rápida",
          operatorName: "Keicy Cardoso",
          detail: "Mediana de 2 min por resposta com SLA de 84%.",
        },
      ],
      criticalCases: [
        {
          conversationId: "conv-av-1",
          operatorId: "op-mv",
          operatorName: "Maria Vitoria",
          contactName: "Cliente Teste",
          categoryLabel: "Suporte",
          machineModel: "DZ-600",
          reasonLabel: "NPS 5/10 (Detrator)",
          durationSeconds: null,
          npsScore: 5,
        },
      ],
      cyclePriorities: [
        { title: "Foco 1", detail: "Detalhe 1." },
        { title: "Foco 2", detail: "Detalhe 2." },
        { title: "Foco 3", detail: "Detalhe 3." },
      ],
      methodology: {
        scopeNote: "Escopo teste.",
        timingNote: "Tempos teste.",
        qualityNote: "Qualidade teste.",
      },
    };

    // Hidratação retroativa de cache:
    // - Maria Vitoria recebe foto WebP real (data:image/webp)
    // - Keicy Cardoso recebe URL cross-tenant (valem/avatars/...) que DEVE ser bloqueada e cair em iniciais
    const hydrated = hydrateDeckOperatorAvatars(cachedDeckWithoutAvatars, [
      { id: "op-mv", name: "Maria Vitoria", avatar: webpDataUrl },
      {
        id: "op-kc",
        name: "Keicy Cardoso",
        avatar: "/api/media/object?key=valem/avatars/objects/00/11/fake.jpg&kind=avatar",
      },
    ]);

    expect(hydrated.operators[0].operatorAvatar).toBe(webpDataUrl);
    expect(hydrated.highlights[0].operatorId).toBe("op-mv");
    expect(hydrated.highlights[0].operatorAvatar).toBe(webpDataUrl);
    expect(hydrated.highlights[0].sectorName).toBe("Suporte Técnico");
    expect(hydrated.criticalCases[0].operatorAvatar).toBe(webpDataUrl);

    // Renderização PDF em modo team com foto WebP convertida em PNG circular + fallback de iniciais sem erro
    const pdfBytes = await renderOneOnOneDeckPdf(hydrated);
    const pdfDoc = await PDFDocument.load(pdfBytes);
    expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(10);

    // Confirma que a imagem PNG circular foi realmente incorporada como XObject no PDF
    const rawPdfAscii = Buffer.from(pdfBytes).toString("latin1");
    expect(rawPdfAscii).toContain("/Subtype /Image");
  });
});
