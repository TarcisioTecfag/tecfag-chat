import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  agentConfigs,
  agentFlowStates,
  contacts,
  conversations,
  messages,
  operators,
} from "../../db/schema";
import { setAttendanceActor } from "../attendance-events";
import { isAutomatedBotOrUraMessage } from "../triage/industrial-policy";
import type { IndustrialDatabase, IndustrialTransaction } from "../triage/industrial-rodizio-store";
import {
  handoffConversationAcrossChannels,
  resolveOperatorDedicatedConnection,
  type RouteMetaInboundToDedicatedResult,
} from "./dedicated-routing";

type DbOrTx = IndustrialDatabase | IndustrialTransaction;

export const TEMPLATE_REPLY_ROUTING_AGENT_TYPE = "template_reply_routing" as const;
const DEFAULT_MAX_AGE_HOURS = 24 * 30; // 30 dias após o disparo do template
const MAX_HISTORY_ITEMS = 120;

export interface TemplateReplyRoutingHistoryEntry {
  conversationId: string;
  contactId: string | null;
  clientName: string;
  operatorId: string;
  operatorName: string;
  templateName: string;
  assignedAt: string;
}

export interface TemplateReplyRoutingRule {
  id: string;
  name: string;
  enabled: boolean;
  templateNames: string[];
  templateNamePrefixes?: string[];
  bypassAiSdr: boolean;
  operatorIds: string[];
  sectorId: string | null;
  updateContactWallet: boolean;
  respectExistingWallet: boolean;
  ignoreUraAutoReplies: boolean;
  maxAgeHours: number;
  cursorIndex: number;
  countsByOperatorId: Record<string, number>;
  lastAssignedAt?: string | null;
  history?: TemplateReplyRoutingHistoryEntry[];
}

export interface TemplateReplyRoutingConfig {
  version: number;
  rules: TemplateReplyRoutingRule[];
}

export interface OutboundTemplateSample {
  id?: string;
  senderType: string;
  content?: string | null;
  metaDetails?: Record<string, unknown> | null;
  sentAt: Date | string;
}

export interface MatchedTemplateReplyRule {
  rule: TemplateReplyRoutingRule;
  ruleIndex: number;
  templateName: string;
  templateSentAt: Date;
}

export interface TemplateReplyRoutingResult {
  routed: boolean;
  suppressSdr: boolean;
  mode:
    | "assigned_rodizio"
    | "assigned_dedicated_rodizio"
    | "assigned_wallet"
    | "assigned_dedicated_wallet"
    | "suppressed_ura"
    | "skipped";
  reason?: string;
  ruleId?: string;
  ruleName?: string;
  templateName?: string;
  conversation: typeof conversations.$inferSelect | null;
  dedicatedRedirect?: RouteMetaInboundToDedicatedResult;
  operator: { id: string; name: string } | null;
  sectorId: string | null;
  systemMessageId: string | null;
}

function normalizeTemplateKey(raw: string | null | undefined): string {
  return String(raw || "")
    .trim()
    .toLowerCase();
}

function toValidDate(raw: Date | string | null | undefined): Date | null {
  if (!raw) return null;
  const parsed = raw instanceof Date ? raw : new Date(raw);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

/**
 * Extrai o nome do template Meta de uma mensagem outbound gravada pelo OutboundQueue.
 */
export function extractTemplateNameFromOutbound(
  sample: Pick<OutboundTemplateSample, "content" | "metaDetails"> | null | undefined,
): string | null {
  if (!sample) return null;
  const meta = (sample.metaDetails || {}) as Record<string, unknown>;
  if (typeof meta.templateName === "string" && meta.templateName.trim()) {
    return meta.templateName.trim();
  }
  const content = String(sample.content || "").trim();
  const match = content.match(/^\[Template Meta:\s*([a-z0-9_]+)\]/i);
  if (match?.[1]) {
    return match[1].trim();
  }
  return null;
}

export function normalizeTemplateReplyRoutingRule(
  raw: Partial<TemplateReplyRoutingRule> | null | undefined,
  index = 0,
): TemplateReplyRoutingRule | null {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id || `rule-${index + 1}`).trim();
  const name = String(raw.name || id).trim();
  if (!id || !name) return null;

  const templateNames = Array.from(
    new Set(
      (Array.isArray(raw.templateNames) ? raw.templateNames : [])
        .map((item) => normalizeTemplateKey(String(item ?? "")))
        .filter(Boolean),
    ),
  );
  const templateNamePrefixes = Array.from(
    new Set(
      (Array.isArray(raw.templateNamePrefixes) ? raw.templateNamePrefixes : [])
        .map((item) => normalizeTemplateKey(String(item ?? "")))
        .filter(Boolean),
    ),
  );
  const operatorIds = Array.from(
    new Set(
      (Array.isArray(raw.operatorIds) ? raw.operatorIds : [])
        .map((item) => String(item ?? "").trim())
        .filter(Boolean),
    ),
  );

  const rawMaxAge = Number(raw.maxAgeHours);
  const maxAgeHours =
    Number.isFinite(rawMaxAge) && rawMaxAge > 0
      ? Math.min(24 * 365, Math.floor(rawMaxAge))
      : DEFAULT_MAX_AGE_HOURS;

  const rawCursor = Number(raw.cursorIndex);
  const cursorIndex = Number.isFinite(rawCursor) && rawCursor >= 0 ? Math.floor(rawCursor) : 0;

  const countsByOperatorId: Record<string, number> = {};
  if (raw.countsByOperatorId && typeof raw.countsByOperatorId === "object") {
    for (const [opId, val] of Object.entries(raw.countsByOperatorId)) {
      const cleanOpId = String(opId || "").trim();
      const num = Number(val);
      if (cleanOpId && Number.isFinite(num) && num >= 0) {
        countsByOperatorId[cleanOpId] = Math.floor(num);
      }
    }
  }

  const history = Array.isArray(raw.history)
    ? raw.history
        .filter((entry): entry is TemplateReplyRoutingHistoryEntry =>
          Boolean(entry && typeof entry === "object" && entry.conversationId && entry.operatorId),
        )
        .slice(0, MAX_HISTORY_ITEMS)
    : [];

  return {
    id,
    name,
    enabled: raw.enabled !== false,
    templateNames,
    templateNamePrefixes,
    bypassAiSdr: raw.bypassAiSdr !== false,
    operatorIds,
    sectorId: typeof raw.sectorId === "string" && raw.sectorId.trim() ? raw.sectorId.trim() : null,
    updateContactWallet: raw.updateContactWallet !== false,
    respectExistingWallet: raw.respectExistingWallet === true,
    ignoreUraAutoReplies: raw.ignoreUraAutoReplies !== false,
    maxAgeHours,
    cursorIndex,
    countsByOperatorId,
    lastAssignedAt: typeof raw.lastAssignedAt === "string" ? raw.lastAssignedAt : null,
    history,
  };
}

export function normalizeTemplateReplyRoutingConfig(raw: unknown): TemplateReplyRoutingConfig {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawRules = Array.isArray(obj.rules) ? obj.rules : [];
  const rules: TemplateReplyRoutingRule[] = [];
  const seenIds = new Set<string>();

  for (let idx = 0; idx < rawRules.length; idx++) {
    const normalized = normalizeTemplateReplyRoutingRule(
      rawRules[idx] as Partial<TemplateReplyRoutingRule>,
      idx,
    );
    if (!normalized || seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    rules.push(normalized);
  }

  return {
    version: 1,
    rules,
  };
}

/**
 * Testa se um templateName casa com a regra (match exato ou por prefixo) e se está na janela de validade.
 */
export function matchesTemplateReplyRule(
  rule: TemplateReplyRoutingRule,
  templateName: string | null | undefined,
  templateSentAt?: Date | string | null,
  now: Date = new Date(),
): boolean {
  if (!rule.enabled) return false;
  const norm = normalizeTemplateKey(templateName);
  if (!norm) return false;

  const exactMatch = rule.templateNames.some((name) => normalizeTemplateKey(name) === norm);
  const prefixMatch = (rule.templateNamePrefixes || []).some((prefix) => {
    const cleanPrefix = normalizeTemplateKey(prefix);
    return Boolean(cleanPrefix && norm.startsWith(cleanPrefix));
  });
  if (!exactMatch && !prefixMatch) return false;

  if (templateSentAt) {
    const sentDate = toValidDate(templateSentAt);
    if (!sentDate) return false;
    const ageMs = now.getTime() - sentDate.getTime();
    const maxAgeMs = (rule.maxAgeHours || DEFAULT_MAX_AGE_HOURS) * 60 * 60 * 1000;
    if (ageMs > maxAgeMs) return false;
  }

  return true;
}

/**
 * Escolhe o próximo operador no rodízio estrito (round-robin isolado da regra)
 * preservando a ordem configurada em `rule.operatorIds` e pulando IDs inexistentes.
 */
export function pickNextTemplateReplyOperator(
  rule: TemplateReplyRoutingRule,
  validOperatorsById: ReadonlyMap<string, { id: string; name: string }>,
): {
  operator: { id: string; name: string };
  nextCursorIndex: number;
} | null {
  const orderedEligible: Array<{ id: string; name: string }> = [];
  for (const opId of rule.operatorIds) {
    const op = validOperatorsById.get(opId);
    if (op) orderedEligible.push(op);
  }
  if (orderedEligible.length === 0) return null;

  const safeCursor =
    Number.isFinite(rule.cursorIndex) && rule.cursorIndex >= 0 ? Math.floor(rule.cursorIndex) : 0;
  const chosenIdx = safeCursor % orderedEligible.length;
  const nextCursorIndex = (chosenIdx + 1) % orderedEligible.length;

  return {
    operator: orderedEligible[chosenIdx],
    nextCursorIndex,
  };
}

export async function getTemplateReplyRoutingConfig(
  database: DbOrTx,
  tenantId: string,
): Promise<{ rowId: string | null; enabled: boolean; config: TemplateReplyRoutingConfig }> {
  const [row] = await database
    .select({
      id: agentConfigs.id,
      enabled: agentConfigs.enabled,
      config: agentConfigs.config,
    })
    .from(agentConfigs)
    .where(
      and(
        eq(agentConfigs.tenantId, tenantId),
        eq(agentConfigs.agentType, TEMPLATE_REPLY_ROUTING_AGENT_TYPE),
      ),
    )
    .limit(1);

  if (!row) {
    return { rowId: null, enabled: false, config: { version: 1, rules: [] } };
  }

  return {
    rowId: row.id,
    enabled: row.enabled === 1,
    config: normalizeTemplateReplyRoutingConfig(row.config),
  };
}

export async function saveTemplateReplyRoutingConfig(
  database: DbOrTx,
  tenantId: string,
  config: TemplateReplyRoutingConfig,
  enabled = true,
): Promise<{ rowId: string; enabled: boolean; config: TemplateReplyRoutingConfig }> {
  const normalized = normalizeTemplateReplyRoutingConfig(config);
  const now = new Date();

  const [existing] = await database
    .select({ id: agentConfigs.id })
    .from(agentConfigs)
    .where(
      and(
        eq(agentConfigs.tenantId, tenantId),
        eq(agentConfigs.agentType, TEMPLATE_REPLY_ROUTING_AGENT_TYPE),
      ),
    )
    .limit(1);

  if (existing) {
    await database
      .update(agentConfigs)
      .set({
        enabled: enabled ? 1 : 0,
        config: normalized as unknown as Record<string, unknown>,
        updatedAt: now,
      })
      .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.id, existing.id)));
    return { rowId: existing.id, enabled, config: normalized };
  }

  const rowId = `tpl-routing-${tenantId}`;
  await database.insert(agentConfigs).values({
    id: rowId,
    tenantId,
    agentType: TEMPLATE_REPLY_ROUTING_AGENT_TYPE,
    enabled: enabled ? 1 : 0,
    config: normalized as unknown as Record<string, unknown>,
    createdAt: now,
    updatedAt: now,
  });

  return { rowId, enabled, config: normalized };
}

/**
 * Verifica se o template informado possui regra ativa com `bypassAiSdr: true` no tenant.
 * Usado no disparo (`send_meta_template`) para evitar criação de `agent_flow_states` do SDR IA.
 */
export async function hasBypassSdrTemplateReplyRule(
  database: DbOrTx,
  tenantId: string,
  templateName: string | null | undefined,
): Promise<{ matched: boolean; rule: TemplateReplyRoutingRule | null }> {
  if (!templateName) return { matched: false, rule: null };
  const loaded = await getTemplateReplyRoutingConfig(database, tenantId);
  if (!loaded.enabled || loaded.config.rules.length === 0) {
    return { matched: false, rule: null };
  }
  const found = loaded.config.rules.find(
    (rule) => rule.bypassAiSdr && matchesTemplateReplyRule(rule, templateName),
  );
  return { matched: Boolean(found), rule: found || null };
}

async function fetchLatestPublicOutboundTemplateSample(
  database: DbOrTx,
  tenantId: string,
  conversationId: string,
): Promise<OutboundTemplateSample | null> {
  const [latestOutbound] = await database
    .select({
      id: messages.id,
      senderType: messages.senderType,
      content: messages.content,
      metaDetails: messages.metaDetails,
      sentAt: messages.sentAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, tenantId),
        eq(messages.conversationId, conversationId),
        eq(messages.isInternalNote, false),
        eq(messages.direction, "outbound"),
        inArray(messages.senderType, ["agent", "bot"]),
      ),
    )
    .orderBy(desc(messages.sentAt), desc(messages.id))
    .limit(1);

  if (!latestOutbound) return null;
  return {
    ...latestOutbound,
    metaDetails: (latestOutbound.metaDetails as Record<string, unknown> | null) || null,
  };
}

/**
 * Consulta (somente leitura na transação) se a última mensagem outbound pública da conversa
 * corresponde a uma regra ativa de `template_reply_routing`.
 */
export async function findActiveTemplateReplyMatchInTx(
  tx: DbOrTx,
  tenantId: string,
  conversationId: string,
  now: Date = new Date(),
): Promise<MatchedTemplateReplyRule | null> {
  const loaded = await getTemplateReplyRoutingConfig(tx, tenantId);
  if (!loaded.enabled || loaded.config.rules.length === 0) return null;

  const latestOutbound = await fetchLatestPublicOutboundTemplateSample(
    tx,
    tenantId,
    conversationId,
  );
  if (!latestOutbound) return null;

  const templateName = extractTemplateNameFromOutbound(latestOutbound);
  if (!templateName) return null;

  const sentAt = toValidDate(latestOutbound.sentAt) || now;
  for (let idx = 0; idx < loaded.config.rules.length; idx++) {
    const rule = loaded.config.rules[idx];
    if (matchesTemplateReplyRule(rule, templateName, sentAt, now)) {
      return {
        rule,
        ruleIndex: idx,
        templateName,
        templateSentAt: sentAt,
      };
    }
  }

  return null;
}

/**
 * Executa dentro da transação de entrada (`InboundProcessor.processInTransaction`) o roteamento
 * dedicado de respostas a templates de campanha configurados em `template_reply_routing`.
 *
 * Garantias:
 * - Isolamento 100% por `tenantId` (zero interferência entre tenants).
 * - Lock transacional (`FOR UPDATE`) na configuração do tenant + na conversa (zero race condition).
 * - Rodízio estrito e independente do `industrial_rodizio` tradicional.
 * - Suprime integralmente o SDR IA (`suppressSdr: true`) quando `rule.bypassAiSdr === true`,
 *   inclusive para respostas automáticas de URA (sem desperdiçar rodada do rodízio).
 */
export async function routeTemplateReplyInTx(
  tx: DbOrTx,
  input: {
    tenantId: string;
    conversationId: string;
    contactId?: string | null;
    clientName?: string | null;
    fromPhone?: string | null;
    incomingText?: string | null;
    hasIncomingMedia?: boolean;
    now?: Date;
    noteSentAt?: Date;
  },
): Promise<TemplateReplyRoutingResult> {
  const { tenantId, conversationId } = input;
  const now = input.now || new Date();

  // 1. Trava a linha de configuração do tenant para serializar o round-robin sob concorrência
  const [configRow] = await tx
    .select({
      id: agentConfigs.id,
      enabled: agentConfigs.enabled,
      config: agentConfigs.config,
    })
    .from(agentConfigs)
    .where(
      and(
        eq(agentConfigs.tenantId, tenantId),
        eq(agentConfigs.agentType, TEMPLATE_REPLY_ROUTING_AGENT_TYPE),
      ),
    )
    .for("update");

  if (!configRow || configRow.enabled !== 1) {
    return {
      routed: false,
      suppressSdr: false,
      mode: "skipped",
      reason: "routing_disabled_or_missing",
      conversation: null,
      operator: null,
      sectorId: null,
      systemMessageId: null,
    };
  }

  const parsedConfig = normalizeTemplateReplyRoutingConfig(configRow.config);
  if (parsedConfig.rules.length === 0) {
    return {
      routed: false,
      suppressSdr: false,
      mode: "skipped",
      reason: "no_rules",
      conversation: null,
      operator: null,
      sectorId: null,
      systemMessageId: null,
    };
  }

  // 2. Carrega e trava a conversa oficial
  const [conv] = await tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.tenantId, tenantId),
        eq(conversations.id, conversationId),
        isNull(conversations.whatsappConnectionId),
      ),
    )
    .for("update");

  if (!conv) {
    return {
      routed: false,
      suppressSdr: false,
      mode: "skipped",
      reason: "conversation_not_found",
      conversation: null,
      operator: null,
      sectorId: null,
      systemMessageId: null,
    };
  }

  if (conv.operatorId !== null || conv.queueState === "meus" || conv.queueState === "finalizados") {
    return {
      routed: false,
      suppressSdr: false,
      mode: "skipped",
      reason: "already_assigned_or_closed",
      conversation: conv,
      operator: null,
      sectorId: conv.sectorId ?? null,
      systemMessageId: null,
    };
  }

  // 3. Verifica se a última mensagem outbound pública da conversa casa com alguma regra ativa
  const latestOutbound = await fetchLatestPublicOutboundTemplateSample(tx, tenantId, conv.id);
  const templateName = extractTemplateNameFromOutbound(latestOutbound);
  if (!latestOutbound || !templateName) {
    return {
      routed: false,
      suppressSdr: false,
      mode: "skipped",
      reason: "no_outbound_template",
      conversation: conv,
      operator: null,
      sectorId: conv.sectorId ?? null,
      systemMessageId: null,
    };
  }

  const sentAt = toValidDate(latestOutbound.sentAt) || now;
  let matchedIndex = -1;
  for (let idx = 0; idx < parsedConfig.rules.length; idx++) {
    if (matchesTemplateReplyRule(parsedConfig.rules[idx], templateName, sentAt, now)) {
      matchedIndex = idx;
      break;
    }
  }
  if (matchedIndex < 0) {
    return {
      routed: false,
      suppressSdr: false,
      mode: "skipped",
      reason: "template_not_matched",
      conversation: conv,
      operator: null,
      sectorId: conv.sectorId ?? null,
      systemMessageId: null,
    };
  }

  const rule = parsedConfig.rules[matchedIndex];

  // 4. Proteção contra auto-resposta de URA/ausência: silencia o Fagner sem desperdiçar rodada do rodízio
  if (
    rule.ignoreUraAutoReplies &&
    !input.hasIncomingMedia &&
    isAutomatedBotOrUraMessage({ phone: input.fromPhone, text: input.incomingText })
  ) {
    return {
      routed: false,
      suppressSdr: rule.bypassAiSdr,
      mode: "suppressed_ura",
      reason: "ura_suppressed_for_template_rule",
      ruleId: rule.id,
      ruleName: rule.name,
      templateName,
      conversation: conv,
      operator: null,
      sectorId: conv.sectorId ?? null,
      systemMessageId: null,
    };
  }

  // 5. Carrega contato e prioriza carteira pré-atribuída quando `rule.respectExistingWallet === true`;
  // caso contrário (ou sem carteira), aplica rodízio estrito dentro de `rule.operatorIds`.
  const resolvedContactId = input.contactId || conv.contactId;
  const [contactRow] = resolvedContactId
    ? await tx
        .select({
          id: contacts.id,
          name: contacts.name,
          walletOperatorId: contacts.walletOperatorId,
          responsibleName: contacts.responsibleName,
        })
        .from(contacts)
        .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, resolvedContactId)))
        .for("update")
    : [];

  let chosen: { id: string; name: string } | null = null;
  let nextCursorIndex = rule.cursorIndex;
  let routedViaExistingWallet = false;

  if (rule.respectExistingWallet && contactRow?.walletOperatorId) {
    const [walletOp] = await tx
      .select({
        id: operators.id,
        name: operators.name,
      })
      .from(operators)
      .where(and(eq(operators.tenantId, tenantId), eq(operators.id, contactRow.walletOperatorId)))
      .limit(1);

    if (walletOp) {
      chosen = { id: walletOp.id, name: walletOp.name };
      routedViaExistingWallet = true;
    }
  }

  if (!chosen) {
    const dbOps = rule.operatorIds.length
      ? await tx
          .select({
            id: operators.id,
            name: operators.name,
            role: operators.role,
          })
          .from(operators)
          .where(and(eq(operators.tenantId, tenantId), inArray(operators.id, rule.operatorIds)))
          .orderBy(asc(operators.name))
      : [];

    const validOpsById = new Map<string, { id: string; name: string }>(
      dbOps.map((op: { id: string; name: string }) => [op.id, { id: op.id, name: op.name }]),
    );

    const picked = pickNextTemplateReplyOperator(rule, validOpsById);
    if (!picked) {
      return {
        routed: false,
        suppressSdr: rule.bypassAiSdr,
        mode: "skipped",
        reason: "no_valid_operators_in_rule",
        ruleId: rule.id,
        ruleName: rule.name,
        templateName,
        conversation: conv,
        operator: null,
        sectorId: conv.sectorId ?? null,
        systemMessageId: null,
      };
    }

    chosen = picked.operator;
    nextCursorIndex = picked.nextCursorIndex;
  }

  const displayClientName = (input.clientName || contactRow?.name || "Cliente").trim() || "Cliente";
  const resolvedSectorId = rule.sectorId || conv.sectorId || null;
  const actorLabel = `Automação Campanha (${rule.name})`;

  // 6. Encerra qualquer agent_flow_states SDR aberto/resíduo para dupla trava contra Fagner e follow-ups
  if (rule.bypassAiSdr) {
    const activeFlows = await tx
      .select({
        id: agentFlowStates.id,
        metadata: agentFlowStates.metadata,
      })
      .from(agentFlowStates)
      .where(
        and(
          eq(agentFlowStates.tenantId, tenantId),
          eq(agentFlowStates.conversationId, conv.id),
          eq(agentFlowStates.agentType, "sdr"),
          eq(agentFlowStates.outcome, "in_progress"),
        ),
      );

    for (const flow of activeFlows) {
      const flowMeta = (flow.metadata as Record<string, unknown>) || {};
      await tx
        .update(agentFlowStates)
        .set({
          outcome: "stopped",
          currentStep: "Encaminhado (Campanha)",
          completedAt: now,
          lastInteractionAt: now,
          metadata: {
            ...flowMeta,
            bypassedByTemplateReplyRouting: true,
            templateReplyRuleId: rule.id,
            templateReplyRuleName: rule.name,
            templateReplyTemplateName: templateName,
            allocatedOperatorId: chosen.id,
            allocatedOperatorName: chosen.name,
          },
        })
        .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, flow.id)));
    }
  }

  // 7. Atribui a conversa (com suporte automático a operador com Baileys dedicado)
  const dedicatedConn = await resolveOperatorDedicatedConnection(tx, tenantId, chosen.id);
  let updatedConv = conv;
  let dedicatedRedirect: RouteMetaInboundToDedicatedResult | undefined;
  let systemMessageId: string | null = null;
  let mode: TemplateReplyRoutingResult["mode"] = routedViaExistingWallet
    ? "assigned_wallet"
    : "assigned_rodizio";

  if (dedicatedConn && (conv.whatsappConnectionId ?? null) !== dedicatedConn.id) {
    const handoff = await handoffConversationAcrossChannels(tx, {
      tenantId,
      sourceConversation: conv,
      targetConnectionId: dedicatedConn.id,
      targetConnectionInfo: dedicatedConn,
      targetQueueState: "meus",
      targetOperatorId: chosen.id,
      targetOperatorName: chosen.name,
      targetSectorId: resolvedSectorId,
      actorName: actorLabel,
      preserveSourceOperatorId: chosen.id,
      updateContactWallet: rule.updateContactWallet,
    });
    updatedConv = handoff.sourceConversation;
    systemMessageId = handoff.targetSystemMessageId;
    mode = routedViaExistingWallet ? "assigned_dedicated_wallet" : "assigned_dedicated_rodizio";
    dedicatedRedirect = {
      redirected: true,
      corporateConversation: handoff.sourceConversation,
      dedicatedConversation: handoff.targetConversation,
      dedicatedConnection: dedicatedConn,
    };
  } else {
    await setAttendanceActor(tx, tenantId, actorLabel, chosen.id);
    const [nextConv] = await tx
      .update(conversations)
      .set({
        operatorId: chosen.id,
        sectorId: resolvedSectorId,
        queueState: "meus",
        version: sql`${conversations.version} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(conversations.tenantId, tenantId),
          eq(conversations.id, conv.id),
          isNull(conversations.operatorId),
        ),
      )
      .returning();

    if (!nextConv) {
      return {
        routed: false,
        suppressSdr: rule.bypassAiSdr,
        mode: "skipped",
        reason: "concurrent_assignment",
        ruleId: rule.id,
        ruleName: rule.name,
        templateName,
        conversation: conv,
        operator: null,
        sectorId: conv.sectorId ?? null,
        systemMessageId: null,
      };
    }

    updatedConv = nextConv;

    if (contactRow && rule.updateContactWallet) {
      await tx
        .update(contacts)
        .set({
          walletOperatorId: chosen.id,
          responsibleName: chosen.name,
        })
        .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contactRow.id)));
    }

    const noteTimestamp = input.noteSentAt || new Date(now.getTime() + 1);
    systemMessageId = `sys-tpl-route-${crypto
      .createHash("sha256")
      .update(`${tenantId}:${conv.id}:${updatedConv.version}:${chosen.id}:${rule.id}`)
      .digest("hex")
      .slice(0, 24)}`;

    await tx
      .insert(messages)
      .values({
        id: systemMessageId,
        tenantId,
        conversationId: conv.id,
        senderType: "system",
        senderName: "Sistema",
        content: routedViaExistingWallet
          ? `🎯 ${rule.name} — Cliente respondeu ao template "${templateName}". Direcionado automaticamente para ${chosen.name} (carteira pré-atribuída, sem triagem IA).`
          : `🎯 ${rule.name} — Cliente respondeu ao template "${templateName}". Direcionado automaticamente via rodízio exclusivo para ${chosen.name} (sem triagem IA).`,
        isInternalNote: true,
        direction: "outbound",
        provider: "system",
        status: "accepted",
        metaDetails: {
          attendanceSkip: true,
          templateReplyRouting: true,
          templateReplyRuleId: rule.id,
          templateReplyRuleName: rule.name,
          templateName,
          allocatedOperatorId: chosen.id,
          allocatedOperatorName: chosen.name,
          routedViaExistingWallet,
          isolatedRodizio: !routedViaExistingWallet,
        },
        sentAt: noteTimestamp,
        updatedAt: now,
      })
      .onConflictDoNothing();
  }

  // 8. Persiste atomicamente o novo cursor e contagem isolada do rodízio desta regra
  const nextCounts = {
    ...rule.countsByOperatorId,
    [chosen.id]: Number(rule.countsByOperatorId[chosen.id] || 0) + 1,
  };
  const nextHistory: TemplateReplyRoutingHistoryEntry[] = [
    {
      conversationId: dedicatedRedirect?.dedicatedConversation?.id || updatedConv.id,
      contactId: resolvedContactId || null,
      clientName: displayClientName,
      operatorId: chosen.id,
      operatorName: chosen.name,
      templateName,
      assignedAt: now.toISOString(),
    },
    ...(rule.history || []),
  ].slice(0, MAX_HISTORY_ITEMS);

  const nextRules = parsedConfig.rules.map((item, idx) =>
    idx !== matchedIndex
      ? item
      : {
          ...item,
          cursorIndex: nextCursorIndex,
          countsByOperatorId: nextCounts,
          lastAssignedAt: now.toISOString(),
          history: nextHistory,
        },
  );

  await tx
    .update(agentConfigs)
    .set({
      config: {
        version: 1,
        rules: nextRules,
      } as unknown as Record<string, unknown>,
      updatedAt: now,
    })
    .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.id, configRow.id)));

  return {
    routed: true,
    suppressSdr: rule.bypassAiSdr,
    mode,
    ruleId: rule.id,
    ruleName: rule.name,
    templateName,
    conversation: updatedConv,
    dedicatedRedirect,
    operator: chosen,
    sectorId: resolvedSectorId,
    systemMessageId,
  };
}

/**
 * Efeitos pós-commit: emite `queue_update` via SSE e notifica o operador sorteado.
 */
export async function deliverTemplateReplyRoutingEffects(params: {
  tenantId: string;
  routing: TemplateReplyRoutingResult;
  contactId?: string | null;
  clientName?: string | null;
  interestText?: string | null;
}): Promise<void> {
  const { tenantId, routing, contactId, clientName, interestText } = params;
  if (!routing.routed || !routing.conversation || !routing.operator) return;

  const targetConv = routing.dedicatedRedirect?.dedicatedConversation || routing.conversation;

  try {
    const { SessionManager } = await import("../baileys/session-manager");
    SessionManager.getInstance().notifyPublic(tenantId, {
      type: "queue_update",
      conversationId: targetConv.id,
      contactId: contactId || targetConv.contactId,
      contactName: clientName || undefined,
      queueState: targetConv.queueState,
      operatorId: targetConv.operatorId,
      walletOperatorId: routing.operator.id,
      sectorId: targetConv.sectorId,
      version: targetConv.version,
      responsibleName: routing.operator.name,
    });
  } catch (sseErr: unknown) {
    console.warn(
      "[TemplateReplyRouting] Falha ao emitir queue_update SSE:",
      sseErr instanceof Error ? sseErr.message : String(sseErr ?? ""),
    );
  }

  try {
    const { notifyOperatorLeadTransferred } = await import("../valentina/operator-notifications");
    await notifyOperatorLeadTransferred({
      tenantId,
      conversationId: targetConv.id,
      operatorId: routing.operator.id,
      operatorName: routing.operator.name,
      clientName: clientName || "Cliente WhatsApp",
      interest:
        (interestText || "").trim().slice(0, 280) ||
        `Resposta ao template ${routing.templateName || "de campanha"}`,
      targetFunnel: routing.ruleName || "Campanha ABM",
      temperature: "quente",
      transferSource: "rodizio_reassignment",
      cycle: routing.systemMessageId || `tpl-route:${targetConv.id}:${targetConv.version}`,
      triageBriefing:
        routing.mode === "assigned_wallet" || routing.mode === "assigned_dedicated_wallet"
          ? `Cliente respondeu ao disparo da campanha *${routing.ruleName || "ABM"}* (template \`${routing.templateName || ""}\`). Encaminhado diretamente pela carteira pré-atribuída sem passar pela triagem IA.`
          : `Cliente respondeu ao disparo da campanha *${routing.ruleName || "ABM"}* (template \`${routing.templateName || ""}\`). Encaminhado diretamente pelo rodízio exclusivo sem passar pela triagem IA.`,
    });
  } catch (notifErr: unknown) {
    console.warn(
      "[TemplateReplyRouting] Falha ao notificar operador sorteado:",
      notifErr instanceof Error ? notifErr.message : String(notifErr ?? ""),
    );
  }
}
