import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  CommercialSalesPeriodError,
  computeSaleCycleDays,
  extractAccountLocation,
  formatDayDateBr,
  formatDayHeaderPt,
  formatDocumentBr,
  formatMonthLabelPt,
  formatShortMonthLabelPt,
  getNextMonthKey,
  getPreviousMonthKey,
  groupSalesByDateHierarchy,
  parseCommercialSalesPeriod,
  sortCommercialSalesChronologically,
  stepMonthKey,
  type CommercialSaleItem,
} from "../src/lib/commercial/sales-types";

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

function makeSale(overrides: Partial<CommercialSaleItem> & { id: string }): CommercialSaleItem {
  return {
    id: overrides.id,
    title: overrides.title ?? `Card ${overrides.id}`,
    value: overrides.value ?? 10_000,
    status: overrides.status ?? "won",
    pipelineId: overrides.pipelineId ?? "pipe-1",
    pipelineName: overrides.pipelineName ?? "Funil Máquinas",
    stageId: overrides.stageId ?? "stage-win",
    stageName: overrides.stageName ?? "Fechamento",
    source: overrides.source ?? "Site",
    campaign: overrides.campaign ?? null,
    entryChannel: overrides.entryChannel ?? "whatsapp",
    rating: overrides.rating ?? 5,
    rdDealId: overrides.rdDealId ?? null,
    createdAt: overrides.createdAt ?? "2026-12-01T12:00:00.000Z",
    closedAt: overrides.closedAt ?? "2026-12-11T17:00:00.000Z",
    closedDay: overrides.closedDay ?? "2026-12-11",
    closedMonth: overrides.closedMonth ?? "2026-12",
    closedTime: overrides.closedTime ?? "14:00",
    hasExplicitClosedAt: overrides.hasExplicitClosedAt ?? true,
    cycleDays: overrides.cycleDays ?? 10,
    accountId: overrides.accountId ?? "acc-1",
    accountName: overrides.accountName ?? "Indústria Alpha",
    accountLegalName: overrides.accountLegalName ?? null,
    accountDocument: overrides.accountDocument ?? "12345678000190",
    accountDocumentType: overrides.accountDocumentType ?? "cnpj",
    accountType: overrides.accountType ?? "company",
    accountPhone: overrides.accountPhone ?? "14999990000",
    accountEmail: overrides.accountEmail ?? "compras@alpha.com.br",
    accountCity: overrides.accountCity ?? "Bauru",
    accountState: overrides.accountState ?? "SP",
    contactId: overrides.contactId ?? "c-1",
    contactName: overrides.contactName ?? "João Silva",
    contactPhone: overrides.contactPhone ?? "5514999990000",
    contactEmail: overrides.contactEmail ?? "joao@alpha.com.br",
    contactRole: overrides.contactRole ?? "buyer",
    additionalContactsCount: overrides.additionalContactsCount ?? 0,
    conversationId: overrides.conversationId ?? "conv-1",
    products: overrides.products ?? [],
  };
}

describe("Portal do Consultor — Ver vendas (períodos, hierarquia temporal e formatação)", () => {
  test("parseCommercialSalesPeriod aceita vazio (mês atual), YYYY-MM, 'all' e rejeita valores inválidos", () => {
    expect(parseCommercialSalesPeriod(null, "2026-12")).toEqual({
      mode: "month",
      month: "2026-12",
    });
    expect(parseCommercialSalesPeriod("", "2026-12")).toEqual({
      mode: "month",
      month: "2026-12",
    });
    expect(parseCommercialSalesPeriod("2026-11", "2026-12")).toEqual({
      mode: "month",
      month: "2026-11",
    });
    expect(parseCommercialSalesPeriod("ALL", "2026-12")).toEqual({
      mode: "all",
      month: "all",
    });

    expect(() => parseCommercialSalesPeriod("2026-13", "2026-12")).toThrow(
      CommercialSalesPeriodError,
    );
    expect(() => parseCommercialSalesPeriod("2026-00", "2026-12")).toThrow(
      CommercialSalesPeriodError,
    );
    expect(() => parseCommercialSalesPeriod("invalid", "2026-12")).toThrow(
      CommercialSalesPeriodError,
    );
  });

  test("navegação entre meses anteriores e viradas de ano funciona corretamente", () => {
    expect(getPreviousMonthKey("2026-12")).toBe("2026-11");
    expect(getPreviousMonthKey("2026-01")).toBe("2025-12");
    expect(getNextMonthKey("2026-12")).toBe("2027-01");
    expect(stepMonthKey("2026-12", -6)).toBe("2026-06");
    expect(stepMonthKey("2026-02", -14)).toBe("2024-12");
  });

  test("sortCommercialSalesChronologically ordena corretamente em desc (mais recentes) e asc (mais antigas)", () => {
    const unsorted = [
      makeSale({
        id: "s2",
        closedDay: "2026-12-05",
        closedTime: "16:30",
        closedAt: "2026-12-05T19:30:00.000Z",
      }),
      makeSale({
        id: "s4",
        closedDay: "2026-12-11",
        closedTime: "09:15",
        closedAt: "2026-12-11T12:15:00.000Z",
      }),
      makeSale({
        id: "s1",
        closedDay: "2026-11-28",
        closedMonth: "2026-11",
        closedTime: "18:00",
        closedAt: "2026-11-28T21:00:00.000Z",
      }),
      makeSale({
        id: "s5",
        closedDay: "2026-12-11",
        closedTime: "15:45",
        closedAt: "2026-12-11T18:45:00.000Z",
      }),
      makeSale({
        id: "s3",
        closedDay: "2026-12-05",
        closedTime: "10:00",
        closedAt: "2026-12-05T13:00:00.000Z",
      }),
    ];

    expect(sortCommercialSalesChronologically(unsorted, "desc").map((s) => s.id)).toEqual([
      "s5",
      "s4",
      "s2",
      "s3",
      "s1",
    ]);

    expect(sortCommercialSalesChronologically(unsorted, "asc").map((s) => s.id)).toEqual([
      "s1",
      "s3",
      "s2",
      "s4",
      "s5",
    ]);
  });

  test("groupSalesByDateHierarchy agrupa por mês -> dia -> hora com subtotais exatos", () => {
    const sales = [
      makeSale({
        id: "a",
        value: 15_000,
        closedMonth: "2026-12",
        closedDay: "2026-12-11",
        closedTime: "10:00",
        closedAt: "2026-12-11T13:00:00.000Z",
      }),
      makeSale({
        id: "b",
        value: 25_000,
        closedMonth: "2026-12",
        closedDay: "2026-12-11",
        closedTime: "16:20",
        closedAt: "2026-12-11T19:20:00.000Z",
      }),
      makeSale({
        id: "c",
        value: 8_500,
        closedMonth: "2026-12",
        closedDay: "2026-12-03",
        closedTime: "11:10",
        closedAt: "2026-12-03T14:10:00.000Z",
      }),
      makeSale({
        id: "d",
        value: 40_000,
        closedMonth: "2026-11",
        closedDay: "2026-11-29",
        closedTime: "14:00",
        closedAt: "2026-11-29T17:00:00.000Z",
      }),
    ];

    const groups = groupSalesByDateHierarchy(sales, "desc");
    expect(groups).toHaveLength(2);

    expect(groups[0].month).toBe("2026-12");
    expect(groups[0].label).toBe("Dezembro de 2026");
    expect(groups[0].count).toBe(3);
    expect(groups[0].totalValue).toBe(48_500);
    expect(groups[0].days).toHaveLength(2);
    expect(groups[0].days[0].day).toBe("2026-12-11");
    expect(groups[0].days[0].totalValue).toBe(40_000);
    expect(groups[0].days[0].sales.map((s) => s.id)).toEqual(["b", "a"]);
    expect(groups[0].days[1].day).toBe("2026-12-03");

    expect(groups[1].month).toBe("2026-11");
    expect(groups[1].label).toBe("Novembro de 2026");
    expect(groups[1].count).toBe(1);
    expect(groups[1].totalValue).toBe(40_000);
  });

  test("formatadores PT-BR (CNPJ/CPF, mês, dia, endereço e ciclo) funcionam sem falhas", () => {
    expect(formatDocumentBr("12345678000190")).toBe("12.345.678/0001-90");
    expect(formatDocumentBr("12345678901")).toBe("123.456.789-01");
    expect(formatDocumentBr(null)).toBeNull();
    expect(formatMonthLabelPt("2026-12")).toBe("Dezembro de 2026");
    expect(formatMonthLabelPt("all")).toBe("Todos os meses");
    expect(formatShortMonthLabelPt("2026-11")).toBe("Nov/26");
    expect(formatDayDateBr("2026-12-11")).toBe("11/12/2026");
    expect(formatDayHeaderPt("2026-12-11").weekday).toBe("Sexta-feira");
    expect(extractAccountLocation({ cidade: "Bauru", uf: "SP" })).toEqual({
      city: "Bauru",
      state: "SP",
    });
    expect(
      computeSaleCycleDays(
        new Date("2026-12-01T10:00:00.000Z"),
        new Date("2026-12-11T10:00:00.000Z"),
      ),
    ).toBe(10);
  });
});

describe("Segurança Multi-Tenant & Design System — Ver vendas", () => {
  test("GET /api/commercial/sales impõe requireSession, session.tenantId, RBAC e controle admin", () => {
    const routeSrc = readSource("src/routes/api/commercial/sales.ts");
    expect(routeSrc).toContain("requireSession(request)");
    expect(routeSrc).toContain("const tenantId = session.tenantId");
    expect(routeSrc).toContain('requireCrmPermission(session, "canViewCrm")');
    expect(routeSrc).toContain('session.operator.role !== "admin"');
    expect(routeSrc).toContain("eq(commercialConsultantProfiles.tenantId, tenantId)");
    expect(routeSrc).not.toContain('"valem"');
    expect(routeSrc).not.toContain('"tecfag"');
  });

  test("sales-service.ts isola todas as tabelas consultadas por tenantId sem hardcode de tenant", () => {
    const serviceSrc = readSource("src/lib/commercial/sales-service.ts");
    expect(serviceSrc).toContain("eq(operators.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(crmStages.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(crmPipelines.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(commercialConsultantProfiles.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(commercialGoals.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(crmDeals.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(crmAccounts.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(crmDealContacts.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(contacts.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(crmConversationDeals.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(crmDealProducts.tenantId, tenantId)");
    expect(serviceSrc).toContain("eq(conversations.tenantId, tenantId)");
    expect(serviceSrc).not.toContain('"valem"');
    expect(serviceSrc).not.toContain('"tecfag"');
  });

  test("CommercialSalesModal e CommercialHomeView respeitam o Design System e expõem o botão Ver vendas", () => {
    const modalSrc = readSource("src/components/commercial/CommercialSalesModal.tsx");
    expect(modalSrc).not.toMatch(/\btitle="/);
    expect(modalSrc).not.toContain("<select");
    expect(modalSrc).not.toMatch(/<input[^>]+type=["'](?:date|time|datetime-local|month)["']/);
    expect(modalSrc).toContain("SystemTooltip");
    expect(modalSrc).toContain("Popover");
    expect(modalSrc).toContain("Mês anterior");
    expect(modalSrc).toContain("Todos os meses");
    expect(modalSrc).toContain("Mais recentes");
    expect(modalSrc).toContain("Mais antigas");
    expect(modalSrc).toContain("Abrir Card no CRM");

    const homeSrc = readSource("src/components/commercial/CommercialHomeView.tsx");
    expect(homeSrc).toContain("Ver agenda de hoje");
    expect(homeSrc).toContain("Ver vendas");
    expect(homeSrc).toContain("CommercialSalesModal");
  });
});
