import crypto from "node:crypto";
import { and, asc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  aiUsageLogs,
  crmDeals,
  marketingAttributionAudits,
  marketingBackfillJobs,
  marketingCwrClassificationAudits,
  marketingPhraseDeparaRules,
  rdMarketingFlows,
} from "../../db/schema";
import {
  applyMarketingBackfillJob,
  controlMarketingBackfillJob,
  createMarketingBackfillJob,
  processRunningMarketingBackfillJobs,
  type BackfillFilters,
  type BackfillJobType,
} from "../marketing/backfill-engine";
import {
  reclassifyDealOnDemand,
  resolveClassificationAudit,
  setDealClassificationLock,
} from "../marketing/cwr-classification-reeval";
import {
  CWR_SEMI_PERSONNALITE_FIELD_NAME,
  CWR_SEMI_PERSONNALITE_OPTIONS,
  ensureCwrCustomFields,
  mapOptionIdToLineLabel,
  normalizeCwrLineLabel,
  resolveCwrCustomFieldRefs,
  writeDealCwrClassification,
  type CwrMachineLineLabel,
} from "../marketing/cwr-custom-fields";
import {
  getMarketingAuditSettings,
  upsertMarketingAuditSettings,
  type MarketingAuditSettingsPatch,
} from "../marketing/marketing-audit-settings";
import {
  createPhraseDeparaRule,
  deletePhraseDeparaRule,
  listPhraseDeparaRules,
  matchPhraseAgainstDeparaRules,
  normalizePhraseForDepara,
  seedDefaultPhraseDeparaRules,
  updatePhraseDeparaRule,
  type CreatePhraseDeparaRuleInput,
  type UpdatePhraseDeparaRuleInput,
} from "../marketing/phrase-depara-matcher";
import { resolveAttributionAudit } from "../marketing/rd-wa-attribution-engine";
import { dispatchMarketingClassificationWebhook } from "../webhooks/dispatcher";
import {
  buildClassificationCoverageByOperator,
  buildWalletSanitationQueue,
  type CanonicalWalletSector,
} from "../crm/wallet-sanitation-service";
import { buildTriageAssertivenessDigest } from "../crm/reports/triage-assertiveness-weekly";
import type { McpToolDefinition, McpWriteActorContext } from "./valem-tecfag-mcp-write-tools";

const TENANT_ID_PROP = {
  type: "string",
  enum: ["tecfag", "valem"],
  default: "tecfag",
  description:
    "Tenant alvo ('tecfag' ou 'valem'). Ignorado quando a chave MCP está travada em um tenant.",
};

export const MCP_MARKETING_AUDIT_TOOLS: McpToolDefinition[] = [
  {
    name: "get_marketing_audit_settings",
    access: "read",
    description:
      "[LEITURA] Retorna a configuração atual da Auditoria MKT do tenant (status opt-in, janelas RD×WhatsApp, toggles dos 4 gatilhos pós-transferência, campos CWR provisionados, fluxos RD e KPIs resumidos de fila/distribuição CWR).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        includeOverviewKpis: {
          type: "boolean",
          default: true,
          description:
            "Quando true (padrão), inclui os KPIs resumidos da Auditoria MKT (fila pendente, distribuição SEMI×Personnalité, cards sem campanha 30d e custo Vertex AI do mês).",
        },
      },
    },
  },
  {
    name: "update_marketing_audit_settings",
    access: "write",
    description:
      "[ESCRITA] Atualiza configurações da Auditoria MKT do tenant (ligar/desligar módulo opt-in, Auto-Merge, janela RD×WhatsApp em segundos, lookback RD atrasado, limiar de confiança e toggles dos 4 gatilhos pós-transferência). Opcionalmente provisiona os 2 campos CWR (`provisionCwrFields: true`) e carrega as 12 regras De-Para padrão (`seedDefaultDeparaRules: true`) em 1 chamada.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        enabled: {
          type: "boolean",
          description: "Liga ou desliga o módulo Auditoria MKT no tenant.",
        },
        attributionEnabled: {
          type: "boolean",
          description: "Ativa/pausa o motor bidirecional de atribuição RD × WhatsApp.",
        },
        attributionAutoMerge: {
          type: "boolean",
          description:
            "Quando true, unifica automaticamente candidato único (Fluxo + DDD + 3 min); quando false, opera em modo 100% fila de aprovação.",
        },
        windowBeforeSeconds: {
          type: "number",
          description: "Tolerância em segundos antes da conversão RD (padrão 30).",
        },
        windowAfterSeconds: {
          type: "number",
          description: "Janela em segundos após a conversão RD (padrão 180 = 3 min).",
        },
        delayedRdLookbackMinutes: {
          type: "number",
          description: "Lookback em minutos para webhooks RD atrasados na Direção B (padrão 60).",
        },
        cwrClassificationEnabled: {
          type: "boolean",
          description: "Ativa/pausa a classificação SEMI/Personnalité e Máquina de Interesse.",
        },
        cwrConfidenceThreshold: {
          type: "number",
          description: "Limiar mínimo de confiança (0.50 a 1.00, padrão 0.85) para auto-aplicação.",
        },
        triggerOnValueChange: {
          type: "boolean",
          description: "Gatilho pós-transferência #1: reavaliar ao alterar valor da negociação.",
        },
        triggerOnProductsChange: {
          type: "boolean",
          description: "Gatilho pós-transferência #2: reavaliar ao alterar produtos da negociação.",
        },
        triggerOnOwnerChange: {
          type: "boolean",
          description:
            "Gatilho pós-transferência #3: reavaliar ao alterar responsável da negociação.",
        },
        triggerOnDealWon: {
          type: "boolean",
          description: "Gatilho pós-transferência #4: reavaliar ao marcar negociação como vendida.",
        },
        reevalDebounceSeconds: {
          type: "number",
          description: "Debounce/agrupamento em segundos por card (padrão 20).",
        },
        bulkIgnoreThreshold: {
          type: "number",
          description:
            "Tamanho mínimo de lote em massa para ignorar gatilhos automáticos (padrão 10).",
        },
        provisionCwrFields: {
          type: "boolean",
          default: false,
          description:
            "Quando true, cria/vincula idempotentemente os campos SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE no FUNIL CWR + funis comerciais irmãos.",
        },
        seedDefaultDeparaRules: {
          type: "boolean",
          default: false,
          description:
            "Quando true, carrega idempotentemente as 12 regras De-Para padrão vinculadas aos fluxos RD ativos do tenant.",
        },
      },
    },
  },
  {
    name: "manage_marketing_depara_rule",
    access: "write",
    description:
      "[ESCRITA] Gerencia regras De-Para de frases iniciais do WhatsApp na Auditoria MKT: criar (`create`), atualizar (`update`), remover (`delete`), carregar as 12 regras padrão (`seed_defaults`) ou simular uma frase real (`simulate`).",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        tenantId: TENANT_ID_PROP,
        action: {
          type: "string",
          enum: ["create", "update", "delete", "seed_defaults", "simulate"],
          description: "Ação a executar sobre as regras De-Para.",
        },
        id: {
          type: "string",
          description: "ID da regra (obrigatório em 'update' e 'delete').",
        },
        text: {
          type: "string",
          description: "Texto de mensagem WhatsApp a testar (usado em 'simulate').",
        },
        includeDisabled: {
          type: "boolean",
          default: false,
          description: "Em 'simulate', se true inclui regras desativadas na simulação.",
        },
        phrase: {
          type: "string",
          description: "Frase inicial do WhatsApp (obrigatória em 'create').",
        },
        ruleType: {
          type: "string",
          enum: ["rd_conversion", "fixed_source"],
          description:
            "'rd_conversion' (casa com fluxos RD) ou 'fixed_source' (aplica campanha + fonte fixa direto).",
        },
        primaryCampaign: {
          type: "string",
          description:
            "Nome da campanha/ponto de conversão principal (ex.: 'Botão Whatsapp | Site Tecfag').",
        },
        secondaryCampaign: {
          type: "string",
          description: "Segunda campanha possível (ex.: frase ambígua de Personnalité).",
        },
        rdFlowIds: {
          type: "array",
          items: { type: "string" },
          description: "IDs dos fluxos RD Marketing vinculados à regra.",
        },
        fixedSource: {
          type: "string",
          description: "Fonte canônica para 'fixed_source' (ex.: 'Busca Paga | Meta').",
        },
        ambiguousRequiresReview: {
          type: "boolean",
          description: "Quando true, envia para revisão manual se não houver match RD.",
        },
        priority: {
          type: "number",
          description: "Prioridade de matching (menor número avalia primeiro, padrão 100).",
        },
        enabled: {
          type: "boolean",
          description: "Habilita ou desabilita a regra.",
        },
        notes: {
          type: "string",
          description: "Observação operacional opcional sobre a regra.",
        },
      },
    },
  },
  {
    name: "resolve_marketing_attribution_audit",
    access: "write",
    description:
      "[ESCRITA] Resolve um item pendente da fila de Atribuição RD × WhatsApp na Auditoria MKT: aprovar merge/atribuição (`approve`), aplicar somente a campanha do De-Para sem merge (`apply_phrase_only`) ou rejeitar (`reject`).",
    inputSchema: {
      type: "object",
      required: ["auditId", "action"],
      properties: {
        tenantId: TENANT_ID_PROP,
        auditId: {
          type: "string",
          description: "ID do registro em marketing_attribution_audits.",
        },
        action: {
          type: "string",
          enum: ["approve", "reject", "apply_phrase_only"],
          description: "Decisão de resolução.",
        },
        selectedRdCaptureId: {
          type: "string",
          description: "ID da captura RD escolhida (quando houver 2+ candidatos empatados).",
        },
        selectedWaCaptureId: {
          type: "string",
          description: "ID da captura WhatsApp escolhida (em colisão Direção B).",
        },
        selectedWinnerDealId: {
          type: "string",
          description: "ID do deal sobrevivente escolhido (opcional).",
        },
        selectedCampaign: {
          type: "string",
          description:
            "Campanha explícita escolhida quando action='apply_phrase_only' em regra ambígua (ex.: primária ou secundária).",
        },
        note: {
          type: "string",
          description: "Nota/justificativa opcional registrada na auditoria.",
        },
      },
    },
  },
  {
    name: "resolve_marketing_classification_audit",
    access: "write",
    description:
      "[ESCRITA] Aprova (`approve`) ou rejeita (`reject`) uma sugestão pendente na fila de Classificação CWR (`SEMI - PERSONNALITÉ` e `MÁQUINA DE INTERESSE`), com suporte a override manual dos valores e trava posterior (`lockAfter: true`).",
    inputSchema: {
      type: "object",
      required: ["auditId", "decision"],
      properties: {
        tenantId: TENANT_ID_PROP,
        auditId: {
          type: "string",
          description: "ID do registro em marketing_cwr_classification_audits.",
        },
        decision: {
          type: "string",
          enum: ["approve", "reject"],
          description: "Decisão sobre a sugestão pendente.",
        },
        overrideLine: {
          type: "string",
          enum: [...CWR_SEMI_PERSONNALITE_OPTIONS],
          description: "Sobrescreve opcionalmente SEMI - PERSONNALITÉ antes de aplicar.",
        },
        overrideMachine: {
          type: "string",
          description: "Sobrescreve opcionalmente MÁQUINA DE INTERESSE antes de aplicar.",
        },
        lockAfter: {
          type: "boolean",
          default: false,
          description: "Se true, ativa a trava manual no card após aprovar.",
        },
        note: {
          type: "string",
          description: "Justificativa opcional da revisão.",
        },
      },
    },
  },
  {
    name: "manage_deal_cwr_classification",
    access: "write",
    description:
      "[ESCRITA] Opera diretamente a classificação CWR de um card específico: travar (`lock`), destravar (`unlock`), reavaliar sob demanda com o Fagner (`reeval`) ou definir manualmente `SEMI - PERSONNALITÉ` e `MÁQUINA DE INTERESSE` com auditoria (`set_manual`).",
    inputSchema: {
      type: "object",
      required: ["dealId", "action"],
      properties: {
        tenantId: TENANT_ID_PROP,
        dealId: {
          type: "string",
          description: "ID da negociação no CRM.",
        },
        action: {
          type: "string",
          enum: ["lock", "unlock", "reeval", "set_manual"],
          description: "Operação a executar no card.",
        },
        reason: {
          type: "string",
          description: "Motivo da trava ou justificativa da classificação manual.",
        },
        force: {
          type: "boolean",
          default: false,
          description:
            "Em 'reeval', força reavaliação mesmo se o card estiver travado manualmente.",
        },
        semiPersonnalite: {
          type: "string",
          enum: [...CWR_SEMI_PERSONNALITE_OPTIONS],
          description: "Em 'set_manual', modalidade SEMI - PERSONNALITÉ a gravar.",
        },
        machineOfInterest: {
          type: "string",
          description: "Em 'set_manual', máquina de interesse a gravar.",
        },
        lockAfter: {
          type: "boolean",
          default: false,
          description: "Em 'set_manual', se true também trava o card contra gatilhos automáticos.",
        },
      },
    },
  },
  {
    name: "run_marketing_backfill",
    access: "write",
    description:
      "[ESCRITA] Controla jobs de Backfill Histórico da Auditoria MKT: iniciar Dry-Run (`create_dry_run` — gera prévia + estimativa de custo Vertex AI sem alterar cards), aplicar lote revisado (`apply`), pausar (`pause`), retomar (`resume`) ou cancelar (`cancel`).",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        tenantId: TENANT_ID_PROP,
        action: {
          type: "string",
          enum: ["create_dry_run", "apply", "pause", "resume", "cancel"],
          description: "Ação sobre o job de backfill.",
        },
        jobType: {
          type: "string",
          enum: ["cwr_classification", "rd_wa_attribution"],
          description:
            "Obrigatório em 'create_dry_run': 'cwr_classification' (classificar FUNIL CWR) ou 'rd_wa_attribution' (varredura retroativa De-Para).",
        },
        jobId: {
          type: "string",
          description: "Obrigatório em 'apply', 'pause', 'resume' e 'cancel'.",
        },
        itemIds: {
          type: "array",
          items: { type: "string" },
          description:
            "Em 'apply', lista opcional de IDs específicos de itens do Dry-Run a aplicar (se omitido, aplica todos elegíveis).",
        },
        filters: {
          type: "object",
          description: "Filtros opcionais para 'create_dry_run'.",
          properties: {
            createdFrom: {
              type: "string",
              description: "Data inicial ISO (YYYY-MM-DD ou ISO 8601).",
            },
            createdTo: { type: "string", description: "Data final ISO (YYYY-MM-DD ou ISO 8601)." },
            statuses: {
              type: "array",
              items: { type: "string", enum: ["open", "won", "lost"] },
              description: "Status de cards incluídos (ex.: ['open', 'won']).",
            },
            excludeBlackNovemberBulk2211: {
              type: "boolean",
              default: true,
              description: "Quando true, exclui a carga em massa Black November de 22/11.",
            },
            onlyEmpty: {
              type: "boolean",
              default: true,
              description: "Quando true, processa apenas cards ainda vazios/sem preenchimento.",
            },
            limit: {
              type: "number",
              description: "Teto opcional de cards avaliados no lote.",
            },
          },
        },
      },
    },
  },
  {
    name: "get_wallet_sanitation_queue",
    access: "read",
    description:
      "[LEITURA · N6] Lista os cards parados no setor errado dentro da carteira de cada vendedor, com resumo por vendedor, matriz Setor da Carteira → Setor Esperado e lista paginada de cards. Somente leitura (respeita decisão Item 23: não move nenhum card).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        status: {
          type: "string",
          enum: ["all", "open", "lost", "won", "paused"],
          default: "all",
          description: "Filtro de status dos cards ('all', 'open', 'lost', 'won' ou 'paused').",
        },
        operatorId: {
          type: "string",
          description: "Opcional: filtra os cards de um vendedor específico.",
        },
        walletSector: {
          type: "string",
          enum: ["MAQUINAS", "PERSONNALITE", "PECAS", "POS_VENDA", "SUPORTE", "FINANCEIRO", "SDR"],
          description: "Opcional: filtra pelo setor da carteira do vendedor.",
        },
        expectedSector: {
          type: "string",
          enum: ["MAQUINAS", "PERSONNALITE", "PECAS", "POS_VENDA", "SUPORTE", "FINANCEIRO", "SDR"],
          description: "Opcional: filtra pelo setor esperado do card.",
        },
        search: {
          type: "string",
          description: "Opcional: busca livre por título, vendedor, funil ou ID.",
        },
        limit: {
          type: "number",
          default: 100,
          description: "Máximo de cards retornados na página (1 a 500).",
        },
        offset: {
          type: "number",
          default: 0,
          description: "Deslocamento para paginação.",
        },
      },
    },
  },
  {
    name: "get_classification_coverage_by_operator",
    access: "read",
    description:
      "[LEITURA · N1] Retorna o indicador de cobertura da classificação SEMI × Personnalité por vendedor (% da carteira total e % da carteira em aberto já classificada, com distribuição por linha).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        scope: {
          type: "string",
          enum: ["all", "commercial"],
          default: "all",
          description:
            "'all' inclui toda a base (exceto Lixeira/Teste); 'commercial' restringe aos funis comerciais CWR/Máquinas/Personnalité.",
        },
      },
    },
  },
  {
    name: "get_triage_assertiveness_digest",
    access: "read",
    description:
      "[LEITURA · N7] Retorna o relatório contínuo/semanal de assertividade do pré-vendas: taxa de acerto IA × SDR (setor, linha, operador), divergências do período, aprovações sem justificativa, passagens sem classificação e os Dois Relógios (Relógio A = Fagner; Relógio B = fila pré-vendas em tempo útil BRT 08h–18h seg–sex por faixa de entrada).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: TENANT_ID_PROP,
        dateFrom: {
          type: "string",
          description: "Data inicial YYYY-MM-DD (BRT). Padrão: últimos 7 dias.",
        },
        dateTo: {
          type: "string",
          description: "Data final YYYY-MM-DD (BRT). Padrão: hoje.",
        },
        days: {
          type: "number",
          default: 7,
          description: "Janela em dias caso dateFrom/dateTo não sejam informados (1 a 90; padrão 7).",
        },
      },
    },
  },
];

export const MCP_MARKETING_AUDIT_TOOL_LABELS_PT: Record<string, string> = {
  get_marketing_audit_settings: "Consultar Configuração & KPIs da Auditoria MKT",
  update_marketing_audit_settings: "Atualizar Configuração / Ativar Auditoria MKT",
  manage_marketing_depara_rule: "Gerenciar Regras De-Para (Auditoria MKT)",
  resolve_marketing_attribution_audit: "Resolver Fila de Atribuição RD × WhatsApp",
  resolve_marketing_classification_audit: "Resolver Fila de Classificação CWR",
  manage_deal_cwr_classification: "Gerenciar Classificação CWR do Card",
  run_marketing_backfill: "Executar / Controlar Backfill Histórico MKT",
  get_wallet_sanitation_queue: "Consultar Fila de Saneamento de Carteiras (N6)",
  get_classification_coverage_by_operator: "Consultar Cobertura de Classificação por Vendedor (N1)",
  get_triage_assertiveness_digest: "Consultar Relatório Contínuo de Assertividade SDR (N7)",
};

const MARKETING_AUDIT_TOOL_NAMES = new Set(MCP_MARKETING_AUDIT_TOOLS.map((t) => t.name));

export function isMarketingAuditMcpTool(name: string): boolean {
  return MARKETING_AUDIT_TOOL_NAMES.has(name);
}

function resolveMcpActorLabel(actor?: McpWriteActorContext): {
  actorId: string;
  actorName: string;
} {
  const keyId = actor?.keyId?.trim() || "mcp";
  const keyLabel = actor?.keyLabel?.trim() || actor?.clientName?.trim() || "Conector MCP";
  return {
    actorId: `mcp:${keyId}`,
    actorName: keyLabel,
  };
}

function extractSettingsPatch(args: Record<string, unknown>): MarketingAuditSettingsPatch {
  const patch: MarketingAuditSettingsPatch = {};
  if (typeof args.enabled === "boolean") patch.enabled = args.enabled;
  if (typeof args.attributionEnabled === "boolean") {
    patch.attributionEnabled = args.attributionEnabled;
  }
  if (typeof args.attributionAutoMerge === "boolean") {
    patch.attributionAutoMerge = args.attributionAutoMerge;
  }
  if (typeof args.windowBeforeSeconds === "number" && Number.isFinite(args.windowBeforeSeconds)) {
    patch.windowBeforeSeconds = args.windowBeforeSeconds;
  }
  if (typeof args.windowAfterSeconds === "number" && Number.isFinite(args.windowAfterSeconds)) {
    patch.windowAfterSeconds = args.windowAfterSeconds;
  }
  if (
    typeof args.delayedRdLookbackMinutes === "number" &&
    Number.isFinite(args.delayedRdLookbackMinutes)
  ) {
    patch.delayedRdLookbackMinutes = args.delayedRdLookbackMinutes;
  }
  if (typeof args.cwrClassificationEnabled === "boolean") {
    patch.cwrClassificationEnabled = args.cwrClassificationEnabled;
  }
  if (
    typeof args.cwrConfidenceThreshold === "number" &&
    Number.isFinite(args.cwrConfidenceThreshold)
  ) {
    patch.cwrConfidenceThreshold = args.cwrConfidenceThreshold;
  }
  if (typeof args.triggerOnValueChange === "boolean") {
    patch.triggerOnValueChange = args.triggerOnValueChange;
  }
  if (typeof args.triggerOnProductsChange === "boolean") {
    patch.triggerOnProductsChange = args.triggerOnProductsChange;
  }
  if (typeof args.triggerOnOwnerChange === "boolean") {
    patch.triggerOnOwnerChange = args.triggerOnOwnerChange;
  }
  if (typeof args.triggerOnDealWon === "boolean") {
    patch.triggerOnDealWon = args.triggerOnDealWon;
  }
  if (
    typeof args.reevalDebounceSeconds === "number" &&
    Number.isFinite(args.reevalDebounceSeconds)
  ) {
    patch.reevalDebounceSeconds = args.reevalDebounceSeconds;
  }
  if (typeof args.bulkIgnoreThreshold === "number" && Number.isFinite(args.bulkIgnoreThreshold)) {
    patch.bulkIgnoreThreshold = args.bulkIgnoreThreshold;
  }
  return patch;
}

async function computeQuickOverviewKpis(
  tenantId: string,
  settings: Awaited<ReturnType<typeof getMarketingAuditSettings>>,
  refs: Awaited<ReturnType<typeof resolveCwrCustomFieldRefs>>,
) {
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));

  const [
    attrStatusRows,
    pendingClassRows,
    missing30dRows,
    activeRulesRows,
    activeJobsRows,
    aiRows,
  ] = await Promise.all([
    db
      .select({
        status: marketingAttributionAudits.status,
        cnt: sql<number>`COUNT(*)::int`,
      })
      .from(marketingAttributionAudits)
      .where(eq(marketingAttributionAudits.tenantId, tenantId))
      .groupBy(marketingAttributionAudits.status),
    db
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(marketingCwrClassificationAudits)
      .where(
        and(
          eq(marketingCwrClassificationAudits.tenantId, tenantId),
          eq(marketingCwrClassificationAudits.status, "pending_review"),
        ),
      ),
    db
      .select({
        missingCampaign: sql<number>`COUNT(*) FILTER (WHERE ${crmDeals.campaign} IS NULL OR btrim(${crmDeals.campaign}) = '')::int`,
        missingSource: sql<number>`COUNT(*) FILTER (WHERE ${crmDeals.source} IS NULL OR btrim(${crmDeals.source}) = '')::int`,
      })
      .from(crmDeals)
      .where(
        and(
          eq(crmDeals.tenantId, tenantId),
          eq(crmDeals.isTest, false),
          gte(crmDeals.createdAt, thirtyDaysAgo),
        ),
      ),
    db
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(marketingPhraseDeparaRules)
      .where(
        and(
          eq(marketingPhraseDeparaRules.tenantId, tenantId),
          eq(marketingPhraseDeparaRules.enabled, true),
        ),
      ),
    db
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(marketingBackfillJobs)
      .where(
        and(
          eq(marketingBackfillJobs.tenantId, tenantId),
          inArray(marketingBackfillJobs.status, ["pending", "running", "ready_to_apply"]),
        ),
      ),
    db
      .select({ costUsd: aiUsageLogs.costUsd })
      .from(aiUsageLogs)
      .where(
        and(
          eq(aiUsageLogs.tenantId, tenantId),
          eq(aiUsageLogs.feature, "mkt_classification_audit"),
          gte(aiUsageLogs.createdAt, monthStart),
        ),
      ),
  ]);

  const cwrDistribution: Record<string, number> = {
    Semi: 0,
    Personnalité: 0,
    Ambos: 0,
    "Não se aplica / Indefinido": 0,
    unclassified: 0,
  };

  const cwrPipelineId = refs.cwrPipelineId ?? settings.cwrPipelineId ?? null;
  if (cwrPipelineId) {
    const fieldId = refs.semiPersonnaliteField?.id ?? settings.semiPersonnaliteFieldId ?? null;
    const fieldName = refs.semiPersonnaliteField?.name ?? CWR_SEMI_PERSONNALITE_FIELD_NAME;
    const rawExpr = fieldId
      ? sql<
          string | null
        >`COALESCE(${crmDeals.customFields}->>${fieldId}, ${crmDeals.customFields}->>${fieldName})`
      : sql<string | null>`${crmDeals.customFields}->>${fieldName}`;

    const distRows = await db
      .select({
        rawVal: rawExpr,
        cnt: sql<number>`COUNT(*)::int`,
      })
      .from(crmDeals)
      .where(
        and(
          eq(crmDeals.tenantId, tenantId),
          eq(crmDeals.isTest, false),
          or(
            eq(crmDeals.pipelineId, cwrPipelineId),
            eq(crmDeals.originalPipelineId, cwrPipelineId),
          ),
        ),
      )
      .groupBy(sql`1`);

    for (const row of distRows) {
      const cnt = Number(row.cnt || 0);
      if (cnt <= 0) continue;
      const canonical = mapOptionIdToLineLabel(refs.semiPersonnaliteField, row.rawVal);
      if (canonical) cwrDistribution[canonical] = (cwrDistribution[canonical] ?? 0) + cnt;
      else cwrDistribution.unclassified += cnt;
    }
  }

  let totalAttributionAudits = 0;
  let autoMergedCount = 0;
  let pendingAttributionReviews = 0;
  for (const row of attrStatusRows) {
    const cnt = Number(row.cnt || 0);
    totalAttributionAudits += cnt;
    if (row.status === "auto_merged") autoMergedCount = cnt;
    else if (row.status === "pending_review") pendingAttributionReviews = cnt;
  }

  const pendingClassificationReviews = Number(pendingClassRows[0]?.cnt || 0);
  const monthAiCostUsd = Number(
    aiRows
      .reduce((acc, r) => acc + (Number.parseFloat(String(r.costUsd || "0")) || 0), 0)
      .toFixed(6),
  );

  return {
    totalAttributionAudits,
    autoMergedCount,
    pendingAttributionReviews,
    pendingClassificationReviews,
    totalPendingReviews: pendingAttributionReviews + pendingClassificationReviews,
    dealsMissingCampaign30d: Number(missing30dRows[0]?.missingCampaign || 0),
    dealsMissingSource30d: Number(missing30dRows[0]?.missingSource || 0),
    cwrDistribution,
    activeDeparaRulesCount: Number(activeRulesRows[0]?.cnt || 0),
    activeBackfillJobsCount: Number(activeJobsRows[0]?.cnt || 0),
    monthAiCostUsd,
    monthAiCalls: aiRows.length,
  };
}

export async function executeMarketingAuditMcpTool(
  name: string,
  args: Record<string, unknown>,
  tenantId: string,
  actor?: McpWriteActorContext,
): Promise<unknown> {
  const { actorId, actorName } = resolveMcpActorLabel(actor);

  switch (name) {
    case "get_marketing_audit_settings": {
      const includeOverviewKpis = args.includeOverviewKpis !== false;
      const [settings, refs, flowRows] = await Promise.all([
        getMarketingAuditSettings(tenantId),
        resolveCwrCustomFieldRefs(tenantId, { skipCache: true }),
        db
          .select({ id: rdMarketingFlows.id, settings: rdMarketingFlows.settings })
          .from(rdMarketingFlows)
          .where(eq(rdMarketingFlows.tenantId, tenantId))
          .orderBy(asc(rdMarketingFlows.createdAt)),
      ]);

      const kpis = includeOverviewKpis
        ? await computeQuickOverviewKpis(tenantId, settings, refs)
        : undefined;

      return {
        tenantId,
        settings,
        cwrFieldsProvisioned: {
          ready: Boolean(refs.semiPersonnaliteField && refs.machineInterestField),
          semiPersonnaliteFieldId:
            refs.semiPersonnaliteField?.id ?? settings.semiPersonnaliteFieldId ?? null,
          machineInterestFieldId:
            refs.machineInterestField?.id ?? settings.machineInterestFieldId ?? null,
          cwrPipelineId: refs.cwrPipelineId ?? settings.cwrPipelineId ?? null,
          options: refs.semiPersonnaliteField?.options ?? [],
        },
        rdFlows: flowRows.map((f) => ({
          id: f.id,
          name: f.settings?.name?.trim() || f.id,
          enabled: Boolean(f.settings?.enabled),
        })),
        ...(kpis ? { kpis } : {}),
      };
    }

    case "update_marketing_audit_settings": {
      const patch = extractSettingsPatch(args);
      const provisionCwrFields = args.provisionCwrFields === true;
      const seedDefaultDeparaRules = args.seedDefaultDeparaRules === true;

      if (Object.keys(patch).length === 0 && !provisionCwrFields && !seedDefaultDeparaRules) {
        throw new Error(
          "Informe ao menos um campo de configuração, 'provisionCwrFields: true' ou 'seedDefaultDeparaRules: true'.",
        );
      }

      if (Object.keys(patch).length > 0) {
        await upsertMarketingAuditSettings(tenantId, patch, actorId);
      }

      const cwrFields = provisionCwrFields
        ? await ensureCwrCustomFields(tenantId, { operatorId: actorId })
        : await resolveCwrCustomFieldRefs(tenantId, { skipCache: true });

      const seededRules = seedDefaultDeparaRules
        ? await seedDefaultPhraseDeparaRules(tenantId)
        : null;

      const updatedSettings = await getMarketingAuditSettings(tenantId);

      return {
        tenantId,
        settings: updatedSettings,
        cwrFieldsProvisioned: {
          ready: Boolean(cwrFields.semiPersonnaliteField && cwrFields.machineInterestField),
          semiPersonnaliteFieldId:
            cwrFields.semiPersonnaliteField?.id ?? updatedSettings.semiPersonnaliteFieldId ?? null,
          machineInterestFieldId:
            cwrFields.machineInterestField?.id ?? updatedSettings.machineInterestFieldId ?? null,
          cwrPipelineId: cwrFields.cwrPipelineId ?? updatedSettings.cwrPipelineId ?? null,
        },
        ...(seededRules
          ? {
              seededDeparaRules: {
                inserted: seededRules.inserted,
                skipped: seededRules.skipped,
                totalRules: seededRules.rules.length,
              },
            }
          : {}),
      };
    }

    case "manage_marketing_depara_rule": {
      const action = typeof args.action === "string" ? args.action.trim() : "";

      if (action === "seed_defaults") {
        const seeded = await seedDefaultPhraseDeparaRules(tenantId);
        return {
          tenantId,
          action,
          inserted: seeded.inserted,
          skipped: seeded.skipped,
          totalRules: seeded.rules.length,
          rules: seeded.rules,
        };
      }

      if (action === "simulate") {
        const text = typeof args.text === "string" ? args.text : "";
        if (!text.trim()) {
          throw new Error("Informe 'text' com a mensagem WhatsApp a simular.");
        }
        const normalized = normalizePhraseForDepara(text);
        const rules = await listPhraseDeparaRules(tenantId, {
          onlyEnabled: args.includeDisabled === true ? false : true,
        });
        const match = matchPhraseAgainstDeparaRules(text, rules);
        return { tenantId, action, text, normalized, matched: Boolean(match), match };
      }

      if (action === "create") {
        const input: CreatePhraseDeparaRuleInput = {
          phrase: typeof args.phrase === "string" ? args.phrase : "",
          ruleType: args.ruleType === "fixed_source" ? "fixed_source" : "rd_conversion",
          primaryCampaign: typeof args.primaryCampaign === "string" ? args.primaryCampaign : "",
          secondaryCampaign:
            args.secondaryCampaign === null || args.secondaryCampaign === undefined
              ? null
              : String(args.secondaryCampaign),
          rdFlowIds: Array.isArray(args.rdFlowIds)
            ? args.rdFlowIds.filter((fid): fid is string => typeof fid === "string")
            : undefined,
          fixedSource:
            args.fixedSource === null || args.fixedSource === undefined
              ? null
              : String(args.fixedSource),
          ambiguousRequiresReview: Boolean(args.ambiguousRequiresReview),
          priority: args.priority !== undefined ? Number(args.priority) : undefined,
          enabled: args.enabled !== undefined ? Boolean(args.enabled) : true,
          notes: args.notes === null || args.notes === undefined ? null : String(args.notes),
        };
        const rule = await createPhraseDeparaRule(tenantId, input);
        return { tenantId, action, rule };
      }

      if (action === "update") {
        const id = typeof args.id === "string" ? args.id.trim() : "";
        if (!id) throw new Error("Campo 'id' é obrigatório para action='update'.");

        const patch: UpdatePhraseDeparaRuleInput = {};
        if (args.phrase !== undefined) patch.phrase = String(args.phrase);
        if (args.ruleType !== undefined) {
          patch.ruleType = args.ruleType === "fixed_source" ? "fixed_source" : "rd_conversion";
        }
        if (args.primaryCampaign !== undefined) {
          patch.primaryCampaign = String(args.primaryCampaign);
        }
        if (args.secondaryCampaign !== undefined) {
          patch.secondaryCampaign =
            args.secondaryCampaign === null ? null : String(args.secondaryCampaign);
        }
        if (Array.isArray(args.rdFlowIds)) {
          patch.rdFlowIds = args.rdFlowIds.filter((fid): fid is string => typeof fid === "string");
        }
        if (args.fixedSource !== undefined) {
          patch.fixedSource = args.fixedSource === null ? null : String(args.fixedSource);
        }
        if (args.ambiguousRequiresReview !== undefined) {
          patch.ambiguousRequiresReview = Boolean(args.ambiguousRequiresReview);
        }
        if (args.priority !== undefined) patch.priority = Number(args.priority);
        if (args.enabled !== undefined) patch.enabled = Boolean(args.enabled);
        if (args.notes !== undefined) {
          patch.notes = args.notes === null ? null : String(args.notes);
        }

        const rule = await updatePhraseDeparaRule(tenantId, id, patch);
        if (!rule) {
          throw new Error(`Regra De-Para '${id}' não encontrada no tenant '${tenantId}'.`);
        }
        return { tenantId, action, rule };
      }

      if (action === "delete") {
        const id = typeof args.id === "string" ? args.id.trim() : "";
        if (!id) throw new Error("Campo 'id' é obrigatório para action='delete'.");
        const deleted = await deletePhraseDeparaRule(tenantId, id);
        if (!deleted) {
          throw new Error(`Regra De-Para '${id}' não encontrada no tenant '${tenantId}'.`);
        }
        return { tenantId, action, id, deleted: true };
      }

      throw new Error(
        `Ação inválida '${action}'. Use 'create', 'update', 'delete', 'seed_defaults' ou 'simulate'.`,
      );
    }

    case "resolve_marketing_attribution_audit": {
      const auditId = typeof args.auditId === "string" ? args.auditId.trim() : "";
      const action = typeof args.action === "string" ? args.action.trim() : "";
      if (!auditId) throw new Error("Campo 'auditId' é obrigatório.");
      if (action !== "approve" && action !== "reject" && action !== "apply_phrase_only") {
        throw new Error("Campo 'action' deve ser 'approve', 'reject' ou 'apply_phrase_only'.");
      }

      const audit = await resolveAttributionAudit(tenantId, auditId, action, actorId, {
        selectedRdCaptureId:
          typeof args.selectedRdCaptureId === "string" && args.selectedRdCaptureId.trim()
            ? args.selectedRdCaptureId.trim()
            : undefined,
        selectedWaCaptureId:
          typeof args.selectedWaCaptureId === "string" && args.selectedWaCaptureId.trim()
            ? args.selectedWaCaptureId.trim()
            : undefined,
        selectedWinnerDealId:
          typeof args.selectedWinnerDealId === "string" && args.selectedWinnerDealId.trim()
            ? args.selectedWinnerDealId.trim()
            : undefined,
        selectedCampaign:
          typeof args.selectedCampaign === "string" && args.selectedCampaign.trim()
            ? args.selectedCampaign.trim()
            : undefined,
        note: typeof args.note === "string" ? args.note : undefined,
        operatorName: actorName,
      });

      return { tenantId, action, audit };
    }

    case "resolve_marketing_classification_audit": {
      const auditId = typeof args.auditId === "string" ? args.auditId.trim() : "";
      const decision = typeof args.decision === "string" ? args.decision.trim() : "";
      if (!auditId) throw new Error("Campo 'auditId' é obrigatório.");
      if (decision !== "approve" && decision !== "reject") {
        throw new Error("Campo 'decision' deve ser 'approve' ou 'reject'.");
      }

      let overrideLine: CwrMachineLineLabel | null | undefined = undefined;
      if (args.overrideLine !== undefined) {
        if (args.overrideLine === null || String(args.overrideLine).trim() === "") {
          overrideLine = null;
        } else {
          const normalized = normalizeCwrLineLabel(args.overrideLine);
          if (!normalized) {
            throw new Error(
              `Valor inválido em 'overrideLine': '${String(args.overrideLine)}'. Valores aceitos: ${CWR_SEMI_PERSONNALITE_OPTIONS.join(", ")}.`,
            );
          }
          overrideLine = normalized;
        }
      }

      const overrideMachine =
        args.overrideMachine !== undefined
          ? args.overrideMachine === null
            ? null
            : String(args.overrideMachine)
          : undefined;

      const result = await resolveClassificationAudit(tenantId, auditId, decision, actorId, {
        overrideLine,
        overrideMachine,
        lockAfter: Boolean(args.lockAfter),
        note: typeof args.note === "string" ? args.note : undefined,
      });

      return { tenantId, decision, ...result };
    }

    case "manage_deal_cwr_classification": {
      const dealId = typeof args.dealId === "string" ? args.dealId.trim() : "";
      const action = typeof args.action === "string" ? args.action.trim() : "";
      if (!dealId) throw new Error("Campo 'dealId' é obrigatório.");

      if (action === "lock" || action === "unlock") {
        const locked = action === "lock";
        const state = await setDealClassificationLock(
          tenantId,
          dealId,
          locked,
          actorId,
          typeof args.reason === "string" ? args.reason : undefined,
        );
        return { tenantId, dealId, action, state };
      }

      if (action === "reeval") {
        const result = await reclassifyDealOnDemand(tenantId, dealId, actorId, {
          force: Boolean(args.force),
        });
        return { tenantId, dealId, action, ...result };
      }

      if (action === "set_manual") {
        let semiLine: CwrMachineLineLabel | null | undefined = undefined;
        if (args.semiPersonnalite !== undefined) {
          if (args.semiPersonnalite === null || String(args.semiPersonnalite).trim() === "") {
            semiLine = null;
          } else {
            const normalized = normalizeCwrLineLabel(args.semiPersonnalite);
            if (!normalized) {
              throw new Error(
                `Valor inválido em 'semiPersonnalite': '${String(args.semiPersonnalite)}'. Valores aceitos: ${CWR_SEMI_PERSONNALITE_OPTIONS.join(", ")}.`,
              );
            }
            semiLine = normalized;
          }
        }
        const machine =
          args.machineOfInterest !== undefined
            ? args.machineOfInterest === null
              ? null
              : String(args.machineOfInterest).trim()
            : undefined;

        if (semiLine === undefined && machine === undefined) {
          throw new Error(
            "Para action='set_manual', informe 'semiPersonnalite' e/ou 'machineOfInterest'.",
          );
        }

        const writeResult = await writeDealCwrClassification(
          tenantId,
          dealId,
          { semiPersonnalite: semiLine, machineOfInterest: machine },
          {
            operatorId: actorId,
            actorName,
            origin: "mcp_marketing_manual",
            ensureFields: true,
          },
        );

        const auditId = `cwr-aud-${crypto.randomUUID()}`;
        const reason =
          typeof args.reason === "string" && args.reason.trim()
            ? args.reason.trim()
            : `Classificação manual definida via MCP (${actorName}).`;

        await db.insert(marketingCwrClassificationAudits).values({
          id: auditId,
          tenantId,
          dealId,
          triggerType: "manual_override",
          status: "applied",
          previousLine: writeResult.before.semiPersonnalite,
          newLine: writeResult.after.semiPersonnalite,
          previousMachine: writeResult.before.machineOfInterest,
          newMachine: writeResult.after.machineOfInterest,
          confidence: 1,
          evidence: { source: "mcp", actorId, actorName },
          rationale: reason,
          reviewedBy: actorId,
          reviewedAt: new Date(),
          reviewNote: reason,
        });

        let lockState = null;
        if (args.lockAfter === true) {
          lockState = await setDealClassificationLock(tenantId, dealId, true, actorId, reason);
        }

        void dispatchMarketingClassificationWebhook(tenantId, {
          auditId,
          dealId,
          triggerType: "manual_override",
          status: "applied",
          previousLine: writeResult.before.semiPersonnalite,
          newLine: writeResult.after.semiPersonnalite,
          previousMachine: writeResult.before.machineOfInterest,
          newMachine: writeResult.after.machineOfInterest,
          confidence: 1,
          rationale: reason,
        }).catch(() => {});

        return {
          tenantId,
          dealId,
          action,
          auditId,
          changed: writeResult.changed,
          before: writeResult.before,
          after: writeResult.after,
          ...(lockState ? { lockState } : {}),
        };
      }

      throw new Error(`Ação inválida '${action}'. Use 'lock', 'unlock', 'reeval' ou 'set_manual'.`);
    }

    case "run_marketing_backfill": {
      const action = typeof args.action === "string" ? args.action.trim() : "";

      if (action === "create_dry_run") {
        const jobType = args.jobType as BackfillJobType;
        if (jobType !== "cwr_classification" && jobType !== "rd_wa_attribution") {
          throw new Error("Campo 'jobType' deve ser 'cwr_classification' ou 'rd_wa_attribution'.");
        }
        const filters =
          args.filters && typeof args.filters === "object" && !Array.isArray(args.filters)
            ? (args.filters as BackfillFilters)
            : undefined;

        const job = await createMarketingBackfillJob(tenantId, {
          jobType,
          filters,
          createdBy: actorId,
        });

        void processRunningMarketingBackfillJobs(15).catch((err) => {
          console.error("[MCP run_marketing_backfill] Erro no kick-off dry-run:", err);
        });

        return { tenantId, action, job };
      }

      const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
      if (!jobId) {
        throw new Error(`Campo 'jobId' é obrigatório para action='${action}'.`);
      }

      if (action === "apply") {
        const itemIds = Array.isArray(args.itemIds)
          ? args.itemIds.filter(
              (id): id is string => typeof id === "string" && id.trim().length > 0,
            )
          : undefined;
        const job = await applyMarketingBackfillJob(tenantId, jobId, actorId, { itemIds });

        void processRunningMarketingBackfillJobs(15).catch((err) => {
          console.error("[MCP run_marketing_backfill] Erro no kick-off apply:", err);
        });

        return { tenantId, action, job };
      }

      if (action === "pause" || action === "resume" || action === "cancel") {
        const job = await controlMarketingBackfillJob(tenantId, jobId, action);
        return { tenantId, action, job };
      }

      throw new Error(
        `Ação inválida '${action}'. Use 'create_dry_run', 'apply', 'pause', 'resume' ou 'cancel'.`,
      );
    }

    case "get_wallet_sanitation_queue": {
      const rawStatus = typeof args.status === "string" ? args.status.trim().toLowerCase() : "all";
      const status =
        rawStatus === "open" ||
        rawStatus === "lost" ||
        rawStatus === "won" ||
        rawStatus === "paused"
          ? rawStatus
          : "all";
      const operatorId =
        typeof args.operatorId === "string" && args.operatorId.trim()
          ? args.operatorId.trim()
          : null;
      const walletSector =
        typeof args.walletSector === "string" && args.walletSector.trim()
          ? (args.walletSector.trim().toUpperCase() as CanonicalWalletSector)
          : null;
      const expectedSector =
        typeof args.expectedSector === "string" && args.expectedSector.trim()
          ? (args.expectedSector.trim().toUpperCase() as CanonicalWalletSector)
          : null;
      const search =
        typeof args.search === "string" && args.search.trim() ? args.search.trim() : null;
      const limit =
        typeof args.limit === "number" && Number.isFinite(args.limit) ? args.limit : 100;
      const offset =
        typeof args.offset === "number" && Number.isFinite(args.offset) ? args.offset : 0;

      return buildWalletSanitationQueue(tenantId, {
        status,
        operatorId,
        walletSector,
        expectedSector,
        search,
        limit,
        offset,
      });
    }

    case "get_classification_coverage_by_operator": {
      const scope = args.scope === "commercial" ? "commercial" : "all";
      return buildClassificationCoverageByOperator(tenantId, { scope });
    }

    case "get_triage_assertiveness_digest": {
      const dateFrom =
        typeof args.dateFrom === "string" && args.dateFrom.trim()
          ? args.dateFrom.trim()
          : undefined;
      const dateTo =
        typeof args.dateTo === "string" && args.dateTo.trim() ? args.dateTo.trim() : undefined;
      const days = typeof args.days === "number" && Number.isFinite(args.days) ? args.days : 7;
      return buildTriageAssertivenessDigest(tenantId, { dateFrom, dateTo, days });
    }

    default:
      throw new Error(`Ferramenta Auditoria MKT desconhecida: '${name}'.`);
  }
}
