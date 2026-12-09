/**
 * audit-cycle-policy.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Regras puras e determinísticas de calibração factual para o AuditService:
 *
 * 1. Corte estrito de ciclo ativo (`selectActiveAuditCycleMessages`):
 *    - Exclui histórico legado importado (`provider === 'rd_conversas'`), evitando
 *      auditar conversas antigas (ex.: Julho/Agosto) na conta do operador atual.
 *    - Separa ciclos distintos por gap de inatividade (> 14 dias), impedindo que
 *      atendimentos encerrados meses antes contaminem a nota de um ciclo recente.
 *    - Garante participação real de cliente E consultor humano (`senderType === 'agent'`).
 *
 * 2. Cálculo de tempo de resposta em horário comercial BRT (`08h–18h`, Seg–Sex):
 *    - Zera automaticamente esperas fora do expediente (madrugada, noite, fins de semana),
 *      eliminando falsos alertas de "quebra de SLA" quando cliente escreve às 07h18 ou 18h01.
 *    - Considera handoff de bot (`Fagner (SDR)` / `Valentina`) como marco inicial da
 *      responsabilidade do consultor humano.
 *
 * 3. Guarda determinística anti-falso-positivo para Peças Faltantes:
 *    - Rejeita citações afirmativas de estoque ("tenho 5 unidades disponíveis",
 *      "tenho 1 unidade a pronta entrega"), omissões de expedição ("não está incluso na nota"),
 *      itens genéricos sem nome ("Item 20", "Item 003") e máquinas inteiras comerciais.
 *
 * 100% puro e livre de I/O — coberto por testes unitários determinísticos.
 */

import { computeMedianSeconds } from "./gestao-period";

export interface AuditRawMessage {
  senderType: string;
  senderName: string;
  content: string | null;
  mediaInterpretation?: string | null;
  sentAt: Date | string;
  isInternalNote?: boolean | null;
  provider?: string | null;
}

export interface AuditCycleSelectionResult {
  eligible: boolean;
  ineligibleReason: string | null;
  cycleMessages: AuditRawMessage[];
  cycleStartAt: Date | null;
  cycleEndAt: Date | null;
  droppedLegacyCount: number;
  droppedPriorCyclesCount: number;
  humanAgentNamesInCycle: string[];
  primaryHumanAgentName: string | null;
}

const CYCLE_GAP_MS = 14 * 24 * 60 * 60 * 1000; // 14 dias de inatividade abre novo ciclo
const MAX_MERGE_BACK_MS = 30 * 24 * 60 * 60 * 1000; // fallback máximo de 30 dias se ciclo final for curto
const MAX_TRANSCRIPT_MESSAGES = 80;

function toDate(d: Date | string): Date {
  return d instanceof Date ? d : new Date(d);
}

export function isLegacyImportedProvider(provider: string | null | undefined): boolean {
  return (provider || "").trim().toLowerCase() === "rd_conversas";
}

/**
 * Seleciona apenas as mensagens do ciclo ativo nativo (sem `rd_conversas` e sem
 * misturar chamados antigos separados por > 14 dias de inatividade).
 */
export function selectActiveAuditCycleMessages(msgs: AuditRawMessage[]): AuditCycleSelectionResult {
  const visibleAll = msgs
    .filter((m) => !m.isInternalNote && m.senderType !== "system")
    .sort((a, b) => toDate(a.sentAt).getTime() - toDate(b.sentAt).getTime());

  const nativeMsgs = visibleAll.filter((m) => !isLegacyImportedProvider(m.provider));
  const droppedLegacyCount = visibleAll.length - nativeMsgs.length;

  if (nativeMsgs.length === 0) {
    return {
      eligible: false,
      ineligibleReason:
        droppedLegacyCount > 0
          ? "Conversa possui apenas histórico legado importado (rd_conversas), sem atendimento nativo no sistema."
          : "Transcrição muito curta para auditoria (menos de 3 mensagens visíveis entre cliente e consultor).",
      cycleMessages: [],
      cycleStartAt: null,
      cycleEndAt: null,
      droppedLegacyCount,
      droppedPriorCyclesCount: 0,
      humanAgentNamesInCycle: [],
      primaryHumanAgentName: null,
    };
  }

  // Agrupa em ciclos cronológicos separados por gaps > 14 dias
  const cycles: AuditRawMessage[][] = [];
  for (const m of nativeMsgs) {
    const curCycle = cycles[cycles.length - 1];
    if (!curCycle) {
      cycles.push([m]);
      continue;
    }
    const prevTime = toDate(curCycle[curCycle.length - 1].sentAt).getTime();
    const curTime = toDate(m.sentAt).getTime();
    if (curTime - prevTime > CYCLE_GAP_MS) {
      cycles.push([m]);
    } else {
      curCycle.push(m);
    }
  }

  // Pega o ciclo mais recente; se ele for apenas um retorno curtinho (< 3 msgs ou sem humano),
  // permite mesclar o ciclo imediatamente anterior SOMENTE se estiver dentro de 30 dias do final.
  let selected = cycles[cycles.length - 1];
  const latestEndMs = toDate(selected[selected.length - 1].sentAt).getTime();

  const hasMinDialogue = (arr: AuditRawMessage[]) => {
    const clientCnt = arr.filter((m) => m.senderType === "client").length;
    const agentCnt = arr.filter((m) => m.senderType === "agent").length;
    return arr.length >= 3 && clientCnt >= 1 && agentCnt >= 1;
  };

  if (!hasMinDialogue(selected) && cycles.length >= 2) {
    const prevCycle = cycles[cycles.length - 2];
    const prevEndMs = toDate(prevCycle[prevCycle.length - 1].sentAt).getTime();
    if (latestEndMs - prevEndMs <= MAX_MERGE_BACK_MS) {
      selected = [...prevCycle, ...selected];
    }
  }

  const trimmed = selected.slice(-MAX_TRANSCRIPT_MESSAGES);
  const droppedPriorCyclesCount = nativeMsgs.length - trimmed.length;

  const clientCount = trimmed.filter((m) => m.senderType === "client").length;
  const agentMsgs = trimmed.filter((m) => m.senderType === "agent");

  if (trimmed.length < 3 || clientCount < 1 || agentMsgs.length < 1) {
    return {
      eligible: false,
      ineligibleReason:
        agentMsgs.length === 0
          ? "Ciclo recente sem interação de consultor humano (apenas bot ou mensagens sem resposta)."
          : "Transcrição muito curta no ciclo ativo (menos de 3 mensagens visíveis entre cliente e consultor).",
      cycleMessages: trimmed,
      cycleStartAt: trimmed[0] ? toDate(trimmed[0].sentAt) : null,
      cycleEndAt: trimmed[trimmed.length - 1] ? toDate(trimmed[trimmed.length - 1].sentAt) : null,
      droppedLegacyCount,
      droppedPriorCyclesCount,
      humanAgentNamesInCycle: [],
      primaryHumanAgentName: null,
    };
  }

  // Identifica o consultor humano que mais respondeu no ciclo ativo
  const agentNameCounts = new Map<string, number>();
  for (const m of agentMsgs) {
    const n = (m.senderName || "").trim();
    if (!n) continue;
    agentNameCounts.set(n, (agentNameCounts.get(n) ?? 0) + 1);
  }
  const rankedAgents = Array.from(agentNameCounts.entries()).sort((a, b) => b[1] - a[1]);

  return {
    eligible: true,
    ineligibleReason: null,
    cycleMessages: trimmed,
    cycleStartAt: toDate(trimmed[0].sentAt),
    cycleEndAt: toDate(trimmed[trimmed.length - 1].sentAt),
    droppedLegacyCount,
    droppedPriorCyclesCount,
    humanAgentNamesInCycle: rankedAgents.map(([name]) => name),
    primaryHumanAgentName: rankedAgents[0]?.[0] ?? null,
  };
}

// ── Cálculo de Segundos em Horário Comercial BRT (UTC-3, Seg–Sex 08h–18h) ────

const BRT_OFFSET_MS = -3 * 60 * 60 * 1000;
const BUSINESS_START_SEC = 8 * 3600; // 08:00 BRT
const BUSINESS_END_SEC = 18 * 3600; // 18:00 BRT
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Calcula quantos segundos úteis (Seg–Sex, 08:00–18:00 em America/Sao_Paulo UTC-3)
 * decorreram entre `startDate` e `endDate`.
 *
 * Exemplos:
 * - 07:18 BRT → 08:27 BRT (mesmo dia útil) = 27 min (1620s)
 * - 18:01 BRT → 08:36 BRT (dia útil seguinte) = 36 min (2160s), zero penalidade noturna
 * - Sexta 18:05 BRT → Segunda 08:10 BRT = 10 min (600s)
 */
export function computeBusinessSecondsBetween(
  startInput: Date | string,
  endInput: Date | string,
): number {
  const startMs = toDate(startInput).getTime();
  const endMs = toDate(endInput).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;

  // Converte para eixo "relógio local BRT" deslocando -3h para ler com getters UTC sem ambiguidade de fuso
  const brtStartMs = startMs + BRT_OFFSET_MS;
  const brtEndMs = endMs + BRT_OFFSET_MS;

  const startDayIdx = Math.floor(brtStartMs / DAY_MS);
  const endDayIdx = Math.floor(brtEndMs / DAY_MS);

  // Limite defensivo para intervalos extremos (até 60 dias)
  const cappedEndDayIdx = Math.min(endDayIdx, startDayIdx + 60);
  let totalSec = 0;

  for (let dayIdx = startDayIdx; dayIdx <= cappedEndDayIdx; dayIdx++) {
    const dayStartBrtMs = dayIdx * DAY_MS;
    const dow = new Date(dayStartBrtMs).getUTCDay(); // 0=Dom, 1=Seg .. 5=Sex, 6=Sab
    if (dow === 0 || dow === 6) continue;

    const bizStart = dayStartBrtMs + BUSINESS_START_SEC * 1000;
    const bizEnd = dayStartBrtMs + BUSINESS_END_SEC * 1000;

    const overlapStart = Math.max(brtStartMs, bizStart);
    const overlapEnd = Math.min(brtEndMs, bizEnd);
    if (overlapEnd > overlapStart) {
      totalSec += Math.floor((overlapEnd - overlapStart) / 1000);
    }
  }

  return totalSec;
}

export interface CycleBusinessSlaMetrics {
  turnSampleCount: number;
  medianBusinessSeconds: number | null;
  avgBusinessSeconds: number | null;
  maxBusinessSeconds: number | null;
  overdueBusiness15mCount: number;
  severeBusiness30mCount: number;
  severeBusiness60mCount: number;
  severeBusiness120mCount: number;
  over24hRawCount: number;
  shouldForceLongGap: boolean;
  formattedSlaContext: string;
}

const OPERATIONAL_AUDIT_PROFILES = new Set(["pos_venda", "pecas", "financeiro", "geral"]);

function isOperationalAuditProfile(auditProfile: string | null | undefined): boolean {
  return OPERATIONAL_AUDIT_PROFILES.has((auditProfile || "").trim().toLowerCase());
}

/**
 * Identifica mensagens curtas de mera cortesia/encerramento do cliente enviadas
 * quando ele NÃO tem pergunta pendente (ex.: "Ok", "Obrigado!", "👍", "Combinado").
 * Evita abrir relógio de SLA contra o operador quando o cliente apenas agradece ou encerra.
 */
const COURTESY_TOKEN_PATTERN =
  "(?:ok+|okay|obrigad[oa]s?|obg+|muito\\s+obrigad[oa]|valeu+|vlw|blz|beleza|perfeito|show|combinado|certo|certinho|entendi|entendido|t[aá]\\s*(?:bom|ok|certo|[oó]timo)|j[oó]ia|excelente|maravilha|[oó]timo|legal|disponha|imagina|bom\\s+dia|boa\\s+tarde|boa\\s+noite|deus\\s+aben[cç]oe|am[eé]m|att|grato|grata|gratid[aã]o)";

const PURE_CLIENT_COURTESY_ACK_REGEX = new RegExp(
  `^${COURTESY_TOKEN_PATTERN}(?:[\\s,!.;-]+${COURTESY_TOKEN_PATTERN}){0,2}[\\s!.,;:]*$`,
  "i",
);

const EMOJI_STRIP_REGEX = /[\p{Extended_Pictographic}\uFE0F]/gu;

export function isNonExpectingClientCourtesy(content: string | null | undefined): boolean {
  const raw = (content || "").trim();
  if (!raw || raw.length > 48) return false;
  if (raw.includes("?")) return false;
  const withoutEmoji = raw.replace(EMOJI_STRIP_REGEX, "").trim();
  const stripped = withoutEmoji.replace(/[\s!.,;:()\-_'"~*+]+/g, "");
  if (!stripped) return true;
  if (!/[a-zA-Z0-9À-ÿ]/.test(stripped)) return true;
  return PURE_CLIENT_COURTESY_ACK_REGEX.test(withoutEmoji);
}

function formatMinutesSeconds(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "N/A";
  const rounded = Math.max(0, Math.round(sec));
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  if (mins < 60) return rem > 0 ? `${mins}min ${rem}s` : `${mins}min`;
  const hours = Math.floor(mins / 60);
  const rmins = mins % 60;
  return `${hours}h ${rmins}min`;
}

/**
 * Calcula métricas reais de tempo de resposta do CONSULTOR HUMANO dentro do ciclo ativo,
 * contando apenas horário comercial BRT (Seg–Sex 08h–18h).
 *
 * Se um BOT (`senderType === 'bot'`) interage ou transfere após a mensagem do cliente
 * (ex.: Fagner transfere às 08:19 depois do cliente escrever às 07:18), o relógio do
 * consultor humano passa a contar a partir do marco do handoff do bot.
 *
 * Calibração por perfil:
 * - `pos_venda` / `pecas` / `financeiro` / `geral`: consultas de estoque, transportadora
 *   e diagnósticos técnicos toleram retornos pontuais de 30–60min sem caracterizar
 *   "demora longa". Força o flag apenas com mediana útil > 1h, >= 2 gaps > 2h ou 1 gap > 4h.
 * - `comercial`: SLA mais ágil (força com mediana > 30min, >= 2 gaps > 1h ou 1 gap > 3h).
 */
export function computeCycleBusinessSlaMetrics(
  cycleMsgs: AuditRawMessage[],
  cycleSlaLogs?: Array<{ responseTimeSeconds: number | null; isOverdue?: boolean | null }>,
  auditProfile?: string | null,
): CycleBusinessSlaMetrics {
  const businessTurns: number[] = [];
  let waitingSinceMs: number | null = null;
  let lastClientWaitStartMs: number | null = null;
  let over24hRawCount = 0;

  for (const m of cycleMsgs) {
    const ts = toDate(m.sentAt).getTime();
    if (!Number.isFinite(ts)) continue;

    if (m.senderType === "client") {
      if (waitingSinceMs === null) {
        // Ignora cortesia isolada pós-resposta humana ("Ok", "Obrigado!", "👍") para não
        // contabilizar falsa espera até um follow-up horas ou dias depois.
        if (isNonExpectingClientCourtesy(m.content)) {
          continue;
        }
        waitingSinceMs = ts;
        lastClientWaitStartMs = ts;
      }
    } else if (m.senderType === "bot") {
      // Se o bot respondeu/transferiu enquanto o cliente aguardava, avança o ponto de partida
      // de responsabilidade do consultor humano para o momento da interação do bot.
      if (waitingSinceMs !== null) {
        const body = (m.content || "").toLowerCase();
        const isHandoffOrOutOfHours =
          /encaminhad|transferid|hor[aá]rio comercial|dar[aá] continuidade|equipe/.test(body);
        if (isHandoffOrOutOfHours) {
          waitingSinceMs = Math.max(waitingSinceMs, ts);
        } else {
          // Bot ainda estava conduzindo triagem normal — não imputa espera ao consultor humano
          waitingSinceMs = null;
          lastClientWaitStartMs = null;
        }
      }
    } else if (m.senderType === "agent") {
      if (waitingSinceMs !== null) {
        const bizSec = computeBusinessSecondsBetween(new Date(waitingSinceMs), new Date(ts));
        const rawSec = Math.floor((ts - (lastClientWaitStartMs ?? waitingSinceMs)) / 1000);
        if (rawSec > 86400) over24hRawCount++;
        // Desconsidera gaps > 10h úteis (1 dia útil inteiro — ex.: cliente sumiu e consultor deu follow-up dias depois)
        if (bizSec <= 10 * 3600) {
          businessTurns.push(bizSec);
        }
        waitingSinceMs = null;
        lastClientWaitStartMs = null;
      }
    }
  }

  // Caso não haja turnos derivados das mensagens (raro), cai para os logs do ciclo
  if (businessTurns.length === 0 && Array.isArray(cycleSlaLogs) && cycleSlaLogs.length > 0) {
    for (const l of cycleSlaLogs) {
      const s = l.responseTimeSeconds;
      if (typeof s === "number" && s > 0) {
        if (s > 86400) over24hRawCount++;
        else businessTurns.push(s);
      }
    }
  }

  const medianBusinessSeconds = computeMedianSeconds(businessTurns);
  const avgBusinessSeconds =
    businessTurns.length > 0
      ? Math.round(businessTurns.reduce((s, v) => s + v, 0) / businessTurns.length)
      : null;
  const maxBusinessSeconds = businessTurns.length > 0 ? Math.max(...businessTurns) : null;
  const overdueBusiness15mCount = businessTurns.filter((s) => s > 900).length;
  const severeBusiness30mCount = businessTurns.filter((s) => s > 1800).length;
  const severeBusiness60mCount = businessTurns.filter((s) => s > 3600).length;
  const severeBusiness120mCount = businessTurns.filter((s) => s > 7200).length;

  const isOperational = isOperationalAuditProfile(auditProfile);

  // Só força `hadLongResponseGap` automaticamente quando houver demora REALMENTE relevante
  // em horário comercial, calibrada pelo perfil do setor.
  const shouldForceLongGap = isOperational
    ? (medianBusinessSeconds !== null && medianBusinessSeconds > 3600) ||
      severeBusiness120mCount >= 2 ||
      (maxBusinessSeconds !== null && maxBusinessSeconds > 14400)
    : (medianBusinessSeconds !== null && medianBusinessSeconds > 1800) ||
      severeBusiness60mCount >= 2 ||
      (maxBusinessSeconds !== null && maxBusinessSeconds > 10800);

  const formattedSlaContext =
    businessTurns.length > 0
      ? `Métricas reais do CICLO ATUAL em horário comercial (Seg–Sex 08h–18h BRT, desconsiderando pernoites/fins de semana, pré-expediente e cortesias isoladas): ` +
        `Mediana de resposta humana: ${formatMinutesSeconds(medianBusinessSeconds)} ` +
        `(média útil: ${formatMinutesSeconds(avgBusinessSeconds)}; maior espera útil: ${formatMinutesSeconds(maxBusinessSeconds)}; ` +
        `${businessTurns.length} turno(s) analisado(s); respostas úteis >15min: ${overdueBusiness15mCount}; >30min: ${severeBusiness30mCount}; >1h: ${severeBusiness60mCount}; >2h: ${severeBusiness120mCount}).`
      : "Métricas de SLA baseadas apenas nos horários em expediente comercial (Seg–Sex 08h–18h BRT) das mensagens do ciclo atual.";

  return {
    turnSampleCount: businessTurns.length,
    medianBusinessSeconds,
    avgBusinessSeconds,
    maxBusinessSeconds,
    overdueBusiness15mCount,
    severeBusiness30mCount,
    severeBusiness60mCount,
    severeBusiness120mCount,
    over24hRawCount,
    shouldForceLongGap,
    formattedSlaContext,
  };
}

/**
 * Reconcilia a flag `hadLongResponseGap` retornada pelo LLM com as métricas reais em horário
 * comercial do ciclo, evitando que atendimentos rápidos (ex.: mediana 1–4 min e NPS 9) sejam
 * marcados como "Demora longa" por esperas pequenas ou pausas operacionais normais.
 */
export function resolveFactualLongResponseGap(
  aiFlag: boolean | null | undefined,
  slaMetrics: CycleBusinessSlaMetrics,
  auditProfile?: string | null,
): boolean {
  if (slaMetrics.shouldForceLongGap) return true;
  if (slaMetrics.turnSampleCount === 0) return Boolean(aiFlag);
  if (!aiFlag) return false;

  const isOperational = isOperationalAuditProfile(auditProfile);
  if (isOperational) {
    // Em Suporte/Peças/Pós-venda, exige ao menos 1 turno real > 60 min úteis para aceitar o flag do LLM
    return slaMetrics.severeBusiness60mCount >= 1;
  }
  // Em Comercial, exige ao menos 1 turno real > 30 min úteis para aceitar o flag do LLM
  return slaMetrics.severeBusiness30mCount >= 1;
}

// ── Guarda Anti-Falso-Positivo & Limpeza de Peças Faltantes ───────────────────

const SHORTAGE_CUES_REGEX =
  /\b(sem\s+(?:em\s+)?estoque|(?:n[aã]o|nao|ñ|n)\s+(?:temos|tenho|tem|fornecemos|trabalhamos|possu[ií]mos)|(?:n[aã]o|nao|ñ|n)\s+est[aá]\s+(?:dispon[ií]vel|em\s+estoque|pront[oa])|indispon[ií]vel|em\s+falta|faltando|acabou|zerou|importa[cç][aã]o|importado|sob\s+encomenda|encomendar|fora\s+de\s+linha|pendente\s+em\s+estoque|cotar\s+com\s+o\s+setor\s+de\s+compras|solicitar\s+a\s+compra|(?:previs[aã]o|estimativa|previst[oa]).{0,40}(?:dias|semanas|meses|janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)|chega.{0,20}(?:dias|meses)|aguardando\s+chegada)\b/i;

const AFFIRMATIVE_STOCK_REGEX =
  /\b(tenho\s+\d+\s+unidade|temos\s+\d+\s+unidade|dispon[ií]ve(?:l|is)\s+para\s+envio\s+imediato|em\s+estoque\s+(?:a|à)\s+pronta\s+entrega|temos\s+(?:a|à)\s+pronta\s+entrega|pronta\s+entrega\s+sim)\b/i;

const SHIPPING_OR_INVOICE_OMISSION_REGEX =
  /\b(n[aã]o\s+est[aá]\s+incluso\s+na\s+nota|nao\s+esta\s+incluso\s+na\s+nota|n[aã]o\s+veio\s+na\s+nota|n[aã]o\s+foi\s+enviad[oa]\s+junto|vamos\s+enviar\s+separad|enviando\s+ele\s+separadamente|esquece(?:u|ram)\s+de\s+mandar)\b/i;

const BARE_GENERIC_ITEM_NAME_REGEX =
  /^(?:item\s*#?\s*\d+(?:\s*\([^)]*\))?|pe[cç]a(?:\s*\([^)]*\))?|insumo(?:\s*\([^)]*\))?|produto|acess[oó]rio|componente|n[aã]o\s+especificado)$/i;

const FULL_MACHINE_QUOTE_REGEX =
  /\b(tem\s+uma\s+m[aá]quina\s+que\s+ainda\s+n[aã]o|m[aá]quina\s+nova|dosadora\s+com\s+balan[cç]a\s+eletr[oô]nica|envasadora\s+autom[aá]tica)\b/i;

export interface MissingPartValidationResult {
  valid: boolean;
  rejectionReason: string | null;
}

/**
 * Valida deterministicamente se um sinal de peça faltante extraído pela IA tem
 * fundamento real na citação do operador, eliminando falsos positivos recorrentes.
 */
export function validateMissingPartSignalFactual(input: {
  partNameRaw: string;
  evidenceQuote: string;
  partType?: string | null;
}): MissingPartValidationResult {
  const partName = (input.partNameRaw || "").trim();
  const quote = (input.evidenceQuote || "").trim();
  const partType = (input.partType || "peca").trim().toLowerCase();

  if (partName.length < 2 || quote.length < 5) {
    return { valid: false, rejectionReason: "EMPTY_NAME_OR_QUOTE" };
  }

  // 1. Rejeita nomes genéricos vazios ("Item 20", "Item 49", "Item 003", "item 2 (não especificado)")
  if (BARE_GENERIC_ITEM_NAME_REGEX.test(partName)) {
    return { valid: false, rejectionReason: "GENERIC_ITEM_NUMBER_WITHOUT_PART_NAME" };
  }

  // 2. Rejeita máquinas inteiras comerciais quando classificadas como equipamento inteiro
  if (partType === "equipamento" || FULL_MACHINE_QUOTE_REGEX.test(quote)) {
    return { valid: false, rejectionReason: "FULL_MACHINE_NOT_SPARE_PART" };
  }

  const hasShortageCue = SHORTAGE_CUES_REGEX.test(quote);

  // 3. Rejeita omissão em nota fiscal / expedição separada sem evidência de falta de estoque
  if (SHIPPING_OR_INVOICE_OMISSION_REGEX.test(quote) && !hasShortageCue) {
    return { valid: false, rejectionReason: "INVOICE_OR_SHIPPING_OMISSION_NOT_SHORTAGE" };
  }

  // 4. Rejeita confirmação afirmativa de estoque disponível ("Tenho 5 unidades disponiveis para envio imediato",
  //    "eu tenho 1 unidade apenas em estoque a pronta entrega") quando não há declaração de falta
  if (AFFIRMATIVE_STOCK_REGEX.test(quote) && !hasShortageCue) {
    return { valid: false, rejectionReason: "AFFIRMATIVE_IN_STOCK_QUOTE" };
  }

  // 5. Exige ao menos algum indício textual de indisponibilidade/falta/importação na citação
  if (!hasShortageCue) {
    return { valid: false, rejectionReason: "NO_SHORTAGE_EVIDENCE_IN_QUOTE" };
  }

  return { valid: true, rejectionReason: null };
}

// ── Revisão / "Visto" do Gestor na fila de Detratores ────────────────────────

export interface AuditManagerAck {
  seen: boolean;
  seenAt: string;
  seenByOperatorId: string | null;
  seenByOperatorName: string | null;
}

export function parseAuditManagerAck(raw: unknown): AuditManagerAck | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.seen !== true) return null;
  const seenAt = typeof obj.seenAt === "string" && obj.seenAt.trim() ? obj.seenAt.trim() : null;
  if (!seenAt) return null;
  return {
    seen: true,
    seenAt,
    seenByOperatorId:
      typeof obj.seenByOperatorId === "string" && obj.seenByOperatorId.trim()
        ? obj.seenByOperatorId.trim()
        : null,
    seenByOperatorName:
      typeof obj.seenByOperatorName === "string" && obj.seenByOperatorName.trim()
        ? obj.seenByOperatorName.trim()
        : null,
  };
}

/**
 * Preserva o status "Visto" do gestor em re-auditorias técnicas do mesmo ciclo,
 * mas reabre automaticamente para pendente caso cheguem novas mensagens após o `seenAt`.
 */
export function shouldPreserveManagerAckOnReaudit(
  ack: AuditManagerAck | null | undefined,
  cycleEndAt: Date | string | null | undefined,
): boolean {
  if (!ack || !ack.seen) return false;
  const seenMs = new Date(ack.seenAt).getTime();
  if (!Number.isFinite(seenMs)) return false;
  if (!cycleEndAt) return true;
  const endMs = toDate(cycleEndAt).getTime();
  if (!Number.isFinite(endMs)) return true;
  return endMs <= seenMs;
}

/**
 * Resolve a data/hora real do atendimento auditado para plotagem diária da
 * evolução de NPS (evita concentrar todo o backfill no dia em que a IA rodou):
 *   1º `cycleMetrics.cycleEndAt` (fim do ciclo real analisado pelo motor v2)
 *   2º `conversationLastMessageTime` (última mensagem da conversa)
 *   3º `auditedAt ?? createdAt` (fallback seguro)
 */
export function resolveAuditTrendDate(params: {
  cycleEndAt?: unknown;
  conversationLastMessageTime?: Date | string | null;
  auditedAt?: Date | string | null;
  createdAt: Date | string;
}): Date {
  const tryParse = (value: unknown): Date | null => {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value === "string" && value.trim()) {
      const parsed = new Date(value.trim());
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  };
  return (
    tryParse(params.cycleEndAt) ??
    tryParse(params.conversationLastMessageTime) ??
    tryParse(params.auditedAt) ??
    tryParse(params.createdAt) ??
    new Date()
  );
}

/**
 * Identifica erros permanentes de inelegibilidade (transcrição curta, apenas
 * histórico legado rd_conversas ou sem interação humana) para impedir retries
 * infinitos no auto-scan e evitar falso alarme no contador de pendentes.
 */
export function isPermanentIneligibleAuditError(errorMessage: string | null | undefined): boolean {
  const msg = (errorMessage || "").toLowerCase();
  if (!msg) return false;
  return (
    msg.includes("muito curta") ||
    msg.includes("legado") ||
    msg.includes("rd_conversas") ||
    msg.includes("sem interação de consultor humano")
  );
}
