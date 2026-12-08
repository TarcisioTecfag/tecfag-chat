import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  buildScopeKey,
  inferSectorReportProfile,
  matchesScopedConversation,
  matchesScopedDealOrTask,
  matchesScopedOperator,
  resolveGestaoScopeFromData,
  resolveScopeReportProfile,
  type RawScopeOperator,
  type RawScopeSector,
} from "../src/lib/gestao-scope";
import {
  buildFallbackAnalysis,
  buildScopedReportId,
  matchesDealForScope,
  matchesDealReportProfile,
  REPORT_BUILDER_VERSION,
  type RawKpis,
} from "../src/lib/report-builder";
import { reportRowNeedsHeal } from "../src/routes/api/gestao/reports-v2";
import {
  getGestaoResponseCache,
  invalidateAllGestaoCachesForTenant,
} from "../src/lib/gestao-response-cache";

const OPERATORS: RawScopeOperator[] = [
  { id: "op-admin", name: "Diretor Admin", role: "admin", isOnline: true },
  {
    id: "op-patricia",
    name: "Patricia Pileggi",
    role: "admin",
    isOnline: true,
    restrictGestaoToManagedSectors: false,
  },
  {
    id: "op-vinicius",
    name: "Vinicius Comercial",
    role: "admin",
    isOnline: true,
    restrictGestaoToManagedSectors: false,
  },
  {
    id: "op-rodolfo",
    name: "Rodolfo Financeiro",
    role: "agent",
    isOnline: true,
    restrictGestaoToManagedSectors: true,
  },
  { id: "op-sup-1", name: "Maria Suporte", role: "agent", isOnline: true },
  { id: "op-pos-1", name: "Lucimara PosVenda", role: "agent", isOnline: true },
  { id: "op-adm-1", name: "Roseli Recepcao", role: "agent", isOnline: false },
  { id: "op-maq-1", name: "Beatriz Maquinas", role: "agent", isOnline: true },
  { id: "op-per-1", name: "Adriano Personnalite", role: "agent", isOnline: true },
  { id: "op-fin-1", name: "Jessica Financeiro", role: "agent", isOnline: true },
];

const SECTORS: RawScopeSector[] = [
  {
    id: "sec-admins",
    name: "Administradores",
    operatorIds: ["op-admin", "op-patricia", "op-vinicius"],
    managerIds: [],
  },
  {
    id: "sec-suporte",
    name: "Suporte Técnico",
    operatorIds: ["op-sup-1"],
    managerIds: ["op-patricia"],
  },
  {
    id: "sec-posvenda",
    name: "Pós venda",
    operatorIds: ["op-pos-1"],
    managerIds: ["op-patricia"],
  },
  {
    id: "sec-recepcao",
    name: "Recepção",
    operatorIds: ["op-adm-1"],
    managerIds: ["op-patricia"],
  },
  {
    id: "sec-maquinas",
    name: "Máquinas",
    operatorIds: ["op-maq-1"],
    managerIds: ["op-vinicius"],
  },
  {
    id: "sec-personnalite",
    name: "Personnalité",
    operatorIds: ["op-per-1"],
    managerIds: ["op-vinicius"],
  },
  {
    id: "sec-financeiro",
    name: "Financeiro",
    operatorIds: ["op-fin-1"],
    managerIds: ["op-rodolfo"],
  },
];

describe("resolveGestaoScopeFromData & matchers", () => {
  test("gestor entra automaticamente filtrado em Minha Gestão incluindo seus próprios atendimentos", () => {
    const scope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-patricia",
      viewerOperatorName: "Patricia Pileggi",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams(),
    });

    expect(scope.isManager).toBe(true);
    expect(scope.isLocked).toBe(false);
    expect(scope.mode).toBe("managed");
    expect(scope.isFiltered).toBe(true);
    expect(scope.includeUnassigned).toBe(false);
    expect(scope.selectedSectorIds.sort()).toEqual(["sec-posvenda", "sec-recepcao", "sec-suporte"]);

    // Inclui operadores dos 3 setores geridos + a própria Patrícia (que está em Administradores)
    expect(matchesScopedOperator(scope, "op-sup-1")).toBe(true);
    expect(matchesScopedOperator(scope, "op-pos-1")).toBe(true);
    expect(matchesScopedOperator(scope, "op-adm-1")).toBe(true);
    expect(matchesScopedOperator(scope, "op-patricia")).toBe(true);

    // Exclui outros setores e outros gestores
    expect(matchesScopedOperator(scope, "op-maq-1")).toBe(false);
    expect(matchesScopedOperator(scope, "op-per-1")).toBe(false);
    expect(matchesScopedOperator(scope, "op-fin-1")).toBe(false);
    expect(matchesScopedOperator(scope, "op-vinicius")).toBe(false);
  });

  test("gestor expansível pode alternar para Empresa Toda ou incluir fila órfã", () => {
    const allScope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-patricia",
      viewerOperatorName: "Patricia Pileggi",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams({ scope: "all" }),
    });
    expect(allScope.mode).toBe("all");
    expect(allScope.isFiltered).toBe(false);
    expect(allScope.includeUnassigned).toBe(true);
    expect(matchesScopedOperator(allScope, "op-maq-1")).toBe(true);

    const withOrphans = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-patricia",
      viewerOperatorName: "Patricia Pileggi",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams({ scope: "managed", includeUnassigned: "1" }),
    });
    expect(withOrphans.mode).toBe("managed");
    expect(withOrphans.includeUnassigned).toBe(true);
    expect(
      matchesScopedConversation(withOrphans, {
        operatorId: null,
        sectorId: null,
        queueState: "fila",
      }),
    ).toBe(true);
  });

  test("gestor travado (restrictGestaoToManagedSectors=true) não consegue burlar escopo via query string", () => {
    const scope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-rodolfo",
      viewerOperatorName: "Rodolfo Financeiro",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams({
        scope: "all",
        sectorIds: "sec-maquinas,sec-suporte",
        operatorId: "op-maq-1",
        includeUnassigned: "1",
      }),
    });

    expect(scope.isManager).toBe(true);
    expect(scope.isLocked).toBe(true);
    expect(scope.mode).toBe("managed");
    expect(scope.selectedSectorIds).toEqual(["sec-financeiro"]);
    expect(scope.requestedOperatorId).toBeNull();
    expect(scope.includeUnassigned).toBe(false);
    expect(scope.visibleSectors.map((s) => s.id)).toEqual(["sec-financeiro"]);
    expect(scope.visibleOperators.map((o) => o.id).sort()).toEqual(["op-fin-1", "op-rodolfo"]);

    expect(matchesScopedOperator(scope, "op-fin-1")).toBe(true);
    expect(matchesScopedOperator(scope, "op-rodolfo")).toBe(true);
    expect(matchesScopedOperator(scope, "op-maq-1")).toBe(false);
    expect(
      matchesScopedConversation(scope, {
        operatorId: null,
        sectorId: null,
        queueState: "fila",
      }),
    ).toBe(false);
  });

  test("pertencimento de conversas: fila com setor/deal/carteira entra, órfã oculta por padrão e transferência não vaza sectorId antigo", () => {
    const scope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-patricia",
      viewerOperatorName: "Patricia Pileggi",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams(),
    });

    // Fila sem operador mas com sectorId do setor dela -> entra
    expect(
      matchesScopedConversation(scope, {
        operatorId: null,
        sectorId: "sec-suporte",
        queueState: "fila",
      }),
    ).toBe(true);

    // Fila sem operador e sem sectorId, mas carteira ou deal do time dela -> entra
    expect(
      matchesScopedConversation(scope, {
        operatorId: null,
        sectorId: null,
        queueState: "fila",
        walletOperatorId: "op-pos-1",
      }),
    ).toBe(true);
    expect(
      matchesScopedConversation(scope, {
        operatorId: null,
        sectorId: null,
        queueState: "fila",
        dealOperatorId: "op-sup-1",
      }),
    ).toBe(true);

    // Fila totalmente órfã -> oculta por padrão
    expect(
      matchesScopedConversation(scope, {
        operatorId: null,
        sectorId: null,
        queueState: "fila",
      }),
    ).toBe(false);

    // Conversa transferida para Máquinas com sectorId legado de Suporte -> NÃO vaza para Patrícia
    expect(
      matchesScopedConversation(scope, {
        operatorId: "op-maq-1",
        sectorId: "sec-suporte",
        queueState: "meus",
      }),
    ).toBe(false);
  });

  test("funil compartilhado (CRM / Tarefas) isola por operadores do escopo e inclui cards do próprio gestor", () => {
    const viniScope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-vinicius",
      viewerOperatorName: "Vinicius Comercial",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams(),
    });

    expect(matchesScopedDealOrTask(viniScope, { operatorId: "op-maq-1" })).toBe(true);
    expect(matchesScopedDealOrTask(viniScope, { operatorId: "op-per-1" })).toBe(true);
    expect(matchesScopedDealOrTask(viniScope, { operatorId: "op-vinicius" })).toBe(true);
    expect(matchesScopedDealOrTask(viniScope, { operatorId: "op-sup-1" })).toBe(false);
    expect(
      matchesScopedDealOrTask(viniScope, {
        operatorId: "op-sup-1",
        assignedOperatorIds: ["op-sup-1", "op-maq-1"],
      }),
    ).toBe(true);
    expect(matchesScopedDealOrTask(viniScope, { operatorId: null })).toBe(false);
  });

  test("Admin sem setores gerenciados abre em Toda Empresa e recebe presets de gestão automáticos", () => {
    const adminScope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-admin",
      viewerOperatorName: "Diretor Admin",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams(),
    });

    expect(adminScope.isManager).toBe(false);
    expect(adminScope.mode).toBe("all");
    expect(adminScope.managerPresets.map((p) => p.managerId).sort()).toEqual([
      "op-patricia",
      "op-rodolfo",
      "op-vinicius",
    ]);

    // Ao clicar no preset da Patrícia, inclui também atendimentos da própria Patrícia
    const adminViewingPatricia = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-admin",
      viewerOperatorName: "Diretor Admin",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams({ presetManagerId: "op-patricia" }),
    });
    expect(adminViewingPatricia.isFiltered).toBe(true);
    expect(matchesScopedOperator(adminViewingPatricia, "op-sup-1")).toBe(true);
    expect(matchesScopedOperator(adminViewingPatricia, "op-patricia")).toBe(true);
    expect(matchesScopedOperator(adminViewingPatricia, "op-maq-1")).toBe(false);
  });

  test("retrocompatibilidade preservada para tenant sem gestores com setor Comercial", () => {
    const legacySectors: RawScopeSector[] = [
      { id: "sec-com", name: "Comercial", operatorIds: ["op-maq-1"], managerIds: [] },
      { id: "sec-fin", name: "Financeiro", operatorIds: ["op-fin-1"], managerIds: [] },
    ];
    const scope = resolveGestaoScopeFromData({
      tenantId: "legacy-tenant",
      viewerOperatorId: "op-admin",
      viewerOperatorName: "Admin",
      sectors: legacySectors,
      operators: OPERATORS,
      searchParams: new URLSearchParams(),
      allowLegacyComercialFallback: true,
    });

    expect(scope.tenantHasAnyManagers).toBe(false);
    expect(scope.legacyComercialOperatorIds).toEqual(["op-maq-1"]);
    expect(matchesScopedOperator(scope, "op-maq-1")).toBe(true);
    expect(matchesScopedOperator(scope, "op-fin-1")).toBe(false);

    // Quando solicita scope=all explicitamente, libera todos os setores
    const explicitAll = resolveGestaoScopeFromData({
      tenantId: "legacy-tenant",
      viewerOperatorId: "op-admin",
      viewerOperatorName: "Admin",
      sectors: legacySectors,
      operators: OPERATORS,
      searchParams: new URLSearchParams({ scope: "all" }),
      allowLegacyComercialFallback: true,
    });
    expect(explicitAll.legacyComercialOperatorIds).toBeNull();
    expect(matchesScopedOperator(explicitAll, "op-fin-1")).toBe(true);
  });

  test("buildScopeKey e buildScopedReportId são determinísticos e preservam IDs globais legados", () => {
    expect(buildScopeKey([])).toBe("all");
    expect(buildScopeKey(["sec-b", "sec-a", "sec-b"])).toBe("sectors:sec-a,sec-b");

    // Relatório global mantém formato legado exato
    expect(buildScopedReportId("tecfag", "daily", "2026-12-07", "all")).toBe("d-2026-12-07-tecfag");
    expect(buildScopedReportId("tecfag", "weekly", "2026-W50", "all")).toBe("2026-W50-tecfag");

    // Relatório segmentado é determinístico independente da ordem dos setores
    const key1 = buildScopeKey(["sec-suporte", "sec-posvenda"]);
    const key2 = buildScopeKey(["sec-posvenda", "sec-suporte"]);
    expect(key1).toBe(key2);
    const id1 = buildScopedReportId("tecfag", "daily", "2026-12-07", key1);
    const id2 = buildScopedReportId("tecfag", "daily", "2026-12-07", key2);
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^d-2026-12-07-tecfag-sc-[a-f0-9]{10}$/);
  });

  test("migração 0078 está registrada no apply-platform-access-migration.mjs e executa idempotentemente no PostgreSQL", async () => {
    const runnerPath = resolve(import.meta.dir, "../scripts/apply-platform-access-migration.mjs");
    const migrationPath = resolve(
      import.meta.dir,
      "../src/db/migrations/0078_sector_managers_and_gestao_scope.sql",
    );
    const runnerContent = readFileSync(runnerPath, "utf8");
    const sqlContent = readFileSync(migrationPath, "utf8");

    expect(runnerContent).toContain('name: "0078_sector_managers_and_gestao_scope"');
    expect(runnerContent).toContain(
      "../src/db/migrations/0078_sector_managers_and_gestao_scope.sql",
    );

    const pg = new PGlite();
    try {
      await pg.exec(`
        CREATE TABLE sectors (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          name TEXT NOT NULL,
          operator_ids JSONB NOT NULL DEFAULT '[]'::jsonb
        );
        CREATE TABLE operators (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          name TEXT NOT NULL
        );
        CREATE TABLE ai_reports (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          type TEXT NOT NULL,
          period TEXT NOT NULL,
          report_markdown TEXT NOT NULL
        );
      `);
      // Aplica duas vezes para provar idempotência e compatibilidade com Postgres real
      await pg.exec(sqlContent);
      await pg.exec(sqlContent);

      const cols = await pg.query<{ table_name: string; column_name: string }>(`
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE column_name IN (
          'manager_ids',
          'restrict_gestao_to_managed_sectors',
          'scope_key',
          'scope_label',
          'scope_sector_ids'
        )
        ORDER BY table_name, column_name
      `);
      expect(cols.rows).toEqual([
        { table_name: "ai_reports", column_name: "scope_key" },
        { table_name: "ai_reports", column_name: "scope_label" },
        { table_name: "ai_reports", column_name: "scope_sector_ids" },
        { table_name: "operators", column_name: "restrict_gestao_to_managed_sectors" },
        { table_name: "sectors", column_name: "manager_ids" },
      ]);
    } finally {
      await pg.close();
    }
  });

  test("resolveScopeReportProfile classifica Pós-Venda/Suporte, Financeiro, Comercial e Misto corretamente", () => {
    expect(inferSectorReportProfile("Suporte Técnico")).toBe("pos_venda");
    expect(inferSectorReportProfile("Pós venda")).toBe("pos_venda");
    expect(inferSectorReportProfile("Financeiro")).toBe("financeiro");
    expect(inferSectorReportProfile("Máquinas")).toBe("comercial");
    expect(inferSectorReportProfile("Comercial", "pos_venda")).toBe("pos_venda");

    const patriciaScope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-patricia",
      viewerOperatorName: "Patricia Pileggi",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams(),
    });
    expect(patriciaScope.scopeReportProfile).toBe("pos_venda");

    const rodolfoScope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-rodolfo",
      viewerOperatorName: "Rodolfo Financeiro",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams(),
    });
    expect(rodolfoScope.scopeReportProfile).toBe("financeiro");

    const viniScope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-vinicius",
      viewerOperatorName: "Vinicius Comercial",
      sectors: SECTORS,
      operators: OPERATORS,
      searchParams: new URLSearchParams(),
    });
    expect(viniScope.scopeReportProfile).toBe("comercial");

    expect(
      resolveScopeReportProfile(
        [
          { id: "s1", name: "Suporte Técnico", reportProfile: "pos_venda" },
          { id: "s2", name: "Máquinas", reportProfile: "comercial" },
        ],
        ["s1", "s2"],
      ),
    ).toBe("misto");

    // Gestão Patrícia com 2 Pós-Venda/Suporte + 1 Peças (comercial) prevalece pos_venda; Peças isolado segue comercial
    const patriciaMixSectors = [
      { id: "s-sup", name: "Suporte Técnico", reportProfile: "pos_venda" },
      { id: "s-pos", name: "Pós venda", reportProfile: "pos_venda" },
      { id: "s-pec", name: "Peças", reportProfile: "comercial" },
    ];
    expect(
      resolveScopeReportProfile(patriciaMixSectors, ["s-sup", "s-pos", "s-pec"]),
    ).toBe("pos_venda");
    expect(resolveScopeReportProfile(patriciaMixSectors, ["s-pec"])).toBe("comercial");
  });

  test("reportRowNeedsHeal dispara auto-cura em rascunhos antigos/zerados/perfil divergente e protege aprovados", () => {
    expect(REPORT_BUILDER_VERSION).toBeGreaterThanOrEqual(2);

    // Rascunho antigo sem builderVersion -> deve curar mesmo quando já existem 5 relatórios no banco
    expect(
      reportRowNeedsHeal(
        { stage: "rascunho", reportData: { kpis: { volume: 12 }, reportProfile: "pos_venda" } },
        "sectors:sec-suporte",
        "pos_venda",
      ),
    ).toBe(true);

    // Rascunho v2 mas com volume 0 -> deve tentar curar
    expect(
      reportRowNeedsHeal(
        {
          stage: "rascunho",
          reportData: {
            builderVersion: REPORT_BUILDER_VERSION,
            kpis: { volume: 0 },
            reportProfile: "pos_venda",
          },
        },
        "sectors:sec-suporte",
        "pos_venda",
      ),
    ).toBe(true);

    // Rascunho v2 mas com perfil comercial quando setor é pos_venda -> deve curar
    expect(
      reportRowNeedsHeal(
        {
          stage: "rascunho",
          reportData: {
            builderVersion: REPORT_BUILDER_VERSION,
            kpis: { volume: 15 },
            reportProfile: "comercial",
          },
        },
        "sectors:sec-suporte",
        "pos_venda",
      ),
    ).toBe(true);

    // Rascunho v2 já curado com perfil correto e volume > 0 -> não reprocessa
    expect(
      reportRowNeedsHeal(
        {
          stage: "rascunho",
          reportData: {
            builderVersion: REPORT_BUILDER_VERSION,
            kpis: { volume: 22 },
            reportProfile: "pos_venda",
          },
        },
        "sectors:sec-suporte",
        "pos_venda",
      ),
    ).toBe(false);

    // Relatório já aprovado/enviado ou global 'all' -> nunca sobrescreve
    expect(
      reportRowNeedsHeal(
        { stage: "aprovado", reportData: { kpis: { volume: 0 } } },
        "sectors:sec-suporte",
        "pos_venda",
      ),
    ).toBe(false);
    expect(
      reportRowNeedsHeal(
        { stage: "rascunho", reportData: { kpis: { volume: 0 } } },
        "all",
        "comercial",
      ),
    ).toBe(false);
  });

  test("migração 0079 está registrada no apply-platform-access-migration.mjs e auto-classifica setores no PostgreSQL", async () => {
    const runnerPath = resolve(import.meta.dir, "../scripts/apply-platform-access-migration.mjs");
    const migrationPath = resolve(
      import.meta.dir,
      "../src/db/migrations/0079_sector_report_profile.sql",
    );
    const runnerContent = readFileSync(runnerPath, "utf8");
    const sqlContent = readFileSync(migrationPath, "utf8");

    expect(runnerContent).toContain('name: "0079_sector_report_profile"');
    expect(runnerContent).toContain("../src/db/migrations/0079_sector_report_profile.sql");

    const pg = new PGlite();
    try {
      await pg.exec(`
        CREATE TABLE sectors (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          name TEXT NOT NULL,
          operator_ids JSONB NOT NULL DEFAULT '[]'::jsonb
        );
        INSERT INTO sectors (id, tenant_id, name) VALUES
          ('s1', 't1', 'Suporte Técnico'),
          ('s2', 't1', 'Pós venda'),
          ('s3', 't1', 'Financeiro'),
          ('s4', 't1', 'Máquinas'),
          ('s5', 't2', 'Comercial');
      `);
      // Executa 2x para provar idempotência
      await pg.exec(sqlContent);
      await pg.exec(sqlContent);

      const rows = await pg.query<{ id: string; report_profile: string }>(
        `SELECT id, report_profile FROM sectors ORDER BY id`,
      );
      expect(rows.rows).toEqual([
        { id: "s1", report_profile: "pos_venda" },
        { id: "s2", report_profile: "pos_venda" },
        { id: "s3", report_profile: "financeiro" },
        { id: "s4", report_profile: "comercial" },
        { id: "s5", report_profile: "comercial" },
      ]);
    } finally {
      await pg.close();
    }
  });

  test("gestao-response-cache isola estritamente por tenant, faz coalescing e invalida por tenant", async () => {
    const cache = getGestaoResponseCache<{ value: string }>("test:gestao-iso", {
      ttlMs: 5_000,
      staleWindowMs: 10_000,
      maxEntries: 50,
    });
    cache.clear();

    let computeCountA = 0;
    const [r1, r2] = await Promise.all([
      cache.getOrCompute("tenant-a", "same-key", async () => {
        computeCountA++;
        await new Promise((res) => setTimeout(res, 15));
        return { value: "dados-a" };
      }),
      cache.getOrCompute("tenant-a", "same-key", async () => {
        computeCountA++;
        return { value: "nao-deve-rodar" };
      }),
    ]);

    expect(computeCountA).toBe(1);
    expect(r1.payload.value).toBe("dados-a");
    expect(r2.payload.value).toBe("dados-a");
    expect([r1.status, r2.status].sort()).toEqual(["COALESCED", "MISS"]);

    // Mesmo key em outro tenant NÃO pode vazar dados do tenant-a
    const rb = await cache.getOrCompute("tenant-b", "same-key", async () => ({
      value: "dados-b",
    }));
    expect(rb.status).toBe("MISS");
    expect(rb.payload.value).toBe("dados-b");

    // HIT imediato no tenant-a
    const hitA = await cache.getOrCompute("tenant-a", "same-key", async () => ({
      value: "novo",
    }));
    expect(hitA.status).toBe("HIT");
    expect(hitA.payload.value).toBe("dados-a");

    // Invalidação do tenant-a não derruba o tenant-b
    invalidateAllGestaoCachesForTenant("tenant-a");
    const afterInvA = await cache.getOrCompute("tenant-a", "same-key", async () => ({
      value: "atualizado-a",
    }));
    const stillHitB = await cache.getOrCompute("tenant-b", "same-key", async () => ({
      value: "nao-esperado",
    }));
    expect(afterInvA.status).toBe("MISS");
    expect(afterInvA.payload.value).toBe("atualizado-a");
    expect(stillHitB.status).toBe("HIT");
    expect(stillHitB.payload.value).toBe("dados-b");
  });

  test("modelo híbrido Setor ↔ Funil (Funil ∩ Equipe): isola Suporte Técnico vs Pós-Venda dentro do mesmo funil e bloqueia cards comerciais", () => {
    const pipelines = [
      { id: "pipe-maquinas", name: "FUNIL MÁQUINAS" },
      { id: "pipe-suporte", name: "FUNIL SUPORTE TÉCNICO" },
      { id: "pipe-pecas", name: "FUNIL PEÇAS" },
      { id: "pipe-financeiro", name: "FUNIL FINANCEIRO" },
      { id: "pipe-teste", name: "FUNIL DE TESTE" },
    ];
    const hybridSectors: RawScopeSector[] = [
      {
        id: "sec-suporte",
        name: "Suporte Técnico",
        operatorIds: ["op-sup-1"],
        managerIds: ["op-patricia"],
        pipelineIds: ["pipe-suporte"],
        reportProfile: "pos_venda",
      },
      {
        id: "sec-posvenda",
        name: "Pós venda",
        operatorIds: ["op-pos-1"],
        managerIds: ["op-patricia"],
        pipelineIds: ["pipe-suporte"],
        reportProfile: "pos_venda",
      },
      {
        id: "sec-pecas",
        name: "Peças",
        operatorIds: ["op-maq-1"],
        managerIds: ["op-patricia"],
        pipelineIds: ["pipe-pecas"],
        reportProfile: "comercial",
      },
    ];

    // 1. Apenas setor Pós venda: só aceita cards no FUNIL SUPORTE TÉCNICO cujo dono é de Pós venda
    const posVendaScope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-patricia",
      viewerOperatorName: "Patricia Pileggi",
      sectors: hybridSectors,
      operators: OPERATORS,
      pipelines,
      searchParams: new URLSearchParams({ scope: "sectors", sectorIds: "sec-posvenda" }),
    });
    expect(posVendaScope.linkedPipelineIds).toEqual(["pipe-suporte"]);
    expect(posVendaScope.linkedPipelineNames).toEqual(["FUNIL SUPORTE TÉCNICO"]);

    // Card de Pós-Venda no FUNIL SUPORTE TÉCNICO -> ENTRA
    expect(
      matchesScopedDealOrTask(posVendaScope, {
        operatorId: "op-pos-1",
        pipelineId: "pipe-suporte",
      }),
    ).toBe(true);
    // Card comercial antigo da mesma operadora no FUNIL MÁQUINAS -> BLOQUEADO!
    expect(
      matchesScopedDealOrTask(posVendaScope, {
        operatorId: "op-pos-1",
        pipelineId: "pipe-maquinas",
      }),
    ).toBe(false);
    // Card de Suporte Técnico (outra operadora) no mesmo FUNIL SUPORTE TÉCNICO -> BLOQUEADO no recorte só de Pós venda!
    expect(
      matchesScopedDealOrTask(posVendaScope, {
        operatorId: "op-sup-1",
        pipelineId: "pipe-suporte",
      }),
    ).toBe(false);

    // 2. Minha Gestão (Patrícia): inclui FUNIL SUPORTE TÉCNICO + FUNIL PEÇAS e toda a equipe dela
    const patriciaScope = resolveGestaoScopeFromData({
      tenantId: "tenant-a",
      viewerOperatorId: "op-patricia",
      viewerOperatorName: "Patricia Pileggi",
      sectors: hybridSectors,
      operators: OPERATORS,
      pipelines,
      searchParams: new URLSearchParams({ scope: "managed" }),
    });
    expect(patriciaScope.linkedPipelineIds).toEqual(["pipe-pecas", "pipe-suporte"]);
    expect(
      matchesScopedDealOrTask(patriciaScope, {
        operatorId: "op-sup-1",
        pipelineId: "pipe-suporte",
      }),
    ).toBe(true);
    expect(
      matchesScopedDealOrTask(patriciaScope, {
        operatorId: "op-pos-1",
        pipelineId: "pipe-suporte",
      }),
    ).toBe(true);
    expect(
      matchesScopedDealOrTask(patriciaScope, {
        operatorId: "op-pos-1",
        pipelineId: "pipe-maquinas",
      }),
    ).toBe(false);

    // 3. matchesDealForScope e matchesDealReportProfile: rejeita funis de teste e respeita funis vinculados
    const posPipeSet = new Set(["pipe-suporte"]);
    expect(matchesDealForScope({ pipelineId: "pipe-suporte" }, "FUNIL SUPORTE TÉCNICO", "pos_venda", posPipeSet)).toBe(true);
    expect(matchesDealForScope({ pipelineId: "pipe-maquinas" }, "FUNIL MÁQUINAS", "pos_venda", posPipeSet)).toBe(false);
    expect(matchesDealForScope({ pipelineId: "pipe-teste" }, "FUNIL DE TESTE", "comercial", new Set(["pipe-teste"]))).toBe(false);
    expect(matchesDealReportProfile("pos_venda", "FUNIL MÁQUINAS", null)).toBe(false);
    expect(matchesDealReportProfile("pos_venda", "FUNIL SUPORTE TÉCNICO", null)).toBe(true);
    expect(matchesDealReportProfile("financeiro", "FUNIL FINANCEIRO", null)).toBe(true);
    expect(matchesDealReportProfile("financeiro", "FUNIL MÁQUINAS", null)).toBe(false);
  });

  test("relatório IA v3 não inventa SLA 68%, 1m 55s, QA 7.2 ou 82% quando não há amostra no período e detecta mudança de funil no auto-heal", () => {
    expect(REPORT_BUILDER_VERSION).toBeGreaterThanOrEqual(3);

    const zeroKpis: RawKpis = {
      volume: 0,
      totalChats: 0,
      closed: 0,
      unansweredChats: 0,
      sla: 0,
      hasSlaSample: false,
      overdueSlaCount: 0,
      frt: 0,
      hasFrtSample: false,
      qa: 0,
      hasQaSample: false,
      satisfied: 0,
      neutral: 0,
      frustrated: 0,
      hasSentimentSample: false,
      totalAudits: 0,
      frictionAuditsCount: 0,
      dealsCreatedCount: 0,
      dealsCreatedValue: 0,
      dealsWonCount: 0,
      dealsWonValue: 0,
      dealsLostCount: 0,
      dealsLostValue: 0,
      openPipelineCount: 0,
      openPipelineValue: 0,
      topLossReasons: [],
      cardsOpenedCount: 0,
      cardsResolvedCount: 0,
      cardsTouchedCount: 0,
      openBacklogCount: 120,
      resolutionRatePct: 0,
      stageDistribution: [
        { stageName: "SUPORTE", pipelineName: "FUNIL SUPORTE TÉCNICO", count: 80 },
        { stageName: "NÃO CONFORME - DEVOLUÇÃO", pipelineName: "FUNIL SUPORTE TÉCNICO", count: 40 },
      ],
      tasksCompletedCount: 0,
      tasksOverdueCount: 0,
      topConsultants: [],
      alertConsultants: [],
      sources: ["Sem novos atendimentos no período", "120 chamados em aberto"],
    };

    const posVendaEmpty = buildFallbackAnalysis(zeroKpis, zeroKpis, "weekly", "pos_venda");
    const fullText = `${posVendaEmpty.headline} ${posVendaEmpty.summary}`;
    expect(posVendaEmpty.headline).toContain("Sem novos atendimentos");
    expect(posVendaEmpty.headline).toContain("120");
    expect(posVendaEmpty.summary).toContain("não há amostra de SLA");
    expect(fullText).not.toContain("68%");
    expect(fullText).not.toContain("1m 55s");
    expect(fullText).not.toContain("7.2/10");
    expect(fullText).not.toContain("82%");
    expect(fullText).not.toContain("Atenção no SLA");

    // Auto-heal dispara quando o vínculo de pipeline do setor muda no rascunho
    expect(
      reportRowNeedsHeal(
        {
          stage: "rascunho",
          reportData: {
            builderVersion: REPORT_BUILDER_VERSION,
            kpis: { volume: 15 },
            reportProfile: "pos_venda",
            linkedPipelineIds: [],
          },
        },
        "sectors:sec-posvenda",
        "pos_venda",
        ["pipe-suporte"],
      ),
    ).toBe(true);
    expect(
      reportRowNeedsHeal(
        {
          stage: "rascunho",
          reportData: {
            builderVersion: REPORT_BUILDER_VERSION,
            kpis: { volume: 15 },
            reportProfile: "pos_venda",
            linkedPipelineIds: ["pipe-suporte"],
          },
        },
        "sectors:sec-posvenda",
        "pos_venda",
        ["pipe-suporte"],
      ),
    ).toBe(false);
  });

  test("migração 0080_sector_pipelines está registrada, é idempotente no PostgreSQL e auto-vincula funis reais ignorando testes", async () => {
    const runnerPath = resolve(import.meta.dir, "../scripts/apply-platform-access-migration.mjs");
    const migrationPath = resolve(
      import.meta.dir,
      "../src/db/migrations/0080_sector_pipelines.sql",
    );
    const runnerContent = readFileSync(runnerPath, "utf8");
    const sqlContent = readFileSync(migrationPath, "utf8");

    expect(runnerContent).toContain('name: "0080_sector_pipelines"');
    expect(runnerContent).toContain("../src/db/migrations/0080_sector_pipelines.sql");

    const pg = new PGlite();
    try {
      await pg.exec(`
        CREATE TABLE sectors (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          name TEXT NOT NULL,
          operator_ids JSONB NOT NULL DEFAULT '[]'::jsonb
        );
        CREATE TABLE crm_pipelines (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          name TEXT NOT NULL,
          order_index INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO crm_pipelines (id, tenant_id, name, order_index) VALUES
          ('p-maq', 't1', 'FUNIL MÁQUINAS', 0),
          ('p-pers', 't1', 'FUNIL PERSONNALITÉ', 1),
          ('p-sdr', 't1', 'FUNIL SDR', 2),
          ('p-pec', 't1', 'FUNIL PEÇAS', 3),
          ('p-proj', 't1', 'FUNIL PROJETOS', 4),
          ('p-sup', 't1', 'FUNIL SUPORTE TÉCNICO', 5),
          ('p-fin', 't1', 'FUNIL FINANCEIRO', 6),
          ('p-test1', 't1', 'FUNIL DE TESTE', 7),
          ('p-test2', 't1', 'FUNIL DE TESTES', 8),
          ('p-t2-com', 't2', 'Funil Comercial', 0);
        INSERT INTO sectors (id, tenant_id, name) VALUES
          ('s-adm', 't1', 'Administradores'),
          ('s-fin', 't1', 'Financeiro'),
          ('s-maq', 't1', 'Máquinas'),
          ('s-pec', 't1', 'Peças'),
          ('s-pers', 't1', 'Personnalité'),
          ('s-pos', 't1', 'Pós venda'),
          ('s-proj', 't1', 'Projetos'),
          ('s-sdr', 't1', 'Sdr'),
          ('s-sup', 't1', 'Suporte Técnico'),
          ('s-t2-com', 't2', 'Comercial');
      `);
      // Executa 2x para provar idempotência
      await pg.exec(sqlContent);
      await pg.exec(sqlContent);

      const rows = await pg.query<{ id: string; pipeline_ids: string[] }>(
        `SELECT id, pipeline_ids FROM sectors ORDER BY id`,
      );
      expect(rows.rows).toEqual([
        { id: "s-adm", pipeline_ids: [] },
        { id: "s-fin", pipeline_ids: ["p-fin"] },
        { id: "s-maq", pipeline_ids: ["p-maq"] },
        { id: "s-pec", pipeline_ids: ["p-pec"] },
        { id: "s-pers", pipeline_ids: ["p-pers"] },
        { id: "s-pos", pipeline_ids: ["p-sup"] },
        { id: "s-proj", pipeline_ids: ["p-proj"] },
        { id: "s-sdr", pipeline_ids: ["p-sdr"] },
        { id: "s-sup", pipeline_ids: ["p-sup"] },
        { id: "s-t2-com", pipeline_ids: ["p-t2-com"] },
      ]);
    } finally {
      await pg.close();
    }
  });
});
