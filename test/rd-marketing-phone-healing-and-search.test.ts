import { describe, expect, it } from "bun:test";
import { and } from "drizzle-orm";
import {
  buildPhoneQueryPlan,
  buildPhoneSearchTerms,
  healMalformedBrazilPhone,
  normalizeCanonicalPhone,
  phoneRegistrationError,
} from "../src/lib/utils";
import { resolveRdContactPhoneForLead } from "../src/lib/rd-marketing/service";
import { buildDealFilterConditions } from "../src/lib/crm/crm-service";
import { crmDeals } from "../src/db/schema";

describe("Auto-cura de telefones BR malformados (RD Marketing) e fallback resiliente", () => {
  it("auto-cura os 6 padrões reais capturados em rd_marketing_events sem rejeitar leads válidos", () => {
    const realCases: Array<{ raw: string; expected: string; altWithout9?: string }> = [
      // Danielli (01/12): 0 de tronco após +55 (10 dígitos nacionais)
      { raw: "+55 02196645348", expected: "552196645348" },
      // Jeovath Pinheiro (24/11): 0 de tronco após +55 (11 dígitos nacionais)
      { raw: "+55 085989474881", expected: "5585989474881", altWithout9: "558589474881" },
      // Julio (27/11): DDI +55 duplicado
      { raw: "+55 +5519987411384", expected: "5519987411384", altWithout9: "551987411384" },
      // Silvia Torres Torres (04/12): número colado/duplicado 2x
      { raw: "+554399929666543999296665", expected: "5543999296665", altWithout9: "554399296665" },
      // Marcos (28/11): número colado/duplicado 2x com espaço após +55
      { raw: "+55 1798820404017988204040", expected: "5517988204040", altWithout9: "551788204040" },
      // Leonardo Duarte (30/11): 0 de tronco + sufixo 55 indevido no widget RD
      { raw: "+55 08499422077055", expected: "5584994220770", altWithout9: "558494220770" },
      // Zero de tronco sem +55
      { raw: "085989474881", expected: "5585989474881", altWithout9: "558589474881" },
      // Duplicação completa com +55 repetido
      {
        raw: "+5517988204040+5517988204040",
        expected: "5517988204040",
        altWithout9: "551788204040",
      },
    ];

    for (const sample of realCases) {
      expect(healMalformedBrazilPhone(sample.raw)).toBe(sample.expected);
      expect(phoneRegistrationError(sample.raw)).toBeNull();
      expect(normalizeCanonicalPhone(sample.raw)).toBe(sample.expected);

      const searchTerms = buildPhoneSearchTerms(sample.raw);
      expect(searchTerms).toContain(sample.expected);
      if (sample.altWithout9) {
        expect(searchTerms).toContain(sample.altWithout9);
      }

      const plan = buildPhoneQueryPlan(sample.raw);
      expect(plan.exactTerms).toContain(sample.expected);
      if (sample.altWithout9) {
        expect(plan.exactTerms).toContain(sample.altWithout9);
      }
    }
  });

  it("preserva DDD 55, números internacionais e continua rejeitando telefones genuinamente inválidos", () => {
    // DDD 55 nunca pode ser tratado como DDI duplicado
    expect(healMalformedBrazilPhone("5555998364338")).toBeNull();
    expect(normalizeCanonicalPhone("5555998364338")).toBe("5555998364338");
    expect(normalizeCanonicalPhone("55998364338")).toBe("5555998364338");
    expect(phoneRegistrationError("5555998364338")).toBeNull();

    // Internacionais preservados
    expect(healMalformedBrazilPhone("+1 (305) 555-1234")).toBeNull();
    expect(normalizeCanonicalPhone("+1 (305) 555-1234")).toBe("13055551234");
    expect(healMalformedBrazilPhone("+595 981 123 456")).toBeNull();
    expect(normalizeCanonicalPhone("+595 981 123 456")).toBe("595981123456");

    // Inválidos reais continuam rejeitados
    for (const invalid of [
      "+55 (55) 55555-5555",
      "+55 (20) 99836-4338",
      "123",
      "+55 11 9876",
      "55119876",
    ]) {
      expect(healMalformedBrazilPhone(invalid)).toBeNull();
      expect(phoneRegistrationError(invalid)).not.toBeNull();
    }
  });

  it("resolveRdContactPhoneForLead cura telefones recuperáveis e faz fallback seguro quando há e-mail válido", () => {
    // Telefone auto-curado (sem warning)
    expect(resolveRdContactPhoneForLead("+55 02196645348", true)).toEqual({
      phone: "552196645348",
      warningNote: null,
    });
    expect(resolveRdContactPhoneForLead("+554399929666543999296665", false)).toEqual({
      phone: "5543999296665",
      warningNote: null,
    });

    // Telefone irreparável COM e-mail válido -> não derruba o lead, limpa telefone e gera nota de alerta
    const fallback = resolveRdContactPhoneForLead("+55 11 9876", true);
    expect(fallback.phone).toBe("");
    expect(fallback.warningNote).toContain("+55 11 9876");
    expect(fallback.warningNote).toContain("e-mail");

    // Telefone irreparável SEM e-mail -> mantém erro de validação (evita contato fantasma sem identificação)
    expect(() => resolveRdContactPhoneForLead("+55 11 9876", false)).toThrow("DDD");
  });

  it("buildDealFilterConditions encontra negociações vinculadas por e-mail secundário em PGlite com isolamento por tenant", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");

    const pg = new PGlite();
    await pg.exec(`
      CREATE TABLE contacts (
        id text PRIMARY KEY,
        tenant_id text NOT NULL,
        name text NOT NULL,
        phone text,
        email text,
        custom_fields jsonb DEFAULT '{}'::jsonb
      );
      CREATE TABLE contact_phones (
        id text PRIMARY KEY,
        tenant_id text NOT NULL,
        contact_id text NOT NULL,
        phone text NOT NULL,
        phone_identity text NOT NULL,
        label text
      );
      CREATE TABLE crm_accounts (
        id text PRIMARY KEY,
        tenant_id text NOT NULL,
        name text NOT NULL,
        trade_name text,
        email text,
        phone text,
        document text
      );
      CREATE TABLE crm_deals (
        id text PRIMARY KEY,
        tenant_id text NOT NULL,
        title text NOT NULL,
        protocol_number text,
        account_id text,
        pipeline_id text NOT NULL,
        stage_id text NOT NULL,
        status text NOT NULL DEFAULT 'open',
        created_at timestamp NOT NULL DEFAULT now(),
        updated_at timestamp NOT NULL DEFAULT now(),
        last_activity_at timestamp
      );
      CREATE TABLE crm_deal_contacts (
        id text PRIMARY KEY,
        tenant_id text NOT NULL,
        deal_id text NOT NULL,
        contact_id text NOT NULL
      );

      INSERT INTO contacts (id, tenant_id, name, phone, email, custom_fields) VALUES
        ('cont-biano', 'tecfag', 'BIANO COLORS', '556792646969', 'bianotintas@gmail.com', '{"secondaryEmails":["fuchscolchoesppp@gmail.com"]}'::jsonb),
        ('cont-valem', 'valem', 'Outro Tenant', '556792646969', 'other@valem.com', '{"secondaryEmails":["fuchscolchoesppp@gmail.com"]}'::jsonb);

      INSERT INTO crm_deals (id, tenant_id, title, pipeline_id, stage_id, status) VALUES
        ('deal-biano', 'tecfag', 'biano tintas', 'pipe-cwr', 'stg-contatar', 'open'),
        ('deal-valem', 'valem', 'Deal Outro Tenant', 'pipe-valem', 'stg-v1', 'open');

      INSERT INTO crm_deal_contacts (id, tenant_id, deal_id, contact_id) VALUES
        ('dc-1', 'tecfag', 'deal-biano', 'cont-biano'),
        ('dc-2', 'valem', 'deal-valem', 'cont-valem');
    `);

    const memDb = drizzle(pg);
    try {
      const bySecondary = await memDb
        .select({ id: crmDeals.id })
        .from(crmDeals)
        .where(
          and(...buildDealFilterConditions("tecfag", { search: "fuchscolchoesppp@gmail.com" })),
        );
      expect(bySecondary.map((r) => r.id)).toEqual(["deal-biano"]);

      const byPrimary = await memDb
        .select({ id: crmDeals.id })
        .from(crmDeals)
        .where(and(...buildDealFilterConditions("tecfag", { search: "bianotintas@gmail.com" })));
      expect(byPrimary.map((r) => r.id)).toEqual(["deal-biano"]);

      const byPhoneWith9 = await memDb
        .select({ id: crmDeals.id })
        .from(crmDeals)
        .where(and(...buildDealFilterConditions("tecfag", { search: "+55 (67) 99264-6969" })));
      expect(byPhoneWith9.map((r) => r.id)).toEqual(["deal-biano"]);
    } finally {
      await pg.close();
    }
  });
});
