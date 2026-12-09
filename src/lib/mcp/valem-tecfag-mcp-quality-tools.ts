/**
 * valem-tecfag-mcp-quality-tools.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Ferramentas MCP dedicadas à auditoria factual da evolução Pós-Venda / Suporte /
 * Peças / Qualidade (Migration 0082):
 *
 * LEITURA (`read` — disponíveis em chaves Somente Leitura e Leitura + Escrita):
 *   1. get_quality_nps_overview
 *   2. inspect_quality_audits_with_evidence
 *   3. get_recurrences_and_machines_audit
 *   4. get_missing_parts_signals_audit
 *   5. get_gestao_highlights_and_deck_preview
 *
 * ESCRITA (`write` — exigem chave Leitura + Escrita):
 *   6. manage_quality_audit_operations
 *
 * Isolamento 100% multi-tenant: toda query filtra estritamente por `tenantId`.
 * Zero chamadas de Vertex AI nas ferramentas de leitura (skipAi=true por padrão).
 */

import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../db";
import {
  aiConversationAudits,
  aiMissingPartsSignals,
  contacts,
  conversations,
  oneOnOneDecks,
  operators,
  recurrenceCategories,
  responseTimeLogs,
  sectors,
} from "../../db/schema";
import { getAiPersona } from "../ai-persona";
import { AuditService } from "../audit-service";
import {
  computeMedianSeconds,
  computeNpsSummary,
  computeSafeDeltaPct,
  resolveGestaoPeriod,
} from "../gestao-period";
import { invalidateAllGestaoCachesForTenant } from "../gestao-response-cache";
import {
  inferSectorReportProfile,
  resolveGestaoScopeFromData,
  type SectorReportProfile,
} from "../gestao-scope";
import { applyDeckOverrides, buildOneOnOneDeck, type DeckMode } from "../one-on-one-deck-builder";
import {
  buildMissingPartUniqueModelMap,
  ensureDefaultRecurrenceCategories,
  pickPreferredPartDisplayName,
  resolveMissingPartGroupKey,
  slugifyRecurrenceKey,
} from "../recurrence-taxonomy";
import type { McpToolDefinition, McpWriteActorContext } from "./valem-tecfag-mcp-write-tools";

const TENANT_ID_PROP = {
  type: "string",
  enum: ["tecfag", "valem"],
  default: "tecfag",
  description:
    "Tenant alvo ('tecfag' ou 'valem'). Ignorado quando a chave MCP está travada em um tenant.",
};

const PERIOD_PROP = {
  type: "string",
  default: "30d",
  description:
    "Período de análise em fuso BRT: 'today', 'this_week', 'last_week', '7d', '15d', '30d', 'month' (MTD), '90d', 'all' ou mês fechado 'month:YYYY-MM' (ex: 'month:2026-11').",
};

const SCOPE_FILTER_PROPS = {
  sectorId: {
    type: "string",
    description: "ID exato de um setor para filtrar (opcional).",
  },
  sectorIds: {
    type: "array",
    items: { type: "string" },
    description: "Lista de IDs de setores para combinar (opcional).",
  },
  sectorName: {
    type: "string",
    description:
      "Busca textual (sem acento) pelo nome do setor, ex: 'Suporte', 'Pós-Venda', 'Peças', 'Administrativo' (opcional).",
  },
  managerName: {
    type: "string",
    description:
      "Filtra automaticamente pelos setores gerenciados por um gestor pelo nome (ex: 'Patrícia' para simular exatamente a visão 'Minha Gestão' dela).",
  },
  operatorId: {
    type: "string",
    description: "ID exato de um operador para visão individual (opcional).",
  },
  operatorName: {
    type: "string",
    description: "Busca textual pelo nome do operador para visão individual (opcional).",
  },
};

export const MCP_QUALITY_TOOLS: McpToolDefinition[] = [
  {
    name: "get_quality_nps_overview",
    access: "read",
    description:
      "[LEITURA] Panorama executivo de Qualidade & NPS Implícito IA (0–10 e índice -100..+100) com comparação macro vs. período anterior, fatores de atrito, ranking por operador, quebra por setor e perfil de auditoria, top recorrências, top máquinas, resumo de peças faltantes e cobertura da fila de auditorias (incluindo legados sem NPS e atendimentos pendentes de análise).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        period: PERIOD_PROP,
        ...SCOPE_FILTER_PROPS,
        auditProfile: {
          type: "string",
          enum: ["comercial", "pos_venda", "pecas", "financeiro", "geral"],
          description: "Filtra por perfil de playbook usado na auditoria (opcional).",
        },
        includeSectorsCatalog: {
          type: "boolean",
          default: true,
          description:
            "Inclui catálogo de setores do tenant com managerIds, reportProfile e contagem de operadores.",
        },
      },
    },
  },
  {
    name: "inspect_quality_audits_with_evidence",
    access: "read",
    description:
      "[LEITURA · FACT-CHECKING] Inspeciona auditorias de NPS Implícito IA, Recorrências e Peças Faltantes LADO A LADO com as mensagens reais da conversa (incluindo transcrições de áudio/mídia), métricas reais de SLA (`response_time_logs`: mediana, média, >24h, atrasos), sinais de peças faltantes detectados e alertas automáticos de divergência (`factCheckSignals`) para verificar se os apontamentos do sistema têm fundamento factual real.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        period: PERIOD_PROP,
        ...SCOPE_FILTER_PROPS,
        conversationId: {
          type: "string",
          description: "ID exato de uma conversa para auditoria forense direta (ignora período).",
        },
        auditId: {
          type: "string",
          description: "ID exato de uma auditoria (`ai_conversation_audits.id`).",
        },
        status: {
          type: "string",
          enum: ["done", "pending", "processing", "error", "dismissed_test", "all"],
          default: "done",
          description: "Status das auditorias a inspecionar (padrão 'done').",
        },
        npsBand: {
          type: "string",
          enum: ["promoter", "passive", "detractor", "missing_nps", "all"],
          default: "all",
          description:
            "Filtra por faixa NPS ('promoter' 9-10, 'passive' 7-8, 'detractor' 0-6, 'missing_nps' para legadas sem NPS).",
        },
        minNpsScore: {
          type: "number",
          description: "Nota NPS mínima (0–10).",
        },
        maxNpsScore: {
          type: "number",
          description: "Nota NPS máxima (0–10).",
        },
        categoryKey: {
          type: "string",
          description:
            "Chave de categoria de recorrência (ex: 'defeito_maquina', 'cotacao_frete').",
        },
        machineModel: {
          type: "string",
          description: "Filtro textual pelo modelo de máquina atribuído pela IA.",
        },
        hasMissingPart: {
          type: "boolean",
          description: "Quando true, traz apenas conversas marcadas com sinal de peça faltante.",
        },
        auditProfile: {
          type: "string",
          enum: ["comercial", "pos_venda", "pecas", "financeiro", "geral"],
          description: "Filtra por perfil de playbook.",
        },
        includeTranscript: {
          type: "boolean",
          default: true,
          description:
            "Quando true (padrão), anexa as mensagens reais da conversa para checagem factual.",
        },
        messagesPerConversation: {
          type: "number",
          default: 25,
          description: "Máximo de mensagens visíveis anexadas por conversa (padrão 25, máx 80).",
        },
        limit: {
          type: "number",
          default: 10,
          description: "Quantidade de auditorias retornadas por chamada (padrão 10, máx 25).",
        },
        offset: {
          type: "number",
          default: 0,
          description: "Paginação (deslocamento, padrão 0).",
        },
      },
    },
  },
  {
    name: "get_recurrences_and_machines_audit",
    access: "read",
    description:
      "[LEITURA] Audita a classificação em 2 eixos de Recorrências (Eixo 1: Categorias configuráveis do tenant + Eixo 2: Matriz Máquina × Top Problemas), trazendo a taxonomia completa de `recurrence_categories`, deltas vs. período anterior, top subtemas, casos detalhados para drill-down e amostra de auditorias sem categoria (para checar lacunas de classificação).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        period: PERIOD_PROP,
        ...SCOPE_FILTER_PROPS,
        categoryKey: {
          type: "string",
          description: "Filtra os casos de drill-down por uma categoria específica.",
        },
        machineModel: {
          type: "string",
          description: "Filtra os casos de drill-down por uma máquina/modelo específico.",
        },
        includeUnclassifiedSample: {
          type: "boolean",
          default: true,
          description:
            "Inclui amostra de auditorias concluídas sem categoria de recorrência para validar cobertura.",
        },
        limit: {
          type: "number",
          default: 20,
          description: "Máximo de casos no drill-down (padrão 20, máx 50).",
        },
      },
    },
  },
  {
    name: "get_missing_parts_signals_audit",
    access: "read",
    description:
      "[LEITURA · FACT-CHECKING] Audita o monitoramento de Peças & Insumos Faltantes (`ai_missing_parts_signals`): ranking consolidado normalizado por peça + máquina, comparação vs. período anterior, ocorrências com a citação literal extraída pela IA, confiança, status de tratativa e (por padrão) as mensagens reais da conversa ao redor para confirmar se o operador realmente informou falta de pronta entrega ou se houve falso positivo.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        period: PERIOD_PROP,
        ...SCOPE_FILTER_PROPS,
        status: {
          type: "string",
          enum: ["active", "open", "sent_to_purchasing", "restocked", "false_positive", "all"],
          default: "all",
          description: "Filtra por status de tratativa (padrão 'all' para auditoria completa).",
        },
        search: {
          type: "string",
          description: "Busca textual por peça, máquina, cliente ou trecho citado.",
        },
        includeContextMessages: {
          type: "boolean",
          default: true,
          description:
            "Quando true (padrão), anexa as últimas mensagens da conversa para checar se o apontamento é real ou falso positivo.",
        },
        messagesPerSignal: {
          type: "number",
          default: 12,
          description: "Mensagens de contexto anexadas por sinal (padrão 12, máx 30).",
        },
        limit: {
          type: "number",
          default: 20,
          description: "Máximo de ocorrências detalhadas retornadas (padrão 20, máx 50).",
        },
      },
    },
  },
  {
    name: "get_gestao_highlights_and_deck_preview",
    access: "read",
    description:
      "[LEITURA] Consulta os mesmos dados consolidados que alimentam o Pódio Destaques do Mês, Mediana de Resposta (com outliers >24h), Comparação Macro vs. Período Anterior e a Apresentação Mensal / PDF 1:1 (16:9), permitindo auditar números por operador, casos críticos, rascunhos salvos em `one_on_one_decks` e elegibilidade dos troféus — sem custo de Vertex AI por padrão (`skipAi=true`).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        period: {
          ...PERIOD_PROP,
          default: "month",
        },
        mode: {
          type: "string",
          enum: ["team", "individual"],
          default: "team",
          description: "Modo do recorte: 'team' (equipe/setores) ou 'individual' (1 operador).",
        },
        ...SCOPE_FILTER_PROPS,
        minConvs: {
          type: "number",
          default: 10,
          description: "Corte mínimo de atendimentos para elegibilidade no troféu de rapidez.",
        },
        minAudits: {
          type: "number",
          default: 5,
          description:
            "Corte mínimo de auditorias IA para elegibilidade no troféu de qualidade/NPS.",
        },
        skipAi: {
          type: "boolean",
          default: true,
          description:
            "Mantém síntese determinística (zero custo Vertex AI) por padrão. Use false somente se quiser sintetizar narrativa via IA.",
        },
      },
    },
  },
  {
    name: "manage_quality_audit_operations",
    access: "write",
    description:
      "[ESCRITA] Executa ações operacionais no motor de Qualidade/NPS/Recorrências/Peças Faltantes: (1) `backfill_period` enfileira conversas elegíveis do período/escopo para análise IA; (2) `enqueue_conversation` força ou solicita re-auditoria de uma conversa específica; (3) `update_missing_part_status` atualiza o status de sinais de peças faltantes (ex: marcar `false_positive`, `sent_to_purchasing` ou `restocked` com justificativa); (4) `manage_recurrence_category` cria ou ativa/desativa categoria em `recurrence_categories`.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        tenantId: TENANT_ID_PROP,
        action: {
          type: "string",
          enum: [
            "backfill_period",
            "enqueue_conversation",
            "update_missing_part_status",
            "manage_recurrence_category",
          ],
          description: "Operação a executar.",
        },
        period: PERIOD_PROP,
        ...SCOPE_FILTER_PROPS,
        limit: {
          type: "number",
          default: 15,
          description:
            "Para `backfill_period`: limite de conversas enfileiradas (1–40, padrão 15).",
        },
        includeLegacyWithoutNps: {
          type: "boolean",
          default: true,
          description:
            "Para `backfill_period`: inclui auditorias antigas concluídas sem `nps_score`.",
        },
        force: {
          type: "boolean",
          default: false,
          description: "Força re-auditoria mesmo se já concluída recentemente.",
        },
        conversationId: {
          type: "string",
          description: "Para `enqueue_conversation`: ID da conversa a auditar.",
        },
        signalIds: {
          type: "array",
          items: { type: "string" },
          description:
            "Para `update_missing_part_status`: IDs dos sinais em `ai_missing_parts_signals`.",
        },
        status: {
          type: "string",
          enum: ["open", "sent_to_purchasing", "restocked", "false_positive"],
          description: "Para `update_missing_part_status`: novo status de tratativa.",
        },
        statusNote: {
          type: "string",
          description:
            "Para `update_missing_part_status`: nota/justificativa opcional (até 300 chars).",
        },
        categoryAction: {
          type: "string",
          enum: ["create", "toggle"],
          description:
            "Para `manage_recurrence_category`: criar nova ou ativar/desativar existente.",
        },
        categoryId: {
          type: "string",
          description: "Para `manage_recurrence_category` (toggle): ID da categoria.",
        },
        label: {
          type: "string",
          description: "Para `manage_recurrence_category` (create): rótulo visível da categoria.",
        },
        description: {
          type: "string",
          description:
            "Para `manage_recurrence_category` (create): instrução de classificação para a IA.",
        },
        color: {
          type: "string",
          description: "Cor hexadecimal (ex: '#2563eb').",
        },
        isActive: {
          type: "boolean",
          description:
            "Para `manage_recurrence_category` (toggle): true para ativar, false para desativar.",
        },
      },
    },
  },
];

export const MCP_QUALITY_TOOL_LABELS_PT: Record<string, string> = {
  get_quality_nps_overview: "Panorama de Qualidade, NPS IA & Recorrências",
  inspect_quality_audits_with_evidence: "Inspeção Forense de Auditorias NPS IA com Transcrição",
  get_recurrences_and_machines_audit: "Auditoria de Recorrências & Matriz Máquina × Problemas",
  get_missing_parts_signals_audit: "Auditoria de Peças & Insumos Faltantes com Evidência",
  get_gestao_highlights_and_deck_preview: "Prévia de Destaques do Mês, Mediana & Deck 1:1",
  manage_quality_audit_operations: "Operação de Qualidade, Backfill NPS & Peças Faltantes",
};

const QUALITY_TOOL_NAMES = new Set(MCP_QUALITY_TOOLS.map((t) => t.name));

export function isQualityMcpTool(name: string): boolean {
  return QUALITY_TOOL_NAMES.has(name);
}

// ── Helpers Internos ──────────────────────────────────────────────────────────

function normalizeText(value: string | null | undefined): string {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function extractRows<T = Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}

function getNativeAuditNpsScore(row: { npsScore: number | null }): number | null {
  if (typeof row.npsScore === "number" && Number.isFinite(row.npsScore)) {
    return Math.max(0, Math.min(10, Math.round(row.npsScore)));
  }
  return null;
}

function deriveAuditNpsScore(row: {
  npsScore: number | null;
  performanceScore: number | null;
}): number | null {
  if (typeof row.npsScore === "number" && Number.isFinite(row.npsScore)) {
    return Math.max(0, Math.min(10, Math.round(row.npsScore)));
  }
  if (typeof row.performanceScore === "number" && Number.isFinite(row.performanceScore)) {
    return Math.max(0, Math.min(10, Math.round(row.performanceScore / 10)));
  }
  return null;
}

function formatBrtIso(dateInput: Date | string | null | undefined): string | null {
  if (!dateInput) return null;
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

interface ResolvedMcpQualityScope {
  isFiltered: boolean;
  requestedOperatorId: string | null;
  selectedSectorIds: string[];
  effectiveOperatorIds: string[] | null;
  scopeLabel: string;
  allSectors: Array<{
    id: string;
    name: string;
    operatorIds: string[];
    managerIds: string[];
    reportProfile: SectorReportProfile;
  }>;
  allOperators: Array<{
    id: string;
    name: string;
    email: string | null;
    role: string;
  }>;
  opNameMap: Map<string, string>;
  secNameMap: Map<string, string>;
  opSectorMap: Map<string, { sectorId: string; sectorName: string }>;
}

async function resolveQualityMcpScope(
  tenantId: string,
  args: Record<string, unknown>,
): Promise<ResolvedMcpQualityScope> {
  const [rawSectors, rawOperators] = await Promise.all([
    db
      .select({
        id: sectors.id,
        name: sectors.name,
        operatorIds: sectors.operatorIds,
        managerIds: sectors.managerIds,
        reportProfile: sectors.reportProfile,
      })
      .from(sectors)
      .where(eq(sectors.tenantId, tenantId))
      .orderBy(asc(sectors.name)),
    db
      .select({
        id: operators.id,
        name: operators.name,
        email: operators.email,
        role: operators.role,
      })
      .from(operators)
      .where(eq(operators.tenantId, tenantId))
      .orderBy(asc(operators.name)),
  ]);

  const allSectors = rawSectors.map((s) => ({
    id: s.id,
    name: s.name,
    operatorIds: Array.isArray(s.operatorIds) ? s.operatorIds.map(String) : [],
    managerIds: Array.isArray(s.managerIds) ? s.managerIds.map(String) : [],
    reportProfile: inferSectorReportProfile(s.name, s.reportProfile),
  }));

  const allOperators = rawOperators.map((o) => ({
    id: o.id,
    name: o.name,
    email: o.email ?? null,
    role: o.role,
  }));

  const opNameMap = new Map(allOperators.map((o) => [o.id, o.name]));
  const secNameMap = new Map(allSectors.map((s) => [s.id, s.name]));
  const opSectorMap = new Map<string, { sectorId: string; sectorName: string }>();
  for (const s of allSectors) {
    for (const oid of s.operatorIds) {
      if (!opSectorMap.has(oid)) {
        opSectorMap.set(oid, { sectorId: s.id, sectorName: s.name });
      }
    }
  }

  const sectorIdSet = new Set<string>();
  const labelParts: string[] = [];

  if (typeof args.sectorId === "string" && args.sectorId.trim()) {
    sectorIdSet.add(args.sectorId.trim());
  }
  if (Array.isArray(args.sectorIds)) {
    for (const id of args.sectorIds) {
      if (typeof id === "string" && id.trim()) sectorIdSet.add(id.trim());
    }
  } else if (typeof args.sectorIds === "string" && args.sectorIds.trim()) {
    for (const id of args.sectorIds.split(",")) {
      if (id.trim()) sectorIdSet.add(id.trim());
    }
  }

  if (typeof args.sectorName === "string" && args.sectorName.trim()) {
    const needle = normalizeText(args.sectorName);
    const matched = allSectors.filter((s) => normalizeText(s.name).includes(needle));
    for (const m of matched) sectorIdSet.add(m.id);
    if (matched.length === 0) {
      labelParts.push(`Setor "${args.sectorName}" (não encontrado)`);
    }
  }

  let matchedManagerOpId: string | null = null;
  if (typeof args.managerName === "string" && args.managerName.trim()) {
    const needle = normalizeText(args.managerName);
    const manager = allOperators.find((o) => normalizeText(o.name).includes(needle));
    if (manager) {
      matchedManagerOpId = manager.id;
      const managed = allSectors.filter((s) => s.managerIds.includes(manager.id));
      for (const s of managed) sectorIdSet.add(s.id);
      labelParts.push(
        `Gestão ${manager.name} (${managed.map((m) => m.name).join(", ") || "sem setores vinculados"})`,
      );
    } else {
      labelParts.push(`Gestor "${args.managerName}" (não encontrado)`);
    }
  }

  let requestedOperatorId: string | null = null;
  if (typeof args.operatorId === "string" && args.operatorId.trim()) {
    requestedOperatorId = args.operatorId.trim();
  } else if (typeof args.operatorName === "string" && args.operatorName.trim()) {
    const needle = normalizeText(args.operatorName);
    const op = allOperators.find((o) => normalizeText(o.name).includes(needle));
    if (op) {
      requestedOperatorId = op.id;
    } else {
      requestedOperatorId = "__not_found__";
      labelParts.push(`Operador "${args.operatorName}" (não encontrado)`);
    }
  }

  const selectedSectorIds = Array.from(sectorIdSet);
  const hadExplicitSectorFilter =
    Boolean(args.sectorId) ||
    Boolean(args.sectorIds) ||
    Boolean(args.sectorName) ||
    Boolean(args.managerName);

  const isFiltered = hadExplicitSectorFilter || Boolean(requestedOperatorId);
  let effectiveOperatorIds: string[] | null = null;

  if (requestedOperatorId) {
    effectiveOperatorIds = requestedOperatorId === "__not_found__" ? [] : [requestedOperatorId];
    if (requestedOperatorId !== "__not_found__") {
      labelParts.push(`Operador ${opNameMap.get(requestedOperatorId) || requestedOperatorId}`);
    }
  } else if (hadExplicitSectorFilter) {
    const opSet = new Set<string>();
    for (const s of allSectors) {
      if (!sectorIdSet.has(s.id)) continue;
      for (const oid of s.operatorIds) opSet.add(oid);
    }
    if (matchedManagerOpId) opSet.add(matchedManagerOpId);
    effectiveOperatorIds = Array.from(opSet);
    if (labelParts.length === 0) {
      labelParts.push(
        selectedSectorIds.map((id) => secNameMap.get(id) || id).join(" + ") || "Setores filtrados",
      );
    }
  }

  return {
    isFiltered,
    requestedOperatorId:
      requestedOperatorId === "__not_found__" ? "__not_found__" : requestedOperatorId,
    selectedSectorIds,
    effectiveOperatorIds,
    scopeLabel: labelParts.join(" · ") || "Empresa Toda",
    allSectors,
    allOperators,
    opNameMap,
    secNameMap,
    opSectorMap,
  };
}

function buildAuditScopeSqlCondition(scope: ResolvedMcpQualityScope): SQL | undefined {
  if (scope.requestedOperatorId) {
    if (scope.requestedOperatorId === "__not_found__") return sql`FALSE`;
    return eq(aiConversationAudits.operatorId, scope.requestedOperatorId);
  }
  if (scope.isFiltered) {
    const branches: Array<SQL | undefined> = [];
    if (scope.effectiveOperatorIds && scope.effectiveOperatorIds.length > 0) {
      branches.push(inArray(aiConversationAudits.operatorId, scope.effectiveOperatorIds));
    }
    if (scope.selectedSectorIds.length > 0) {
      branches.push(inArray(aiConversationAudits.sectorId, scope.selectedSectorIds));
    }
    return branches.length > 0 ? or(...branches) : sql`FALSE`;
  }
  return undefined;
}

function buildMissingPartsScopeSqlCondition(scope: ResolvedMcpQualityScope): SQL | undefined {
  if (scope.requestedOperatorId) {
    if (scope.requestedOperatorId === "__not_found__") return sql`FALSE`;
    return eq(aiMissingPartsSignals.operatorId, scope.requestedOperatorId);
  }
  if (scope.isFiltered) {
    const branches: Array<SQL | undefined> = [];
    if (scope.effectiveOperatorIds && scope.effectiveOperatorIds.length > 0) {
      branches.push(inArray(aiMissingPartsSignals.operatorId, scope.effectiveOperatorIds));
    }
    if (scope.selectedSectorIds.length > 0) {
      branches.push(inArray(aiMissingPartsSignals.sectorId, scope.selectedSectorIds));
    }
    return branches.length > 0 ? or(...branches) : sql`FALSE`;
  }
  return undefined;
}

// ── Executor Principal ────────────────────────────────────────────────────────

export async function executeQualityMcpTool(
  name: string,
  args: Record<string, unknown>,
  tenantId: string,
  actor?: McpWriteActorContext,
) {
  switch (name) {
    // ═══════════════════════════════════════════════════════════════════════════
    // 1. get_quality_nps_overview
    // ═══════════════════════════════════════════════════════════════════════════
    case "get_quality_nps_overview": {
      const periodParam = String(args.period || "30d");
      const period = resolveGestaoPeriod(periodParam);
      const scope = await resolveQualityMcpScope(tenantId, args);
      const auditProfileFilter =
        typeof args.auditProfile === "string" && args.auditProfile.trim()
          ? args.auditProfile.trim()
          : null;
      const includeSectorsCatalog = args.includeSectorsCatalog !== false;

      const scopeCond = buildAuditScopeSqlCondition(scope);
      const auditTimeExpr = sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt})`;

      const fetchAuditWindow = async (start: Date, end: Date) =>
        db
          .select({
            id: aiConversationAudits.id,
            conversationId: aiConversationAudits.conversationId,
            operatorId: aiConversationAudits.operatorId,
            sectorId: aiConversationAudits.sectorId,
            auditProfile: aiConversationAudits.auditProfile,
            performanceScore: aiConversationAudits.performanceScore,
            npsScore: aiConversationAudits.npsScore,
            npsBand: aiConversationAudits.npsBand,
            clientSentiment: aiConversationAudits.clientSentiment,
            hadLongResponseGap: aiConversationAudits.hadLongResponseGap,
            hadMissedObjection: aiConversationAudits.hadMissedObjection,
            hadRudeLanguage: aiConversationAudits.hadRudeLanguage,
            hadNoFollowUp: aiConversationAudits.hadNoFollowUp,
            recurrenceCategoryKey: aiConversationAudits.recurrenceCategoryKey,
            recurrenceCategoryLabel: aiConversationAudits.recurrenceCategoryLabel,
            machineModel: aiConversationAudits.machineModel,
            issueResolved: aiConversationAudits.issueResolved,
            hasMissingPartSignal: aiConversationAudits.hasMissingPartSignal,
            auditedAt: aiConversationAudits.auditedAt,
            createdAt: aiConversationAudits.createdAt,
          })
          .from(aiConversationAudits)
          .where(
            and(
              eq(aiConversationAudits.tenantId, tenantId),
              eq(aiConversationAudits.status, "done"),
              scopeCond,
              auditProfileFilter
                ? eq(aiConversationAudits.auditProfile, auditProfileFilter)
                : undefined,
              sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) >= ${start.toISOString()}::timestamptz`,
              sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) <= ${end.toISOString()}::timestamptz`,
            ),
          )
          .orderBy(desc(auditTimeExpr));

      const scopedOpIds = scope.effectiveOperatorIds;
      const [currentAudits, prevAudits, statusBreakdownRes, eligibleRes, missingRows, categories] =
        await Promise.all([
          fetchAuditWindow(period.currentStart, period.currentEnd),
          period.previousStart && period.previousEnd
            ? fetchAuditWindow(period.previousStart, period.previousEnd)
            : Promise.resolve([]),
          db.execute(sql`
          SELECT
            status,
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 'done' AND nps_score IS NOT NULL)::int AS with_nps,
            COUNT(*) FILTER (WHERE status = 'done' AND nps_score IS NULL)::int AS without_nps,
            COUNT(*) FILTER (WHERE status = 'done' AND recurrence_category_key IS NOT NULL)::int AS with_recurrence
          FROM ai_conversation_audits
          WHERE tenant_id = ${tenantId}
          GROUP BY status
        `),
          db.execute(sql`
          WITH active_convs AS (
            SELECT
              m.conversation_id,
              MAX(m.sent_at) AS last_msg_at
            FROM messages m
            WHERE m.tenant_id = ${tenantId}
              AND m.is_internal_note = false
              AND m.sender_type IN ('client', 'agent')
              AND COALESCE(m.provider, '') <> 'rd_conversas'
              AND m.sent_at >= ${period.currentStart.toISOString()}::timestamptz
              AND m.sent_at <= ${period.currentEnd.toISOString()}::timestamptz
            GROUP BY m.conversation_id
            HAVING COUNT(*) >= 3
               AND COUNT(*) FILTER (WHERE m.sender_type = 'client') >= 1
               AND COUNT(*) FILTER (WHERE m.sender_type = 'agent') >= 1
          )
          SELECT
            COUNT(*)::int AS total_eligible_in_period,
            COUNT(*) FILTER (
              WHERE (
                c.queue_state = 'finalizados'
                OR ac.last_msg_at <= NOW() - INTERVAL '24 hours'
              )
              AND (
                a.id IS NULL
                OR (a.status = 'done' AND a.nps_score IS NULL)
                OR (
                  a.status = 'error'
                  AND (
                    (
                      COALESCE(a.error_message, '') NOT ILIKE '%muito curta%'
                      AND COALESCE(a.error_message, '') NOT ILIKE '%legado%'
                      AND COALESCE(a.error_message, '') NOT ILIKE '%rd_conversas%'
                      AND COALESCE(a.error_message, '') NOT ILIKE '%sem interação de consultor humano%'
                    )
                    OR ac.last_msg_at > COALESCE(a.audited_at, a.created_at) + INTERVAL '10 minutes'
                  )
                )
              )
            )::int AS pending_without_nps
          FROM active_convs ac
          JOIN conversations c
            ON c.id = ac.conversation_id AND c.tenant_id = ${tenantId}
          LEFT JOIN ai_conversation_audits a
            ON a.conversation_id = c.id AND a.tenant_id = ${tenantId}
          WHERE COALESCE(a.status, '') != 'dismissed_test'
            ${
              scopedOpIds !== null
                ? scopedOpIds.length > 0
                  ? sql`AND c.operator_id IN (${sql.join(
                      scopedOpIds.map((id) => sql`${id}`),
                      sql`, `,
                    )})`
                  : sql`AND FALSE`
                : sql``
            }
        `),
          db
            .select({
              id: aiMissingPartsSignals.id,
              partNameRaw: aiMissingPartsSignals.partNameRaw,
              partNameNormalized: aiMissingPartsSignals.partNameNormalized,
              machineModel: aiMissingPartsSignals.machineModel,
              status: aiMissingPartsSignals.status,
            })
            .from(aiMissingPartsSignals)
            .where(
              and(
                eq(aiMissingPartsSignals.tenantId, tenantId),
                buildMissingPartsScopeSqlCondition(scope),
                gte(aiMissingPartsSignals.detectedAt, period.currentStart),
                lte(aiMissingPartsSignals.detectedAt, period.currentEnd),
              ),
            ),
          ensureDefaultRecurrenceCategories(tenantId),
        ]);

      const nativeCurrentAudits = currentAudits.filter((a) => getNativeAuditNpsScore(a) !== null);
      const nativePrevAudits = prevAudits.filter((a) => getNativeAuditNpsScore(a) !== null);
      const curNps = computeNpsSummary(nativeCurrentAudits.map(getNativeAuditNpsScore));
      const prevNps = computeNpsSummary(nativePrevAudits.map(getNativeAuditNpsScore));
      const nativeNpsCount = nativeCurrentAudits.length;
      const legacyExcludedCount = currentAudits.length - nativeNpsCount;

      const qaSource = nativeCurrentAudits.length > 0 ? nativeCurrentAudits : currentAudits;
      const validPerfCur = qaSource
        .map((a) => a.performanceScore)
        .filter((v): v is number => typeof v === "number");
      const avgQaScore =
        validPerfCur.length > 0
          ? Math.round(validPerfCur.reduce((s, v) => s + v, 0) / validPerfCur.length)
          : null;

      const resolvedSample = nativeCurrentAudits.filter(
        (a) => typeof a.issueResolved === "boolean",
      );
      const resolutionRatePct =
        resolvedSample.length > 0
          ? Math.round(
              (resolvedSample.filter((a) => a.issueResolved === true).length /
                resolvedSample.length) *
                100,
            )
          : null;

      // Por operador (estritamente no escopo filtrado + apenas NPS nativo)
      const scopedOpSet =
        scope.isFiltered && scope.effectiveOperatorIds ? new Set(scope.effectiveOperatorIds) : null;
      const curByOp = new Map<string, typeof nativeCurrentAudits>();
      const prevByOp = new Map<string, typeof nativePrevAudits>();
      for (const a of nativeCurrentAudits) {
        if (!a.operatorId) continue;
        if (scopedOpSet && !scopedOpSet.has(a.operatorId)) continue;
        const list = curByOp.get(a.operatorId) ?? [];
        list.push(a);
        curByOp.set(a.operatorId, list);
      }
      for (const a of nativePrevAudits) {
        if (!a.operatorId) continue;
        if (scopedOpSet && !scopedOpSet.has(a.operatorId)) continue;
        const list = prevByOp.get(a.operatorId) ?? [];
        list.push(a);
        prevByOp.set(a.operatorId, list);
      }

      const byOperator = Array.from(curByOp.entries())
        .map(([opId, rows]) => {
          const opCurNps = computeNpsSummary(rows.map(getNativeAuditNpsScore));
          const opPrevNps = computeNpsSummary(
            (prevByOp.get(opId) ?? []).map(getNativeAuditNpsScore),
          );
          const scores = rows
            .map((r) => r.performanceScore)
            .filter((v): v is number => typeof v === "number");
          return {
            operatorId: opId,
            operatorName: scope.opNameMap.get(opId) || opId,
            sectorName:
              scope.opSectorMap.get(opId)?.sectorName ||
              (rows[0]?.sectorId
                ? scope.secNameMap.get(rows[0].sectorId) || "Sem setor"
                : "Sem setor"),
            auditedCount: rows.length,
            nativeNpsCount: rows.length,
            npsIndex: opCurNps.npsIndex,
            prevNpsIndex: opPrevNps.npsIndex,
            npsDeltaPoints:
              opCurNps.npsIndex !== null && opPrevNps.npsIndex !== null
                ? opCurNps.npsIndex - opPrevNps.npsIndex
                : null,
            avgNps10: opCurNps.avgNps10,
            avgQaScore:
              scores.length > 0
                ? Math.round(scores.reduce((s, v) => s + v, 0) / scores.length)
                : null,
            promoters: opCurNps.promoters,
            passives: opCurNps.passives,
            detractors: opCurNps.detractors,
            frustratedCount: rows.filter((r) => r.clientSentiment === "frustrado").length,
            longGapCount: rows.filter((r) => r.hadLongResponseGap).length,
          };
        })
        .sort(
          (a, b) => (b.npsIndex ?? -999) - (a.npsIndex ?? -999) || b.auditedCount - a.auditedCount,
        );

      // Por setor e por perfil de auditoria
      const selectedSectorSet =
        scope.isFiltered && scope.selectedSectorIds.length > 0
          ? new Set(scope.selectedSectorIds)
          : null;
      const bySectorMap = new Map<string, typeof nativeCurrentAudits>();
      const byProfileMap = new Map<string, number>();
      for (const a of currentAudits) {
        const prof = a.auditProfile || "comercial";
        byProfileMap.set(prof, (byProfileMap.get(prof) ?? 0) + 1);
      }
      for (const a of nativeCurrentAudits) {
        const sid =
          a.sectorId ||
          (a.operatorId ? scope.opSectorMap.get(a.operatorId)?.sectorId : null) ||
          "__none__";
        if (selectedSectorSet && sid !== "__none__" && !selectedSectorSet.has(sid)) continue;
        const arr = bySectorMap.get(sid) ?? [];
        arr.push(a);
        bySectorMap.set(sid, arr);
      }

      const bySector = Array.from(bySectorMap.entries())
        .map(([sid, rows]) => {
          const sNps = computeNpsSummary(rows.map(getNativeAuditNpsScore));
          return {
            sectorId: sid === "__none__" ? null : sid,
            sectorName: sid === "__none__" ? "Sem setor" : scope.secNameMap.get(sid) || sid,
            auditedCount: rows.length,
            npsIndex: sNps.npsIndex,
            avgNps10: sNps.avgNps10,
            promotersPct: sNps.promotersPct,
            detractorsPct: sNps.detractorsPct,
          };
        })
        .sort((a, b) => b.auditedCount - a.auditedCount);

      // Top categorias & máquinas
      const catLabelMap = new Map(categories.map((c) => [c.key, c.label]));
      const catCounts = new Map<string, number>();
      const machCounts = new Map<string, number>();
      for (const a of currentAudits) {
        if (a.recurrenceCategoryKey) {
          catCounts.set(a.recurrenceCategoryKey, (catCounts.get(a.recurrenceCategoryKey) ?? 0) + 1);
        }
        if (a.machineModel) {
          machCounts.set(a.machineModel, (machCounts.get(a.machineModel) ?? 0) + 1);
        }
      }

      const statusRows = extractRows<{
        status: string;
        total: number;
        with_nps: number;
        without_nps: number;
        with_recurrence: number;
      }>(statusBreakdownRes);

      const eligRow = extractRows<{
        total_eligible_in_period: number;
        pending_without_nps: number;
      }>(eligibleRes)[0];

      const activeMissing = missingRows.filter((m) => m.status !== "false_positive");

      return {
        tenantId,
        aiPersona: getAiPersona(tenantId).name,
        scope: {
          label: scope.scopeLabel,
          isFiltered: scope.isFiltered,
          selectedSectorIds: scope.selectedSectorIds,
          operatorCountInScope: scope.effectiveOperatorIds?.length ?? scope.allOperators.length,
        },
        period: {
          periodKey: period.periodKey,
          currentLabel: period.currentLabel,
          previousLabel: period.previousLabel,
          comparisonBadge: period.comparisonBadge,
          currentStart: period.currentStart.toISOString(),
          currentEnd: period.currentEnd.toISOString(),
        },
        nps: {
          ...curNps,
          prevNpsIndex: prevNps.npsIndex,
          prevAvgNps10: prevNps.avgNps10,
          npsDeltaPoints:
            curNps.npsIndex !== null && prevNps.npsIndex !== null
              ? curNps.npsIndex - prevNps.npsIndex
              : null,
          nativeNpsCount,
          legacyExcludedFromNpsCount: legacyExcludedCount,
          avgQaScore100: avgQaScore,
          resolutionRatePct,
          resolutionSampleSize: resolvedSample.length,
        },
        frictionFactors: {
          longResponseGap: qaSource.filter((a) => a.hadLongResponseGap).length,
          missedObjection: qaSource.filter((a) => a.hadMissedObjection).length,
          rudeLanguage: qaSource.filter((a) => a.hadRudeLanguage).length,
          noFollowUp: qaSource.filter((a) => a.hadNoFollowUp).length,
          unresolved: qaSource.filter((a) => a.issueResolved === false).length,
          frustratedClient: qaSource.filter((a) => a.clientSentiment === "frustrado").length,
        },
        byAuditProfile: Object.fromEntries(byProfileMap.entries()),
        bySector,
        byOperator,
        topRecurrenceCategories: Array.from(catCounts.entries())
          .map(([key, count]) => ({ key, label: catLabelMap.get(key) || key, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10),
        topMachines: Array.from(machCounts.entries())
          .map(([machineModel, count]) => ({ machineModel, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10),
        missingPartsSummary: {
          totalActiveSignals: activeMissing.length,
          falsePositives: missingRows.length - activeMissing.length,
          distinctParts: new Set(activeMissing.map((m) => m.partNameNormalized)).size,
          openCount: activeMissing.filter((m) => m.status === "open").length,
          sentToPurchasingCount: activeMissing.filter((m) => m.status === "sent_to_purchasing")
            .length,
        },
        coverageAndQueue: {
          auditedInPeriod: currentAudits.length,
          totalEligibleConversationsInPeriod: Number(eligRow?.total_eligible_in_period ?? 0),
          eligiblePendingWithoutNps: Number(eligRow?.pending_without_nps ?? 0),
          tenantAuditStatusBreakdown: statusRows,
        },
        ...(includeSectorsCatalog
          ? {
              sectorsCatalog: scope.allSectors.map((s) => ({
                id: s.id,
                name: s.name,
                reportProfile: s.reportProfile,
                operatorCount: s.operatorIds.length,
                managers: s.managerIds.map((mid) => ({
                  id: mid,
                  name: scope.opNameMap.get(mid) || mid,
                })),
              })),
            }
          : {}),
      };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 2. inspect_quality_audits_with_evidence (FACT-CHECKING)
    // ═══════════════════════════════════════════════════════════════════════════
    case "inspect_quality_audits_with_evidence": {
      const conversationId =
        typeof args.conversationId === "string" && args.conversationId.trim()
          ? args.conversationId.trim()
          : null;
      const auditId =
        typeof args.auditId === "string" && args.auditId.trim() ? args.auditId.trim() : null;
      const periodParam = String(args.period || "30d");
      const period = resolveGestaoPeriod(periodParam);
      const scope = await resolveQualityMcpScope(tenantId, args);
      const statusParam = String(args.status || "done").toLowerCase();
      const npsBandParam = String(args.npsBand || "all").toLowerCase();
      const includeTranscript = args.includeTranscript !== false;
      const messagesPerConversation = Math.min(
        Math.max(Number(args.messagesPerConversation) || 25, 1),
        80,
      );
      const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 25);
      const offset = Math.max(Number(args.offset) || 0, 0);

      const conditions: Array<SQL | undefined> = [eq(aiConversationAudits.tenantId, tenantId)];

      if (auditId) {
        conditions.push(eq(aiConversationAudits.id, auditId));
      } else if (conversationId) {
        conditions.push(eq(aiConversationAudits.conversationId, conversationId));
      } else {
        conditions.push(buildAuditScopeSqlCondition(scope));
        if (statusParam !== "all") {
          conditions.push(eq(aiConversationAudits.status, statusParam));
        }
        conditions.push(
          sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) >= ${period.currentStart.toISOString()}::timestamptz`,
          sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) <= ${period.currentEnd.toISOString()}::timestamptz`,
        );
      }

      if (npsBandParam === "missing_nps") {
        conditions.push(isNull(aiConversationAudits.npsScore));
      } else if (
        npsBandParam === "promoter" ||
        npsBandParam === "passive" ||
        npsBandParam === "detractor"
      ) {
        conditions.push(eq(aiConversationAudits.npsBand, npsBandParam));
      }

      if (typeof args.minNpsScore === "number" && Number.isFinite(args.minNpsScore)) {
        conditions.push(gte(aiConversationAudits.npsScore, Math.round(args.minNpsScore)));
      }
      if (typeof args.maxNpsScore === "number" && Number.isFinite(args.maxNpsScore)) {
        conditions.push(lte(aiConversationAudits.npsScore, Math.round(args.maxNpsScore)));
      }
      if (typeof args.categoryKey === "string" && args.categoryKey.trim()) {
        conditions.push(eq(aiConversationAudits.recurrenceCategoryKey, args.categoryKey.trim()));
      }
      if (typeof args.machineModel === "string" && args.machineModel.trim()) {
        const pat = `%${args.machineModel.trim()}%`;
        conditions.push(
          sql`LOWER(COALESCE(${aiConversationAudits.machineModel}, '')) LIKE LOWER(${pat})`,
        );
      }
      if (args.hasMissingPart === true) {
        conditions.push(eq(aiConversationAudits.hasMissingPartSignal, true));
      } else if (args.hasMissingPart === false) {
        conditions.push(eq(aiConversationAudits.hasMissingPartSignal, false));
      }
      if (typeof args.auditProfile === "string" && args.auditProfile.trim()) {
        conditions.push(eq(aiConversationAudits.auditProfile, args.auditProfile.trim()));
      }

      const auditTimeExpr = sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt})`;

      const rows = await db
        .select({
          id: aiConversationAudits.id,
          conversationId: aiConversationAudits.conversationId,
          operatorId: aiConversationAudits.operatorId,
          sectorId: aiConversationAudits.sectorId,
          contactName: aiConversationAudits.contactName,
          auditProfile: aiConversationAudits.auditProfile,
          status: aiConversationAudits.status,
          errorMessage: aiConversationAudits.errorMessage,
          performanceScore: aiConversationAudits.performanceScore,
          npsScore: aiConversationAudits.npsScore,
          npsBand: aiConversationAudits.npsBand,
          clientSentiment: aiConversationAudits.clientSentiment,
          hadLongResponseGap: aiConversationAudits.hadLongResponseGap,
          hadMissedObjection: aiConversationAudits.hadMissedObjection,
          hadRudeLanguage: aiConversationAudits.hadRudeLanguage,
          hadNoFollowUp: aiConversationAudits.hadNoFollowUp,
          recurrenceCategoryKey: aiConversationAudits.recurrenceCategoryKey,
          recurrenceCategoryLabel: aiConversationAudits.recurrenceCategoryLabel,
          recurrenceSubtheme: aiConversationAudits.recurrenceSubtheme,
          machineModel: aiConversationAudits.machineModel,
          issueResolved: aiConversationAudits.issueResolved,
          hasMissingPartSignal: aiConversationAudits.hasMissingPartSignal,
          summary: aiConversationAudits.summary,
          strengths: aiConversationAudits.strengths,
          weaknesses: aiConversationAudits.weaknesses,
          actionableInsight: aiConversationAudits.actionableInsight,
          rawAiResponse: aiConversationAudits.rawAiResponse,
          auditedAt: aiConversationAudits.auditedAt,
          createdAt: aiConversationAudits.createdAt,
        })
        .from(aiConversationAudits)
        .where(and(...conditions))
        .orderBy(desc(auditTimeExpr))
        .limit(limit)
        .offset(offset);

      const convIds = Array.from(new Set(rows.map((r) => r.conversationId).filter(Boolean)));

      // Hidrata metadados das conversas, logs reais de SLA, sinais de peças faltantes e transcrições em lote
      const [convRows, slaRows, mpRows, transcriptRows] =
        convIds.length > 0
          ? await Promise.all([
              db
                .select({
                  id: conversations.id,
                  queueState: conversations.queueState,
                  operatorId: conversations.operatorId,
                  sectorId: conversations.sectorId,
                  contactPhone: conversations.contactPhone,
                  contactName: contacts.name,
                  lastMessageTime: conversations.lastMessageTime,
                })
                .from(conversations)
                .leftJoin(
                  contacts,
                  and(eq(contacts.id, conversations.contactId), eq(contacts.tenantId, tenantId)),
                )
                .where(
                  and(eq(conversations.tenantId, tenantId), inArray(conversations.id, convIds)),
                ),
              db
                .select({
                  conversationId: responseTimeLogs.conversationId,
                  responseTimeSeconds: responseTimeLogs.responseTimeSeconds,
                  isOverdue: responseTimeLogs.isOverdue,
                  clientMessageAt: responseTimeLogs.clientMessageAt,
                })
                .from(responseTimeLogs)
                .where(
                  and(
                    eq(responseTimeLogs.tenantId, tenantId),
                    inArray(responseTimeLogs.conversationId, convIds),
                  ),
                ),
              db
                .select({
                  id: aiMissingPartsSignals.id,
                  conversationId: aiMissingPartsSignals.conversationId,
                  partNameRaw: aiMissingPartsSignals.partNameRaw,
                  partNameNormalized: aiMissingPartsSignals.partNameNormalized,
                  partType: aiMissingPartsSignals.partType,
                  machineModel: aiMissingPartsSignals.machineModel,
                  evidenceQuote: aiMissingPartsSignals.evidenceQuote,
                  confidence: aiMissingPartsSignals.confidence,
                  status: aiMissingPartsSignals.status,
                  statusNote: aiMissingPartsSignals.statusNote,
                })
                .from(aiMissingPartsSignals)
                .where(
                  and(
                    eq(aiMissingPartsSignals.tenantId, tenantId),
                    inArray(aiMissingPartsSignals.conversationId, convIds),
                  ),
                ),
              includeTranscript
                ? db.execute(sql`
                    WITH ranked AS (
                      SELECT
                        m.id,
                        m.conversation_id,
                        m.sender_type,
                        m.sender_name,
                        m.provider,
                        m.content,
                        m.media_interpretation,
                        m.sent_at,
                        ROW_NUMBER() OVER (PARTITION BY m.conversation_id ORDER BY m.sent_at DESC, m.id DESC) AS rn
                      FROM messages m
                      WHERE m.tenant_id = ${tenantId}
                        AND m.conversation_id IN (${sql.join(
                          convIds.map((id) => sql`${id}`),
                          sql`, `,
                        )})
                        AND m.is_internal_note = false
                        AND m.sender_type IN ('client', 'agent', 'bot')
                    )
                    SELECT *
                    FROM ranked
                    WHERE rn <= ${messagesPerConversation}
                    ORDER BY conversation_id, sent_at ASC, id ASC
                  `)
                : Promise.resolve([]),
            ])
          : [[], [], [], []];

      const convMap = new Map(convRows.map((c) => [c.id, c]));
      const slaByConv = new Map<string, typeof slaRows>();
      for (const s of slaRows) {
        const arr = slaByConv.get(s.conversationId) ?? [];
        arr.push(s);
        slaByConv.set(s.conversationId, arr);
      }
      const mpByConv = new Map<string, typeof mpRows>();
      for (const m of mpRows) {
        const arr = mpByConv.get(m.conversationId) ?? [];
        arr.push(m);
        mpByConv.set(m.conversationId, arr);
      }
      const msgsByConv = new Map<
        string,
        Array<{
          sentAtBrt: string | null;
          senderType: string;
          senderName: string;
          provider: string | null;
          content: string;
          mediaInterpretation: string | null;
        }>
      >();
      for (const m of extractRows<{
        conversation_id: string;
        sender_type: string;
        sender_name: string;
        provider: string | null;
        content: string | null;
        media_interpretation: string | null;
        sent_at: Date | string;
      }>(transcriptRows)) {
        const arr = msgsByConv.get(m.conversation_id) ?? [];
        arr.push({
          sentAtBrt: formatBrtIso(m.sent_at),
          senderType: m.sender_type,
          senderName: m.sender_name,
          provider: m.provider,
          content: (m.content || "").slice(0, 700),
          mediaInterpretation: m.media_interpretation ? m.media_interpretation.slice(0, 400) : null,
        });
        msgsByConv.set(m.conversation_id, arr);
      }

      const items = rows.map((a) => {
        const conv = convMap.get(a.conversationId);
        const convSla = slaByConv.get(a.conversationId) ?? [];
        const validTimes = convSla
          .map((l) => l.responseTimeSeconds)
          .filter((v): v is number => typeof v === "number" && v > 0);
        const avgSec =
          validTimes.length > 0
            ? Math.round(validTimes.reduce((s, v) => s + v, 0) / validTimes.length)
            : null;
        const medianSec = computeMedianSeconds(validTimes);
        const maxSec = validTimes.length > 0 ? Math.max(...validTimes) : null;
        const overdueCount = convSla.filter((l) => l.isOverdue).length;
        const over24hCount = validTimes.filter((v) => v > 86400).length;

        const signals = mpByConv.get(a.conversationId) ?? [];
        const transcript = msgsByConv.get(a.conversationId) ?? [];
        const rawObj =
          a.rawAiResponse && typeof a.rawAiResponse === "object"
            ? (a.rawAiResponse as Record<string, unknown>)
            : null;

        // Sinais automáticos para ajudar o auditor a detectar distorções/alucinações
        const factCheckSignals: string[] = [];
        if (a.status === "done" && a.npsScore === null) {
          factCheckSignals.push("LEGACY_NO_NATIVE_NPS");
        }
        if (
          typeof a.npsScore === "number" &&
          typeof a.performanceScore === "number" &&
          Math.abs(a.npsScore * 10 - a.performanceScore) >= 25
        ) {
          factCheckSignals.push(
            `NPS_VS_QA_DIVERGENCE(nps=${a.npsScore}/10 vs qa=${a.performanceScore}/100)`,
          );
        }
        if (a.hadLongResponseGap && overdueCount === 0 && (maxSec === null || maxSec < 900)) {
          factCheckSignals.push("LONG_GAP_FLAG_WITHOUT_SLA_OVERDUE_LOG");
        }
        if (a.hasMissingPartSignal && signals.length === 0) {
          factCheckSignals.push("MISSING_PART_FLAG_WITHOUT_SIGNAL_ROW");
        }
        if (
          a.status === "done" &&
          (a.auditProfile === "pos_venda" || a.auditProfile === "pecas") &&
          !a.recurrenceCategoryKey
        ) {
          factCheckSignals.push("SERVICE_AUDIT_WITHOUT_RECURRENCE_CATEGORY");
        }
        if (includeTranscript && transcript.length < 3) {
          factCheckSignals.push(`LOW_VISIBLE_MESSAGES(${transcript.length})`);
        }

        const effectiveOpId = a.operatorId || conv?.operatorId || null;
        const effectiveSecId =
          a.sectorId ||
          conv?.sectorId ||
          (effectiveOpId ? scope.opSectorMap.get(effectiveOpId)?.sectorId : null) ||
          null;

        return {
          auditId: a.id,
          conversationId: a.conversationId,
          status: a.status,
          errorMessage: a.errorMessage,
          auditedAtBrt: formatBrtIso(a.auditedAt ?? a.createdAt),
          auditProfile: a.auditProfile,
          contactName: a.contactName || conv?.contactName || "Cliente",
          contactPhone: conv?.contactPhone ?? null,
          queueState: conv?.queueState ?? null,
          operatorId: effectiveOpId,
          operatorName: effectiveOpId
            ? scope.opNameMap.get(effectiveOpId) || effectiveOpId
            : "Sem operador",
          sectorId: effectiveSecId,
          sectorName: effectiveSecId
            ? scope.secNameMap.get(effectiveSecId) || effectiveSecId
            : "Sem setor",
          aiAssessment: {
            calibrationVersion: Number(rawObj?.calibrationVersion ?? 1),
            cycleMetrics: rawObj?.cycleMetrics ?? null,
            npsScore: a.npsScore,
            npsBand: a.npsBand,
            derivedNpsIfLegacy: deriveAuditNpsScore(a),
            performanceScore: a.performanceScore,
            clientSentiment: a.clientSentiment,
            issueResolved: a.issueResolved,
            recurrenceCategoryKey: a.recurrenceCategoryKey,
            recurrenceCategoryLabel: a.recurrenceCategoryLabel,
            recurrenceSubtheme: a.recurrenceSubtheme,
            machineModel: a.machineModel,
            hasMissingPartSignal: a.hasMissingPartSignal,
            flags: {
              hadLongResponseGap: a.hadLongResponseGap,
              hadMissedObjection: a.hadMissedObjection,
              hadRudeLanguage: a.hadRudeLanguage,
              hadNoFollowUp: a.hadNoFollowUp,
            },
            pillarScores: rawObj?.pillarScores ?? null,
            summary: a.summary,
            strengths: a.strengths,
            weaknesses: a.weaknesses,
            actionableInsight: a.actionableInsight,
            directorReview: rawObj?.directorReview ?? null,
          },
          slaFacts: {
            sampleCount: convSla.length,
            avgSeconds: avgSec,
            medianSeconds: medianSec,
            maxSeconds: maxSec,
            overdueCount,
            over24hCount,
            slaPct:
              convSla.length > 0
                ? Math.round(((convSla.length - overdueCount) / convSla.length) * 100)
                : null,
          },
          missingPartsDetected: signals,
          factCheckSignals,
          ...(includeTranscript
            ? {
                transcriptMessageCount: transcript.length,
                transcript,
              }
            : {}),
        };
      });

      return {
        tenantId,
        scopeLabel: scope.scopeLabel,
        periodLabel: conversationId || auditId ? "Busca direta por ID" : period.currentLabel,
        returnedCount: items.length,
        offset,
        limit,
        factCheckSummary: {
          totalWithDivergenceSignals: items.filter((i) => i.factCheckSignals.length > 0).length,
          legacyWithoutNativeNps: items.filter((i) =>
            i.factCheckSignals.includes("LEGACY_NO_NATIVE_NPS"),
          ).length,
          npsVsQaDivergence: items.filter((i) =>
            i.factCheckSignals.some((f) => f.startsWith("NPS_VS_QA_DIVERGENCE")),
          ).length,
          longGapWithoutSlaOverdue: items.filter((i) =>
            i.factCheckSignals.includes("LONG_GAP_FLAG_WITHOUT_SLA_OVERDUE_LOG"),
          ).length,
        },
        items,
      };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 3. get_recurrences_and_machines_audit
    // ═══════════════════════════════════════════════════════════════════════════
    case "get_recurrences_and_machines_audit": {
      const periodParam = String(args.period || "30d");
      const period = resolveGestaoPeriod(periodParam);
      const scope = await resolveQualityMcpScope(tenantId, args);
      const filterCategoryKey =
        typeof args.categoryKey === "string" && args.categoryKey.trim()
          ? args.categoryKey.trim()
          : null;
      const filterMachineModel =
        typeof args.machineModel === "string" && args.machineModel.trim()
          ? args.machineModel.trim()
          : null;
      const includeUnclassifiedSample = args.includeUnclassifiedSample !== false;
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);

      const scopeCond = buildAuditScopeSqlCondition(scope);
      const auditTimeExpr = sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt})`;

      const fetchWindow = async (start: Date, end: Date) =>
        db
          .select({
            id: aiConversationAudits.id,
            conversationId: aiConversationAudits.conversationId,
            operatorId: aiConversationAudits.operatorId,
            sectorId: aiConversationAudits.sectorId,
            contactName: aiConversationAudits.contactName,
            auditProfile: aiConversationAudits.auditProfile,
            npsScore: aiConversationAudits.npsScore,
            performanceScore: aiConversationAudits.performanceScore,
            clientSentiment: aiConversationAudits.clientSentiment,
            recurrenceCategoryKey: aiConversationAudits.recurrenceCategoryKey,
            recurrenceCategoryLabel: aiConversationAudits.recurrenceCategoryLabel,
            recurrenceSubtheme: aiConversationAudits.recurrenceSubtheme,
            machineModel: aiConversationAudits.machineModel,
            issueResolved: aiConversationAudits.issueResolved,
            summary: aiConversationAudits.summary,
            auditedAt: aiConversationAudits.auditedAt,
            createdAt: aiConversationAudits.createdAt,
          })
          .from(aiConversationAudits)
          .where(
            and(
              eq(aiConversationAudits.tenantId, tenantId),
              eq(aiConversationAudits.status, "done"),
              scopeCond,
              sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) >= ${start.toISOString()}::timestamptz`,
              sql`COALESCE(${aiConversationAudits.auditedAt}, ${aiConversationAudits.createdAt}) <= ${end.toISOString()}::timestamptz`,
            ),
          )
          .orderBy(desc(auditTimeExpr));

      const [categories, curAudits, prevAudits] = await Promise.all([
        ensureDefaultRecurrenceCategories(tenantId),
        fetchWindow(period.currentStart, period.currentEnd),
        period.previousStart && period.previousEnd
          ? fetchWindow(period.previousStart, period.previousEnd)
          : Promise.resolve([]),
      ]);

      const catLabelMap = new Map(categories.map((c) => [c.key, c.label]));
      const classifiedCur = curAudits.filter((a) => Boolean(a.recurrenceCategoryKey));
      const unclassifiedCur = curAudits.filter((a) => !a.recurrenceCategoryKey);
      const classifiedPrev = prevAudits.filter((a) => Boolean(a.recurrenceCategoryKey));

      const prevCatCounts = new Map<string, number>();
      for (const a of classifiedPrev) {
        const k = a.recurrenceCategoryKey!;
        prevCatCounts.set(k, (prevCatCounts.get(k) ?? 0) + 1);
      }

      const catGroups = new Map<string, typeof classifiedCur>();
      for (const a of classifiedCur) {
        const k = a.recurrenceCategoryKey!;
        const arr = catGroups.get(k) ?? [];
        arr.push(a);
        catGroups.set(k, arr);
      }

      const byCategory = Array.from(catGroups.entries())
        .map(([key, rows]) => {
          const prevCount = prevCatCounts.get(key) ?? 0;
          const nps = computeNpsSummary(rows.map(getNativeAuditNpsScore));
          const resSample = rows.filter((r) => typeof r.issueResolved === "boolean");
          const subCounts = new Map<string, number>();
          for (const r of rows) {
            const sub = (r.recurrenceSubtheme || "").trim();
            if (sub) subCounts.set(sub, (subCounts.get(sub) ?? 0) + 1);
          }
          return {
            key,
            label: catLabelMap.get(key) || rows[0]?.recurrenceCategoryLabel || key,
            count: rows.length,
            prevCount,
            delta: period.previousStart ? rows.length - prevCount : null,
            deltaPct: period.previousStart ? computeSafeDeltaPct(rows.length, prevCount) : null,
            sharePct:
              classifiedCur.length > 0
                ? Math.round((rows.length / classifiedCur.length) * 1000) / 10
                : 0,
            npsIndex: nps.npsIndex,
            avgNps10: nps.avgNps10,
            resolutionRatePct:
              resSample.length > 0
                ? Math.round(
                    (resSample.filter((r) => r.issueResolved === true).length / resSample.length) *
                      100,
                  )
                : null,
            topSubthemes: Array.from(subCounts.entries())
              .map(([subtheme, count]) => ({ subtheme, count }))
              .sort((a, b) => b.count - a.count)
              .slice(0, 4),
          };
        })
        .sort((a, b) => b.count - a.count);

      // Matriz Máquina × Problemas
      const prevMachCounts = new Map<string, number>();
      for (const a of prevAudits) {
        if (a.machineModel) {
          prevMachCounts.set(a.machineModel, (prevMachCounts.get(a.machineModel) ?? 0) + 1);
        }
      }
      const machGroups = new Map<string, typeof curAudits>();
      for (const a of curAudits) {
        if (!a.machineModel) continue;
        const arr = machGroups.get(a.machineModel) ?? [];
        arr.push(a);
        machGroups.set(a.machineModel, arr);
      }

      const byMachine = Array.from(machGroups.entries())
        .map(([machineModel, rows]) => {
          const prevCount = prevMachCounts.get(machineModel) ?? 0;
          const nps = computeNpsSummary(rows.map(getNativeAuditNpsScore));
          const probMap = new Map<string, { key: string; label: string; count: number }>();
          for (const r of rows) {
            const ck = r.recurrenceCategoryKey || "sem_categoria";
            const cl = catLabelMap.get(ck) || r.recurrenceCategoryLabel || "Sem categoria";
            const curr = probMap.get(ck);
            if (curr) curr.count++;
            else probMap.set(ck, { key: ck, label: cl, count: 1 });
          }
          return {
            machineModel,
            count: rows.length,
            prevCount,
            delta: period.previousStart ? rows.length - prevCount : null,
            deltaPct: period.previousStart ? computeSafeDeltaPct(rows.length, prevCount) : null,
            npsIndex: nps.npsIndex,
            avgNps10: nps.avgNps10,
            topProblems: Array.from(probMap.values())
              .sort((a, b) => b.count - a.count)
              .slice(0, 5),
          };
        })
        .sort((a, b) => b.count - a.count)
        .slice(0, 30);

      const drilldown = curAudits
        .filter((a) => {
          if (filterCategoryKey && a.recurrenceCategoryKey !== filterCategoryKey) return false;
          if (
            filterMachineModel &&
            !normalizeText(a.machineModel).includes(normalizeText(filterMachineModel))
          ) {
            return false;
          }
          return Boolean(a.recurrenceCategoryKey || a.machineModel);
        })
        .slice(0, limit)
        .map((a) => ({
          auditId: a.id,
          conversationId: a.conversationId,
          contactName: a.contactName || "Cliente",
          operatorName: a.operatorId
            ? scope.opNameMap.get(a.operatorId) || a.operatorId
            : "Sem operador",
          sectorName:
            (a.sectorId ? scope.secNameMap.get(a.sectorId) : null) ||
            (a.operatorId ? scope.opSectorMap.get(a.operatorId)?.sectorName : null) ||
            "Sem setor",
          auditProfile: a.auditProfile,
          categoryKey: a.recurrenceCategoryKey,
          categoryLabel:
            (a.recurrenceCategoryKey ? catLabelMap.get(a.recurrenceCategoryKey) : null) ||
            a.recurrenceCategoryLabel,
          subtheme: a.recurrenceSubtheme,
          machineModel: a.machineModel,
          issueResolved: a.issueResolved,
          npsScore: getNativeAuditNpsScore(a),
          summary: a.summary,
          auditedAtBrt: formatBrtIso(a.auditedAt ?? a.createdAt),
        }));

      return {
        tenantId,
        scopeLabel: scope.scopeLabel,
        period: {
          periodKey: period.periodKey,
          currentLabel: period.currentLabel,
          previousLabel: period.previousLabel,
        },
        totals: {
          totalDoneAuditsInPeriod: curAudits.length,
          classifiedCount: classifiedCur.length,
          unclassifiedCount: unclassifiedCur.length,
          withMachineModelCount: curAudits.filter((a) => Boolean(a.machineModel)).length,
        },
        taxonomyCategories: categories.map((c) => ({
          id: c.id,
          key: c.key,
          label: c.label,
          description: c.description,
          isActive: c.isActive,
          appliesToProfiles: c.appliesToProfiles,
        })),
        byCategory,
        byMachine,
        drilldownCases: drilldown,
        ...(includeUnclassifiedSample
          ? {
              unclassifiedSample: unclassifiedCur.slice(0, 10).map((a) => ({
                auditId: a.id,
                conversationId: a.conversationId,
                contactName: a.contactName || "Cliente",
                auditProfile: a.auditProfile,
                npsScore: a.npsScore,
                summary: a.summary,
                auditedAtBrt: formatBrtIso(a.auditedAt ?? a.createdAt),
              })),
            }
          : {}),
      };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 4. get_missing_parts_signals_audit (FACT-CHECKING)
    // ═══════════════════════════════════════════════════════════════════════════
    case "get_missing_parts_signals_audit": {
      const periodParam = String(args.period || "30d");
      const period = resolveGestaoPeriod(periodParam);
      const scope = await resolveQualityMcpScope(tenantId, args);
      const statusFilter = String(args.status || "all").toLowerCase();
      const search = normalizeText(typeof args.search === "string" ? args.search : "");
      const includeContextMessages = args.includeContextMessages !== false;
      const messagesPerSignal = Math.min(Math.max(Number(args.messagesPerSignal) || 12, 1), 30);
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);

      const scopeCond = buildMissingPartsScopeSqlCondition(scope);
      const fetchWindow = async (start: Date, end: Date) =>
        db
          .select({
            id: aiMissingPartsSignals.id,
            conversationId: aiMissingPartsSignals.conversationId,
            auditId: aiMissingPartsSignals.auditId,
            operatorId: aiMissingPartsSignals.operatorId,
            sectorId: aiMissingPartsSignals.sectorId,
            contactId: aiMissingPartsSignals.contactId,
            contactName: aiMissingPartsSignals.contactName,
            partNameRaw: aiMissingPartsSignals.partNameRaw,
            partNameNormalized: aiMissingPartsSignals.partNameNormalized,
            partType: aiMissingPartsSignals.partType,
            machineModel: aiMissingPartsSignals.machineModel,
            evidenceQuote: aiMissingPartsSignals.evidenceQuote,
            confidence: aiMissingPartsSignals.confidence,
            status: aiMissingPartsSignals.status,
            statusNote: aiMissingPartsSignals.statusNote,
            detectedAt: aiMissingPartsSignals.detectedAt,
          })
          .from(aiMissingPartsSignals)
          .where(
            and(
              eq(aiMissingPartsSignals.tenantId, tenantId),
              scopeCond,
              gte(aiMissingPartsSignals.detectedAt, start),
              lte(aiMissingPartsSignals.detectedAt, end),
            ),
          )
          .orderBy(desc(aiMissingPartsSignals.detectedAt));

      const [curRows, prevRows] = await Promise.all([
        fetchWindow(period.currentStart, period.currentEnd),
        period.previousStart && period.previousEnd
          ? fetchWindow(period.previousStart, period.previousEnd)
          : Promise.resolve([]),
      ]);

      const validCur = curRows.filter((r) => r.status !== "false_positive");
      const validPrev = prevRows.filter((r) => r.status !== "false_positive");
      const uniqueModelMap = buildMissingPartUniqueModelMap([...validCur, ...validPrev]);

      const prevCounts = new Map<string, number>();
      for (const r of validPrev) {
        const { groupKey: key } = resolveMissingPartGroupKey(
          r.partNameNormalized,
          r.machineModel,
          uniqueModelMap,
        );
        prevCounts.set(key, (prevCounts.get(key) ?? 0) + 1);
      }

      const rankMap = new Map<
        string,
        {
          partNameDisplay: string;
          partNameNormalized: string;
          partType: string;
          machineModel: string | null;
          count: number;
          openCount: number;
          sentToPurchasingCount: number;
          restockedCount: number;
          distinctClients: Set<string>;
          sampleQuote: string;
          signalIds: string[];
        }
      >();

      for (const r of validCur) {
        const { groupKey: key, effectiveMachineModel } = resolveMissingPartGroupKey(
          r.partNameNormalized,
          r.machineModel,
          uniqueModelMap,
        );
        const clientKey = r.contactId || r.contactName || r.conversationId;
        const curr = rankMap.get(key);
        if (curr) {
          curr.count++;
          curr.partNameDisplay = pickPreferredPartDisplayName(curr.partNameDisplay, r.partNameRaw);
          if (!curr.machineModel && effectiveMachineModel) {
            curr.machineModel = effectiveMachineModel;
          }
          if (r.status === "open") curr.openCount++;
          else if (r.status === "sent_to_purchasing") curr.sentToPurchasingCount++;
          else if (r.status === "restocked") curr.restockedCount++;
          curr.distinctClients.add(clientKey);
          curr.signalIds.push(r.id);
        } else {
          rankMap.set(key, {
            partNameDisplay: r.partNameRaw,
            partNameNormalized: r.partNameNormalized,
            partType: r.partType,
            machineModel: effectiveMachineModel,
            count: 1,
            openCount: r.status === "open" ? 1 : 0,
            sentToPurchasingCount: r.status === "sent_to_purchasing" ? 1 : 0,
            restockedCount: r.status === "restocked" ? 1 : 0,
            distinctClients: new Set([clientKey]),
            sampleQuote: r.evidenceQuote,
            signalIds: [r.id],
          });
        }
      }

      const groupedRanking = Array.from(rankMap.entries())
        .map(([k, g]) => {
          const prevCount = prevCounts.get(k) ?? 0;
          return {
            partNameDisplay: g.partNameDisplay,
            partNameNormalized: g.partNameNormalized,
            partType: g.partType,
            machineModel: g.machineModel,
            count: g.count,
            prevCount,
            delta: period.previousStart ? g.count - prevCount : null,
            distinctClientsCount: g.distinctClients.size,
            openCount: g.openCount,
            sentToPurchasingCount: g.sentToPurchasingCount,
            restockedCount: g.restockedCount,
            sampleQuote: g.sampleQuote,
            signalIds: g.signalIds,
          };
        })
        .sort((a, b) => b.count - a.count);

      const filteredSignals = curRows
        .filter((r) => {
          if (statusFilter === "active" && r.status === "false_positive") return false;
          if (
            ["open", "sent_to_purchasing", "restocked", "false_positive"].includes(statusFilter) &&
            r.status !== statusFilter
          ) {
            return false;
          }
          if (search) {
            const hay = normalizeText(
              `${r.partNameRaw} ${r.machineModel || ""} ${r.contactName || ""} ${r.evidenceQuote}`,
            );
            if (!hay.includes(search)) return false;
          }
          return true;
        })
        .slice(0, limit);

      const convIds = Array.from(new Set(filteredSignals.map((s) => s.conversationId)));
      const msgsByConv = new Map<
        string,
        Array<{ sentAtBrt: string | null; senderType: string; senderName: string; content: string }>
      >();

      if (includeContextMessages && convIds.length > 0) {
        const res = await db.execute(sql`
          WITH ranked AS (
            SELECT
              m.conversation_id,
              m.sender_type,
              m.sender_name,
              m.content,
              m.media_interpretation,
              m.sent_at,
              ROW_NUMBER() OVER (PARTITION BY m.conversation_id ORDER BY m.sent_at DESC, m.id DESC) AS rn
            FROM messages m
            WHERE m.tenant_id = ${tenantId}
              AND m.conversation_id IN (${sql.join(
                convIds.map((id) => sql`${id}`),
                sql`, `,
              )})
              AND m.is_internal_note = false
              AND m.sender_type IN ('client', 'agent')
          )
          SELECT *
          FROM ranked
          WHERE rn <= ${messagesPerSignal}
          ORDER BY conversation_id, sent_at ASC
        `);
        for (const m of extractRows<{
          conversation_id: string;
          sender_type: string;
          sender_name: string;
          content: string | null;
          media_interpretation: string | null;
          sent_at: Date | string;
        }>(res)) {
          const arr = msgsByConv.get(m.conversation_id) ?? [];
          const body = m.media_interpretation
            ? `${(m.content || "").slice(0, 200)} [Mídia: ${m.media_interpretation.slice(0, 300)}]`
            : (m.content || "").slice(0, 500);
          arr.push({
            sentAtBrt: formatBrtIso(m.sent_at),
            senderType: m.sender_type,
            senderName: m.sender_name,
            content: body,
          });
          msgsByConv.set(m.conversation_id, arr);
        }
      }

      return {
        tenantId,
        scopeLabel: scope.scopeLabel,
        period: {
          periodKey: period.periodKey,
          currentLabel: period.currentLabel,
          previousLabel: period.previousLabel,
        },
        kpis: {
          totalActiveSignals: validCur.length,
          prevActiveSignals: validPrev.length,
          deltaPct: period.previousStart
            ? computeSafeDeltaPct(validCur.length, validPrev.length)
            : null,
          falsePositiveCount: curRows.filter((r) => r.status === "false_positive").length,
          openCount: validCur.filter((r) => r.status === "open").length,
          sentToPurchasingCount: validCur.filter((r) => r.status === "sent_to_purchasing").length,
          restockedCount: validCur.filter((r) => r.status === "restocked").length,
          distinctPartsCount: groupedRanking.length,
        },
        groupedRanking,
        signals: filteredSignals.map((r) => ({
          id: r.id,
          conversationId: r.conversationId,
          auditId: r.auditId,
          partNameRaw: r.partNameRaw,
          partNameNormalized: r.partNameNormalized,
          partType: r.partType,
          machineModel: r.machineModel,
          evidenceQuote: r.evidenceQuote,
          confidence: r.confidence,
          status: r.status,
          statusNote: r.statusNote,
          contactName: r.contactName || "Cliente",
          operatorName: r.operatorId
            ? scope.opNameMap.get(r.operatorId) || r.operatorId
            : "Sem operador",
          sectorName:
            (r.sectorId ? scope.secNameMap.get(r.sectorId) : null) ||
            (r.operatorId ? scope.opSectorMap.get(r.operatorId)?.sectorName : null) ||
            "Sem setor",
          detectedAtBrt: formatBrtIso(r.detectedAt),
          ...(includeContextMessages
            ? { contextMessages: msgsByConv.get(r.conversationId) ?? [] }
            : {}),
        })),
      };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 5. get_gestao_highlights_and_deck_preview
    // ═══════════════════════════════════════════════════════════════════════════
    case "get_gestao_highlights_and_deck_preview": {
      const periodParam = String(args.period || "month");
      const mode: DeckMode = args.mode === "individual" ? "individual" : "team";
      const minConvs = Math.max(1, Math.min(500, Number(args.minConvs) || 10));
      const minAudits = Math.max(1, Math.min(200, Number(args.minAudits) || 5));
      const skipAi = args.skipAi !== false;

      const mcpScope = await resolveQualityMcpScope(tenantId, args);
      const searchParams = new URLSearchParams();
      if (mcpScope.selectedSectorIds.length > 0) {
        searchParams.set("scope", "sectors");
        searchParams.set("sectorIds", mcpScope.selectedSectorIds.join(","));
      } else {
        searchParams.set("scope", "all");
      }
      if (mcpScope.requestedOperatorId && mcpScope.requestedOperatorId !== "__not_found__") {
        searchParams.set("operatorId", mcpScope.requestedOperatorId);
      }

      const resolvedScope = resolveGestaoScopeFromData({
        tenantId,
        viewerOperatorId: "__mcp_auditor__",
        viewerOperatorName: "MCP Auditor",
        viewerRestrictFlag: false,
        sectors: mcpScope.allSectors,
        operators: mcpScope.allOperators.map((o) => ({ id: o.id, name: o.name })),
        searchParams,
      });

      const { payload, overrides, cached } = await buildOneOnOneDeck({
        tenantId,
        scope: resolvedScope,
        periodParam,
        mode,
        targetOperatorId:
          mode === "individual" &&
          mcpScope.requestedOperatorId &&
          mcpScope.requestedOperatorId !== "__not_found__"
            ? mcpScope.requestedOperatorId
            : null,
        createdBy: null,
        skipAi,
        forceRegenerate: true,
      });

      const effectiveDeck = applyDeckOverrides(payload, overrides);

      // Calcula pódio Destaques do Mês com transparência de régua mínima
      const activeOps = effectiveDeck.operators.filter((o) => o.handledCurrent > 0);
      const speedEligible = activeOps.filter((o) => o.handledCurrent >= minConvs);
      const speedPool = speedEligible.length > 0 ? speedEligible : activeOps;
      const qualEligible = activeOps.filter((o) => o.auditedCount >= minAudits);
      const qualPool =
        qualEligible.length > 0
          ? qualEligible
          : activeOps.filter((o) => o.auditedCount > 0 || o.avgQaScore !== null);

      const podium = {
        cutoffs: {
          minConvs,
          minAudits,
          speedCutoffRelaxed: speedEligible.length === 0 && activeOps.length > 0,
          qualityCutoffRelaxed: qualEligible.length === 0 && qualPool.length > 0,
        },
        topVolume: [...activeOps].sort((a, b) => b.handledCurrent - a.handledCurrent)[0] ?? null,
        topCompleted:
          [...activeOps]
            .filter((o) => o.completedCurrent > 0)
            .sort((a, b) => b.completedCurrent - a.completedCurrent)[0] ?? null,
        topQuality:
          [...qualPool]
            .filter((o) => o.npsIndex !== null || o.avgQaScore !== null)
            .sort((a, b) => (b.npsIndex ?? -999) - (a.npsIndex ?? -999))[0] ?? null,
        fastestByMedian:
          [...speedPool]
            .filter(
              (o) =>
                (o.medianResponseSeconds !== null && o.medianResponseSeconds > 0) ||
                (o.avgResponseSeconds !== null && o.avgResponseSeconds > 0),
            )
            .sort(
              (a, b) =>
                (a.medianResponseSeconds ?? a.avgResponseSeconds ?? 999999) -
                (b.medianResponseSeconds ?? b.avgResponseSeconds ?? 999999),
            )[0] ?? null,
      };

      const savedDecks = await db
        .select({
          id: oneOnOneDecks.id,
          scopeKey: oneOnOneDecks.scopeKey,
          periodKey: oneOnOneDecks.periodKey,
          mode: oneOnOneDecks.mode,
          targetOperatorId: oneOnOneDecks.targetOperatorId,
          updatedAt: oneOnOneDecks.updatedAt,
        })
        .from(oneOnOneDecks)
        .where(eq(oneOnOneDecks.tenantId, tenantId))
        .orderBy(desc(oneOnOneDecks.updatedAt))
        .limit(10);

      return {
        tenantId,
        cached,
        deckId: effectiveDeck.deckId,
        mode: effectiveDeck.mode,
        scopeLabel: mcpScope.scopeLabel,
        period: {
          periodKey: effectiveDeck.periodKey,
          periodLabel: effectiveDeck.periodLabel,
          previousPeriodLabel: effectiveDeck.previousPeriodLabel,
        },
        executive: effectiveDeck.executive,
        podiumHighlights: {
          cutoffs: podium.cutoffs,
          topVolume: podium.topVolume
            ? {
                operatorName: podium.topVolume.operatorName,
                handledCurrent: podium.topVolume.handledCurrent,
                handledPrevious: podium.topVolume.handledPrevious,
                sharePct: podium.topVolume.sharePct,
              }
            : null,
          topCompleted: podium.topCompleted
            ? {
                operatorName: podium.topCompleted.operatorName,
                completedCurrent: podium.topCompleted.completedCurrent,
                handledCurrent: podium.topCompleted.handledCurrent,
              }
            : null,
          topQuality: podium.topQuality
            ? {
                operatorName: podium.topQuality.operatorName,
                npsIndex: podium.topQuality.npsIndex,
                avgNps10: podium.topQuality.avgNps10,
                avgQaScore: podium.topQuality.avgQaScore,
                auditedCount: podium.topQuality.auditedCount,
              }
            : null,
          fastestByMedian: podium.fastestByMedian
            ? {
                operatorName: podium.fastestByMedian.operatorName,
                medianResponseSeconds: podium.fastestByMedian.medianResponseSeconds,
                avgResponseSeconds: podium.fastestByMedian.avgResponseSeconds,
                over24hCount: podium.fastestByMedian.over24hCount,
                slaPct: podium.fastestByMedian.slaPct,
              }
            : null,
        },
        operators: effectiveDeck.operators,
        recurrences: effectiveDeck.recurrences,
        criticalCases: effectiveDeck.criticalCases,
        cyclePriorities: effectiveDeck.cyclePriorities,
        savedDecksInTenant: savedDecks.map((d) => ({
          ...d,
          updatedAtBrt: formatBrtIso(d.updatedAt),
        })),
      };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // 6. manage_quality_audit_operations (WRITE)
    // ═══════════════════════════════════════════════════════════════════════════
    case "manage_quality_audit_operations": {
      const action = String(args.action || "").trim();

      if (action === "backfill_period") {
        const periodParam = String(args.period || "30d");
        const period = resolveGestaoPeriod(periodParam);
        const scope = await resolveQualityMcpScope(tenantId, args);
        const limit = Math.min(Math.max(Number(args.limit) || 15, 1), 40);
        const includeLegacyWithoutNps = args.includeLegacyWithoutNps !== false;
        const force = args.force === true;

        const scanRes = await AuditService.getInstance().scanAndEnqueueEligibleConversations(
          tenantId,
          {
            limit,
            operatorId:
              scope.requestedOperatorId && scope.requestedOperatorId !== "__not_found__"
                ? scope.requestedOperatorId
                : null,
            operatorIds: !scope.requestedOperatorId ? scope.effectiveOperatorIds : null,
            startDate: period.currentStart,
            endDate: period.currentEnd,
            includeLegacyWithoutNps,
            force,
          },
        );
        invalidateAllGestaoCachesForTenant(tenantId);
        return {
          success: true,
          action,
          tenantId,
          scopeLabel: scope.scopeLabel,
          periodLabel: period.currentLabel,
          enqueuedCount: scanRes.enqueuedCount,
          pendingTotal: scanRes.pendingTotal,
        };
      }

      if (action === "enqueue_conversation") {
        const conversationId = String(args.conversationId || "").trim();
        if (!conversationId) {
          throw new Error("Informe 'conversationId' para enfileirar auditoria.");
        }
        const [conv] = await db
          .select({
            id: conversations.id,
            operatorId: conversations.operatorId,
            contactName: contacts.name,
          })
          .from(conversations)
          .leftJoin(
            contacts,
            and(eq(contacts.id, conversations.contactId), eq(contacts.tenantId, tenantId)),
          )
          .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
          .limit(1);

        if (!conv) {
          throw new Error(`Conversa '${conversationId}' não encontrada no tenant '${tenantId}'.`);
        }

        const res = await AuditService.getInstance().enqueueAudit({
          tenantId,
          conversationId: conv.id,
          operatorId: conv.operatorId,
          contactName: conv.contactName,
          force: args.force !== false,
        });
        AuditService.getInstance().triggerImmediateRun();
        invalidateAllGestaoCachesForTenant(tenantId);
        return {
          success: true,
          action,
          tenantId,
          conversationId: conv.id,
          contactName: conv.contactName,
          enqueued: res.enqueued,
          auditId: res.auditId ?? null,
        };
      }

      if (action === "update_missing_part_status") {
        const validStatuses = new Set([
          "open",
          "sent_to_purchasing",
          "restocked",
          "false_positive",
        ]);
        const status = String(args.status || "").trim();
        if (!validStatuses.has(status)) {
          throw new Error(
            "Status inválido. Use 'open', 'sent_to_purchasing', 'restocked' ou 'false_positive'.",
          );
        }
        const signalIds = Array.isArray(args.signalIds)
          ? args.signalIds.map(String).filter(Boolean)
          : [];
        if (signalIds.length === 0) {
          throw new Error("Informe ao menos um ID em 'signalIds'.");
        }
        const statusNote =
          typeof args.statusNote === "string" ? args.statusNote.trim().slice(0, 300) : undefined;

        const patch: Partial<typeof aiMissingPartsSignals.$inferInsert> = {
          status,
          statusUpdatedBy: null,
          statusUpdatedAt: new Date(),
        };
        if (statusNote !== undefined) {
          patch.statusNote = statusNote;
        } else if (actor?.keyLabel) {
          patch.statusNote = `Atualizado via MCP (${actor.keyLabel})`.slice(0, 300);
        }

        const updated = await db
          .update(aiMissingPartsSignals)
          .set(patch)
          .where(
            and(
              eq(aiMissingPartsSignals.tenantId, tenantId),
              inArray(aiMissingPartsSignals.id, signalIds),
            ),
          )
          .returning({
            id: aiMissingPartsSignals.id,
            partNameRaw: aiMissingPartsSignals.partNameRaw,
            status: aiMissingPartsSignals.status,
          });

        invalidateAllGestaoCachesForTenant(tenantId);
        return {
          success: true,
          action,
          tenantId,
          updatedCount: updated.length,
          updated,
        };
      }

      if (action === "manage_recurrence_category") {
        const categoryAction = String(args.categoryAction || "create").trim();
        if (categoryAction === "create") {
          const label = String(args.label || "")
            .trim()
            .slice(0, 80);
          if (label.length < 2) {
            throw new Error("Informe um 'label' válido com ao menos 2 caracteres.");
          }
          const description = String(args.description || "")
            .trim()
            .slice(0, 300);
          const color =
            typeof args.color === "string" && /^#[0-9a-fA-F]{6}$/.test(args.color.trim())
              ? args.color.trim()
              : "#2563eb";
          const key = slugifyRecurrenceKey(label);
          const existing = await ensureDefaultRecurrenceCategories(tenantId);
          if (existing.some((c) => c.key === key)) {
            throw new Error(`Já existe uma categoria com a chave '${key}'.`);
          }
          const now = new Date();
          const id = `rcat-${tenantId}-${key}-${Date.now().toString(36)}`;
          const [created] = await db
            .insert(recurrenceCategories)
            .values({
              id,
              tenantId,
              key,
              label,
              description,
              appliesToProfiles: ["pos_venda", "pecas", "geral"],
              color,
              sortOrder: (existing.length + 1) * 10,
              isActive: true,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          invalidateAllGestaoCachesForTenant(tenantId);
          return { success: true, action, categoryAction, tenantId, category: created };
        }

        if (categoryAction === "toggle") {
          const categoryId = String(args.categoryId || "").trim();
          if (!categoryId) throw new Error("Informe 'categoryId' para alternar a categoria.");
          const isActive = Boolean(args.isActive);
          const [updated] = await db
            .update(recurrenceCategories)
            .set({ isActive, updatedAt: new Date() })
            .where(
              and(
                eq(recurrenceCategories.id, categoryId),
                eq(recurrenceCategories.tenantId, tenantId),
              ),
            )
            .returning();
          if (!updated) throw new Error(`Categoria '${categoryId}' não encontrada neste tenant.`);
          invalidateAllGestaoCachesForTenant(tenantId);
          return { success: true, action, categoryAction, tenantId, category: updated };
        }

        throw new Error(`categoryAction inválido: '${categoryAction}'. Use 'create' ou 'toggle'.`);
      }

      throw new Error(`Ação desconhecida em manage_quality_audit_operations: '${action}'.`);
    }

    default:
      throw new Error(`Ferramenta MCP de Qualidade desconhecida: '${name}'.`);
  }
}
