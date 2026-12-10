/**
 * Ponte automática Pós-Triagem: Site (`conv-lc-*`) → WhatsApp Oficial (Template Meta).
 *
 * Regras de negócio (perfil industrial — Tecfag; Valem não passa por aqui):
 * 1) Durante toda a triagem no site, NENHUM card é criado no CRM (`FUNIL CWR` ou outros).
 * 2) Somente quando o Fagner CONCLUI a triagem no site (coletou todos os campos obrigatórios),
 *    este serviço dispara automaticamente o template Meta oficial configurado para o canal Site
 *    no WhatsApp do cliente.
 * 3) Só após o envio confirmado na Meta:
 *    - Cria/reutiliza o card no CRM no funil correspondente ao tipo de triagem:
 *      • Comercial (Máquinas, Personnalité, Peças, Análise SDR): `FUNIL CWR → CONTATANDO`
 *      • Operacional com funil próprio (Pós-Venda, Assistência/Suporte Técnico, Financeiro):
 *        direto no funil e etapa do setor (sem poluir o `FUNIL CWR`).
 *    - Herda 100% dos dados coletados + histórico do site na conversa de WhatsApp e estaciona
 *      o atendimento no WhatsApp já em `awaiting_approval` (Aprovação SDR, sem repetir perguntas).
 *    - Encerra o ciclo do site com status `continued_to_whatsapp` (mantendo o registro no Kanban
 *      da aba `Site` para contagem/métricas, sem duplicar pendência de aprovação).
 * 4) Proteção contra atendimento humano ativo no WhatsApp: se o contato já estiver em `meus` com
 *    operador humano, NÃO sequestra a conversa — registra nota interna com a triagem do site e
 *    vincula o card/jornada preservando o operador.
 */
import crypto from "node:crypto";
import { and, desc, eq, inArray, isNull, notLike, sql } from "drizzle-orm";
import {
  agentConfigs,
  agentFlowStates,
  contacts,
  conversations,
  lcChats,
  messages,
  operators,
  sectors,
} from "../../db/schema";
import { getAiPersona } from "../ai-persona";
import { setAttendanceActor } from "../attendance-events";
import {
  findConversationForContactPhone,
  resolveOrEnsureContactPhoneRow,
} from "../crm/contact-phones";
import {
  buildTemplatePayloadFromRecord,
  resolveApprovedRdTemplate,
} from "../rd-marketing/sdr-template-dispatch";
import {
  computePendingApprovalSuggestion,
  notifySdrTeamApprovalPending,
  resolveHitlCwrClassification,
  type PendingApprovalSuggestion,
} from "../triage/industrial-approval-store";
import { ensureSiteDealOnWhatsappHandoff } from "../triage/industrial-cwr-crm";
import type { MachineDecision } from "../triage/industrial-decisor";
import {
  INDUSTRIAL_POLICY_VERSION,
  INDUSTRIAL_REVIEW_FUNNEL,
  type CollectedFields,
  type IndustrialRoute,
} from "../triage/industrial-policy";
import type { IndustrialDatabase, RodizioConfig } from "../triage/industrial-rodizio-store";
import { appendIndustrialJournal } from "../triage/industrial-triage-journal-store";
import type { IndustrialBusinessHoursEvaluation } from "../triage/industrial-business-hours";
import { loadIndustrialBusinessHoursForTenant } from "../triage/industrial-business-hours-store";
import { composeIndustrialSiteClosingWithGemini } from "../triage/industrial-reply-rewriter";
import { normalizeCanonicalPhone } from "../utils";
import { outboundQueue } from "../whatsapp/outbound";
import {
  SITE_CHANNEL,
  buildSiteToWhatsappClosingMessage,
  isSiteConversationId,
  parseSiteChannelSettings,
  visitorIdFromSiteConversation,
} from "./site-channel-policy";
import { siteContextFromMessages } from "./site-context";
import { readSiteContinuationHistory } from "./site-conversation-store";

const sha256Hex = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

export interface SiteWhatsappBridgePendingCheckpoint {
  waConversationId: string;
  cycle: string;
  templateName: string;
  idempotencyKey: string;
  hasActiveHuman: boolean;
  startedAt: string;
  route: {
    subflow: IndustrialRoute["subflow"];
    funnelStage: IndustrialRoute["funnelStage"];
    targetFunnel: string;
    needsReview: boolean;
    reason: IndustrialRoute["reason"];
  };
  clientName: string;
  companyName: string;
  contactId: string;
  machineDecision?: MachineDecision | null;
  siteContext?: unknown;
}

export const SITE_WA_BRIDGE_RECOVERY_MIN_AGE_MS = 45_000;
export const SITE_WA_BRIDGE_RECOVERY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SITE_WA_BRIDGE_UNSENT_RETRY_WINDOW_MS = 15 * 60 * 1000;

export function isTransientPgTransactionError(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown }; message?: unknown } | null;
  const code = String(e?.code || e?.cause?.code || "").trim().toUpperCase();
  if (
    code === "40001" || // serialization_failure
    code === "40P01" || // deadlock_detected
    code === "57P01" || // admin_shutdown
    code === "08006" || // connection_failure
    code === "08003" // connection_does_not_exist
  ) {
    return true;
  }
  const msg = String(e?.message || "").toLowerCase();
  return (
    msg.includes("deadlock detected") ||
    msg.includes("could not serialize access") ||
    msg.includes("connection terminated unexpectedly")
  );
}

export async function runSiteHandoffStep6WithRetry<T>(
  fn: () => Promise<T>,
  options?: { maxAttempts?: number; retryDelayMs?: number },
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 2);
  const retryDelayMs = Math.max(0, options?.retryDelayMs ?? 150);
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && isTransientPgTransactionError(err)) {
        if (retryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
        }
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

export function shouldRecoverPendingSiteWhatsappBridge(
  metadata: Record<string, unknown> | null | undefined,
  nowMs = Date.now(),
): SiteWhatsappBridgePendingCheckpoint | null {
  if (!metadata || typeof metadata !== "object") return null;
  if (metadata.handoffStatus === "continued_to_whatsapp") return null;
  const raw = metadata.siteWhatsappBridgePending as Partial<SiteWhatsappBridgePendingCheckpoint> | null | undefined;
  if (
    !raw ||
    typeof raw !== "object" ||
    typeof raw.waConversationId !== "string" ||
    !raw.waConversationId.trim() ||
    typeof raw.idempotencyKey !== "string" ||
    !raw.idempotencyKey.trim() ||
    typeof raw.startedAt !== "string"
  ) {
    return null;
  }
  const startedMs = Date.parse(raw.startedAt);
  if (!Number.isFinite(startedMs)) return null;
  const ageMs = nowMs - startedMs;
  if (ageMs < SITE_WA_BRIDGE_RECOVERY_MIN_AGE_MS || ageMs > SITE_WA_BRIDGE_RECOVERY_MAX_AGE_MS) {
    return null;
  }
  if (!raw.route || typeof raw.route.subflow !== "string" || typeof raw.route.funnelStage !== "string") {
    return null;
  }
  return raw as SiteWhatsappBridgePendingCheckpoint;
}

export interface SiteWhatsappHandoffInput {
  tenantId: string;
  siteConversationId: string;
  siteFlowId: string;
  cycle: string;
  route: IndustrialRoute;
  data: CollectedFields;
  clientName: string;
  companyName: string;
  contactId: string | null;
  machineDecision?: MachineDecision;
  siteContext?: unknown;
  businessHours?: IndustrialBusinessHoursEvaluation | null;
}

export interface SiteWhatsappHandoffResult {
  handedOff: boolean;
  reason?: string;
  whatsappConversationId?: string;
  dealId?: string | null;
  dealTitle?: string | null;
  pipelineId?: string | null;
  stageId?: string | null;
  templateName?: string;
  closingMessageForSite?: string;
  suggestion?: PendingApprovalSuggestion | null;
  preservedHumanOperator?: boolean;
}

/**
 * Decide se a posse humana existente na conversa oficial de WhatsApp deve ser preservada
 * durante a ponte Site → WhatsApp.
 *
 * - Conversas em `finalizados` nunca preservam posse antiga (reabrem normalmente).
 * - Conversas abertas com consultor/especialista que pertence a algum setor ou participa
 *   do rodízio são preservadas (`true`) para nunca sequestrar atendimento comercial/técnico ativo.
 * - Conversas abertas retidas em operador fora de qualquer setor e fora do rodízio
 *   (ex.: Recepção / conta genérica herdada de carteira sem funis) NÃO devem silenciar
 *   uma triagem comercial concluída no Site (`false`), promovendo o lead para `automacao`
 *   + aprovação SDR normalmente.
 */
export function shouldPreserveExistingWhatsappHumanOwner(params: {
  queueState: string;
  operatorId: string | null;
  hasNonInternalMessages?: boolean;
  operatorHasSectorOrRodizio: boolean;
}): boolean {
  if (params.queueState === "finalizados") return false;
  if (params.operatorId !== null) {
    return params.operatorHasSectorOrRodizio;
  }
  if (params.queueState === "meus" && params.hasNonInternalMessages) {
    return true;
  }
  return false;
}

type OperationalAreaBucket = "comercial" | "pos_venda_tecnica" | "financeiro" | "pecas";

function normalizeAreaBucket(raw: string | null | undefined): OperationalAreaBucket | null {
  const norm = String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (!norm) return null;
  if (
    /\b(?:pos[\s-]?venda|assistencia|suporte|tecnic[ao]|3_at|pos_venda|4a_rastrear|4b_nf)\b/.test(
      norm,
    )
  ) {
    return "pos_venda_tecnica";
  }
  if (/\b(?:financeir[ao]|boleto|cobranca|2a_boleto|2b_nf|2c_outros)\b/.test(norm)) {
    return "financeiro";
  }
  if (/\b(?:pecas?|reposicao)\b/.test(norm)) {
    return "pecas";
  }
  if (/\b(?:maquinas?|personnalit|personalit|projetos|vendas|comercial)\b/.test(norm)) {
    return "comercial";
  }
  return null;
}

/**
 * Detecta conflito inter-setorial quando o cliente já tem atendimento humano ativo no WhatsApp
 * em um setor diferente do destino triado no Site (ex.: Beatriz/Máquinas no WA vs Pós-Venda /
 * Assistência Técnica triada no Site — W10.2 caso Rosi Monteiro).
 */
export function detectSiteWhatsappInterSectorConflict(params: {
  currentOperatorSectorNames: readonly string[];
  currentOperatorFunnels: readonly string[];
  siteTargetFunnel?: string | null;
  siteSubflow?: string | null;
}): boolean {
  const siteBucket =
    normalizeAreaBucket(params.siteTargetFunnel) || normalizeAreaBucket(params.siteSubflow);
  if (!siteBucket) return false;
  const opBuckets = new Set<OperationalAreaBucket>();
  for (const name of [...params.currentOperatorSectorNames, ...params.currentOperatorFunnels]) {
    const b = normalizeAreaBucket(name);
    if (b) opBuckets.add(b);
  }
  if (opBuckets.size === 0) return false;
  return !opBuckets.has(siteBucket);
}

export interface SiteTriageNoteInterSectorAlert {
  activeOperatorName: string | null;
  activeOperatorSectors: string[];
  suggestedOperatorName: string | null;
  dealId: string | null;
}

export function summarizeSiteTriageNote(
  input: SiteWhatsappHandoffInput,
  templateName: string,
  templateActuallySent = true,
  promotedFromNonSectorOperatorName?: string | null,
  interSectorAlert?: SiteTriageNoteInterSectorAlert | null,
): string {
  const quickTarget = input.route.targetFunnel || input.route.subflow || "outro setor";
  const quickCompany =
    (typeof input.data?.["EMPRESA"]?.value === "string" && input.data["EMPRESA"].value.trim()) ||
    input.companyName?.trim() ||
    "";
  const quickDoc =
    (typeof input.data?.["CNPJ OU CPF"]?.value === "string" && input.data["CNPJ OU CPF"].value.trim()) ||
    (typeof input.data?.["CNPJ"]?.value === "string" && input.data["CNPJ"].value.trim()) ||
    "";
  const quickInterest =
    (typeof input.data?.["MÁQUINA / PEÇA / INTERESSE"]?.value === "string" &&
      input.data["MÁQUINA / PEÇA / INTERESSE"].value.trim()) ||
    (typeof input.data?.["SOLICITAÇÃO"]?.value === "string" && input.data["SOLICITAÇÃO"].value.trim()) ||
    "";
  const quickSummaryParts = [
    `Destino sugerido: ${quickTarget}`,
    ...(quickCompany ? [`Empresa: ${quickCompany}`] : []),
    ...(quickDoc ? [`CNPJ/CPF já coletado no Site: ${quickDoc}`] : []),
    ...(quickInterest ? [`Solicitação: ${quickInterest}`] : []),
  ];

  const lines = [
    ...(interSectorAlert
      ? [
          `⚠️ ALERTA INTER-SETORIAL (Site → WhatsApp): conversa em atendimento com ${interSectorAlert.activeOperatorName || "operador ativo"}${interSectorAlert.activeOperatorSectors.length ? ` (${interSectorAlert.activeOperatorSectors.join(", ")})` : ""}, mas o cliente abriu nova demanda no Site para "${quickTarget}"${interSectorAlert.suggestedOperatorName ? ` (responsável sugerido: ${interSectorAlert.suggestedOperatorName})` : ""}${interSectorAlert.dealId ? ` · Negociação CRM: ${interSectorAlert.dealId}` : ""}. Avalie transferir ou alinhar com o setor destino.`,
          `📌 Resumo rápido do Site (não pedir dados já informados): ${quickSummaryParts.join(" | ")}`,
          "",
        ]
      : []),
    `Triagem concluída no Site e transferida para o WhatsApp`,
    `Fluxo / Destino: ${input.route.targetFunnel || input.route.subflow || "Triagem SDR"}`,
    `Template enviado: ${
      templateActuallySent
        ? templateName
        : "Não enviado (atendimento humano já ativo no WhatsApp)"
    }`,
    ...(promotedFromNonSectorOperatorName
      ? [
          `Observação de roteamento: conversa anterior estava atribuída a ${promotedFromNonSectorOperatorName} (fora dos setores/rodízio) e foi promovida automaticamente para aprovação SDR.`,
        ]
      : []),
  ];
  const entries = Object.entries(input.data || {}).filter(
    ([k, v]) => !k.startsWith("_") && typeof v?.value === "string" && v.value.trim().length > 0,
  );
  if (entries.length > 0) {
    lines.push("", "Dados coletados no site:");
    for (const [k, v] of entries) {
      lines.push(`${k}: ${v.value!.trim()}`);
    }
  }
  return lines.join("\n");
}

/**
 * Garante a ordem cronológica exata no histórico do WhatsApp:
 * mensagens do site → despedida do bot no site → relatório da triagem → template oficial no WhatsApp.
 */
export function computeSiteHandoffMirrorTimestamps(params: {
  lastSiteMsgMs?: number | null;
  templateSentAtMs?: number | null;
  nowMs: number;
}): { closingSentAt: Date; summaryNoteSentAt: Date } {
  const { lastSiteMsgMs, templateSentAtMs, nowMs } = params;
  const siteTailMs = typeof lastSiteMsgMs === "number" && Number.isFinite(lastSiteMsgMs) ? lastSiteMsgMs : null;

  if (typeof templateSentAtMs === "number" && Number.isFinite(templateSentAtMs)) {
    const floorMs = siteTailMs !== null ? siteTailMs + 1 : templateSentAtMs - 1000;
    const latestClosingMs = templateSentAtMs - 2;
    const preferredClosingMs = Math.max(siteTailMs !== null ? siteTailMs + 200 : templateSentAtMs - 1000, templateSentAtMs - 1000);
    const closingMs =
      latestClosingMs >= floorMs
        ? Math.min(latestClosingMs, preferredClosingMs)
        : Math.max(templateSentAtMs - 2, 0);
    const summaryMs = Math.min(templateSentAtMs - 1, Math.max(closingMs + 1, templateSentAtMs - 500));
    return {
      closingSentAt: new Date(closingMs),
      summaryNoteSentAt: new Date(Math.max(summaryMs, closingMs)),
    };
  }

  const closingMs =
    siteTailMs !== null
      ? Math.max(siteTailMs + 200, nowMs - 200)
      : nowMs - 200;
  const summaryMs = Math.max(closingMs + 100, nowMs);
  return {
    closingSentAt: new Date(closingMs),
    summaryNoteSentAt: new Date(summaryMs),
  };
}

export function resolveTemplateTopicSummary(
  input: Pick<SiteWhatsappHandoffInput, "data" | "route">,
): string {
  const candidates = [
    input.data["MÁQUINA / PEÇA / INTERESSE"]?.value,
    input.data["SOLICITAÇÃO"]?.value,
    input.data["PRODUTO DE INTERESSE"]?.value,
    input.data["QUAL O TIPO DE PRODUTO?"]?.value,
    input.data["EQUIPAMENTO"]?.value,
    input.data["MAQUINA"]?.value,
    input.data["PECA"]?.value,
    input.data["ASSUNTO"]?.value,
    input.data["NECESSIDADE"]?.value,
    input.route.targetFunnel,
  ];
  for (const c of candidates) {
    if (typeof c === "string") {
      const clean = c.replace(/\s+/g, " ").trim();
      if (clean.length >= 2 && !/^aguardando/i.test(clean)) {
        return clean.slice(0, 80);
      }
    }
  }
  return "seu atendimento";
}

function buildSiteTemplatePayload(params: {
  template: {
    name: string;
    language: string;
    bodyText: string;
    bindings?: Record<string, "customer_name" | "operator_name" | "manual"> | null;
  };
  clientName: string;
  personaName: string;
  topicSummary: string;
}): { renderedText: string; templateComponents: any[] | undefined } {
  const base = buildTemplatePayloadFromRecord({
    template: params.template,
    clientName: params.clientName,
    personaName: params.personaName,
  });

  const body = params.template.bodyText || "";
  const matches = Array.from(body.matchAll(/\{\{(\d+)\}\}/g));
  const maxIdx = matches.length ? Math.max(...matches.map((m) => Number(m[1]) || 0)) : 0;
  const bindings = params.template.bindings || {};

  // Se o template tiver {{2}} (ou mais) sem binding explícito de operator_name, preenche com o assunto da triagem
  if (maxIdx >= 2 && base.templateComponents?.[0]?.parameters) {
    const paramsArr = [...base.templateComponents[0].parameters];
    let rendered = body;
    for (let i = 1; i <= maxIdx; i++) {
      const key = String(i);
      const binding = bindings[key];
      let val = paramsArr[i - 1]?.text || "";
      if (i >= 2 && binding !== "operator_name" && binding !== "customer_name") {
        val = params.topicSummary;
        paramsArr[i - 1] = { type: "text", text: val };
      }
      rendered = rendered.replaceAll(`{{${key}}}`, val);
    }
    return {
      renderedText: rendered,
      templateComponents: [{ type: "body", parameters: paramsArr }],
    };
  }

  return base;
}

export async function dispatchSiteTriageToWhatsApp(
  database: IndustrialDatabase,
  input: SiteWhatsappHandoffInput,
): Promise<SiteWhatsappHandoffResult> {
  const { tenantId, siteConversationId, siteFlowId, cycle } = input;
  if (!isSiteConversationId(siteConversationId)) {
    return { handedOff: false, reason: "not_site_conversation" };
  }

  const persona = getAiPersona(tenantId);
  if (persona.triagePolicy !== "industrial") {
    return { handedOff: false, reason: "non_industrial_tenant" };
  }

  // 1. Ler configuração do canal Site (template oficial Meta configurado)
  const [sdrConfigRow] = await database
    .select({ enabled: agentConfigs.enabled, config: agentConfigs.config })
    .from(agentConfigs)
    .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.agentType, "sdr")))
    .limit(1);

  const siteSettings = parseSiteChannelSettings(
    sdrConfigRow?.enabled === 1,
    sdrConfigRow?.config as Record<string, unknown>,
  );

  if (!siteSettings.whatsappTemplateId) {
    return { handedOff: false, reason: "site_whatsapp_template_not_configured" };
  }

  // 2. Resolver template aprovado na Meta (com auto-cura se ID mudou)
  const resolvedTemplate = await resolveApprovedRdTemplate(tenantId, siteSettings.whatsappTemplateId, {
    persistAutoHeal: false,
  });
  const templateRow = resolvedTemplate.template;
  if (!templateRow) {
    return { handedOff: false, reason: "site_whatsapp_template_not_approved" };
  }

  // 3. Carregar conversa do site + contato + telefone válido
  const [siteConv] = await database
    .select()
    .from(conversations)
    .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, siteConversationId)))
    .limit(1);

  if (!siteConv || siteConv.operatorId || siteConv.queueState === "finalizados") {
    return { handedOff: false, reason: "site_conversation_unavailable" };
  }

  const resolvedContactId = input.contactId || siteConv.contactId;
  const [contact] = resolvedContactId
    ? await database
        .select()
        .from(contacts)
        .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, resolvedContactId)))
        .limit(1)
    : [];

  if (!contact) {
    return { handedOff: false, reason: "contact_not_found" };
  }

  const rawPhone =
    contact.phone ||
    input.data["TELEFONE"]?.value ||
    siteConv.contactPhone ||
    "";
  const canonicalPhone = normalizeCanonicalPhone(rawPhone);
  if (!canonicalPhone) {
    return { handedOff: false, reason: "missing_phone" };
  }

  // 4. Localizar ou criar conversa oficial de WhatsApp (nunca `conv-lc-*` e nunca Baileys de vendedor)
  const waPrep = await database.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${`site_wa_handoff:${contact.id}`}))`,
    );

    const matchedPhone = await resolveOrEnsureContactPhoneRow(tx, tenantId, contact.id, {
      phone: canonicalPhone,
    });

    let waConv = await findConversationForContactPhone(tx, tenantId, contact.id, matchedPhone, null);
    if (waConv && isSiteConversationId(waConv.id)) {
      waConv = null;
    }
    if (!waConv) {
      const [fallbackConv] = await tx
        .select()
        .from(conversations)
        .where(
          and(
            eq(conversations.tenantId, tenantId),
            eq(conversations.contactId, contact.id),
            isNull(conversations.whatsappConnectionId),
            notLike(conversations.id, "conv-lc-%"),
          ),
        )
        .orderBy(desc(conversations.lastMessageTime))
        .limit(1);
      waConv = fallbackConv || null;
    }

    const now = new Date();
    if (waConv) {
      // Proteção: se já existe atendimento humano ATIVO no WhatsApp com operador pertencente
      // a algum setor/rodízio (conversa aberta, nunca `finalizados`), NÃO sequestra!
      // Porém, se a conversa aberta estava retida em operador fora de qualquer setor e fora do rodízio
      // (ex.: Recepção herdada de carteira), promove normalmente para `automacao` + aprovação SDR.
      let promotedFromNonSectorOperatorName: string | null = null;
      let operatorHasSectorOrRodizio = false;
      let previousOpName: string | null = null;
      let previousOpSectorNames: string[] = [];
      let previousOpFunnels: string[] = [];
      if (waConv.queueState !== "finalizados" && waConv.operatorId !== null) {
        const [tenantSectors, rodizioRows, opRows] = await Promise.all([
          tx
            .select({ id: sectors.id, name: sectors.name, operatorIds: sectors.operatorIds })
            .from(sectors)
            .where(eq(sectors.tenantId, tenantId)),
          tx
            .select({ config: agentConfigs.config })
            .from(agentConfigs)
            .where(and(eq(agentConfigs.tenantId, tenantId), eq(agentConfigs.agentType, "rodizio")))
            .limit(1),
          tx
            .select({ id: operators.id, name: operators.name })
            .from(operators)
            .where(and(eq(operators.tenantId, tenantId), eq(operators.id, waConv.operatorId)))
            .limit(1),
        ]);
        previousOpName = opRows[0]?.name || null;
        previousOpSectorNames = tenantSectors
          .filter((s) => Array.isArray(s.operatorIds) && s.operatorIds.includes(waConv!.operatorId!))
          .map((s) => String(s.name || "").trim())
          .filter(Boolean);
        const inAnySector = previousOpSectorNames.length > 0;
        const rodizioCfg = ((rodizioRows[0]?.config as RodizioConfig | undefined) || {}) as RodizioConfig;
        const flowOps = Array.isArray(rodizioCfg.flowOperators) ? rodizioCfg.flowOperators : [];
        const matchedFlowOp = flowOps.find(
          (op) => op && op.id === waConv!.operatorId && op.isParticipating !== false,
        );
        const inRodizio = Boolean(matchedFlowOp);
        previousOpFunnels = Array.isArray(matchedFlowOp?.funnels)
          ? matchedFlowOp.funnels.map((f) => String(f || "").trim()).filter(Boolean)
          : [];
        // Se o tenant ainda não cadastrou nenhum setor nem rodízio (ex.: ambiente mínimo/legado),
        // mantém o comportamento conservador de preservar o operador.
        const tenantHasRoutingStructure = tenantSectors.length > 0 || flowOps.length > 0;
        operatorHasSectorOrRodizio = !tenantHasRoutingStructure || inAnySector || inRodizio;
      }

      if (waConv.queueState !== "finalizados") {
        let hasNonInternalMessages = false;
        if (waConv.queueState === "meus" && waConv.operatorId === null) {
          const [realMsg] = await tx
            .select({ id: messages.id })
            .from(messages)
            .where(
              and(
                eq(messages.tenantId, tenantId),
                eq(messages.conversationId, waConv.id),
                eq(messages.isInternalNote, false),
              ),
            )
            .limit(1);
          hasNonInternalMessages = Boolean(realMsg);
        }

        if (
          shouldPreserveExistingWhatsappHumanOwner({
            queueState: waConv.queueState,
            operatorId: waConv.operatorId,
            hasNonInternalMessages,
            operatorHasSectorOrRodizio,
          })
        ) {
          return {
            conversation: waConv,
            hasActiveHuman: true,
            promotedFromNonSectorOperatorName: null,
            activeOperatorName: previousOpName,
            activeOperatorSectorNames: previousOpSectorNames,
            activeOperatorFunnels: previousOpFunnels,
          };
        }

        if (waConv.operatorId !== null && !operatorHasSectorOrRodizio) {
          promotedFromNonSectorOperatorName = previousOpName || waConv.operatorId;
        }
      }

      await setAttendanceActor(tx, tenantId, `${persona.name} (Site → WhatsApp)`, null);
      const [updated] = await tx
        .update(conversations)
        .set({
          queueState: "automacao",
          operatorId: null,
          sectorId: null,
          updatedAt: now,
        })
        .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, waConv.id)))
        .returning();
      return {
        conversation: updated || waConv,
        hasActiveHuman: false,
        promotedFromNonSectorOperatorName,
        activeOperatorName: null,
        activeOperatorSectorNames: [] as string[],
        activeOperatorFunnels: [] as string[],
      };
    }

    const newWaConvId = `conv-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
    await setAttendanceActor(tx, tenantId, `${persona.name} (Site → WhatsApp)`, null);
    const [created] = await tx
      .insert(conversations)
      .values({
        id: newWaConvId,
        tenantId,
        contactId: contact.id,
        contactPhoneId: matchedPhone?.id || null,
        contactPhone: matchedPhone?.phone || canonicalPhone,
        whatsappConnectionId: null,
        operatorId: null,
        queueState: "automacao",
        unreadCount: 0,
        lastMessageText: "",
        version: 1,
        lastMessageTime: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return {
      conversation: created,
      hasActiveHuman: false,
      promotedFromNonSectorOperatorName: null,
      activeOperatorName: null,
      activeOperatorSectorNames: [] as string[],
      activeOperatorFunnels: [] as string[],
    };
  });

  const waConversationId = waPrep.conversation.id;
  const idempotencyKey = `site-wa-handoff:${tenantId}:${siteConversationId}:${cycle}`;

  // Checkpoint durável ANTES do Step 5 (disparo Meta): se o container reiniciar (deploy/SIGTERM)
  // ou ocorrer falha transitória entre o envio do template na Meta e o commit do Step 6,
  // a varredura periódica retoma e conclui o Step 6 idempotentemente sem reenviar o template.
  const bridgeCheckpoint: SiteWhatsappBridgePendingCheckpoint = {
    waConversationId,
    cycle,
    templateName: templateRow.name,
    idempotencyKey,
    hasActiveHuman: waPrep.hasActiveHuman,
    startedAt: new Date().toISOString(),
    route: {
      subflow: input.route.subflow,
      funnelStage: input.route.funnelStage,
      targetFunnel: input.route.targetFunnel,
      needsReview: input.route.needsReview,
      reason: input.route.reason,
    },
    clientName: input.clientName || contact.name,
    companyName: input.companyName,
    contactId: contact.id,
    machineDecision: input.machineDecision ?? null,
    siteContext: input.siteContext ?? null,
  };
  try {
    await database
      .update(agentFlowStates)
      .set({
        metadata: sql`COALESCE(${agentFlowStates.metadata}, '{}'::jsonb) || ${JSON.stringify({
          siteWhatsappBridgePending: bridgeCheckpoint,
        })}::jsonb`,
      })
      .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, siteFlowId)));
  } catch (checkpointErr: any) {
    console.warn(
      `[Site→WhatsApp] Aviso ao gravar checkpoint pré-envio (${siteConversationId}):`,
      checkpointErr?.message || checkpointErr,
    );
  }

  // 5. Disparar o template Meta oficial ANTES de criar o card no CRM (garante 0 cards se envio falhar)
  const payload = buildSiteTemplatePayload({
    template: {
      name: templateRow.name,
      language: templateRow.language,
      bodyText: templateRow.bodyText,
      bindings: templateRow.bindings,
    },
    clientName: input.clientName || contact.name,
    personaName: persona.name,
    topicSummary: resolveTemplateTopicSummary(input),
  });

  let templateSentAtMs: number | null = null;
  if (!waPrep.hasActiveHuman) {
    const sendResult = await outboundQueue.enqueueAndSend({
      tenantId,
      conversationId: waConversationId,
      recipientPhone: canonicalPhone,
      recipientUserId: contact.whatsappUserId || undefined,
      text: payload.renderedText,
      templateName: templateRow.name,
      templateLanguage: templateRow.language || "pt_BR",
      templateComponents: payload.templateComponents,
      senderType: "bot",
      senderName: `${persona.name} (Site → WhatsApp)`,
      idempotencyKey,
    });

    if (!sendResult.success) {
      await database
        .update(agentFlowStates)
        .set({
          metadata: sql`COALESCE(${agentFlowStates.metadata}, '{}'::jsonb) || '{"siteWhatsappBridgePending": null}'::jsonb`,
        })
        .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, siteFlowId)))
        .catch(() => {});
      return {
        handedOff: false,
        reason: sendResult.error || "meta_template_send_failed",
        whatsappConversationId: waConversationId,
        templateName: templateRow.name,
      };
    }
    const parsedSentAt = sendResult.sentAtISO ? Date.parse(sendResult.sentAtISO) : NaN;
    templateSentAtMs = Number.isFinite(parsedSentAt) ? parsedSentAt : Date.now();
  }

  const effectiveBusinessHours =
    input.businessHours ??
    (await loadIndustrialBusinessHoursForTenant(database, tenantId, new Date())).evaluation;

  const fallbackClosingMessageForSite = buildSiteToWhatsappClosingMessage(
    input.clientName || contact.name,
    {
      hasActiveHuman: waPrep.hasActiveHuman,
      businessHours: effectiveBusinessHours,
    },
  );
  const closingMessageForSite =
    effectiveBusinessHours.enabled && effectiveBusinessHours.status !== "open"
      ? await composeIndustrialSiteClosingWithGemini({
          tenantId,
          conversationId: siteConversationId,
          aiPersona: persona,
          clientName: input.clientName || contact.name,
          hasActiveHuman: waPrep.hasActiveHuman,
          businessHours: effectiveBusinessHours,
          fallbackText: fallbackClosingMessageForSite,
        })
      : fallbackClosingMessageForSite;

  // 5.5 Classificação HITL de linha/máquina FORA da transação Step 6 (paridade total com prepareIndustrialApproval,
  //     garantindo promoção comercial W7.2 e preenchimento de SEMI - PERSONNALITÉ / MÁQUINA DE INTERESSE para leads do Site).
  const hitlClassification =
    persona.triagePolicy === "industrial"
      ? await resolveHitlCwrClassification(
          tenantId,
          input.route,
          input.data,
          input.machineDecision,
        )
      : {
          line: null,
          machineOfInterest: null,
          catalogMachineId: null,
          confidence: 0,
          method: "none",
        };
  const enrichedData: CollectedFields = { ...input.data };
  if (hitlClassification.line) {
    enrichedData["SEMI - PERSONNALITÉ"] = {
      value: hitlClassification.line,
      status: "filled",
    };
  }
  if (hitlClassification.machineOfInterest) {
    enrichedData["MÁQUINA DE INTERESSE"] = {
      value: hitlClassification.machineOfInterest,
      status: "filled",
    };
    const existingDisplayInterest =
      typeof enrichedData["MÁQUINA / PEÇA / INTERESSE"] === "string"
        ? enrichedData["MÁQUINA / PEÇA / INTERESSE"].trim()
        : String(enrichedData["MÁQUINA / PEÇA / INTERESSE"]?.value || "").trim();
    if (!existingDisplayInterest) {
      enrichedData["MÁQUINA / PEÇA / INTERESSE"] = {
        value: hitlClassification.machineOfInterest,
        status: "filled",
      };
    }
  }

  // 6. Pós-envio confirmado: copiar histórico do site (incluindo despedida do bot no site),
  //    criar card no funil correto, estacionar WhatsApp em `awaiting_approval` herdando 100%
  //    da triagem e concluir ciclo do site. Executa com retry automático em erros transitórios
  //    de transação PostgreSQL e log explícito com contexto completo em caso de falha.
  let committed: {
    suggestion: PendingApprovalSuggestion;
    dealResult: Awaited<ReturnType<typeof ensureSiteDealOnWhatsappHandoff>>;
  };
  try {
    committed = await runSiteHandoffStep6WithRetry(() =>
      database.transaction(async (tx) => {
        const now = new Date();

    // 6.1 Copiar mensagens do site + despedida de encerramento do site + nota interna de resumo (ordem cronológica estrita)
    const siteMsgs = await readSiteContinuationHistory(tx, tenantId, siteConversationId);
    const lastSiteMsgMs =
      siteMsgs.length > 0 ? new Date(siteMsgs[siteMsgs.length - 1].sentAt).getTime() : null;
    const { closingSentAt, summaryNoteSentAt } = computeSiteHandoffMirrorTimestamps({
      lastSiteMsgMs,
      templateSentAtMs,
      nowMs: now.getTime(),
    });

    const mirroredRows = siteMsgs.map((m) => ({
      id: `lcx-${sha256Hex(`${waConversationId}:${m.id}`).slice(0, 40)}`,
      tenantId,
      conversationId: waConversationId,
      senderType: m.senderType,
      senderName: m.senderName,
      content: m.content,
      isInternalNote: false,
      mediaInterpretation: m.mediaInterpretation,
      provider: m.provider || SITE_CHANNEL,
      direction: m.direction,
      status: m.status === "pending" || m.status === "sending" ? "accepted" : m.status,
      metaDetails: {
        ...(siteContextFromMessages([m]) ? { siteContext: siteContextFromMessages([m]) } : {}),
        copiedFrom: { channel: SITE_CHANNEL, conversationId: siteConversationId, messageId: m.id },
      },
      sentAt: m.sentAt,
      updatedAt: now,
    }));

    // Espelha também a mensagem de finalização enviada ao cliente no site para evitar impressão de vácuo na conversa do WhatsApp,
    // mas somente se o histórico do site ainda não contiver essa mesma despedida (evita duplicação pós-handoff como no caso Jessica Miguel Leal).
    const normalizedClosing = closingMessageForSite.replace(/\s+/g, " ").trim().toLowerCase();
    const closingAlreadyInSiteMsgs = siteMsgs.some(
      (m) =>
        m.senderType === "bot" &&
        String(m.content || "")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase() === normalizedClosing,
    );
    if (!closingAlreadyInSiteMsgs && normalizedClosing) {
      const closingMirrorId = `lcx-close-${sha256Hex(`${waConversationId}:${siteConversationId}:${cycle}`).slice(0, 34)}`;
      mirroredRows.push({
        id: closingMirrorId,
        tenantId,
        conversationId: waConversationId,
        senderType: "bot",
        senderName: `${persona.name} (SDR)`,
        content: closingMessageForSite,
        isInternalNote: false,
        mediaInterpretation: null,
        provider: SITE_CHANNEL,
        direction: "outbound",
        status: "accepted",
        metaDetails: {
          copiedFrom: {
            channel: SITE_CHANNEL,
            conversationId: siteConversationId,
            messageId: `site-closing:${siteConversationId}:${cycle}`,
          },
          siteClosingMessage: true,
        },
        sentAt: closingSentAt,
        updatedAt: now,
      });
    }

    if (mirroredRows.length > 0) {
      await tx.insert(messages).values(mirroredRows).onConflictDoNothing();
    }

    // 6.2 Vincular jornada do site ao contato e `lc_chats.wa_conversation_id`
    const visitorId = visitorIdFromSiteConversation(siteConversationId);
    if (visitorId) {
      const existingCf = ((contact.customFields as Record<string, unknown>) || {}) as Record<string, any>;
      const prevLinked = Array.isArray(existingCf.linkedSiteContactIds)
        ? existingCf.linkedSiteContactIds
        : [];
      const nextLinked = Array.from(new Set([...prevLinked, `cont-lc-${visitorId}`])).slice(-20);
      await tx
        .update(contacts)
        .set({
          ...(contact.mainChannel === "livechat" ? { mainChannel: "whatsapp" } : {}),
          customFields: {
            ...existingCf,
            siteVisitorId: visitorId,
            linkedSiteContactIds: nextLinked,
          },
        })
        .where(and(eq(contacts.tenantId, tenantId), eq(contacts.id, contact.id)));

      await tx
        .update(lcChats)
        .set({
          waConversationId,
          status: "bridge_sent",
          outcome: "bridge_whatsapp",
          closedAt: now,
        })
        .where(and(eq(lcChats.tenantId, tenantId), eq(lcChats.visitorId, visitorId)));
    }

    // 6.3 Calcular sugestão de destino/operador (somente leitura, sem consumir rodízio)
    const rawSuggestion = await computePendingApprovalSuggestion(tx, {
      tenantId,
      conversationId: waConversationId,
      cycle,
      route: input.route,
      data: enrichedData,
      clientName: input.clientName,
      companyName: input.companyName,
      machineDecision: input.machineDecision,
      hitlClassification,
    });
    if (
      rawSuggestion.targetFunnel &&
      rawSuggestion.targetFunnel !== INDUSTRIAL_REVIEW_FUNNEL &&
      ["MAQUINAS", "PERSONNALITE"].includes(rawSuggestion.subflow || "")
    ) {
      enrichedData["SETOR / FUNIL DE DESTINO"] = {
        value: rawSuggestion.targetFunnel,
        status: "filled",
      };
    }

    // 6.4 Criar/reutilizar o card no funil correspondente (CWR para comercial; funil próprio p/ Pós-Venda/Suporte/Financeiro).
    //     Quando o WhatsApp já tem atendimento humano ativo (`waPrep.hasActiveHuman === true`), não haverá aprovação SDR
    //     para atribuir depois: atribui o operador sugerido no card operacional para evitar card órfão `operatorId=null` (W10.2).
    const dealResult = await ensureSiteDealOnWhatsappHandoff(tx, {
      tenantId,
      whatsappConversationId: waConversationId,
      siteConversationId,
      contactId: contact.id,
      destinationKey: rawSuggestion.destinationKey,
      targetPipelineId: rawSuggestion.suggestedPipelineId,
      targetStageId: rawSuggestion.suggestedStageId,
      operatorId: waPrep.hasActiveHuman ? rawSuggestion.suggestedOperatorId || null : null,
      clientName: input.clientName,
      companyName: input.companyName,
      actorName: persona.name,
      collectedData: input.data,
    });

    const interSectorConflict =
      waPrep.hasActiveHuman &&
      detectSiteWhatsappInterSectorConflict({
        currentOperatorSectorNames: waPrep.activeOperatorSectorNames,
        currentOperatorFunnels: waPrep.activeOperatorFunnels,
        siteTargetFunnel: rawSuggestion.targetFunnel || input.route.targetFunnel,
        siteSubflow: rawSuggestion.subflow || input.route.subflow,
      });

    const summaryNoteId = `note-swa-${sha256Hex(`${tenantId}:${siteConversationId}:${cycle}`).slice(0, 32)}`;
    await tx
      .insert(messages)
      .values({
        id: summaryNoteId,
        tenantId,
        conversationId: waConversationId,
        senderType: "system",
        senderName: `${persona.name} (Site → WhatsApp)`,
        content: summarizeSiteTriageNote(
          input,
          templateRow.name,
          !waPrep.hasActiveHuman,
          waPrep.promotedFromNonSectorOperatorName,
          interSectorConflict
            ? {
                activeOperatorName: waPrep.activeOperatorName,
                activeOperatorSectors: waPrep.activeOperatorSectorNames,
                suggestedOperatorName: rawSuggestion.suggestedOperatorName || null,
                dealId: dealResult.dealId || null,
              }
            : null,
        ),
        isInternalNote: true,
        provider: "internal",
        direction: "outbound",
        status: "delivered",
        sentAt: summaryNoteSentAt,
        updatedAt: now,
      })
      .onConflictDoNothing();

    if (waPrep.hasActiveHuman) {
      await tx
        .update(conversations)
        .set({
          unreadCount: sql`COALESCE(${conversations.unreadCount}, 0) + 1`,
          lastMessageTime: now,
          updatedAt: now,
          version: sql`${conversations.version} + 1`,
        })
        .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, waConversationId)));
      if (interSectorConflict) {
        console.warn(
          `[Site→WhatsApp][${tenantId}] ⚠️ Conflito inter-setorial (${siteConversationId} → ${waConversationId}): operador WA=${waPrep.activeOperatorName || waPrep.conversation.operatorId} [${waPrep.activeOperatorSectorNames.join(",")}] vs destino Site=${rawSuggestion.targetFunnel} (sugerido=${rawSuggestion.suggestedOperatorName || "n/a"}, deal=${dealResult.dealId || "n/a"}).`,
        );
      }
    }

    const suggestion: PendingApprovalSuggestion = {
      ...rawSuggestion,
      dealId: dealResult.dealId || rawSuggestion.dealId || null,
      suggestedSemiPersonnalite: hitlClassification.line,
      originalSuggestedSemiPersonnalite: hitlClassification.line,
      suggestedMachineOfInterest: hitlClassification.machineOfInterest,
      suggestedCatalogMachineId: hitlClassification.catalogMachineId,
      classificationConfidence: hitlClassification.confidence,
      classificationMethod: hitlClassification.method,
    };

    // 6.5 Criar/atualizar ciclo SDR na conversa do WhatsApp já em `awaiting_approval` (herdando 100% da triagem!)
    if (!waPrep.hasActiveHuman) {
      const waFlowId = `fs-sdr-${tenantId}-${waConversationId}`;
      const [existingWaFlow] = await tx
        .select()
        .from(agentFlowStates)
        .where(
          and(
            eq(agentFlowStates.tenantId, tenantId),
            eq(agentFlowStates.conversationId, waConversationId),
            eq(agentFlowStates.agentType, "sdr"),
          ),
        )
        .orderBy(desc(agentFlowStates.startedAt), desc(agentFlowStates.id))
        .limit(1);

      const waFlowMetadata: Record<string, unknown> = {
        ...((existingWaFlow?.metadata as Record<string, unknown>) || {}),
        triagePolicyVersion: INDUSTRIAL_POLICY_VERSION,
        greetingDone: true,
        subflow: suggestion.subflow || input.route.subflow,
        funnelStage:
          suggestion.subflow === "PERSONNALITE"
            ? "personnalite"
            : suggestion.subflow === "MAQUINAS"
              ? "maquinas"
              : input.route.funnelStage,
        targetFunnel: suggestion.targetFunnel,
        needsReview: suggestion.needsReview,
        routeReason: input.route.reason,
        missingFields: [],
        readyForHandoff: true,
        handoffStatus: "awaiting_approval",
        pendingApproval: suggestion,
        cwrClassificationSuggestion: {
          line: hitlClassification.line,
          machineOfInterest: hitlClassification.machineOfInterest,
          catalogMachineId: hitlClassification.catalogMachineId,
          confidence: hitlClassification.confidence,
          method: hitlClassification.method,
          recordedAt: now.toISOString(),
        },
        originatedFromSiteConversationId: siteConversationId,
        continuedFrom: { conversationId: siteConversationId, channel: SITE_CHANNEL },
        siteWhatsappTemplateSent: true,
        siteWhatsappTemplateName: templateRow.name,
        ...(input.siteContext ? { siteContext: input.siteContext } : {}),
        ...(input.machineDecision ? { machineDecision: input.machineDecision } : {}),
        ...(suggestion.dealId ? { localCrmDealId: suggestion.dealId } : {}),
        ...(dealResult.dealTitle ? { localCrmDealTitle: dealResult.dealTitle } : {}),
        ...(suggestion.suggestedOperatorId ? { suggestedOperatorId: suggestion.suggestedOperatorId } : {}),
        ...(suggestion.suggestedOperatorName ? { suggestedOperatorName: suggestion.suggestedOperatorName } : {}),
      };

      if (existingWaFlow && existingWaFlow.outcome === "in_progress") {
        await tx
          .update(agentFlowStates)
          .set({
            collectedData: enrichedData,
            currentStep: "Aguardando Aprovação SDR",
            outcome: "in_progress",
            completedAt: null,
            lastInteractionAt: now,
            metadata: waFlowMetadata,
          })
          .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, existingWaFlow.id)));
      } else {
        if (existingWaFlow) {
          await tx
            .delete(agentFlowStates)
            .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, existingWaFlow.id)));
        }
        await tx.insert(agentFlowStates).values({
          id: waFlowId,
          tenantId,
          conversationId: waConversationId,
          agentType: "sdr",
          currentStep: "Aguardando Aprovação SDR",
          collectedData: enrichedData,
          metadata: waFlowMetadata,
          startedAt: now,
          lastInteractionAt: now,
          completedAt: null,
          outcome: "in_progress",
        });
      }
    }

    // 6.6 Concluir ciclo no Kanban do Site (`conv-lc-*`) sem duplicar aprovação pendente
    const [siteFlow] = await tx
      .select()
      .from(agentFlowStates)
      .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, siteFlowId)))
      .for("update")
      .limit(1);

    if (siteFlow) {
      const nextSiteMeta: Record<string, unknown> = {
        ...((siteFlow.metadata as Record<string, unknown>) || {}),
        triagePolicyVersion: INDUSTRIAL_POLICY_VERSION,
        subflow: input.route.subflow,
        funnelStage: input.route.funnelStage,
        targetFunnel: suggestion.targetFunnel,
        routeReason: input.route.reason,
        missingFields: [],
        readyForHandoff: true,
        handoffStatus: "continued_to_whatsapp",
        siteWhatsappBridgePending: null,
        whatsappConversationId: waConversationId,
        continuedTo: { conversationId: waConversationId, channel: "whatsapp" },
        siteWhatsappTemplateSent: true,
        siteWhatsappTemplateDispatched: !waPrep.hasActiveHuman,
        siteWhatsappTemplateName: templateRow.name,
        ...(suggestion.dealId ? { localCrmDealId: suggestion.dealId } : {}),
        ...(dealResult.dealTitle ? { localCrmDealTitle: dealResult.dealTitle } : {}),
        ...(input.machineDecision ? { machineDecision: input.machineDecision } : {}),
      };

      const [updatedSiteFlow] = await tx
        .update(agentFlowStates)
        .set({
          collectedData: input.data,
          currentStep: "Enviado p/ WhatsApp",
          outcome: "transferred",
          completedAt: now,
          lastInteractionAt: now,
          metadata: nextSiteMeta,
        })
        .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, siteFlow.id)))
        .returning();

      if (updatedSiteFlow) {
        await appendIndustrialJournal(tx, siteFlow, updatedSiteFlow, "handoff", `site-wa:${cycle}`);
      }
    }

    // Marca a conversa do site como finalizada após concluir o encaminhamento para o WhatsApp
    await tx
      .update(conversations)
      .set({
        queueState: "finalizados",
        unreadCount: 0,
        updatedAt: now,
        version: sql`${conversations.version} + 1`,
      })
      .where(and(eq(conversations.tenantId, tenantId), eq(conversations.id, siteConversationId)));

        return { suggestion, dealResult };
      }),
    );
  } catch (step6Err: any) {
    console.error("[Site→WhatsApp] ❌ Falha crítica no Step 6 pós-envio do template Meta:", {
      tenantId,
      siteConversationId,
      waConversationId,
      templateName: templateRow.name,
      idempotencyKey,
      code: step6Err?.code || step6Err?.cause?.code || null,
      message: step6Err?.message || String(step6Err),
      stack: step6Err?.stack || null,
    });
    throw step6Err;
  }

  // 7. Notificar setor SDR apontando para a conversa do WhatsApp (onde já aguarda aprovação)
  //    e gerar nota interna formatada do Fagner (resumo, demanda e justificativa de setor/pessoa/subcategoria).
  if (!waPrep.hasActiveHuman) {
    void notifySdrTeamApprovalPending(database, {
      tenantId,
      conversationId: waConversationId,
      suggestion: committed.suggestion,
    }).catch((err: any) =>
      console.warn("[Site→WhatsApp] Aviso ao notificar SDR sobre aprovação pendente:", err?.message),
    );
    void import("../triage/industrial-approval-note")
      .then(({ ensureIndustrialApprovalInternalNote }) =>
        ensureIndustrialApprovalInternalNote(database, {
          tenantId,
          conversationId: waConversationId,
          cycle,
          suggestion: committed.suggestion,
          collectedData: enrichedData,
          route: input.route,
          machineDecision: input.machineDecision ?? null,
          sourceChannel: "site_to_whatsapp",
        }),
      )
      .catch((err: any) =>
        console.warn("[Site→WhatsApp] Aviso ao criar nota interna da triagem:", err?.message),
      );
  }

  return {
    handedOff: true,
    whatsappConversationId: waConversationId,
    dealId: committed.dealResult.dealId || null,
    dealTitle: committed.dealResult.dealTitle || null,
    pipelineId: committed.dealResult.pipelineId || null,
    stageId: committed.dealResult.stageId || null,
    templateName: templateRow.name,
    closingMessageForSite,
    suggestion: committed.suggestion,
    preservedHumanOperator: waPrep.hasActiveHuman,
  };
}

/**
 * Auto-recuperação idempotente de uma ponte Site → WhatsApp interrompida entre o Step 5
 * (template Meta enviado) e o Step 6 (espelhamento + deal CRM + `awaiting_approval` no WA + fechamento do Site),
 * por exemplo durante um reinício de deploy no Railway ou erro transitório de banco.
 *
 * Como `outboundQueue.enqueueAndSend` é 100% idempotente por `idempotencyKey`,
 * reexecutar `dispatchSiteTriageToWhatsApp` nunca reenvia o template na Meta.
 */
export async function recoverInterruptedSiteWhatsappBridge(
  database: IndustrialDatabase,
  params: {
    tenantId: string;
    siteConversationId: string;
    siteFlowId: string;
    collectedData: CollectedFields;
    pending: SiteWhatsappBridgePendingCheckpoint;
    nowMs?: number;
  },
): Promise<SiteWhatsappHandoffResult> {
  const { tenantId, siteConversationId, siteFlowId, collectedData, pending } = params;
  const nowMs = params.nowMs ?? Date.now();
  const startedMs = Date.parse(pending.startedAt);
  const ageMs = Number.isFinite(startedMs) ? Math.max(0, nowMs - startedMs) : Number.POSITIVE_INFINITY;

  const [persistedTemplate] = await database
    .select({ id: messages.id, status: messages.status })
    .from(messages)
    .where(
      and(
        eq(messages.tenantId, tenantId),
        eq(messages.idempotencyKey, pending.idempotencyKey),
        inArray(messages.status, ["sent", "accepted", "delivered", "read"]),
      ),
    )
    .limit(1);

  const canRecover =
    Boolean(persistedTemplate) ||
    pending.hasActiveHuman ||
    ageMs <= SITE_WA_BRIDGE_UNSENT_RETRY_WINDOW_MS;

  if (!canRecover) {
    await database
      .update(agentFlowStates)
      .set({
        metadata: sql`COALESCE(${agentFlowStates.metadata}, '{}'::jsonb) || '{"siteWhatsappBridgePending": null}'::jsonb`,
      })
      .where(and(eq(agentFlowStates.tenantId, tenantId), eq(agentFlowStates.id, siteFlowId)))
      .catch(() => {});
    return { handedOff: false, reason: "bridge_checkpoint_expired_without_template" };
  }

  return dispatchSiteTriageToWhatsApp(database, {
    tenantId,
    siteConversationId,
    siteFlowId,
    cycle: pending.cycle,
    route: pending.route,
    data: collectedData,
    clientName: pending.clientName,
    companyName: pending.companyName,
    contactId: pending.contactId,
    machineDecision: pending.machineDecision ?? undefined,
    siteContext: pending.siteContext ?? undefined,
  });
}
