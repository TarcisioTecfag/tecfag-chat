import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  detectInformativeSubflowFromBotMessages,
  extractTecfagStoreCategoryFromUrl,
} from "../src/lib/triage/industrial-policy";
import { evaluateIndustrialSilence } from "../src/lib/triage/industrial-silence-policy";
import {
  evaluateIndustrialMachineSuggestionGate,
  hasExplicitMachineModelCode,
} from "../src/lib/valentina/sdr-tecfag-prompt";
import { guardVtexMessages } from "../src/lib/vtex/turn";

describe("Wave 6 — 6 Achados Técnicos da Auditoria 02/12 18h – 03/12 08h35", () => {
  test("W6.1 (Anna Cler): coerção determinística para 5C_COMPRAS/5B_CURRICULO quando bot direciona a adm@tecfag.com.br ou Sólides", () => {
    expect(
      detectInformativeSubflowFromBotMessages([
        "Boa noite! Sou o Fagner, assistente virtual do Grupo Tecfag.",
        "Agradeço o seu contato. Para que nossa equipe responsável possa analisar a proposta de serviços, por gentileza, envie a apresentação para o e-mail: adm@tecfag.com.br",
      ]),
    ).toBe("5C_COMPRAS");

    expect(
      detectInformativeSubflowFromBotMessages([
        "Para enviar seu currículo, acesse nosso portal: https://grupotecfag.vagas.solides.com.br",
      ]),
    ).toBe("5B_CURRICULO");

    // Se ainda há pergunta pendente no balão, não força encerramento
    expect(
      detectInformativeSubflowFromBotMessages([
        "Se for parceria envie para adm@tecfag.com.br. Você busca comprar alguma máquina?",
      ]),
    ).toBeNull();
  });

  test("W6.2 (Rosemeire / Natuice Sorvetes): syncContactDataFromTriage não grava cnpjDetails sintético e known-client-db ignora empresa recém-digitada sem CNPJ", () => {
    const sdrSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/valentina/sdr-engine.ts"),
      "utf8",
    );
    const knownDbSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/triage/known-client-db.ts"),
      "utf8",
    );

    expect(sdrSrc).not.toContain(
      "updates.cnpjDetails = { ...currentCnpjDetails, razaoSocial: companyVal.trim() };",
    );
    expect(knownDbSrc).not.toContain("!companyFromCnpj &&\n          !doc");
    expect(knownDbSrc).toContain("const isOnlyUnverifiedCurrentCycleCompany =\n          !doc &&");
  });

  test("W6.3 (Luis Alves): abandono parcial no Site fora do expediente aguarda abertura das 08h para migração WhatsApp em vez de morrer às 20h", () => {
    const startedAt = new Date("2026-12-02T21:46:35.000Z"); // 18:46 BRT
    const lastBotAt = new Date("2026-12-02T21:48:16.000Z"); // 18:48 BRT
    const at20hBrt = new Date("2026-12-02T23:00:15.000Z"); // 20:00 BRT (fora do expediente)
    const nextMorningOpenBrt = new Date("2026-12-03T11:35:00.000Z"); // 08:35 BRT (dentro do expediente)

    const baseMessages = [
      { id: "m1", senderType: "client", content: "Informação dz260", sentAt: startedAt },
      {
        id: "m2",
        senderType: "bot",
        content: "O que pretende embalar?",
        sentAt: new Date("2026-12-02T21:47:03.000Z"),
      },
      {
        id: "m3",
        senderType: "client",
        content: "Queijo, linguiça, legumes e polpa",
        sentAt: new Date("2026-12-02T21:47:49.000Z"),
      },
      {
        id: "m4",
        senderType: "bot",
        content: "Qual seria a sua produção aproximada?",
        sentAt: lastBotAt,
      },
    ];
    const collectedData = {
      "NOME COMPLETO": { value: "Luis Alves", status: "filled" },
      TELEFONE: { value: "5533988181770", status: "filled" },
      "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora a Vácuo DZ-260B", status: "filled" },
      "RAMO / O QUE EMBALA": { value: "Queijo, linguiça, legumes e polpa", status: "filled" },
    };

    const baseFlow = {
      id: "flow-luis-alves",
      tenantId: "tecfag",
      conversationId: "conv-lc-99a86bee-e792-41fb-b4ef-4e21a5198620",
      startedAt,
      lastInteractionAt: lastBotAt,
      outcome: "in_progress",
      currentStep: "coleta_volume",
      completedAt: null,
      followUpStage: 0,
      collectedData,
      metadata: { funnelStage: "maquinas", followUpStage: 0 },
    };
    const baseConversation = {
      id: "conv-lc-99a86bee-e792-41fb-b4ef-4e21a5198620",
      queueState: "automacao",
      operatorId: null,
      contactId: "c-luis",
    };

    // Às 20h00 (fora do expediente): segura para resgatar no WhatsApp às 08h
    const nightDecision = evaluateIndustrialSilence({
      now: at20hBrt,
      withinSchedule: false,
      flow: baseFlow,
      conversation: baseConversation,
      recentMessages: baseMessages,
    });
    expect(nightDecision.action).toBe("none");
    expect(nightDecision.reason).toBe("site_partial_waiting_business_hours_rescue");

    // Na manhã seguinte (08h35, dentro do expediente): libera `rescuePartialLead: true` para migrar no WhatsApp
    const morningDecision = evaluateIndustrialSilence({
      now: nextMorningOpenBrt,
      withinSchedule: true,
      flow: baseFlow,
      conversation: baseConversation,
      recentMessages: baseMessages,
    });
    expect(morningDecision.rescuePartialLead).toBe(true);
    expect(morningDecision.reason).toBe("site_session_no_response_timeout");

    // E o sdr-followup-engine tenta executeMidTriageSiteToWhatsApp mesmo quando action === "mark_no_response"
    const followupSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/valentina/sdr-followup-engine.ts"),
      "utf8",
    );
    expect(followupSrc).toContain(
      '(decision.action === "none" || decision.action === "mark_no_response")',
    );
    expect(followupSrc).toContain('decision.reason === "site_session_no_response_timeout"');
  });

  test("W6.4 ([getOperatorContext]): elimina 100% das referências às colunas inexistentes conversations.lastClientMessageAt/lastOperatorMessageAt", () => {
    const messagesRouteSrc = fs.readFileSync(
      path.join(process.cwd(), "src/routes/api/valentina/messages.ts"),
      "utf8",
    );
    expect(messagesRouteSrc).not.toContain("conversations.lastClientMessageAt");
    expect(messagesRouteSrc).not.toContain("conversations.lastOperatorMessageAt");
    expect(messagesRouteSrc).toContain("async function fetchLastClientAndOpMessageTimes");
  });

  test("W6.5 (Fernando): extrai categoria legível de URL oficial da loja Tecfag", () => {
    expect(
      extractTecfagStoreCategoryFromUrl(
        "Olá!\nhttps://www.tecfag.com.br/arqueadoras/arqueadoras-semiautomaticas\nMe dê mais detalhes",
      ),
    ).toBe("Arqueadoras semiautomáticas");

    expect(
      extractTecfagStoreCategoryFromUrl(
        "https://www.tecfag.com.br/seladoras/seladoras-a-vacuo?utm_source=metaads",
      ),
    ).toBe("Seladoras a vácuo");

    expect(
      extractTecfagStoreCategoryFromUrl("https://www.instagram.com/racaoferroefogo"),
    ).toBeNull();
  });

  test("W6.6 (Flavia DE): reconhece modelos curtos A2/A3 para liberar foto da campanha e repara pronome órfão 'Ele' pós-fallback VTEX", () => {
    expect(hasExplicitMachineModelCode("A3- ENVASADORA POR PRESSAO MANUAL 50ML")).toBe(true);
    expect(hasExplicitMachineModelCode("Seladora A2")).toBe(true);

    const gate = evaluateIndustrialMachineSuggestionGate({
      currentDataSummary: {
        "MÁQUINA / PEÇA / INTERESSE": "Envasadora por Pressão Manual 50ml (A3)",
      },
      batchSummary: "Manda foto pra mim ver por favor",
      conversationHistoryText:
        "Fagner: A A3- ENVASADORA POR PRESSAO MANUAL 50ML tava por R$ 786,76 na Black.",
    });
    expect(gate.suppressModelListing).toBe(false);
    expect(gate.onlyExplicitMatchedModels).toBe(true);

    const guarded = guardVtexMessages([
      "Opa, claro!",
      "Ela está saindo por R$ 786,76 à vista.",
      "Ele te envia a foto, os valores atualizados e todos os detalhes da envasadora manual.",
    ]);
    expect(guarded[1]).toContain("Preço, disponibilidade e prazo precisam ser confirmados");
    expect(guarded[2]).toBe(
      "Nosso especialista te envia a foto, os valores atualizados e todos os detalhes da envasadora manual.",
    );
  });
});
