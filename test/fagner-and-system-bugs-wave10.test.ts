import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isSiteMirroredTriggerOnWhatsapp } from "../src/lib/valentina/industrial-delivery-context";
import { filterRecoveryMessagesForChannel } from "../src/lib/valentina/sdr-recovery";
import { mergeCollectedDataNonDestructive } from "../src/lib/livechat/site-whatsapp-mirror";
import {
  detectSiteWhatsappInterSectorConflict,
  summarizeSiteTriageNote,
} from "../src/lib/livechat/site-whatsapp-handoff";
import { claimsBotSpecialistCallback } from "../src/lib/triage/industrial-silence-policy";
import {
  alignIndustrialLineMentionInMessages,
  claimsIndustrialHandoffEffect,
} from "../src/lib/triage/industrial-handoff";
import { shouldBlockCommercialToSupportOverwrite } from "../src/lib/triage/industrial-final-classifier";
import { detectInvalidDocumentCandidateInText } from "../src/lib/triage/industrial-policy";
import {
  countRecentRodizioSkips,
  resolveEffectiveRodizioSkipWindowMs,
  shouldSkipApprovalConfirmationForMetaWindow,
  sortIndustrialRodizioCandidatesWithPendingLoad,
} from "../src/lib/triage/industrial-approval-store";
import { isBenignIndustrialSendCancellation } from "../src/lib/valentina/industrial-outbound";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import { getAiPersona } from "../src/lib/ai-persona";
import {
  DEFAULT_INDUSTRIAL_SCHEDULE,
  evaluateIndustrialBusinessHours,
} from "../src/lib/triage/industrial-business-hours";
import { buildIndustrialFollowUpJudgePrompt } from "../src/lib/triage/industrial-followup-ai";

const ROOT = path.resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("Wave 10 — Correções Auditoria Final de Semana (04/12 18h a 07/12 08h)", () => {
  test("W10.1 (Larissa Dias): protege trigger nativo do WhatsApp, filtra bot livechat no SdrRecovery e mescla dados Site→WA sem sobrescrever", () => {
    // 1. Identifica mensagem espelhada livechat dentro de conversa WhatsApp (não pode sequestrar trigger nativo)
    expect(isSiteMirroredTriggerOnWhatsapp("conv-1796473111941-idod", "livechat")).toBe(true);
    expect(isSiteMirroredTriggerOnWhatsapp("conv-1796473111941-idod", "meta")).toBe(false);
    expect(isSiteMirroredTriggerOnWhatsapp("conv-lc-cce721c6-0123", "livechat")).toBe(false);

    // 2. SdrRecovery no WhatsApp ignora mensagens espelhadas do site (`provider: "livechat"` — bot e client),
    // garantindo paridade com `readIndustrialDeliveryContext` (evita mascarar WA sem resposta e evita loop context_changed)
    const waRows = [
      { id: "lcx-bot-1", senderType: "bot", provider: "livechat" },
      { id: "lcx-client-1", senderType: "client", provider: "livechat" },
      { id: "wamid-1", senderType: "client", provider: "meta" },
      { id: "bot-meta-1", senderType: "bot", provider: "meta" },
    ];
    const filteredWa = filterRecoveryMessagesForChannel("conv-1796473111941-idod", waRows);
    expect(filteredWa.map((r) => r.id)).toEqual(["wamid-1", "bot-meta-1"]);
    // No canal Site, preserva tudo normalmente
    const filteredSite = filterRecoveryMessagesForChannel("conv-lc-cce721c6-0123", waRows);
    expect(filteredSite.map((r) => r.id)).toEqual([
      "lcx-bot-1",
      "lcx-client-1",
      "wamid-1",
      "bot-meta-1",
    ]);

    // 3. Mesclagem não-destrutiva de collectedData Site → WA
    const merged = mergeCollectedDataNonDestructive(
      {
        "NOME COMPLETO": { value: "Larissa Dias", status: "filled" },
        "MÁQUINA / PEÇA / INTERESSE": { value: "", status: "pending" },
      },
      {
        "NOME COMPLETO": { value: "Visitante", status: "filled" },
        "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora a Vácuo DZ280/2SE", status: "filled" },
        "RAMO / O QUE EMBALA": { value: "Alimentos a vácuo", status: "filled" },
      },
    );
    expect(merged["NOME COMPLETO"].value).toBe("Larissa Dias");
    expect(merged["MÁQUINA / PEÇA / INTERESSE"].value).toBe("Seladora a Vácuo DZ280/2SE");
    expect(merged["RAMO / O QUE EMBALA"].value).toBe("Alimentos a vácuo");

    // 4. Contratos de código: industrial-delivery-context prioriza ne(provider, "livechat") em WA
    const deliveryCtx = readSrc("src/lib/valentina/industrial-delivery-context.ts");
    expect(deliveryCtx).toContain('ne(messages.provider, "livechat")');
  });

  test("W10.2 (Rosi Monteiro): detecta conflito inter-setorial Site→WA, inclui alerta na nota interna, evita deal órfão e grava continuedTo/continuedFrom", () => {
    // Beatriz (Máquinas) no WA vs Pós-Venda / Assistência Técnica no Site => conflito!
    expect(
      detectSiteWhatsappInterSectorConflict({
        currentOperatorSectorNames: ["Máquinas"],
        currentOperatorFunnels: ["Máquinas"],
        siteTargetFunnel: "Assistência Técnica",
        siteSubflow: "3_AT",
      }),
    ).toBe(true);

    // Mesmo setor comercial => sem conflito
    expect(
      detectSiteWhatsappInterSectorConflict({
        currentOperatorSectorNames: ["Máquinas"],
        currentOperatorFunnels: ["Máquinas"],
        siteTargetFunnel: "Máquinas",
        siteSubflow: "MAQUINAS",
      }),
    ).toBe(false);

    // Operadora de Pós-Venda / Assistência Técnica => sem conflito para 3_AT
    expect(
      detectSiteWhatsappInterSectorConflict({
        currentOperatorSectorNames: ["Pós venda"],
        currentOperatorFunnels: ["Pós-Venda", "Assistência Técnica"],
        siteTargetFunnel: "Assistência Técnica",
        siteSubflow: "3_AT",
      }),
    ).toBe(false);

    const note = summarizeSiteTriageNote(
      {
        tenantId: "tecfag",
        siteConversationId: "conv-lc-b3e96f62",
        siteFlowId: "fs-1",
        cycle: "2026-12-05T15:00:00Z",
        route: {
          subflow: "3_AT",
          funnelStage: "assistencia_tecnica",
          targetFunnel: "Assistência Técnica",
          needsReview: false,
          reason: "declared_route",
        },
        data: { "NOME COMPLETO": { value: "Rosi Monteiro", status: "filled" } },
        clientName: "Rosi Monteiro",
        companyName: "Empresa Rosi",
      },
      "fagner_site_continuacao_v1",
      false,
      null,
      {
        activeOperatorName: "Beatriz Ribeiro",
        activeOperatorSectors: ["Máquinas"],
        suggestedOperatorName: "Raiane Aguiar",
        dealId: "deal-1796514354131-81635e",
      },
    );
    expect(note).toContain("ALERTA INTER-SETORIAL");
    expect(note).toContain("Beatriz Ribeiro");
    expect(note).toContain("Raiane Aguiar");
    expect(note).toContain("deal-1796514354131-81635e");

    // Contrato: site-whatsapp-handoff atribui operatorId quando hasActiveHuman e grava continuedTo/continuedFrom
    const handoffSrc = readSrc("src/lib/livechat/site-whatsapp-handoff.ts");
    expect(handoffSrc).toContain("operatorId: waPrep.hasActiveHuman ? rawSuggestion.suggestedOperatorId || null : null");
    expect(handoffSrc).toContain("continuedFrom: { conversationId: siteConversationId, channel: SITE_CHANNEL }");
    expect(handoffSrc).toContain('continuedTo: { conversationId: waConversationId, channel: "whatsapp" }');
  });

  test("W10.3 (Caio — R$ 89k): detecta promessa de retorno de especialista após reagendamento e promove para Aprovação SDR", () => {
    const caioReply = [
      "Perfeito, Caio! Já vou deixar tudo registrado para nosso especialista.",
      "Ele te procura na segunda-feira, a partir das 8h, para conversarmos sobre o projeto.",
    ];
    expect(claimsBotSpecialistCallback(caioReply)).toBe(true);
    expect(claimsIndustrialHandoffEffect(caioReply)).toBe(true);

    // Mensagem puramente neutra de reagendamento sem promessa de especialista NÃO dispara falso positivo
    expect(
      claimsBotSpecialistCallback([
        "Combinado! Quando puder na segunda, é só me responder por aqui que continuamos.",
      ]),
    ).toBe(false);

    const sdrSrc = readSrc("src/lib/valentina/sdr-engine.ts");
    expect(sdrSrc).toContain("rescheduledCallbackPromised");
    expect(sdrSrc).toContain("client_rescheduled_callback");
  });

  test("W10.4 (Antônio Lúcio): bloqueia sobrescrita MAQUINAS → 3_AT_TERCEIROS e MAQUINAS → 3_AT em cotação comercial com referência de máquina", () => {
    // Caso 1: cliente cita seladora Cetro parada como motivo para pedir proposta comercial Tecfag
    const blockCetro = shouldBlockCommercialToSupportOverwrite({
      currentSubflow: "MAQUINAS",
      suggestedSubflow: "3_AT_TERCEIROS",
      collectedData: {
        "MÁQUINA / PEÇA / INTERESSE": { value: "Datador novo (proposta)", status: "filled" },
        "VOLUME / PRODUÇÃO": { value: "2.000 pacotes/mês", status: "filled" },
      },
      conversationExcerpt:
        "Cliente: Ela esta parada, comprei uma seladora com esteira. Da CETRO. Qual é a proposta de voces para datador novo?",
    });
    expect(blockCetro.blocked).toBe(true);
    expect(blockCetro.reason).toBe("commercial_quote_with_competitor_context");

    // Caso 2: cliente envia foto de etiqueta HP351 da Tecfag como referência durante cotação de datador novo
    const blockRefPhoto = shouldBlockCommercialToSupportOverwrite({
      currentSubflow: "MAQUINAS",
      suggestedSubflow: "3_AT",
      collectedData: {
        "MÁQUINA / PEÇA / INTERESSE": { value: "Proposta para novo datador", status: "filled" },
        "VOLUME / PRODUÇÃO": { value: "2.000 pacotes/mês", status: "filled" },
      },
      conversationExcerpt:
        "Cliente: [Mídia: foto da etiqueta HP351 Tecfag] Quero orçamento de um datador novo para 2.000 pacotes por mês.",
      botClosingMessages: ["Perfeito! Vou encaminhar sua solicitação de orçamento para nosso especialista comercial."],
    });
    expect(blockRefPhoto.blocked).toBe(true);
    expect(blockRefPhoto.reason).toBe("commercial_quote_with_owned_machine_reference");

    // Caso 3: pedido REAL de assistência técnica/defeito sem intenção de compra nova NÃO é bloqueado
    const allowRealSupport = shouldBlockCommercialToSupportOverwrite({
      currentSubflow: "MAQUINAS",
      suggestedSubflow: "3_AT",
      collectedData: {
        "MÁQUINA / PEÇA / INTERESSE": { value: "Manutenção seladora Tecfag", status: "filled" },
      },
      conversationExcerpt:
        "Cliente: Minha seladora da Tecfag parou de funcionar e não esquenta, preciso de assistência técnica para consertar.",
    });
    expect(allowRealSupport.blocked).toBe(false);
  });

  test("W10.5 (Ana Paula Milaré & Rafael Naves): Decisor limita thinkingBudget/maxOutputTokens, faz retry sem thinking e calibra EXACTA TC1", () => {
    const decisorRuntime = readSrc("src/lib/triage/industrial-decisor-runtime.ts");
    expect(decisorRuntime).toContain("maxOutputTokens: 2048");
    expect(decisorRuntime).toContain("thinkingBudget: 512");
    expect(decisorRuntime).toContain("thinkingBudget: 0");
    expect(decisorRuntime).toContain("industrial_decisor_retry_no_thinking");
    expect(decisorRuntime).toContain("EXACTA TC1");
    expect(decisorRuntime).toContain("alfinetes de segurança");
  });

  test("W10.6 (Jhonatan & Luiz Carlos): detecta CPF/CNPJ com erro de digitação sem confundir celular e preserva subfluxos inequívocos", () => {
    // CPF inválido de Jhonatan (12157730601 — dígito verificador falha)
    const jhonatanDoc = detectInvalidDocumentCandidateInText("12157730601", {
      botAskedDocumentRecently: true,
    });
    expect(jhonatanDoc).toEqual({ kind: "cpf", digits: "12157730601" });

    // CNPJ de 13 dígitos de Luiz Carlos (1999952300011 — falta 1 dígito)
    const luizDoc = detectInvalidDocumentCandidateInText("1999952300011", {
      botAskedDocumentRecently: true,
    });
    expect(luizDoc).toEqual({ kind: "cnpj", digits: "1999952300011" });

    // Celular brasileiro em contexto normal NÃO é confundido com CPF inválido
    expect(
      detectInvalidDocumentCandidateInText("Pode me chamar no WhatsApp 14998765432", {
        botAskedDocumentRecently: false,
      }),
    ).toBeNull();

    // Telefone DDI 55 + DDD + 9 dígitos (13 dígitos) NÃO é confundido com CNPJ
    expect(
      detectInvalidDocumentCandidateInText("5514998765432", {
        botAskedDocumentRecently: false,
      }),
    ).toBeNull();

    // Documento válido retorna null (não é inválido!)
    expect(
      detectInvalidDocumentCandidateInText("24.372.481/0001-24", {
        botAskedDocumentRecently: true,
      }),
    ).toBeNull();

    // Contrato: sdr-engine corrige falso positivo de "como" em frases declarativas fora de horário
    const sdrSrc = readSrc("src/lib/valentina/sdr-engine.ts");
    expect(sdrSrc).toContain("trimmed.includes(\"?\") && INTERROGATIVE_QUESTION_KEYWORDS.test(trimmed)");
    expect(sdrSrc).toContain("preserveSubflowOnDocumentTypoEscalation");
  });

  test("W10.7 (Anderson): retry imediato em messagesToSend vazio no SdrEngine industrial", () => {
    const sdrSrc = readSrc("src/lib/valentina/sdr-engine.ts");
    expect(sdrSrc).toContain('retryReason: "empty_messages_to_send"');
    expect(sdrSrc).toContain("executando 1 retry imediato");
  });

  test("W10.8 (Melissa, Mario/Regian, Natan/Ana Paula, LP Personnalité): off-hours directory, alinhamento pós-Decisor e anti-overpromising", () => {
    // 1. Prompt fora do expediente NÃO marca operador como "Status: Disponível"
    const offHoursPrompt = buildTecfagFagnerPrompt({
      aiPersona: getAiPersona("tecfag"),
      knowledgeContext: "",
      conversationHistoryText: "",
      batchSummary: "Quero falar com a Melissa",
      currentDataSummary: {},
      cnpjDirective: "",
      firstMessageRule: "",
      hasPreviousEmoji: false,
      hasPreviousAudio: false,
      businessHours: evaluateIndustrialBusinessHours(
        new Date("2026-12-05T02:33:00.000Z"), // Sexta 23:33 BRT (fora do expediente)
        DEFAULT_INDUSTRIAL_SCHEDULE,
      ),
      systemOperators: [
        { id: "op-melissa", name: "Melissa", sectorName: "Máquinas", isInActiveFlow: true },
      ],
    });
    expect(offHoursPrompt).toContain("Fora do expediente humano agora");
    expect(offHoursPrompt).not.toContain('Nome: "Melissa" | Setor: Máquinas | Status: Disponível');
    expect(offHoursPrompt).toContain("desenvolvemos/fabricamos máquinas sob encomenda do zero");

    // 2. Pós-Decisor SEMI-INDUSTRIAL reescreve menção indevida à "divisão Personnalité"
    const aligned = alignIndustrialLineMentionInMessages(
      [
        "Perfeito, Mario! Já vou encaminhar seu pedido para um especialista da nossa divisão Personnalité analisar.",
      ],
      "SEMI-INDUSTRIAL",
    );
    expect(aligned[0]).not.toMatch(/personnalit/i);
    expect(aligned[0]).toContain("nosso especialista comercial");

    // Quando confirmado PERSONNALITE, preserva intacto
    const keptPersonnalite = alignIndustrialLineMentionInMessages(
      ["Vou encaminhar para nosso especialista da divisão Personnalité."],
      "PERSONNALITE",
    );
    expect(keptPersonnalite[0]).toContain("Personnalité");

    // 3. Turno 1 LP Personnalité não carimba Análise e revisão humana durante coleta
    const sdrSrc = readSrc("src/lib/valentina/sdr-engine.ts");
    expect(sdrSrc).toContain("isCollectingUnclassifiedPremiumLead");
  });

  test("W10.9 (Rodízio fim de semana — Jhordan 6/6 & Beatriz/Victor 0/18): onda justa de pendências + janela 72h no FDS", () => {
    // 1. Janela 24h em quarta-feira normal (compatível com Wave 5) vs 72h na segunda de manhã
    const wedMs = Date.parse("2026-12-02T20:00:00.000Z"); // Qua 17h BRT
    expect(resolveEffectiveRodizioSkipWindowMs(wedMs)).toBe(24 * 60 * 60 * 1000);

    const monMorningMs = Date.parse("2026-12-07T11:30:00.000Z"); // Seg 08:30 BRT
    expect(resolveEffectiveRodizioSkipWindowMs(monMorningMs)).toBe(72 * 60 * 60 * 1000);
    // Skip da sexta à tarde (62h antes) continua ativo na segunda de manhã!
    expect(
      countRecentRodizioSkips(["2026-12-04T20:00:00.000Z"], monMorningMs),
    ).toBe(1);

    // 2. Cenário exato Personnalité no FDS: Jhordan muito atrás no acumulado histórico (10 vs 20/21/22),
    //    6 leads acumulados sem aprovação -> Jhordan NÃO pode levar 6/6!
    const personnaliteOps = [
      { id: "op-jhordan", leadsReceivedCount: 10, compensation: 0 },
      { id: "op-pamela", leadsReceivedCount: 20, compensation: 0 },
      { id: "op-denis", leadsReceivedCount: 21, compensation: 0 },
      { id: "op-diana", leadsReceivedCount: 22, compensation: 0 },
    ];
    const pending = new Map<string, number>();
    const chosen: string[] = [];
    for (let i = 0; i < 6; i++) {
      const next = sortIndustrialRodizioCandidatesWithPendingLoad(
        personnaliteOps,
        pending,
        monMorningMs,
      )[0];
      chosen.push(next.id);
      pending.set(next.id, (pending.get(next.id) || 0) + 1);
    }
    const jhordanCount = chosen.filter((id) => id === "op-jhordan").length;
    expect(jhordanCount).toBeLessThanOrEqual(2);
    // Todos os 4 vendedores elegíveis devem receber ao menos 1 pré-sugestão em 6 leads
    expect(new Set(chosen).size).toBe(4);
  });

  test("W10.10 (hconf-* Meta 24h guard): omite texto livre hconf-* quando janela Meta expirou, preservando Site e Baileys", () => {
    expect(
      shouldSkipApprovalConfirmationForMetaWindow({
        isSiteConversation: false,
        activeProvider: "meta",
        metaWindowOpen: false,
      }),
    ).toBe(true);

    expect(
      shouldSkipApprovalConfirmationForMetaWindow({
        isSiteConversation: false,
        activeProvider: "meta",
        metaWindowOpen: true,
      }),
    ).toBe(false);

    expect(
      shouldSkipApprovalConfirmationForMetaWindow({
        isSiteConversation: true,
        activeProvider: "livechat",
        metaWindowOpen: false,
      }),
    ).toBe(false);

    expect(
      shouldSkipApprovalConfirmationForMetaWindow({
        isSiteConversation: false,
        activeProvider: "baileys",
        metaWindowOpen: false,
      }),
    ).toBe(false);
  });

  test("W10.11 (Jonata, Kia, Raimundo): cancelamento benigno pós-handoff, follow-up qualitativo e bloqueio de fotos em subfluxos operacionais", () => {
    // 1. Jonata: failed com fluxo já promovido para awaiting_approval/transferred é benigno
    expect(
      isBenignIndustrialSendCancellation({
        reason: "failed",
        errorMessage: "",
        flowAlreadyHandedOffOrAwaitingApproval: true,
      }),
    ).toBe(true);
    expect(
      isBenignIndustrialSendCancellation({
        reason: "failed",
        errorMessage: "",
        flowAlreadyHandedOffOrAwaitingApproval: false,
      }),
    ).toBe(false);

    // 2. Kia: prompt de follow-up proíbe repetir pergunta quantitativa após cliente dizer que não sabe
    const fuPrompt = buildIndustrialFollowUpJudgePrompt({
      tenantId: "tecfag",
      conversationId: "conv-kia",
      personaName: "Fagner",
      personaCompany: "Tecfag",
      stage: 1,
      channel: "whatsapp",
      silenceMinutes: 30,
      now: new Date("2026-12-06T14:00:00Z"),
      subflow: "MAQUINAS",
      targetFunnel: "Máquinas",
      collectedData: {},
      missingFields: ["production"],
      recentMessages: [
        { senderType: "client", sentAt: "2026-12-06T13:20:00Z", content: "Ainda não sei quantos potes por dia, não entendo muito" },
      ],
    });
    expect(fuPrompt).toContain("PROIBIDO repetir pergunta de volume quantitativo exato");

    // 3. Raimundo: fotos comerciais bloqueadas em 3_AT, POS_VENDA, 4A_RASTREAR e financeiro
    const sdrSrc = readSrc("src/lib/valentina/sdr-engine.ts");
    expect(sdrSrc).toContain("INDUSTRIAL_PHOTO_BLOCKED_SUBFLOWS");
    expect(sdrSrc).toContain("!isIndustrialPhotoBlockedBySubflow");
  });
});
