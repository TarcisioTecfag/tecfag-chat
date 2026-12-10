import { describe, expect, test } from "bun:test";
import {
  buildAppRoutePath,
  buildChatQueuePath,
  buildChatRoutePath,
  buildDealRoutePath,
  buildUrlWithSearchParams,
  CHAT_QUEUE_SLUGS,
  isOpenInNewTabModifier,
  MODULE_ROUTE_SPECS,
  parseAppRoute,
  parseChatQueueFromSearch,
  readUrlSearchParam,
} from "../src/lib/app-routes";
import { tryAcquireCrossTabSoundSlot } from "../src/lib/sound-notifications";
import type { ViewId } from "../src/lib/rbac";

describe("New-tab navigation helpers (Ctrl+Click & Middle-Click)", () => {
  test("isOpenInNewTabModifier detects normal left click vs new-tab intents", () => {
    const base = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    expect(isOpenInNewTabModifier(base)).toBe(false);
    expect(isOpenInNewTabModifier({ ...base, ctrlKey: true })).toBe(true);
    expect(isOpenInNewTabModifier({ ...base, metaKey: true })).toBe(true);
    expect(isOpenInNewTabModifier({ ...base, shiftKey: true })).toBe(true);
    expect(isOpenInNewTabModifier({ ...base, altKey: true })).toBe(true);
    expect(isOpenInNewTabModifier({ ...base, button: 1 })).toBe(true);
    expect(isOpenInNewTabModifier({ ...base, button: 2 })).toBe(true);
  });

  test("chat queue query string round-trips safely for all valid queues", () => {
    for (const queue of CHAT_QUEUE_SLUGS) {
      const path = buildChatQueuePath(queue);
      expect(path).toBe(`/chat?queue=${queue}`);
      const search = path.slice(path.indexOf("?"));
      expect(parseChatQueueFromSearch(search)).toBe(queue);
      expect(parseAppRoute(path).viewId).toBe("chat");
    }

    expect(parseChatQueueFromSearch("?queue=invalid")).toBeNull();
    expect(parseChatQueueFromSearch("")).toBeNull();
    expect(parseChatQueueFromSearch(null)).toBeNull();
    expect(buildChatQueuePath("unknown")).toBe("/chat");
  });

  test("every module and tab in MODULE_ROUTE_SPECS round-trips cleanly via URL", () => {
    const viewIds = Object.keys(MODULE_ROUTE_SPECS) as ViewId[];
    expect(viewIds.length).toBeGreaterThanOrEqual(14);

    for (const viewId of viewIds) {
      const spec = MODULE_ROUTE_SPECS[viewId];
      const basePath = buildAppRoutePath(viewId);
      const parsedBase = parseAppRoute(basePath);
      expect(parsedBase.isAppShell).toBe(true);
      expect(parsedBase.viewId).toBe(viewId);

      if (spec.tabToSlug) {
        for (const tabId of Object.keys(spec.tabToSlug)) {
          const tabPath = buildAppRoutePath(viewId, { tabId });
          const parsedTab = parseAppRoute(tabPath);
          expect(parsedTab.isAppShell).toBe(true);
          expect(parsedTab.viewId).toBe(viewId);
          expect(parsedTab.tabId).toBe(tabId);
        }
      }
    }

    // Garante explicitamente que a aba Webhook em Ajustes resolve corretamente em nova guia
    const webhookPath = buildAppRoutePath("settings", { tabId: "webhook" });
    expect(webhookPath).toBe("/ajustes/webhook");
    expect(parseAppRoute(webhookPath)).toEqual({
      isAppShell: true,
      isRoot: false,
      viewId: "settings",
      tabId: "webhook",
      extraParam: undefined,
    });
  });

  test("tryAcquireCrossTabSoundSlot deduplicates chimes across concurrent browser tabs", () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    expect(tryAcquireCrossTabSoundSlot(10_000, fakeStorage)).toBe(true);
    // Outra guia 50ms depois não pode duplicar o som
    expect(tryAcquireCrossTabSoundSlot(10_050, fakeStorage)).toBe(false);
    // Outra guia 1199ms depois ainda está na janela de supressão
    expect(tryAcquireCrossTabSoundSlot(11_199, fakeStorage)).toBe(false);
    // Após 1200ms a nova notificação pode tocar normalmente
    expect(tryAcquireCrossTabSoundSlot(11_201, fakeStorage)).toBe(true);
  });

  test("buildChatRoutePath and buildDealRoutePath build canonical deep links", () => {
    expect(buildChatRoutePath("conv_123")).toBe("/chat/conv_123");
    expect(buildChatRoutePath("contact:ct_42")).toBe("/chat/contact%3Act_42");
    expect(buildChatRoutePath("5511999998888")).toBe("/chat/5511999998888");
    expect(buildChatRoutePath("  ")).toBe("/chat");
    expect(buildChatRoutePath(null)).toBe("/chat");

    expect(buildDealRoutePath("deal_99")).toBe("/crm/deals/deal_99");
    expect(buildDealRoutePath("deal_99", { from: "chat" })).toBe("/crm/deals/deal_99?from=chat");
    expect(buildDealRoutePath("deal_99", { from: "crm", tab: "conversations" })).toBe(
      "/crm/deals/deal_99?from=crm&tab=conversations",
    );
    expect(buildDealRoutePath("deal_99", { from: "tasks" })).toBe("/crm/deals/deal_99?from=tasks");
    expect(buildDealRoutePath("deal_99", { from: "contacts" })).toBe(
      "/crm/deals/deal_99?from=contacts",
    );
    expect(buildDealRoutePath("deal_99", { tab: "files" })).toBe("/crm/deals/deal_99?tab=files");
    expect(buildDealRoutePath("")).toBe("/negociacoes/quadro");
  });

  test("buildUrlWithSearchParams and readUrlSearchParam preserve and validate query params", () => {
    const pipelineUrl = buildUrlWithSearchParams(
      buildAppRoutePath("crm", { tabId: "kanban" }),
      { pipeline: "pipe_maquinas" },
    );
    expect(pipelineUrl).toBe("/negociacoes/quadro?pipeline=pipe_maquinas");
    expect(parseAppRoute(pipelineUrl).viewId).toBe("crm");
    expect(parseAppRoute(pipelineUrl).tabId).toBe("kanban");
    expect(readUrlSearchParam("pipeline", { search: "?pipeline=pipe_maquinas" })).toBe(
      "pipe_maquinas",
    );

    // Preserva parâmetros existentes e remove apenas os marcados com null
    const updated = buildUrlWithSearchParams(
      "/monitorar/auditoria-mkt",
      { subtab: "settings", section: "depara", job: null },
      "?subtab=overview&job=old_job&keep=1",
    );
    expect(updated).toBe("/monitorar/auditoria-mkt?subtab=settings&keep=1&section=depara");

    // Validação com allowed + fallback para sub-abas
    const allowedSubtabs = ["sla", "maturity", "tv", "taxonomy"] as const;
    expect(
      readUrlSearchParam("subtab", {
        allowed: allowedSubtabs,
        fallback: "sla",
        search: "?subtab=tv",
      }),
    ).toBe("tv");
    expect(
      readUrlSearchParam("subtab", {
        allowed: allowedSubtabs,
        fallback: "sla",
        search: "?subtab=invalid",
      }),
    ).toBe("sla");

    // Deep-link SDR/Site com view=live e conversationId
    const sdrLiveUrl = buildUrlWithSearchParams(buildAppRoutePath("valentina", { tabId: "sdr" }), {
      view: "live",
      conversationId: "conv_abc",
    });
    expect(sdrLiveUrl).toBe("/ia/sdr?view=live&conversationId=conv_abc");
    expect(parseAppRoute(sdrLiveUrl)).toEqual({
      isAppShell: true,
      isRoot: false,
      viewId: "valentina",
      tabId: "sdr",
      extraParam: undefined,
    });
  });

  test("Wave 2 deep links for Monitor Espiar, Radar, Scope, Clients, Analytics, Agenda, Commercial and Supervisor", () => {
    // 1. Monitor Ao Vivo: Espiar, Radar, Sidebar Filter e Operador
    const spyUrl = buildUrlWithSearchParams(buildAppRoutePath("monitor", { tabId: "live" }), {
      conv: "conv_spy_1",
    });
    expect(spyUrl).toBe("/monitorar/ao-vivo?conv=conv_spy_1");
    expect(parseAppRoute(spyUrl)).toMatchObject({ viewId: "monitor", tabId: "live" });
    expect(readUrlSearchParam("conv", { search: spyUrl.split("?")[1] })).toBe("conv_spy_1");

    const radarUrl = buildUrlWithSearchParams(buildAppRoutePath("monitor", { tabId: "live" }), {
      radar: "failed",
      filter: "waiting",
      operator: "op_7",
    });
    expect(radarUrl).toBe("/monitorar/ao-vivo?radar=failed&filter=waiting&operator=op_7");
    expect(
      readUrlSearchParam("radar", {
        allowed: ["waiting", "failed", "expiring"] as const,
        fallback: "waiting",
        search: radarUrl.split("?")[1],
      }),
    ).toBe("failed");

    // 2. Monitor Escopo (GestaoScopeBar)
    const scopeUrl = buildUrlWithSearchParams(
      "/monitorar/ao-vivo",
      { scope: "sectors", scopeSectors: "sec_1,sec_2", scopeManager: null },
      "?conv=conv_1&scope=all",
    );
    expect(scopeUrl).toBe("/monitorar/ao-vivo?conv=conv_1&scope=sectors&scopeSectors=sec_1%2Csec_2");
    expect(readUrlSearchParam("scope", { search: scopeUrl.split("?")[1] })).toBe("sectors");
    expect(readUrlSearchParam("scopeSectors", { search: scopeUrl.split("?")[1] })).toBe(
      "sec_1,sec_2",
    );

    // 3. Monitor Alertas, Auditorias, Operadores e Visitantes
    const auditUrl = buildUrlWithSearchParams(buildAppRoutePath("monitor", { tabId: "audits" }), {
      audit: "aud_42",
      period: "30d",
      status: "done",
      quality: "critical",
    });
    expect(auditUrl).toBe("/monitorar/auditorias?audit=aud_42&period=30d&status=done&quality=critical");
    expect(parseAppRoute(auditUrl)).toMatchObject({ viewId: "monitor", tabId: "audits" });

    const visitorUrl = buildUrlWithSearchParams(
      buildAppRoutePath("monitor", { tabId: "site" }),
      { visitor: "vis_99", filter: "online" },
    );
    expect(visitorUrl).toBe("/monitorar/site?visitor=vis_99&filter=online");
    expect(parseAppRoute(visitorUrl)).toMatchObject({ viewId: "monitor", tabId: "site" });

    // 4. Clientes, Empresas, Jornada, Grupos, Setores e Carteira
    const companyUrl = buildUrlWithSearchParams(
      buildAppRoutePath("contacts", { tabId: "companies" }),
      { account: "acc_55", accountTab: "deals" },
    );
    expect(companyUrl).toBe("/clientes/empresas?account=acc_55&accountTab=deals");
    expect(parseAppRoute(companyUrl)).toMatchObject({ viewId: "contacts", tabId: "companies" });

    const journeyUrl = buildUrlWithSearchParams(buildAppRoutePath("contacts", { tabId: "all" }), {
      journey: "ct_88",
      journeyTab: "journey",
    });
    expect(journeyUrl).toBe("/clientes/todos?journey=ct_88&journeyTab=journey");
    expect(parseAppRoute(journeyUrl)).toMatchObject({ viewId: "contacts", tabId: "all" });

    const sectorUrl = buildUrlWithSearchParams(buildAppRoutePath("groups", { tabId: "sectors" }), {
      sector: "sec_pos",
    });
    expect(sectorUrl).toBe("/acessos/setores?sector=sec_pos");
    expect(parseAppRoute(sectorUrl)).toMatchObject({ viewId: "groups", tabId: "sectors" });

    const walletScopeUrl = buildUrlWithSearchParams(
      buildAppRoutePath("wallet", { tabId: "templates" }),
      { scope: "personal" },
    );
    expect(walletScopeUrl).toBe("/carteira/templates?scope=personal");
    expect(parseAppRoute(walletScopeUrl)).toMatchObject({ viewId: "wallet", tabId: "templates" });

    // 5. Estatísticas (PDF 1:1 & Relatórios IA), Agenda Ligações, Perfis Comerciais e Supervisão IA
    const deckUrl = buildUrlWithSearchParams(
      buildAppRoutePath("analytics", { tabId: "performance" }),
      { deck: "op_12" },
    );
    expect(deckUrl).toBe("/estatisticas/desempenho?deck=op_12");
    expect(parseAppRoute(deckUrl)).toMatchObject({ viewId: "analytics", tabId: "performance" });

    const reportUrl = buildUrlWithSearchParams(
      buildAppRoutePath("analytics", { tabId: "reports" }),
      { mode: "relatorio", report: "rep_2026_12" },
    );
    expect(reportUrl).toBe("/estatisticas/relatorios-ia?mode=relatorio&report=rep_2026_12");
    expect(parseAppRoute(reportUrl)).toMatchObject({ viewId: "analytics", tabId: "reports" });

    const agendaUrl = buildUrlWithSearchParams(
      buildAppRoutePath("ligacoes", { tabId: "agenda" }),
      { view: "list", filter: "pending" },
    );
    expect(agendaUrl).toBe("/ligacoes/agenda?view=list&filter=pending");
    expect(parseAppRoute(agendaUrl)).toMatchObject({ viewId: "ligacoes", tabId: "agenda" });

    const profileUrl = buildAppRoutePath("commercialManagement", {
      tabId: "profiles",
      extraParam: "op_seller_1",
    });
    expect(profileUrl).toBe("/gestao-comercial/perfis/op_seller_1");
    expect(parseAppRoute(profileUrl)).toEqual({
      isAppShell: true,
      isRoot: false,
      viewId: "commercialManagement",
      tabId: "profiles",
      extraParam: "op_seller_1",
    });

    const supervisorUrl = buildUrlWithSearchParams(
      buildAppRoutePath("valentina", { tabId: "supervisor" }),
      { period: "30d", type: "sla_alert", operator: "op_3" },
    );
    expect(supervisorUrl).toBe("/ia/supervisor?period=30d&type=sla_alert&operator=op_3");
    expect(parseAppRoute(supervisorUrl)).toMatchObject({ viewId: "valentina", tabId: "supervisor" });
  });
});
