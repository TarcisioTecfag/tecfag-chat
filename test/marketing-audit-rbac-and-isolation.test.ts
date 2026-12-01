import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_DENY_PERMISSIONS,
  ROLE_PRESETS,
  normalizeGroupPermissions,
} from "../src/lib/rbac";
import { validatePermissionPatch } from "../src/lib/access-control/group-validation";
import {
  MODULE_ROUTE_SPECS,
  buildAppRoutePath,
  parseAppRoute,
} from "../src/lib/app-routes";
import {
  DEFAULT_MARKETING_AUDIT_SETTINGS,
  getMarketingAuditSettings,
} from "../src/lib/marketing/marketing-audit-settings";
import { apiRequest, loadAccessSource, routeStub } from "./helpers/access-harness.mjs";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

const MARKETING_AUDIT_ROUTES = [
  "src/routes/api/gestao/marketing-audit/overview.ts",
  "src/routes/api/gestao/marketing-audit/settings.ts",
  "src/routes/api/gestao/marketing-audit/depara-rules.ts",
  "src/routes/api/gestao/marketing-audit/attribution.ts",
  "src/routes/api/gestao/marketing-audit/classification.ts",
  "src/routes/api/gestao/marketing-audit/backfill.ts",
] as const;

const MARKETING_AUDIT_SERVICES = [
  "src/lib/marketing/marketing-audit-settings.ts",
  "src/lib/marketing/cwr-custom-fields.ts",
  "src/lib/marketing/phrase-depara-matcher.ts",
  "src/lib/marketing/rd-wa-attribution-engine.ts",
  "src/lib/marketing/cwr-classification-reeval.ts",
  "src/lib/marketing/backfill-engine.ts",
] as const;

function createSessionAuthMocks(opts: {
  authenticated?: boolean;
  tenantId?: string;
  role?: string;
  monitorView?: boolean;
  canAccess?: boolean;
  canManage?: boolean;
}) {
  const authenticated = opts.authenticated ?? true;
  const tenantId = opts.tenantId ?? "tenant-alpha";
  const role = opts.role ?? "agent";
  const session = {
    sessionId: "sess-test-1",
    tokenHash: "hash",
    tenantId,
    accountId: "acc-1",
    availableTenants: [tenantId],
    operator: {
      id: "op-test-1",
      tenantId,
      name: "Operador Teste",
      email: "op@test.local",
      role,
    },
    accessGroup: null,
    permissions: {
      ...structuredClone(DEFAULT_DENY_PERMISSIONS),
      views: {
        ...structuredClone(DEFAULT_DENY_PERMISSIONS.views),
        monitor: opts.monitorView ?? true,
      },
      monitor: {
        ...structuredClone(DEFAULT_DENY_PERMISSIONS.monitor),
        canAccessMarketingAudit: opts.canAccess ?? false,
        canManageMarketingAudit: opts.canManage ?? false,
      },
    },
    expiresAt: new Date(Date.now() + 3600_000),
  };

  return {
    requireSession: async () =>
      authenticated
        ? { session }
        : {
            response: new Response(
              JSON.stringify({ error: "Sessão inválida ou expirada.", code: "UNAUTHORIZED" }),
              { status: 401, headers: { "Content-Type": "application/json" } },
            ),
          },
    requirePermission: (
      sess: typeof session,
      check: (perms: any) => boolean,
      message = "Permissão insuficiente.",
    ) => {
      if (sess.operator.role === "admin") return null;
      if (!check(sess.permissions)) {
        return new Response(JSON.stringify({ error: message, code: "FORBIDDEN" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }
      return null;
    },
  };
}

function createNoopDbMock() {
  const chain: any = {
    from: () => chain,
    where: () => chain,
    leftJoin: () => chain,
    innerJoin: () => chain,
    groupBy: () => chain,
    orderBy: () => chain,
    limit: () => chain,
    offset: () => chain,
    then: (resolve: (val: any[]) => unknown) => resolve([]),
  };
  return {
    db: {
      select: () => chain,
    },
  };
}

function loadRouteHandlers(
  routePath: string,
  authOpts: Parameters<typeof createSessionAuthMocks>[0],
  serviceSpyCalls: Array<{ fn: string; tenantId?: string; args?: unknown[] }> = [],
) {
  const authMock = createSessionAuthMocks(authOpts);
  const fakeTable = new Proxy(
    {},
    {
      get: (_target, prop) => String(prop),
    },
  );
  const schemaStub = new Proxy(
    {},
    {
      get: () => fakeTable,
    },
  );
  const drizzleStub = {
    and: (...args: unknown[]) => ({ and: args }),
    asc: (col: unknown) => ({ asc: col }),
    desc: (col: unknown) => ({ desc: col }),
    eq: (col: unknown, val: unknown) => ({ eq: [col, val] }),
    gte: (col: unknown, val: unknown) => ({ gte: [col, val] }),
    ilike: (col: unknown, val: unknown) => ({ ilike: [col, val] }),
    inArray: (col: unknown, val: unknown) => ({ inArray: [col, val] }),
    isNull: (col: unknown) => ({ isNull: col }),
    or: (...args: unknown[]) => ({ or: args }),
    sql: Object.assign((strings: TemplateStringsArray, ...vals: unknown[]) => ({ strings, vals }), {
      raw: (s: string) => s,
    }),
  };

  const defaultSettings = (tenantId: string) => ({
    tenantId,
    ...DEFAULT_MARKETING_AUDIT_SETTINGS,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  });

  const defaultRefs = (tenantId: string) => ({
    tenantId,
    cwrPipelineId: null,
    scopedPipelineIds: [],
    semiPersonnaliteField: null,
    machineInterestField: null,
  });

  const mod = loadAccessSource(routePath, {
    "@tanstack/react-router": routeStub,
    "drizzle-orm": drizzleStub,
    "../../../../db": createNoopDbMock(),
    "../../../../db/schema": schemaStub,
    "../../../../lib/auth-session": authMock,
    "../../../../lib/marketing/marketing-audit-settings": {
      getMarketingAuditSettings: async (tenantId: string) => {
        serviceSpyCalls.push({ fn: "getMarketingAuditSettings", tenantId });
        return defaultSettings(tenantId);
      },
      upsertMarketingAuditSettings: async (tenantId: string, patch: unknown) => {
        serviceSpyCalls.push({ fn: "upsertMarketingAuditSettings", tenantId, args: [patch] });
        return { ...defaultSettings(tenantId), ...(patch as Record<string, unknown>) };
      },
    },
    "../../../../lib/marketing/cwr-custom-fields": {
      CWR_SEMI_PERSONNALITE_FIELD_NAME: "SEMI - PERSONNALITÉ",
      CWR_MACHINE_INTEREST_FIELD_NAME: "MÁQUINA DE INTERESSE",
      mapOptionIdToLineLabel: () => null,
      normalizeCwrLineLabel: (v: string) =>
        ["Semi", "Personnalité", "Ambos", "Não se aplica / Indefinido"].includes(v) ? v : null,
      readDealCwrClassification: () => ({
        semiPersonnalite: null,
        semiPersonnaliteOptionId: null,
        machineOfInterest: null,
      }),
      resolveCwrCustomFieldRefs: async (tenantId: string) => {
        serviceSpyCalls.push({ fn: "resolveCwrCustomFieldRefs", tenantId });
        return defaultRefs(tenantId);
      },
      ensureCwrCustomFields: async (tenantId: string) => {
        serviceSpyCalls.push({ fn: "ensureCwrCustomFields", tenantId });
        return defaultRefs(tenantId);
      },
      invalidateCwrCustomFieldsCache: (tenantId: string) => {
        serviceSpyCalls.push({ fn: "invalidateCwrCustomFieldsCache", tenantId });
      },
    },
    "../../../../lib/marketing/phrase-depara-matcher": {
      listPhraseDeparaRules: async (tenantId: string) => {
        serviceSpyCalls.push({ fn: "listPhraseDeparaRules", tenantId });
        return [];
      },
      seedDefaultPhraseDeparaRules: async (tenantId: string) => {
        serviceSpyCalls.push({ fn: "seedDefaultPhraseDeparaRules", tenantId });
        return { inserted: 13, skipped: 0, rules: [] };
      },
      normalizePhraseForDepara: (text: string) => text.trim().toLowerCase(),
      matchPhraseAgainstDeparaRules: () => null,
      createPhraseDeparaRule: async (tenantId: string, input: unknown) => {
        serviceSpyCalls.push({ fn: "createPhraseDeparaRule", tenantId, args: [input] });
        return { id: "dp-new", tenantId, ...(input as Record<string, unknown>) };
      },
      updatePhraseDeparaRule: async (tenantId: string, id: string, patch: unknown) => {
        serviceSpyCalls.push({ fn: "updatePhraseDeparaRule", tenantId, args: [id, patch] });
        return { id, tenantId, ...(patch as Record<string, unknown>) };
      },
      deletePhraseDeparaRule: async (tenantId: string, id: string) => {
        serviceSpyCalls.push({ fn: "deletePhraseDeparaRule", tenantId, args: [id] });
        return true;
      },
    },
    "../../../../lib/marketing/rd-wa-attribution-engine": {
      resolveAttributionAudit: async (tenantId: string, auditId: string, action: string) => {
        serviceSpyCalls.push({ fn: "resolveAttributionAudit", tenantId, args: [auditId, action] });
        return { id: auditId, tenantId, status: action === "reject" ? "rejected" : "approved" };
      },
    },
    "../../../../lib/marketing/cwr-classification-reeval": {
      resolveClassificationAudit: async (tenantId: string, auditId: string, decision: string) => {
        serviceSpyCalls.push({ fn: "resolveClassificationAudit", tenantId, args: [auditId, decision] });
        return { audit: { id: auditId, tenantId }, applied: decision === "approve", locked: false };
      },
      setDealClassificationLock: async (tenantId: string, dealId: string, locked: boolean) => {
        serviceSpyCalls.push({ fn: "setDealClassificationLock", tenantId, args: [dealId, locked] });
        return { tenantId, dealId, manualLocked: locked };
      },
      reclassifyDealOnDemand: async (tenantId: string, dealId: string) => {
        serviceSpyCalls.push({ fn: "reclassifyDealOnDemand", tenantId, args: [dealId] });
        return { status: "unchanged", audit: { id: "cwr-1", tenantId, dealId }, evaluation: null };
      },
    },
    "../../../../lib/marketing/backfill-engine": {
      listMarketingBackfillJobs: async (tenantId: string) => {
        serviceSpyCalls.push({ fn: "listMarketingBackfillJobs", tenantId });
        return [];
      },
      getMarketingBackfillJobDetails: async (tenantId: string, jobId: string) => {
        serviceSpyCalls.push({ fn: "getMarketingBackfillJobDetails", tenantId, args: [jobId] });
        return { job: { id: jobId, tenantId }, items: [], totalItems: 0, statusCounts: {} };
      },
      createMarketingBackfillJob: async (tenantId: string, input: unknown) => {
        serviceSpyCalls.push({ fn: "createMarketingBackfillJob", tenantId, args: [input] });
        return { id: "mbf-1", tenantId, status: "pending" };
      },
      applyMarketingBackfillJob: async (tenantId: string, jobId: string) => {
        serviceSpyCalls.push({ fn: "applyMarketingBackfillJob", tenantId, args: [jobId] });
        return { id: jobId, tenantId, mode: "apply", status: "running" };
      },
      controlMarketingBackfillJob: async (tenantId: string, jobId: string, action: string) => {
        serviceSpyCalls.push({ fn: "controlMarketingBackfillJob", tenantId, args: [jobId, action] });
        return { id: jobId, tenantId, status: action === "pause" ? "paused" : "cancelled" };
      },
      processRunningMarketingBackfillJobs: async () => {
        serviceSpyCalls.push({ fn: "processRunningMarketingBackfillJobs" });
        return { jobsTouched: 0, itemsProcessed: 0 };
      },
    },
  });

  return mod.Route.server.handlers;
}

describe("Auditoria MKT — RBAC & Route Mapping", () => {
  test("DEFAULT_ADMIN_PERMISSIONS habilita visualizar e gerenciar; DEFAULT_DENY nega ambos", () => {
    expect(DEFAULT_ADMIN_PERMISSIONS.monitor.canAccessMarketingAudit).toBe(true);
    expect(DEFAULT_ADMIN_PERMISSIONS.monitor.canManageMarketingAudit).toBe(true);

    expect(DEFAULT_DENY_PERMISSIONS.monitor.canAccessMarketingAudit).toBe(false);
    expect(DEFAULT_DENY_PERMISSIONS.monitor.canManageMarketingAudit).toBe(false);
  });

  test("ROLE_PRESETS segue princípio do menor privilégio", () => {
    expect(ROLE_PRESETS.admin.permissions.monitor.canAccessMarketingAudit).toBe(true);
    expect(ROLE_PRESETS.admin.permissions.monitor.canManageMarketingAudit).toBe(true);

    expect(ROLE_PRESETS.supervisor.permissions.monitor.canAccessMarketingAudit).toBe(true);
    expect(ROLE_PRESETS.supervisor.permissions.monitor.canManageMarketingAudit).toBe(false);

    for (const presetKey of ["sdr", "vendedor", "suporte", "marketing"] as const) {
      expect(ROLE_PRESETS[presetKey].permissions.monitor.canAccessMarketingAudit).toBe(false);
      expect(ROLE_PRESETS[presetKey].permissions.monitor.canManageMarketingAudit).toBe(false);
    }
  });

  test("normalizeGroupPermissions defaults false/false para grupos não-admin quando omitidos, mas preserva admin", () => {
    const existingNonAdmin = normalizeGroupPermissions({
      id: "grp-supervisao",
      name: "Gerente Comercial",
      canOverrideChat: true,
      permissions: {
        views: { monitor: true },
        monitor: { canAccessLive: true, canAccessAudits: true },
      },
    });
    expect(existingNonAdmin.monitor.canAccessMarketingAudit).toBe(false);
    expect(existingNonAdmin.monitor.canManageMarketingAudit).toBe(false);

    const explicitViewer = normalizeGroupPermissions({
      id: "grp-mkt-view",
      name: "Analista MKT",
      permissions: {
        views: { monitor: true },
        monitor: { canAccessMarketingAudit: true, canManageMarketingAudit: false },
      },
    });
    expect(explicitViewer.monitor.canAccessMarketingAudit).toBe(true);
    expect(explicitViewer.monitor.canManageMarketingAudit).toBe(false);

    const legacyAdminGroup = normalizeGroupPermissions({
      id: "group-admin",
      name: "Administrador",
      permissions: {
        views: { monitor: true },
        monitor: { canAccessLive: true },
      },
    });
    expect(legacyAdminGroup.monitor.canAccessMarketingAudit).toBe(true);
    expect(legacyAdminGroup.monitor.canManageMarketingAudit).toBe(true);

    const nullGroup = normalizeGroupPermissions(null);
    expect(nullGroup.monitor.canAccessMarketingAudit).toBe(false);
    expect(nullGroup.monitor.canManageMarketingAudit).toBe(false);
  });

  test("validatePermissionPatch aceita os novos flags booleanos e rejeita tipos inválidos", () => {
    expect(
      validatePermissionPatch({
        monitor: { canAccessMarketingAudit: true, canManageMarketingAudit: false },
      }),
    ).toBeNull();
    expect(
      validatePermissionPatch({
        monitor: { canAccessMarketingAudit: "true" },
      }),
    ).not.toBeNull();
  });

  test("app-routes registra slug 'auditoria-mkt' para aba 'marketing_audit' do Monitoramento", () => {
    expect(MODULE_ROUTE_SPECS.monitor.tabToSlug?.marketing_audit).toBe("auditoria-mkt");
    expect(MODULE_ROUTE_SPECS.monitor.slugToTab?.["auditoria-mkt"]).toBe("marketing_audit");

    expect(buildAppRoutePath("monitor", { tabId: "marketing_audit" })).toBe(
      "/monitorar/auditoria-mkt",
    );
    const parsedPrimary = parseAppRoute("/monitorar/auditoria-mkt");
    expect(parsedPrimary.isAppShell).toBe(true);
    expect(parsedPrimary.viewId).toBe("monitor");
    expect(parsedPrimary.tabId).toBe("marketing_audit");

    const parsedAlias = parseAppRoute("/monitor/auditoria-mkt");
    expect(parsedAlias.viewId).toBe("monitor");
    expect(parsedAlias.tabId).toBe("marketing_audit");
  });

  test("GroupsView expõe toggles de Auditoria MKT no Bloco 6 e catálogo REST v1 lista novos endpoints", () => {
    const groupsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/chat/GroupsView.tsx"),
      "utf8",
    );
    expect(groupsSrc).toContain("canAccessMarketingAudit");
    expect(groupsSrc).toContain("canManageMarketingAudit");
    expect(groupsSrc).toContain("Auditoria MKT — Visualizar");
    expect(groupsSrc).toContain("Auditoria MKT — Gerenciar / Aprovar");

    const v1IndexSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/routes/api/v1/marketing/index.ts"),
      "utf8",
    );
    expect(v1IndexSrc).toContain("/api/v1/marketing/attribution-audit");
    expect(v1IndexSrc).toContain("/api/v1/marketing/classification-audit");
  });
});

describe("Auditoria MKT — Isolamento Multi-Tenant & Segurança HTTP", () => {
  test("opt-in estrito: DEFAULT_MARKETING_AUDIT_SETTINGS.enabled é false (tenant existente permanece desativado)", async () => {
    expect(DEFAULT_MARKETING_AUDIT_SETTINGS.enabled).toBe(false);

    const emptySelectExecutor = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
          }),
        }),
      }),
    } as any;

    const valemSettings = await getMarketingAuditSettings("valem", emptySelectExecutor);
    expect(valemSettings.tenantId).toBe("valem");
    expect(valemSettings.enabled).toBe(false);

    const otherSettings = await getMarketingAuditSettings("tenant-isolado", emptySelectExecutor);
    expect(otherSettings.tenantId).toBe("tenant-isolado");
    expect(otherSettings.enabled).toBe(false);
  });

  test("todas as 6 rotas usam requireSession (nunca getAuthSession), enforce RBAC e sem tenant hardcoded", () => {
    for (const relPath of MARKETING_AUDIT_ROUTES) {
      const src = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      expect(src).toContain("requireSession(request)");
      expect(src).not.toMatch(/\bgetAuthSession\b/);
      expect(src).toContain("const tenantId = session.tenantId;");
      expect(src).toContain("canAccessMarketingAudit");
      expect(src).not.toMatch(/["'](valem|tecfag)["']/);
    }

    // Serviços de auditoria nunca devem hardcodar tenantId para "valem" ou "tecfag"
    for (const relPath of MARKETING_AUDIT_SERVICES) {
      const src = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      expect(src).not.toMatch(
        /tenantId\s*(?:===|!==|==|!=|\|\||\?\?|=|:)\s*["'](valem|tecfag)["']/,
      );
      expect(src).not.toMatch(/eq\([^,]+tenantId\s*,\s*["'](valem|tecfag)["']\)/);
      if (relPath !== "src/lib/marketing/cwr-classification-reeval.ts") {
        expect(src).not.toMatch(/["'](valem|tecfag)["']/);
      }
    }
  });

  test("todas as 6 rotas retornam 401 sem sessão e 403 sem permissão (GET vs escrita + cross-tenant)", async () => {
    const writePayloads: Record<string, { method: string; body: Record<string, unknown> }> = {
      "src/routes/api/gestao/marketing-audit/settings.ts": {
        method: "PATCH",
        body: { enabled: true },
      },
      "src/routes/api/gestao/marketing-audit/depara-rules.ts": {
        method: "POST",
        body: { action: "seed_defaults" },
      },
      "src/routes/api/gestao/marketing-audit/attribution.ts": {
        method: "POST",
        body: { auditId: "aud-1", action: "reject" },
      },
      "src/routes/api/gestao/marketing-audit/classification.ts": {
        method: "POST",
        body: { action: "lock", dealId: "deal-1", locked: true },
      },
      "src/routes/api/gestao/marketing-audit/backfill.ts": {
        method: "POST",
        body: { action: "create_dry_run", jobType: "cwr_classification" },
      },
    };

    for (const relPath of MARKETING_AUDIT_ROUTES) {
      // 1. Sem sessão -> 401
      const unauthSpies: Array<{ fn: string; tenantId?: string }> = [];
      const unauthHandlers = loadRouteHandlers(relPath, { authenticated: false }, unauthSpies);
      const res401 = await unauthHandlers.GET({
        request: apiRequest(undefined, "GET", "http://test.local/api/gestao/marketing-audit"),
      });
      expect(res401.status).toBe(401);
      expect(unauthSpies.length).toBe(0);

      // 2. Autenticado sem permissão -> 403 no GET
      const deniedSpies: Array<{ fn: string; tenantId?: string }> = [];
      const deniedHandlers = loadRouteHandlers(
        relPath,
        { authenticated: true, role: "agent", canAccess: false, canManage: false },
        deniedSpies,
      );
      const res403Get = await deniedHandlers.GET({
        request: apiRequest(undefined, "GET", "http://test.local/api/gestao/marketing-audit"),
      });
      expect(res403Get.status).toBe(403);
      expect(deniedSpies.length).toBe(0);

      // 3. Módulo Monitor desabilitado bloqueia mesmo com flag interna true -> 403
      const modBlockedHandlers = loadRouteHandlers(relPath, {
        authenticated: true,
        role: "agent",
        monitorView: false,
        canAccess: true,
        canManage: true,
      });
      const res403Module = await modBlockedHandlers.GET({
        request: apiRequest(undefined, "GET", "http://test.local/api/gestao/marketing-audit"),
      });
      expect(res403Module.status).toBe(403);

      // 4. Viewer (canAccess: true, canManage: false): GET 200 (sempre com tenant da sessão) e cross-tenant ?tenantId=outro -> 403
      const viewerSpies: Array<{ fn: string; tenantId?: string }> = [];
      const viewerHandlers = loadRouteHandlers(
        relPath,
        { authenticated: true, tenantId: "tenant-alpha", role: "agent", canAccess: true, canManage: false },
        viewerSpies,
      );
      const res200Viewer = await viewerHandlers.GET({
        request: apiRequest(undefined, "GET", "http://test.local/api/gestao/marketing-audit"),
      });
      expect(res200Viewer.status).toBe(200);
      for (const spy of viewerSpies) {
        if (spy.tenantId) expect(spy.tenantId).toBe("tenant-alpha");
      }

      const resCrossTenant = await viewerHandlers.GET({
        request: apiRequest(
          undefined,
          "GET",
          "http://test.local/api/gestao/marketing-audit?tenantId=tenant-beta",
        ),
      });
      expect(resCrossTenant.status).toBe(403);

      // 5. Escrita: viewer sem canManage -> 403; admin -> 200/201 usando tenantId da sessão; body.tenantId diferente -> 403
      const writeSpec = writePayloads[relPath];
      if (writeSpec) {
        const resViewerWrite = await viewerHandlers[writeSpec.method]({
          request: apiRequest(writeSpec.body, writeSpec.method),
        });
        expect(resViewerWrite.status).toBe(403);

        const adminSpies: Array<{ fn: string; tenantId?: string }> = [];
        const adminHandlers = loadRouteHandlers(
          relPath,
          { authenticated: true, tenantId: "tenant-alpha", role: "admin", canAccess: false, canManage: false },
          adminSpies,
        );
        const resAdminWrite = await adminHandlers[writeSpec.method]({
          request: apiRequest(writeSpec.body, writeSpec.method),
        });
        expect([200, 201]).toContain(resAdminWrite.status);
        expect(adminSpies.length).toBeGreaterThan(0);
        for (const spy of adminSpies) {
          if (spy.tenantId) expect(spy.tenantId).toBe("tenant-alpha");
        }

        const resAdminCrossTenantBody = await adminHandlers[writeSpec.method]({
          request: apiRequest({ ...writeSpec.body, tenantId: "tenant-beta" }, writeSpec.method),
        });
        expect(resAdminCrossTenantBody.status).toBe(403);
      }
    }
  });

  test("overview usa GROUP BY 1 (posicional) na agregação JSONB para evitar erro PG 42803 de parâmetros distintos", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/api/gestao/marketing-audit/overview.ts"),
      "utf8",
    );
    expect(src).toContain(".groupBy(sql`1`)");
    expect(src).not.toContain(".groupBy(rawExpr)");
  });
});
