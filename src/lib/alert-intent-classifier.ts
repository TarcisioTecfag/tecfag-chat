/**
 * Classificador Contextual de Expectativa de Resposta para a Central de Alertas.
 *
 * Arquitetura (AGENTS.md):
 * - Provedor exclusivo: Google Vertex AI (`vertexAi.generateStructuredJson`, modelo `gemini-2.5-flash`).
 * - Feature key obrigatória: `"sla_advisor"` + `tenantId` obrigatório.
 * - Isolamento multi-tenant estrito em todas as queries e caches.
 * - Zero hardcode de frases bloqueadas: analisa as últimas trocas reais do ciclo atual
 *   (consultor/bot + cliente + transcrições de áudio + anexos) para distinguir se o cliente
 *   realmente aguarda resposta ou apenas encerrou/adiou/agradeceu.
 * - Fail-open conservador: só suprime quando `confidence >= 0.80`, não há atrito nem falha de
 *   entrega, e houve interação prévia do atendimento no ciclo atual.
 * - Invalidação automática: vinculada ao `lastClientMessageId`. Qualquer nova mensagem do cliente
 *   invalida instantaneamente a supressão anterior.
 */

import crypto from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { conversationAlertAssessments, operators } from "../db/schema";
import { vertexAi } from "./vertex-ai";
import { invalidateGestaoNamespaceForTenant } from "./gestao-response-cache";
import { runtimeSingleton } from "./runtime-singleton";

export type AlertIntentClassification =
  "needs_reply" | "closing_courtesy" | "deferred_by_client" | "auto_reply_or_noise";

export type AlertManualOverride = "force_alert" | "force_dismiss";

export interface AlertAssessmentRecord {
  id: string;
  tenantId: string;
  conversationId: string;
  lastClientMessageId: string;
  lastClientMessageAt: Date;
  classification: AlertIntentClassification;
  confidence: number;
  reason: string;
  suggestedFollowupAt: Date | null;
  model: string;
  manualOverride: AlertManualOverride | null;
  overrideByOperatorId: string | null;
  overrideByOperatorName?: string | null;
  overrideAt: Date | null;
  overrideNote: string | null;
  assessedAt: Date;
  updatedAt: Date;
}

export interface AlertDialogTurn {
  id: string;
  senderType: "client" | "agent" | "bot" | "system";
  senderName?: string | null;
  content?: string | null;
  mediaInterpretation?: string | null;
  sentAt: string | Date;
}

export interface AlertCandidateForAi {
  conversationId: string;
  lastClientMessageId: string;
  lastClientMessageAt: Date;
  contactName?: string | null;
  recentCycleMessages: AlertDialogTurn[];
}

export interface ParsedBatchAssessmentItem {
  conversationId: string;
  classification: AlertIntentClassification;
  confidence: number;
  reason: string;
  suggestedFollowUpDate: Date | null;
}

export const ALERT_AI_SUPPRESSION_MIN_CONFIDENCE = 0.8;
export const ALERT_AI_MIN_WAIT_SECONDS = 180; // 3 minutos — evita custo quando operador responde rápido
export const ALERT_AI_MODEL = "gemini-2.5-flash";

const VALID_CLASSIFICATIONS = new Set<AlertIntentClassification>([
  "needs_reply",
  "closing_courtesy",
  "deferred_by_client",
  "auto_reply_or_noise",
]);

const BATCH_SIZE = 10;
const MAX_CANDIDATES_PER_TRIGGER = 40;
const RETRY_COOLDOWN_MS = 5 * 60 * 1000; // 5 min antes de tentar reclassificar caso Vertex falhe
const MAX_INFLIGHT_MAP_ENTRIES = 2000;

const workerState = runtimeSingleton("AlertIntentClassifierState", () => ({
  inFlight: new Set<string>(),
  recentAttemptAt: new Map<string, number>(),
  activeBatches: 0,
}));

function pruneAttemptCache() {
  if (workerState.recentAttemptAt.size <= MAX_INFLIGHT_MAP_ENTRIES) return;
  const now = Date.now();
  for (const [k, ts] of workerState.recentAttemptAt.entries()) {
    if (now - ts > RETRY_COOLDOWN_MS * 2) {
      workerState.recentAttemptAt.delete(k);
    }
  }
  while (workerState.recentAttemptAt.size > MAX_INFLIGHT_MAP_ENTRIES) {
    const oldest = workerState.recentAttemptAt.keys().next().value;
    if (!oldest) break;
    workerState.recentAttemptAt.delete(oldest);
  }
}

/**
 * Decide se uma conversa não respondida é elegível para avaliação contextual por IA.
 * Regra Fail-Open:
 * - Mensagens muito recentes (< 3 min) não gastam IA.
 * - Conflito/atrito ou falha de entrega nunca são suprimidos automaticamente.
 * - Se não houve nenhuma mensagem prévia de consultor/bot no ciclo atual (ex.: cliente
 *   acabou de mandar "Bom dia" iniciando novo ciclo), SEMPRE precisa de resposta humana.
 */
export function shouldEvaluateConversationAlertIntent(input: {
  isUnanswered: boolean;
  waitingSeconds: number;
  isConflictRisk: boolean;
  hasUnresolvedDeliveryFailure: boolean;
  hasPriorOutboundInCycle: boolean;
  lastClientMessageId: string | null | undefined;
}): boolean {
  if (!input.isUnanswered) return false;
  if (!input.lastClientMessageId) return false;
  if (input.waitingSeconds < ALERT_AI_MIN_WAIT_SECONDS) return false;
  if (input.isConflictRisk) return false;
  if (input.hasUnresolvedDeliveryFailure) return false;
  if (!input.hasPriorOutboundInCycle) return false;
  return true;
}

/**
 * Avalia se uma classificação persistida (IA ou override manual) deve suprimir o alerta
 * para o `currentLastClientMessageId` atual.
 *
 * - Se o cliente enviou nova mensagem (`lastClientMessageId !== currentLastClientMessageId`),
 *   retorna `false` imediatamente (invalidação automática!).
 * - Override manual `force_alert` sempre mantém o alerta ativo.
 * - Override manual `force_dismiss` sempre suprime até o cliente mandar nova mensagem.
 * - Classificação automática da IA só suprime com `confidence >= 0.80`, `classification !== "needs_reply"`,
 *   e ausência de conflito ou falha de entrega ativa.
 */
export function isAssessmentSuppressingAlert(
  assessment:
    | Pick<
        AlertAssessmentRecord,
        "lastClientMessageId" | "classification" | "confidence" | "manualOverride"
      >
    | null
    | undefined,
  currentLastClientMessageId: string | null | undefined,
  options?: {
    isConflictRisk?: boolean;
    hasUnresolvedDeliveryFailure?: boolean;
  },
): boolean {
  if (!assessment || !currentLastClientMessageId) return false;
  if (assessment.lastClientMessageId !== currentLastClientMessageId) return false;

  if (assessment.manualOverride === "force_alert") return false;
  if (assessment.manualOverride === "force_dismiss") return true;

  if (options?.isConflictRisk || options?.hasUnresolvedDeliveryFailure) return false;

  if (assessment.classification === "needs_reply") return false;
  return Number(assessment.confidence || 0) >= ALERT_AI_SUPPRESSION_MIN_CONFIDENCE;
}

function summarizeTurnContent(turn: AlertDialogTurn): string {
  const raw = String(turn.content || "").trim();
  const transcript = String(turn.mediaInterpretation || "").trim();

  const mediaMatch = raw.match(
    /^\[MEDIA:(image|video|audio|document|sticker|contact|location)\]([^\n]*)(?:\n([\s\S]*))?$/i,
  );
  if (!mediaMatch) {
    return raw.slice(0, 320) || "(mensagem vazia)";
  }

  const kind = mediaMatch[1].toLowerCase();
  const rawMeta = (mediaMatch[2] || "").trim();
  const caption = (mediaMatch[3] || "").trim();
  const fileNamePart = rawMeta.includes(":") ? rawMeta.split(":").slice(1).join(":").trim() : "";

  if (kind === "audio") {
    if (transcript) return `[Áudio transcrito: "${transcript.slice(0, 280)}"]`;
    return caption ? `[Áudio: ${caption.slice(0, 200)}]` : "[Áudio sem transcrição]";
  }
  const labels: Record<string, string> = {
    image: "Imagem",
    video: "Vídeo",
    document: fileNamePart ? `Documento: ${fileNamePart}` : "Documento",
    sticker: "Figurinha",
    contact: "Contato",
    location: "Localização",
  };
  const label = labels[kind] || "Anexo";
  return caption ? `[${label}: ${caption.slice(0, 220)}]` : `[${label}]`;
}

export function formatAssessmentDialogTranscript(messages: AlertDialogTurn[]): string {
  const recent = messages.slice(-10);
  return recent
    .map((m) => {
      const role =
        m.senderType === "client" ? "Cliente" : m.senderType === "bot" ? "Bot" : "Consultor";
      const dt = m.sentAt instanceof Date ? m.sentAt : new Date(m.sentAt);
      const stamp = Number.isNaN(dt.getTime())
        ? ""
        : dt.toLocaleString("pt-BR", {
            timeZone: "America/Sao_Paulo",
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          });
      return `[${stamp}] ${role}: ${summarizeTurnContent(m)}`;
    })
    .join("\n");
}

export function buildBatchAlertIntentPrompt(
  candidates: AlertCandidateForAi[],
  nowIso: string = new Date().toISOString(),
): string {
  const nowBrt = new Date(nowIso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const blocks = candidates
    .map((c, idx) => {
      const transcript = formatAssessmentDialogTranscript(c.recentCycleMessages);
      return `### CONVERSA ${idx + 1} | id="${c.conversationId}"\n${transcript}`;
    })
    .join("\n\n");

  return `Você é um auditor sênior de operação de atendimento via WhatsApp (horário atual em Brasília: ${nowBrt}).
Sua tarefa é analisar o trecho FINAL de cada conversa abaixo — onde a última mensagem foi do CLIENTE — e decidir com base no CONTEXTO COMPLETO do diálogo se o cliente ainda espera uma resposta/ação agora do consultor OU se o diálogo chegou a uma pausa natural / encerramento / adiamento pelo próprio cliente.

CLASSIFICAÇÕES PERMITIDAS (escolha exatamente uma por conversa):
1. "needs_reply":
   - O cliente fez uma pergunta, pedido, solicitação de orçamento/boleto/suporte, reclamação ou envio de informação que o consultor pediu e agora aguarda retorno/próximo passo.
   - Confirmações curtas ("ok", "sim", "pode mandar", "certo") QUANDO respondem a uma pergunta/proposta do consultor que exige ação imediata do consultor.
   - Agradecimentos seguidos de nova dúvida ou pendência ("obrigado, mas preciso da NF...").
   - Saudações iniciando novo assunto ou retomando conversa ("bom dia", "oi, tudo bem?").
2. "closing_courtesy":
   - O consultor/bot já entregou a resposta, boleto, documento, orçamento ou orientação principal, e o cliente apenas agradeceu, confirmou recebimento sem nova demanda, se despediu ou fez um comentário casual de desfecho/encerramento (ex.: "obrigado", "valeu", "beleza, recebido", "descobri aqui, foi fulano hehe", "👍", "show, qualquer coisa chamo").
3. "deferred_by_client":
   - O próprio cliente comunicou que vai retornar/decidir/falar depois, ou pediu para pausar/adiar para uma data ou momento futuro sem esperar resposta imediata agora (ex.: "retorno depois", "segunda conversamos", "vou ver com meu sócio e te aviso", "tô em reunião, mais tarde falo", "mês que vem retomamos").
   - Quando mencionar data ou dia futuro claro, preencha "suggestedFollowUpDate" em formato "YYYY-MM-DD" (calculado a partir da data atual em Brasília); caso contrário use null.
4. "auto_reply_or_noise":
   - Mensagem automática de ausência/URA/férias/fora do expediente do WhatsApp do cliente, ou figurinha/emoji isolado sem expectativa de resposta após atendimento já respondido.

REGRA DE OURO (CONSERVADORA):
- Em caso de QUALQUER dúvida razoável se o cliente pode estar aguardando uma resposta ou próximo passo do consultor, classifique como "needs_reply".
- Só use confiança >= 0.85 quando o contexto da troca deixar muito claro que nenhuma resposta do consultor está pendente agora.
- Escreva "reason" em português claro, curto e objetivo (máximo 140 caracteres), explicando o porquê olhando o contexto da troca.

CONVERSAS PARA ANALISAR:
${blocks}

Retorne EXCLUSIVAMENTE um objeto JSON no formato:
{
  "assessments": [
    {
      "conversationId": "id exato da conversa",
      "classification": "needs_reply" | "closing_courtesy" | "deferred_by_client" | "auto_reply_or_noise",
      "confidence": 0.0,
      "reason": "motivo curto em português",
      "suggestedFollowUpDate": "YYYY-MM-DD ou null"
    }
  ]
}`;
}

export function parseBatchAlertIntentResponse(
  raw: unknown,
  validConversationIds: Set<string>,
): ParsedBatchAssessmentItem[] {
  if (!raw || typeof raw !== "object") return [];
  const rawObj = raw as Record<string, unknown>;
  const list = Array.isArray(rawObj.assessments) ? rawObj.assessments : [];
  const results: ParsedBatchAssessmentItem[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const itemObj = item as Record<string, unknown>;
    const convId = String(itemObj.conversationId || "").trim();
    if (!convId || !validConversationIds.has(convId) || seen.has(convId)) continue;
    seen.add(convId);

    const rawClass = String(itemObj.classification || "").trim() as AlertIntentClassification;
    const classification: AlertIntentClassification = VALID_CLASSIFICATIONS.has(rawClass)
      ? rawClass
      : "needs_reply";

    const rawConf = Number(itemObj.confidence);
    const confidence = Number.isFinite(rawConf)
      ? Math.max(0, Math.min(1, Math.round(rawConf * 100) / 100))
      : 0;

    const reason = String(itemObj.reason || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);

    let suggestedFollowUpDate: Date | null = null;
    const rawDate = itemObj.suggestedFollowUpDate;
    if (typeof rawDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(rawDate.trim())) {
      const parsed = new Date(`${rawDate.trim().slice(0, 10)}T09:00:00.000-03:00`);
      if (!Number.isNaN(parsed.getTime())) {
        suggestedFollowUpDate = parsed;
      }
    }

    results.push({
      conversationId: convId,
      classification,
      confidence,
      reason,
      suggestedFollowUpDate,
    });
  }

  return results;
}

export async function loadAlertAssessmentsForConversations(
  tenantId: string,
  conversationIds: string[],
): Promise<Map<string, AlertAssessmentRecord>> {
  const result = new Map<string, AlertAssessmentRecord>();
  if (!tenantId || conversationIds.length === 0) return result;

  try {
    const rows = await db
      .select({
        id: conversationAlertAssessments.id,
        tenantId: conversationAlertAssessments.tenantId,
        conversationId: conversationAlertAssessments.conversationId,
        lastClientMessageId: conversationAlertAssessments.lastClientMessageId,
        lastClientMessageAt: conversationAlertAssessments.lastClientMessageAt,
        classification: conversationAlertAssessments.classification,
        confidence: conversationAlertAssessments.confidence,
        reason: conversationAlertAssessments.reason,
        suggestedFollowupAt: conversationAlertAssessments.suggestedFollowupAt,
        model: conversationAlertAssessments.model,
        manualOverride: conversationAlertAssessments.manualOverride,
        overrideByOperatorId: conversationAlertAssessments.overrideByOperatorId,
        overrideAt: conversationAlertAssessments.overrideAt,
        overrideNote: conversationAlertAssessments.overrideNote,
        assessedAt: conversationAlertAssessments.assessedAt,
        updatedAt: conversationAlertAssessments.updatedAt,
        overrideByOperatorName: operators.name,
      })
      .from(conversationAlertAssessments)
      .leftJoin(
        operators,
        and(
          eq(conversationAlertAssessments.overrideByOperatorId, operators.id),
          eq(operators.tenantId, tenantId),
        ),
      )
      .where(
        and(
          eq(conversationAlertAssessments.tenantId, tenantId),
          inArray(conversationAlertAssessments.conversationId, conversationIds),
        ),
      );

    for (const r of rows) {
      const cls = VALID_CLASSIFICATIONS.has(r.classification as AlertIntentClassification)
        ? (r.classification as AlertIntentClassification)
        : "needs_reply";
      const override =
        r.manualOverride === "force_alert" || r.manualOverride === "force_dismiss"
          ? r.manualOverride
          : null;
      result.set(r.conversationId, {
        id: r.id,
        tenantId: r.tenantId,
        conversationId: r.conversationId,
        lastClientMessageId: r.lastClientMessageId,
        lastClientMessageAt: r.lastClientMessageAt,
        classification: cls,
        confidence: Number(r.confidence || 0),
        reason: r.reason || "",
        suggestedFollowupAt: r.suggestedFollowupAt ?? null,
        model: r.model || ALERT_AI_MODEL,
        manualOverride: override,
        overrideByOperatorId: r.overrideByOperatorId ?? null,
        overrideByOperatorName: r.overrideByOperatorName ?? null,
        overrideAt: r.overrideAt ?? null,
        overrideNote: r.overrideNote ?? null,
        assessedAt: r.assessedAt,
        updatedAt: r.updatedAt,
      });
    }
  } catch (err: unknown) {
    console.warn(
      "[AlertIntentClassifier] Falha ao carregar avaliações:",
      err instanceof Error ? err.message : err,
    );
  }

  return result;
}

export async function upsertManualAlertOverride(params: {
  tenantId: string;
  conversationId: string;
  lastClientMessageId: string;
  lastClientMessageAt: Date;
  override: AlertManualOverride;
  operatorId: string;
  note?: string | null;
}): Promise<void> {
  const {
    tenantId,
    conversationId,
    lastClientMessageId,
    lastClientMessageAt,
    override,
    operatorId,
    note,
  } = params;
  const now = new Date();
  const cleanNote = (note || "").trim().slice(0, 240) || null;
  const fallbackReason =
    override === "force_dismiss"
      ? cleanNote || "Dispensado manualmente pela gestão (sem pendência de resposta)."
      : cleanNote || "Alerta reativado manualmente pela gestão.";

  const [existing] = await db
    .select({
      id: conversationAlertAssessments.id,
      lastClientMessageId: conversationAlertAssessments.lastClientMessageId,
      classification: conversationAlertAssessments.classification,
      confidence: conversationAlertAssessments.confidence,
      reason: conversationAlertAssessments.reason,
      suggestedFollowupAt: conversationAlertAssessments.suggestedFollowupAt,
      model: conversationAlertAssessments.model,
    })
    .from(conversationAlertAssessments)
    .where(
      and(
        eq(conversationAlertAssessments.tenantId, tenantId),
        eq(conversationAlertAssessments.conversationId, conversationId),
      ),
    )
    .limit(1);

  const sameMessage = existing?.lastClientMessageId === lastClientMessageId;

  if (existing) {
    await db
      .update(conversationAlertAssessments)
      .set({
        lastClientMessageId,
        lastClientMessageAt,
        classification: sameMessage
          ? existing.classification
          : override === "force_dismiss"
            ? "closing_courtesy"
            : "needs_reply",
        confidence: sameMessage ? existing.confidence : 1,
        reason: sameMessage && existing.reason ? existing.reason : fallbackReason,
        suggestedFollowupAt: sameMessage ? existing.suggestedFollowupAt : null,
        manualOverride: override,
        overrideByOperatorId: operatorId,
        overrideAt: now,
        overrideNote: cleanNote,
        updatedAt: now,
      })
      .where(
        and(
          eq(conversationAlertAssessments.id, existing.id),
          eq(conversationAlertAssessments.tenantId, tenantId),
        ),
      );
  } else {
    await db.insert(conversationAlertAssessments).values({
      id: `caa-${crypto.randomUUID()}`,
      tenantId,
      conversationId,
      lastClientMessageId,
      lastClientMessageAt,
      classification: override === "force_dismiss" ? "closing_courtesy" : "needs_reply",
      confidence: 1,
      reason: fallbackReason,
      suggestedFollowupAt: null,
      model: "manual",
      manualOverride: override,
      overrideByOperatorId: operatorId,
      overrideAt: now,
      overrideNote: cleanNote,
      assessedAt: now,
      updatedAt: now,
    });
  }

  invalidateGestaoNamespaceForTenant(tenantId, "alerts");
}

async function processAssessmentBatch(
  tenantId: string,
  batch: AlertCandidateForAi[],
): Promise<number> {
  if (!tenantId || batch.length === 0) return 0;
  if (!vertexAi.isReady()) return 0;

  const validIds = new Set(batch.map((c) => c.conversationId));
  const candidateById = new Map(batch.map((c) => [c.conversationId, c]));
  const prompt = buildBatchAlertIntentPrompt(batch);

  const rawResult = await vertexAi.generateStructuredJson<{
    assessments?: Array<{
      conversationId?: string;
      classification?: string;
      confidence?: number;
      reason?: string;
      suggestedFollowUpDate?: string | null;
    }>;
  }>(prompt, ALERT_AI_MODEL, undefined, {
    tenantId,
    feature: "sla_advisor",
    metadata: {
      kind: "alert_intent_batch",
      batchSize: batch.length,
      conversationIds: batch.map((c) => c.conversationId).slice(0, 10),
    },
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 2048,
      thinkingBudget: 0,
    },
  });

  const parsed = parseBatchAlertIntentResponse(rawResult, validIds);
  if (parsed.length === 0) return 0;

  const now = new Date();
  const existingMap = await loadAlertAssessmentsForConversations(
    tenantId,
    parsed.map((p) => p.conversationId),
  );

  let suppressedCount = 0;
  const { SlaEngine } = await import("./sla-engine");

  for (const item of parsed) {
    const candidate = candidateById.get(item.conversationId);
    if (!candidate) continue;

    const existing = existingMap.get(item.conversationId);
    const keepManualOverride =
      existing && existing.lastClientMessageId === candidate.lastClientMessageId
        ? existing.manualOverride
        : null;
    const keepOverrideBy = keepManualOverride ? (existing?.overrideByOperatorId ?? null) : null;
    const keepOverrideAt = keepManualOverride ? (existing?.overrideAt ?? null) : null;
    const keepOverrideNote = keepManualOverride ? (existing?.overrideNote ?? null) : null;

    await db
      .insert(conversationAlertAssessments)
      .values({
        id: existing?.id || `caa-${crypto.randomUUID()}`,
        tenantId,
        conversationId: item.conversationId,
        lastClientMessageId: candidate.lastClientMessageId,
        lastClientMessageAt: candidate.lastClientMessageAt,
        classification: item.classification,
        confidence: item.confidence,
        reason: item.reason,
        suggestedFollowupAt: item.suggestedFollowUpDate,
        model: ALERT_AI_MODEL,
        manualOverride: keepManualOverride,
        overrideByOperatorId: keepOverrideBy,
        overrideAt: keepOverrideAt,
        overrideNote: keepOverrideNote,
        assessedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          conversationAlertAssessments.tenantId,
          conversationAlertAssessments.conversationId,
        ],
        set: {
          lastClientMessageId: candidate.lastClientMessageId,
          lastClientMessageAt: candidate.lastClientMessageAt,
          classification: item.classification,
          confidence: item.confidence,
          reason: item.reason,
          suggestedFollowupAt: item.suggestedFollowUpDate,
          model: ALERT_AI_MODEL,
          manualOverride: keepManualOverride,
          overrideByOperatorId: keepOverrideBy,
          overrideAt: keepOverrideAt,
          overrideNote: keepOverrideNote,
          assessedAt: now,
          updatedAt: now,
        },
      });

    const willSuppress = isAssessmentSuppressingAlert(
      {
        lastClientMessageId: candidate.lastClientMessageId,
        classification: item.classification,
        confidence: item.confidence,
        manualOverride: keepManualOverride,
      },
      candidate.lastClientMessageId,
    );

    if (willSuppress) {
      suppressedCount += 1;
      await SlaEngine.getInstance().waiveOpenSlaCycleByAiDismissal({
        tenantId,
        conversationId: item.conversationId,
        reason: `${item.classification}: ${item.reason}`,
      });
    }
  }

  return suppressedCount;
}

/**
 * Enfileira em background (não-bloqueante) a classificação contextual via Vertex AI
 * para conversas elegíveis que ainda não possuem avaliação para o `lastClientMessageId` atual.
 */
export function enqueueAlertIntentAssessments(
  tenantId: string,
  candidates: AlertCandidateForAi[],
): number {
  if (!tenantId || candidates.length === 0) return 0;
  if (!vertexAi.isReady()) return 0;

  pruneAttemptCache();
  const now = Date.now();
  const toProcess: AlertCandidateForAi[] = [];

  for (const c of candidates) {
    if (toProcess.length >= MAX_CANDIDATES_PER_TRIGGER) break;
    const dedupKey = `${tenantId}:${c.conversationId}:${c.lastClientMessageId}`;
    if (workerState.inFlight.has(dedupKey)) continue;
    const lastAttempt = workerState.recentAttemptAt.get(dedupKey);
    if (lastAttempt && now - lastAttempt < RETRY_COOLDOWN_MS) continue;

    workerState.inFlight.add(dedupKey);
    workerState.recentAttemptAt.set(dedupKey, now);
    toProcess.push(c);
  }

  if (toProcess.length === 0) return 0;

  const chunks: AlertCandidateForAi[][] = [];
  for (let i = 0; i < toProcess.length; i += BATCH_SIZE) {
    chunks.push(toProcess.slice(i, i + BATCH_SIZE));
  }

  void (async () => {
    let anySuppressed = false;
    try {
      for (const chunk of chunks) {
        while (workerState.activeBatches >= 2) {
          await new Promise((r) => setTimeout(r, 120));
        }
        workerState.activeBatches += 1;
        try {
          const suppressed = await processAssessmentBatch(tenantId, chunk);
          if (suppressed > 0) anySuppressed = true;
        } catch (err: unknown) {
          console.warn(
            `[AlertIntentClassifier] Falha ao processar lote (${tenantId}, n=${chunk.length}):`,
            err instanceof Error ? err.message : err,
          );
        } finally {
          workerState.activeBatches = Math.max(0, workerState.activeBatches - 1);
          for (const c of chunk) {
            workerState.inFlight.delete(`${tenantId}:${c.conversationId}:${c.lastClientMessageId}`);
          }
        }
      }
      if (anySuppressed) {
        invalidateGestaoNamespaceForTenant(tenantId, "alerts");
      }
    } catch {
      for (const c of toProcess) {
        workerState.inFlight.delete(`${tenantId}:${c.conversationId}:${c.lastClientMessageId}`);
      }
    }
  })();

  return toProcess.length;
}
