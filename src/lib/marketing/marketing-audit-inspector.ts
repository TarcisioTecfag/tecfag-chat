import { and, desc, eq, gte, inArray, lte, or } from "drizzle-orm";
import { db } from "../../db";
import {
  contactPhones,
  contacts,
  crmConversationDeals,
  crmDealContacts,
  crmDealProducts,
  crmDeals,
  crmPipelines,
  crmStages,
  marketingAttributionAudits,
  marketingCwrClassificationAudits,
  marketingDealClassificationState,
  marketingPhraseDeparaRules,
  messages,
  operators,
  rdMarketingConversionCaptures,
  waInboundPhraseCaptures,
} from "../../db/schema";
import { readDealCwrClassification, resolveCwrCustomFieldRefs } from "./cwr-custom-fields";
import { getMarketingAuditSettings } from "./marketing-audit-settings";
import { computeLeadNameSimilarity } from "./rd-wa-attribution-engine";

export type InspectChecklistState = "ok" | "warn" | "miss" | "info";

export interface InspectChecklistItem {
  label: string;
  detail: string;
  state: InspectChecklistState;
}

export interface InspectExplanation {
  headline: string;
  summary: string;
  nextStepHint: string;
  reasonCode: string | null;
  checklist: InspectChecklistItem[];
}

export interface InspectDealSummary {
  id: string;
  title: string;
  status: string;
  pipelineId: string | null;
  pipelineName: string | null;
  stageId: string | null;
  stageName: string | null;
  operatorId: string | null;
  operatorName: string | null;
  value: number;
  source: string | null;
  campaign: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  landingPage: string | null;
  entryChannel: string | null;
  createdAt: string;
  updatedAt: string;
  isArchived: boolean;
  pausedReason: string | null;
}

export interface InspectMessageItem {
  id: string;
  senderType: string;
  senderName: string;
  content: string;
  isInternalNote: boolean;
  sentAt: string;
  provider: string | null;
  isCapturedPhrase: boolean;
}

export interface InspectRdCandidateItem {
  rdCaptureId: string;
  flowId: string;
  flowName: string | null;
  leadName: string | null;
  phone: string | null;
  ddd: string | null;
  email: string | null;
  source: string | null;
  campaign: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  landingPage: string | null;
  conversionOccurredAt: string;
  deltaSeconds: number | null;
  nameSimilarity: number | null;
  withinStrictWindow: boolean;
  sameDdd: boolean;
  sameContact: boolean;
  matchStatus: string;
  contactId: string | null;
  deal: InspectDealSummary | null;
}

export interface AttributionInspectPayload {
  type: "attribution";
  audit: {
    id: string;
    status: string;
    direction: string;
    confidenceScore: number | null;
    conversationId: string | null;
    winnerContactId: string | null;
    loserContactId: string | null;
    winnerDealId: string | null;
    loserDealId: string | null;
    waCaptureId: string | null;
    rdCaptureId: string | null;
    reviewedByName: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
    createdAt: string;
    updatedAt: string;
  };
  rule: {
    id: string;
    phrase: string;
    ruleType: string;
    primaryCampaign: string;
    secondaryCampaign: string | null;
    fixedSource: string | null;
    ambiguousRequiresReview: boolean;
    rdFlowIds: string[];
  } | null;
  explanation: InspectExplanation;
  whatsappContext: {
    contact: {
      id: string;
      name: string;
      phone: string | null;
      email: string | null;
      secondaryPhones: Array<{ phone: string; label: string | null; type: string }>;
      firstSource: string | null;
      firstCampaign: string | null;
      utmSource: string | null;
      utmMedium: string | null;
      utmCampaign: string | null;
      utmContent: string | null;
      utmTerm: string | null;
    } | null;
    capture: {
      id: string;
      rawText: string;
      phone: string | null;
      ddd: string | null;
      pushName: string | null;
      messageOccurredAt: string;
      messageId: string | null;
    } | null;
    deal: InspectDealSummary | null;
    messages: InspectMessageItem[];
  };
  rdContext: {
    capture: {
      id: string;
      flowId: string;
      flowName: string | null;
      leadName: string | null;
      phone: string | null;
      ddd: string | null;
      email: string | null;
      conversionOccurredAt: string;
      webhookReceivedAt: string;
      conversionTimestampSource: string;
      deltaSeconds: number | null;
      nameSimilarity: number | null;
      source: string | null;
      campaign: string | null;
      utmSource: string | null;
      utmMedium: string | null;
      utmCampaign: string | null;
      utmContent: string | null;
      utmTerm: string | null;
      landingPage: string | null;
      matchStatus: string;
    } | null;
    loserContact: {
      id: string;
      name: string;
      phone: string | null;
      email: string | null;
    } | null;
    deal: InspectDealSummary | null;
    appliedAttribution: {
      source: string | null;
      campaign: string | null;
      utmSource: string | null;
      utmMedium: string | null;
      utmCampaign: string | null;
      utmContent: string | null;
      utmTerm: string | null;
      landingPage: string | null;
      entryChannel: string | null;
    };
  };
  candidates: InspectRdCandidateItem[];
  windowConfig: {
    beforeSeconds: number;
    afterSeconds: number;
    nearbySearchHours: number;
  };
}

export interface ClassificationInspectPayload {
  type: "classification";
  audit: {
    id: string;
    dealId: string;
    conversationId: string | null;
    triggerType: string;
    status: string;
    previousLine: string | null;
    newLine: string | null;
    previousMachine: string | null;
    newMachine: string | null;
    catalogMachineId: string | null;
    confidence: number | null;
    rationale: string | null;
    method: string;
    aiModel: string | null;
    aiTokensIn: number | null;
    aiTokensOut: number | null;
    reviewedByName: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
    createdAt: string;
  };
  explanation: InspectExplanation;
  deal:
    | (InspectDealSummary & {
        currentLine: string | null;
        currentMachine: string | null;
        manualLocked: boolean;
        lockReason: string | null;
        products: Array<{
          id: string;
          name: string;
          quantity: number;
          unitPrice: number;
          totalPrice: number;
        }>;
      })
    | null;
  messages: InspectMessageItem[];
}

function asStr(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

function formatDeltaShort(deltaSec: number | null): string {
  if (deltaSec === null || !Number.isFinite(deltaSec)) return "horário indisponível";
  const abs = Math.abs(Math.round(deltaSec));
  const suffix = deltaSec >= 0 ? "após o formulário" : "antes do formulário";
  if (abs < 60) return `${abs}s ${suffix}`;
  const min = Math.floor(abs / 60);
  const remSec = abs % 60;
  if (min < 60) return remSec > 0 ? `${min}min ${remSec}s ${suffix}` : `${min}min ${suffix}`;
  const hrs = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hrs}h ${remMin}min ${suffix}` : `${hrs}h ${suffix}`;
}

async function loadDealsMap(
  tenantId: string,
  dealIds: string[],
): Promise<Map<string, InspectDealSummary>> {
  const uniqueIds = Array.from(new Set(dealIds.filter(Boolean)));
  if (uniqueIds.length === 0) return new Map();

  const rows = await db
    .select({
      id: crmDeals.id,
      title: crmDeals.title,
      status: crmDeals.status,
      pipelineId: crmDeals.pipelineId,
      pipelineName: crmPipelines.name,
      stageId: crmDeals.stageId,
      stageName: crmStages.name,
      operatorId: crmDeals.operatorId,
      operatorName: operators.name,
      value: crmDeals.value,
      source: crmDeals.source,
      campaign: crmDeals.campaign,
      utmSource: crmDeals.utmSource,
      utmMedium: crmDeals.utmMedium,
      utmCampaign: crmDeals.utmCampaign,
      utmContent: crmDeals.utmContent,
      utmTerm: crmDeals.utmTerm,
      landingPage: crmDeals.landingPage,
      entryChannel: crmDeals.entryChannel,
      createdAt: crmDeals.createdAt,
      updatedAt: crmDeals.updatedAt,
      pausedReason: crmDeals.pausedReason,
    })
    .from(crmDeals)
    .leftJoin(
      crmPipelines,
      and(eq(crmPipelines.id, crmDeals.pipelineId), eq(crmPipelines.tenantId, tenantId)),
    )
    .leftJoin(crmStages, and(eq(crmStages.id, crmDeals.stageId), eq(crmStages.tenantId, tenantId)))
    .leftJoin(
      operators,
      and(eq(operators.id, crmDeals.operatorId), eq(operators.tenantId, tenantId)),
    )
    .where(and(eq(crmDeals.tenantId, tenantId), inArray(crmDeals.id, uniqueIds)));

  const map = new Map<string, InspectDealSummary>();
  for (const r of rows) {
    map.set(r.id, {
      id: r.id,
      title: r.title,
      status: r.status,
      pipelineId: r.pipelineId ?? null,
      pipelineName: r.pipelineName ?? null,
      stageId: r.stageId ?? null,
      stageName: r.stageName ?? null,
      operatorId: r.operatorId ?? null,
      operatorName: r.operatorName ?? null,
      value: Number(r.value || 0),
      source: r.source ?? null,
      campaign: r.campaign ?? null,
      utmSource: r.utmSource ?? null,
      utmMedium: r.utmMedium ?? null,
      utmCampaign: r.utmCampaign ?? null,
      utmContent: r.utmContent ?? null,
      utmTerm: r.utmTerm ?? null,
      landingPage: r.landingPage ?? null,
      entryChannel: r.entryChannel ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      isArchived: r.status === "paused",
      pausedReason: r.pausedReason ?? null,
    });
  }
  return map;
}

async function loadConversationMessages(
  tenantId: string,
  conversationId: string | null,
  capturedMessageId: string | null,
  capturedRawText: string | null,
): Promise<InspectMessageItem[]> {
  if (!conversationId) return [];

  const rows = await db
    .select({
      id: messages.id,
      senderType: messages.senderType,
      senderName: messages.senderName,
      content: messages.content,
      mediaInterpretation: messages.mediaInterpretation,
      isInternalNote: messages.isInternalNote,
      sentAt: messages.sentAt,
      provider: messages.provider,
    })
    .from(messages)
    .where(and(eq(messages.tenantId, tenantId), eq(messages.conversationId, conversationId)))
    .orderBy(desc(messages.sentAt))
    .limit(35);

  const normalizedCaptured = (capturedRawText || "").trim().toLowerCase();
  const chronological = rows.reverse();
  let highlightedOnce = false;

  return chronological.map((m) => {
    const rawContent = String(m.content || "").trim();
    const interp = String(m.mediaInterpretation || "").trim();
    const isMediaPlaceholder = /^\[(?:LOCAL_)?MEDIA(?:_URL)?:[^\]]+\]/i.test(rawContent);
    const displayContent =
      interp && isMediaPlaceholder
        ? `[Áudio/Mídia transcrita] ${interp}`
        : interp && rawContent
          ? `${rawContent}\n[Transcrição]: ${interp}`
          : rawContent;

    const byId = Boolean(capturedMessageId && m.id === capturedMessageId);
    const byText =
      !byId &&
      !highlightedOnce &&
      m.senderType === "client" &&
      normalizedCaptured.length > 0 &&
      displayContent.toLowerCase().includes(normalizedCaptured.slice(0, 40));
    const isCapturedPhrase = byId || byText;
    if (isCapturedPhrase) highlightedOnce = true;

    return {
      id: m.id,
      senderType: m.senderType,
      senderName: m.senderName,
      content: displayContent,
      isInternalNote: Boolean(m.isInternalNote),
      sentAt: m.sentAt.toISOString(),
      provider: m.provider ?? null,
      isCapturedPhrase,
    };
  });
}

function buildAttributionExplanation(params: {
  status: string;
  direction: string;
  reasonCode: string | null;
  rulePhrase: string | null;
  primaryCampaign: string | null;
  secondaryCampaign: string | null;
  fixedSource: string | null;
  waDdd: string | null;
  rdDdd: string | null;
  rdFlowName: string | null;
  deltaSeconds: number | null;
  nameSimilarity: number | null;
  windowBeforeSec: number;
  windowAfterSec: number;
  hasWinnerDeal: boolean;
  hasLoserDeal: boolean;
  loserDealArchived: boolean;
  candidatesCount: number;
  nearbyInWindowCount: number;
  nearbyExtendedCount: number;
}): InspectExplanation {
  const checklist: InspectChecklistItem[] = [];

  if (params.rulePhrase) {
    const campText = params.secondaryCampaign
      ? `${params.primaryCampaign || "—"} ou ${params.secondaryCampaign}`
      : params.primaryCampaign || "—";
    checklist.push({
      label: "Frase inicial do WhatsApp",
      detail: params.secondaryCampaign
        ? `Frase reconhecida no De-Para, mas ela é compartilhada por 2 campanhas (${campText}).`
        : `Frase reconhecida no De-Para → campanha ${campText}${params.fixedSource ? ` · fonte fixa ${params.fixedSource}` : ""}.`,
      state: params.secondaryCampaign && !params.rdFlowName ? "warn" : "ok",
    });
  }

  if (params.direction !== "fixed_rule") {
    if (params.waDdd && params.rdDdd) {
      const same = params.waDdd === params.rdDdd;
      checklist.push({
        label: "DDD do telefone",
        detail: same
          ? `Mesmo DDD (${params.waDdd}) no WhatsApp e no formulário do RD.`
          : `DDD diferente: WhatsApp (${params.waDdd}) × RD (${params.rdDdd}).`,
        state: same ? "ok" : "warn",
      });
    } else if (params.waDdd) {
      checklist.push({
        label: "DDD do WhatsApp",
        detail: `DDD ${params.waDdd} buscado nos fluxos RD compatíveis.`,
        state: params.status === "pending_review" ? "warn" : "info",
      });
    }

    if (params.deltaSeconds !== null) {
      const inWindow =
        params.deltaSeconds >= -params.windowBeforeSec &&
        params.deltaSeconds <= params.windowAfterSec;
      checklist.push({
        label: "Diferença de horário",
        detail: `Mensagem chegou ${formatDeltaShort(params.deltaSeconds)} (régua automática: -${params.windowBeforeSec}s a +${Math.round(params.windowAfterSec / 60)} min).`,
        state: inWindow ? "ok" : "warn",
      });
    } else if (params.status === "pending_review") {
      checklist.push({
        label: "Formulário RD na janela de 3 min",
        detail:
          params.nearbyExtendedCount > 0
            ? `Nenhum formulário chegou dentro dos 3 min, mas encontramos ${params.nearbyExtendedCount} conversão(ões) RD próxima(s) em ±2h para você conferir ao lado.`
            : "Nenhum formulário RD compatível foi recebido dentro da janela de 3 minutos.",
        state: "miss",
      });
    }

    if (params.nameSimilarity !== null) {
      const pct = Math.round(params.nameSimilarity * 100);
      checklist.push({
        label: "Semelhança de nome",
        detail:
          pct >= 70
            ? `Nome no WhatsApp e no RD têm ${pct}% de semelhança.`
            : `Semelhança de ${pct}% (comum quando o cliente usa apelido ou emoji no WhatsApp).`,
        state: pct >= 70 ? "ok" : "info",
      });
    }
  }

  if (params.hasLoserDeal) {
    checklist.push({
      label: "Anti-duplicação de cards",
      detail: params.loserDealArchived
        ? "Card duplicado foi arquivado na Lixeira e todo o histórico ficou reunido no card principal."
        : "Existem 2 cards relacionados — ao aprovar a unificação, o duplicado é arquivado na Lixeira preservando o histórico.",
      state: params.loserDealArchived ? "ok" : "warn",
    });
  } else if (params.hasWinnerDeal) {
    checklist.push({
      label: "Card no CRM",
      detail: "Card ativo localizado e pronto para conferência direta sem sair desta tela.",
      state: "ok",
    });
  }

  let headline = "Registro auditado pelo motor RD × WhatsApp";
  let summary = "Confira abaixo a conversa do cliente, o card do CRM e os dados de origem.";
  let nextStepHint = "Nenhuma ação pendente — use este painel para conferência e auditoria.";

  if (params.status === "auto_merged") {
    if (params.reasonCode === "exact_phone_rd_confirmed") {
      headline = "Confirmado automaticamente: mesmo telefone no WhatsApp e no RD";
      summary =
        "O cliente mandou mensagem no WhatsApp pouco antes do webhook do RD chegar, mas usando o mesmo número. O card e o contato foram atualizados com a campanha, fonte e UTMs oficiais do RD.";
    } else {
      headline = "Unificação automática concluída sem duplicar contato";
      summary = `O sistema cruzou frase inicial, DDD (${params.waDdd || "—"}) e horário (${formatDeltaShort(params.deltaSeconds)}) no fluxo ${params.rdFlowName || "RD"} e unificou as informações preservando todos os telefones e e-mails.`;
    }
  } else if (params.status === "fixed_source_applied") {
    headline = `Fonte fixa aplicada pela frase (${params.fixedSource || "regra direta"})`;
    summary =
      "Esta frase pertence a um anúncio/botão sem formulário no RD Marketing. A fonte e a campanha canônicas foram carimbadas automaticamente no contato e herdadas pelo card.";
  } else if (params.status === "phrase_only_applied") {
    headline = `Campanha aplicada pela frase (${params.primaryCampaign || "De-Para"})`;
    summary =
      "A frase inicial identificou uma campanha única no De-Para. Se o webhook do RD ainda chegar dentro da janela configurada, o sistema enriquece automaticamente com os UTMs completos.";
  } else if (params.status === "pending_review") {
    if (params.reasonCode === "ambiguous_rule_no_rd_match_yet") {
      headline = "Frase compartilhada por 2 campanhas e sem formulário RD na janela de 3 min";
      summary = `A frase recebida é usada tanto em "${params.primaryCampaign || "LP"}" quanto em "${params.secondaryCampaign || "Site"}". Como nenhum formulário RD chegou dentro dos 3 minutos automáticos, o sistema parou para você conferir a conversa e decidir.`;
      nextStepHint =
        params.nearbyExtendedCount > 0
          ? "Confira a conversa à esquerda e os leads RD próximos (±2h) à direita. Se for um deles, selecione e clique em 'Aprovar e Unificar'. Se não veio do RD, escolha qual das 2 campanhas aplicar."
          : "Leia a conversa e o card à esquerda para identificar a origem e escolha à direita qual das 2 campanhas aplicar (ou descarte o alerta).";
    } else if (
      params.reasonCode === "multiple_rd_candidates_in_window" ||
      params.reasonCode === "multiple_candidates_in_window"
    ) {
      headline = `Empate: ${params.candidatesCount} leads do RD no mesmo DDD dentro dos 3 min`;
      summary =
        "Mais de um cliente converteu no mesmo fluxo e mesmo DDD quase ao mesmo tempo. Por segurança, o sistema não unificou sozinho para evitar misturar pessoas diferentes.";
      nextStepHint =
        "Compare a conversa à esquerda com os leads candidatos à direita (nome, e-mail, horário e card) e selecione o correto para unificar.";
    } else if (params.reasonCode === "auto_merge_disabled") {
      headline = "Correspondência encontrada aguardando confirmação (modo manual)";
      summary =
        "A unificação automática está desligada nas configurações, então o sistema preparou o match para sua aprovação.";
      nextStepHint =
        "Confira se o contato WhatsApp e o lead RD são a mesma pessoa e clique em 'Aprovar e Unificar'.";
    } else {
      headline = "Aguardando sua validação para definir campanha ou unificação";
      summary =
        "O sistema encontrou sinais parciais e segurou a alteração automática para você validar com segurança.";
      nextStepHint =
        "Compare conversa e card à esquerda com os leads RD à direita e escolha a ação no rodapé.";
    }
  } else if (params.status === "approved") {
    headline = "Unificação aprovada manualmente pela equipe";
    summary =
      "A correspondência foi confirmada na revisão humana, com contatos/cards unificados e atribuição oficial aplicada.";
  } else if (params.status === "rejected") {
    headline = "Sugestão descartada na revisão";
    summary = "O alerta foi encerrado manualmente sem alterar ou mesclar os contatos.";
  }

  return {
    headline,
    summary,
    nextStepHint,
    reasonCode: params.reasonCode,
    checklist,
  };
}

export async function inspectAttributionAuditCase(
  tenantId: string,
  auditId: string,
): Promise<AttributionInspectPayload | null> {
  const cleanTenant = tenantId.trim();
  const cleanAuditId = auditId.trim();

  const [audit] = await db
    .select()
    .from(marketingAttributionAudits)
    .where(
      and(
        eq(marketingAttributionAudits.tenantId, cleanTenant),
        eq(marketingAttributionAudits.id, cleanAuditId),
      ),
    )
    .limit(1);

  if (!audit) return null;

  const settings = await getMarketingAuditSettings(cleanTenant);
  const windowBeforeSec = Math.max(0, Number(settings.windowBeforeSeconds ?? 30));
  const windowAfterSec = Math.max(10, Number(settings.windowAfterSeconds ?? 180));
  const nearbySearchHours = 2;

  const [
    ruleRows,
    waCapRows,
    rdCapRows,
    reviewerRows,
    contactRows,
    secondaryPhoneRows,
    convLinkedDealRows,
  ] = await Promise.all([
    audit.ruleId
      ? db
          .select()
          .from(marketingPhraseDeparaRules)
          .where(
            and(
              eq(marketingPhraseDeparaRules.tenantId, cleanTenant),
              eq(marketingPhraseDeparaRules.id, audit.ruleId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    audit.waCaptureId
      ? db
          .select()
          .from(waInboundPhraseCaptures)
          .where(
            and(
              eq(waInboundPhraseCaptures.tenantId, cleanTenant),
              eq(waInboundPhraseCaptures.id, audit.waCaptureId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    audit.rdCaptureId
      ? db
          .select()
          .from(rdMarketingConversionCaptures)
          .where(
            and(
              eq(rdMarketingConversionCaptures.tenantId, cleanTenant),
              eq(rdMarketingConversionCaptures.id, audit.rdCaptureId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    audit.reviewedBy
      ? db
          .select({ id: operators.id, name: operators.name })
          .from(operators)
          .where(and(eq(operators.tenantId, cleanTenant), eq(operators.id, audit.reviewedBy)))
          .limit(1)
      : Promise.resolve([]),
    (() => {
      const cIds = [audit.winnerContactId, audit.loserContactId].filter((id): id is string =>
        Boolean(id),
      );
      if (cIds.length === 0) return Promise.resolve([]);
      return db
        .select()
        .from(contacts)
        .where(and(eq(contacts.tenantId, cleanTenant), inArray(contacts.id, cIds)));
    })(),
    audit.winnerContactId
      ? db
          .select({
            phone: contactPhones.phone,
            label: contactPhones.label,
            type: contactPhones.type,
            isPrimary: contactPhones.isPrimary,
          })
          .from(contactPhones)
          .where(
            and(
              eq(contactPhones.tenantId, cleanTenant),
              eq(contactPhones.contactId, audit.winnerContactId),
            ),
          )
          .orderBy(desc(contactPhones.isPrimary))
      : Promise.resolve([]),
    audit.conversationId
      ? db
          .select({ dealId: crmConversationDeals.dealId })
          .from(crmConversationDeals)
          .where(
            and(
              eq(crmConversationDeals.tenantId, cleanTenant),
              eq(crmConversationDeals.conversationId, audit.conversationId),
            ),
          )
          .orderBy(desc(crmConversationDeals.isActive), desc(crmConversationDeals.createdAt))
          .limit(3)
      : Promise.resolve([]),
  ]);

  const rule = ruleRows[0] ?? null;
  const waCap = waCapRows[0] ?? null;
  const rdCap = rdCapRows[0] ?? null;
  const reviewerName = reviewerRows[0]?.name ?? null;
  const winnerContact = contactRows.find((c) => c.id === audit.winnerContactId) ?? null;
  const loserContact = contactRows.find((c) => c.id === audit.loserContactId) ?? null;

  // Fallback de deal do contato via crm_deal_contacts caso ainda não esteja em winnerDealId nem crm_conversation_deals
  let contactFallbackDealId: string | null = null;
  if (!audit.winnerDealId && convLinkedDealRows.length === 0 && audit.winnerContactId) {
    const [latestContactDeal] = await db
      .select({ id: crmDeals.id })
      .from(crmDealContacts)
      .innerJoin(
        crmDeals,
        and(eq(crmDeals.id, crmDealContacts.dealId), eq(crmDeals.tenantId, cleanTenant)),
      )
      .where(
        and(
          eq(crmDealContacts.tenantId, cleanTenant),
          eq(crmDealContacts.contactId, audit.winnerContactId),
        ),
      )
      .orderBy(desc(crmDeals.updatedAt), desc(crmDeals.createdAt))
      .limit(1);
    contactFallbackDealId = latestContactDeal?.id ?? null;
  }

  const effectiveWinnerDealId =
    audit.winnerDealId || convLinkedDealRows[0]?.dealId || contactFallbackDealId || null;
  const effectiveRdDealId = audit.loserDealId || rdCap?.dealId || null;

  // Busca conversões RD próximas (±2 horas) quando pendente de revisão ou sem captura RD vinculada
  const signals = (audit.matchSignals || {}) as Record<string, unknown>;
  const waDdd = waCap?.ddd || asStr(signals.waDdd) || null;
  const referenceTime = waCap?.messageOccurredAt || audit.createdAt;
  const ruleFlowIds = Array.isArray(rule?.rdFlowIds) ? rule.rdFlowIds : [];

  const savedCandidates = Array.isArray(audit.candidateCaptures) ? audit.candidateCaptures : [];
  const savedCandidateRdIds = savedCandidates
    .map((c) => asStr((c as Record<string, unknown>).rdCaptureId))
    .filter((id): id is string => Boolean(id));

  let candidateRdRows: Array<typeof rdMarketingConversionCaptures.$inferSelect> = [];
  if (audit.status === "pending_review" || !rdCap) {
    const windowStart = new Date(referenceTime.getTime() - nearbySearchHours * 3600_000);
    const windowEnd = new Date(referenceTime.getTime() + nearbySearchHours * 3600_000);

    const filterConditions = [];
    if (ruleFlowIds.length > 0) {
      filterConditions.push(inArray(rdMarketingConversionCaptures.flowId, ruleFlowIds));
    }
    if (waDdd) {
      filterConditions.push(eq(rdMarketingConversionCaptures.ddd, waDdd));
    }
    if (audit.winnerContactId) {
      filterConditions.push(eq(rdMarketingConversionCaptures.contactId, audit.winnerContactId));
    }
    if (savedCandidateRdIds.length > 0) {
      filterConditions.push(inArray(rdMarketingConversionCaptures.id, savedCandidateRdIds));
    }

    if (filterConditions.length > 0) {
      candidateRdRows = await db
        .select()
        .from(rdMarketingConversionCaptures)
        .where(
          and(
            eq(rdMarketingConversionCaptures.tenantId, cleanTenant),
            gte(rdMarketingConversionCaptures.conversionOccurredAt, windowStart),
            lte(rdMarketingConversionCaptures.conversionOccurredAt, windowEnd),
            or(...filterConditions)!,
          ),
        )
        .orderBy(desc(rdMarketingConversionCaptures.conversionOccurredAt))
        .limit(15);
    }
  } else if (savedCandidateRdIds.length > 0) {
    candidateRdRows = await db
      .select()
      .from(rdMarketingConversionCaptures)
      .where(
        and(
          eq(rdMarketingConversionCaptures.tenantId, cleanTenant),
          inArray(rdMarketingConversionCaptures.id, savedCandidateRdIds),
        ),
      );
  }

  const allDealIdsToLoad = [
    effectiveWinnerDealId,
    effectiveRdDealId,
    ...candidateRdRows.map((r) => r.dealId),
  ].filter((id): id is string => Boolean(id));

  const [dealsMap, conversationMessages] = await Promise.all([
    loadDealsMap(cleanTenant, allDealIdsToLoad),
    loadConversationMessages(
      cleanTenant,
      audit.conversationId,
      waCap?.messageId ?? null,
      waCap?.rawText ?? rule?.phrase ?? null,
    ),
  ]);

  const waDeal = effectiveWinnerDealId ? (dealsMap.get(effectiveWinnerDealId) ?? null) : null;
  const rdDeal =
    effectiveRdDealId && effectiveRdDealId !== effectiveWinnerDealId
      ? (dealsMap.get(effectiveRdDealId) ?? null)
      : effectiveRdDealId
        ? (dealsMap.get(effectiveRdDealId) ?? null)
        : null;

  const waCompareName = waCap?.pushName || winnerContact?.name || null;
  const candidates: InspectRdCandidateItem[] = candidateRdRows
    .map((cap) => {
      const deltaSeconds = Math.round(
        (referenceTime.getTime() - cap.conversionOccurredAt.getTime()) / 1000,
      );
      const withinStrictWindow = deltaSeconds >= -windowBeforeSec && deltaSeconds <= windowAfterSec;
      const sameDdd = Boolean(waDdd && cap.ddd && waDdd === cap.ddd);
      const sameContact = Boolean(
        audit.winnerContactId && cap.contactId && audit.winnerContactId === cap.contactId,
      );
      const nameSimilarity = computeLeadNameSimilarity(waCompareName, cap.leadName);

      return {
        rdCaptureId: cap.id,
        flowId: cap.flowId,
        flowName: cap.flowName ?? null,
        leadName: cap.leadName ?? null,
        phone: cap.phone ?? null,
        ddd: cap.ddd ?? null,
        email: cap.email ?? null,
        source: cap.source ?? null,
        campaign: cap.campaign ?? null,
        utmSource: cap.utmSource ?? null,
        utmMedium: cap.utmMedium ?? null,
        utmCampaign: cap.utmCampaign ?? null,
        utmContent: cap.utmContent ?? null,
        utmTerm: cap.utmTerm ?? null,
        landingPage: cap.landingPage ?? null,
        conversionOccurredAt: cap.conversionOccurredAt.toISOString(),
        deltaSeconds,
        nameSimilarity,
        withinStrictWindow,
        sameDdd,
        sameContact,
        matchStatus: cap.matchStatus,
        contactId: cap.contactId ?? null,
        deal: cap.dealId ? (dealsMap.get(cap.dealId) ?? null) : null,
      };
    })
    .sort((a, b) => {
      if (a.sameContact !== b.sameContact) return a.sameContact ? -1 : 1;
      if (a.withinStrictWindow !== b.withinStrictWindow) return a.withinStrictWindow ? -1 : 1;
      if (a.sameDdd !== b.sameDdd) return a.sameDdd ? -1 : 1;
      return Math.abs(a.deltaSeconds ?? 999999) - Math.abs(b.deltaSeconds ?? 999999);
    })
    .slice(0, 10);

  const rdDeltaSeconds =
    typeof signals.deltaSeconds === "number"
      ? signals.deltaSeconds
      : rdCap && waCap
        ? Math.round(
            (waCap.messageOccurredAt.getTime() - rdCap.conversionOccurredAt.getTime()) / 1000,
          )
        : null;
  const rdNameSim =
    typeof signals.nameSimilarity === "number"
      ? signals.nameSimilarity
      : rdCap
        ? computeLeadNameSimilarity(waCompareName, rdCap.leadName)
        : null;

  const reasonCode = asStr(signals.reason) || asStr(signals.conflictReason) || null;
  const applied = (audit.appliedAttribution || {}) as Record<string, unknown>;

  const explanation = buildAttributionExplanation({
    status: audit.status,
    direction: audit.direction,
    reasonCode,
    rulePhrase: rule?.phrase ?? null,
    primaryCampaign: rule?.primaryCampaign ?? asStr(signals.primaryCampaign),
    secondaryCampaign: rule?.secondaryCampaign ?? asStr(signals.secondaryCampaign),
    fixedSource: rule?.fixedSource ?? null,
    waDdd,
    rdDdd: rdCap?.ddd ?? null,
    rdFlowName: rdCap?.flowName ?? asStr(signals.rdFlowName),
    deltaSeconds: rdDeltaSeconds,
    nameSimilarity: rdNameSim,
    windowBeforeSec,
    windowAfterSec,
    hasWinnerDeal: Boolean(waDeal),
    hasLoserDeal: Boolean(audit.loserDealId || (rdDeal && waDeal && rdDeal.id !== waDeal.id)),
    loserDealArchived: Boolean(rdDeal?.isArchived),
    candidatesCount:
      savedCandidates.length || candidates.filter((c) => c.withinStrictWindow).length,
    nearbyInWindowCount: candidates.filter((c) => c.withinStrictWindow).length,
    nearbyExtendedCount: candidates.length,
  });

  return {
    type: "attribution",
    audit: {
      id: audit.id,
      status: audit.status,
      direction: audit.direction,
      confidenceScore: audit.confidenceScore ?? null,
      conversationId: audit.conversationId ?? null,
      winnerContactId: audit.winnerContactId ?? null,
      loserContactId: audit.loserContactId ?? null,
      winnerDealId: effectiveWinnerDealId,
      loserDealId: audit.loserDealId ?? null,
      waCaptureId: audit.waCaptureId ?? null,
      rdCaptureId: audit.rdCaptureId ?? null,
      reviewedByName: reviewerName,
      reviewedAt: audit.reviewedAt ? audit.reviewedAt.toISOString() : null,
      reviewNote: audit.reviewNote ?? null,
      createdAt: audit.createdAt.toISOString(),
      updatedAt: audit.updatedAt.toISOString(),
    },
    rule: rule
      ? {
          id: rule.id,
          phrase: rule.phrase,
          ruleType: rule.ruleType,
          primaryCampaign: rule.primaryCampaign,
          secondaryCampaign: rule.secondaryCampaign ?? null,
          fixedSource: rule.fixedSource ?? null,
          ambiguousRequiresReview: Boolean(rule.ambiguousRequiresReview),
          rdFlowIds: Array.isArray(rule.rdFlowIds) ? rule.rdFlowIds : [],
        }
      : null,
    explanation,
    whatsappContext: {
      contact: winnerContact
        ? {
            id: winnerContact.id,
            name: winnerContact.name,
            phone: winnerContact.phone ?? null,
            email: winnerContact.email ?? null,
            secondaryPhones: secondaryPhoneRows
              .filter((p) => p.phone !== winnerContact.phone)
              .map((p) => ({ phone: p.phone, label: p.label ?? null, type: p.type })),
            firstSource: winnerContact.firstSource ?? null,
            firstCampaign: winnerContact.firstCampaign ?? null,
            utmSource: winnerContact.utmSource ?? null,
            utmMedium: winnerContact.utmMedium ?? null,
            utmCampaign: winnerContact.utmCampaign ?? null,
            utmContent: winnerContact.utmContent ?? null,
            utmTerm: winnerContact.utmTerm ?? null,
          }
        : null,
      capture: waCap
        ? {
            id: waCap.id,
            rawText: waCap.rawText,
            phone: waCap.phone ?? null,
            ddd: waCap.ddd ?? null,
            pushName: waCap.pushName ?? null,
            messageOccurredAt: waCap.messageOccurredAt.toISOString(),
            messageId: waCap.messageId ?? null,
          }
        : null,
      deal: waDeal,
      messages: conversationMessages,
    },
    rdContext: {
      capture: rdCap
        ? {
            id: rdCap.id,
            flowId: rdCap.flowId,
            flowName: rdCap.flowName ?? null,
            leadName: rdCap.leadName ?? null,
            phone: rdCap.phone ?? null,
            ddd: rdCap.ddd ?? null,
            email: rdCap.email ?? null,
            conversionOccurredAt: rdCap.conversionOccurredAt.toISOString(),
            webhookReceivedAt: rdCap.webhookReceivedAt.toISOString(),
            conversionTimestampSource: rdCap.conversionTimestampSource,
            deltaSeconds: rdDeltaSeconds,
            nameSimilarity: rdNameSim,
            source: rdCap.source ?? null,
            campaign: rdCap.campaign ?? null,
            utmSource: rdCap.utmSource ?? null,
            utmMedium: rdCap.utmMedium ?? null,
            utmCampaign: rdCap.utmCampaign ?? null,
            utmContent: rdCap.utmContent ?? null,
            utmTerm: rdCap.utmTerm ?? null,
            landingPage: rdCap.landingPage ?? null,
            matchStatus: rdCap.matchStatus,
          }
        : null,
      loserContact: loserContact
        ? {
            id: loserContact.id,
            name: loserContact.name,
            phone: loserContact.phone ?? null,
            email: loserContact.email ?? null,
          }
        : null,
      deal: rdDeal,
      appliedAttribution: {
        source: asStr(applied.source) || rdCap?.source || waDeal?.source || null,
        campaign:
          asStr(applied.campaign) ||
          rdCap?.campaign ||
          waDeal?.campaign ||
          rule?.primaryCampaign ||
          null,
        utmSource: asStr(applied.utmSource) || rdCap?.utmSource || waDeal?.utmSource || null,
        utmMedium: asStr(applied.utmMedium) || rdCap?.utmMedium || waDeal?.utmMedium || null,
        utmCampaign:
          asStr(applied.utmCampaign) || rdCap?.utmCampaign || waDeal?.utmCampaign || null,
        utmContent: asStr(applied.utmContent) || rdCap?.utmContent || waDeal?.utmContent || null,
        utmTerm: asStr(applied.utmTerm) || rdCap?.utmTerm || waDeal?.utmTerm || null,
        landingPage:
          asStr(applied.landingPage) || rdCap?.landingPage || waDeal?.landingPage || null,
        entryChannel: asStr(applied.entryChannel) || waDeal?.entryChannel || null,
      },
    },
    candidates,
    windowConfig: {
      beforeSeconds: windowBeforeSec,
      afterSeconds: windowAfterSec,
      nearbySearchHours,
    },
  };
}

export async function inspectClassificationAuditCase(
  tenantId: string,
  auditId: string,
): Promise<ClassificationInspectPayload | null> {
  const cleanTenant = tenantId.trim();
  const cleanAuditId = auditId.trim();

  const [audit] = await db
    .select()
    .from(marketingCwrClassificationAudits)
    .where(
      and(
        eq(marketingCwrClassificationAudits.tenantId, cleanTenant),
        eq(marketingCwrClassificationAudits.id, cleanAuditId),
      ),
    )
    .limit(1);

  if (!audit) return null;

  const [refs, dealsMap, dealRawRows, productRows, stateRows, reviewerRows, convLinkRows] =
    await Promise.all([
      resolveCwrCustomFieldRefs(cleanTenant),
      loadDealsMap(cleanTenant, [audit.dealId]),
      db
        .select({ id: crmDeals.id, customFields: crmDeals.customFields })
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, cleanTenant), eq(crmDeals.id, audit.dealId)))
        .limit(1),
      db
        .select({
          id: crmDealProducts.id,
          name: crmDealProducts.name,
          quantity: crmDealProducts.quantity,
          unitPrice: crmDealProducts.unitPrice,
          totalPrice: crmDealProducts.totalPrice,
        })
        .from(crmDealProducts)
        .where(
          and(eq(crmDealProducts.tenantId, cleanTenant), eq(crmDealProducts.dealId, audit.dealId)),
        ),
      db
        .select()
        .from(marketingDealClassificationState)
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, cleanTenant),
            eq(marketingDealClassificationState.dealId, audit.dealId),
          ),
        )
        .limit(1),
      audit.reviewedBy
        ? db
            .select({ id: operators.id, name: operators.name })
            .from(operators)
            .where(and(eq(operators.tenantId, cleanTenant), eq(operators.id, audit.reviewedBy)))
            .limit(1)
        : Promise.resolve([]),
      !audit.conversationId
        ? db
            .select({ conversationId: crmConversationDeals.conversationId })
            .from(crmConversationDeals)
            .where(
              and(
                eq(crmConversationDeals.tenantId, cleanTenant),
                eq(crmConversationDeals.dealId, audit.dealId),
              ),
            )
            .orderBy(desc(crmConversationDeals.isActive), desc(crmConversationDeals.createdAt))
            .limit(1)
        : Promise.resolve([]),
    ]);

  const effectiveConversationId = audit.conversationId || convLinkRows[0]?.conversationId || null;
  const conversationMessages = await loadConversationMessages(
    cleanTenant,
    effectiveConversationId,
    null,
    null,
  );

  const dealBase = dealsMap.get(audit.dealId) ?? null;
  const dealRaw = dealRawRows[0] ?? null;
  const currentCwr = dealRaw ? readDealCwrClassification(refs, dealRaw.customFields) : null;
  const state = stateRows[0] ?? null;
  const reviewerName = reviewerRows[0]?.name ?? null;
  const evidence = (audit.evidence || {}) as Record<string, unknown>;
  const method = asStr(evidence.method) || (audit.aiModel ? "vertex_ai" : "deterministic_catalog");

  const checklist: InspectChecklistItem[] = [];
  if (productRows.length > 0) {
    checklist.push({
      label: "Produtos vinculados ao card",
      detail: productRows.map((p) => p.name).join(" · "),
      state: "ok",
    });
  } else {
    checklist.push({
      label: "Produtos no card",
      detail: "Nenhum produto vinculado no CRM — análise usou conversa, triagem e consultor.",
      state: "info",
    });
  }

  if (dealBase && dealBase.value > 0) {
    checklist.push({
      label: "Valor da negociação",
      detail: dealBase.value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }),
      state: "ok",
    });
  }

  if (dealBase?.operatorName) {
    checklist.push({
      label: "Responsável atual",
      detail: `${dealBase.operatorName}${dealBase.pipelineName ? ` (${dealBase.pipelineName})` : ""}`,
      state: "info",
    });
  }

  if (audit.catalogMachineId) {
    checklist.push({
      label: "Equipamento no catálogo oficial",
      detail: `${audit.newMachine || audit.catalogMachineId} (identificado no catálogo)`,
      state: "ok",
    });
  }

  if (state?.manualLocked) {
    checklist.push({
      label: "Trava manual ativa",
      detail:
        state.lockReason || "Gatilhos automáticos não alterarão mais os campos CWR deste card.",
      state: "warn",
    });
  }

  const headline =
    audit.status === "pending_review"
      ? "Sugestão abaixo da confiança mínima — aguardando sua validação"
      : audit.status === "skipped_locked"
        ? "Reavaliação ignorada porque o card está travado manualmente"
        : audit.previousLine && audit.newLine && audit.previousLine !== audit.newLine
          ? `Classificação atualizada: ${audit.previousLine} → ${audit.newLine}`
          : audit.newLine
            ? `Classificado como ${audit.newLine}${audit.newMachine ? ` (${audit.newMachine})` : ""}`
            : "Classificação registrada no Funil CWR";

  const summary =
    audit.rationale ||
    "Confira abaixo a conversa completa do cliente e os dados do card para validar a linha comercial.";

  const nextStepHint =
    audit.status === "pending_review"
      ? "Leia a conversa à esquerda e o card à direita. Se fizer sentido, ajuste se precisar e clique em 'Aprovar e Aplicar'."
      : "Você pode abrir o card completo, travar esta classificação para evitar mudanças futuras ou solicitar nova reavaliação.";

  return {
    type: "classification",
    audit: {
      id: audit.id,
      dealId: audit.dealId,
      conversationId: effectiveConversationId,
      triggerType: audit.triggerType,
      status: audit.status,
      previousLine: audit.previousLine ?? null,
      newLine: audit.newLine ?? null,
      previousMachine: audit.previousMachine ?? null,
      newMachine: audit.newMachine ?? null,
      catalogMachineId: audit.catalogMachineId ?? null,
      confidence: audit.confidence ?? null,
      rationale: audit.rationale ?? null,
      method,
      aiModel: audit.aiModel ?? null,
      aiTokensIn: audit.aiTokensIn ?? null,
      aiTokensOut: audit.aiTokensOut ?? null,
      reviewedByName: reviewerName,
      reviewedAt: audit.reviewedAt ? audit.reviewedAt.toISOString() : null,
      reviewNote: audit.reviewNote ?? null,
      createdAt: audit.createdAt.toISOString(),
    },
    explanation: {
      headline,
      summary,
      nextStepHint,
      reasonCode: null,
      checklist,
    },
    deal: dealBase
      ? {
          ...dealBase,
          currentLine: currentCwr?.semiPersonnalite ?? null,
          currentMachine: currentCwr?.machineOfInterest ?? null,
          manualLocked: Boolean(state?.manualLocked),
          lockReason: state?.lockReason ?? null,
          products: productRows.map((p) => ({
            id: p.id,
            name: p.name,
            quantity: Number(p.quantity || 1),
            unitPrice: Number(p.unitPrice || 0),
            totalPrice: Number(p.totalPrice || 0),
          })),
        }
      : null,
    messages: conversationMessages,
  };
}
