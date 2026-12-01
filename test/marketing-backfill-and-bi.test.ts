import { describe, expect, it } from "bun:test";
import type { CustomFieldDefinition } from "../src/lib/crm/custom-fields";
import {
  BLACK_NOVEMBER_2211_END_MS,
  BLACK_NOVEMBER_2211_START_MS,
  VERTEX_FLASH_ESTIMATED_COST_PER_DEAL_USD,
  computeActualAiCostUsd,
  estimateBackfillCostUsd,
  isBlackNovember2211BulkDeal,
  requiresAttributionManualApproval,
} from "../src/lib/marketing/backfill-engine";
import {
  extractDealCwrProjection,
  getMarketingAuditBatch,
  listMarketingAttributionAudits,
  listMarketingClassificationAudits,
  listMarketingDeals,
  resolveCwrDealFieldDefs,
} from "../src/lib/marketing/crm-reporting-service";
import { getApiLibraryCatalog } from "../src/lib/marketing/api-library-catalog";
import {
  buildCompleteApiLibraryMarkdown,
  buildUnifiedLibraryInventory,
} from "../src/lib/marketing/api-library-docs-export";
import { MCP_TOOLS, getVisibleMcpTools } from "../src/lib/mcp/valem-tecfag-mcp-core";
import { MCP_PHASE23_TOOLS } from "../src/lib/mcp/valem-tecfag-mcp-phase23-tools";
import { resolveDealCustomFieldsValues } from "../src/lib/mcp/valem-tecfag-mcp-write-tools";
import { SUPPORTED_WEBHOOK_EVENTS } from "../src/lib/webhooks/dispatcher";

/**
 * Helper de SQL tagged template mock que captura cada query executada (texto + params)
 * e devolve filas configuradas para validar ausência de N+1 e filtros SQL sem exigir Postgres ativo.
 */
function createMockSql(responder: (queryText: string, values: unknown[], callIndex: number) => unknown[]) {
  const calls: Array<{ text: string; values: unknown[] }> = [];

  const sqlTag: any = (strings: TemplateStringsArray | unknown[], ...values: unknown[]) => {
    // Suporte a sql(array) helper do driver postgres.js
    if (!Array.isArray(strings) || !("raw" in strings)) {
      return { __sqlFragment: `(${JSON.stringify(strings)})`, __values: [strings] };
    }

    let text = "";
    const flatValues: unknown[] = [];
    for (let i = 0; i < strings.length; i++) {
      text += strings[i];
      if (i < values.length) {
        const val = values[i] as any;
        if (val && typeof val === "object" && "__sqlFragment" in val) {
          text += val.__sqlFragment;
          flatValues.push(...(val.__values || []));
        } else {
          text += `$?`;
          flatValues.push(val);
        }
      }
    }

    // Detecta se é fragmento embutido (ex.: buildWhereClause / orderSql) ou query raiz (SELECT ...)
    const trimmed = text.trim();
    const isRootQuery = /^(SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(trimmed);
    if (!isRootQuery) {
      return { __sqlFragment: text, __values: flatValues };
    }

    const idx = calls.length;
    calls.push({ text, values: flatValues });
    const rows = responder(text, flatValues, idx);
    const p: any = Promise.resolve(rows);
    return p;
  };

  return { sql: sqlTag, calls };
}

describe("Auditoria MKT — isBlackNovember2211BulkDeal", () => {
  it("detecta cards criados dentro da janela de massa 22/11/2026 10:30–11:35 BRT", () => {
    expect(BLACK_NOVEMBER_2211_START_MS).toBe(Date.parse("2026-11-22T13:30:00.000Z"));
    expect(BLACK_NOVEMBER_2211_END_MS).toBe(Date.parse("2026-11-22T14:35:59.999Z"));

    expect(isBlackNovember2211BulkDeal({ createdAt: "2026-11-22T10:30:00-03:00" })).toBe(true);
    expect(isBlackNovember2211BulkDeal({ createdAt: new Date("2026-11-22T11:02:15-03:00") })).toBe(true);
    expect(isBlackNovember2211BulkDeal({ created_at: "2026-11-22T11:35:59-03:00" })).toBe(true);

    // Fora da janela (antes e depois) sem marcadores Black
    expect(isBlackNovember2211BulkDeal({ createdAt: "2026-11-22T10:29:59-03:00" })).toBe(false);
    expect(isBlackNovember2211BulkDeal({ createdAt: "2026-11-22T11:36:00-03:00" })).toBe(false);
    expect(isBlackNovember2211BulkDeal({ createdAt: "2026-11-23T11:00:00-03:00" })).toBe(false);
  });

  it("detecta marcadores black_maquina / black_preco mesmo fora da janela de horário", () => {
    expect(
      isBlackNovember2211BulkDeal({
        createdAt: "2026-11-25T15:00:00-03:00",
        customFields: { black_maquina: "FX-800" },
      }),
    ).toBe(true);

    expect(
      isBlackNovember2211BulkDeal({
        createdAt: "2026-11-25T15:00:00-03:00",
        custom_fields: JSON.stringify({ "Preço Black": "R$ 1.299,00" }),
      }),
    ).toBe(true);

    // Marcador vazio não conta como lote Black
    expect(
      isBlackNovember2211BulkDeal({
        createdAt: "2026-11-25T15:00:00-03:00",
        customFields: { black_maquina: "   ", black_preco: null },
      }),
    ).toBe(false);
  });
});

describe("Auditoria MKT — Backfill Dry-Run custo & guarda anti-auto-merge", () => {
  it("estima custo $0 para itens determinísticos e ~$0.00045/deal para itens Vertex AI", () => {
    expect(VERTEX_FLASH_ESTIMATED_COST_PER_DEAL_USD).toBeCloseTo(0.00045, 6);

    // rd_wa_attribution é 100% determinístico ($0)
    expect(
      estimateBackfillCostUsd({
        jobType: "rd_wa_attribution",
        totalCandidates: 500,
        deterministicCount: 0,
      }),
    ).toBe(0);

    // cwr_classification com 100 candidatos onde 40 são determinísticos -> 60 via IA
    expect(
      estimateBackfillCostUsd({
        jobType: "cwr_classification",
        totalCandidates: 100,
        deterministicCount: 40,
      }),
    ).toBeCloseTo(60 * 0.00045, 6);

    // Cálculo de custo real por tokens Gemini 2.5 Flash
    expect(computeActualAiCostUsd(1000, 200)).toBeCloseTo(0.0008, 6);
    expect(computeActualAiCostUsd(undefined, undefined)).toBe(VERTEX_FLASH_ESTIMATED_COST_PER_DEAL_USD);
  });

  it("bloqueia auto-merge retroativo quando requiresApproval ou sinais de merge estão presentes", () => {
    // Atribuição frase-only segura (sem merge) -> pode aplicar direto
    expect(
      requiresAttributionManualApproval({
        requiresApproval: false,
        proposedData: {
          ruleType: "rd_conversion",
          needsMerge: false,
          campaign: "Botão Whatsapp | Site Tecfag",
        },
      }),
    ).toBe(false);

    // Regra de fonte fixa segura -> pode aplicar direto
    expect(
      requiresAttributionManualApproval({
        requiresApproval: false,
        proposedData: {
          ruleType: "fixed_source",
          needsMerge: false,
          source: "Busca Paga | google-rede-pesquisa",
          campaign: "SITE TECFAG",
        },
      }),
    ).toBe(false);

    // Flag explícita requiresApproval -> DEVE ir para pending_review
    expect(
      requiresAttributionManualApproval({
        requiresApproval: true,
        proposedData: { campaign: "Botão Whatsapp | LP Personnalité" },
      }),
    ).toBe(true);

    // Defesa em profundidade: mesmo com requiresApproval=false, qualquer sinal de merge exige aprovação!
    expect(
      requiresAttributionManualApproval({
        requiresApproval: false,
        proposedData: { needsMerge: true, rdContactId: "cont-rd-1" },
      }),
    ).toBe(true);

    expect(
      requiresAttributionManualApproval({
        requiresApproval: false,
        proposedData: { loserDealId: "deal-dup-99" },
      }),
    ).toBe(true);

    expect(
      requiresAttributionManualApproval({
        requiresApproval: false,
        proposedData: { rdDealId: "deal-rd-88" },
      }),
    ).toBe(true);
  });
});

describe("Auditoria MKT — REST v1 /deals projeção top-level CWR, filtros & eliminação de N+1", () => {
  const sampleFieldDefs = [
    {
      id: "cf-semi-1",
      name: "SEMI - PERSONNALITÉ",
      field_type: "single",
      options: [
        { id: "opt-cwr-semi", label: "Semi" },
        { id: "opt-cwr-personnalite", label: "Personnalité" },
        { id: "opt-cwr-ambos", label: "Ambos" },
        { id: "opt-cwr-nao-se-aplica", label: "Não se aplica / Indefinido" },
      ],
    },
    {
      id: "cf-machine-1",
      name: "MÁQUINA DE INTERESSE",
      field_type: "text",
      options: [],
    },
  ];

  it("projeta machine_line (optionId -> rótulo canônico) e machine_of_interest corretamente", () => {
    const resolved = resolveCwrDealFieldDefs(sampleFieldDefs);
    expect(resolved.semiField?.id).toBe("cf-semi-1");
    expect(resolved.machineField?.id).toBe("cf-machine-1");

    const proj1 = extractDealCwrProjection(
      { "cf-semi-1": "opt-cwr-personnalite", "cf-machine-1": "  Linha Envasadora Automática 8 Bicos  " },
      sampleFieldDefs,
    );
    expect(proj1.machine_line).toBe("Personnalité");
    expect(proj1.machine_of_interest).toBe("Linha Envasadora Automática 8 Bicos");

    const proj2 = extractDealCwrProjection(
      { "SEMI - PERSONNALITÉ": "Semi", "MÁQUINA DE INTERESSE": "Seladora FR-900" },
      sampleFieldDefs,
    );
    expect(proj2.machine_line).toBe("Semi");
    expect(proj2.machine_of_interest).toBe("Seladora FR-900");

    const projEmpty = extractDealCwrProjection({}, sampleFieldDefs);
    expect(projEmpty.machine_line).toBeNull();
    expect(projEmpty.machine_of_interest).toBeNull();
  });

  it("listMarketingDeals promove campos top-level (machine_line, machine_of_interest, classification_locked, attribution_audit_status) e aplica filtros SQL", async () => {
    const { sql, calls } = createMockSql((text) => {
      if (text.includes("FROM crm_custom_field_definitions")) return sampleFieldDefs;
      if (text.includes("FROM marketing_audit_settings")) {
        return [{ semi_personnalite_field_id: "cf-semi-1", machine_interest_field_id: "cf-machine-1" }];
      }
      if (text.includes("FROM crm_deals d")) {
        return [
          {
            id: "deal-cwr-1",
            rd_deal_id: null,
            rd_deal_url: null,
            title: "Lead CWR - Seladora",
            value: "18500.00",
            currency: "BRL",
            status: "open",
            pipeline_id: "pipe-cwr",
            pipeline_name: "FUNIL CWR",
            original_pipeline_id: "pipe-cwr",
            original_pipeline_name: "FUNIL CWR",
            stage_id: "stg-1",
            stage_name: "QUALIFICAÇÃO",
            is_win_stage: false,
            is_loss_stage: false,
            operator_id: "op-1",
            operator_name: "Consultor A",
            operator_email: "a@empresa.com",
            account_id: null,
            entry_channel: "whatsapp",
            source: null,
            campaign: null,
            utm_source: null,
            utm_medium: null,
            utm_campaign: null,
            utm_content: null,
            utm_term: null,
            click_id: null,
            landing_page: null,
            sector_origin: "semi_industrial",
            sector_current: "semi_industrial",
            loss_reason: null,
            paused_reason: null,
            rating: 0,
            custom_fields: {
              "cf-semi-1": "opt-cwr-semi",
              "cf-machine-1": "Seladora Contínua FR-900",
            },
            expected_close_date: null,
            won_at: null,
            lost_at: null,
            closed_at: null,
            is_legacy: false,
            is_test: false,
            created_at: new Date("2026-11-24T12:00:00Z"),
            updated_at: new Date("2026-11-24T13:00:00Z"),
          },
        ];
      }
      if (text.includes("FROM marketing_deal_classification_state")) {
        return [{ deal_id: "deal-cwr-1", manual_locked: true }];
      }
      if (text.includes("FROM marketing_attribution_audits")) {
        return [{ deal_id: "deal-cwr-1", status: "pending_review" }];
      }
      return [];
    });

    const result = await listMarketingDeals(
      "tecfag",
      {
        missingCampaign: true,
        missingSource: true,
        machineLine: "Semi",
      },
      sql,
    );

    expect(result.items).toHaveLength(1);
    const deal = result.items[0];
    expect(deal.machine_line).toBe("Semi");
    expect(deal.machine_of_interest).toBe("Seladora Contínua FR-900");
    expect(deal.classification_locked).toBe(true);
    expect(deal.attribution_audit_status).toBe("pending_review");

    // Verifica que os filtros SQL de missingCampaign, missingSource e machineLine foram injetados na query principal
    const mainDealQuery = calls.find((c) => c.text.includes("FROM crm_deals d"))!;
    expect(mainDealQuery.text).toContain("d.campaign IS NULL OR btrim(d.campaign) = ''");
    expect(mainDealQuery.text).toContain("d.source IS NULL");
    expect(mainDealQuery.text).toContain("d.custom_fields->>");
  });

  it("getMarketingAuditBatch com múltiplos dealIds faz consultas O(1) em lote (sem N+1)", async () => {
    const { sql, calls } = createMockSql((text) => {
      if (text.includes("FROM crm_custom_field_definitions")) return sampleFieldDefs;
      if (text.includes("FROM marketing_audit_settings")) return [];
      if (text.includes("FROM crm_deals d")) {
        return [
          {
            id: "deal-c",
            title: "Card C",
            value: "3000",
            status: "open",
            pipeline_id: "p1",
            pipeline_name: "FUNIL CWR",
            stage_id: "s1",
            stage_name: "NOVO",
            custom_fields: {},
            created_at: new Date("2026-11-24T11:00:00Z"),
            updated_at: new Date("2026-11-24T11:00:00Z"),
          },
          {
            id: "deal-b",
            title: "Card B",
            value: "1000",
            status: "open",
            pipeline_id: "p1",
            pipeline_name: "FUNIL CWR",
            stage_id: "s1",
            stage_name: "NOVO",
            custom_fields: {},
            created_at: new Date("2026-11-24T10:00:00Z"),
            updated_at: new Date("2026-11-24T10:00:00Z"),
          },
          {
            id: "deal-a",
            title: "Card A",
            value: "2000",
            status: "open",
            pipeline_id: "p1",
            pipeline_name: "FUNIL CWR",
            stage_id: "s1",
            stage_name: "NOVO",
            custom_fields: {},
            created_at: new Date("2026-11-24T09:00:00Z"),
            updated_at: new Date("2026-11-24T09:00:00Z"),
          },
        ];
      }
      return [];
    });

    const batch = await getMarketingAuditBatch(
      "tecfag",
      { dealIds: ["deal-a", "deal-b", "deal-c"] },
      sql,
    );
    // Preserva a ordem solicitada pelo chamador
    expect(batch.items.map((x: any) => x.deal.id)).toEqual(["deal-a", "deal-b", "deal-c"]);

    // Exatamente 1 query em listMarketingDeals + 1 query em listMarketingStageHistory = 2 total (ambas com d.id IN), nunca N+1!
    const dealQueries = calls.filter((c) => c.text.includes("FROM crm_deals d"));
    expect(dealQueries).toHaveLength(2);
    for (const q of dealQueries) {
      expect(q.text).toContain("d.id IN");
    }
  });

  it("listMarketingAttributionAudits e listMarketingClassificationAudits suportam paginação por cursor e updated_since", async () => {
    const { sql: attrSql } = createMockSql(() => [
      {
        id: "mattr-1",
        status: "auto_merged",
        direction: "wa_to_rd",
        confidence_score: 0.96,
        match_signals: { dddMatch: true },
        candidate_captures: [],
        rule_id: "rule-1",
        rule_phrase: "Olá!",
        rule_primary_campaign: "Botão Whatsapp | Site Tecfag",
        winner_deal_id: "deal-1",
        created_at: new Date("2026-11-24T12:00:00Z"),
        updated_at: new Date("2026-11-24T12:05:00Z"),
      },
      {
        id: "mattr-2",
        status: "pending_review",
        direction: "rd_to_wa",
        confidence_score: 0.72,
        match_signals: {},
        candidate_captures: [{ id: "cap-1" }],
        winner_deal_id: "deal-2",
        created_at: new Date("2026-11-24T12:10:00Z"),
        updated_at: new Date("2026-11-24T12:15:00Z"),
      },
    ]);

    const attrRes = await listMarketingAttributionAudits(
      "tecfag",
      { status: "auto_merged", updatedSince: "2026-11-24", limit: 1 },
      attrSql,
    );
    expect(attrRes.items).toHaveLength(1);
    expect(attrRes.pagination.has_more).toBe(true);
    expect(attrRes.pagination.next_cursor).toBeTruthy();

    const { sql: classSql } = createMockSql(() => [
      {
        id: "mcwr-1",
        deal_id: "deal-1",
        deal_title: "Card CWR",
        trigger_type: "products_changed",
        status: "applied",
        previous_line: "Semi",
        new_line: "Personnalité",
        previous_machine: "FR-900",
        new_machine: "Linha Automática",
        confidence: 0.97,
        evidence: { deterministic: true },
        classification_locked: false,
        created_at: new Date("2026-11-24T14:00:00Z"),
        updated_at: new Date("2026-11-24T14:00:00Z"),
      },
    ]);

    const classRes = await listMarketingClassificationAudits(
      "tecfag",
      { triggerType: "products_changed", newLine: "Personnalité", limit: 10 },
      classSql,
    );
    expect(classRes.items).toHaveLength(1);
    expect(classRes.items[0].new_line).toBe("Personnalité");
    expect(classRes.pagination.has_more).toBe(false);
  });
});

describe("MCP — update_crm_deal single label -> option.id & batch_upsert_crm_deals UTM parity", () => {
  const dealDefs: CustomFieldDefinition[] = [
    {
      id: "cf-cwr-semi-abc",
      tenantId: "tecfag",
      entityType: "deal",
      name: "SEMI - PERSONNALITÉ",
      fieldType: "single",
      options: [
        { id: "opt-cwr-semi", label: "Semi" },
        { id: "opt-cwr-personnalite", label: "Personnalité" },
        { id: "opt-cwr-ambos", label: "Ambos" },
        { id: "opt-cwr-nao-se-aplica", label: "Não se aplica / Indefinido" },
      ],
      required: false,
      requiredRule: "always",
      requiredFromStageId: null,
      isUnique: false,
      visibleOnCreate: true,
      allPipelines: false,
      pipelineIds: ["pipe-cwr"],
      sortOrder: 1,
      archivedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: "cf-cwr-machine-abc",
      tenantId: "tecfag",
      entityType: "deal",
      name: "MÁQUINA DE INTERESSE",
      fieldType: "text",
      options: [],
      required: false,
      requiredRule: "always",
      requiredFromStageId: null,
      isUnique: false,
      visibleOnCreate: true,
      allPipelines: false,
      pipelineIds: ["pipe-cwr"],
      sortOrder: 2,
      archivedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: "cf-segment-1",
      tenantId: "tecfag",
      entityType: "deal",
      name: "Segmento Principal",
      fieldType: "single",
      options: [
        { id: "opt-alim", label: "Alimentício" },
        { id: "opt-farm", label: "Farmacêutico" },
      ],
      required: false,
      requiredRule: "always",
      requiredFromStageId: null,
      isUnique: false,
      visibleOnCreate: true,
      allPipelines: true,
      pipelineIds: [],
      sortOrder: 3,
      archivedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  it("converte rótulos case/accent-insensitive e aliases canônicos para option.id em campos single", () => {
    const res1 = resolveDealCustomFieldsValues(
      {
        "SEMI - PERSONNALITÉ": "Personnalité",
        "MÁQUINA DE INTERESSE": "Envasadora Automática",
        "Segmento Principal": "alimenticio",
      },
      dealDefs,
    );
    expect(res1).toEqual({
      "cf-cwr-semi-abc": "opt-cwr-personnalite",
      "cf-cwr-machine-abc": "Envasadora Automática",
      "cf-segment-1": "opt-alim",
    });

    // Aceita nome sem acento + valor sem acento ou alias canônico
    const res2 = resolveDealCustomFieldsValues(
      {
        "semi - personnalite": "semi_industrial",
        "cf-segment-1": "Farmacêutico",
      },
      dealDefs,
    );
    expect(res2).toEqual({
      "cf-cwr-semi-abc": "opt-cwr-semi",
      "cf-segment-1": "opt-farm",
    });

    // Preserva option.id quando informado diretamente
    const res3 = resolveDealCustomFieldsValues(
      {
        "cf-cwr-semi-abc": "opt-cwr-ambos",
      },
      dealDefs,
    );
    expect(res3).toEqual({
      "cf-cwr-semi-abc": "opt-cwr-ambos",
    });
  });

  it("batch_upsert_crm_deals expõe todos os campos UTM, clickId, landingPage e entryChannel", () => {
    const batchTool = MCP_PHASE23_TOOLS.find((t) => t.name === "batch_upsert_crm_deals");
    expect(batchTool).toBeDefined();
    const itemProps = ((batchTool!.inputSchema as any).properties.items.items.properties || {}) as Record<
      string,
      unknown
    >;
    for (const key of [
      "entryChannel",
      "utmSource",
      "utmMedium",
      "utmCampaign",
      "utmContent",
      "utmTerm",
      "clickId",
      "landingPage",
    ]) {
      expect(itemProps[key]).toBeDefined();
    }
  });
});

describe("MCP, Webhook Hub & API Library — schemas e documentação completa", () => {
  it("expõe as 4 novas ferramentas MCP de leitura e os novos filtros de search_crm_deals", () => {
    const readTools = getVisibleMcpTools({
      authorized: true,
      authMode: "token_tenant",
      defaultTenantId: "tecfag",
      accessLevel: "read",
    });
    const readNames = new Set(readTools.map((t) => t.name));

    for (const toolName of [
      "get_marketing_attribution_audit",
      "get_marketing_classification_audit",
      "list_marketing_depara_rules",
      "get_marketing_backfill_status",
    ]) {
      expect(readNames.has(toolName)).toBe(true);
    }

    const searchDealsTool = MCP_TOOLS.find((t) => t.name === "search_crm_deals");
    expect(searchDealsTool).toBeDefined();
    const props = (searchDealsTool!.inputSchema as any).properties;
    expect(props.missingCampaign).toBeDefined();
    expect(props.missingSource).toBeDefined();
    expect(props.machineLine).toBeDefined();
  });

  it("Webhook Hub inclui os 3 novos eventos de Auditoria MKT e o catálogo/exportação documenta tudo", () => {
    expect(SUPPORTED_WEBHOOK_EVENTS).toContain("marketing.attribution_applied");
    expect(SUPPORTED_WEBHOOK_EVENTS).toContain("marketing.classification_updated");
    expect(SUPPORTED_WEBHOOK_EVENTS).toContain("contact.merged");

    const catalog = getApiLibraryCatalog("tecfag");
    const pathsAndTools = new Set(catalog.map((e) => e.pathOrTool));
    expect(pathsAndTools.has("/api/v1/marketing/attribution-audit")).toBe(true);
    expect(pathsAndTools.has("/api/v1/marketing/classification-audit")).toBe(true);
    expect(pathsAndTools.has("get_marketing_attribution_audit")).toBe(true);
    expect(pathsAndTools.has("get_marketing_classification_audit")).toBe(true);
    expect(pathsAndTools.has("list_marketing_depara_rules")).toBe(true);
    expect(pathsAndTools.has("get_marketing_backfill_status")).toBe(true);

    const inventory = buildUnifiedLibraryInventory("tecfag");
    expect(inventory.restEntries.some((r) => r.pathOrTool === "/api/v1/marketing/attribution-audit")).toBe(true);
    expect(inventory.restEntries.some((r) => r.pathOrTool === "/api/v1/marketing/classification-audit")).toBe(true);

    const markdown = buildCompleteApiLibraryMarkdown({
      tenantId: "tecfag",
      baseUrl: "https://example.test",
    });
    expect(markdown).toContain("/api/v1/marketing/attribution-audit");
    expect(markdown).toContain("/api/v1/marketing/classification-audit");
    expect(markdown).toContain("marketing.attribution_applied");
    expect(markdown).toContain("marketing.classification_updated");
    expect(markdown).toContain("contact.merged");
    expect(markdown).toContain("get_marketing_backfill_status");
  });
});
