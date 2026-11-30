import { describe, expect, it } from "bun:test";
import {
  MCP_TOOLS,
  processMcpJsonRpcPayload,
  type McpAccessContext,
} from "../src/lib/mcp/valem-tecfag-mcp-core";
import { getApiLibraryCatalog } from "../src/lib/marketing/api-library-catalog";

function makeWriteAccess(tenantId: "tecfag" | "valem"): McpAccessContext {
  return {
    authorized: true,
    lockedTenantId: tenantId,
    defaultTenantId: tenantId,
    authMode: tenantId === "tecfag" ? "token_tecfag" : "token_valem",
    accessLevel: "read_write",
    keyId: `test-key-${tenantId}`,
    keyLabel: `Teste ${tenantId}`,
    skipAuditLog: true,
  };
}

describe("Trava de operador obrigatório em MCP chat_transfer_conversation", () => {
  it("exige conversationId e operatorId no schema MCP e no catálogo da Biblioteca de API", () => {
    const tool = MCP_TOOLS.find((t) => t.name === "chat_transfer_conversation");
    expect(tool).toBeDefined();
    expect(tool?.inputSchema.required).toEqual(["conversationId", "operatorId"]);
    expect(tool?.description.toLowerCase()).not.toContain("queueState='fila'");
    expect(tool?.description.toLowerCase()).toContain(
      "não é permitido transferir para fila sem operador",
    );

    for (const tenantId of ["tecfag", "valem"] as const) {
      const entry = getApiLibraryCatalog(tenantId).find(
        (e) => e.kind === "mcp" && e.mcpToolName === "chat_transfer_conversation",
      );
      expect(entry).toBeDefined();
      const opParam = entry?.params.find((p) => p.name === "operatorId");
      expect(opParam?.required).toBe(true);
    }
  });

  it("bloqueia transferências sem operatorId (inclusive quando sectorId é informado) em ambos os tenants", async () => {
    const invalidPayloads: Array<Record<string, unknown>> = [
      { conversationId: "conv-1" },
      { conversationId: "conv-1", sectorId: "sec-1793186165115" },
      { conversationId: "conv-1", operatorId: "", sectorId: "sec-1793186165115" },
      { conversationId: "conv-1", operatorId: "   ", sectorId: "sec-1793215490670" },
      { conversationId: "conv-1", operatorId: null, sectorId: "sec-1793186165115" },
    ];

    for (const tenantId of ["tecfag", "valem"] as const) {
      for (const args of invalidPayloads) {
        const res = await processMcpJsonRpcPayload(
          {
            jsonrpc: "2.0",
            id: `guard-${tenantId}`,
            method: "tools/call",
            params: { name: "chat_transfer_conversation", arguments: args },
          },
          makeWriteAccess(tenantId),
        );
        expect(res.body?.result?.isError).toBe(true);
        const errText = String(res.body?.result?.content?.[0]?.text || "");
        expect(errText).toContain("'operatorId'");
        expect(errText).toContain("não é permitido transferir para uma fila sem operador");
      }
    }
  });
});
