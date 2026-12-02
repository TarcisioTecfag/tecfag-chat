import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { DEFAULT_DENY_PERMISSIONS } from "../src/lib/rbac";
import {
  buildReadableUtmList,
  formatAttributionReason,
  formatCurrencyBrl,
  formatDealStatusLabel,
  formatTimeDeltaBr,
} from "../src/components/monitoring/marketing-audit/reason-formatter";
import { apiRequest, loadAccessSource, routeStub } from "./helpers/access-harness.mjs";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

function createAuthMock(opts: {
  authenticated?: boolean;
  tenantId?: string;
  role?: string;
  canAccess?: boolean;
  canManage?: boolean;
}) {
  const authenticated = opts.authenticated ?? true;
  const tenantId = opts.tenantId ?? "tenant-alpha";
  const role = opts.role ?? "agent";
  const session = {
    sessionId: "sess-inspect-1",
    tokenHash: "hash",
    tenantId,
    accountId: "acc-1",
    availableTenants: [tenantId],
    operator: {
      id: "op-inspect-1",
      tenantId,
      name: "Analista MKT",
      email: "mkt@test.local",
      role,
    },
    accessGroup: null,
    permissions: {
      ...structuredClone(DEFAULT_DENY_PERMISSIONS),
      views: {
        ...structuredClone(DEFAULT_DENY_PERMISSIONS.views),
        monitor: true,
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
      check: (perms: typeof session.permissions) => boolean,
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

describe("Auditoria MKT — Formatador humano de motivos (zero códigos técnicos)", () => {
  test("traduz ambiguous_rule_no_rd_match_yet com as 2 campanhas e sem snake_case", () => {
    const res = formatAttributionReason("ambiguous_rule_no_rd_match_yet", {
      primaryCampaign: "Botão Whatsapp | LP Personnalité",
      secondaryCampaign: "Botão Whatsapp | Site Personnalité",
    });
    expect(res).not.toBeNull();
    expect(res!.title).toContain("2 campanhas");
    expect(res!.description).toContain("Botão Whatsapp | LP Personnalité");
    expect(res!.description).toContain("Botão Whatsapp | Site Personnalité");
    expect(res!.title).not.toContain("_");
    expect(res!.description).not.toContain("ambiguous_rule_no_rd_match_yet");
  });

  test("traduz todos os motivos conhecidos e bloqueia snake_case desconhecido", () => {
    const knownCodes = [
      "multiple_rd_candidates_in_window",
      "multiple_wa_candidates_in_window",
      "auto_merge_disabled",
      "phrase_only_no_rd_match_yet",
      "exact_phone_rd_confirmed",
      "rd_delayed_auto_merged",
      "already_same_contact",
    ];
    for (const code of knownCodes) {
      const formatted = formatAttributionReason(code, { candidateCount: 3 });
      expect(formatted).not.toBeNull();
      expect(formatted!.title).not.toContain("_");
      expect(formatted!.description.length).toBeGreaterThan(20);
    }

    const unknown = formatAttributionReason("some_future_internal_engine_code");
    expect(unknown).not.toBeNull();
    expect(unknown!.title).toBe("Aguardando conferência manual");
    expect(unknown!.title).not.toContain("_");
    expect(unknown!.description).not.toContain("some_future_internal_engine_code");

    expect(formatAttributionReason("")).toBeNull();
    expect(formatAttributionReason(null)).toBeNull();
  });

  test("formata intervalos de tempo, moeda, status de card e lista legível de UTMs", () => {
    expect(formatTimeDeltaBr(45)).toBe("45s após o formulário");
    expect(formatTimeDeltaBr(-58)).toBe("58s antes do formulário");
    expect(formatTimeDeltaBr(125)).toBe("2min 5s após o formulário");
    expect(formatTimeDeltaBr(-3900)).toBe("1h 5min antes do formulário");
    expect(formatTimeDeltaBr(null)).toBe("—");

    expect(formatDealStatusLabel("paused")).toBe("Arquivado (Lixeira)");
    expect(formatDealStatusLabel("open", true)).toBe("Arquivado (Lixeira)");
    expect(formatDealStatusLabel("open")).toBe("Em aberto");
    expect(formatDealStatusLabel("won")).toBe("Vendido");
    expect(formatDealStatusLabel("lost")).toBe("Perdido");

    expect(formatCurrencyBrl(1500)).toContain("1.500,00");

    const utms = buildReadableUtmList({
      source: "Busca Paga | Meta",
      campaign: "Botão Whatsapp | LP Personnalité",
      utmSource: "metaads",
      utmCampaign: "[LEAD] [LP] PERSONNALITE",
      landingPage: "https://tecfag.com.br/lp-personnalite",
    });
    expect(utms.length).toBe(5);
    expect(utms[0]).toEqual({ label: "Fonte (CRM)", value: "Busca Paga | Meta" });
    expect(utms[4]).toEqual({
      label: "Página de Entrada",
      value: "https://tecfag.com.br/lp-personnalite",
      isUrl: true,
    });
  });
});

describe("Auditoria MKT — Rota GET /api/gestao/marketing-audit/inspect (RBAC & Isolamento)", () => {
  function loadInspectRoute(
    authOpts: Parameters<typeof createAuthMock>[0],
    inspectorImpl?: {
      attributionResult?: unknown;
      classificationResult?: unknown;
      calls?: Array<{ fn: string; tenantId: string; id: string }>;
    },
  ) {
    const calls = inspectorImpl?.calls ?? [];
    const mod = loadAccessSource("src/routes/api/gestao/marketing-audit/inspect.ts", {
      "@tanstack/react-router": routeStub,
      "../../../../lib/auth-session": createAuthMock(authOpts),
      "../../../../lib/marketing/marketing-audit-inspector": {
        inspectAttributionAuditCase: async (tenantId: string, id: string) => {
          calls.push({ fn: "inspectAttributionAuditCase", tenantId, id });
          return inspectorImpl?.attributionResult ?? null;
        },
        inspectClassificationAuditCase: async (tenantId: string, id: string) => {
          calls.push({ fn: "inspectClassificationAuditCase", tenantId, id });
          return inspectorImpl?.classificationResult ?? null;
        },
      },
    });
    return { handlers: mod.Route.server.handlers, calls };
  }

  test("bloqueia sem sessão (401), sem permissão (403) e cross-tenant (403)", async () => {
    const unauth = loadInspectRoute({ authenticated: false });
    const res401 = await unauth.handlers.GET({
      request: apiRequest(
        undefined,
        "GET",
        "http://test.local/api/gestao/marketing-audit/inspect?type=attribution&id=a1",
      ),
    });
    expect(res401.status).toBe(401);

    const noPerm = loadInspectRoute({ authenticated: true, canAccess: false });
    const res403 = await noPerm.handlers.GET({
      request: apiRequest(
        undefined,
        "GET",
        "http://test.local/api/gestao/marketing-audit/inspect?type=attribution&id=a1",
      ),
    });
    expect(res403.status).toBe(403);

    const crossTenant = loadInspectRoute({
      authenticated: true,
      tenantId: "tenant-alpha",
      canAccess: true,
    });
    const resCross = await crossTenant.handlers.GET({
      request: apiRequest(
        undefined,
        "GET",
        "http://test.local/api/gestao/marketing-audit/inspect?type=attribution&id=a1&tenantId=tenant-beta",
      ),
    });
    expect(resCross.status).toBe(403);
    expect(crossTenant.calls.length).toBe(0);
  });

  test("valida parâmetros (400), 404 para registro ausente e 200 usando session.tenantId", async () => {
    const loaded = loadInspectRoute(
      { authenticated: true, tenantId: "tenant-alpha", canAccess: true },
      {
        attributionResult: { type: "attribution", audit: { id: "mktaud-1" } },
        classificationResult: null,
      },
    );

    const badType = await loaded.handlers.GET({
      request: apiRequest(
        undefined,
        "GET",
        "http://test.local/api/gestao/marketing-audit/inspect?type=invalid&id=mktaud-1",
      ),
    });
    expect(badType.status).toBe(400);

    const missingId = await loaded.handlers.GET({
      request: apiRequest(
        undefined,
        "GET",
        "http://test.local/api/gestao/marketing-audit/inspect?type=attribution",
      ),
    });
    expect(missingId.status).toBe(400);

    const okAttr = await loaded.handlers.GET({
      request: apiRequest(
        undefined,
        "GET",
        "http://test.local/api/gestao/marketing-audit/inspect?type=attribution&id=mktaud-1",
      ),
    });
    expect(okAttr.status).toBe(200);
    const body = await okAttr.json();
    expect(body.type).toBe("attribution");
    expect(loaded.calls[0]).toEqual({
      fn: "inspectAttributionAuditCase",
      tenantId: "tenant-alpha",
      id: "mktaud-1",
    });

    const notFoundClass = await loaded.handlers.GET({
      request: apiRequest(
        undefined,
        "GET",
        "http://test.local/api/gestao/marketing-audit/inspect?type=classification&id=cwr-missing",
      ),
    });
    expect(notFoundClass.status).toBe(404);
    expect(loaded.calls[1]).toEqual({
      fn: "inspectClassificationAuditCase",
      tenantId: "tenant-alpha",
      id: "cwr-missing",
    });
  });
});

describe("Auditoria MKT — POST /api/gestao/marketing-audit/attribution (selectedCampaign)", () => {
  test("repassa selectedCampaign para resolveAttributionAudit e exige canManage", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const fakeTable = new Proxy({}, { get: (_t, p) => String(p) });
    const schemaStub = new Proxy({}, { get: () => fakeTable });
    const drizzleStub = {
      and: (...a: unknown[]) => a,
      desc: (c: unknown) => c,
      eq: (c: unknown, v: unknown) => [c, v],
      ilike: (c: unknown, v: unknown) => [c, v],
      inArray: (c: unknown, v: unknown) => [c, v],
      or: (...a: unknown[]) => a,
      sql: Object.assign((s: TemplateStringsArray, ...v: unknown[]) => ({ s, v }), {
        raw: (x: string) => x,
      }),
    };
    const noopChain: Record<string, unknown> = {};
    noopChain.from = () => noopChain;
    noopChain.where = () => noopChain;
    noopChain.leftJoin = () => noopChain;
    noopChain.orderBy = () => noopChain;
    noopChain.limit = () => noopChain;
    noopChain.offset = () => noopChain;
    noopChain.then = (r: (v: unknown[]) => unknown) => r([]);

    const makeMod = (canManage: boolean) =>
      loadAccessSource("src/routes/api/gestao/marketing-audit/attribution.ts", {
        "@tanstack/react-router": routeStub,
        "drizzle-orm": drizzleStub,
        "../../../../db": { db: { select: () => noopChain } },
        "../../../../db/schema": schemaStub,
        "../../../../lib/auth-session": createAuthMock({
          authenticated: true,
          tenantId: "tenant-alpha",
          canAccess: true,
          canManage,
        }),
        "../../../../lib/marketing/rd-wa-attribution-engine": {
          resolveAttributionAudit: async (
            tenantId: string,
            auditId: string,
            action: string,
            operatorId: string,
            options: Record<string, unknown>,
          ) => {
            calls.push({ tenantId, auditId, action, operatorId, options });
            return { id: auditId, status: "phrase_only_applied" };
          },
        },
      });

    const readOnly = makeMod(false);
    const res403 = await readOnly.Route.server.handlers.POST({
      request: apiRequest(
        {
          auditId: "mktaud-1",
          action: "apply_phrase_only",
          selectedCampaign: "Botão Whatsapp | Site Personnalité",
        },
        "POST",
        "http://test.local/api/gestao/marketing-audit/attribution",
      ),
    });
    expect(res403.status).toBe(403);
    expect(calls.length).toBe(0);

    const manager = makeMod(true);
    const res200 = await manager.Route.server.handlers.POST({
      request: apiRequest(
        {
          auditId: "mktaud-1",
          action: "apply_phrase_only",
          selectedCampaign: "Botão Whatsapp | Site Personnalité",
          note: "Cliente mencionou o site na conversa",
        },
        "POST",
        "http://test.local/api/gestao/marketing-audit/attribution",
      ),
    });
    expect(res200.status).toBe(200);
    expect(calls.length).toBe(1);
    expect(calls[0]).toEqual({
      tenantId: "tenant-alpha",
      auditId: "mktaud-1",
      action: "apply_phrase_only",
      operatorId: "op-inspect-1",
      options: {
        selectedRdCaptureId: undefined,
        selectedWaCaptureId: undefined,
        selectedWinnerDealId: undefined,
        selectedCampaign: "Botão Whatsapp | Site Personnalité",
        note: "Cliente mencionou o site na conversa",
        operatorName: "Analista MKT",
      },
    });
  });
});

describe("Auditoria MKT — Guardrails estruturais de reconciliação, isolamento e UX sem JSON", () => {
  test("inspector e rota de inspeção não possuem tenant hardcoded e exigem isolamento", () => {
    const inspectorSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/marketing/marketing-audit-inspector.ts"),
      "utf8",
    );
    const routeSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/routes/api/gestao/marketing-audit/inspect.ts"),
      "utf8",
    );

    expect(inspectorSrc).not.toMatch(/["'](valem|tecfag)["']/);
    expect(routeSrc).not.toMatch(/["'](valem|tecfag)["']/);
    expect(routeSrc).toContain("requireSession");
    expect(routeSrc).toContain("requirePermission");
    expect(routeSrc).toContain("canAccessMarketingAudit");
    expect(inspectorSrc).toContain("eq(marketingAttributionAudits.tenantId, cleanTenant)");
    expect(inspectorSrc).toContain("eq(marketingCwrClassificationAudits.tenantId, cleanTenant)");
    expect(inspectorSrc).toContain("eq(messages.tenantId, tenantId)");
  });

  test("reconciliação de RD atrasado no mesmo telefone e atualização in-place estão conectadas", () => {
    const engineSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/marketing/rd-wa-attribution-engine.ts"),
      "utf8",
    );
    const rdServiceSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/rd-marketing/service.ts"),
      "utf8",
    );

    expect(engineSrc).toContain("export async function reconcileExactContactDelayedRdCapture");
    expect(engineSrc).toContain('reason: "exact_phone_rd_confirmed"');
    expect(engineSrc).toContain('reason: "rd_delayed_auto_merged"');
    expect(engineSrc).toContain("selectedCampaign?: string");
    expect(engineSrc).toContain(
      "Nenhuma conversão do RD Marketing foi selecionada para unificação",
    );
    expect(rdServiceSrc).toContain("reconcileExactContactDelayedRdCapture");
  });

  test("telas de revisão MKT não renderizam JSON cru nem blocos <pre> nem controles nativos", () => {
    const uiFiles = [
      "src/components/monitoring/marketing-audit/AttributionAndDeparaSubtab.tsx",
      "src/components/monitoring/marketing-audit/CwrClassificationSubtab.tsx",
      "src/components/monitoring/marketing-audit/AuditInvestigationModal.tsx",
    ];
    for (const rel of uiFiles) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(content).not.toMatch(/<pre\b/);
      expect(content).not.toMatch(
        /\b(violet|purple|indigo|emerald|green|sky|blue|cyan|amber|rose|slate)-[0-9]/,
      );
      expect(content).not.toMatch(/title=|<select\b|<option\b|type="date"|scrollbar-thin/);
      // Todo JSON.stringify deve ser estritamente envio de body em fetch, nunca formatação com indentação (, null, 2)
      expect(content).not.toMatch(/JSON\.stringify\([^)]*,\s*null\s*,/);
    }
  });
});
