import crypto from "node:crypto";
import { isAutomatedBotOrUraMessage } from "./industrial-policy.ts";
import { isOwnSdrOutboundSender } from "./industrial-ownership-guard.ts";
import {
  DEFAULT_INDUSTRIAL_SCHEDULE,
  parseIndustrialScheduleConfig,
  getZonedDateParts,
  isWithinIndustrialSchedule,
  getNextIndustrialOpenInfo,
  buildIndustrialOffHoursClosingNotice,
  type IndustrialScheduleConfig,
  type NonWorkingCalendarDay,
} from "./industrial-business-hours.ts";

export {
  DEFAULT_INDUSTRIAL_SCHEDULE,
  parseIndustrialScheduleConfig,
  getZonedDateParts,
  isWithinIndustrialSchedule,
  getNextIndustrialOpenInfo,
  buildIndustrialOffHoursClosingNotice,
  type IndustrialScheduleConfig,
  type NonWorkingCalendarDay,
};

function isExternalHumanAgentMessage(msg: {
  senderType: string;
  senderName?: string | null;
}): boolean {
  return msg.senderType === "agent" && !isOwnSdrOutboundSender(msg.senderName);
}

function isSiteConversationId(conversationId: string): boolean {
  return (
    typeof conversationId === "string" &&
    (conversationId.startsWith("conv-lc-") || conversationId.startsWith("site-"))
  );
}

export interface IndustrialSilenceConfig {
  enabled: boolean;
  followUpEnabled: boolean;
  followUp1Minutes: number;
  followUp2Minutes: number;
  noResponseAfterFollowUp2Minutes: number;
  noResponseMinutesAfterFollowUp2: number;
  endOfDayHour: number;
  endOfDayHourBrt: number;
  sitePartialRescueMinutes: number;
  /** Minutos de silêncio para 1 toque curto no Site enquanto o visitante ainda está na sessão. */
  siteFollowUpMinutes: number;
  /** Limite máximo de silêncio no Site para disparar follow-up (evita cobrar horas depois / madrugada). */
  siteFollowUpMaxSilenceMinutes: number;
  /** Minutos máximos de silêncio no Site antes de encerrar automaticamente como Sem Resposta (evita sessões zumbi). */
  siteNoResponseMinutes: number;
  /** Minutos após abertura do expediente (ex.: 30 -> 08:30 BRT) antes de retomar leads da madrugada. */
  morningSoftStartMinutes: number;
  /** Limite seguro da janela de 24h da Meta (padrão 23h45 = 1425 min) para envio em texto livre. */
  metaWindowMinutes: number;
  /** Habilita o juiz e redator contextual via Vertex AI (Gemini Flash). */
  aiDecisionEnabled: boolean;
  pauseOutsideSchedule: boolean;
  pauseFollowUpOutsideSchedule: boolean;
}

export const DEFAULT_INDUSTRIAL_SILENCE_CONFIG: IndustrialSilenceConfig = {
  enabled: true,
  followUpEnabled: true,
  followUp1Minutes: 60,
  followUp2Minutes: 120,
  noResponseAfterFollowUp2Minutes: 180,
  noResponseMinutesAfterFollowUp2: 180,
  endOfDayHour: 20,
  endOfDayHourBrt: 20,
  sitePartialRescueMinutes: 10,
  siteFollowUpMinutes: 5,
  siteFollowUpMaxSilenceMinutes: 15,
  siteNoResponseMinutes: 180,
  morningSoftStartMinutes: 30,
  metaWindowMinutes: 1425,
  aiDecisionEnabled: true,
  pauseOutsideSchedule: true,
  pauseFollowUpOutsideSchedule: true,
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

export function parseIndustrialSilenceConfig(
  raw?: Record<string, unknown> | null,
): IndustrialSilenceConfig {
  const source =
    raw && typeof raw.industrialSilence === "object" && raw.industrialSilence !== null
      ? (raw.industrialSilence as Record<string, unknown>)
      : raw || {};

  const enabled =
    typeof source.enabled === "boolean"
      ? source.enabled
      : typeof source.followUpEnabled === "boolean"
        ? source.followUpEnabled
        : DEFAULT_INDUSTRIAL_SILENCE_CONFIG.enabled;

  const followUp1Minutes = clampInt(
    source.followUp1Minutes,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.followUp1Minutes,
    5,
    480,
  );
  const followUp2Minutes = clampInt(
    source.followUp2Minutes,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.followUp2Minutes,
    5,
    480,
  );
  const noResponseAfterFollowUp2Minutes = clampInt(
    source.noResponseAfterFollowUp2Minutes ?? source.noResponseMinutesAfterFollowUp2,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.noResponseAfterFollowUp2Minutes,
    10,
    1440,
  );
  const endOfDayHour = clampInt(
    source.endOfDayHour ?? source.endOfDayHourBrt,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.endOfDayHour,
    0,
    23,
  );
  const sitePartialRescueMinutes = clampInt(
    source.sitePartialRescueMinutes,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.sitePartialRescueMinutes,
    5,
    120,
  );
  const siteFollowUpMinutes = clampInt(
    source.siteFollowUpMinutes,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.siteFollowUpMinutes,
    2,
    30,
  );
  const siteFollowUpMaxSilenceMinutes = clampInt(
    source.siteFollowUpMaxSilenceMinutes,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.siteFollowUpMaxSilenceMinutes,
    siteFollowUpMinutes,
    60,
  );
  const siteNoResponseMinutes = clampInt(
    source.siteNoResponseMinutes,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.siteNoResponseMinutes,
    Math.max(30, siteFollowUpMaxSilenceMinutes + 15),
    1440,
  );
  const morningSoftStartMinutes = clampInt(
    source.morningSoftStartMinutes,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.morningSoftStartMinutes,
    0,
    120,
  );
  const metaWindowMinutes = clampInt(
    source.metaWindowMinutes,
    DEFAULT_INDUSTRIAL_SILENCE_CONFIG.metaWindowMinutes,
    60,
    1440,
  );
  const aiDecisionEnabled =
    typeof source.aiDecisionEnabled === "boolean"
      ? source.aiDecisionEnabled
      : DEFAULT_INDUSTRIAL_SILENCE_CONFIG.aiDecisionEnabled;
  const pauseOutsideSchedule =
    typeof source.pauseOutsideSchedule === "boolean"
      ? source.pauseOutsideSchedule
      : typeof source.pauseFollowUpOutsideSchedule === "boolean"
        ? source.pauseFollowUpOutsideSchedule
        : DEFAULT_INDUSTRIAL_SILENCE_CONFIG.pauseOutsideSchedule;

  return {
    enabled,
    followUpEnabled: enabled,
    followUp1Minutes,
    followUp2Minutes,
    noResponseAfterFollowUp2Minutes,
    noResponseMinutesAfterFollowUp2: noResponseAfterFollowUp2Minutes,
    endOfDayHour,
    endOfDayHourBrt: endOfDayHour,
    sitePartialRescueMinutes,
    siteFollowUpMinutes,
    siteFollowUpMaxSilenceMinutes,
    siteNoResponseMinutes,
    morningSoftStartMinutes,
    metaWindowMinutes,
    aiDecisionEnabled,
    pauseOutsideSchedule,
    pauseFollowUpOutsideSchedule: pauseOutsideSchedule,
  };
}

export function deterministicIndustrialFollowUpMessageId(
  tenantId: string,
  flowId: string,
  cycle: string,
  stage: 1 | 2,
): string {
  const digest = crypto
    .createHash("sha256")
    .update(`fu-ind:${tenantId}:${flowId}:${cycle}:${stage}`)
    .digest("hex")
    .slice(0, 32);
  return `fu-ind-s${stage}-${digest}`;
}

export function deterministicIndustrialHandoffConfirmMessageId(
  tenantId: string,
  flowId: string,
  cycle: string,
): string {
  const digest = crypto
    .createHash("sha256")
    .update(`hconf:${tenantId}:${flowId}:${cycle}`)
    .digest("hex")
    .slice(0, 32);
  return `hconf-${digest}`;
}

export function formatFirstNameTitleCase(rawName: string): string {
  const cleaned = String(rawName || "")
    .trim()
    .split(/\s+/)[0]
    ?.replace(/[^\p{L}-]/gu, "");
  if (!cleaned || cleaned.length < 2) return "";
  return cleaned
    .split("-")
    .map((part) => {
      if (!part) return "";
      const lower = part.toLocaleLowerCase("pt-BR");
      return lower.charAt(0).toLocaleUpperCase("pt-BR") + lower.slice(1);
    })
    .filter(Boolean)
    .join("-");
}

function extractFirstName(collectedData?: Record<string, unknown> | null): string | null {
  if (!collectedData || typeof collectedData !== "object") return null;
  const entry = collectedData["NOME COMPLETO"] as { value?: unknown; status?: unknown } | undefined;
  const raw = typeof entry?.value === "string" ? entry.value.trim() : "";
  if (!raw || /aguardando|n[aã]o informado|visitante|cliente/i.test(raw)) return null;
  const formatted = formatFirstNameTitleCase(raw);
  return formatted && formatted.length >= 2 ? formatted : null;
}

function extractShortFollowUpTopic(collectedData?: Record<string, unknown> | null): string | null {
  if (!collectedData || typeof collectedData !== "object") return null;
  const candidates = [
    collectedData["MÁQUINA / PEÇA / INTERESSE"],
    collectedData["RAMO / O QUE EMBALA"],
  ];
  for (const item of candidates) {
    const raw =
      typeof item === "string"
        ? item.trim()
        : typeof (item as { value?: unknown } | null)?.value === "string"
          ? String((item as { value?: unknown }).value).trim()
          : "";
    if (!raw || /^(aguardando|n[aã]o informado|-|\?)$/i.test(raw)) continue;
    const compact = raw.replace(/\s+/g, " ").trim();
    if (compact.length >= 3 && compact.length <= 48) {
      return compact.charAt(0).toLocaleLowerCase("pt-BR") + compact.slice(1);
    }
  }
  return null;
}

export function buildIndustrialFollowUpText(params: {
  personaName?: string;
  stage: 1 | 2;
  collectedData?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  cycle?: string;
}): string {
  const firstName = extractFirstName(params.collectedData);
  const topic = extractShortFollowUpTopic(params.collectedData);
  const missingFields = Array.isArray(params.metadata?.missingFields)
    ? params.metadata.missingFields.map((v) => String(v || "").toLowerCase())
    : [];

  if (params.stage === 1) {
    const greeting = firstName ? `Oi, ${firstName}!` : "Oi!";
    const companyEntry = params.collectedData?.["EMPRESA"] as { value?: unknown } | string | undefined;
    const companyRaw =
      typeof companyEntry === "string"
        ? companyEntry.trim()
        : typeof companyEntry?.value === "string"
          ? companyEntry.value.trim()
          : "";
    const hasCompanyFilled =
      Boolean(companyRaw) && !/^(aguardando|n[aã]o informado|-|\?)$/i.test(companyRaw);

    if (
      missingFields.some(
        (f) => f === "document" || f.includes("cnpj") || f.includes("cpf") || f.includes("empresa"),
      )
    ) {
      if (hasCompanyFilled) {
        return topic
          ? `${greeting} Para finalizar seu atendimento sobre ${topic}, consegue me informar o CNPJ ou CPF para o cadastro?`
          : `${greeting} Para finalizar seu atendimento, consegue me informar o CNPJ ou CPF para o cadastro?`;
      }
      return topic
        ? `${greeting} Para agilizar o cadastro e encaminhar seu atendimento sobre ${topic}, qual é o seu CNPJ ou CPF?`
        : `${greeting} Para agilizar o cadastro e dar sequência ao seu atendimento, qual é o seu CNPJ ou CPF?`;
    }
    if (
      missingFields.some(
        (f) => f === "production" || f.includes("volume") || f.includes("produc"),
      )
    ) {
      return topic
        ? `${greeting} Para o especialista indicar a melhor opção em ${topic}, você tem uma ideia aproximada da sua produção diária?`
        : `${greeting} Para o especialista indicar a melhor opção, você tem uma ideia aproximada da sua produção diária?`;
    }
    if (missingFields.some((f) => f === "name" || f.includes("nome"))) {
      return topic
        ? `${greeting} Para eu encaminhar sua solicitação sobre ${topic}, como você se chama?`
        : `${greeting} Para eu encaminhar sua solicitação para a equipe, como você se chama?`;
    }
    if (topic) {
      return `${greeting} Seguimos com o atendimento sobre ${topic} por aqui — assim que puder responder minha última pergunta, já dou sequência.`;
    }
    return firstName
      ? `Oi, ${firstName}! Seguimos com seu atendimento por aqui — assim que puder me responder, já dou sequência com nossa equipe.`
      : "Oi! Seguimos com seu atendimento por aqui — assim que puder me responder, já dou sequência com nossa equipe.";
  }

  if (topic) {
    return firstName
      ? `${firstName}, vou deixar o atendimento sobre ${topic} em aberto por aqui para não te atrapalhar. Quando quiser continuar, é só chamar!`
      : `Vou deixar o atendimento sobre ${topic} em aberto por aqui para não te atrapalhar. Quando quiser continuar, é só chamar!`;
  }
  return firstName
    ? `${firstName}, vou deixar nosso atendimento em aberto por aqui para não te incomodar. Quando quiser continuar, é só mandar mensagem!`
    : "Vou deixar nosso atendimento em aberto por aqui para não te incomodar. Quando quiser continuar, é só mandar mensagem!";
}

const SUBSTANTIVE_PARTIAL_LEAD_KEYS = new Set([
  "MÁQUINA / PEÇA / INTERESSE",
  "RAMO / O QUE EMBALA",
  "VOLUME / PRODUÇÃO",
  "EMPRESA",
  "CNPJ OU CPF",
  "CNPJ",
  "CPF",
  "SOLICITAÇÃO",
  "PRODUTO DE INTERESSE",
  "QUAL O TIPO DE PRODUTO?",
]);

export function hasPartialCollectedData(collectedData?: Record<string, unknown> | null): boolean {
  if (!collectedData || typeof collectedData !== "object") return false;
  for (const [key, raw] of Object.entries(collectedData)) {
    if (key.startsWith("_")) continue;
    if (!SUBSTANTIVE_PARTIAL_LEAD_KEYS.has(key)) continue;
    const entry = raw as { value?: unknown } | null;
    const val = typeof entry?.value === "string" ? entry.value.trim() : "";
    if (val && !/^(aguardando|n[aã]o informado|-|\?)$/i.test(val)) return true;
  }
  return false;
}

function parseIsoTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function resolvePreSilenceStage(metadata?: Record<string, unknown> | null): string {
  const pre =
    typeof metadata?.preSilenceFunnelStage === "string" ? metadata.preSilenceFunnelStage.trim() : "";
  if (pre && pre !== "sem_resposta") return pre;
  const current = typeof metadata?.funnelStage === "string" ? metadata.funnelStage.trim() : "";
  if (current && current !== "sem_resposta") return current;
  return "triagem";
}

export interface IndustrialSilenceEvalInput {
  now: Date;
  withinSchedule: boolean;
  /** Hora de abertura configurada do expediente comercial (padrão 8). */
  scheduleStartHour?: number;
  /** Minuto de abertura configurado do expediente comercial (padrão 0). */
  scheduleStartMinute?: number;
  /** Timezone configurado do expediente comercial (padrão America/Sao_Paulo). */
  scheduleTimezone?: string;
  flow: {
    id: string;
    tenantId: string;
    conversationId: string;
    startedAt?: Date | null;
    lastInteractionAt?: Date | null;
    outcome?: string | null;
    currentStep?: string | null;
    completedAt?: Date | null;
    followUpStage?: number | null;
    collectedData?: Record<string, unknown> | null;
    metadata?: Record<string, unknown> | null;
  };
  conversation: {
    id: string;
    queueState: string;
    operatorId?: string | null;
    contactId?: string | null;
  } | null;
  recentMessages: ReadonlyArray<{
    id: string;
    senderType: string;
    senderName?: string | null;
    sentAt: Date | string;
    content?: string | null;
  }>;
  config?: Partial<IndustrialSilenceConfig> | null;
}

export interface IndustrialSilenceEvalDecision {
  action: "none" | "cancel_by_human" | "reset_followup" | "send_followup" | "mark_no_response";
  reason: string;
  nextStage?: 1 | 2 | 3;
  rescuePartialLead: boolean;
}

const CLIENT_RESCHEDULE_PATTERN =
  /\b(?:amanha|na\s+segunda|segunda[\s-]?feira|terca[\s-]?feira|quarta[\s-]?feira|quinta[\s-]?feira|sexta[\s-]?feira|semana\s+que\s+vem|mais\s+tarde|depois\s+(?:eu\s+|te\s+)?(?:mando|envio|passo|falo|conversamos|retorno)|em\s+horario\s+comercial|no\s+proximo\s+dia\s+util|vou\s+(?:precisar\s+)?pegar\s+.*amanha|a\s+gente\s+conversa\s+(?:amanha|segunda|depois))\b/i;

export function isClientReschedulingTurn(raw: string): boolean {
  const normalized = String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (!normalized) return false;
  return CLIENT_RESCHEDULE_PATTERN.test(normalized);
}

const NON_COMMERCIAL_SILENCE_EXEMPT_SUBFLOWS = new Set([
  "5B_CURRICULO",
  "5C_COMPRAS",
  "3_AT_TERCEIROS",
]);

const NON_COMMERCIAL_SILENCE_EXEMPT_STEPS = new Set([
  "concluido (informativo)",
  "encerrado (sem interesse)",
  "ignorado (ura/bot externo)",
]);

const BOT_PENDING_TRIAGE_QUESTION_PATTERN =
  /\b(?:qual\s+(?:o\s+|a\s+|seu\s+|sua\s+)?(?:nome|cnpj|cpf|produto|producao|volume|peca|modelo|maquina|equipamento|empresa|ramo|problema)|me\s+inform[ae]|me\s+pass[ae]|pode\s+me\s+(?:informar|passar|dizer|confirmar)|sua\s+empresa\s+e\s+a\b|o\s+que\s+voce\s+(?:vai|precisa|pretende)\s+(?:embalar|envasar|selar|produzir|datar|rotular)|qual\s+a\s+sua\s+producao|qual\s+o\s+volume)\b/i;

const BOT_CLOSING_OR_COURTESY_WRAPUP_PATTERN =
  /(?:(?:ficamos|continuamos|estamos|estaremos|permanecemos|fico|estarei|continuo)\s+a\s+(?:sua\s+|total\s+|inteira\s+)?disposicao|deixo\s+(?:nossos?\s+canais?\s+)?a\s+disposicao|(?:como\s+)?nao\s+ha\s+outra\s+necessidade\s+no\s+momento|qualquer\s+(?:outra\s+)?(?:necessidade|coisa|duvida)\b[^?!]{0,70}\b(?:futur[oa]|chamar|contar\s+conosco|disposicao)|(?:se|caso|quando)\s+(?:precisar(?:em)?|tiver(?:em)?|surgir|chegar\s+o\s+momento|a\s+demanda\s+aumentar|o\s+projeto\s+for\s+retomado|decidir(?:em)?\s+retomar|estiver\s+pronto\s+para\s+reavaliar)\b[^?!]{0,90}\b(?:pode\s+contar\s+conosco|conte\s+conosco|e\s+so\s+(?:me\s+|nos\s+)?chamar|basta\s+nos\s+contatar|estaremos\s+a\s+disposicao|ficamos\s+a\s+disposicao|chamar\s+por\s+aqui)|conte\s+conosco\s+quando\s+precisar|um\s+abraco[!.\s]*$|tenha\s+um[a]?\s+(?:otim[oa]|bom|boa)\s+(?:dia|tarde|noite|semana|final\s+de\s+semana|final\s+de\s+ano)|um\s+otimo\s+(?:dia|final\s+de\s+ano|fim\s+de\s+semana)(?:\s+para\s+voce\s+tambem)?[!.\s]*$|ate\s+la[!.\s]*$|^(?:disponha|imagina|de\s+nada)(?:,\s*[a-z]+)?[!.\s]*$|ja\s+(?:solicitei|registrei)\s+a\s+remocao\s+do\s+seu\s+numero|nao\s+receba\s+mais\s+nossas\s+(?:comunicacoes|mensagens)|nao\s+te\s+incomode\s+mais|posso\s+(?:te\s+)?ajudar\s+com\s+mais\s+alguma\s+(?:informacao|coisa)|ha\s+mais\s+alguma\s+(?:duvida|necessidade)|precisa\s+de\s+mais\s+alguma\s+(?:informacao|coisa))/i;

const BOT_ACTIVE_HANDOFF_CLAIM_PATTERN =
  /\b(?:ja\s+(?:estou\s+|vou\s+)?(?:direcionando|encaminhando|transferindo|deixar\s+tudo\s+(?:encaminhado|registrado|anotado|pronto))|vou\s+deixar\s+tudo\s+(?:registrado|anotado|encaminhado|pronto)\s+para\s+(?:o\s+|a\s+)?(?:nosso|nossa)\s+(?:especialista|consultor|time|equipe)|estou\s+(?:te\s+)?(?:direcionando|encaminhando|transferindo)|nossa\s+equipe\s+(?:dara\s+continuidade|entrara\s+em\s+contato|vai\s+entrar\s+em\s+contato|ja\s+foi\s+acionada|te\s+procura|vai\s+te\s+procurar)|nosso\s+(?:especialista|consultor|time)\s+(?:dara\s+continuidade|entrara\s+em\s+contato|vai\s+entrar\s+em\s+contato|te\s+procura|vai\s+te\s+procurar)|(?:ele|ela)\s+(?:te\s+procura|vai\s+te\s+procurar|entra\s+em\s+contato|retorna\s+(?:o\s+contato\s+)?(?:para\s+voce|pra\s+voce))\s+(?:na\s+segunda|amanha|no\s+proximo\s+dia|a\s+partir\s+das))\b/i;

/**
 * Detecta se as mensagens do bot prometem retorno/acionamento ativo de especialista ou equipe
 * (incluindo promessas de retorno após reagendamento, como "Já vou deixar tudo registrado para
 * nosso especialista. Ele te procura na segunda-feira, a partir das 8h" — W10.3 caso Caio).
 */
export function claimsBotSpecialistCallback(messages: readonly string[]): boolean {
  return messages.some((m) => BOT_ACTIVE_HANDOFF_CLAIM_PATTERN.test(normalizeSilenceText(m)));
}

function normalizeSilenceText(value: unknown): string {
  return String(value || "")
    .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Detecta quando a própria última resposta do Fagner já encerrou o assunto
 * cordialmente ("Ficamos à disposição... Um abraço.", "Qualquer necessidade futura, pode contar conosco.",
 * "Tenha um ótimo dia!", "Disponha!") ou fez apenas uma pergunta protocolar de cortesia após orientação
 * informativa ("Posso ajudar com mais alguma informação?"), sem nenhuma pergunta pendente de qualificação
 * e SEM promessa de encaminhamento/transferência ativa para a equipe.
 */
export function isBotClosingOrInformativeMessage(text: string): boolean {
  const norm = normalizeSilenceText(text);
  if (!norm) return false;
  if (BOT_PENDING_TRIAGE_QUESTION_PATTERN.test(norm)) return false;
  if (BOT_ACTIVE_HANDOFF_CLAIM_PATTERN.test(norm)) return false;
  return BOT_CLOSING_OR_COURTESY_WRAPUP_PATTERN.test(norm);
}

/**
 * Detecta se o cliente pediu explicitamente para continuar em outro momento/dia útil
 * (ex.: "na segunda-feira a gente conversa", "vou pegar o CNPJ amanhã").
 */
export function findLatestClientRescheduleMs(
  cycleMsgs: ReadonlyArray<{ senderType: string; sentAt: Date | string; content?: string | null }>,
): number | null {
  for (let i = cycleMsgs.length - 1; i >= 0; i--) {
    const msg = cycleMsgs[i];
    if (msg.senderType !== "client") continue;
    const rawContent = String(msg.content || "").trim();
    if (!rawContent) continue;
    const normalizedContent = rawContent
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    if (CLIENT_RESCHEDULE_PATTERN.test(normalizedContent)) {
      const ms = msg.sentAt instanceof Date ? msg.sentAt.getTime() : Date.parse(String(msg.sentAt));
      return Number.isFinite(ms) ? ms : null;
    }
    // Se houve outra mensagem substantiva posterior sem reagendamento, para de olhar atrás
    if (rawContent.length >= 25) break;
  }
  return null;
}

export function evaluateIndustrialSilence(
  input: IndustrialSilenceEvalInput,
): IndustrialSilenceEvalDecision {
  const cfg = parseIndustrialSilenceConfig(input.config as Record<string, unknown>);
  if (!cfg.enabled) {
    return { action: "none", reason: "silence_policy_disabled", rescuePartialLead: false };
  }

  const conv = input.conversation;
  if (
    !conv ||
    conv.queueState === "finalizados" ||
    conv.queueState === "meus" ||
    conv.queueState === "fila" ||
    Boolean(conv.operatorId)
  ) {
    return { action: "cancel_by_human", reason: "operator_or_queue_changed", rescuePartialLead: false };
  }

  const flow = input.flow;
  if (flow.outcome !== "in_progress" || flow.completedAt) {
    return { action: "none", reason: "flow_not_in_progress", rescuePartialLead: false };
  }

  const metadata = flow.metadata || {};
  if (
    Boolean(metadata.handoffRequest) ||
    Boolean(metadata.handoffReceipt) ||
    metadata.handoffStatus === "awaiting_approval" ||
    Boolean(metadata.pendingApproval)
  ) {
    return { action: "none", reason: "handoff_committed_or_pending", rescuePartialLead: false };
  }

  const normalizedStep = normalizeSilenceText(flow.currentStep);
  const subflowCode = String(metadata.subflow || "").trim().toUpperCase();
  if (
    metadata.handoffStatus === "resolved" ||
    NON_COMMERCIAL_SILENCE_EXEMPT_SUBFLOWS.has(subflowCode) ||
    NON_COMMERCIAL_SILENCE_EXEMPT_STEPS.has(normalizedStep)
  ) {
    return { action: "none", reason: "informative_or_resolved_flow", rescuePartialLead: false };
  }

  const cycleMsgs = selectRecentCycleMessages(input.recentMessages, flow.startedAt || null, 40);
  if (cycleMsgs.length === 0) {
    return { action: "none", reason: "no_cycle_messages", rescuePartialLead: false };
  }

  if (cycleMsgs.some((m) => isExternalHumanAgentMessage(m))) {
    return { action: "cancel_by_human", reason: "agent_message_present", rescuePartialLead: false };
  }

  const lastMsg = cycleMsgs[cycleMsgs.length - 1];
  const cycleIso = flow.startedAt ? flow.startedAt.toISOString() : "cycle-0";
  const rawStage = Number(flow.followUpStage ?? metadata.followUpStage ?? 0);
  const stage = Number.isFinite(rawStage) && rawStage >= 0 ? Math.trunc(rawStage) : 0;

  if (lastMsg.senderType === "client") {
    if (stage > 0) {
      return { action: "reset_followup", reason: "client_replied", rescuePartialLead: false };
    }
    return { action: "none", reason: "waiting_for_bot", rescuePartialLead: false };
  }

  if (lastMsg.senderType !== "bot") {
    return { action: "none", reason: "last_message_not_bot", rescuePartialLead: false };
  }

  const lastMsgMs =
    lastMsg.sentAt instanceof Date ? lastMsg.sentAt.getTime() : Date.parse(String(lastMsg.sentAt));
  const silenceMinutes = Math.max(0, (input.now.getTime() - lastMsgMs) / 60_000);

  const isSite = isSiteConversationId(flow.conversationId);
  const hasPartial = hasPartialCollectedData(flow.collectedData);
  const alreadyRescued = Boolean(metadata.partialLeadRescuedAt);
  const rescuePartialLead =
    isSite && hasPartial && !alreadyRescued && silenceMinutes >= cfg.sitePartialRescueMinutes;

  // Hard Guard: nunca disparar follow-up em texto livre se o cliente NUNCA respondeu no ciclo
  // (ex.: disparo frio de template outbound sem engajamento do lead).
  let latestClientMs: number | null = null;
  for (let i = cycleMsgs.length - 1; i >= 0; i--) {
    if (cycleMsgs[i].senderType === "client") {
      const ms =
        cycleMsgs[i].sentAt instanceof Date
          ? (cycleMsgs[i].sentAt as Date).getTime()
          : Date.parse(String(cycleMsgs[i].sentAt));
      if (Number.isFinite(ms)) {
        latestClientMs = ms;
        break;
      }
    }
  }

  // Hard Guard: se o juiz de IA já determinou que este ciclo não deve receber follow-up
  // (recusa educada, dúvida já resolvida, assunto encerrado), preserva motivo explícito
  // `followup_suppressed_by_ai` antes do detector lexical de despedida do bot.
  const suppressedCycle =
    typeof metadata.followUpSuppressedCycle === "string" ? metadata.followUpSuppressedCycle : null;
  const suppressedAtMs = parseIsoTimestamp(metadata.followUpSuppressedAt);
  if (
    latestClientMs !== null &&
    suppressedCycle === cycleIso &&
    (suppressedAtMs === null || latestClientMs <= suppressedAtMs)
  ) {
    return { action: "none", reason: "followup_suppressed_by_ai", rescuePartialLead };
  }

  // Coleta todo o último bloco de balões do bot; se ele já se despediu cordialmente
  // ("Ficamos à disposição... Um abraço.") ou encerrou sem pergunta de triagem,
  // nunca cobra o cliente novamente via follow-up de silêncio.
  const trailingBotContents: string[] = [];
  for (let i = cycleMsgs.length - 1; i >= 0; i--) {
    if (cycleMsgs[i].senderType !== "bot") break;
    const content = String(cycleMsgs[i].content || "").trim();
    if (content) trailingBotContents.unshift(content);
  }
  if (trailingBotContents.length > 0 && isBotClosingOrInformativeMessage(trailingBotContents.join(" "))) {
    return { action: "none", reason: "bot_already_closed_conversation", rescuePartialLead: false };
  }

  if (latestClientMs === null) {
    return { action: "none", reason: "no_client_reply_in_cycle", rescuePartialLead };
  }

  // Hard Guard: se o juiz de IA adiou o follow-up para respeitar um prazo citado pelo cliente
  // (ex.: "estou dirigindo", "vejo à tarde"), aguarda até o horário combinado.
  const deferredCycle =
    typeof metadata.followUpDeferredCycle === "string" ? metadata.followUpDeferredCycle : null;
  const deferredUntilMs = parseIsoTimestamp(metadata.followUpDeferredUntil);
  const deferredAtMs = parseIsoTimestamp(metadata.followUpDeferredAt);
  if (
    deferredCycle === cycleIso &&
    deferredUntilMs !== null &&
    deferredUntilMs > input.now.getTime() &&
    (deferredAtMs === null || latestClientMs <= deferredAtMs)
  ) {
    return { action: "none", reason: "followup_deferred_by_ai", rescuePartialLead };
  }

  const tz = input.scheduleTimezone || DEFAULT_INDUSTRIAL_SCHEDULE.timezone;
  const zonedNow = getZonedDateParts(input.now, tz);
  const rescheduleMs = findLatestClientRescheduleMs(cycleMsgs);
  if (rescheduleMs !== null) {
    const hoursSinceReschedule = (input.now.getTime() - rescheduleMs) / 3_600_000;
    // Se o cliente pediu explicitamente para retomar depois/amanhã/segunda:
    // - Não marca Sem Resposta nas primeiras 24h;
    // - Não dispara FU1 antes das 11h BRT (nem antes de 4h desde o pedido);
    // - Não dispara FU2 nas primeiras 24h.
    if (hoursSinceReschedule < 24) {
      if (stage >= 1 || zonedNow.hour < 11 || hoursSinceReschedule < 4) {
        return {
          action: "none",
          reason: "client_rescheduled_grace_period",
          rescuePartialLead,
        };
      }
    }
  }

  // Hard Guard Site (conv-lc-* / site-*): sessão de navegador não fica aberta indefinidamente.
  // Se o visitante abandonou parcialmente com interesse real FORA do expediente (ex.: 18h48, caso Luis Alves),
  // segura o fechamento noturno até a próxima abertura do expediente (até 24h) para disparar o resgate
  // automático Site → WhatsApp em horário comercial, evitando encerrar lead pago em `Sem Resposta` às 20h.
  const sitePartialWaitingBusinessHoursRescue =
    isSite &&
    hasPartial &&
    !alreadyRescued &&
    cfg.pauseOutsideSchedule &&
    !input.withinSchedule &&
    silenceMinutes < 24 * 60;

  if (sitePartialWaitingBusinessHoursRescue) {
    return {
      action: "none",
      reason: "site_partial_waiting_business_hours_rescue",
      rescuePartialLead: false,
    };
  }

  // Após `siteNoResponseMinutes` (padrão 180 min = 3h) de silêncio sem retorno do visitante,
  // encerra automaticamente como Sem Resposta (ou resgata para WhatsApp se tiver interesse parcial).
  if (isSite && silenceMinutes >= cfg.siteNoResponseMinutes) {
    return {
      action: "mark_no_response",
      nextStage: 3,
      reason: "site_session_no_response_timeout",
      rescuePartialLead: Boolean(rescuePartialLead || (hasPartial && !alreadyRescued)),
    };
  }

  const isEndOfDay = zonedNow.hour >= cfg.endOfDayHour;
  const canCloseWithoutFollowUp = !cfg.pauseOutsideSchedule || input.withinSchedule;
  if (
    isEndOfDay &&
    (stage >= 1 ||
      (canCloseWithoutFollowUp && silenceMinutes >= cfg.followUp1Minutes) ||
      (isSite && silenceMinutes >= cfg.followUp1Minutes))
  ) {
    return {
      action: "mark_no_response",
      nextStage: 3,
      reason: "end_of_day_no_response",
      rescuePartialLead: Boolean(rescuePartialLead || (isSite && hasPartial && !alreadyRescued)),
    };
  }

  if (stage >= 2) {
    if (silenceMinutes >= cfg.noResponseAfterFollowUp2Minutes) {
      return {
        action: "mark_no_response",
        nextStage: 3,
        reason: "no_response_timeout_after_followup_2",
        rescuePartialLead: Boolean(rescuePartialLead || (isSite && hasPartial && !alreadyRescued)),
      };
    }
    return { action: "none", reason: "waiting_no_response_window", rescuePartialLead };
  }

  if (cfg.pauseOutsideSchedule && !input.withinSchedule) {
    return { action: "none", reason: "outside_business_schedule", rescuePartialLead };
  }

  // Hard Guard: WhatsApp Meta só aceita texto livre dentro da janela de 24h da última msg do cliente.
  if (!isSite) {
    const minutesSinceLastClient = Math.max(0, (input.now.getTime() - latestClientMs) / 60_000);
    if (minutesSinceLastClient >= cfg.metaWindowMinutes) {
      return { action: "none", reason: "whatsapp_24h_window_expired", rescuePartialLead };
    }
  }

  // Hard Guard: abertura suave pós-madrugada — evita disparar em massa às 08:00:00 cravado
  // para atendimentos que pararam fora do expediente anterior (libera a partir de startHour + 30min).
  const scheduleStartHour =
    typeof input.scheduleStartHour === "number" && Number.isFinite(input.scheduleStartHour)
      ? Math.trunc(input.scheduleStartHour)
      : DEFAULT_INDUSTRIAL_SCHEDULE.startHour;
  const scheduleStartMinute =
    typeof input.scheduleStartMinute === "number" && Number.isFinite(input.scheduleStartMinute)
      ? Math.max(0, Math.min(59, Math.trunc(input.scheduleStartMinute)))
      : DEFAULT_INDUSTRIAL_SCHEDULE.startMinute;
  const scheduleStartTotalMinutes = scheduleStartHour * 60 + scheduleStartMinute;
  if (cfg.pauseOutsideSchedule && input.withinSchedule && cfg.morningSoftStartMinutes > 0) {
    const zonedLastMsg = getZonedDateParts(new Date(lastMsgMs), tz);
    const lastMsgMinutesOfDay = zonedLastMsg.hour * 60 + zonedLastMsg.minute;
    const sentBeforeTodayOpen =
      zonedLastMsg.dateIso < zonedNow.dateIso || lastMsgMinutesOfDay < scheduleStartTotalMinutes;
    const nowMinutesOfDay = zonedNow.hour * 60 + zonedNow.minute;
    const softStartMinutesOfDay = scheduleStartTotalMinutes + cfg.morningSoftStartMinutes;
    if (sentBeforeTodayOpen && nowMinutesOfDay < softStartMinutesOfDay) {
      return { action: "none", reason: "morning_soft_start_window", rescuePartialLead };
    }
  }

  const lastFollowUpCycle =
    typeof metadata.lastFollowUpCycle === "string" ? metadata.lastFollowUpCycle : null;
  const lastFollowUpStage = Number(metadata.lastFollowUpStage || 0);

  // Hard Guard: canal Site (conv-lc-* / site-*) — nunca cobrar horas depois (ex.: madrugada -> 08h).
  // Permite apenas 1 toque curto enquanto o visitante ainda pode estar na aba (5–15 min).
  if (isSite) {
    if (stage >= 1) {
      return { action: "none", reason: "site_followup_stage_limit", rescuePartialLead };
    }
    if (lastFollowUpCycle === cycleIso && lastFollowUpStage >= 1) {
      return { action: "none", reason: "followup_1_already_sent_in_cycle", rescuePartialLead };
    }
    if (silenceMinutes > cfg.siteFollowUpMaxSilenceMinutes) {
      return { action: "none", reason: "site_session_expired_for_followup", rescuePartialLead };
    }
    if (silenceMinutes >= cfg.siteFollowUpMinutes) {
      return {
        action: "send_followup",
        nextStage: 1,
        reason: "site_followup_1_due",
        rescuePartialLead,
      };
    }
    return { action: "none", reason: "waiting_site_followup_1_window", rescuePartialLead };
  }

  if (stage === 0) {
    if (lastFollowUpCycle === cycleIso && lastFollowUpStage >= 1) {
      return { action: "none", reason: "followup_1_already_sent_in_cycle", rescuePartialLead };
    }
    if (silenceMinutes >= cfg.followUp1Minutes) {
      return {
        action: "send_followup",
        nextStage: 1,
        reason: "followup_1_due",
        rescuePartialLead,
      };
    }
    return { action: "none", reason: "waiting_followup_1_window", rescuePartialLead };
  }

  if (lastFollowUpCycle === cycleIso && lastFollowUpStage >= 2) {
    return { action: "none", reason: "followup_2_already_sent_in_cycle", rescuePartialLead };
  }

  if (silenceMinutes >= cfg.followUp2Minutes) {
    return {
      action: "send_followup",
      nextStage: 2,
      reason: "followup_2_due",
      rescuePartialLead,
    };
  }

  return { action: "none", reason: "waiting_followup_2_window", rescuePartialLead };
}

const STABLE_CLIENT_IDENTITY_KEYS = new Set([
  "NOME COMPLETO",
  "EMPRESA",
  "CNPJ OU CPF",
  "CNPJ",
  "EMAIL",
  "TELEFONE",
  "_RECEITA_FEDERAL",
  "_KNOWN_COMPANY_CONFIRMED",
]);

const ABANDONED_DEMAND_STALE_MS = 12 * 60 * 60 * 1000;

const NEW_DEMAND_EQUIPMENT_PATTERN =
  /\b(?:orcamento|cotacao|preciso\s+de|quero\s+(?:comprar|cotar|orcamento)|datador\w*|hot\s*stamp\w*|seladora\w*|envasadora\w*|dosadora\w*|empacotadora\w*|rotuladora\w*|tunel|esteira|rosqueadeira|arqueadora|fechadora|peca\w*|manutencao|assistencia\s+tecnica|defeito|quebrou)\b/i;

function extractCollectedTextValue(data: Record<string, unknown>, key: string): string {
  const entry = data[key];
  if (typeof entry === "string") return entry.trim();
  if (entry && typeof entry === "object" && "value" in entry) {
    return String((entry as { value?: unknown }).value || "").trim();
  }
  return "";
}

function shouldResetAbandonedDemandOnReactivation(input: {
  outcome?: string | null;
  completedAt?: Date | string | null;
  noResponseAt?: unknown;
  now?: Date;
  collectedData?: Record<string, unknown> | null;
  clientMessage?: string | null;
}): boolean {
  if (input.outcome !== "abandoned") return false;
  if (!input.collectedData || typeof input.collectedData !== "object") return false;
  const oldInterest =
    extractCollectedTextValue(input.collectedData, "MÁQUINA / PEÇA / INTERESSE") ||
    extractCollectedTextValue(input.collectedData, "MÁQUINA DE INTERESSE");
  const oldVolume = extractCollectedTextValue(input.collectedData, "VOLUME / PRODUÇÃO");
  const oldSector = extractCollectedTextValue(input.collectedData, "SETOR / FUNIL DE DESTINO");
  if (!oldInterest && !oldVolume && !oldSector) return false;

  const nowMs = (input.now || new Date()).getTime();
  const closedRaw = input.completedAt || input.noResponseAt;
  const closedMs =
    closedRaw instanceof Date
      ? closedRaw.getTime()
      : typeof closedRaw === "string" && closedRaw.trim()
        ? new Date(closedRaw).getTime()
        : NaN;
  const isStaleAbandoned = Number.isFinite(closedMs) && nowMs - closedMs >= ABANDONED_DEMAND_STALE_MS;

  const normMsg = normalizeSilenceText(input.clientMessage || "");
  if (isStaleAbandoned) {
    // Se o ciclo abandonado tem >= 12h e o cliente volta com saudação/nova demanda de equipamento
    // (ex.: Pedro Salvador / BRF S.A. voltando dias depois pedindo 2 datadores hot stamping em vez da seladora antiga),
    // limpa os campos voláteis de demanda mantendo apenas a identidade cadastral do cliente.
    return NEW_DEMAND_EQUIPMENT_PATTERN.test(normMsg) || normMsg.length >= 25;
  }

  // Mesmo abaixo de 12h, se o cliente trouxer explicitamente outro equipamento distinto do ciclo abandonado, limpa.
  if (oldInterest && NEW_DEMAND_EQUIPMENT_PATTERN.test(normMsg)) {
    const oldNorm = normalizeSilenceText(oldInterest);
    const equipmentFamilies = [
      "datador",
      "seladora",
      "envasadora",
      "dosadora",
      "empacotadora",
      "rotuladora",
      "tunel",
      "esteira",
      "rosqueadeira",
      "arqueadora",
      "fechadora",
    ];
    const msgFamilies = equipmentFamilies.filter((fam) => normMsg.includes(fam));
    const oldFamilies = equipmentFamilies.filter((fam) => oldNorm.includes(fam));
    if (
      msgFamilies.length > 0 &&
      oldFamilies.length > 0 &&
      msgFamilies.every((fam) => !oldFamilies.includes(fam))
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Quando o cliente volta a responder após follow-up ou após o ciclo ter ido para Sem Resposta
 * (`abandoned`), restaura o estágio anterior à inatividade e zera os contadores de cobrança.
 * Quando um ciclo `abandoned` antigo (>= 12h) ou com equipamento distinto é retomado, preserva
 * a identidade cadastral do cliente e limpa os campos voláteis de demanda antiga (ex.: BRF S.A.).
 */
export function buildIndustrialReactivationPatch(input: {
  outcome?: string | null;
  followUpStage?: number | null;
  metadata?: Record<string, unknown> | null;
  collectedData?: Record<string, unknown> | null;
  completedAt?: Date | string | null;
  clientMessage?: string | null;
  now?: Date;
}): {
  shouldReactivate: boolean;
  demandReset: boolean;
  outcome: "in_progress";
  followUpStage: 0;
  collectedData?: Record<string, unknown>;
  metadata: Record<string, unknown>;
} {
  const currentMeta = input.metadata || {};
  const now = input.now || new Date();
  const demandReset = shouldResetAbandonedDemandOnReactivation({
    outcome: input.outcome,
    completedAt: input.completedAt,
    noResponseAt: currentMeta.noResponseAt,
    now,
    collectedData: input.collectedData,
    clientMessage: input.clientMessage,
  });
  const restoredFunnelStage = demandReset ? "triagem" : resolvePreSilenceStage(currentMeta);
  const shouldReactivate =
    input.outcome === "abandoned" ||
    Number(input.followUpStage || 0) > 0 ||
    Number(currentMeta.followUpStage || 0) > 0 ||
    currentMeta.funnelStage === "sem_resposta" ||
    Boolean(currentMeta.followUpSuppressedCycle) ||
    Boolean(currentMeta.followUpDeferredUntil);

  let nextCollectedData: Record<string, unknown> | undefined;
  const nextPreviousTriages = Array.isArray(currentMeta.previousTriages)
    ? [...currentMeta.previousTriages]
    : [];

  if (demandReset && input.collectedData && typeof input.collectedData === "object") {
    nextPreviousTriages.push({
      completedAt:
        input.completedAt instanceof Date
          ? input.completedAt.toISOString()
          : input.completedAt || currentMeta.noResponseAt || now.toISOString(),
      outcome: "abandoned",
      currentStep: "Sem Resposta",
      targetFunnel: currentMeta.targetFunnel || null,
      reopenedAt: now.toISOString(),
      reopenReason: "client_new_demand_after_abandoned",
    });
    const preserved: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input.collectedData)) {
      if (STABLE_CLIENT_IDENTITY_KEYS.has(key)) {
        preserved[key] = val;
      }
    }
    nextCollectedData = preserved;
  }

  return {
    shouldReactivate,
    demandReset,
    outcome: "in_progress",
    followUpStage: 0,
    ...(nextCollectedData ? { collectedData: nextCollectedData } : {}),
    metadata: {
      ...currentMeta,
      ...(demandReset
        ? {
            previousTriages: nextPreviousTriages.slice(-10),
            targetFunnel: null,
            subflow: null,
            needsReview: false,
            routeReason: null,
            missingFields: [],
            handoffStatus: "collecting",
            readyForHandoff: false,
            machineDecision: null,
            reopenedFromAbandonedAt: now.toISOString(),
          }
        : {}),
      funnelStage: restoredFunnelStage,
      followUpStage: 0,
      noResponseAt: null,
      noResponseReason: null,
      followUpSuppressedCycle: null,
      followUpSuppressedAt: null,
      followUpDeferredCycle: null,
      followUpDeferredAt: null,
      followUpDeferredUntil: null,
      followUpAiDecision: null,
      followUpAiReason: null,
      turnRecoveryMessageId: null,
      turnRecoveryAttempts: 0,
      turnRecoveryNextAttemptAt: null,
    },
  };
}

/**
 * Seleciona as últimas `limit` mensagens pertencentes ao ciclo atual (`sentAt >= startedAt`)
 * e devolve-as em ordem cronológica ascendente (B17 / H20).
 */
export function selectRecentCycleMessages<
  T extends { id: string; sentAt: Date | string; content?: string | null },
>(items: readonly T[], startedAt?: Date | null, limit = 80): T[] {
  const maxItems = Math.max(1, Math.trunc(limit));
  const minMs = startedAt ? startedAt.getTime() : null;
  const filtered = items.filter((item) => {
    const content = typeof item.content === "string" ? item.content.trim() : "";
    if (content.toLowerCase() === "!reset") return false;
    const ms = item.sentAt instanceof Date ? item.sentAt.getTime() : Date.parse(String(item.sentAt));
    if (!Number.isFinite(ms)) return false;
    return minMs === null || ms >= minMs;
  });

  filtered.sort((a, b) => {
    const msA = a.sentAt instanceof Date ? a.sentAt.getTime() : Date.parse(String(a.sentAt));
    const msB = b.sentAt instanceof Date ? b.sentAt.getTime() : Date.parse(String(b.sentAt));
    if (msA !== msB) return msA - msB;
    return String(a.id).localeCompare(String(b.id));
  });

  return filtered.length > maxItems ? filtered.slice(filtered.length - maxItems) : filtered;
}

export interface IndustrialTurnRecoveryEvalInput {
  now: Date;
  isDebouncerBusy: boolean;
  conversation: {
    id: string;
    queueState: string;
    operatorId?: string | null;
  } | null;
  flow: {
    id: string;
    startedAt?: Date | null;
    outcome?: string | null;
    completedAt?: Date | null;
    metadata?: Record<string, unknown> | null;
  } | null;
  recentMessages: ReadonlyArray<{
    id: string;
    senderType: string;
    senderName?: string | null;
    sentAt: Date | string;
    content?: string | null;
  }>;
  minAgeMs?: number;
  maxAgeMs?: number;
  maxAttemptsPerMessage?: number;
}

export interface IndustrialTurnRecoveryEvalDecision {
  shouldRecover: boolean;
  reason: string;
  lastClientMessageId: string | null;
  nextAttemptNumber: number;
  nextAttemptAtIso: string | null;
}

/**
 * Avalia se um turno de entrada (Meta, Baileys ou Site) ficou sem resposta do bot após
 * reinício, timeout ou 429, aplicando janela mínima (para não disputar com o debounce de 15s),
 * backoff exponencial e limite de tentativas por mensagem (B16 / C04 / H19).
 */
export function evaluateIndustrialTurnRecovery(
  input: IndustrialTurnRecoveryEvalInput,
): IndustrialTurnRecoveryEvalDecision {
  const conv = input.conversation;
  if (!conv || Boolean(conv.operatorId) || conv.queueState !== "automacao") {
    return {
      shouldRecover: false,
      reason: "handled_by_operator_or_not_automacao",
      lastClientMessageId: null,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  if (input.isDebouncerBusy) {
    return {
      shouldRecover: false,
      reason: "debouncer_busy",
      lastClientMessageId: null,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  const flow = input.flow;
  if (
    flow &&
    (flow.completedAt ||
      flow.outcome === "completed" ||
      flow.outcome === "transferred" ||
      flow.outcome === "stopped")
  ) {
    return {
      shouldRecover: false,
      reason: "flow_already_finished",
      lastClientMessageId: null,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  const metadata = flow?.metadata || {};
  if (
    Boolean(metadata.handoffRequest) ||
    Boolean(metadata.handoffReceipt) ||
    metadata.handoffStatus === "awaiting_approval" ||
    Boolean(metadata.pendingApproval)
  ) {
    return {
      shouldRecover: false,
      reason: "handoff_committed_or_pending",
      lastClientMessageId: null,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  const ordered = selectRecentCycleMessages(input.recentMessages, flow?.startedAt || null, 80);
  if (ordered.length === 0) {
    return {
      shouldRecover: false,
      reason: "no_cycle_messages",
      lastClientMessageId: null,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  if (ordered.some((m) => isExternalHumanAgentMessage(m))) {
    return {
      shouldRecover: false,
      reason: "agent_message_present",
      lastClientMessageId: null,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  const latest = ordered[ordered.length - 1];
  if (latest.senderType !== "client") {
    return {
      shouldRecover: false,
      reason: "last_message_not_client",
      lastClientMessageId: null,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  // Auto-respostas/URAs externas silenciadas pelo SdrEngine NUNCA devem ser reprocessadas
  // nem escaladas para awaiting_approval após 3 tentativas (casos Akiva/David, Pieforte, Liga Dental, Pablo, marcos).
  if (
    (typeof metadata.lastIgnoredUraMessageId === "string" &&
      metadata.lastIgnoredUraMessageId === latest.id) ||
    isAutomatedBotOrUraMessage({ text: latest.content || "" })
  ) {
    return {
      shouldRecover: false,
      reason: "automated_ura_ignored",
      lastClientMessageId: latest.id,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  const latestMs =
    latest.sentAt instanceof Date ? latest.sentAt.getTime() : Date.parse(String(latest.sentAt));
  const minAgeMs = input.minAgeMs ?? 45_000;
  const maxAgeMs = input.maxAgeMs ?? 24 * 60 * 60_000;
  const ageMs = input.now.getTime() - latestMs;

  if (ageMs < minAgeMs) {
    return {
      shouldRecover: false,
      reason: "within_debounce_grace_period",
      lastClientMessageId: latest.id,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  if (ageMs > maxAgeMs) {
    return {
      shouldRecover: false,
      reason: "outside_recovery_window",
      lastClientMessageId: latest.id,
      nextAttemptNumber: 0,
      nextAttemptAtIso: null,
    };
  }

  const maxAttempts = input.maxAttemptsPerMessage ?? 3;
  const recordedTargetId =
    typeof metadata.turnRecoveryMessageId === "string" ? metadata.turnRecoveryMessageId : null;
  const recordedAttempts =
    recordedTargetId === latest.id ? Number(metadata.turnRecoveryAttempts || 0) : 0;
  const attempts =
    Number.isFinite(recordedAttempts) && recordedAttempts >= 0 ? Math.trunc(recordedAttempts) : 0;

  if (attempts >= maxAttempts) {
    return {
      shouldRecover: false,
      reason: "max_attempts_reached",
      lastClientMessageId: latest.id,
      nextAttemptNumber: attempts,
      nextAttemptAtIso: null,
    };
  }

  if (recordedTargetId === latest.id) {
    const nextAttemptMs = parseIsoTimestamp(metadata.turnRecoveryNextAttemptAt);
    if (nextAttemptMs !== null && nextAttemptMs > input.now.getTime()) {
      return {
        shouldRecover: false,
        reason: "backoff_pending",
        lastClientMessageId: latest.id,
        nextAttemptNumber: attempts,
        nextAttemptAtIso: metadata.turnRecoveryNextAttemptAt as string,
      };
    }
  }

  const nextAttemptNumber = attempts + 1;
  const backoffMs = Math.min(15 * 60_000, 60_000 * 2 ** Math.min(attempts, 4));
  const nextAttemptAtIso = new Date(input.now.getTime() + backoffMs).toISOString();

  return {
    shouldRecover: true,
    reason: "client_turn_unanswered",
    lastClientMessageId: latest.id,
    nextAttemptNumber,
    nextAttemptAtIso,
  };
}

/**
 * Decide se uma conversa cujo recovery atingiu o teto de tentativas (`max_attempts_reached`)
 * deve ser escalada automaticamente para `5A_CLIENTE` (`Análise e revisão humana`) sem
 * duplicar escalação para a mesma mensagem ou quando já aguarda aprovação SDR.
 */
export function shouldEscalateExhaustedIndustrialTurnRecovery(
  decision: IndustrialTurnRecoveryEvalDecision,
  metadata?: Record<string, unknown> | null,
): boolean {
  if (decision.reason !== "max_attempts_reached" || !decision.lastClientMessageId) {
    return false;
  }
  const meta = (metadata || {}) as Record<string, unknown>;
  if (
    meta.handoffStatus === "awaiting_approval" ||
    Boolean(meta.pendingApproval) ||
    Boolean(meta.handoffRequest) ||
    Boolean(meta.handoffReceipt)
  ) {
    return false;
  }
  if (meta.turnRecoveryEscalatedMessageId === decision.lastClientMessageId) {
    return false;
  }
  return true;
}

export const DEFAULT_STUCK_READY_ESCALATION_MS = 15 * 60_000;

/**
 * Detecta fluxos industriais presos no limbo `ready` (`readyForHandoff === true`,
 * `outcome === "in_progress"`, sem `pendingApproval` nem `handoffRequest/handoffReceipt`)
 * após o prazo de tolerância (`minStuckMs`, padrão 15 min). Garante que nenhum cliente
 * com coleta pronta fique invisível na aba `Automação` sem cair na Aprovação SDR.
 */
export function shouldEscalateStuckReadyFlow(params: {
  now: Date;
  conversation: {
    queueState: string;
    operatorId: string | null;
  } | null;
  flow: {
    outcome: string | null;
    completedAt?: Date | string | null;
    startedAt?: Date | string | null;
    lastInteractionAt?: Date | string | null;
    metadata?: Record<string, unknown> | null;
  } | null;
  minStuckMs?: number;
}): boolean {
  const { now, conversation, flow } = params;
  if (!conversation || Boolean(conversation.operatorId) || conversation.queueState !== "automacao") {
    return false;
  }
  if (!flow || flow.outcome !== "in_progress" || Boolean(flow.completedAt)) {
    return false;
  }
  const meta = (flow.metadata || {}) as Record<string, unknown>;
  if (meta.readyForHandoff !== true) {
    return false;
  }
  if (
    meta.handoffStatus === "awaiting_approval" ||
    meta.handoffStatus === "resolved" ||
    meta.informativeAutoClosed === true ||
    Boolean(meta.pendingApproval) ||
    Boolean(meta.handoffRequest) ||
    Boolean(meta.handoffReceipt)
  ) {
    return false;
  }
  const refTs = flow.lastInteractionAt || flow.startedAt;
  const refMs =
    refTs instanceof Date
      ? refTs.getTime()
      : typeof refTs === "string"
        ? Date.parse(refTs)
        : NaN;
  if (!Number.isFinite(refMs)) return false;
  const minStuckMs = params.minStuckMs ?? DEFAULT_STUCK_READY_ESCALATION_MS;
  return now.getTime() - refMs >= minStuckMs;
}

/**
 * Hard guard pré-IA para a janela de atendimento de 24h da Meta Cloud API.
 * Bloqueia apenas canais WhatsApp Meta em tenants industriais (`triagePolicy === "industrial"`),
 * preservando `valem`/Valentina, Site (`conv-lc-*`) e Baileys.
 */
export function evaluateIndustrialMetaWindowGuard(params: {
  isIndustrial: boolean;
  isSiteConversation: boolean;
  activeProvider: "meta" | "baileys" | null;
  metaWindowOpen: boolean;
  metaWindowExpiresAt?: string | null;
}): { blocked: boolean; reason: "meta_24h_window_closed" | null } {
  if (
    params.isIndustrial &&
    !params.isSiteConversation &&
    params.activeProvider === "meta" &&
    !params.metaWindowOpen
  ) {
    return { blocked: true, reason: "meta_24h_window_closed" };
  }
  return { blocked: false, reason: null };
}
