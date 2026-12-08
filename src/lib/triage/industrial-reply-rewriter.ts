import { z } from "zod";
import { vertexAi } from "../vertex-ai.ts";
import type { AiPersona } from "../ai-persona.ts";
import {
  INDUSTRIAL_FALSE_SYSTEM_CLAIM_PATTERN,
  isPrematureIndustrialHandoffBubble,
  stripLeadingOrphanAnaphoricConnector,
} from "./industrial-handoff.ts";
import {
  claimsBotWillContactThirdParty,
  claimsOutOfFlowNominalOperatorPromise,
  claimsSendingDocumentFile,
  claimsVisitSchedulingOrAvailability,
  INDUSTRIAL_CURRICULUM_SOLIDES_URL,
  INDUSTRIAL_SUPPLIERS_EMAIL,
  isFakeDocumentAttachmentBubble,
  isPendingTriageQuestionBubble,
  type CollectedFields,
  type RequiredField,
} from "./industrial-policy.ts";
import {
  buildBusinessHoursPromptSection,
  buildFallbackIndustrialBusinessHoursClosing,
  messagesCoverIndustrialBusinessHoursNotice,
  type IndustrialBusinessHoursEvaluation,
} from "./industrial-business-hours.ts";

export type IndustrialReplyRewriteMode =
  | "collecting_missing_fields"
  | "awaiting_approval"
  | "resolved"
  | "third_party_contact_referral"
  | "direct_operator_transferred"
  | "direct_operator_absent"
  | "direct_operator_offer"
  | "direct_operator_not_found"
  | "direct_operator_out_of_flow"
  | "direct_operator_homonym";

export interface RewriteIndustrialReplyInput {
  tenantId: string;
  conversationId: string;
  aiPersona: AiPersona;
  rewriteMode: IndustrialReplyRewriteMode;
  subflow?: string | null;
  conversationHistoryText: string;
  batchSummary: string;
  collectedData: CollectedFields;
  missingFields?: readonly RequiredField[];
  knownCompanyToConfirm?: string | null;
  safeBubbles?: readonly string[];
  originalMessages?: readonly string[];
  businessHours?: IndustrialBusinessHoursEvaluation | null;
  directOperatorContext?: {
    citedName?: string | null;
    operatorName?: string | null;
    isOperatorAbsent?: boolean;
    homonymNames?: readonly string[];
  };
  thirdPartyContactContext?: {
    contactName?: string | null;
    phone: string;
  };
  signal?: AbortSignal;
}

export interface RewriteIndustrialReplyOutput {
  messagesToSend: string[];
  shouldEscalateToReview: boolean;
}

const MISSING_FIELD_LABELS: Record<RequiredField, string> = {
  name: "nome completo da pessoa",
  document: "CNPJ ou CPF (ou confirmação da empresa cadastrada)",
  request: "qual equipamento, peça ou demanda o cliente precisa",
  application: "qual produto/aplicação vai processar ou embalar",
  production: "produtividade ou volume aproximado (ex.: unidades/pacotes por hora ou dia)",
};

const rewriteResponseSchema = z.object({
  messagesToSend: z
    .unknown()
    .transform((raw) => {
      const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
      return list
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().slice(0, 1200))
        .filter((item) => item.length > 0)
        .slice(0, 3);
    }),
  shouldEscalateToReview: z
    .unknown()
    .optional()
    .transform((v) => v === true || v === "true"),
});

const singleMessageResponseSchema = z.object({
  message: z
    .unknown()
    .transform((v) => (typeof v === "string" ? v.trim().slice(0, 1200) : "")),
});

const CONSULTATIVE_FIELD_PRIORITY: readonly RequiredField[] = [
  "request",
  "application",
  "production",
  "name",
  "document",
];

export function prioritizeMissingFieldsForConversation(
  missingFields: readonly RequiredField[],
): RequiredField[] {
  const unique = [...new Set(missingFields)];
  return unique.sort((a, b) => {
    const idxA = CONSULTATIVE_FIELD_PRIORITY.indexOf(a);
    const idxB = CONSULTATIVE_FIELD_PRIORITY.indexOf(b);
    const rankA = idxA === -1 ? CONSULTATIVE_FIELD_PRIORITY.length : idxA;
    const rankB = idxB === -1 ? CONSULTATIVE_FIELD_PRIORITY.length : idxB;
    return rankA - rankB;
  });
}

const DIRECT_TRANSFER_FALSE_CRM_CLAIM_PATTERN =
  /(?:j[aá]\s+(?:criei|vinculei)\b|(?:card|negocia[cç][aã]o)\s+(?:j[aá]\s+)?(?:criad[oa]|vinculad[oa]|foi\s+criad[oa]|foi\s+vinculad[oa])|j[aá]\s+coletei\s+tudo|estou\s+validando)/i;

export function buildIndustrialReplyRewritePrompt(input: RewriteIndustrialReplyInput): string {
  const orderedMissingFields = prioritizeMissingFieldsForConversation(input.missingFields || []);
  const missingLabels = orderedMissingFields.map((field) => {
    if (field === "document" && input.knownCompanyToConfirm?.trim()) {
      return `confirmar se a empresa é "${input.knownCompanyToConfirm.trim()}" (ou informar o CNPJ/CPF caso seja outra)`;
    }
    return MISSING_FIELD_LABELS[field] || field;
  });

  const collectedSummary: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.collectedData || {})) {
    if (k.startsWith("_")) continue;
    if (v?.status === "filled" && typeof v.value === "string" && v.value.trim()) {
      collectedSummary[k] = v.value.trim();
    }
  }

  const safeBubblesBlock =
    input.safeBubbles && input.safeBubbles.length > 0
      ? `BALÕES JÁ APROVADOS (incorpore ou preserve eventual resposta técnica/informativa útil que já conste aqui, sem duplicar despedidas):\n${input.safeBubbles.map((b, i) => `${i + 1}. ${b}`).join("\n")}\n`
      : "";

  const shouldIncludeBusinessHours =
    input.rewriteMode === "awaiting_approval" ||
    input.rewriteMode === "direct_operator_transferred" ||
    input.rewriteMode === "direct_operator_not_found" ||
    input.rewriteMode === "direct_operator_out_of_flow" ||
    input.rewriteMode === "collecting_missing_fields";

  const businessHoursSection = shouldIncludeBusinessHours
    ? buildBusinessHoursPromptSection(input.businessHours, {
        context:
          input.rewriteMode === "direct_operator_transferred"
            ? "direct_transfer"
            : input.rewriteMode === "collecting_missing_fields"
              ? "main_triage"
              : "closing_rewrite",
        operatorName:
          input.rewriteMode === "direct_operator_transferred"
            ? input.directOperatorContext?.operatorName || null
            : null,
      })
    : "";

  const businessHoursBlock = businessHoursSection ? `\n${businessHoursSection}\n` : "";

  let objectiveBlock = "";
  switch (input.rewriteMode) {
    case "collecting_missing_fields":
      objectiveBlock = `OBJETIVO DESTE TURNO (COLETA EM ANDAMENTO):
- A resposta anterior prometeu encaminhamento/transferência antes da hora, não fez pergunta pendente ou deixou conector solto enquanto ainda faltam dados: ${missingLabels.join("; ") || "esclarecer a necessidade do cliente"}.
- PRIMEIRO avalie se o cliente está recusando o questionário, disse que não tem/não sabe o dado pedido, disse que os dados JÁ CONSTAM em proposta/orçamento/cadastro existente, já é cliente recorrente pedindo apenas preço/proposta/Pix de modelo conhecido, pediu ligação/contato por telefone ou celular ("poderia me chamar via celular"), ou insistiu em falar apenas com o consultor ou saber apenas uma especificação técnica objetiva:
  * Se SIM: defina \`shouldEscalateToReview: true\`, NÃO insista em perguntar o dado faltante e escreva 1 a 2 balões curtos, educados e naturais confirmando que vai direcionar para a equipe dar continuidade (respeitando obrigatoriamente o status de **EXPEDIENTE HUMANO DA EQUIPE** abaixo se estiver fora do horário comercial ou nos últimos minutos).
  * Se NÃO: defina \`shouldEscalateToReview: false\` e escreva 1 a 2 balões curtos, naturais e contextualizados ao histórico pedindo APENAS o próximo dado faltante (${missingLabels[0] || "o detalhe pendente"}).
- NUNCA comece um balão com conectores órfãos como "Enquanto isso...", "Nesse meio tempo..." ou "Além disso...". Se os balões já aprovados estiverem falando de aplicação/especificação técnica do produto, NUNCA cole uma pergunta abrupta de CNPJ/CPF no 2º balão — mantenha a conversa fluida no mesmo assunto.
- PROIBIDO quando \`shouldEscalateToReview: false\`: NÃO diga "já estou encaminhando", "já direcionei", "já registrei", "vou solicitar proposta" nem "em breve um especialista entrará em contato". Apenas responda com empatia/contexto e faça a pergunta pendente de forma humana.`;
      break;
    case "awaiting_approval":
      objectiveBlock = `OBJETIVO DESTE TURNO (TRIAGEM CONCLUÍDA — ENCAMINHAMENTO ANTES DA APROVAÇÃO SDR):
- Escreva 1 a 2 balões curtos, naturais e contextualizados ao assunto real do cliente confirmando que recebeu tudo e que já está direcionando o atendimento para o nosso especialista / equipe responsável.
- Se o bloco **EXPEDIENTE HUMANO DA EQUIPE** abaixo indicar **FORA DO HORÁRIO COMERCIAL** ou **ÚLTIMOS MINUTOS DE EXPEDIENTE**, é OBRIGATÓRIO incorporar naturalmente o aviso do horário de retorno humano exatamente como orientado lá, sem prometer contato imediato ("agora mesmo" / "em instantes").
- PROIBIDO fazer novas perguntas (não use "?"), PROIBIDO dizer que já criou card no CRM ou transferiu para um nome específico de vendedor, e PROIBIDO usar "Perfeito, já coletei tudo! Estou validando".`;
      break;
    case "direct_operator_transferred": {
      const opName = input.directOperatorContext?.operatorName || "o consultor";
      const absentHint = input.directOperatorContext?.isOperatorAbsent
        ? `\n- Atenção: ${opName} está ausente no momento; mencione com delicadeza que o atendimento ficou direcionado para ${opName} dar continuidade assim que retornar.`
        : "";
      objectiveBlock = `OBJETIVO DESTE TURNO (TRANSFERÊNCIA DIRETA NOMINAL EFETIVADA PARA ${opName}):
- Escreva 1 a 2 balões curtos, naturais e simpáticos confirmando que já deixou o atendimento encaminhado para ${opName}.${absentHint}
- Siga OBRIGATORIAMENTE o bloco **EXPEDIENTE HUMANO DA EQUIPE** abaixo (se estivermos fora do horário comercial ou nos últimos minutos, informe com clareza e naturalidade quando ${opName} dará continuidade — sem prometer resposta imediata).
- OBRIGATÓRIO citar o nome "${opName.split(/\s+/)[0]}".
- PROIBIDO fazer novas perguntas (não use "?") e PROIBIDO mencionar criação de card/CRM.`;
      break;
    }
    case "resolved":
      if (input.subflow === "5B_CURRICULO") {
        objectiveBlock = `OBJETIVO DESTE TURNO (ENVIO DE CURRÍCULO / VAGAS — ENCERRAMENTO INFORMATIVO):
- A pessoa quer enviar currículo ou saber sobre vagas.
- Explique com simpatia em 1 balão curto e natural que ela deve enviar o currículo pelo Sólides usando exatamente o link ${INDUSTRIAL_CURRICULUM_SOLIDES_URL}, assim o nosso RH pode analisar com calma e dar retorno para ela.
- OBRIGATÓRIO incluir exatamente o link ${INDUSTRIAL_CURRICULUM_SOLIDES_URL} no texto.
- PROIBIDO pedir CNPJ, CPF, nome completo ou outros dados, PROIBIDO fazer perguntas ("?") e PROIBIDO dizer que vai transferir pelo chat.`;
      } else if (input.subflow === "5C_COMPRAS") {
        objectiveBlock = `OBJETIVO DESTE TURNO (FORNECEDORES, PRESTADORES DE SERVIÇO, PARCERIAS, TRANSPORTADORAS OU VENDA DE INSUMOS — ENCERRAMENTO INFORMATIVO):
- A pessoa quer oferecer produtos ou serviços (ex.: engenharia, painéis elétricos, CLP, NR-12, manutenção), propor parcerias, agendar visita para falar de parceria/apresentar empresa, oferecer serviços de transportadora ou vender insumos.
- Explique gentilmente em 1 balão curto e natural que não realizamos agendamento ou anotação de visitas por aqui (nem temos acesso à agenda/disponibilidade dos responsáveis) e que a apresentação ou proposta deve ser enviada diretamente para o e-mail do nosso setor responsável: ${INDUSTRIAL_SUPPLIERS_EMAIL}.
- OBRIGATÓRIO incluir exatamente o e-mail ${INDUSTRIAL_SUPPLIERS_EMAIL} no texto.
- PROIBIDO anotar visita/horário, PROIBIDO prometer verificar disponibilidade, PROIBIDO pedir CNPJ, CPF, nome completo ou outros dados, PROIBIDO fazer perguntas ("?") e PROIBIDO dizer que vai transferir pelo chat.`;
      } else if (input.subflow === "3_AT_TERCEIROS") {
        objectiveBlock = `OBJETIVO DESTE TURNO (MANUTENÇÃO / SUPORTE DE EQUIPAMENTO DE TERCEIRO — ENCERRAMENTO CORDIAL E EDUCADO):
- O cliente busca manutenção, reparo, diagnóstico ou suporte técnico para um equipamento de outro fabricante/terceiro (não fornecido por ${input.aiPersona.company}).
- Escreva 1 a 2 balões curtos, **muito educados, acolhedores, empáticos e leves (NUNCA grosseiro, seco ou ríspido)**:
  1) Agradeça cordialmente pelo contato (ou pela foto da etiqueta enviada, se houver);
  2) Explique com gentileza que a nossa Assistência Técnica e os serviços de manutenção atendem exclusivamente equipamentos fornecidos pela ${input.aiPersona.company}, por isso infelizmente não conseguimos prestar suporte técnico ou manutenção em equipamentos de outros fabricantes;
  3) Deixe a porta cordialmente aberta: mencione com leveza que, caso precise consultar alguma peça de reposição/consumível (para verificarmos compatibilidade) ou conhecer uma máquina da ${input.aiPersona.company} no futuro, será um prazer ajudar.
- PROIBIDO pedir nome completo, CNPJ, CPF ou outros dados, PROIBIDO fazer perguntas ("?") e PROIBIDO dizer que vai encaminhar ou transferir para técnicos/Assistência Técnica.`;
      } else {
        objectiveBlock = `OBJETIVO DESTE TURNO (ENCERRAMENTO LIMPO SEM TRANSFERÊNCIA):
- O cliente encerrou, desistiu, informou que já comprou ou tratou de assunto informativo (currículo/fornecedor).
- Escreva 1 balão curto, cordial e contextualizado encerrando o atendimento com educação.
- PROIBIDO prometer encaminhamento/transferência para equipe ou especialista e PROIBIDO pedir novos dados.`;
      }
      break;
    case "direct_operator_absent":
      objectiveBlock = `OBJETIVO DESTE TURNO (OPERADOR CITADO AUSENTE):
- O cliente pediu para falar com ${input.directOperatorContext?.operatorName || "o consultor"}, que está ausente no momento.
- Escreva 1 a 2 balões curtos e naturais avisando que ${input.directOperatorContext?.operatorName || "esse consultor"} está ausente agora e PERGUNTANDO se o cliente prefere falar com outro consultor da equipe agora ou aguardar o retorno.`;
      break;
    case "direct_operator_offer":
      objectiveBlock = `OBJETIVO DESTE TURNO (OFERECER TRANSFERÊNCIA NOMINAL):
- O cliente mencionou que estava conversando com ${input.directOperatorContext?.operatorName || "um consultor"}.
- Escreva 1 balão curto e natural perguntando se gostaria de ser transferido para ${input.directOperatorContext?.operatorName || "esse consultor"} continuar de onde pararam (sem fazer questionário de triagem).`;
      break;
    case "direct_operator_not_found":
      objectiveBlock = `OBJETIVO DESTE TURNO (NOME CITADO NÃO LOCALIZADO — PARADA SEGURA):
- O cliente pediu para falar com "${input.directOperatorContext?.citedName || "essa pessoa"}", mas esse nome não consta na lista de operadores ativos.
- Escreva 1 balão curto, simpático e natural avisando que não localizou esse nome diretamente aqui, mas que já está acionando a equipe para localizar e encaminhar certinho (se o bloco **EXPEDIENTE HUMANO DA EQUIPE** abaixo indicar fora do horário ou transição, incorpore o aviso do próximo retorno humano).
- PROIBIDO fazer perguntas (não use "?"), PROIBIDO dizer "já estou transferindo para ${input.directOperatorContext?.citedName || "essa pessoa"}" e PROIBIDO prometer que "${input.directOperatorContext?.citedName || "essa pessoa"}" será notificado(a), avisado(a) ou vai retornar.`;
      break;
    case "direct_operator_out_of_flow":
      objectiveBlock = `OBJETIVO DESTE TURNO (OPERADOR CITADO FORA DA ESCALA AUTOMÁTICA — REVISÃO HUMANA):
- O cliente pediu para falar com "${input.directOperatorContext?.operatorName || input.directOperatorContext?.citedName || "esse consultor"}", mas essa pessoa não está na escala automática de recebimento no momento.
- Escreva 1 a 2 balões curtos, educados e naturais informando que já está direcionando o atendimento para a nossa equipe dar continuidade (e verificar a melhor forma de atender com o setor responsável), respeitando o bloco **EXPEDIENTE HUMANO DA EQUIPE** abaixo se estiver fora do horário.
- PROIBIDO dizer que "${input.directOperatorContext?.operatorName || "essa pessoa"}" está disponível agora, PROIBIDO dizer que "${input.directOperatorContext?.operatorName || "essa pessoa"}" será notificado(a) ou vai atender/retornar, PROIBIDO prometer transferência direta para esse nome e PROIBIDO fazer novas perguntas (não use "?").`;
      break;
    case "direct_operator_homonym":
      objectiveBlock = `OBJETIVO DESTE TURNO (DESAMBIGUAÇÃO DE HOMÔNIMOS):
- Há mais de uma pessoa com o nome citado na equipe: ${(input.directOperatorContext?.homonymNames || []).join(", ") || "mais de um atendente"}.
- Escreva 1 a 2 balões curtos e naturais perguntando com qual deles o cliente gostaria de falar.`;
      break;
    case "third_party_contact_referral": {
      const refName = input.thirdPartyContactContext?.contactName;
      const refPhone = input.thirdPartyContactContext?.phone || "";
      const refLabel = refName ? `${refName} (${refPhone})` : refPhone || "o contato informado";
      objectiveBlock = `OBJETIVO DESTE TURNO (CONTATO DE TERCEIRO / COMPRADOR INDICADO):
- O cliente encaminhou o contato de outra pessoa/comprador para prosseguir com o atendimento: ${refLabel}.
- Escreva 1 a 2 balões curtos, educados e naturais agradecendo pelo contato enviado e informando com transparência que já encaminhou os dados para a nossa equipe comercial entrar em contato diretamente com ${refName || "essa pessoa"}.
- Se o bloco **EXPEDIENTE HUMANO DA EQUIPE** abaixo indicar FORA DO HORÁRIO COMERCIAL ou ÚLTIMOS MINUTOS DE EXPEDIENTE, mencione o horário de retorno de forma natural.
- PROIBIDO prometer que VOCÊ ("eu vou entrar em contato / vou chamar") vai chamar esse número — diga sempre que **nossa equipe / nosso especialista** entrará em contato.
- PROIBIDO pedir nome, empresa ou CNPJ de quem encaminhou o contato e PROIBIDO fazer perguntas pendentes (não use "?").`;
      break;
    }
  }

  return `Você é ${input.aiPersona.name}, assistente virtual de ${input.aiPersona.company}. Tom: ${input.aiPersona.tone}.
Escreva respostas 100% naturais, curtas e humanas em português (estilo WhatsApp profissional, sem clichês robóticos, sem repetir "Entendido, [Nome]." e sem se reapresentar).
REGRA INVIOLÁVEL DE MÍDIA: Você NÃO consegue anexar/enviar arquivos PDF, manuais ou catálogos em anexo por texto. NUNCA escreva "📄 Documento: ...", "[MEDIA:document]..." nem diga "estou enviando o manual em PDF" / "segue o arquivo em anexo" — se o assunto envolver manual em PDF, informe com transparência que nossa equipe envia o arquivo PDF completo e ajude no texto com as informações disponíveis.
REGRA INVIOLÁVEL DE VISITAS E DISPONIBILIDADE: Você NÃO agenda, NÃO anota e NÃO combina visitas (presenciais, técnicas, comerciais ou de parceria) e NÃO tem acesso à agenda nem conhecimento sobre a disponibilidade de nenhum colaborador, responsável técnico, engenharia ou showroom. NUNCA pergunte melhor horário para visita, NUNCA diga "Anotado: [dia/horário]" e NUNCA diga "vou verificar a disponibilidade". Se for fornecedor, prestador de serviço ou parceria (5C_COMPRAS), direcione sempre para ${INDUSTRIAL_SUPPLIERS_EMAIL}; se for cliente real, deixe claro que você não anota visitas nem acessa a disponibilidade da agenda (somente a equipe humana verifica disponibilidade e combina visitas) e prossiga a triagem/encaminhamento normalmente.
REGRA DE CLAREZA: NUNCA inicie uma frase com pronome solto sem sujeito (ex.: "Ele dará andamento...") sem antes citar quem é ("nosso especialista comercial dará andamento...").

${objectiveBlock}
${businessHoursBlock}
DADOS JÁ COLETADOS:
${JSON.stringify(collectedSummary)}

${safeBubblesBlock}HISTÓRICO RECENTE:
${input.conversationHistoryText.slice(-2400)}

ÚLTIMA MENSAGEM DO CLIENTE:
${input.batchSummary.slice(-1000)}

Retorne EXCLUSIVAMENTE JSON válido:
{
  "messagesToSend": ["balão 1", "balão 2 opcional"],
  "shouldEscalateToReview": false
}`;
}

export function sanitizeRewrittenIndustrialMessages(
  rewriteMode: IndustrialReplyRewriteMode,
  rawMessages: readonly string[],
  shouldEscalateToReview: boolean,
  subflow?: string | null,
  citedOperatorNames?: readonly (string | null | undefined)[],
): string[] {
  const cleaned = rawMessages
    .map((m) => String(m || "").trim())
    .filter(
      (m) =>
        Boolean(m) &&
        !isFakeDocumentAttachmentBubble(m) &&
        !claimsSendingDocumentFile(m) &&
        !claimsVisitSchedulingOrAvailability(m),
    );

  const isCurriculum = subflow === "5B_CURRICULO";
  const isSuppliers = subflow === "5C_COMPRAS";
  const isThirdPartyMaintenance = subflow === "3_AT_TERCEIROS";

  const sanitized =
    rewriteMode === "collecting_missing_fields" && !shouldEscalateToReview
      ? cleaned.filter((m) => !isPrematureIndustrialHandoffBubble(m))
      : rewriteMode === "awaiting_approval" ||
          rewriteMode === "direct_operator_not_found" ||
          rewriteMode === "direct_operator_out_of_flow" ||
          rewriteMode === "third_party_contact_referral"
        ? cleaned.filter(
            (m) =>
              !isPendingTriageQuestionBubble(m) &&
              !INDUSTRIAL_FALSE_SYSTEM_CLAIM_PATTERN.test(m) &&
              (rewriteMode !== "third_party_contact_referral" || !claimsBotWillContactThirdParty([m])) &&
              ((rewriteMode !== "direct_operator_not_found" &&
                rewriteMode !== "direct_operator_out_of_flow") ||
                !claimsOutOfFlowNominalOperatorPromise([m], citedOperatorNames)),
          )
        : rewriteMode === "direct_operator_transferred"
          ? cleaned.filter(
              (m) =>
                !isPendingTriageQuestionBubble(m) &&
                !DIRECT_TRANSFER_FALSE_CRM_CLAIM_PATTERN.test(m),
            )
          : rewriteMode === "resolved"
            ? cleaned.filter((m) => {
                if (INDUSTRIAL_FALSE_SYSTEM_CLAIM_PATTERN.test(m)) return false;
                if (isThirdPartyMaintenance && isPendingTriageQuestionBubble(m)) return false;
                if (isCurriculum && /grupotecfag\.vagas\.solides\.com\.br/i.test(m)) return true;
                if (isSuppliers && /adm@tecfag\.com\.br/i.test(m)) return true;
                return !isPrematureIndustrialHandoffBubble(m);
              })
            : cleaned;

  if (
    sanitized.length > 0 &&
    /^(?:enquanto\s+isso|nesse\s+meio\s+tempo)[,:\-–—\s]+/i.test(sanitized[0])
  ) {
    const [first, ...rest] = sanitized;
    return [stripLeadingOrphanAnaphoricConnector(first), ...rest];
  }
  return sanitized;
}

/**
 * Reescrita contextual 100% via Google Vertex AI (Gemini 2.5 Flash) — substitui
 * definitivamente qualquer fallback de texto pronto/robótico na triagem do Fagner.
 */
export async function rewriteIndustrialReplyWithGemini(
  input: RewriteIndustrialReplyInput,
): Promise<RewriteIndustrialReplyOutput | null> {
  if (!vertexAi.isReady()) return null;

  try {
    const prompt = buildIndustrialReplyRewritePrompt(input);
    const raw = await vertexAi.generateStructuredJson<unknown>(
      prompt,
      "gemini-2.5-flash",
      input.signal,
      {
        tenantId: input.tenantId,
        feature: "sdr_agent",
        generationConfig: {
          thinkingBudget: 0,
        },
        metadata: {
          conversationId: input.conversationId,
          rewriteMode: input.rewriteMode,
        },
      },
    );

    const parsed = rewriteResponseSchema.safeParse(raw);
    if (!parsed.success || parsed.data.messagesToSend.length === 0) {
      return null;
    }

    const shouldEscalate =
      input.rewriteMode === "collecting_missing_fields" && parsed.data.shouldEscalateToReview;
    const sanitized = sanitizeRewrittenIndustrialMessages(
      input.rewriteMode,
      parsed.data.messagesToSend,
      shouldEscalate,
      input.subflow,
      [input.directOperatorContext?.operatorName, input.directOperatorContext?.citedName],
    );

    if (sanitized.length === 0) return null;

    return {
      messagesToSend: sanitized,
      shouldEscalateToReview: shouldEscalate,
    };
  } catch (err: any) {
    console.warn(
      `[IndustrialReplyRewriter] Falha ao reescrever resposta via Gemini (${input.rewriteMode}, conversa ${input.conversationId}):`,
      err?.message || err,
    );
    return null;
  }
}

/**
 * Composição contextual via Vertex AI para confirmação de transferência (aprovação manual SDR
 * ou recovery) considerando o expediente humano real e feriados do tenant.
 */
export async function composeIndustrialTransferNoticeWithGemini(params: {
  tenantId: string;
  conversationId: string;
  aiPersona: AiPersona;
  operatorName: string;
  isOperatorAbsent?: boolean;
  isDirectOperatorTransfer?: boolean;
  clientName?: string | null;
  targetFunnel?: string | null;
  businessHours: IndustrialBusinessHoursEvaluation;
  signal?: AbortSignal;
}): Promise<string> {
  const fallback = buildFallbackIndustrialBusinessHoursClosing(params.businessHours, {
    operatorName: params.operatorName,
    isOperatorAbsent: params.isOperatorAbsent,
    mode: "transferred",
  });

  if (!vertexAi.isReady()) return fallback;

  const firstName = params.operatorName.trim().split(/\s+/)[0] || params.operatorName;
  const businessHoursSection = buildBusinessHoursPromptSection(params.businessHours, {
    context: "direct_transfer",
    operatorName: params.operatorName,
  });

  const prompt = `Você é ${params.aiPersona.name}, assistente virtual de ${params.aiPersona.company}. Tom: ${params.aiPersona.tone}.
Escreva UMA única mensagem curta, cordial e natural (estilo WhatsApp profissional, sem perguntas "?", sem se reapresentar e sem mencionar card/CRM) confirmando ao cliente que o atendimento foi encaminhado para ${firstName}${params.targetFunnel ? ` (${params.targetFunnel})` : ""}.
${params.isOperatorAbsent ? `- Atenção: ${firstName} está ausente no momento; avise com delicadeza que assim que retornar dará continuidade.\n` : ""}${params.clientName ? `- Cliente: ${params.clientName}\n` : ""}
${businessHoursSection}

Retorne EXCLUSIVAMENTE JSON válido:
{
  "message": "texto natural aqui"
}`;

  try {
    const raw = await vertexAi.generateStructuredJson<unknown>(
      prompt,
      "gemini-2.5-flash",
      params.signal,
      {
        tenantId: params.tenantId,
        feature: "sdr_agent",
        generationConfig: { thinkingBudget: 0 },
        metadata: {
          conversationId: params.conversationId,
          composeMode: "manual_approval_or_transfer_notice",
          businessHoursStatus: params.businessHours.status,
        },
      },
    );
    const parsed = singleMessageResponseSchema.safeParse(raw);
    const text = parsed.success ? parsed.data.message : "";
    if (
      text &&
      !text.includes("?") &&
      !DIRECT_TRANSFER_FALSE_CRM_CLAIM_PATTERN.test(text) &&
      text.toLocaleLowerCase("pt-BR").includes(firstName.toLocaleLowerCase("pt-BR")) &&
      messagesCoverIndustrialBusinessHoursNotice([text], params.businessHours)
    ) {
      return text;
    }
    return fallback;
  } catch (err: any) {
    console.warn(
      `[IndustrialReplyRewriter] Falha ao compor confirmação de transferência via Gemini (${params.conversationId}):`,
      err?.message || err,
    );
    return fallback;
  }
}

/**
 * Composição contextual via Vertex AI para o encerramento da ponte Site → WhatsApp
 * respeitando o expediente humano real e feriados.
 */
export async function composeIndustrialSiteClosingWithGemini(params: {
  tenantId: string;
  conversationId: string;
  aiPersona: AiPersona;
  clientName?: string | null;
  hasActiveHuman?: boolean;
  businessHours: IndustrialBusinessHoursEvaluation;
  fallbackText: string;
  signal?: AbortSignal;
}): Promise<string> {
  if (!vertexAi.isReady()) return params.fallbackText;

  const businessHoursSection = buildBusinessHoursPromptSection(params.businessHours, {
    context: "closing_rewrite",
  });

  const channelAction = params.hasActiveHuman
    ? "você já reuniu as informações da triagem no site e repassou tudo no atendimento que o cliente já tem aberto no WhatsApp para dar continuidade por lá"
    : "você já reuniu as informações da triagem no site e você mesmo acabou de chamar o cliente no WhatsApp dele para dar continuidade por lá";

  const prompt = `Você é ${params.aiPersona.name}, assistente virtual de ${params.aiPersona.company}. Tom: ${params.aiPersona.tone}.
Escreva UMA única mensagem curta, simpática e natural em 1ª pessoa para encerrar o chat do site informando que ${channelAction}.
${params.clientName ? `- Nome do cliente (use apenas o primeiro nome se for um nome real de pessoa): ${params.clientName}\n` : ""}
${businessHoursSection}
- OBRIGATÓRIO mencionar "WhatsApp" e manter a fala em 1ª pessoa ("eu mesmo acabei de te chamar no seu WhatsApp" ou "repassei tudo no seu atendimento no WhatsApp").
- PROIBIDO fazer perguntas ("?") e PROIBIDO mencionar card/CRM.

Retorne EXCLUSIVAMENTE JSON válido:
{
  "message": "texto natural aqui"
}`;

  try {
    const raw = await vertexAi.generateStructuredJson<unknown>(
      prompt,
      "gemini-2.5-flash",
      params.signal,
      {
        tenantId: params.tenantId,
        feature: "sdr_agent",
        generationConfig: { thinkingBudget: 0 },
        metadata: {
          conversationId: params.conversationId,
          composeMode: "site_to_whatsapp_closing",
          businessHoursStatus: params.businessHours.status,
        },
      },
    );
    const parsed = singleMessageResponseSchema.safeParse(raw);
    const text = parsed.success ? parsed.data.message : "";
    if (
      text &&
      !text.includes("?") &&
      /whatsapp/i.test(text) &&
      !INDUSTRIAL_FALSE_SYSTEM_CLAIM_PATTERN.test(text) &&
      messagesCoverIndustrialBusinessHoursNotice([text], params.businessHours)
    ) {
      return text;
    }
    return params.fallbackText;
  } catch (err: any) {
    console.warn(
      `[IndustrialReplyRewriter] Falha ao compor despedida Site→WhatsApp via Gemini (${params.conversationId}):`,
      err?.message || err,
    );
    return params.fallbackText;
  }
}

/**
 * Composição contextual via Vertex AI para a confirmação pós-template na ponte Site → WhatsApp
 * quando o cliente responde no WhatsApp estando em `awaiting_approval`.
 */
export async function composeIndustrialSiteBridgeAckWithGemini(params: {
  tenantId: string;
  conversationId: string;
  aiPersona: AiPersona;
  clientReplyText?: string | null;
  businessHours: IndustrialBusinessHoursEvaluation;
  signal?: AbortSignal;
}): Promise<string> {
  const fallback = buildFallbackIndustrialBusinessHoursClosing(params.businessHours, {
    mode: "site_bridge_ack",
  });

  if (!vertexAi.isReady()) return fallback;

  const businessHoursSection = buildBusinessHoursPromptSection(params.businessHours, {
    context: "closing_rewrite",
  });

  const prompt = `Você é ${params.aiPersona.name}, assistente virtual de ${params.aiPersona.company}. Tom: ${params.aiPersona.tone}.
O cliente acabou de concluir a triagem no site e confirmou por aqui no WhatsApp que podemos continuar neste número${params.clientReplyText ? ` (mensagem recebida: "${params.clientReplyText.slice(0, 200)}")` : ""}.
Escreva UMA única confirmação curta, cordial e natural (sem perguntas "?", sem se reapresentar e sem mencionar card/CRM) confirmando que recebeu o retorno dele, que a equipe já está com todos os detalhes da triagem do site e orientando corretamente o retorno humano conforme o expediente abaixo.

${businessHoursSection}

Retorne EXCLUSIVAMENTE JSON válido:
{
  "message": "texto natural aqui"
}`;

  try {
    const raw = await vertexAi.generateStructuredJson<unknown>(
      prompt,
      "gemini-2.5-flash",
      params.signal,
      {
        tenantId: params.tenantId,
        feature: "sdr_agent",
        generationConfig: { thinkingBudget: 0 },
        metadata: {
          conversationId: params.conversationId,
          composeMode: "site_bridge_post_template_ack",
          businessHoursStatus: params.businessHours.status,
        },
      },
    );
    const parsed = singleMessageResponseSchema.safeParse(raw);
    const text = parsed.success ? parsed.data.message : "";
    if (
      text &&
      !text.includes("?") &&
      !INDUSTRIAL_FALSE_SYSTEM_CLAIM_PATTERN.test(text) &&
      messagesCoverIndustrialBusinessHoursNotice([text], params.businessHours)
    ) {
      return text;
    }
    return fallback;
  } catch (err: any) {
    console.warn(
      `[IndustrialReplyRewriter] Falha ao compor ack pós-template Site→WhatsApp via Gemini (${params.conversationId}):`,
      err?.message || err,
    );
    return fallback;
  }
}
