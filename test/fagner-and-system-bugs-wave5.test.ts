import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  hasActiveTechnicalSupportComplaint,
  isAwaitingPromisedClientAttachment,
  isClientDecliningTriage,
  isFutureSeasonalDeferredContact,
  isMetaOperationalInterestPlaceholder,
  isValidIndustrialPersonName,
  isVideoResendOrMediaNotOpeningRequest,
  promisesBotWillSendVideo,
  type IndustrialRoute,
} from "../src/lib/triage/industrial-policy";
import { evaluateIndustrialClientMessages } from "../src/lib/triage/industrial-handoff";
import { isValidKnownContactName } from "../src/lib/triage/known-client-lookup";
import { buildIndustrialReactivationPatch } from "../src/lib/triage/industrial-silence-policy";
import { searchIndustrialCatalogEntries } from "../src/lib/valentina/knowledge-service";
import {
  countRecentRodizioSkips,
  sortIndustrialRodizioCandidatesWithPendingLoad,
} from "../src/lib/triage/industrial-approval-store";
import { buildAccountUpdatePayloadFromCnpjDetails } from "../src/lib/crm/cnpj-account-mapper";
import {
  isNonRetryableMetaPresenceError,
  MAX_META_READ_WAMID_AGE_MS,
} from "../src/lib/whatsapp/meta-presence";
import { isRdCrmUnconfiguredError } from "../src/lib/rdCrmService";
import { detectTriageQualityFlags } from "../src/lib/mcp/valem-tecfag-mcp-triage-tools";

describe("Wave 5 — 14 Bugs Técnicos do Fagner e do Sistema (02/12/2026)", () => {
  test("F1 (Roberto vs Waldemar): recusa de comprar outra máquina com defeito ativo NÃO encerra fluxo de Assistência Técnica", () => {
    const robertoBatch =
      "Desculpa não ter respondido correria na verdade meu uso e caseiro e a seladora parou de fazer vaco com pouco tempo de uso e não consegui arrumar\nMais no momento não tenho interesse em outra";
    expect(hasActiveTechnicalSupportComplaint(robertoBatch)).toBe(true);
    expect(isClientDecliningTriage(robertoBatch)).toBe(false);

    // Já o caso Waldemar ("consegui consertar os meus") NÃO é defeito pendente
    const waldemarText =
      "Boa tarde. Seria sobre túnel de encolhimento. Mais consegui consertar os meus";
    expect(hasActiveTechnicalSupportComplaint(waldemarText)).toBe(false);

    // Desistência comercial pura continua encerrando limpo
    expect(isClientDecliningTriage("Boa tarde, por enquanto não tenho interesse. Obrigado")).toBe(
      true,
    );
  });

  test("F2 (Mauricio / TDM100P): trava de qualificação preserva ficha factual da TDM-P citada no histórico", () => {
    const historyAndTurn = [
      "A maquina que uso aqui é para produtos em po e graos.",
      "Fagner: Claro! Para eu te passar as informações corretas, você se refere à Dosadora TDM100P ou à Envasadora Peristáltica HZK160?",
    ].join("\n");

    const catalogBlock = searchIndustrialCatalogEntries(historyAndTurn, undefined, [], 10, {
      suppressModelListingUntilQualified: true,
    });

    expect(catalogBlock).toContain("REFERÊNCIA FACTUAL DOS MODELOS JÁ CITADOS");
    expect(catalogBlock).toContain("TDM-P");
    expect(catalogBlock.toLowerCase()).toContain("dosar pós");
    expect(catalogBlock).toContain("TRAVA DE QUALIFICAÇÃO ATIVA");
  });

  test("F3 (Pedro Salvador / BRF S.A.): reabertura de ciclo abandoned antigo limpa demanda antiga e preserva identidade", () => {
    const completedAt = new Date("2026-11-30T17:34:28.506Z");
    const now = new Date("2026-12-02T19:53:29.000Z");

    const patch = buildIndustrialReactivationPatch({
      outcome: "abandoned",
      followUpStage: 3,
      completedAt,
      now,
      clientMessage:
        "Boa tarde! Aqui é o Pedro Salvador, da MBRF de Uberlândia/MG. Preciso de orçamento de 2 datadores hot stamping, com controle digital de temperatura e tempo.",
      metadata: {
        funnelStage: "sem_resposta",
        targetFunnel: "Máquinas",
        subflow: "MAQUINAS",
        noResponseAt: completedAt.toISOString(),
      },
      collectedData: {
        "NOME COMPLETO": { value: "Pedro Salvador", status: "filled" },
        EMPRESA: { value: "BRF S.A.", status: "filled" },
        "CNPJ OU CPF": { value: "01.838.723/0438-70", status: "filled" },
        _RECEITA_FEDERAL: { razaoSocial: "BRF S.A.", capitalSocial: "R$ 13.653.417.953,36" },
        _KNOWN_COMPANY_CONFIRMED: { value: "true", status: "filled" },
        "MÁQUINA / PEÇA / INTERESSE": {
          value: "Seladora contínua horizontal com esteira",
          status: "filled",
        },
        "VOLUME / PRODUÇÃO": { value: "produção alta", status: "filled" },
        "SETOR / FUNIL DE DESTINO": { value: "Máquinas", status: "filled" },
      },
    });

    expect(patch.shouldReactivate).toBe(true);
    expect(patch.demandReset).toBe(true);
    expect(patch.collectedData?.["NOME COMPLETO"]).toEqual({
      value: "Pedro Salvador",
      status: "filled",
    });
    expect(patch.collectedData?.["EMPRESA"]).toEqual({ value: "BRF S.A.", status: "filled" });
    expect(patch.collectedData?.["CNPJ OU CPF"]).toEqual({
      value: "01.838.723/0438-70",
      status: "filled",
    });
    expect(patch.collectedData?.["MÁQUINA / PEÇA / INTERESSE"]).toBeUndefined();
    expect(patch.collectedData?.["VOLUME / PRODUÇÃO"]).toBeUndefined();
    expect(patch.metadata.targetFunnel).toBeNull();
    expect(Array.isArray(patch.metadata.previousTriages)).toBe(true);

    // Retorno rápido (< 12h) respondendo pergunta pendente do mesmo equipamento NÃO reseta demanda
    const quickContinuation = buildIndustrialReactivationPatch({
      outcome: "abandoned",
      followUpStage: 2,
      completedAt: new Date("2026-12-02T17:00:00.000Z"),
      now: new Date("2026-12-02T19:00:00.000Z"),
      clientMessage: "2000 pacotes por dia",
      metadata: { funnelStage: "sem_resposta", targetFunnel: "Máquinas" },
      collectedData: {
        "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora a vácuo", status: "filled" },
      },
    });
    expect(quickContinuation.demandReset).toBe(false);
    expect(quickContinuation.collectedData).toBeUndefined();
  });

  test("F4 (Maiara Souza): detecta quando o bot acabou de pedir anexo no chat sem mídia recebida", () => {
    expect(
      isAwaitingPromisedClientAttachment({
        botMessages: [
          "Obrigado, Maiara.",
          "Já registrei seus dados. Agora é só anexar o arquivo do pedido de compra aqui no chat.",
        ],
        hasMediaInBatch: false,
      }),
    ).toBe(true);

    // Quando a mídia já chegou no lote atual, libera conclusão normalmente
    expect(
      isAwaitingPromisedClientAttachment({
        botMessages: ["Obrigado, Maiara. Recebi o arquivo do pedido de compra."],
        hasMediaInBatch: true,
      }),
    ).toBe(false);
  });

  test("F5 (Sergio - KLF): bloqueia rótulo sujo CRM em NOME COMPLETO e encerra retorno futuro distante sem pedido de orçamento", () => {
    expect(isValidIndustrialPersonName("Sergio - 0022085 - PEÇAS - KLF")).toBe(false);
    expect(isValidKnownContactName("Sergio - 0022085 - PEÇAS - KLF")).toBe(false);
    expect(isValidIndustrialPersonName("FAGNER | Lucas Franco de Lima")).toBe(false);
    expect(isValidIndustrialPersonName("Daniela - Suprimentos Audaxco 0023660")).toBe(false);
    expect(isValidIndustrialPersonName("Sergio Almeida")).toBe(true);
    expect(isValidKnownContactName("Sergio Almeida")).toBe(true);

    const sergioMsg =
      "Boa tarde. Logo logo no início do ano faremos contato pois é um Produto usado na festa juninas";
    expect(isFutureSeasonalDeferredContact(sergioMsg)).toBe(true);
    expect(isClientDecliningTriage(sergioMsg)).toBe(true);

    // Se o cliente pedir orçamento agora para se planejar para o ano que vem, NÃO encerra
    const planningQuoteMsg =
      "No início do ano faremos contato para comprar, mas preciso de um orçamento agora para me planejar";
    expect(isFutureSeasonalDeferredContact(planningQuoteMsg)).toBe(false);
    expect(isClientDecliningTriage(planningQuoteMsg)).toBe(false);
  });

  test("F6 (Nelson Filho): intercepta promessa vaga do bot de enviar/verificar vídeos diretamente", () => {
    expect(
      promisesBotWillSendVideo("Claro! Posso verificar os vídeos e mais detalhes para você."),
    ).toBe(true);
    expect(
      promisesBotWillSendVideo(
        "Como assistente virtual não consigo enviar vídeos diretamente por aqui, mas nosso especialista envia os vídeos assim que eu anotar seus dados.",
      ),
    ).toBe(false);

    const route: IndustrialRoute = {
      subflow: "MAQUINAS",
      funnelStage: "maquinas",
      targetFunnel: "Máquinas",
      needsReview: false,
      reason: "intent",
    };
    const evaluated = evaluateIndustrialClientMessages({
      result: { status: "collecting", operator: null, deal: null },
      route,
      data: { "MÁQUINA / PEÇA / INTERESSE": { value: "HZK160", status: "filled" } },
      messages: [
        "Claro! Posso verificar os vídeos e mais detalhes para você.",
        "O que exatamente você pretende envasar ou selar?",
      ],
    });
    expect(evaluated.needsGeminiRewrite).toBe(true);
  });

  test("F7 (PORTARIA / MEGA RIO): bloqueia meta-rótulo de vídeo e detecta pedido de reenvio de vídeo", () => {
    expect(isMetaOperationalInterestPlaceholder("Vídeo de máquina e análise de desconto")).toBe(
      true,
    );
    expect(isMetaOperationalInterestPlaceholder("Reenvio de vídeo")).toBe(true);
    expect(isMetaOperationalInterestPlaceholder("Seladora a vácuo DZ280/2SE")).toBe(false);
    expect(
      isVideoResendOrMediaNotOpeningRequest(
        "TEM ESSE VÍDEO AQUI PODE ME ENVIAR DE NOVO AQUI NÃO ESTÁ ABRINDO",
      ),
    ).toBe(true);
  });

  test("F8 (Davi / FISGO): calibragem de dosadoras/empacotadoras de sachês até ~10.000 un/dia presente no decisor", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/lib/triage/industrial-decisor-runtime.ts"),
      "utf8",
    );
    expect(src).toContain("10.000 sachês");
    expect(src).toContain("SB1000F");
  });

  test("S1 (MetaPresence #100): classifica erros não-retentáveis e respeita limite de idade de 14 dias", () => {
    expect(isNonRetryableMetaPresenceError("(#100) Invalid parameter")).toBe(true);
    expect(isNonRetryableMetaPresenceError("Message not found")).toBe(true);
    expect(isNonRetryableMetaPresenceError("HTTP 503 Service Unavailable")).toBe(false);
    expect(MAX_META_READ_WAMID_AGE_MS).toBe(14 * 24 * 60 * 60 * 1000);
  });

  test("S2 (RD CRM sem OAuth): identifica erro de token não configurado para evitar spam de erro", () => {
    expect(
      isRdCrmUnconfiguredError(
        new Error(
          "[RD CRM] Nenhum refresh_token disponível para tenant tecfag. Autorize o app via OAuth callback.",
        ),
      ),
    ).toBe(true);
    expect(isRdCrmUnconfiguredError(new Error("HTTP 500 Internal Server Error"))).toBe(false);
  });

  test("S3 (Site→WA): cron de follow-up preserva outcome='transferred' em sessões migradas ao WhatsApp", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/lib/valentina/sdr-followup-engine.ts"),
      "utf8",
    );
    expect(src).toContain('meta.handoffStatus === "continued_to_whatsapp"');
    expect(src).toContain(
      'conv?.queueState === "meus" || isMigratedToWhatsapp ? "transferred" : "abandoned"',
    );
  });

  test("S4 (CRM 409): API trata CrmConcurrencyError como warn e modal faz retry seguro sem conflito no mesmo campo", () => {
    const apiSrc = fs.readFileSync(
      path.join(process.cwd(), "src/routes/api/crm/deals/$dealId.ts"),
      "utf8",
    );
    const modalSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/crm/DealDetailModal.tsx"),
      "utf8",
    );
    expect(apiSrc).toContain("err instanceof CrmConcurrencyError");
    expect(modalSrc).toContain("hasSameFieldConflict");
    expect(modalSrc).toContain("_retriedOnConflict");
  });

  test("S5 (Auditoria MCP): transferência nominal direta não dispara falso positivo low_field_completion", () => {
    const baseInput = {
      monitoringState: "transferred",
      handoffIssue: null,
      outcome: "transferred",
      queueState: "meus",
      metrics: {
        clientMessages: 4,
        aiMessages: 4,
        humanMessages: 0,
        firstResponseSeconds: 32,
        lastMessageSender: "client" as const,
        lastMessageAt: new Date().toISOString(),
        waitingMinutes: 5,
      },
      fieldsPercentage: 25,
      linkedDealsCount: 2,
      hasTargetFunnel: true,
    };

    expect(
      detectTriageQualityFlags({ ...baseInput, isDirectOperatorTransfer: true }),
    ).not.toContain("low_field_completion");
    expect(detectTriageQualityFlags({ ...baseInput, isDirectOperatorTransfer: false })).toContain(
      "low_field_completion",
    );
  });

  test("S6 (provider system + higienização acc-hb-21 + rotação justa do Rodízio Personnalité)", () => {
    // 6a: eventos internos usam provider: "system" (não default "baileys")
    const handoffStoreSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/triage/industrial-handoff-store.ts"),
      "utf8",
    );
    const dealContextSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/crm/conversation-deal-context.ts"),
      "utf8",
    );
    expect(handoffStoreSrc).toContain('provider: "system"');
    expect(dealContextSrc).toContain('provider: "system"');

    // 6b: higienização de nome/tradeName poluído ("FAGNER | Lucas Franco de Lima") com Receita
    const payload = buildAccountUpdatePayloadFromCnpjDetails(
      {
        cnpj: "50770643000192",
        cleanCnpj: "50770643000192",
        cnpjFormatted: "50.770.643/0001-92",
        razaoSocial: "AUDAX QUIMICA INDUSTRIA E COMERCIO DE PRODUTOS PARA HIGIENE E LIMPEZA LTDA",
      },
      {
        id: "acc-hb-21",
        name: "FAGNER | Lucas Franco de Lima",
        tradeName: "FAGNER | Lucas Franco de Lima",
      } as Parameters<typeof buildAccountUpdatePayloadFromCnpjDetails>[1],
    );
    expect(payload.name).toBe(
      "AUDAX QUIMICA INDUSTRIA E COMERCIO DE PRODUTOS PARA HIGIENE E LIMPEZA LTDA",
    );
    expect(payload.tradeName).toBeNull();

    // 6c: Rodízio Personnalité rotaciona após override no mesmo setor + desempate LRU justo
    const nowMs = Date.parse("2026-12-02T20:00:00.000Z");
    expect(
      countRecentRodizioSkips(["2026-12-02T19:00:00.000Z", "2026-11-30T10:00:00.000Z"], nowMs),
    ).toBe(1);

    const sortedAfterSkip = sortIndustrialRodizioCandidatesWithPendingLoad(
      [
        {
          id: "op-1791376776876", // Jhordan — foi preterido 2x hoje no mesmo setor
          leadsReceivedCount: 2,
          compensation: 0,
          recentSkippedAt: ["2026-12-02T19:40:00.000Z", "2026-12-02T18:00:00.000Z"],
        },
        {
          id: "op-1791376744668", // Diana — recebeu 3, último há mais tempo
          leadsReceivedCount: 3,
          compensation: 0,
          recentLeads: [{ receivedAt: "2026-12-02T14:00:00.000Z" }],
        },
        {
          id: "op-1794224168499", // Pamela — recebeu 3, mais recente que Diana
          leadsReceivedCount: 3,
          compensation: 0,
          recentLeads: [{ receivedAt: "2026-12-02T18:00:00.000Z" }],
        },
      ],
      new Map(),
      nowMs,
    );

    // Diana (virtual=3, mais antiga) > Pamela (virtual=3, mais recente) > Jhordan (virtual=2+2=4)
    expect(sortedAfterSkip[0].id).toBe("op-1791376744668");
    expect(sortedAfterSkip[1].id).toBe("op-1794224168499");
    expect(sortedAfterSkip[2].id).toBe("op-1791376776876");
  });
});
