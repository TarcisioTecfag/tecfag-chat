/**
 * call-transcriber.ts
 * Transcreve áudios de ligações WebRTC e mensagens de voz do WhatsApp (inbound e outbound)
 * usando Google Vertex AI (Gemini Multimodal).
 * Registra o consumo de tokens e repassa o custo para o painel de custos na funcionalidade 'call_transcription'.
 */
import { vertexAi, MultimodalPart } from "./vertex-ai";
import { db } from "../db";
import { messages } from "../db/schema";
import { and, eq } from "drizzle-orm";

const inFlightTranscriptions = new Map<string, Promise<string | null>>();

export const INAUDIBLE_AUDIO_TRANSCRIPTION_MARKER =
  "[Áudio inaudível ou com falha na transcrição]";

/**
 * Detecta loops degenerativos de transcrição de áudio (alucinação do modelo ASR/Gemini em áudios
 * ruidosos ou cortados, ex.: `"não é, não é, não é..."` repetido 10-30 vezes seguidas).
 */
export function isDegenerativeAudioTranscription(raw?: string | null): boolean {
  if (!raw || typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;

  const tokens = trimmed
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length < 8) return false;

  // 1. Repetição consecutiva de qualquer n-grama (1..5 palavras) >= 5 vezes seguidas
  for (let n = 1; n <= 5; n++) {
    if (tokens.length < n * 5) continue;
    let streak = 1;
    let prev = tokens.slice(0, n).join(" ");
    for (let i = n; i + n <= tokens.length; i += n) {
      const cur = tokens.slice(i, i + n).join(" ");
      if (cur === prev) {
        streak += 1;
        if (streak >= 5) return true;
      } else {
        streak = 1;
        prev = cur;
      }
    }
    // Verifica também com passo 1 para pegar repetições deslocadas (ex.: "é, não é, não é, não é...")
    for (let start = 0; start < Math.min(n, tokens.length - n * 5); start++) {
      let shiftedStreak = 1;
      let shiftedPrev = tokens.slice(start, start + n).join(" ");
      for (let i = start + n; i + n <= tokens.length; i += n) {
        const cur = tokens.slice(i, i + n).join(" ");
        if (cur === shiftedPrev) {
          shiftedStreak += 1;
          if (shiftedStreak >= 5) return true;
        } else {
          shiftedStreak = 1;
          shiftedPrev = cur;
        }
      }
    }
  }

  // 2. Dominância extrema: texto longo (>= 12 palavras) dominado >= 60% por 1 único n-grama curto (1..4 palavras)
  if (tokens.length >= 12) {
    for (let n = 1; n <= 4; n++) {
      const counts = new Map<string, number>();
      let i = 0;
      while (i + n <= tokens.length) {
        const gram = tokens.slice(i, i + n).join(" ");
        counts.set(gram, (counts.get(gram) || 0) + 1);
        i += n;
      }
      for (const count of counts.values()) {
        if (count >= 5 && (count * n) / tokens.length >= 0.6) {
          return true;
        }
      }
    }
  }

  return false;
}

export function isUnusableAudioTranscription(raw?: string | null): boolean {
  if (!raw || typeof raw !== "string") return false;
  const norm = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (
    norm.includes("audio inaudivel") ||
    norm.includes("audio sem fala identificavel") ||
    norm === "[inaudivel]"
  ) {
    return true;
  }
  return isDegenerativeAudioTranscription(raw);
}

/**
 * Normaliza o MIME type de áudio para um formato base aceito pelo Vertex AI Gemini Multimodal.
 */
export function resolveAudioMimeType(mimeType?: string | null, filename?: string | null): string {
  const baseMime = (mimeType || "").split(";")[0].trim().toLowerCase();
  if (baseMime.startsWith("audio/")) {
    if (baseMime === "audio/ogg" || baseMime === "audio/opus" || baseMime === "audio/oga") return "audio/ogg";
    if (baseMime === "audio/webm") return "audio/webm";
    if (baseMime === "audio/mp3" || baseMime === "audio/mpeg") return "audio/mp3";
    if (baseMime === "audio/wav" || baseMime === "audio/x-wav" || baseMime === "audio/wave") return "audio/wav";
    if (baseMime === "audio/aac" || baseMime === "audio/x-aac") return "audio/aac";
    if (baseMime === "audio/amr" || baseMime === "audio/3gpp") return "audio/amr";
    if (baseMime === "audio/mp4" || baseMime === "audio/x-m4a" || baseMime === "audio/m4a") return "audio/mp4";
    return baseMime;
  }

  const ext = (filename || "").split(".").pop()?.toLowerCase() || "";
  if (ext === "ogg" || ext === "oga" || ext === "opus") return "audio/ogg";
  if (ext === "webm") return "audio/webm";
  if (ext === "mp3" || ext === "mpeg") return "audio/mp3";
  if (ext === "wav") return "audio/wav";
  if (ext === "aac") return "audio/aac";
  if (ext === "amr") return "audio/amr";
  return "audio/ogg";
}

/**
 * Transcreve um buffer de áudio usando Vertex AI Gemini.
 * @param audioBuffer Buffer do arquivo de áudio
 * @param filename Nome do arquivo (extensão determina o mimeType de fallback)
 * @param tenantId Tenant proprietário
 * @param mimeType MIME type opcional do arquivo
 * @param metadata Metadados adicionais para auditoria de custos
 * @returns Texto da transcrição ou null em caso de erro
 */
export async function transcribeAudio(
  audioBuffer: Buffer,
  filename: string = "recording.webm",
  tenantId: string,
  mimeType?: string | null,
  metadata?: Record<string, any>,
): Promise<string | null> {
  try {
    if (!audioBuffer || audioBuffer.length === 0) return null;
    const maxInlineTranscribeBytes = 18 * 1024 * 1024;
    if (audioBuffer.length > maxInlineTranscribeBytes) {
      console.warn(
        `[Transcriber VertexAI] Áudio excede limite inline de transcrição (${(audioBuffer.length / (1024 * 1024)).toFixed(1)} MB > 18 MB); ignorando transcrição automática.`,
      );
      return null;
    }
    console.log(`[Transcriber VertexAI] Iniciando transcrição — ${(audioBuffer.length / 1024).toFixed(1)} KB`);

    if (!vertexAi.isReady()) {
      console.warn("[Transcriber VertexAI] Serviço Vertex AI não está configurado.");
      return null;
    }

    const resolvedMime = resolveAudioMimeType(mimeType, filename);
    const base64Data = audioBuffer.toString("base64");

    const multimodalParts: MultimodalPart[] = [
      {
        inlineData: {
          mimeType: resolvedMime,
          data: base64Data,
        },
      },
      {
        text: `Transcreva de forma exata e fiel a gravação de áudio em Português do Brasil. Retorne EXCLUSIVAMENTE o texto transcrito, sem introduções, sem aspas e sem explicações. Nunca repita palavras ou frases em loop. Se o áudio estiver em silêncio, muito ruidoso, cortado ou sem fala compreensível, retorne apenas: [Áudio sem fala identificável]`,
      },
    ];

    let transcription = await vertexAi.generateText(
      multimodalParts,
      "gemini-2.5-flash",
      undefined,
      {
        tenantId,
        feature: "call_transcription",
        generationConfig: {
          thinkingBudget: 0,
          temperature: 0.1,
        },
        metadata: {
          filename,
          mimeType: resolvedMime,
          sizeKb: (audioBuffer.length / 1024).toFixed(1),
          ...(metadata || {}),
        },
      },
    );

    const flashWasDegenerative = Boolean(
      transcription && isDegenerativeAudioTranscription(transcription),
    );
    if (flashWasDegenerative) {
      console.warn(
        `[Transcriber VertexAI] ⚠️ Loop degenerativo detectado no gemini-2.5-flash (${transcription?.slice(0, 80)}...) — tentando fallback com gemini-2.5-pro.`,
      );
    }

    if (!transcription || flashWasDegenerative) {
      const retryParts: MultimodalPart[] = [
        multimodalParts[0],
        {
          text: `Transcreva fielmente a fala em Português do Brasil. PROIBIDO repetir palavras ou sílabas em loop (como "não é, não é, não é"). Se o áudio estiver inaudível, abafado ou sem fala inteligível, responda EXATAMENTE: ${INAUDIBLE_AUDIO_TRANSCRIPTION_MARKER}`,
        },
      ];
      transcription = await vertexAi.generateText(
        retryParts,
        "gemini-2.5-pro",
        undefined,
        {
          tenantId,
          feature: "call_transcription",
          metadata: {
            filename,
            mimeType: resolvedMime,
            sizeKb: (audioBuffer.length / 1024).toFixed(1),
            fallbackModel: true,
            degenerativeRetry: flashWasDegenerative,
            ...(metadata || {}),
          },
        },
      );
    }

    if (!transcription) return null;

    const cleaned = transcription.trim().replace(/^["“”]+|["“”]+$/g, "").trim();
    if (!cleaned) return null;
    if (isDegenerativeAudioTranscription(cleaned)) {
      console.warn(
        `[Transcriber VertexAI] ⚠️ Transcrição permaneceu degenerativa após fallback — substituindo por marcador inaudível.`,
      );
      return INAUDIBLE_AUDIO_TRANSCRIPTION_MARKER;
    }
    console.log(`[Transcriber VertexAI] Transcrição concluída: ${cleaned.substring(0, 80)}...`);
    return cleaned;
  } catch (err: any) {
    console.error("[Transcriber VertexAI] Erro ao transcrever áudio (stack/detail):", JSON.stringify(err, null, 2));
    console.error("[Transcriber VertexAI] Erro ao transcrever áudio (message):", err?.message ?? err);
    return null;
  }
}

/**
 * Transcreve automaticamente uma mensagem de áudio do chat (enviada pelo cliente ou pelo operador),
 * persiste em `messages.mediaInterpretation` (para uso imediato pelo operador e pelas IAs de análise)
 * e emite evento SSE em tempo real (`message_transcription`).
 */
export async function transcribeAndPersistMessageAudio(params: {
  tenantId: string;
  messageId: string;
  conversationId: string;
  audioBuffer: Buffer;
  mimeType?: string | null;
  fileName?: string | null;
}): Promise<string | null> {
  const { tenantId, messageId, conversationId, audioBuffer, mimeType, fileName } = params;
  if (!tenantId || !messageId || !audioBuffer || audioBuffer.length === 0) return null;

  const lockKey = `${tenantId}:${messageId}`;
  const existingPromise = inFlightTranscriptions.get(lockKey);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<string | null> => {
    try {
      // 1. Verificar se já possui transcrição salva no banco (evita retrabalho e custo duplicado)
      const [existingMsg] = await db
        .select({ mediaInterpretation: messages.mediaInterpretation })
        .from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.tenantId, tenantId)))
        .limit(1);

      if (existingMsg?.mediaInterpretation && existingMsg.mediaInterpretation.trim().length > 0) {
        return existingMsg.mediaInterpretation.trim();
      }

      // 2. Transcrever via Vertex AI
      const transcription = await transcribeAudio(
        audioBuffer,
        fileName || `${messageId}.ogg`,
        tenantId,
        mimeType,
        { messageId, conversationId, source: "chat_audio" },
      );

      if (!transcription) return null;

      // 3. Persistir em messages.mediaInterpretation (isolado por tenantId)
      await db
        .update(messages)
        .set({
          mediaInterpretation: transcription,
          updatedAt: new Date(),
        })
        .where(and(eq(messages.id, messageId), eq(messages.tenantId, tenantId)));

      // 4. Notificar operadores conectados via SSE para atualização instantânea na tela
      try {
        const { SessionManager } = await import("./baileys/session-manager");
        SessionManager.getInstance().notifyPublic(tenantId, {
          type: "message_transcription",
          conversationId,
          messageId,
          mediaInterpretation: transcription,
        });
      } catch (notifyErr: any) {
        console.warn("[Transcriber VertexAI] Falha ao emitir evento SSE de transcrição:", notifyErr?.message);
      }

      return transcription;
    } catch (err: any) {
      console.error(`[Transcriber VertexAI] Erro ao persistir transcrição da mensagem ${messageId}:`, err?.message ?? err);
      return null;
    } finally {
      inFlightTranscriptions.delete(lockKey);
    }
  })();

  inFlightTranscriptions.set(lockKey, task);
  return task;
}

/**
 * Formata a transcrição bruta como nota interna para o chat.
 * @param rawText Texto puro retornado pelo Gemini Vertex AI
 * @param agentName Nome do agente que iniciou a chamada
 * @param durationSeconds Duração em segundos
 * @returns Texto formatado para inserção como nota interna
 */
export function formatCallNote(
  rawText: string,
  agentName: string,
  durationSeconds: number
): string {
  const minutes = Math.floor(durationSeconds / 60);
  const seconds = durationSeconds % 60;
  const duration = `${minutes}min ${seconds}s`;

  return `📞 *Ligação encerrada* • ${duration}\n\n*Agente:* ${agentName}\n\n*Transcrição automática (Vertex AI Gemini):*\n${rawText}`;
}
