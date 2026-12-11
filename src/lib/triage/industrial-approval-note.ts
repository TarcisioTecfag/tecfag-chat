import crypto from "node:crypto";
import { and, desc, eq, gte, ne } from "drizzle-orm";
import { z } from "zod";
import { crmConversationDeals, crmDealActivities, messages } from "../../db/schema";
import { getAiPersona } from "../ai-persona";
import { SessionManager } from "../baileys/session-manager";
import { vertexAi } from "../vertex-ai";
import type { MachineDecision } from "./industrial-decisor";
import {
  INDUSTRIAL_REVIEW_FUNNEL,
  normalizeIndustrialFunnel,
  normalizeTriageText,
  type CollectedFields,
  type IndustrialRoute,
} from "./industrial-policy";
import type { IndustrialDatabase } from "./industrial-rodizio-store";
import type { PendingApprovalSuggestion } from "./industrial-approval-store";

export type ApprovalOperatorSelectionBasis =
  "direct_request" | "rodizio_sector" | "rodizio_funnel" | "sector_fallback" | "none";

export interface IndustrialApprovalNoteMessage {
  senderType: string;
  senderName?: string | null;
  content?: string | null;
  mediaInterpretation?: string | null;
  sentAt?: Date | string | null;
}

export interface IndustrialApprovalNoteInput {
  tenantId: string;
  conversationId: string;
  cycle: string;
  suggestion: PendingApprovalSuggestion;
  collectedData: CollectedFields;
  route: IndustrialRoute;
  machineDecision?: MachineDecision | null;
  escalationReason?: string | null;
  escalationDetail?: string | null;
  sourceChannel?: "whatsapp" | "site" | "site_to_whatsapp";
  cycleMessages?: IndustrialApprovalNoteMessage[];
  sentAt?: Date;
}

export interface IndustrialApprovalNoteSections {
  conversationSummary: string;
  requestedMachineOrSituation: string;
  applicationContext: string | null;
  productionVolume: string | null;
  sectorLabel: string;
  sectorJustification: string;
  personLabel: string;
  personJustification: string;
  showSubcategory: boolean;
  subcategoryLabel: string | null;
  subcategoryJustification: string | null;
}

export interface IndustrialApprovalNoteResult {
  created: boolean;
  noteId: string | null;
  content: string | null;
  usedAi: boolean;
  skippedReason?: string;
}

export interface IndustrialApprovalNoteDeps {
  generateSummaryJson?: (params: {
    prompt: string;
    tenantId: string;
    conversationId: string;
    signal?: AbortSignal;
  }) => Promise<unknown>;
  notifyPublic?: (tenantId: string, event: Record<string, unknown>) => void;
  disableAi?: boolean;
}

const NON_COMMERCIAL_SUBFLOWS = new Set([
  "PECAS",
  "3_AT",
  "2A_BOLETO",
  "2B_NF",
  "2C_OUTROS",
  "4A_RASTREAR",
  "4B_NF",
  "POS_VENDA",
  "5B_CURRICULO",
  "5C_COMPRAS",
  "3_AT_TERCEIROS",
]);

const SUBFLOW_DESCRIPTIONS: Record<string, string> = {
  MAQUINAS: "compra/orçamento de máquina (linha comercial)",
  PERSONNALITE: "projeto ou equipamento industrial de maior porte (linha Personnalité)",
  PECAS: "compra ou reposição de peças/insumos",
  "3_AT": "assistência técnica / suporte em equipamento",
  "2A_BOLETO": "solicitação financeira relacionada a boleto/pagamento",
  "2B_NF": "solicitação financeira relacionada a nota fiscal",
  "2C_OUTROS": "demanda financeira geral",
  "4A_RASTREAR": "rastreamento / status de entrega de pedido",
  "4B_NF": "nota fiscal de pedido em pós-venda",
  POS_VENDA: "atendimento de pós-venda / acompanhamento de pedido",
  "5A_CLIENTE": "triagem encaminhada para análise e revisão humana",
};

const ESCALATION_REASON_LABELS: Record<string, string> = {
  meta_24h_window_closed: "janela de 24h da Meta encerrada (necessário template ou contato humano)",
  delivery_failed_or_unknown: "falha ou incerteza na entrega automática da resposta ao cliente",
  stuck_ready_without_approval: "triagem pronta recuperada automaticamente para análise humana",
  third_party_contact_referral:
    "cliente indicou contato de terceiro/responsável para dar continuidade",
  site_partial_abandonment: "abandono parcial no chat do site com dados parciais resgatados",
  recovery_max_attempts_exhausted: "limite de tentativas automáticas de recuperação atingido",
  invalid_ai_output: "necessidade de validação humana após resposta inconclusiva",
};

const MACHINE_REASON_TRANSLATIONS: Record<string, string> = {
  no_category_match:
    "o equipamento citado não correspondeu com certeza a uma categoria específica do catálogo",
  no_catalog_match: "não houve correspondência determinística segura no catálogo configurado",
  ambiguous_line_conflict:
    "há modelos compatíveis tanto na linha Semi quanto na linha Personnalité, exigindo definição comercial",
  category_conflict:
    "foram citadas múltiplas categorias distintas de máquinas na mesma solicitação",
  resale_or_tender: "demanda identificada como revenda ou licitação, exigindo validação comercial",
  not_offered: "o item solicitado não consta no portfólio de máquinas ofertadas",
  catalog_line_confirmed_model_tbd:
    "a linha comercial foi confirmada pelo perfil/catálogo, com seleção do modelo exato a cargo do consultor",
  exact_catalog_match: "modelo identificado diretamente no catálogo oficial",
  exact_catalog_line: "linha comercial confirmada diretamente pelo catálogo oficial",
};

const aiSummarySchema = z.object({
  conversationSummary: z.string().trim().min(12).max(1200).optional(),
  requestedMachineOrSituation: z.string().trim().min(3).max(400).optional(),
  sectorJustification: z.string().trim().min(10).max(500).optional(),
  personJustification: z.string().trim().min(10).max(400).optional(),
  subcategoryJustification: z.string().trim().min(8).max(500).nullable().optional(),
});

export function deterministicIndustrialApprovalNoteId(
  tenantId: string,
  conversationId: string,
  cycle: string,
): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${tenantId}:${conversationId}:${cycle}:fagner-approval-note`)
    .digest("hex")
    .slice(0, 32);
  return `note-fappr-${hash}`;
}

function cleanText(raw: unknown, maxLen = 400): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLen);
}

function cleanInlineSentence(raw: unknown, maxLen = 420): string {
  return cleanText(raw, maxLen)
    .replace(/^#+\s*/gm, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\n+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function extractField(
  data: CollectedFields | Record<string, unknown> | null | undefined,
  ...keys: string[]
): string | null {
  if (!data || typeof data !== "object") return null;
  for (const key of keys) {
    const entry = (data as Record<string, unknown>)[key];
    const objEntry =
      entry && typeof entry === "object" ? (entry as { value?: unknown; status?: unknown }) : null;
    const rawVal =
      typeof entry === "string"
        ? entry
        : objEntry && typeof objEntry.value === "string"
          ? objEntry.value
          : "";
    const trimmed = rawVal.trim();
    if (!trimmed) continue;
    const norm = normalizeTriageText(trimmed);
    if (
      !norm ||
      /^(?:aguardando.*|nao informado|nao informada|n\/a|nenhum|nenhuma|null|undefined)$/i.test(
        norm,
      )
    ) {
      continue;
    }
    if (objEntry && objEntry.status === "pending" && /^aguardando/i.test(trimmed)) {
      continue;
    }
    return trimmed;
  }
  return null;
}

function formatReadableMessageSnippet(msg: IndustrialApprovalNoteMessage): string {
  const raw = cleanText(msg.content || "", 500);
  const interp = cleanText(msg.mediaInterpretation || "", 350);
  if (!raw && !interp) return "";

  const mediaMatch = raw.match(/^\[MEDIA:([a-z0-9]+)\][^:\n]*(?::([^\n]*))?(?:\n([\s\S]*))?$/i);
  if (mediaMatch) {
    const kind = mediaMatch[1].toLowerCase();
    const fileName = (mediaMatch[2] || "").trim();
    const caption = (mediaMatch[3] || "").trim();
    const kindLabel =
      kind === "audio"
        ? "Áudio"
        : kind === "image"
          ? "Imagem"
          : kind === "video"
            ? "Vídeo"
            : kind === "document"
              ? fileName
                ? `Documento (${fileName})`
                : "Documento"
              : "Mídia";
    const detail = [caption, interp].filter(Boolean).join(" — ");
    return detail ? `[${kindLabel}: ${detail.slice(0, 260)}]` : `[${kindLabel} enviado]`;
  }

  if (/^\[(?:LOCAL_MEDIA|SEND_IMAGE):/i.test(raw)) {
    return interp ? `[Mídia: ${interp.slice(0, 260)}]` : "[Imagem/mídia enviada]";
  }

  return interp && raw.length < 40 ? `${raw} [${interp.slice(0, 200)}]` : raw;
}

export function isCommercialSubcategoryApplicable(params: {
  suggestion: PendingApprovalSuggestion;
  route: IndustrialRoute;
  machineDecision?: MachineDecision | null;
}): boolean {
  const { suggestion, route, machineDecision } = params;
  const subflow = (suggestion.subflow || route.subflow || "").toUpperCase();
  if (suggestion.suggestedSemiPersonnalite) return true;
  if (subflow === "MAQUINAS" || subflow === "PERSONNALITE") return true;
  if (suggestion.destinationKey === "MAQUINAS" || suggestion.destinationKey === "PERSONNALITE") {
    return true;
  }
  if (machineDecision && (machineDecision.line || machineDecision.status)) {
    return !NON_COMMERCIAL_SUBFLOWS.has(subflow);
  }
  const normFunnel = normalizeTriageText(
    normalizeIndustrialFunnel(suggestion.targetFunnel || route.targetFunnel || ""),
  );
  if (
    normFunnel === "maquinas" ||
    normFunnel.includes("personnalite") ||
    normFunnel.includes("personalite")
  ) {
    return true;
  }
  return false;
}

function translateMachineReason(rawReason: string | null | undefined): string | null {
  const trimmed = cleanInlineSentence(rawReason || "", 260);
  if (!trimmed) return null;
  if (Object.hasOwn(MACHINE_REASON_TRANSLATIONS, trimmed)) {
    return MACHINE_REASON_TRANSLATIONS[trimmed];
  }
  // Código snake_case interno desconhecido: não vazar identificador cru
  if (/^[a-z0-9_]+$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function resolveSectorLabel(suggestion: PendingApprovalSuggestion, route: IndustrialRoute): string {
  const sector = cleanInlineSentence(suggestion.suggestedSectorName || "", 120);
  const funnel = cleanInlineSentence(suggestion.targetFunnel || route.targetFunnel || "", 120);
  if (sector && funnel) {
    if (normalizeTriageText(sector) === normalizeTriageText(funnel)) return sector;
    return `${sector} (${funnel})`;
  }
  return sector || funnel || INDUSTRIAL_REVIEW_FUNNEL;
}

function resolveSubcategoryLabel(
  suggestion: PendingApprovalSuggestion,
  machineDecision?: MachineDecision | null,
): string {
  if (suggestion.suggestedSemiPersonnalite) return suggestion.suggestedSemiPersonnalite;
  if (machineDecision?.line === "PERSONNALITE") return "Personnalité";
  if (machineDecision?.line === "SEMI-INDUSTRIAL") return "Semi";
  if (suggestion.subflow === "PERSONNALITE") return "Personnalité";
  if (suggestion.subflow === "MAQUINAS" && !suggestion.needsReview) return "Semi";
  return "Indefinida (revisão humana)";
}

function formatBrlCurrency(amount: number): string {
  try {
    return amount.toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
      maximumFractionDigits: 0,
    });
  } catch {
    return `R$ ${Math.round(amount)}`;
  }
}

export function buildDeterministicApprovalNoteSections(
  input: IndustrialApprovalNoteInput,
  personaName: string,
): IndustrialApprovalNoteSections {
  const { suggestion, collectedData, route, machineDecision } = input;
  const subflow = (suggestion.subflow || route.subflow || "").toUpperCase();
  const showSubcategory = isCommercialSubcategoryApplicable({
    suggestion,
    route,
    machineDecision,
  });

  const clientName =
    extractField(collectedData, "NOME COMPLETO") ||
    cleanInlineSentence(suggestion.clientName || "", 120) ||
    "Cliente";
  const companyName =
    extractField(collectedData, "EMPRESA") ||
    (suggestion.companyName && !/n[aã]o informad/i.test(suggestion.companyName)
      ? cleanInlineSentence(suggestion.companyName, 140)
      : null);
  const documentVal = extractField(collectedData, "CNPJ OU CPF", "CNPJ", "CPF");
  const machineOrInterest =
    cleanInlineSentence(suggestion.suggestedMachineOfInterest || "", 240) ||
    extractField(
      collectedData,
      "MÁQUINA DE INTERESSE",
      "MAQUINA DE INTERESSE",
      "MÁQUINA / PEÇA / INTERESSE",
      "MODELO DA MÁQUINA",
      "PRODUTO DE INTERESSE",
    );
  const requestText = extractField(collectedData, "SOLICITAÇÃO");
  const orderNumber = extractField(collectedData, "NÚMERO DO PEDIDO");
  const applicationContext = extractField(collectedData, "RAMO / O QUE EMBALA");
  const productionVolume = extractField(collectedData, "VOLUME / PRODUÇÃO");

  const clientMsgs = (input.cycleMessages || [])
    .filter((m) => m.senderType === "client")
    .map(formatReadableMessageSnippet)
    .filter(Boolean);

  // 1. Máquina ou situação solicitada
  let requestedMachineOrSituation = "";
  if (showSubcategory) {
    requestedMachineOrSituation =
      machineOrInterest ||
      requestText ||
      clientMsgs[0]?.slice(0, 220) ||
      "Interesse comercial em equipamento (detalhes no histórico da conversa)";
  } else {
    const parts: string[] = [];
    if (requestText) parts.push(requestText);
    if (
      machineOrInterest &&
      (!requestText ||
        !normalizeTriageText(requestText).includes(normalizeTriageText(machineOrInterest)))
    ) {
      parts.push(machineOrInterest);
    }
    if (
      orderNumber &&
      !parts.some((p) => normalizeTriageText(p).includes(normalizeTriageText(orderNumber)))
    ) {
      parts.push(`Pedido ${orderNumber}`);
    }
    requestedMachineOrSituation =
      parts.join(" · ") ||
      SUBFLOW_DESCRIPTIONS[subflow] ||
      clientMsgs[0]?.slice(0, 220) ||
      "Solicitação registrada na triagem (verificar histórico)";
  }

  // 2. Resumo do que foi conversado
  const summaryParts: string[] = [];
  const channelText =
    input.sourceChannel === "site_to_whatsapp"
      ? "iniciada no chat do Site e migrada para o WhatsApp"
      : input.sourceChannel === "site"
        ? "realizada pelo chat do Site"
        : "realizada pelo WhatsApp";

  const identityParts = [
    clientName,
    companyName ? `da empresa ${companyName}` : null,
    documentVal ? `doc. ${documentVal}` : null,
  ].filter(Boolean);

  summaryParts.push(
    `Triagem ${channelText} com ${identityParts.join(", ")}, tratando de ${requestedMachineOrSituation}.`,
  );

  if (applicationContext || productionVolume) {
    const ctxBits = [
      applicationContext ? `aplicação/produto: ${applicationContext}` : null,
      productionVolume ? `volume informado: ${productionVolume}` : null,
    ].filter(Boolean);
    summaryParts.push(`Na qualificação, informou ${ctxBits.join(" e ")}.`);
  }

  if (clientMsgs.length > 0) {
    const highlights = clientMsgs
      .filter((snippet) => snippet.length >= 4)
      .slice(-3)
      .map((s) => `"${s.slice(0, 140)}${s.length > 140 ? "…" : ""}"`);
    if (highlights.length > 0 && summaryParts.join(" ").length < 240) {
      summaryParts.push(`Principais relatos do cliente: ${highlights.join(" / ")}.`);
    }
  }

  if (suggestion.partialAbandonment) {
    summaryParts.push(
      "O visitante não concluiu todas as etapas no chat, então a triagem foi resgatada com os dados parciais para acompanhamento humano.",
    );
  } else if (input.escalationReason) {
    const escLabel =
      ESCALATION_REASON_LABELS[input.escalationReason] ||
      cleanInlineSentence(input.escalationDetail || input.escalationReason, 180);
    summaryParts.push(`A triagem foi direcionada para validação SDR devido a: ${escLabel}.`);
  } else {
    summaryParts.push(
      `O ${personaName} concluiu a coleta inicial e encaminhou o atendimento para aprovação do SDR.`,
    );
  }

  // 3. Justificativa do setor / funil
  const sectorLabel = resolveSectorLabel(suggestion, route);
  const sectorReasons: string[] = [];
  if (suggestion.partialAbandonment) {
    sectorReasons.push(
      "Lead parcial resgatado após inatividade no site, exigindo revisão e continuidade pelo time de SDR/comercial.",
    );
  } else if (input.escalationReason && ESCALATION_REASON_LABELS[input.escalationReason]) {
    sectorReasons.push(
      `Encaminhado para revisão humana por ${ESCALATION_REASON_LABELS[input.escalationReason]}.`,
    );
  } else if (route.reason === "direct_operator_requested" && suggestion.suggestedOperatorName) {
    sectorReasons.push(
      `O cliente solicitou atendimento nominal com ${suggestion.suggestedOperatorName}, vinculando o atendimento ao setor correspondente.`,
    );
  } else if (route.reason === "direct_operator_out_of_flow") {
    sectorReasons.push(
      "O cliente citou um colaborador que não está ativo na escala de triagem, exigindo validação do setor pelo SDR.",
    );
  } else if (route.reason === "direct_operator_not_found") {
    sectorReasons.push(
      "O cliente citou um nome não encontrado na equipe ativa, exigindo conferência humana antes da transferência.",
    );
  } else if (route.reason === "third_party_contact_referral") {
    sectorReasons.push(
      "O cliente indicou o contato de outra pessoa/responsável na empresa, exigindo validação humana da abordagem.",
    );
  } else if (suggestion.needsReview) {
    const translatedDecision = translateMachineReason(
      machineDecision?.reason || suggestion.machineDecisionReason,
    );
    sectorReasons.push(
      translatedDecision
        ? `Encaminhado para análise humana porque ${translatedDecision}.`
        : "Há pontos pendentes ou ambiguidade na demanda que exigem validação do SDR antes da transferência.",
    );
  } else if (SUBFLOW_DESCRIPTIONS[subflow]) {
    sectorReasons.push(
      `A demanda foi identificada como ${SUBFLOW_DESCRIPTIONS[subflow]}, compatível com o destino configurado para ${sectorLabel}.`,
    );
  } else {
    sectorReasons.push(
      `Destino definido conforme o enquadramento da solicitação na triagem do ${personaName}.`,
    );
  }

  if (suggestion.whatsappFallbackReason) {
    sectorReasons.push(
      `Observação de canal: ponte Site → WhatsApp indisponível (${cleanInlineSentence(suggestion.whatsappFallbackReason, 120)}).`,
    );
  }

  // 4. Justificativa da pessoa sugerida
  const personBaseName = cleanInlineSentence(suggestion.suggestedOperatorName || "", 120);
  const personLabel = personBaseName
    ? `${personBaseName}${suggestion.suggestedOperatorIsAbsent ? " (ausente/folga hoje)" : ""}`
    : "A definir pelo SDR";

  const selectionBasis: ApprovalOperatorSelectionBasis =
    suggestion.operatorSelectionBasis ||
    (route.reason === "direct_operator_requested" && suggestion.suggestedOperatorId
      ? "direct_request"
      : suggestion.suggestedBySectorFallback
        ? "sector_fallback"
        : suggestion.suggestedOperatorId
          ? "rodizio_sector"
          : "none");

  let personJustification = "";
  if (selectionBasis === "direct_request" && personBaseName) {
    personJustification = suggestion.suggestedOperatorIsAbsent
      ? `Solicitado nominalmente pelo cliente na conversa (atenção: operador marcado como ausente/folga hoje — avaliar redirecionamento).`
      : `Solicitado nominalmente pelo cliente durante a conversa.`;
  } else if (selectionBasis === "rodizio_sector" && personBaseName) {
    personJustification = `Próximo operador da fila do rodízio do setor ${suggestion.suggestedSectorName || suggestion.targetFunnel || "sugerido"}, considerando menor saldo e carga pendente de aprovações.`;
  } else if (selectionBasis === "rodizio_funnel" && personBaseName) {
    personJustification = `Próximo operador elegível no rodízio do funil ${suggestion.targetFunnel || "sugerido"} (sem operador elegível restrito ao setor no momento).`;
  } else if (selectionBasis === "sector_fallback" && personBaseName) {
    personJustification = `Selecionado entre os membros ativos do setor ${suggestion.suggestedSectorName || "sugerido"} por menor carga, já que não havia operador elegível diretamente na fila do rodízio do funil.`;
  } else {
    personJustification =
      "Nenhum operador elegível/disponível foi encontrado automaticamente no rodízio ou setor; cabe ao SDR escolher o responsável.";
  }

  // 5. Justificativa da subcategoria (apenas para Semi / Personnalité)
  let subcategoryLabel: string | null = null;
  let subcategoryJustification: string | null = null;
  if (showSubcategory) {
    subcategoryLabel = resolveSubcategoryLabel(suggestion, machineDecision);
    const subParts: string[] = [];

    const translatedMachineReason = translateMachineReason(
      machineDecision?.reason || suggestion.machineDecisionReason,
    );
    if (translatedMachineReason) {
      subParts.push(
        translatedMachineReason.endsWith(".")
          ? translatedMachineReason
          : `${translatedMachineReason}.`,
      );
    } else if (
      suggestion.classificationMethod === "catalog_match" ||
      suggestion.classificationMethod === "catalog_match_broad"
    ) {
      subParts.push(
        `Classificada como ${subcategoryLabel} por correspondência direta da máquina/interesse com o catálogo oficial.`,
      );
    } else if (suggestion.classificationMethod === "machine_decision_confirmed") {
      subParts.push(
        `Linha ${subcategoryLabel} confirmada pelo decisor técnico de catálogo com base na aplicação e capacidade informadas.`,
      );
    } else if (suggestion.classificationMethod === "review_unclassified") {
      subParts.push(
        "Sem confirmação determinística de linha no catálogo; mantida em aberto para definição humana entre Semi e Personnalité.",
      );
    } else if (subcategoryLabel === "Personnalité") {
      subParts.push(
        "Enquadrada em Personnalité pelo perfil de automação, porte ou especificidade técnica da demanda.",
      );
    } else if (subcategoryLabel === "Semi") {
      subParts.push(
        "Enquadrada em Semi por ser compatível com equipamento de linha padrão / semiautomática para o volume e aplicação informados.",
      );
    } else if (subcategoryLabel === "Ambos") {
      subParts.push(
        "A conversa envolve equipamentos/necessidades que abrangem tanto a linha Semi quanto a linha Personnalité.",
      );
    } else {
      subParts.push(
        "Aguardando definição do SDR entre Semi e Personnalité com base no escopo final do cliente.",
      );
    }

    if (machineDecision?.lineCorrectedFromCatalog || suggestion.lineCorrectedFromCatalog) {
      subParts.push(
        "Ajuste defensivo aplicado por se tratar de modelo manual/semiautomático de bancada.",
      );
    }
    if (suggestion.modelSelectionPending) {
      subParts.push(
        "A linha comercial foi definida, mas o modelo exato será indicado pelo consultor.",
      );
    }
    if (suggestion.highCapitalSocialAlert) {
      const capText =
        typeof suggestion.capitalSocial === "number" && Number.isFinite(suggestion.capitalSocial)
          ? ` (${formatBrlCurrency(suggestion.capitalSocial)})`
          : "";
      subParts.push(
        `Alerta de capital social elevado${capText}: vale avaliar potencial de projeto consultivo/Personnalité.`,
      );
    }

    subcategoryJustification = subParts.join(" ");
  }

  return {
    conversationSummary: summaryParts.join(" "),
    requestedMachineOrSituation,
    applicationContext: applicationContext ? cleanInlineSentence(applicationContext, 220) : null,
    productionVolume: productionVolume ? cleanInlineSentence(productionVolume, 180) : null,
    sectorLabel,
    sectorJustification: sectorReasons.join(" "),
    personLabel,
    personJustification,
    showSubcategory,
    subcategoryLabel,
    subcategoryJustification,
  };
}

export function formatIndustrialApprovalInternalNote(
  sections: IndustrialApprovalNoteSections,
  personaName: string,
): string {
  const lines: string[] = [
    "📋 **Resumo da Triagem — Aprovação SDR**",
    "",
    "**Resumo do que foi conversado**",
    cleanText(sections.conversationSummary, 1200),
    "",
    "**Máquina ou situação solicitada**",
    `• **Demanda:** ${cleanInlineSentence(sections.requestedMachineOrSituation, 400)}`,
  ];

  if (sections.applicationContext) {
    lines.push(
      `• **Aplicação / Contexto:** ${cleanInlineSentence(sections.applicationContext, 240)}`,
    );
  }
  if (sections.productionVolume) {
    lines.push(`• **Volume / Produção:** ${cleanInlineSentence(sections.productionVolume, 180)}`);
  }

  lines.push(
    "",
    `**Justificativa do ${personaName} para a sugestão**`,
    `• **Setor / Funil sugerido (${cleanInlineSentence(sections.sectorLabel, 140)}):** ${cleanInlineSentence(sections.sectorJustification, 500)}`,
    `• **Pessoa sugerida (${cleanInlineSentence(sections.personLabel, 140)}):** ${cleanInlineSentence(sections.personJustification, 400)}`,
  );

  if (sections.showSubcategory && sections.subcategoryLabel && sections.subcategoryJustification) {
    lines.push(
      `• **Subcategoria (${cleanInlineSentence(sections.subcategoryLabel, 80)}):** ${cleanInlineSentence(sections.subcategoryJustification, 500)}`,
    );
  }

  const fullText = lines.join("\n").trim();
  return fullText.length > 3900 ? `${fullText.slice(0, 3880).trim()}…` : fullText;
}

function buildAiSynthesisPrompt(params: {
  personaName: string;
  companyName: string;
  input: IndustrialApprovalNoteInput;
  baseline: IndustrialApprovalNoteSections;
  transcriptLines: string[];
}): string {
  const { personaName, companyName, input, baseline, transcriptLines } = params;
  const factualSnapshot = {
    canal: input.sourceChannel || "whatsapp",
    subfluxo: input.suggestion.subflow || input.route.subflow || null,
    motivoRota: input.route.reason,
    precisaRevisaoHumana: input.suggestion.needsReview,
    abandonoParcial: Boolean(input.suggestion.partialAbandonment),
    escalacao: input.escalationReason
      ? {
          codigo: input.escalationReason,
          detalhe: input.escalationDetail || null,
        }
      : null,
    setorFunilSugerido: baseline.sectorLabel,
    pessoaSugerida: baseline.personLabel,
    criterioEscolhaPessoa: baseline.personJustification,
    subcategoriaComercialAplicavel: baseline.showSubcategory,
    subcategoriaSugerida: baseline.subcategoryLabel,
    maquinaSugerida: input.suggestion.suggestedMachineOfInterest || null,
    decisaoCatalogo: input.machineDecision
      ? {
          status: input.machineDecision.status,
          linha: input.machineDecision.line,
          motivo: input.machineDecision.reason,
          modeloPendente: Boolean(input.suggestion.modelSelectionPending),
          alertaCapitalSocial: Boolean(input.suggestion.highCapitalSocialAlert),
          capitalSocial: input.suggestion.capitalSocial ?? null,
        }
      : null,
    dadosColetados: Object.fromEntries(
      Object.entries(input.collectedData || {})
        .filter(([k, v]) => !k.startsWith("_") && v?.value && !/^aguardando/i.test(String(v.value)))
        .map(([k, v]) => [k, String(v.value).slice(0, 200)]),
    ),
    baseFactual: {
      setor: baseline.sectorJustification,
      pessoa: baseline.personJustification,
      subcategoria: baseline.subcategoryJustification,
    },
  };

  return `Você é o redator interno do ${personaName} (${companyName}).
Sua tarefa é redigir o conteúdo de uma **nota interna** para o SDR humano revisar e aprovar o encaminhamento de uma triagem concluída.

REGRAS ESTRITAS:
1. Baseie-se EXCLUSIVAMENTE na transcrição da conversa e nos fatos fornecidos abaixo. NUNCA invente dados, preços, modelos, CNPJs, setores ou pessoas.
2. Mantenha 100% de coerência com o setor/funil, a pessoa e a subcategoria (Semi / Personnalité) já definidos em DADOS FACTUAIS — apenas explique de forma clara, natural e objetiva o porquê dessas escolhas.
3. Escreva em português do Brasil direto, claro e profissional (sem jargões técnicos de código como "no_category_match", "rodizio_sector" ou "subflow").
4. Não use títulos Markdown (#) nem blocos de código. Texto limpo pronto para leitura rápida pelo SDR.
5. Se "subcategoriaComercialAplicavel" for false, retorne "subcategoryJustification": null.

DADOS FACTUAIS DA SUGESTÃO:
${JSON.stringify(factualSnapshot)}

TRANSCRIÇÃO DA CONVERSA:
${transcriptLines.join("\n").slice(0, 6000)}

Retorne APENAS JSON válido no formato:
{
  "conversationSummary": "2 a 4 frases diretas resumindo o que foi conversado com o cliente (quem é, empresa se houver, o que buscou, mídias/áudios relevantes e o que foi esclarecido na triagem).",
  "requestedMachineOrSituation": "Descrição curta e precisa da máquina específica ou situação solicitada pelo cliente.",
  "sectorJustification": "1 a 2 frases explicando objetivamente por que o ${personaName} sugeriu o setor/funil informado.",
  "personJustification": "1 frase objetiva explicando por que a pessoa informada foi sugerida (respeitando rigorosamente criterioEscolhaPessoa).",
  "subcategoryJustification": "1 a 2 frases explicando objetivamente por que foi sugerida a subcategoria Semi, Personnalité, Ambos ou Indefinida (ou null se não aplicável)."
}`;
}

async function synthesizeApprovalNoteSections(
  input: IndustrialApprovalNoteInput,
  personaName: string,
  companyName: string,
  baseline: IndustrialApprovalNoteSections,
  deps?: IndustrialApprovalNoteDeps,
): Promise<{ sections: IndustrialApprovalNoteSections; usedAi: boolean }> {
  if (deps?.disableAi) {
    return { sections: baseline, usedAi: false };
  }

  const transcriptLines = (input.cycleMessages || [])
    .map((m) => {
      const snippet = formatReadableMessageSnippet(m);
      if (!snippet) return null;
      const who =
        m.senderType === "client"
          ? "Cliente"
          : m.senderType === "bot"
            ? personaName
            : m.senderName || "Operador";
      return `[${who}]: ${snippet}`;
    })
    .filter((line): line is string => Boolean(line))
    .slice(-30);

  if (transcriptLines.length === 0) {
    return { sections: baseline, usedAi: false };
  }

  const prompt = buildAiSynthesisPrompt({
    personaName,
    companyName,
    input,
    baseline,
    transcriptLines,
  });

  try {
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(7000)
        : undefined;

    const rawJson = deps?.generateSummaryJson
      ? await deps.generateSummaryJson({
          prompt,
          tenantId: input.tenantId,
          conversationId: input.conversationId,
          signal,
        })
      : await vertexAi.generateStructuredJson(prompt, "gemini-2.5-flash", signal, {
          feature: "sdr_agent",
          tenantId: input.tenantId,
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 900,
            thinkingBudget: 0,
          },
          metadata: {
            conversationId: input.conversationId,
            operation: "industrial_approval_internal_note",
          },
        });

    const parsed = aiSummarySchema.safeParse(rawJson);
    if (!parsed.success) {
      return { sections: baseline, usedAi: false };
    }

    const ai = parsed.data;
    return {
      usedAi: true,
      sections: {
        ...baseline,
        conversationSummary: ai.conversationSummary
          ? cleanText(ai.conversationSummary, 1200)
          : baseline.conversationSummary,
        requestedMachineOrSituation: ai.requestedMachineOrSituation
          ? cleanInlineSentence(ai.requestedMachineOrSituation, 400)
          : baseline.requestedMachineOrSituation,
        sectorJustification: ai.sectorJustification
          ? cleanInlineSentence(ai.sectorJustification, 500)
          : baseline.sectorJustification,
        personJustification: ai.personJustification
          ? cleanInlineSentence(ai.personJustification, 400)
          : baseline.personJustification,
        subcategoryJustification: baseline.showSubcategory
          ? ai.subcategoryJustification
            ? cleanInlineSentence(ai.subcategoryJustification, 500)
            : baseline.subcategoryJustification
          : null,
      },
    };
  } catch (err: unknown) {
    console.warn(
      `[IndustrialApprovalNote][${input.tenantId}] Fallback determinístico para nota interna (${input.conversationId}):`,
      err instanceof Error ? err.message : String(err),
    );
    return { sections: baseline, usedAi: false };
  }
}

async function loadCycleMessagesForApprovalNote(
  database: IndustrialDatabase,
  tenantId: string,
  conversationId: string,
  cycle: string,
  sourceChannel?: "whatsapp" | "site" | "site_to_whatsapp",
): Promise<{
  cycleMessages: IndustrialApprovalNoteMessage[];
  latestMessageSentAtMs: number;
}> {
  const parsedCycleMs = Date.parse(cycle);
  const useCycleLowerBound = sourceChannel !== "site_to_whatsapp" && Number.isFinite(parsedCycleMs);

  const cycleRows = useCycleLowerBound
    ? await database
        .select({
          senderType: messages.senderType,
          senderName: messages.senderName,
          content: messages.content,
          mediaInterpretation: messages.mediaInterpretation,
          sentAt: messages.sentAt,
        })
        .from(messages)
        .where(
          and(
            eq(messages.tenantId, tenantId),
            eq(messages.conversationId, conversationId),
            eq(messages.isInternalNote, false),
            ne(messages.senderType, "system"),
            ne(messages.content, "!reset"),
            gte(messages.sentAt, new Date(parsedCycleMs - 60_000)),
          ),
        )
        .orderBy(desc(messages.sentAt), desc(messages.id))
        .limit(35)
    : [];

  const effectiveDesc =
    cycleRows.length > 0
      ? cycleRows
      : await database
          .select({
            senderType: messages.senderType,
            senderName: messages.senderName,
            content: messages.content,
            mediaInterpretation: messages.mediaInterpretation,
            sentAt: messages.sentAt,
          })
          .from(messages)
          .where(
            and(
              eq(messages.tenantId, tenantId),
              eq(messages.conversationId, conversationId),
              eq(messages.isInternalNote, false),
              ne(messages.senderType, "system"),
              ne(messages.content, "!reset"),
            ),
          )
          .orderBy(desc(messages.sentAt), desc(messages.id))
          .limit(35);

  const [latestAnyMsg] = await database
    .select({ sentAt: messages.sentAt })
    .from(messages)
    .where(and(eq(messages.tenantId, tenantId), eq(messages.conversationId, conversationId)))
    .orderBy(desc(messages.sentAt), desc(messages.id))
    .limit(1);

  const latestMs = latestAnyMsg?.sentAt ? new Date(latestAnyMsg.sentAt).getTime() : 0;

  return {
    cycleMessages: [...effectiveDesc].reverse(),
    latestMessageSentAtMs: Number.isFinite(latestMs) ? latestMs : 0,
  };
}

/**
 * Cria automaticamente uma nota interna formatada (`isInternalNote: true`, `senderType: "bot"`)
 * sempre que a triagem industrial (Fagner) encerra e envia o atendimento para aprovação do SDR.
 *
 * - 100% idempotente por `(tenantId, conversationId, cycle)` (`note-fappr-<hash>`).
 * - Multi-tenant seguro: só atua em tenants com `triagePolicy === "industrial"` (nunca toca na Valem).
 * - Usa Vertex AI (`gemini-2.5-flash`, `feature: "sdr_agent"`) com fallback determinístico imediato
 *   para nunca falhar ou atrasar o envio ao cliente.
 * - Espelha a nota em `crm_deal_activities` quando já existe negociação vinculada e emite SSE em tempo real.
 */
export async function ensureIndustrialApprovalInternalNote(
  database: IndustrialDatabase,
  input: IndustrialApprovalNoteInput,
  deps?: IndustrialApprovalNoteDeps,
): Promise<IndustrialApprovalNoteResult> {
  const { tenantId, conversationId, cycle, suggestion } = input;
  const persona = getAiPersona(tenantId);
  if (persona.triagePolicy !== "industrial") {
    return {
      created: false,
      noteId: null,
      content: null,
      usedAi: false,
      skippedReason: "non_industrial_tenant",
    };
  }

  const noteId = deterministicIndustrialApprovalNoteId(tenantId, conversationId, cycle);

  // Checagem rápida de idempotência antes de acionar Vertex AI
  const [existing] = await database
    .select({ id: messages.id, content: messages.content })
    .from(messages)
    .where(and(eq(messages.tenantId, tenantId), eq(messages.id, noteId)))
    .limit(1);

  if (existing) {
    return {
      created: false,
      noteId: existing.id,
      content: existing.content,
      usedAi: false,
      skippedReason: "already_exists",
    };
  }

  let cycleMessages = input.cycleMessages;
  let latestMessageSentAtMs = 0;
  if (!cycleMessages) {
    const loaded = await loadCycleMessagesForApprovalNote(
      database,
      tenantId,
      conversationId,
      cycle,
      input.sourceChannel,
    );
    cycleMessages = loaded.cycleMessages;
    latestMessageSentAtMs = loaded.latestMessageSentAtMs;
  } else {
    for (const m of cycleMessages) {
      const ms = m.sentAt ? new Date(m.sentAt).getTime() : 0;
      if (Number.isFinite(ms) && ms > latestMessageSentAtMs) {
        latestMessageSentAtMs = ms;
      }
    }
  }

  const enrichedInput: IndustrialApprovalNoteInput = {
    ...input,
    cycleMessages,
  };

  const baseline = buildDeterministicApprovalNoteSections(enrichedInput, persona.name);
  const { sections, usedAi } = await synthesizeApprovalNoteSections(
    enrichedInput,
    persona.name,
    persona.company,
    baseline,
    deps,
  );
  const content = formatIndustrialApprovalInternalNote(sections, persona.name);

  // Re-checar o timestamp mais recente após eventual chamada Vertex AI para posicionar a nota
  // sempre depois da mensagem de fechamento enviada ao cliente
  if (!input.sentAt) {
    try {
      const [latestAfterAi] = await database
        .select({ sentAt: messages.sentAt })
        .from(messages)
        .where(and(eq(messages.tenantId, tenantId), eq(messages.conversationId, conversationId)))
        .orderBy(desc(messages.sentAt), desc(messages.id))
        .limit(1);
      const afterMs = latestAfterAi?.sentAt ? new Date(latestAfterAi.sentAt).getTime() : 0;
      if (Number.isFinite(afterMs) && afterMs > latestMessageSentAtMs) {
        latestMessageSentAtMs = afterMs;
      }
    } catch {
      // Mantém latestMessageSentAtMs já calculado
    }
  }

  const sentAt =
    input.sentAt ??
    new Date(Math.max(Date.now(), latestMessageSentAtMs > 0 ? latestMessageSentAtMs + 50 : 0));

  const metaDetails: Record<string, unknown> = {
    attendanceActor: { name: persona.name, operatorId: null },
    industrialApprovalNote: true,
    triageCycle: cycle,
    suggestedSectorName: suggestion.suggestedSectorName,
    suggestedTargetFunnel: suggestion.targetFunnel,
    suggestedOperatorId: suggestion.suggestedOperatorId,
    suggestedOperatorName: suggestion.suggestedOperatorName,
    suggestedSemiPersonnalite: suggestion.suggestedSemiPersonnalite ?? null,
    suggestedMachineOfInterest: suggestion.suggestedMachineOfInterest ?? null,
    synthesizedWithAi: usedAi,
  };

  const [inserted] = await database
    .insert(messages)
    .values({
      id: noteId,
      tenantId,
      conversationId,
      senderType: "bot",
      senderName: persona.name,
      content,
      isInternalNote: true,
      provider: "internal",
      direction: "outbound",
      status: "accepted",
      metaDetails,
      sentAt,
      updatedAt: sentAt,
    })
    .onConflictDoNothing()
    .returning({ id: messages.id, content: messages.content, sentAt: messages.sentAt });

  if (!inserted) {
    return {
      created: false,
      noteId,
      content,
      usedAi,
      skippedReason: "conflict",
    };
  }

  // Espelha como nota estruturada na negociação vinculada (mesmo padrão `chat-${messageId}` do POST /api/chats)
  try {
    let linkedDealId = suggestion.dealId || null;
    if (!linkedDealId) {
      const [activeLink] = await database
        .select({ dealId: crmConversationDeals.dealId })
        .from(crmConversationDeals)
        .where(
          and(
            eq(crmConversationDeals.tenantId, tenantId),
            eq(crmConversationDeals.conversationId, conversationId),
            eq(crmConversationDeals.isActive, true),
          ),
        )
        .orderBy(desc(crmConversationDeals.createdAt))
        .limit(1);
      linkedDealId = activeLink?.dealId || null;
    }

    if (linkedDealId) {
      await database
        .insert(crmDealActivities)
        .values({
          id: `chat-${noteId}`,
          tenantId,
          dealId: linkedDealId,
          conversationId,
          type: "note",
          title: `Resumo da Triagem — ${persona.name}`,
          description: content,
          status: "completed",
          completedAt: sentAt,
          createdAt: sentAt,
          updatedAt: sentAt,
          operatorId: null,
        })
        .onConflictDoNothing();
    }
  } catch (dealNoteErr: unknown) {
    console.warn(
      `[IndustrialApprovalNote][${tenantId}] Aviso ao espelhar nota interna na negociação (${conversationId}):`,
      dealNoteErr instanceof Error ? dealNoteErr.message : String(dealNoteErr),
    );
  }

  // Notificação em tempo real via SSE para ChatPanel, CrmChatWidget e SdrTab
  const notifyPublic =
    deps?.notifyPublic ??
    ((tid: string, ev: Record<string, unknown>) =>
      SessionManager.getInstance().notifyPublic(tid, ev));

  try {
    notifyPublic(tenantId, {
      type: "message",
      message: {
        id: noteId,
        conversationId,
        senderType: "bot",
        senderName: persona.name,
        content,
        isInternalNote: true,
        provider: "internal",
        status: "accepted",
        metaDetails,
        sentAt: sentAt.toISOString(),
      },
    });
    notifyPublic(tenantId, {
      type: "sdr_flow_updated",
      conversationId,
      funnelStage: suggestion.subflow || "triagem",
      targetFunnel: suggestion.targetFunnel,
      outcome: "in_progress",
      handoffStatus: "awaiting_approval",
    });
  } catch (sseErr: unknown) {
    console.warn(
      `[IndustrialApprovalNote][${tenantId}] Aviso ao emitir SSE da nota interna (${conversationId}):`,
      sseErr instanceof Error ? sseErr.message : String(sseErr),
    );
  }

  return {
    created: true,
    noteId,
    content,
    usedAi,
  };
}
