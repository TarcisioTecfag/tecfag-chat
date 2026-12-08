import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MCP_QUALITY_TOOLS,
  MCP_QUALITY_TOOL_LABELS_PT,
  executeQualityMcpTool,
  isQualityMcpTool,
} from "../src/lib/mcp/valem-tecfag-mcp-quality-tools";
import {
  MCP_EXTENDED_TOOLS,
  MCP_EXTENDED_TOOL_LABELS_PT,
  isExtendedMcpTool,
} from "../src/lib/mcp/valem-tecfag-mcp-write-tools";
import {
  executeMcpTool,
  getVisibleMcpTools,
  isWriteMcpTool,
  summarizeMcpToolResult,
} from "../src/lib/mcp/valem-tecfag-mcp-core";
import { HEAVY_MCP_TOOLS } from "../src/lib/mcp/mcp-guard";
import { getApiLibraryCatalog } from "../src/lib/marketing/api-library-catalog";

describe("Qualidade, NPS IA & Recorrências — MCP Tools (5 leitura + 1 escrita)", () => {
  const expectedRead = [
    "get_quality_nps_overview",
    "inspect_quality_audits_with_evidence",
    "get_recurrences_and_machines_audit",
    "get_missing_parts_signals_audit",
    "get_gestao_highlights_and_deck_preview",
  ];
  const expectedWrite = ["manage_quality_audit_operations"];

  test("registra todas as 6 ferramentas em MCP_EXTENDED_TOOLS, catálogo principal e labels PT", () => {
    expect(MCP_QUALITY_TOOLS.length).toBe(6);

    for (const name of [...expectedRead, ...expectedWrite]) {
      expect(isQualityMcpTool(name)).toBe(true);
      expect(isExtendedMcpTool(name)).toBe(true);
      expect(MCP_QUALITY_TOOL_LABELS_PT[name]).toBeTruthy();
      expect(MCP_EXTENDED_TOOL_LABELS_PT[name]).toBeTruthy();
      expect(MCP_EXTENDED_TOOLS.some((t) => t.name === name)).toBe(true);
    }

    const readOnlyCatalog = getVisibleMcpTools({ accessLevel: "read_only" });
    const readWriteCatalog = getVisibleMcpTools({ accessLevel: "read_write" });
    const readOnlyNames = new Set(readOnlyCatalog.map((t) => t.name));
    const readWriteNames = new Set(readWriteCatalog.map((t) => t.name));

    for (const name of expectedRead) {
      expect(readOnlyNames.has(name)).toBe(true);
      expect(readWriteNames.has(name)).toBe(true);
      expect(isWriteMcpTool(name)).toBe(false);
    }
    for (const name of expectedWrite) {
      expect(readOnlyNames.has(name)).toBe(false);
      expect(readWriteNames.has(name)).toBe(true);
      expect(isWriteMcpTool(name)).toBe(true);
    }
  });

  test("executeMcpTool bloqueia ferramenta de escrita para chave read_only", async () => {
    await expect(
      executeMcpTool(
        "manage_quality_audit_operations",
        { action: "backfill_period" },
        { accessLevel: "read_only", tenantId: "tecfag" },
      ),
    ).rejects.toThrow("Permissão insuficiente");
  });

  test("registra ferramentas pesadas de inspeção forense e deck em HEAVY_MCP_TOOLS", () => {
    expect(HEAVY_MCP_TOOLS.has("inspect_quality_audits_with_evidence")).toBe(true);
    expect(HEAVY_MCP_TOOLS.has("get_gestao_highlights_and_deck_preview")).toBe(true);
  });

  test("documenta todas as 6 ferramentas na Biblioteca de API / PDF para tecfag e valem", () => {
    for (const tenant of ["tecfag", "valem"] as const) {
      const entries = getApiLibraryCatalog(tenant);
      const toolNames = new Set(entries.map((e) => e.mcpToolName).filter(Boolean));
      for (const t of MCP_QUALITY_TOOLS) {
        expect(toolNames.has(t.name)).toBe(true);
      }
    }
  });

  test("summarizeMcpToolResult gera resumos claros em PT-BR para todas as 6 ferramentas", () => {
    expect(
      summarizeMcpToolResult("get_quality_nps_overview", {
        scope: { label: "Gestão Patrícia" },
        period: { currentLabel: "Últimos 30 dias" },
        nps: { npsIndex: 64, avgNps10: 8.7, total: 22, avgQaScore100: 85 },
        missingPartsSummary: { totalActiveSignals: 3 },
      }),
    ).toContain("NPS 64");

    expect(
      summarizeMcpToolResult("inspect_quality_audits_with_evidence", {
        returnedCount: 6,
        factCheckSummary: { totalWithDivergenceSignals: 2 },
      }),
    ).toContain("2 com alerta de divergência");

    expect(
      summarizeMcpToolResult("get_recurrences_and_machines_audit", {
        scopeLabel: "Suporte Técnico",
        totals: { classifiedCount: 18, totalDoneAuditsInPeriod: 20 },
        byCategory: [{}, {}, {}],
        byMachine: [{}, {}],
      }),
    ).toContain("18/20");

    expect(
      summarizeMcpToolResult("get_missing_parts_signals_audit", {
        scopeLabel: "Peças",
        kpis: { totalActiveSignals: 7, distinctPartsCount: 4, falsePositiveCount: 1 },
      }),
    ).toContain("7 sinal(is) ativo(s)");

    expect(
      summarizeMcpToolResult("get_gestao_highlights_and_deck_preview", {
        mode: "team",
        scopeLabel: "Gestão Patrícia",
        period: { periodLabel: "Dezembro 2026" },
        operators: [{}, {}, {}],
        executive: { npsIndex: 70, medianResponseSeconds: 180 },
      }),
    ).toContain("NPS 70");

    expect(
      summarizeMcpToolResult("manage_quality_audit_operations", {
        action: "backfill_period",
        enqueuedCount: 12,
      }),
    ).toContain("12 conversa(s) enfileirada(s)");
  });

  test("valida parâmetros de escrita antes de tocar no banco", async () => {
    await expect(
      executeQualityMcpTool("manage_quality_audit_operations", { action: "unknown_op" }, "tecfag"),
    ).rejects.toThrow("Ação desconhecida");

    await expect(
      executeQualityMcpTool(
        "manage_quality_audit_operations",
        { action: "enqueue_conversation" },
        "tecfag",
      ),
    ).rejects.toThrow("conversationId");

    await expect(
      executeQualityMcpTool(
        "manage_quality_audit_operations",
        { action: "update_missing_part_status", status: "invalido", signalIds: ["s1"] },
        "tecfag",
      ),
    ).rejects.toThrow("Status inválido");

    await expect(
      executeQualityMcpTool(
        "manage_quality_audit_operations",
        { action: "update_missing_part_status", status: "false_positive", signalIds: [] },
        "tecfag",
      ),
    ).rejects.toThrow("signalIds");

    await expect(
      executeQualityMcpTool(
        "manage_quality_audit_operations",
        { action: "manage_recurrence_category", categoryAction: "delete" },
        "tecfag",
      ),
    ).rejects.toThrow("categoryAction inválido");
  });

  test("regressão estática: sem raw Date em COALESCE sql e sem FK inválida em statusUpdatedBy", () => {
    const filePath = resolve(process.cwd(), "src/lib/mcp/valem-tecfag-mcp-quality-tools.ts");
    const source = readFileSync(filePath, "utf8");

    expect(source).not.toMatch(/\b(gte|lte)\(\s*auditTimeExpr\s*,/);
    expect(source).toContain("::timestamptz");
    expect(source).not.toContain("actor?.operatorId");
  });
});
