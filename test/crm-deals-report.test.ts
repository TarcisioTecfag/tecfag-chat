import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import * as XLSX from "xlsx";
import {
  buildDealsReportFilename,
  createDealsCsvStream,
  createDealsJsonStream,
  decodeCustomFieldsMap,
  formatCurrencyPtBr,
  formatFileSizeReadable,
  generateDealsXlsxBuffer,
  previewDealsFullReport,
  stripHtmlToText,
} from "../src/lib/crm/deals-report-service";
import {
  canAccessAnyCrmReport,
  canAccessDealsReport,
  getAllowedCrmReportIds,
  getCrmReportOptions,
  requireAnyCrmReportAccess,
  requireDealsReportAccess,
  type ReportSqlClient,
  type StreamCompletionStats,
} from "../src/lib/crm/reports-service";
import type { AuthSessionContext } from "../src/lib/auth-session";

class SqlFragment {
  constructor(
    public readonly strings: TemplateStringsArray | string[],
    public readonly values: unknown[],
  ) {}
}

function compileSqlFragment(fragment: SqlFragment, params: unknown[]): string {
  let text = "";
  for (let i = 0; i < fragment.strings.length; i++) {
    text += fragment.strings[i];
    if (i < fragment.values.length) {
      const val = fragment.values[i];
      if (val instanceof SqlFragment) {
        text += compileSqlFragment(val, params);
      } else {
        params.push(val);
        text += `$${params.length}`;
      }
    }
  }
  return text;
}

function createPgliteSqlTag(pg: PGlite): ReportSqlClient {
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const fragment = new SqlFragment(strings, values);
    const execute = async () => {
      const params: unknown[] = [];
      const queryText = compileSqlFragment(fragment, params);
      const res = await pg.query(queryText, params);
      return res.rows;
    };

    return Object.assign(fragment, {
      then<TResult1 = unknown[], TResult2 = never>(
        onFulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return execute().then(onFulfilled, onRejected);
      },
    });
  };
  return tag as unknown as ReportSqlClient;
}

async function readStreamAsText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let output = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) output += decoder.decode(value, { stream: true });
  }
  output += decoder.decode();
  return output;
}

describe("CRM Deals Report — Helpers Puros, Decodificação, RBAC e Design System", () => {
  it("decodifica campos personalizados (single, multiple, boolean, nome normalizado e extras legados)", () => {
    const defs = [
      {
        id: "cf-seg",
        entityType: "deal",
        name: "Segmento",
        fieldType: "single",
        options: [
          { id: "opt-alim", label: "Alimentos" },
          { id: "opt-farma", label: "Farmacêutico" },
        ],
        sortOrder: 1,
        archivedAt: null,
      },
      {
        id: "cf-maq",
        entityType: "deal",
        name: "Máquinas de Interesse",
        fieldType: "multiple",
        options: [
          { id: "opt-sel", label: "Seladora a Vácuo" },
          { id: "opt-env", label: "Envasadora" },
        ],
        sortOrder: 2,
        archivedAt: null,
      },
      {
        id: "cf-urg",
        entityType: "deal",
        name: "Urgência",
        fieldType: "boolean",
        options: [],
        sortOrder: 3,
        archivedAt: null,
      },
    ];

    const decoded = decodeCustomFieldsMap(
      {
        "cf-seg": "opt-alim",
        "maquinas de interesse": ["opt-sel", "opt-env"],
        "cf-urg": true,
        codigo_erp_legado: "ERP-9981",
      },
      defs,
    );

    expect(decoded.decodedByName["Segmento"]).toBe("Alimentos");
    expect(decoded.decodedByName["Máquinas de Interesse"]).toBe("Seladora a Vácuo, Envasadora");
    expect(decoded.decodedByName["Urgência"]).toBe("Sim");
    expect(decoded.extraByName["codigo_erp_legado"]).toBe("ERP-9981");
  });

  it("formata moeda PT-BR, tamanho de arquivo, HTML para texto e nome do arquivo com data BRT", () => {
    expect(formatCurrencyPtBr(12500.5)).toBe("12.500,50");
    expect(formatFileSizeReadable(1536)).toBe("1.5 KB");
    expect(stripHtmlToText("<p>Olá <strong>cliente</strong><br/>Tudo bem &amp; pronto?</p>")).toBe(
      "Olá cliente\nTudo bem & pronto?",
    );
    expect(buildDealsReportFilename("tecfag", "xlsx", new Date("2026-12-07T14:45:00.000Z"))).toBe(
      "relatorio_negociacoes_tecfag_2026-12-07_1145.xlsx",
    );
  });

  it("aplica RBAC granular entre relatório de negociações e relatório de conversas", () => {
    const makeSession = (
      role: string,
      canExportDeals: boolean,
      canViewAllDeals: boolean,
      canViewAllChats: boolean,
    ): Pick<AuthSessionContext, "operator" | "permissions"> => ({
      operator: { role } as AuthSessionContext["operator"],
      permissions: {
        crm: { canExportDeals, canViewAllDeals },
        chat: { canViewAllChats },
      },
    });

    // Admin acessa todos os 8 relatórios do catálogo
    const admin = makeSession("admin", false, false, false);
    expect(canAccessDealsReport(admin)).toBe(true);
    expect(canAccessAnyCrmReport(admin)).toBe(true);
    expect(getAllowedCrmReportIds(admin)).toEqual([
      "conversations_full_history",
      "deals_full_export",
      "rodizio_transfers",
      "post_transfer_sla",
      "triage_funnel_hitl",
      "marketing_attribution_roi",
      "quality_nps_recurrences",
      "stalled_pipeline_followup",
    ]);

    // Operador com canExportDeals + canViewAllDeals (sem canViewAllChats)
    const dealsOnly = makeSession("agent", true, true, false);
    expect(canAccessDealsReport(dealsOnly)).toBe(true);
    expect(canAccessAnyCrmReport(dealsOnly)).toBe(true);
    expect(getAllowedCrmReportIds(dealsOnly)).toEqual([
      "deals_full_export",
      "rodizio_transfers",
      "post_transfer_sla",
      "triage_funnel_hitl",
      "marketing_attribution_roi",
      "stalled_pipeline_followup",
    ]);
    expect(requireDealsReportAccess(dealsOnly)).toBeNull();
    expect(requireAnyCrmReportAccess(dealsOnly)).toBeNull();

    // Operador com canExportDeals + canViewAllChats (sem canViewAllDeals)
    const chatsOnly = makeSession("agent", true, false, true);
    expect(canAccessDealsReport(chatsOnly)).toBe(false);
    expect(canAccessAnyCrmReport(chatsOnly)).toBe(true);
    expect(getAllowedCrmReportIds(chatsOnly)).toEqual([
      "conversations_full_history",
      "rodizio_transfers",
      "post_transfer_sla",
      "triage_funnel_hitl",
      "quality_nps_recurrences",
    ]);
    expect(requireDealsReportAccess(chatsOnly)?.status).toBe(403);

    // Operador sem permissão de exportação: bloqueado (403)
    const denied = makeSession("agent", false, true, true);
    expect(canAccessDealsReport(denied)).toBe(false);
    expect(canAccessAnyCrmReport(denied)).toBe(false);
    expect(requireAnyCrmReportAccess(denied)?.status).toBe(403);
  });

  it("CrmDealsReportPanel e CrmReportsModal respeitam o Design System (sem controles nativos, cores fora da paleta nem container restritivo)", () => {
    const files = [
      "src/components/crm/CrmDealsReportPanel.tsx",
      "src/components/crm/CrmRodizioTransfersReportPanel.tsx",
      "src/components/crm/CrmExecutiveReportPanel.tsx",
      "src/components/crm/CrmReportsModal.tsx",
    ];
    for (const relPath of files) {
      const source = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
      expect(source).not.toMatch(/<select[\s>]/);
      expect(source).not.toMatch(/<option[\s>]/);
      expect(source).not.toMatch(/type=["'](date|time|datetime-local)["']/i);
      expect(source).not.toMatch(/\btitle=["']/);
      expect(source).not.toMatch(/\bValentina\b/);
      expect(source).not.toMatch(/\bFagner\b/);
      expect(source).not.toMatch(
        /\b(?:bg|text|border|ring)-(?:emerald|sky|blue|violet|purple|indigo|cyan|amber|rose)-/,
      );
      expect(source).not.toMatch(/\bmx-auto\s+max-w-(?:4xl|5xl|6xl)\b/);
    }
  });
});

describe("CRM Deals Report — Integração Real PostgreSQL (PGlite): Multi-Tenant, Todas as Entidades, XLSX/CSV/JSON e Lista Externa", () => {
  let pg: PGlite;
  let sqlTag: ReturnType<typeof createPgliteSqlTag>;

  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec("SET TIME ZONE 'UTC'");
    sqlTag = createPgliteSqlTag(pg);

    await pg.exec(`
      CREATE TABLE operators (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        email TEXT
      );
      CREATE TABLE sectors (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL
      );
      CREATE TABLE crm_accounts (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        trade_name TEXT,
        type TEXT,
        segment TEXT,
        document_type TEXT,
        document TEXT,
        email TEXT,
        phone TEXT,
        website TEXT,
        notes TEXT,
        address JSONB,
        custom_fields JSONB
      );
      CREATE TABLE contacts (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        account_id TEXT,
        name TEXT NOT NULL,
        phone TEXT,
        email TEXT,
        cnpj TEXT,
        cpf TEXT,
        tags JSONB,
        main_channel TEXT NOT NULL DEFAULT 'whatsapp',
        responsible_name TEXT,
        custom_fields JSONB,
        is_test BOOLEAN NOT NULL DEFAULT FALSE
      );
      CREATE TABLE contact_phones (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        contact_id TEXT NOT NULL,
        phone TEXT NOT NULL,
        phone_identity TEXT NOT NULL,
        is_primary BOOLEAN NOT NULL DEFAULT FALSE,
        position INT NOT NULL DEFAULT 0
      );
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        contact_id TEXT NOT NULL,
        contact_phone TEXT,
        whatsapp_connection_id TEXT,
        operator_id TEXT,
        sector_id TEXT,
        queue_state TEXT NOT NULL DEFAULT 'fila',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_message_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        sender_type TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        content TEXT NOT NULL,
        sent_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE crm_pipelines (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#0284c7',
        order_index INT NOT NULL DEFAULT 0
      );
      CREATE TABLE crm_stages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        pipeline_id TEXT NOT NULL,
        name TEXT NOT NULL,
        order_index INT NOT NULL DEFAULT 0
      );
      CREATE TABLE crm_custom_field_definitions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        name TEXT NOT NULL,
        field_type TEXT NOT NULL DEFAULT 'text',
        options JSONB,
        sort_order INT NOT NULL DEFAULT 0,
        archived_at TIMESTAMP
      );
      CREATE TABLE crm_deals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        rd_deal_id TEXT,
        rd_deal_url TEXT,
        title TEXT NOT NULL,
        account_id TEXT,
        pipeline_id TEXT NOT NULL,
        original_pipeline_id TEXT,
        stage_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        value NUMERIC(14,2) DEFAULT 0,
        currency TEXT DEFAULT 'BRL',
        rating INT DEFAULT 0,
        operator_id TEXT,
        closed_by_operator_id TEXT,
        sector_origin TEXT,
        sector_current TEXT,
        loss_reason TEXT,
        paused_reason TEXT,
        entry_channel TEXT,
        source TEXT,
        campaign TEXT,
        utm_source TEXT,
        utm_medium TEXT,
        utm_campaign TEXT,
        utm_content TEXT,
        utm_term TEXT,
        click_id TEXT,
        landing_page TEXT,
        custom_fields JSONB,
        ai_priority_score INT,
        ai_priority_level TEXT,
        ai_priority_reason TEXT,
        is_legacy BOOLEAN NOT NULL DEFAULT FALSE,
        is_test BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_activity_at TIMESTAMP,
        expected_close_date TIMESTAMP,
        won_at TIMESTAMP,
        lost_at TIMESTAMP,
        closed_at TIMESTAMP
      );
      CREATE TABLE crm_deal_contacts (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        contact_id TEXT NOT NULL,
        role TEXT DEFAULT 'buyer',
        is_primary BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE crm_conversation_deals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        origin TEXT DEFAULT 'chat',
        is_active BOOLEAN NOT NULL DEFAULT TRUE
      );
      CREATE TABLE crm_deal_activities (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        conversation_id TEXT,
        type TEXT NOT NULL,
        title TEXT,
        description TEXT,
        status TEXT DEFAULT 'pending',
        operator_id TEXT,
        assigned_to_operator_id TEXT,
        assigned_to_operator_ids JSONB,
        edit_history JSONB,
        is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
        completion_note TEXT,
        due_date TIMESTAMP,
        completed_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE crm_deal_files (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        conversation_id TEXT,
        uploaded_by_operator_id TEXT,
        file_name TEXT NOT NULL,
        file_size BIGINT,
        mime_type TEXT,
        storage_path TEXT,
        storage_provider TEXT,
        storage_key TEXT,
        metadata JSONB,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE crm_products (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        sku TEXT,
        unit TEXT,
        category TEXT
      );
      CREATE TABLE crm_deal_products (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        product_id TEXT,
        name TEXT NOT NULL,
        quantity NUMERIC(12,2) DEFAULT 1,
        unit_price NUMERIC(14,2) DEFAULT 0,
        discount_percent NUMERIC(6,2) DEFAULT 0,
        total_price NUMERIC(14,2) DEFAULT 0,
        notes TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE crm_proposals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        proposal_number TEXT,
        title TEXT NOT NULL,
        status TEXT DEFAULT 'draft',
        subtotal NUMERIC(14,2) DEFAULT 0,
        discount NUMERIC(14,2) DEFAULT 0,
        total NUMERIC(14,2) DEFAULT 0,
        payment_terms TEXT,
        delivery_terms TEXT,
        validity_days INT,
        items JSONB,
        notes TEXT,
        created_operator_id TEXT,
        sent_at TIMESTAMP,
        accepted_at TIMESTAMP,
        rejected_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE crm_deal_emails (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        operator_id TEXT,
        direction TEXT DEFAULT 'outbound',
        from_address TEXT,
        to_address TEXT,
        cc_addresses TEXT,
        subject TEXT,
        body_text TEXT,
        body_html TEXT,
        sent_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE crm_deal_questionnaires (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        form_title TEXT NOT NULL,
        version INT DEFAULT 1,
        answers JSONB,
        filled_by_operator_id TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE agent_configs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        config JSONB
      );
      CREATE TABLE crm_deal_events (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        from_stage_id TEXT,
        to_stage_id TEXT,
        from_status TEXT,
        to_status TEXT,
        metadata JSONB,
        operator_id TEXT,
        actor_type TEXT,
        source_channel TEXT,
        actor_name TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // ─── Seed Tenant 1: tecfag ────────────────────────────────────────────
    await pg.exec(`
      INSERT INTO operators (id, tenant_id, name, email) VALUES
        ('op-tf-1', 'tecfag', 'Ana Vendas', 'ana@tecfag.com.br'),
        ('op-tf-2', 'tecfag', 'Bruno Técnico', 'bruno@tecfag.com.br'),
        ('op-vm-1', 'valem', 'Carlos Valem', 'carlos@valem.com.br');

      INSERT INTO sectors (id, tenant_id, name) VALUES
        ('sec-tf-1', 'tecfag', 'Comercial'),
        ('sec-vm-1', 'valem', 'Vendas Valem');

      INSERT INTO crm_pipelines (id, tenant_id, name, color, order_index) VALUES
        ('pipe-tf-1', 'tecfag', 'Comercial Máquinas', '#0284c7', 0),
        ('pipe-tf-2', 'tecfag', 'Pós-Venda', '#10b981', 1),
        ('pipe-vm-1', 'valem', 'Vendas Válvulas', '#f59e0b', 0);

      INSERT INTO crm_stages (id, tenant_id, pipeline_id, name, order_index) VALUES
        ('st-tf-1', 'tecfag', 'pipe-tf-1', 'Qualificação', 0),
        ('st-tf-2', 'tecfag', 'pipe-tf-1', 'Proposta Enviada', 1),
        ('st-tf-3', 'tecfag', 'pipe-tf-2', 'Implantação', 0),
        ('st-vm-1', 'valem', 'pipe-vm-1', 'Contato Inicial', 0);

      INSERT INTO crm_custom_field_definitions (id, tenant_id, entity_type, name, field_type, options, sort_order) VALUES
        ('cf-deal-seg', 'tecfag', 'deal', 'Segmento', 'single', '[{"id":"opt-food","label":"Indústria Alimentícia"},{"id":"opt-chem","label":"Químico"}]'::jsonb, 1),
        ('cf-deal-maq', 'tecfag', 'deal', 'Máquinas de Interesse', 'multiple', '[{"id":"opt-vac","label":"Seladora a Vácuo"},{"id":"opt-env","label":"Envasadora"}]'::jsonb, 2),
        ('cf-acc-porte', 'tecfag', 'company', 'Porte', 'single', '[{"id":"opt-med","label":"Médio Porte"}]'::jsonb, 1),
        ('cf-cont-cargo', 'tecfag', 'contact', 'Departamento', 'text', '[]'::jsonb, 1),
        ('cf-vm-only', 'valem', 'deal', 'Campo Secreto Valem', 'text', '[]'::jsonb, 1);

      INSERT INTO crm_accounts (id, tenant_id, name, trade_name, type, segment, document_type, document, email, phone, website, notes, address, custom_fields) VALUES
        ('acc-tf-1', 'tecfag', 'Alimentos Bom Sabor Ltda', 'Bom Sabor', 'PJ', 'Alimentos', 'CNPJ', '12.345.678/0001-99', 'compras@bomsabor.com.br', '551434561100', 'https://bomsabor.com.br', 'Cliente recorrente', '{"street":"Av. Industrial","number":"500","city":"Bauru","state":"SP","zipCode":"17000-000"}'::jsonb, '{"cf-acc-porte":"opt-med"}'::jsonb),
        ('acc-vm-1', 'valem', 'Valem Cliente Exclusivo SA', 'Valem Excl', 'PJ', 'Cosméticos', 'CNPJ', '99.888.777/0001-66', 'sigilo@valemcliente.com', '5511999990000', NULL, 'NÃO PODE VAZAR', '{}'::jsonb, '{}'::jsonb);

      INSERT INTO contacts (id, tenant_id, account_id, name, phone, email, cnpj, cpf, tags, main_channel, responsible_name, custom_fields, is_test) VALUES
        ('cont-tf-1', 'tecfag', 'acc-tf-1', 'João Diretor', '5514998364338', 'joao@bomsabor.com.br', '12.345.678/0001-99', NULL, '["VIP","Resgate"]'::jsonb, 'whatsapp', 'Ana Vendas', '{"cf-cont-cargo":"Diretoria Industrial"}'::jsonb, false),
        ('cont-tf-2', 'tecfag', 'acc-tf-1', 'Maria Compras', '5514991112222', 'maria@bomsabor.com.br', NULL, '123.456.789-00', '[]'::jsonb, 'whatsapp', 'Ana Vendas', '{}'::jsonb, false),
        ('cont-vm-1', 'valem', 'acc-vm-1', 'Contato Sigiloso Valem', '5511988887777', 'segredo@valem.com', '99.888.777/0001-66', NULL, '[]'::jsonb, 'whatsapp', 'Carlos Valem', '{}'::jsonb, false);

      INSERT INTO contact_phones (id, tenant_id, contact_id, phone, phone_identity, is_primary, position) VALUES
        ('cp-tf-1', 'tecfag', 'cont-tf-1', '5514998364338', '5514998364338', true, 0),
        ('cp-tf-2', 'tecfag', 'cont-tf-1', '5514987654321', '5514987654321', false, 1);

      INSERT INTO conversations (id, tenant_id, contact_id, contact_phone, operator_id, sector_id, queue_state, created_at, last_message_time) VALUES
        ('conv-tf-1', 'tecfag', 'cont-tf-1', '5514998364338', 'op-tf-1', 'sec-tf-1', 'meus', '2026-11-01 12:00:00', '2026-11-05 15:30:00'),
        ('conv-vm-1', 'valem', 'cont-vm-1', '5511988887777', 'op-vm-1', 'sec-vm-1', 'fila', '2026-11-01 12:00:00', '2026-11-05 15:30:00');

      INSERT INTO crm_deals (
        id, tenant_id, rd_deal_id, rd_deal_url, title, account_id, pipeline_id, original_pipeline_id, stage_id,
        status, value, currency, rating, operator_id, sector_origin, sector_current,
        entry_channel, source, campaign, utm_source, utm_campaign,
        custom_fields, ai_priority_score, ai_priority_level, ai_priority_reason,
        is_legacy, is_test, created_at, updated_at, last_activity_at
      ) VALUES
        (
          'deal-tf-1', 'tecfag', '6a5e78fd9ff4d2001d8ac4fb', 'https://crm.rdstation.com/app/deals/6a5e78fd9ff4d2001d8ac4fb',
          'Linha Seladora a Vácuo Industrial', 'acc-tf-1', 'pipe-tf-1', 'pipe-tf-1', 'st-tf-2',
          'open', 85400.50, 'BRL', 5, 'op-tf-1', 'Comercial', 'Comercial',
          'whatsapp', 'Google Ads', 'Campanha Seladoras Q4', 'google', 'seladoras_q4',
          '{"cf-deal-seg":"opt-food","cf-deal-maq":["opt-vac","opt-env"],"voltagem_legado":"220V Trifásico"}'::jsonb,
          92, 'alta', 'Budget confirmado e urgência de compra',
          false, false, '2026-11-01 13:00:00', '2026-11-10 18:00:00', '2026-11-10 17:30:00'
        ),
        (
          'deal-tf-2', 'tecfag', NULL, NULL,
          'Manutenção Preventiva Anual', 'acc-tf-1', 'pipe-tf-2', 'pipe-tf-2', 'st-tf-3',
          'won', 12000.00, 'BRL', 4, 'op-tf-2', 'Pós-Venda', 'Pós-Venda',
          'indicacao', 'Indicação', 'Renovação Base', NULL, NULL,
          '{}'::jsonb, NULL, NULL, NULL,
          false, false, '2026-11-02 14:00:00', '2026-11-08 16:00:00', '2026-11-08 16:00:00'
        ),
        (
          'deal-tf-test', 'tecfag', NULL, NULL,
          'Negociação de Teste Interno', NULL, 'pipe-tf-1', 'pipe-tf-1', 'st-tf-1',
          'open', 1.00, 'BRL', 1, 'op-tf-1', NULL, NULL,
          NULL, NULL, NULL, NULL, NULL,
          '{}'::jsonb, NULL, NULL, NULL,
          false, true, '2026-11-03 10:00:00', '2026-11-03 10:00:00', NULL
        ),
        (
          'deal-vm-1', 'valem', 'ffffffffffffffffffffffff', NULL,
          'Lote 50k Válvulas Aerosol Valem', 'acc-vm-1', 'pipe-vm-1', 'pipe-vm-1', 'st-vm-1',
          'open', 999999.00, 'BRL', 5, 'op-vm-1', 'Vendas Valem', 'Vendas Valem',
          'whatsapp', 'Orgânico', 'Valem Secreto', NULL, NULL,
          '{"cf-vm-only":"DADO_SIGILOSO_VALEM"}'::jsonb, NULL, NULL, NULL,
          false, false, '2026-11-01 10:00:00', '2026-11-10 10:00:00', NULL
        );

      INSERT INTO crm_deal_contacts (id, tenant_id, deal_id, contact_id, role, is_primary) VALUES
        ('dc-tf-1', 'tecfag', 'deal-tf-1', 'cont-tf-1', 'decision_maker', true),
        ('dc-tf-2', 'tecfag', 'deal-tf-1', 'cont-tf-2', 'buyer', false),
        ('dc-vm-1', 'valem', 'deal-vm-1', 'cont-vm-1', 'buyer', true);

      INSERT INTO crm_conversation_deals (id, tenant_id, conversation_id, deal_id, origin, is_active) VALUES
        ('cd-tf-1', 'tecfag', 'conv-tf-1', 'deal-tf-1', 'chat', true),
        ('cd-vm-1', 'valem', 'conv-vm-1', 'deal-vm-1', 'chat', true);

      INSERT INTO crm_deal_activities (id, tenant_id, deal_id, conversation_id, type, title, description, status, operator_id, assigned_to_operator_id, assigned_to_operator_ids, edit_history, is_pinned, completion_note, due_date, completed_at, created_at, updated_at) VALUES
        ('act-note-1', 'tecfag', 'deal-tf-1', 'conv-tf-1', 'note', 'Requisito Técnico', 'Cliente precisa selar pacotes de 5kg com vácuo duplo.', 'completed', 'op-tf-1', NULL, NULL, '[{"editedAt":"2026-11-02T10:00:00Z"}]'::jsonb, true, NULL, NULL, NULL, '2026-11-01 15:00:00', '2026-11-02 10:00:00'),
        ('act-task-1', 'tecfag', 'deal-tf-1', NULL, 'task', 'Enviar vídeo da máquina operando', 'Gravar teste com embalagem do cliente', 'completed', 'op-tf-1', 'op-tf-2', '["op-tf-1","op-tf-2"]'::jsonb, NULL, false, 'Vídeo enviado pelo WhatsApp e aprovado', '2026-11-04 18:00:00', '2026-11-04 17:15:00', '2026-11-02 12:00:00', '2026-11-04 17:15:00'),
        ('act-vm-1', 'valem', 'deal-vm-1', NULL, 'note', 'Nota Valem Secreta', 'CONTEUDO_SECRETO_VALEM', 'completed', 'op-vm-1', NULL, NULL, NULL, false, NULL, NULL, NULL, '2026-11-02 12:00:00', '2026-11-02 12:00:00');

      INSERT INTO crm_deal_files (id, tenant_id, deal_id, conversation_id, uploaded_by_operator_id, file_name, file_size, mime_type, storage_path, storage_provider, storage_key, metadata, created_at) VALUES
        ('file-tf-1', 'tecfag', 'deal-tf-1', 'conv-tf-1', 'op-tf-1', 'layout_planta_fabril.pdf', 204800, 'application/pdf', '/uploads/tecfag/layout_planta_fabril.pdf', 'local', 'tecfag/layout_planta_fabril.pdf', '{}'::jsonb, '2026-11-03 14:20:00'),
        ('file-vm-1', 'valem', 'deal-vm-1', NULL, 'op-vm-1', 'segredo_valem.pdf', 1024, 'application/pdf', '/uploads/valem/segredo_valem.pdf', 'local', 'valem/segredo_valem.pdf', '{}'::jsonb, '2026-11-03 14:20:00');

      INSERT INTO crm_products (id, tenant_id, sku, unit, category) VALUES
        ('prod-tf-1', 'tecfag', 'SV-500-IND', 'UN', 'Seladoras');

      INSERT INTO crm_deal_products (id, tenant_id, deal_id, product_id, name, quantity, unit_price, discount_percent, total_price, notes, created_at) VALUES
        ('dp-tf-1', 'tecfag', 'deal-tf-1', 'prod-tf-1', 'Seladora a Vácuo SV-500', 2, 45000.00, 5.11, 85400.50, 'Inclui bomba Busch', '2026-11-03 16:00:00');

      INSERT INTO crm_proposals (id, tenant_id, deal_id, proposal_number, title, status, subtotal, discount, total, payment_terms, delivery_terms, validity_days, items, notes, created_operator_id, sent_at, created_at) VALUES
        ('prop-tf-1', 'tecfag', 'deal-tf-1', 'PROP-2026-0042', 'Proposta Comercial SV-500', 'sent', 90000.00, 4599.50, 85400.50, '30% entrada + 6x boleto', '15 dias úteis FOB', 15, '[{"name":"SV-500","qty":2}]'::jsonb, 'Validade garantida', 'op-tf-1', '2026-11-04 14:00:00', '2026-11-04 13:30:00');

      INSERT INTO crm_deal_emails (id, tenant_id, deal_id, operator_id, direction, from_address, to_address, cc_addresses, subject, body_text, body_html, sent_at) VALUES
        ('em-tf-1', 'tecfag', 'deal-tf-1', 'op-tf-1', 'outbound', 'ana@tecfag.com.br', 'joao@bomsabor.com.br', 'maria@bomsabor.com.br', 'Envio da Proposta SV-500', NULL, '<p>Olá João,<br/>Segue <b>proposta técnica</b> em anexo.</p>', '2026-11-04 14:05:00');

      INSERT INTO crm_deal_questionnaires (id, tenant_id, deal_id, form_title, version, answers, filled_by_operator_id, created_at) VALUES
        ('q-tf-1', 'tecfag', 'deal-tf-1', 'Briefing Técnico Embalagem', 2, '[{"question":"Produto embalado","answer":"Queijo frescal 5kg"}]'::jsonb, 'op-tf-2', '2026-11-03 11:00:00');

      INSERT INTO agent_configs (id, tenant_id, agent_type, config) VALUES
        ('ipquotes-deal-tf-1', 'tecfag', 'intelipost_deal_quotes', '{"quotes":[{"id":"fq-1","quoteId":"IP-9001","source":"intelipost","selectedOption":{"carrierName":"Braspress","serviceName":"Rodoviário Expresso","deliveryMode":"Rodoviário","deliveryEstimateBusinessDays":4,"finalShippingCost":1450.75},"destination":{"zipCode":"17000-000","city":"Bauru","state":"SP"},"totals":{"totalGrossWeightKg":320,"totalInvoiceValue":85400.5},"notes":"Entrega com plataforma elevatória","createdByOperatorName":"Ana Vendas","createdAt":"2026-11-05T15:00:00.000Z"}]}'::jsonb),
        ('ipquotes-deal-vm-1', 'valem', 'intelipost_deal_quotes', '{"quotes":[{"id":"fq-vm","selectedOption":{"carrierName":"Transportadora Valem Secreta","finalShippingCost":999}}]}'::jsonb);

      INSERT INTO crm_deal_events (id, tenant_id, deal_id, event_type, from_stage_id, to_stage_id, from_status, to_status, metadata, operator_id, actor_type, source_channel, actor_name, created_at) VALUES
        ('ev-tf-1', 'tecfag', 'deal-tf-1', 'stage_changed', 'st-tf-1', 'st-tf-2', 'open', 'open', '{"reason":"Proposta formal enviada"}'::jsonb, 'op-tf-1', 'operator', 'crm_ui', 'Ana Vendas', '2026-11-04 14:10:00'),
        ('ev-vm-1', 'valem', 'deal-vm-1', 'created', NULL, 'st-vm-1', NULL, 'open', '{}'::jsonb, 'op-vm-1', 'operator', 'crm_ui', 'Carlos Valem', '2026-11-01 10:00:00');
    `);
  });

  afterAll(async () => {
    await pg.close();
  });

  it("getCrmReportOptions retorna catálogo filtrado por permissão, funis autorizados e totalDeals isolado por tenant", async () => {
    const optsAll = await getCrmReportOptions("tecfag", sqlTag);
    expect(optsAll.reports.map((r) => r.id)).toEqual([
      "conversations_full_history",
      "deals_full_export",
      "rodizio_transfers",
      "post_transfer_sla",
      "triage_funnel_hitl",
      "marketing_attribution_roi",
      "quality_nps_recurrences",
      "stalled_pipeline_followup",
    ]);
    expect(optsAll.totals.totalDeals).toBe(2); // exclui is_test = true e exclui tenant valem
    expect(optsAll.pipelines.map((p) => p.id)).toEqual(["pipe-tf-1", "pipe-tf-2"]);

    // Escopo restrito a apenas 1 funil e apenas relatório de negociações
    const optsScoped = await getCrmReportOptions("tecfag", sqlTag, {
      allowedReportIds: ["deals_full_export"],
      authorizedPipelineIds: ["pipe-tf-1"],
    });
    expect(optsScoped.reports.map((r) => r.id)).toEqual(["deals_full_export"]);
    expect(optsScoped.pipelines.map((p) => p.id)).toEqual(["pipe-tf-1"]);
    expect(optsScoped.totals.totalDeals).toBe(1);
  });

  it("previewDealsFullReport calcula contagens exatas de todas as sub-entidades com isolamento multi-tenant e escopo de funis", async () => {
    const preview = await previewDealsFullReport("tecfag", {}, sqlTag);
    expect(preview.tenantId).toBe("tecfag");
    expect(preview.totalDeals).toBe(2);
    expect(preview.totalValue).toBeCloseTo(97400.5, 2);
    expect(preview.statusBreakdown).toEqual({ open: 1, won: 1, lost: 0, paused: 0 });
    expect(preview.subEntityCounts).toEqual({
      notes: 1,
      activities: 1,
      files: 1,
      products: 1,
      proposals: 1,
      emails: 1,
      questionnaires: 1,
      contacts: 2,
      conversations: 1,
      events: 1,
    });
    expect(preview.customFieldDefinitionsCount).toBe(2);
    expect(preview.xlsxAllowed).toBe(true);
    expect(preview.sampleRows.length).toBe(2);
    expect(preview.sampleRows[0].dealId).toBe("deal-tf-1");
    expect(preview.sampleRows[0].notesCount).toBe(1);
    expect(preview.sampleRows[0].filesCount).toBe(1);
    expect(preview.sampleRows[0].customFieldsCount).toBe(3);

    // Restrição de funil via authorizedPipelineIds (RBAC)
    const scoped = await previewDealsFullReport("tecfag", {}, sqlTag, ["pipe-tf-2"]);
    expect(scoped.totalDeals).toBe(1);
    expect(scoped.sampleRows[0].dealId).toBe("deal-tf-2");

    // Isolamento do tenant valem
    const valemPreview = await previewDealsFullReport("valem", {}, sqlTag);
    expect(valemPreview.totalDeals).toBe(1);
    expect(valemPreview.sampleRows[0].dealId).toBe("deal-vm-1");
  });

  it("generateDealsXlsxBuffer gera Excel Multi-Abas completo (13 abas) com campos personalizados decodificados, notas, arquivos, propostas, frete e isolamento total", async () => {
    const result = await generateDealsXlsxBuffer("tecfag", {}, "Tarcísio Admin", sqlTag);
    expect(result.totalDeals).toBe(2);
    expect(result.sheetNames).toEqual([
      "Negociações",
      "Anotações",
      "Tarefas e Atividades",
      "Arquivos",
      "Produtos",
      "Propostas",
      "E-mails",
      "Questionários",
      "Cotações de Frete",
      "Contatos",
      "Conversas",
      "Histórico Eventos",
      "Resumo",
    ]);

    const wb = XLSX.read(result.buffer, { type: "buffer" });
    expect(wb.SheetNames).toEqual(result.sheetNames);

    // Aba principal: Negociações
    const mainRows = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets["Negociações"], {
      defval: "",
    });
    expect(mainRows.length).toBe(2);
    const deal1 = mainRows.find((r) => r["ID da Negociação"] === "deal-tf-1")!;
    expect(deal1).toBeDefined();
    expect(deal1["Título da Negociação"]).toBe("Linha Seladora a Vácuo Industrial");
    expect(deal1["Campo Personalizado: Segmento"]).toBe("Indústria Alimentícia");
    expect(deal1["Campo Personalizado: Máquinas de Interesse"]).toBe(
      "Seladora a Vácuo, Envasadora",
    );
    expect(deal1["Outros Campos Personalizados (Extra)"]).toContain(
      "voltagem_legado: 220V Trifásico",
    );
    expect(deal1["Empresa (Razão Social)"]).toBe("Alimentos Bom Sabor Ltda");
    expect(deal1["Campos Personalizados da Empresa"]).toContain("Porte: Médio Porte");
    expect(deal1["Anotações Completas"]).toContain("pacotes de 5kg com vácuo duplo");
    expect(deal1["Arquivos Anexados"]).toContain("layout_planta_fabril.pdf");
    expect(deal1["Cotações de Frete"]).toContain("Braspress");

    // Aba Anotações
    const noteRows = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets["Anotações"], {
      defval: "",
    });
    expect(noteRows.length).toBe(1);
    expect(noteRows[0]["Fixada"]).toBe("Sim");
    expect(noteRows[0]["Qtd. Edições"]).toBe("1");

    // Aba Arquivos
    const fileRows = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets["Arquivos"], {
      defval: "",
    });
    expect(fileRows.length).toBe(1);
    expect(fileRows[0]["Nome do Arquivo"]).toBe("layout_planta_fabril.pdf");
    expect(fileRows[0]["URL Interna"]).toBe("/api/crm/deals/deal-tf-1/files/file-tf-1");

    // Aba Propostas
    const propRows = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets["Propostas"], {
      defval: "",
    });
    expect(propRows.length).toBe(1);
    expect(propRows[0]["Nº Proposta"]).toBe("PROP-2026-0042");
    expect(propRows[0]["Status"]).toBe("Enviada");

    // Aba E-mails (HTML convertido para texto)
    const emailRows = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets["E-mails"], {
      defval: "",
    });
    expect(emailRows.length).toBe(1);
    expect(emailRows[0]["Corpo do E-mail"]).toContain("Segue proposta técnica em anexo.");

    // Aba Cotações de Frete
    const freightRows = XLSX.utils.sheet_to_json<Record<string, string>>(
      wb.Sheets["Cotações de Frete"],
      { defval: "" },
    );
    expect(freightRows.length).toBe(1);
    expect(freightRows[0]["Transportadora"]).toBe("Braspress");

    // Garante ZERO vazamento de dados do tenant Valem em todo o workbook
    const serializedAll = JSON.stringify(
      wb.SheetNames.map((n) => XLSX.utils.sheet_to_json(wb.Sheets[n])),
    );
    expect(serializedAll).not.toContain("deal-vm-1");
    expect(serializedAll).not.toContain("DADO_SIGILOSO_VALEM");
    expect(serializedAll).not.toContain("CONTEUDO_SECRETO_VALEM");
    expect(serializedAll).not.toContain("segredo_valem.pdf");

    // Respeita toggles de seções desativadas
    const slimXlsx = await generateDealsXlsxBuffer(
      "tecfag",
      {
        includeNotes: false,
        includeActivities: false,
        includeFiles: false,
        includeProductsAndProposals: false,
        includeEmailsAndBriefings: false,
        includeContactsAndConversations: false,
        includeEventsHistory: false,
      },
      "Tarcísio Admin",
      sqlTag,
    );
    expect(slimXlsx.sheetNames).toEqual(["Negociações", "Resumo"]);
  });

  it("createDealsCsvStream gera CSV UTF-8 BOM com separador ';' e campos personalizados decodificados em streaming", async () => {
    let stats: StreamCompletionStats | null = null;
    const stream = createDealsCsvStream("tecfag", {}, sqlTag, null, (s) => {
      stats = s;
    });
    const text = await readStreamAsText(stream);

    expect(text.startsWith("\uFEFF")).toBe(true);
    const lines = text.slice(1).trim().split("\r\n");
    expect(lines.length).toBe(3); // cabeçalho + 2 deals tecfag
    expect(lines[0]).toContain("ID da Negociação;ID RD Station;");
    expect(lines[0]).toContain(
      "Campo Personalizado: Segmento;Campo Personalizado: Máquinas de Interesse",
    );
    expect(text).toContain("Indústria Alimentícia");
    expect(text).toContain("Seladora a Vácuo, Envasadora");
    expect(text).toContain("layout_planta_fabril.pdf");
    expect(text).toContain("Braspress");
    expect(text).not.toContain("deal-vm-1");
    expect(stats?.totalConversations).toBe(2);
    expect(stats?.cancelled).toBe(false);
  });

  it("createDealsJsonStream gera JSON completo estruturado com árvore integral de cada negociação", async () => {
    const stream = createDealsJsonStream("tecfag", {}, sqlTag);
    const text = await readStreamAsText(stream);
    const parsed = JSON.parse(text) as {
      report: string;
      tenantId: string;
      deals: Array<{
        dealId: string;
        customFields: Record<string, string>;
        account: { name: string; customFields: Record<string, string> } | null;
        contacts: Array<{ contactId: string; secondaryPhones: string[] }>;
        conversations: Array<{ conversationId: string }>;
        notes: Array<{ id: string; isPinned: boolean }>;
        activities: Array<{ id: string; assigneeNames: string[] }>;
        files: Array<{ fileName: string; downloadUrl: string }>;
        products: Array<{ sku: string; name: string }>;
        proposals: Array<{ proposalNumber: string }>;
        emails: Array<{ subject: string }>;
        questionnaires: Array<{ formTitle: string }>;
        freightQuotes: Array<{ carrierName: string }>;
        events: Array<{ eventType: string; toStageName: string }>;
      }>;
      summary: {
        totalDealsExported: number;
        totalNotesExported: number;
        totalFilesExported: number;
      };
    };

    expect(parsed.report).toBe("deals_full_export");
    expect(parsed.tenantId).toBe("tecfag");
    expect(parsed.summary.totalDealsExported).toBe(2);
    expect(parsed.summary.totalNotesExported).toBe(1);
    expect(parsed.summary.totalFilesExported).toBe(1);

    const deal1 = parsed.deals.find((d) => d.dealId === "deal-tf-1")!;
    expect(deal1.customFields["Segmento"]).toBe("Indústria Alimentícia");
    expect(deal1.customFields["voltagem_legado"]).toBe("220V Trifásico");
    expect(deal1.account?.name).toBe("Alimentos Bom Sabor Ltda");
    expect(deal1.account?.customFields["Porte"]).toBe("Médio Porte");
    expect(deal1.contacts.length).toBe(2);
    expect(deal1.contacts[0].secondaryPhones).toEqual(["5514987654321"]);
    expect(deal1.conversations[0].conversationId).toBe("conv-tf-1");
    expect(deal1.notes[0].isPinned).toBe(true);
    expect(deal1.activities[0].assigneeNames).toContain("Bruno Técnico");
    expect(deal1.files[0].fileName).toBe("layout_planta_fabril.pdf");
    expect(deal1.products[0].sku).toBe("SV-500-IND");
    expect(deal1.proposals[0].proposalNumber).toBe("PROP-2026-0042");
    expect(deal1.emails[0].subject).toBe("Envio da Proposta SV-500");
    expect(deal1.questionnaires[0].formTitle).toBe("Briefing Técnico Embalagem");
    expect(deal1.freightQuotes[0].carrierName).toBe("Braspress");
    expect(deal1.events[0].toStageName).toBe("Proposta Enviada");

    // Zero vazamento Valem
    expect(parsed.deals.some((d) => d.dealId === "deal-vm-1")).toBe(false);
  });

  it("cruza negociações com lista externa por CNPJ, id_rd, dealId e telefone BR sem DDI/9º dígito", async () => {
    const byCnpj = await previewDealsFullReport(
      "tecfag",
      { identifiers: ["12.345.678/0001-99"] },
      sqlTag,
    );
    expect(byCnpj.totalDeals).toBe(2); // ambas da empresa Bom Sabor

    const byRdId = await previewDealsFullReport(
      "tecfag",
      { identifiers: ["6a5e78fd9ff4d2001d8ac4fb"] },
      sqlTag,
    );
    expect(byRdId.totalDeals).toBe(1);
    expect(byRdId.sampleRows[0].dealId).toBe("deal-tf-1");

    const byDealId = await previewDealsFullReport("tecfag", { identifiers: ["deal-tf-2"] }, sqlTag);
    expect(byDealId.totalDeals).toBe(1);
    expect(byDealId.sampleRows[0].dealId).toBe("deal-tf-2");

    const byPhone = await previewDealsFullReport(
      "tecfag",
      { identifiers: ["(14) 9836-4338"] },
      sqlTag,
    );
    expect(byPhone.totalDeals).toBe(1);
    expect(byPhone.sampleRows[0].dealId).toBe("deal-tf-1");
  });
});
