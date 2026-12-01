import { describe, expect, test } from "bun:test";
import {
  MCP_MARKETING_AUDIT_TOOLS,
  MCP_MARKETING_AUDIT_TOOL_LABELS_PT,
  executeMarketingAuditMcpTool,
  isMarketingAuditMcpTool,
} from "../src/lib/mcp/valem-tecfag-mcp-marketing-audit-tools";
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
import { getApiLibraryCatalog } from "../src/lib/marketing/api-library-catalog";

describe("Auditoria MKT — MCP Tools (1 leitura + 6 escrita)", () => {
  test("registra todas as 7 novas ferramentas em MCP_EXTENDED_TOOLS, catálogo principal e labels PT", () => {
    expect(MCP_MARKETING_AUDIT_TOOLS.length).toBe(7);

    const expectedRead = ["get_marketing_audit_settings"];
    const expectedWrite = [
      "update_marketing_audit_settings",
      "manage_marketing_depara_rule",
      "resolve_marketing_attribution_audit",
      "resolve_marketing_classification_audit",
      "manage_deal_cwr_classification",
      "run_marketing_backfill",
    ];

    for (const name of [...expectedRead, ...expectedWrite]) {
      expect(isMarketingAuditMcpTool(name)).toBe(true);
      expect(isExtendedMcpTool(name)).toBe(true);
      expect(MCP_MARKETING_AUDIT_TOOL_LABELS_PT[name]).toBeTruthy();
      expect(MCP_EXTENDED_TOOL_LABELS_PT[name]).toBeTruthy();
      expect(MCP_EXTENDED_TOOLS.some((t) => t.name === name)).toBe(true);
    }

    // Read-only key só vê a ferramenta de leitura, NUNCA as 6 de escrita!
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

  test("executeMcpTool bloqueia todas as 6 ferramentas de escrita para chave read_only", async () => {
    const writeTools = [
      "update_marketing_audit_settings",
      "manage_marketing_depara_rule",
      "resolve_marketing_attribution_audit",
      "resolve_marketing_classification_audit",
      "manage_deal_cwr_classification",
      "run_marketing_backfill",
    ];
    for (const toolName of writeTools) {
      await expect(
        executeMcpTool(toolName, {}, { accessLevel: "read_only", tenantId: "tecfag" }),
      ).rejects.toThrow("Permissão insuficiente");
    }
  });

  test("documenta todas as 7 novas ferramentas na Biblioteca de API / PDF", () => {
    const entries = getApiLibraryCatalog("tecfag");
    const toolNames = new Set(entries.map((e) => e.mcpToolName).filter(Boolean));
    for (const t of MCP_MARKETING_AUDIT_TOOLS) {
      expect(toolNames.has(t.name)).toBe(true);
    }
  });

  test("summarizeMcpToolResult gera resumos amigáveis para todas as 7 ferramentas", () => {
    expect(
      summarizeMcpToolResult("get_marketing_audit_settings", {
        settings: { enabled: true },
        kpis: { totalPendingReviews: 4 },
      }),
    ).toContain("ativa");
    expect(
      summarizeMcpToolResult("update_marketing_audit_settings", {
        settings: { enabled: true },
        seededDeparaRules: { inserted: 12 },
      }),
    ).toContain("12 regra(s)");
    expect(
      summarizeMcpToolResult("manage_marketing_depara_rule", {
        action: "simulate",
        matched: true,
      }),
    ).toContain("match=true");
    expect(
      summarizeMcpToolResult("resolve_marketing_attribution_audit", {
        action: "approve",
        audit: { id: "ma-1" },
      }),
    ).toContain("ma-1");
    expect(
      summarizeMcpToolResult("resolve_marketing_classification_audit", {
        decision: "approve",
      }),
    ).toContain("approve");
    expect(
      summarizeMcpToolResult("manage_deal_cwr_classification", {
        dealId: "deal-99",
        action: "lock",
      }),
    ).toContain("deal-99");
    expect(
      summarizeMcpToolResult("run_marketing_backfill", {
        action: "create_dry_run",
        job: { id: "mbf-1", status: "pending" },
      }),
    ).toContain("mbf-1");
  });

  test("valida entradas obrigatórias e rejeita ações/campos inválidos antes de tocar o banco", async () => {
    await expect(
      executeMarketingAuditMcpTool("update_marketing_audit_settings", {}, "tecfag"),
    ).rejects.toThrow("Informe ao menos um campo");

    await expect(
      executeMarketingAuditMcpTool(
        "manage_marketing_depara_rule",
        { action: "simulate", text: "   " },
        "tecfag",
      ),
    ).rejects.toThrow("Informe 'text'");

    await expect(
      executeMarketingAuditMcpTool(
        "manage_marketing_depara_rule",
        { action: "update" },
        "tecfag",
      ),
    ).rejects.toThrow("Campo 'id' é obrigatório");

    await expect(
      executeMarketingAuditMcpTool(
        "resolve_marketing_attribution_audit",
        { auditId: "a1", action: "invalid" },
        "tecfag",
      ),
    ).rejects.toThrow("Campo 'action'");

    await expect(
      executeMarketingAuditMcpTool(
        "resolve_marketing_classification_audit",
        { auditId: "c1", decision: "approve", overrideLine: "Inexistente" },
        "tecfag",
      ),
    ).rejects.toThrow("Valor inválido em 'overrideLine'");

    await expect(
      executeMarketingAuditMcpTool(
        "manage_deal_cwr_classification",
        { dealId: "d1", action: "set_manual" },
        "tecfag",
      ),
    ).rejects.toThrow("informe 'semiPersonnalite'");

    await expect(
      executeMarketingAuditMcpTool(
        "run_marketing_backfill",
        { action: "create_dry_run", jobType: "invalido" },
        "tecfag",
      ),
    ).rejects.toThrow("Campo 'jobType'");

    await expect(
      executeMarketingAuditMcpTool("run_marketing_backfill", { action: "apply" }, "tecfag"),
    ).rejects.toThrow("Campo 'jobId' é obrigatório");
  });
});
