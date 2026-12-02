import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { getAiPersona } from "../src/lib/ai-persona";
import {
  assessIndustrialReadiness,
  canFinishIndustrialTriage,
  detectThirdPartyEquipmentOrigin,
  isIndustrialInformativeSubflow,
  isThirdPartyEquipmentMaintenanceIntent,
  resolveIndustrialRoute,
} from "../src/lib/triage/industrial-policy";
import { evaluateIndustrialClientMessages } from "../src/lib/triage/industrial-handoff";
import {
  buildIndustrialReplyRewritePrompt,
  sanitizeRewrittenIndustrialMessages,
} from "../src/lib/triage/industrial-reply-rewriter";
import { guardIndustrialPortfolioDenial } from "../src/lib/triage/industrial-portfolio-guard";
import { projectIndustrialMonitoring } from "../src/lib/triage/industrial-monitor";
import { classifySweepPendingBucket } from "../src/lib/triage/sdr-sweep";
import {
  buildIndustrialPostCloseReopenPatch,
  isReopenableCompletedIndustrialFlow,
} from "../src/lib/triage/industrial-ownership-guard";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import {
  classifySessionToColumn,
  isInformativeClosureSession,
  isUnhiddenInformativeSession,
} from "../src/components/valentina/sdr-kanban-data";
import type { SdrTriageSession } from "../src/components/valentina/SdrTab";

const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");

const fagnerPersona = getAiPersona("tecfag");

describe("Fagner — Manutenção de equipamentos de terceiros (3_AT_TERCEIROS, tom cordial e sem envio ao Suporte Técnico)", () => {
  test("1. Caso real Leandro (Cetro SA1000): Turno 1 sem marca fica em 3_AT; Turno 2 com foto da etiqueta Cetro encerra em 3_AT_TERCEIROS", () => {
    const turn1 = resolveIndustrialRoute({
      text: "Bom dia !\nComo faço pra testar a resistência seladora",
      aiSubflow: "3_AT",
      collectedData: {},
    });
    expect(turn1.subflow).toBe("3_AT");
    expect(turn1.targetFunnel).toBe("Assistência Técnica");

    // Turno 2: cliente envia apenas a foto da etiqueta Cetro SA1000.
    // Mesmo que o LLM esqueça e devolva aiSubflow: "3_AT", o motor determinístico converte para 3_AT_TERCEIROS!
    const turn2 = resolveIndustrialRoute({
      text: "[MEDIA:image]med_d54a52b2647ac2468bbccfd125422138",
      mediaDescription:
        "Etiqueta de uma seladora da marca Cetro, modelo SA1000, com especificações técnicas como alimentação 220V e consumo 0.5KW.",
      aiSubflow: "3_AT",
      existingSubflow: "3_AT",
      collectedData: {
        "MÁQUINA / PEÇA / INTERESSE": {
          value: "Teste de resistência para seladora Cetro SA1000",
          status: "filled",
        },
      },
    });
    expect(turn2.subflow).toBe("3_AT_TERCEIROS");
    expect(turn2.funnelStage).toBe("outros");
    expect(turn2.targetFunnel).toBe("Assistência Técnica (Terceiros)");
    expect(isIndustrialInformativeSubflow(turn2.subflow)).toBe(true);

    const readiness = assessIndustrialReadiness(turn2, {});
    expect(readiness.ready).toBe(true);
    expect(readiness.missing).toEqual([]);
    expect(readiness.action).toBe("inform");
    expect(readiness.createsDeal).toBe(false);

    expect(
      canFinishIndustrialTriage({
        route: turn2,
        data: {},
        isCompleted: false,
        hasPendingQuestion: false,
      }),
    ).toBe(true);
  });

  test("2. Detecta marcas concorrentes e declarações explícitas de terceiros em pedidos de manutenção/suporte/manual", () => {
    const samples = [
      "Vocês fazem manutenção em seladora da Cetro?",
      "Minha seladora Registron não esquenta, preciso de assistência técnica",
      "Preciso de conserto na minha seladora a vácuo Sulpack",
      "Minha máquina não é da Tecfag, é de outra marca, vocês dão suporte?",
      "Preciso do manual de uma seladora Cetro SA1000",
      "Preciso falar com o técnico para arrumar minha máquina da Selovac",
    ];

    for (const text of samples) {
      const route = resolveIndustrialRoute({ text, collectedData: {} });
      expect(route.subflow).toBe("3_AT_TERCEIROS");
      expect(route.funnelStage).toBe("outros");
      expect(assessIndustrialReadiness(route, {}).action).toBe("inform");
      expect(assessIndustrialReadiness(route, {}).createsDeal).toBe(false);
    }

    // Marca desconhecida identificada na etiqueta da máquina via mediaDescription durante 3_AT
    const unknownBrandPhoto = resolveIndustrialRoute({
      text: "[MEDIA:image]med_999",
      mediaDescription: "Foto da etiqueta da seladora fabricante PackMax modelo X200",
      existingSubflow: "3_AT",
      aiSubflow: "3_AT",
      collectedData: {},
    });
    expect(unknownBrandPhoto.subflow).toBe("3_AT_TERCEIROS");

    // Classificação semântica direta pelo Gemini (qualquer marca de terceiro)
    const aiDirect = resolveIndustrialRoute({
      text: "Minha seladora da marca Embalagens XYZ parou de funcionar",
      aiSubflow: "3_AT_TERCEIROS",
      collectedData: {},
    });
    expect(aiDirect.subflow).toBe("3_AT_TERCEIROS");
  });

  test("3. ZERO falsos positivos: preserva 3_AT normal, componentes internos em máquinas Tecfag, PECAS e MAQUINAS", () => {
    // Suporte normal sem mencionar marca (nunca assume terceiro)
    const normalAt = resolveIndustrialRoute({
      text: "Minha seladora parou de esquentar e não está selando direito",
      aiSubflow: "3_AT",
      collectedData: {},
    });
    expect(normalAt.subflow).toBe("3_AT");

    // Suporte para equipamento Tecfag
    const tecfagAt = resolveIndustrialRoute({
      text: "Minha seladora FRD-1000LW da Tecfag parou de funcionar",
      aiSubflow: "3_AT",
      collectedData: {},
    });
    expect(tecfagAt.subflow).toBe("3_AT");

    // Foto de componente interno (CLP Delta, controlador Autonics, motor WEG) em máquina Tecfag NÃO é terceiro!
    const internalComponentAt = resolveIndustrialRoute({
      text: "[MEDIA:image]med_comp",
      mediaDescription:
        "Foto da etiqueta do controlador de temperatura marca Autonics e motor fabricante WEG no painel da máquina",
      existingSubflow: "3_AT",
      aiSubflow: "3_AT",
      collectedData: {},
    });
    expect(internalComponentAt.subflow).toBe("3_AT");
    expect(
      detectThirdPartyEquipmentOrigin(
        "Foto da etiqueta do controlador de temperatura marca Autonics e motor fabricante WEG",
      ).isThirdParty,
    ).toBe(false);

    // Compra/cotação de peças de reposição para outra marca continua em PECAS (análise de compatibilidade)
    const partsCetro = resolveIndustrialRoute({
      text: "Quero comprar uma resistência para minha seladora Cetro SA1000",
      aiSubflow: "PECAS",
      collectedData: {},
    });
    expect(partsCetro.subflow).toBe("PECAS");

    const partsTeflonCetro = resolveIndustrialRoute({
      text: "Vocês vendem fita teflon para seladora Cetro?",
      aiSubflow: "PECAS",
      collectedData: {},
    });
    expect(partsTeflonCetro.subflow).toBe("PECAS");

    // Compra de máquina nova usando concorrente como referência continua em MAQUINAS
    const buyMachineRef = resolveIndustrialRoute({
      text: "Quero comprar uma seladora parecida com a Cetro SA1000",
      aiSubflow: "MAQUINAS",
      collectedData: {},
    });
    expect(buyMachineRef.subflow).toBe("MAQUINAS");

    expect(
      isThirdPartyEquipmentMaintenanceIntent({
        text: "Tenho uma Cetro e quero comprar uma seladora nova da Tecfag",
        aiSubflow: "MAQUINAS",
      }),
    ).toBe(false);
  });

  test("4. Prompt, validador de balões, rewriter e portfolio-guard garantem tom cordial e bloqueiam envio ao suporte", () => {
    const prompt = buildTecfagFagnerPrompt({
      aiPersona: fagnerPersona,
      knowledgeContext: "",
      conversationHistoryText: "",
      batchSummary: "Minha seladora Cetro parou",
      currentDataSummary: {},
      cnpjDirective: "",
      firstMessageRule: "",
      hasPreviousEmoji: false,
      hasPreviousAudio: false,
    });
    expect(prompt).toContain("3_AT_TERCEIROS");
    expect(prompt).toContain("NUNCA SEJA GROSSEIRO");
    expect(prompt).toContain("NÃO INTERROGUE MARCA");

    const thirdPartyRoute = resolveIndustrialRoute({
      text: "Vocês fazem manutenção em seladora da Cetro?",
      collectedData: {},
    });

    // Resposta cordial e clara passa sem precisar reescrever
    const politeReply = [
      "Obrigado por enviar a foto da etiqueta! Verifiquei que se trata de um equipamento da Cetro.",
      "Nossa Assistência Técnica e os serviços de manutenção atendem exclusivamente equipamentos fornecidos pela Tecfag, por isso infelizmente não conseguimos prestar suporte técnico para máquinas de outros fabricantes. Caso futuramente precise consultar alguma peça de reposição ou queira conhecer uma máquina da nossa linha, será um prazer te ajudar por aqui!",
    ];
    const evalPolite = evaluateIndustrialClientMessages({
      result: { status: "resolved", operator: null, deal: null },
      route: thirdPartyRoute,
      data: {},
      messages: politeReply,
    });
    expect(evalPolite.needsGeminiRewrite).toBe(false);
    expect(evalPolite.messages).toEqual(politeReply);

    // Se o LLM tentou responder igual ao bug antigo do Leandro (pedindo nome e prometendo técnicos),
    // o validador descarta e aciona reescrita cordial em modo resolved!
    const leakyReplyFromOldBug = [
      "Obrigado por enviar a foto da etiqueta.",
      "Verifiquei aqui que se trata de um equipamento modelo SA1000 do fabricante Cetro.",
      "Para que eu possa registrar sua solicitação e encaminhar para a análise dos nossos técnicos, qual é o seu nome completo, por favor?",
    ];
    const evalLeaky = evaluateIndustrialClientMessages({
      result: { status: "resolved", operator: null, deal: null },
      route: thirdPartyRoute,
      data: {},
      messages: leakyReplyFromOldBug,
    });
    expect(evalLeaky.needsGeminiRewrite).toBe(true);
    expect(evalLeaky.rewriteMode).toBe("resolved");
    expect(evalLeaky.messages.some((m) => m.includes("nome completo"))).toBe(false);

    // Prompt de reescrita exige tom cordial/não grosseiro e proíbe perguntas ou promessa de transferência
    const rewritePrompt = buildIndustrialReplyRewritePrompt({
      tenantId: "tecfag",
      conversationId: "conv-cetro-1",
      aiPersona: fagnerPersona,
      rewriteMode: "resolved",
      subflow: "3_AT_TERCEIROS",
      conversationHistoryText: "",
      batchSummary: "[MEDIA:image]",
      collectedData: {},
    });
    expect(rewritePrompt).toContain("NUNCA grosseiro");
    expect(rewritePrompt).toContain("exclusivamente equipamentos");
    expect(rewritePrompt).toContain("PROIBIDO pedir nome completo");

    // Sanitizer remove perguntas e promessas de encaminhamento em 3_AT_TERCEIROS
    expect(
      sanitizeRewrittenIndustrialMessages(
        "resolved",
        [
          "Nossa assistência técnica atende exclusivamente máquinas da Tecfag.",
          "Qual é o seu nome completo?",
        ],
        false,
        "3_AT_TERCEIROS",
      ),
    ).toEqual(["Nossa assistência técnica atende exclusivamente máquinas da Tecfag."]);

    // Portfolio guard não bloqueia a explicação sobre manutenção exclusiva Tecfag
    const portfolioCheck = guardIndustrialPortfolioDenial({
      messages: politeReply,
      hasMatchedBlockedFamily: false,
      subflow: "3_AT_TERCEIROS",
    });
    expect(portfolioCheck.intercepted).toBe(false);
  });

  test("5. Monitoramento, sweep, Kanban SDR (OUTROS + Ocultar), reabertura limpa e isolamento Valem", () => {
    const mon = projectIndustrialMonitoring(
      {
        startedAt: "2026-12-02T11:30:00.000Z",
        outcome: "completed",
        metadata: {
          subflow: "3_AT_TERCEIROS",
          handoffStatus: "resolved",
          informativeAutoClosed: true,
        },
      },
      { operatorId: null, queueState: "finalizados" },
    );
    expect(mon.state).toBe("closed");
    expect(mon.informativeAutoClosed).toBe(true);
    expect(mon.label).toBe("Encerrado · Equipamento de Terceiros");

    // Sweep ignora cortesia após encerramento informativo 3_AT_TERCEIROS
    expect(
      classifySweepPendingBucket({
        monitoringState: "closed",
        currentStep: "Concluído (Informativo)",
        subflow: "3_AT_TERCEIROS",
        lastMessageSender: "client",
        lastMessageContent: "Ok, obrigado!",
      }),
    ).toBe("skip_closed_informative");

    // Kanban SDR posiciona em OUTROS com botão Ocultar (nunca em Aprovação)
    const session: SdrTriageSession = {
      id: "fs-terceiros",
      conversationId: "conv-terceiros",
      contactName: "Leandro",
      company: "Empresa não informada",
      phone: "5521964429497",
      currentStep: "Concluído (Informativo)",
      collectedData: {},
      startedAt: "2026-12-02T11:30:00.000Z",
      lastMessageAt: "2026-12-02T11:31:00.000Z",
      status: "completed",
      outcome: "completed",
      channel: "whatsapp",
      subflow: "3_AT_TERCEIROS",
      funnelStage: "outros",
      targetFunnel: "Assistência Técnica (Terceiros)",
      isInformativeClosure: true,
      sdrHidden: false,
      messages: [],
    };
    expect(classifySessionToColumn(session)).toBe("outros");
    expect(isInformativeClosureSession(session)).toBe(true);
    expect(isUnhiddenInformativeSession(session)).toBe(true);

    // Se o cliente retornar querendo comprar uma máquina nova ou peça, reabre limpo sem carregar informativeAutoClosed
    expect(
      isReopenableCompletedIndustrialFlow({
        queueState: "automacao",
        operatorId: null,
        flowOutcome: "completed",
        flowCurrentStep: "Concluído (Informativo)",
        flowMetadata: {
          subflow: "3_AT_TERCEIROS",
          handoffStatus: "resolved",
          informativeAutoClosed: true,
        },
        incomingText: "Entendi! Vocês vendem a resistência para ela?",
      }),
    ).toBe(true);

    const reopenPatch = buildIndustrialPostCloseReopenPatch({
      collectedData: {
        "MÁQUINA / PEÇA / INTERESSE": {
          value: "Teste de resistência Cetro SA1000",
          status: "filled",
        },
      },
      metadata: {
        subflow: "3_AT_TERCEIROS",
        informativeAutoClosed: true,
        informativeAutoClosedAt: "2026-12-02T11:31:00.000Z",
        sdrHidden: true,
      },
      currentStep: "Concluído (Informativo)",
    });
    expect(reopenPatch.metadata.subflow).toBeNull();
    expect(reopenPatch.metadata.informativeAutoClosed).toBeUndefined();
    expect(reopenPatch.metadata.sdrHidden).toBeUndefined();

    // Valem/Valentina 100% preservada e 100% Gemini (zero fallback pronto para 3_AT_TERCEIROS)
    expect(getAiPersona("valem").triagePolicy).toBeUndefined();
    const sdrEngineSrc = readRepoFile("src/lib/valentina/sdr-engine.ts");
    expect(sdrEngineSrc).toContain("3_AT_TERCEIROS");
    expect(sdrEngineSrc).toContain("mediaDescription: cycleMediaDescription");
    expect(sdrEngineSrc).not.toContain(
      "Agradeço pelo contato! Nossa Assistência Técnica e os serviços de manutenção atendem exclusivamente",
    );
    expect(sdrEngineSrc).toContain("Rewrite Gemini (resolved / 3_AT_TERCEIROS) indisponível");
  });
});
