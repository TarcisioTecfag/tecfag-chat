import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import * as XLSX from "xlsx";
import {
  buildConversationReportFilename,
  canAccessCrmReports,
  CONVERSATION_REPORT_TABULAR_HEADERS,
  createConversationsCsvStream,
  createConversationsJsonStream,
  escapeCsvCell,
  formatUtcIsoToBrtParts,
  generateConversationsXlsxBuffer,
  getCrmReportOptions,
  mapMessageSenderRole,
  parseIdentifierFilterList,
  previewConversationsFullHistoryReport,
  type ReportSqlClient,
  requireCrmReportsAccess,
  resolveConversationChannelLabel,
  sanitizeXlsxCell,
  type StreamCompletionStats,
} from "../src/lib/crm/reports-service";
import type { AuthSessionContext } from "../src/lib/auth-session";

// Adaptador minimalista de tagged-template compatível com postgres.js sobre PGlite real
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

    // Permite uso tanto como subfragmento dentro de outro sql`...` quanto await direto
    const proxy = Object.assign(fragment, {
      then<TResult1 = unknown[], TResult2 = never>(
        onFulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return execute().then(onFulfilled, onRejected);
      },
    });
    return proxy;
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

describe("CRM Reports — Helpers Puros, Segurança RBAC e Design System", () => {
  it("classifica corretamente remetentes (Lead, Vendedor, Persona dinâmica do tenant e Sistema)", () => {
    expect(mapMessageSenderRole("client", "tecfag")).toEqual({ code: "lead", label: "Lead" });
    expect(mapMessageSenderRole("agent", "tecfag")).toEqual({
      code: "vendedor",
      label: "Vendedor",
    });
    expect(mapMessageSenderRole("bot", "tecfag")).toEqual({ code: "ia", label: "Fagner" });
    expect(mapMessageSenderRole("bot", "valem")).toEqual({ code: "ia", label: "Valentina" });
    expect(mapMessageSenderRole("system", "tecfag")).toEqual({ code: "sistema", label: "Sistema" });
  });

  it("formata timestamps UTC para horário oficial de Brasília (BRT -03:00)", () => {
    const res = formatUtcIsoToBrtParts("2026-12-07T11:34:36.000Z");
    expect(res.date).toBe("07/12/2026");
    expect(res.time).toBe("08:34:36");
    expect(res.full).toBe("07/12/2026 08:34:36");
    expect(res.iso).toBe("2026-12-07T11:34:36.000Z");
  });

  it("escapa CSV PT-BR com preservacao de acentos, ponto-e-virgula, aspas e múltiplas linhas", () => {
    expect(escapeCsvCell("Olá, tudo bem?")).toBe('"Olá, tudo bem?"');
    expect(escapeCsvCell("Item A; Item B")).toBe('"Item A; Item B"');
    expect(escapeCsvCell('Ele disse "ok"')).toBe('"Ele disse ""ok"""');
    expect(escapeCsvCell("Linha 1\r\nLinha 2")).toBe('"Linha 1\nLinha 2"');
    expect(escapeCsvCell("Simples")).toBe("Simples");
  });

  it("higieniza células Excel removendo caracteres de controle XML e respeitando teto de 32.767 chars", () => {
    expect(sanitizeXlsxCell("abc\u0000def\u0007")).toBe("abcdef");
    const huge = "A".repeat(40_000);
    const safe = sanitizeXlsxCell(huge);
    expect(safe.length).toBeLessThanOrEqual(32_767);
    expect(safe.endsWith("[truncado limite Excel]")).toBe(true);
  });

  it("interpreta lista mista de identificadores (telefones BR com/sem 9º dígito, convId, contactId, dealId, id_rd, email)", () => {
    const parsed = parseIdentifierFilterList([
      "(14) 99836-4338",
      "conv-rdc-551897622258",
      "cont-123",
      "deal-456",
      "6a5e78fd9ff4d2001d8ac4fb",
      "Lead@Empresa.com.br",
    ]);
    expect(parsed.hasInput).toBe(true);
    expect(parsed.hasAnyValidMatcher).toBe(true);
    expect(parsed.conversationIds).toEqual(["conv-rdc-551897622258"]);
    expect(parsed.contactIds).toEqual(["cont-123"]);
    expect(parsed.dealIds).toEqual(["deal-456"]);
    expect(parsed.rdDealIds).toEqual(["6a5e78fd9ff4d2001d8ac4fb"]);
    expect(parsed.emails).toEqual(["lead@empresa.com.br"]);
    expect(parsed.phoneTerms).toContain("5514998364338");
    expect(parsed.phoneTerms).toContain("551498364338");
    expect(parsed.phoneTerms).toContain("14998364338");
  });

  it("resolve rótulos de canal e nome de arquivo por tenant", () => {
    expect(resolveConversationChannelLabel("conv-lc-123", "livechat", null)).toBe(
      "Site (Live Chat)",
    );
    expect(resolveConversationChannelLabel("conv-1", "whatsapp", "conn-1")).toBe(
      "WhatsApp (Conexão Individual)",
    );
    expect(resolveConversationChannelLabel("conv-1", "whatsapp", null)).toBe("WhatsApp Oficial");
    expect(
      buildConversationReportFilename("tecfag", "xlsx", new Date("2026-12-07T11:30:00.000Z")),
    ).toBe("relatorio_conversas_tecfag_2026-12-07_0830.xlsx");
  });

  it("aplica controle de acesso estrito (admin ou canExportDeals + canViewAllChats)", () => {
    const makeSession = (
      role: string,
      canExportDeals: boolean,
      canViewAllChats: boolean,
    ): Pick<AuthSessionContext, "operator" | "permissions"> => ({
      operator: { role } as AuthSessionContext["operator"],
      permissions: { crm: { canExportDeals }, chat: { canViewAllChats } },
    });

    expect(canAccessCrmReports(makeSession("admin", false, false))).toBe(true);
    expect(canAccessCrmReports(makeSession("agent", true, true))).toBe(true);
    expect(canAccessCrmReports(makeSession("agent", true, false))).toBe(false);

    const denied = requireCrmReportsAccess(makeSession("agent", false, false));
    expect(denied?.status).toBe(403);
  });

  it("CrmReportsModal respeita Design System (sem <select>, sem <input type=date>, sem title= nativo e sem persona hardcoded)", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "src/components/crm/CrmReportsModal.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/<select[\s>]/);
    expect(source).not.toMatch(/<option[\s>]/);
    expect(source).not.toMatch(/type=["'](date|time|datetime-local)["']/i);
    expect(source).not.toMatch(/\btitle=["']/);
    expect(source).not.toMatch(/\bValentina\b/);
    expect(source).not.toMatch(/\bFagner\b/);
  });
});

describe("CRM Reports — Integração Real PostgreSQL (PGlite): >200 msgs, Isolamento Multi-Tenant, Filtros CRM/Lista e Formatos XLSX/CSV/JSON", () => {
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
        name TEXT NOT NULL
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
        document TEXT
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
        main_channel TEXT NOT NULL DEFAULT 'whatsapp',
        is_test BOOLEAN NOT NULL DEFAULT FALSE
      );
      CREATE TABLE contact_phones (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        contact_id TEXT NOT NULL,
        phone TEXT NOT NULL,
        phone_identity TEXT NOT NULL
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
        is_internal_note BOOLEAN NOT NULL DEFAULT FALSE,
        media_interpretation TEXT,
        provider TEXT DEFAULT 'meta',
        direction TEXT DEFAULT 'inbound',
        status TEXT NOT NULL DEFAULT 'accepted',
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
      CREATE TABLE crm_deals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        title TEXT NOT NULL,
        pipeline_id TEXT NOT NULL,
        stage_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        campaign TEXT,
        source TEXT,
        rd_deal_id TEXT,
        is_test BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE crm_conversation_deals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE
      );
      CREATE TABLE crm_deal_contacts (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        deal_id TEXT NOT NULL,
        contact_id TEXT NOT NULL
      );
    `);

    // Seed Tenant Tecfag
    await pg.exec(`
      INSERT INTO operators (id, tenant_id, name) VALUES
        ('op-tf-1', 'tecfag', 'Melissa Gomes'),
        ('op-vl-1', 'valem', 'Denys Valem');

      INSERT INTO sectors (id, tenant_id, name) VALUES
        ('sec-tf-1', 'tecfag', 'Máquinas'),
        ('sec-vl-1', 'valem', 'Comercial');

      INSERT INTO crm_accounts (id, tenant_id, name, trade_name, document) VALUES
        ('acc-tf-1', 'tecfag', 'SIX20 DO BRASIL LTDA', 'SIX20', '12345678000199'),
        ('acc-vl-1', 'valem', 'VALEM CLIENTE SECRET LTDA', 'VALEM SECRET', '99888777000166');

      INSERT INTO contacts (id, tenant_id, account_id, name, phone, email, main_channel, is_test) VALUES
        ('cont-tf-1', 'tecfag', 'acc-tf-1', 'Carlos Resgate', '5514998364338', 'carlos@six20.com.br', 'whatsapp', FALSE),
        ('cont-tf-2', 'tecfag', NULL, 'Ana Sem Resgate', '5511988887777', 'ana@outro.com.br', 'whatsapp', FALSE),
        ('cont-tf-empty', 'tecfag', NULL, 'Lead Sem Mensagem', '5511977776666', NULL, 'whatsapp', FALSE),
        ('cont-vl-1', 'valem', 'acc-vl-1', 'Cliente Sigiloso Valem', '5511999990000', 'sigilo@valem.com', 'whatsapp', FALSE);

      INSERT INTO conversations (id, tenant_id, contact_id, contact_phone, operator_id, sector_id, queue_state, created_at, last_message_time) VALUES
        ('conv-tf-resgate', 'tecfag', 'cont-tf-1', '5514998364338', 'op-tf-1', 'sec-tf-1', 'finalizados', '2026-07-20 12:00:00', '2026-12-07 11:30:00'),
        ('conv-tf-outro', 'tecfag', 'cont-tf-2', '5511988887777', NULL, NULL, 'automacao', '2026-12-01 10:00:00', '2026-12-06 15:00:00'),
        ('conv-tf-empty', 'tecfag', 'cont-tf-empty', '5511977776666', NULL, NULL, 'fila', '2026-12-05 10:00:00', '2026-12-05 10:00:00'),
        ('conv-vl-1', 'valem', 'cont-vl-1', '5511999990000', 'op-vl-1', 'sec-vl-1', 'meus', '2026-12-01 10:00:00', '2026-12-07 10:00:00');

      INSERT INTO crm_pipelines (id, tenant_id, name, order_index) VALUES
        ('pipe-tf-maq', 'tecfag', 'FUNIL MÁQUINAS', 0),
        ('pipe-vl-1', 'valem', 'FUNIL VALEM', 0);

      INSERT INTO crm_stages (id, tenant_id, pipeline_id, name, order_index) VALUES
        ('stg-tf-req', 'tecfag', 'pipe-tf-maq', 'REQUALIFICAÇÃO', 0),
        ('stg-tf-qual', 'tecfag', 'pipe-tf-maq', 'QUALIFICADO', 1),
        ('stg-vl-1', 'valem', 'pipe-vl-1', 'REQUALIFICAÇÃO', 0);

      INSERT INTO crm_deals (id, tenant_id, title, pipeline_id, stage_id, status, campaign, source, rd_deal_id) VALUES
        ('deal-tf-resgate', 'tecfag', 'RESGATE | SIX20 DO BRASIL', 'pipe-tf-maq', 'stg-tf-req', 'open', 'RESGATE6', 'Estratégia V1', '6a5e78fd9ff4d2001d8ac4fb'),
        ('deal-tf-qual', 'tecfag', 'Ana Máquina Nova', 'pipe-tf-maq', 'stg-tf-qual', 'open', 'Google Ads', 'Busca Paga', NULL),
        ('deal-vl-1', 'valem', 'RESGATE | VALEM SECRETO', 'pipe-vl-1', 'stg-vl-1', 'open', 'RESGATE6', 'Estratégia V1', 'aaaaaaaaaaaaaaaaaaaaaaaa');

      INSERT INTO crm_conversation_deals (id, tenant_id, conversation_id, deal_id, is_active) VALUES
        ('cd-1', 'tecfag', 'conv-tf-resgate', 'deal-tf-resgate', TRUE),
        ('cd-vl-1', 'valem', 'conv-vl-1', 'deal-vl-1', TRUE);

      INSERT INTO crm_deal_contacts (id, tenant_id, deal_id, contact_id) VALUES
        ('dc-2', 'tecfag', 'deal-tf-qual', 'cont-tf-2');
    `);

    // Insere 260 mensagens em conv-tf-resgate (provando superação do limite antigo de 200!)
    const baseMs = Date.parse("2026-11-01T10:00:00.000Z");
    const valuesSql: string[] = [];
    for (let i = 1; i <= 260; i++) {
      const ts = new Date(baseMs + i * 60_000).toISOString().replace("Z", "");
      const mod = i % 4;
      const senderType = mod === 1 ? "client" : mod === 2 ? "bot" : mod === 3 ? "agent" : "system";
      const senderName =
        senderType === "client"
          ? "Carlos Resgate"
          : senderType === "bot"
            ? "Fagner (SDR)"
            : senderType === "agent"
              ? "Melissa Gomes"
              : "Sistema";
      const isInternalNote = senderType === "system" && i % 8 === 0;
      const direction = senderType === "client" ? "inbound" : "outbound";
      const content =
        i === 1
          ? 'Primeira mensagem histórica; com "aspas" e acentuação!'
          : `Mensagem número ${i} da conversa longa`;
      valuesSql.push(
        `('msg-resg-${String(i).padStart(4, "0")}', 'tecfag', 'conv-tf-resgate', '${senderType}', '${senderName}', '${content.replace(/'/g, "''")}', ${isInternalNote ? "TRUE" : "FALSE"}, NULL, 'meta', '${direction}', 'delivered', '${ts}')`,
      );
    }
    await pg.exec(`
      INSERT INTO messages (id, tenant_id, conversation_id, sender_type, sender_name, content, is_internal_note, media_interpretation, provider, direction, status, sent_at)
      VALUES ${valuesSql.join(",\n")}
    `);

    // Insere mensagens na outra conversa Tecfag e na conversa sigilosa da Valem
    await pg.exec(`
      INSERT INTO messages (id, tenant_id, conversation_id, sender_type, sender_name, content, is_internal_note, provider, direction, status, sent_at) VALUES
        ('msg-ana-1', 'tecfag', 'conv-tf-outro', 'client', 'Ana Sem Resgate', 'Quero cotar envasadora', FALSE, 'meta', 'inbound', 'accepted', '2026-12-06 14:00:00'),
        ('msg-vl-1', 'valem', 'conv-vl-1', 'bot', 'Valentina', 'DADO SIGILOSO DA VALEM', FALSE, 'baileys', 'outbound', 'delivered', '2026-12-07 10:00:00');
    `);
  });

  afterAll(async () => {
    await pg.close();
  });

  it("carrega opções de filtro estritamente isoladas por tenant", async () => {
    const tfOpts = await getCrmReportOptions("tecfag", sqlTag);
    expect(tfOpts.aiPersonaName).toBe("Fagner");
    expect(tfOpts.pipelines.map((p) => p.name)).toEqual(["FUNIL MÁQUINAS"]);
    expect(tfOpts.campaigns).toContain("RESGATE6");
    expect(tfOpts.totals.totalConversations).toBe(3);
    expect(tfOpts.totals.totalMessages).toBe(261);

    const vlOpts = await getCrmReportOptions("valem", sqlTag);
    expect(vlOpts.aiPersonaName).toBe("Valentina");
    expect(vlOpts.pipelines.map((p) => p.name)).toEqual(["FUNIL VALEM"]);
    expect(vlOpts.totals.totalConversations).toBe(1);
    expect(vlOpts.totals.totalMessages).toBe(1);
  });

  it("exporta TODAS as 260 mensagens (sem limite de 200) em CSV streaming com BOM UTF-8, BRT e isolamento multi-tenant", async () => {
    const preview = await previewConversationsFullHistoryReport(
      "tecfag",
      {
        stageName: "REQUALIFICAÇÃO",
        campaign: "RESGATE",
      },
      sqlTag,
    );

    expect(preview.totalConversations).toBe(1);
    expect(preview.totalMessages).toBe(260);
    expect(preview.senderBreakdown.lead).toBe(65);
    expect(preview.senderBreakdown.ai).toBe(65);
    expect(preview.senderBreakdown.vendedor).toBe(65);
    expect(preview.senderBreakdown.sistema).toBe(65);

    let completionStats: StreamCompletionStats | null = null;
    const stream = createConversationsCsvStream(
      "tecfag",
      { stageName: "REQUALIFICAÇÃO", campaign: "RESGATE" },
      sqlTag,
      (stats) => {
        completionStats = stats;
      },
    );
    const csvText = await readStreamAsText(stream);

    // UTF-8 BOM presente para abertura nativa no Excel
    expect(csvText.startsWith("\uFEFF")).toBe(true);
    expect(csvText).not.toContain("DADO SIGILOSO DA VALEM");
    expect(csvText).not.toContain("Ana Sem Resgate");

    const lines = csvText.slice(1).trimEnd().split("\r\n");
    expect(lines.length).toBe(261); // 1 cabeçalho + 260 mensagens
    expect(lines[0]).toBe(CONVERSATION_REPORT_TABULAR_HEADERS.join(";"));
    // Primeira mensagem (mais antiga) vem primeiro na ordem cronológica!
    expect(lines[1]).toContain("msg-resg-0001");
    expect(lines[1]).toContain("Carlos Resgate");
    expect(lines[1]).toContain("5514998364338");
    expect(lines[1]).toContain(";Lead;");
    expect(lines[1]).toContain('"Primeira mensagem histórica; com ""aspas"" e acentuação!"');
    // Mensagem 260 (além do antigo teto de 200!) está presente
    expect(lines[260]).toContain("msg-resg-0260");
    expect(lines[260]).toContain(";Sistema;");
    // Mensagem 2 (bot) rotulada dinamicamente como "Fagner" no tenant tecfag
    expect(lines[2]).toContain(";Fagner;");

    expect(completionStats).toEqual({
      totalConversations: 1,
      totalMessages: 260,
      cancelled: false,
    });
  });

  it("exporta JSON estruturado por conversa em streaming com todas as 260 mensagens cronológicas e persona correta por tenant", async () => {
    const tfStream = createConversationsJsonStream("tecfag", { dealQuery: "RESGATE" }, sqlTag);
    const tfJson = JSON.parse(await readStreamAsText(tfStream));
    expect(tfJson.tenantId).toBe("tecfag");
    expect(tfJson.aiPersonaName).toBe("Fagner");
    expect(tfJson.summary.totalConversationsExported).toBe(1);
    expect(tfJson.summary.totalMessagesExported).toBe(260);
    expect(tfJson.conversations).toHaveLength(1);
    expect(tfJson.conversations[0].conversationId).toBe("conv-tf-resgate");
    expect(tfJson.conversations[0].leadPhone).toBe("5514998364338");
    expect(tfJson.conversations[0].totalMessages).toBe(260);
    expect(tfJson.conversations[0].messages[0].messageId).toBe("msg-resg-0001");
    expect(tfJson.conversations[0].messages[1].senderRoleLabel).toBe("Fagner");
    expect(tfJson.conversations[0].messages[259].messageId).toBe("msg-resg-0260");

    // Confirma tenant valem completamente isolado e usando Valentina
    const vlStream = createConversationsJsonStream("valem", {}, sqlTag);
    const vlJson = JSON.parse(await readStreamAsText(vlStream));
    expect(vlJson.tenantId).toBe("valem");
    expect(vlJson.aiPersonaName).toBe("Valentina");
    expect(vlJson.summary.totalConversationsExported).toBe(1);
    expect(vlJson.conversations[0].messages[0].senderRoleLabel).toBe("Valentina");
    expect(vlJson.conversations[0].messages[0].text).toBe("DADO SIGILOSO DA VALEM");
  });

  it("gera planilha Excel (.xlsx) válida com abas Mensagens + Resumo e todas as 260 mensagens", async () => {
    const result = await generateConversationsXlsxBuffer(
      "tecfag",
      { campaign: "RESGATE6" },
      "Tarcísio",
      sqlTag,
    );

    expect(result.totalConversations).toBe(1);
    expect(result.totalMessages).toBe(260);
    expect(result.totalRows).toBe(260);

    const wb = XLSX.read(result.buffer, { type: "buffer" });
    expect(wb.SheetNames).toEqual(["Mensagens", "Resumo"]);

    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets["Mensagens"], { header: 1 });
    expect(rows.length).toBe(261); // cabeçalho + 260 mensagens
    expect(rows[0][0]).toBe("ID da Conversa");
    expect(rows[1][0]).toBe("conv-tf-resgate");
    expect(rows[1][14]).toBe("msg-resg-0001");
    expect(rows[260][14]).toBe("msg-resg-0260");
  });

  it("cruza corretamente lista externa por telefone sem DDI/sem 9º dígito, id_rd e protege contra lista sem correspondência", async () => {
    // Telefone sem DDI e sem o 9º dígito deve encontrar 5514998364338!
    const byPhone = await previewConversationsFullHistoryReport(
      "tecfag",
      { identifiers: ["(14) 9836-4338"] },
      sqlTag,
    );
    expect(byPhone.totalConversations).toBe(1);
    expect(byPhone.totalMessages).toBe(260);

    // Cruzamento por ID do RD Station CRM (24 chars hex)
    const byRdId = await previewConversationsFullHistoryReport(
      "tecfag",
      { identifiers: ["6a5e78fd9ff4d2001d8ac4fb"] },
      sqlTag,
    );
    expect(byRdId.totalConversations).toBe(1);

    // Lista contendo apenas lixo/texto inválido não deve vazar a base inteira
    const invalidList = await previewConversationsFullHistoryReport(
      "tecfag",
      { identifiers: ["abc", "###"] },
      sqlTag,
    );
    expect(invalidList.totalConversations).toBe(0);
    expect(invalidList.totalMessages).toBe(0);
  });

  it("respeita filtro includeEmptyConversations e exclusão de notas internas", async () => {
    const withoutEmpty = await previewConversationsFullHistoryReport(
      "tecfag",
      { includeInternalNotes: false, includeEmptyConversations: false },
      sqlTag,
    );
    expect(withoutEmpty.totalConversations).toBe(3);
    expect(withoutEmpty.conversationsWithMessages).toBe(2);
    // 260 - 32 notas internas (i % 8 === 0 em 1..260 -> 32) + 1 mensagem da Ana = 229
    expect(withoutEmpty.totalMessages).toBe(229);
    expect(withoutEmpty.totalExportRows).toBe(229);

    const withEmpty = await previewConversationsFullHistoryReport(
      "tecfag",
      { includeInternalNotes: false, includeEmptyConversations: true },
      sqlTag,
    );
    expect(withEmpty.totalExportRows).toBe(230); // 229 msgs + 1 conversa vazia
  });
});
