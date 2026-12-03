import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  hasActiveTechnicalSupportComplaint,
  isAutomatedBotOrUraMessage,
  isClientDecliningTriage,
  isClientOptOutOrWrongContactWithoutReferral,
  isFutureSeasonalDeferredContact,
  isNonDemandInterestPlaceholder,
  isPostCloseCourtesyOnlyMessage,
  isPurePoliteClosingReply,
  shouldAllowCordialClosingOverActiveLead,
} from "../src/lib/triage/industrial-policy";
import {
  evaluateIndustrialSdrOwnershipGuard,
  isReopenableCompletedIndustrialFlow,
} from "../src/lib/triage/industrial-ownership-guard";
import { isBotClosingOrInformativeMessage } from "../src/lib/triage/industrial-silence-policy";

describe("Wave 8 — Auto-descarte limpo de recusas outbound, retorno futuro, já comprou/atendido, opt-out e pós-fechamento", () => {
  test("W8.1: Recusas plurais e suaves de campanha outbound são detectadas sem falsos positivos em leads reais", () => {
    const outboundRefusals = [
      "nesse momento não estamos com interesse, obrigado!", // JONNATHAN
      "Nao temos interesse", // Isabella / Life Sucos
      "Não tem necessidade. Agradeço", // Alessandra
      "Bom dia, no momento não precisamos", // Inova Ink Jet
      "Agradeço o contato e a oferta, mas neste momento não vamos querer", // Robson Souza
      "Por agora não", // Francenildo
      "Não preciso dela por enquanto", // Emanuelle
      "No momento sem demanda de nada Obrigado pelo contato", // Aldair
      "Estou sendo bem atendido por vocês", // João CAMILO
      "Bom dia. Até o momento, a seladora está sendo suficiente, a minha produção ainda é pouca.", // Odair
      "Bom dia, infelizmente a máquina está parada, não estou mais utilizando", // Tdu
      "Eu mudei de ramo e não consegui revenda", // Tdu
      "Então, no momento não quero testar outra máquina... vou seguir com congelados apenas para o DF", // Cris
      "Olá, boa tarde! O projeto não foi para frente, foi cancelado, caso o mesmo volte a tona, retorno o contato", // Rafael
      "no momento não, mais surgindo demanda, volto a falar contigo tá", // Ana
      "Oi bom dia, por enquanto não", // Oi bom dia / Wsg
    ];
    for (const msg of outboundRefusals) {
      expect(isClientDecliningTriage(msg)).toBe(true);
    }

    // Guardrails: leads reais, planejamento com pedido de orçamento e recusa de compartilhar CPF NÃO são descartados
    expect(isClientDecliningTriage("Quero orçamento de uma seladora a vácuo DZ400")).toBe(false);
    expect(isClientDecliningTriage("Não tenho interesse em compartilhar o CPF agora")).toBe(false);
    expect(
      isClientDecliningTriage(
        "Não tenho interesse em comprar agora, somente no ano que vem, mas preciso de um orçamento para me planejar",
      ),
    ).toBe(false);
    expect(
      isClientDecliningTriage(
        "Se vcs tiverem algum grupo ou canal que eu consiga vender, eu preciso de outros produtos de vcs",
      ),
    ).toBe(false);
  });

  test("W8.2: Retorno futuro / sazonal / projeto parado fecha limpo preservando reagendamento curto da semana", () => {
    const seasonalCases = [
      "Voltamos a falar em final de Janeiro", // Jovane
      "Antes disso nao consigo dar segmento. Obrigado!", // Jovane
      "Entro em contato no início do ano", // Emanuelle
      "Como disse em janeiro entrarei em contato", // João Pedro
      "Boa tarde!!! Aí dá não decidiram nada. Obrigado, assim que resolverem alguma coisa, eu entro em contato", // Roberto
      "Boa tarde , no momento não vamos adquirir . Ficou p o futuro", // Jessica
      "Seria p embalagens . Projeto parado e não tenho mais informações", // Jessica
      "mais pra frente a gente se fala", // victor
      "Amigo, como havia dito anteriormente, só estava fazendo uma pesquisa para uma possibilidade futura", // Amauri
    ];
    for (const msg of seasonalCases) {
      expect(isFutureSeasonalDeferredContact(msg)).toBe(true);
      expect(isClientDecliningTriage(msg)).toBe(true);
    }

    // Reagendamento curto na mesma semana (Charles) e pedido de orçamento para planejamento NÃO descartam!
    expect(isFutureSeasonalDeferredContact("Estou em deslocamento de viagem. Até sexta feira ligo para vc")).toBe(
      false,
    );
    expect(isClientDecliningTriage("Estou em deslocamento de viagem. Até sexta feira ligo para vc")).toBe(
      false,
    );
    expect(
      isFutureSeasonalDeferredContact("Em janeiro vamos comprar, pode me passar o orçamento agora para me planejar?"),
    ).toBe(false);
  });

  test("W8.3: Já comprou, já possui, já consertou e já foi atendido fecham limpo mantendo proteção de defeito técnico (3_AT)", () => {
    const alreadySolvedCases = [
      "Já finalizei a compra", // Luis Felipe
      "Boa noite, Obrigado pelo retorno. Já comprei, deixa para a próxima.", // Jose Mario
      "Boa tarde, Tudo Bem Já fizemos aquisição do produto ok Obrigado", // Mário de Aquino
      "eu já tenho os 2 equipamento", // Amadeu
      "por enquanto tá bem completa minha operação, mas vou salvar seu contato e precisando eu retomo o contato", // Amadeu
      "Boa tarde. Seria sobre túnel de encolhimento. Mais consegui consertar os meus", // Waldemar
      "Bom dia, não será necessário atendimento", // Tallita
      "já fui atendida anteriormente e agradeço pelo contato", // Tallita
    ];
    for (const msg of alreadySolvedCases) {
      expect(isClientDecliningTriage(msg)).toBe(true);
    }

    // Proteção Wave 5 F1 (Roberto): defeito ativo em equipamento Tecfag NUNCA é descartado!
    const activeDefect =
      "a seladora parou de fazer vaco com pouco tempo de uso e não consegui arrumar. Mais no momento não tenho interesse em outra";
    expect(hasActiveTechnicalSupportComplaint(activeDefect)).toBe(true);
    expect(isClientDecliningTriage(activeDefect)).toBe(false);
  });

  test("W8.4: Opt-out e contato incorreto SEM novo telefone fecham limpo; indicações comerciais com telefone (IMECA / Peter Sooro) ficam protegidas", () => {
    // Opt-out / ex-funcionário / chip de terceiros SEM novo telefone -> auto-descarte
    expect(
      isClientOptOutOrWrongContactWithoutReferral(
        "Tira meu nome dai Não me envia mais mensagem NUNCA MAIS EU COMPRO NESTA EMPRESA",
      ),
    ).toBe(true); // Cledson
    expect(
      isClientOptOutOrWrongContactWithoutReferral(
        "Por gentileza retire meu contato do sistema, não faço parte da empresa!",
      ),
    ).toBe(true); // Giuliana
    expect(
      isClientOptOutOrWrongContactWithoutReferral(
        "Sai da empresa. Favor tirar o meu número de celular do cadastro de vcs. Não tenho mais interesse.",
      ),
    ).toBe(true); // David Yang
    expect(
      isClientOptOutOrWrongContactWithoutReferral(
        "Bom dia, meu irmão. Esse chip tá em nome de um colega meu e eu sou funcionário dele, sou só um peão.",
      ),
    ).toBe(true); // Seladora continua (áudio)

    // Indicações comerciais COM novo telefone -> NUNCA descartadas!
    expect(isClientOptOutOrWrongContactWithoutReferral("Chamar no 14 9970057006")).toBe(false); // IMECA
    expect(
      isClientOptOutOrWrongContactWithoutReferral(
        "Olá! Informo que este número não é mais utilizado para fins profissionais. Para tratar de assuntos de trabalho, peço a gentileza de entrar em contato pelo meu novo número:+55 45 9137-5366",
      ),
    ).toBe(false); // Peter / Sooro
  });

  test("W8.5: Reavaliação pós-Gemini de áudios (mediaDescription) e meta-rótulos não-demanda em MÁQUINA / PEÇA / INTERESSE", () => {
    const audioSummaries = [
      "Cliente informa que não tem mais interesse nos equipamentos ofertados (envasadora e túnel de encolhimento), pois já possui um túnel grande e o projeto que necessitaria da envasadora foi cancelado.", // Everton
      "Cliente informa em áudio que já possui os equipamentos ofertados (duas seladoras e um datador) e que está tudo certo no momento, não tendo interesse na oferta.", // Leonardo
      "Cliente (Mauro) informa em áudio que ainda está no início da produção, com baixa demanda, e por isso não precisa de um novo datador no momento. Afirma que entrará em contato futuramente quando as vendas aumentarem.", // Mauro
      "Cliente se dirige à operadora 'Diana' e informa que no momento não dará andamento, pois está esperando o próximo ano para decidir como proceder com o projeto.", // Junior
      "Cliente informa em áudio que a negociação está em standby e que deseja retomar as conversas na segunda quinzena de janeiro.", // Jose Ricardo
    ];
    for (const summary of audioSummaries) {
      expect(isClientDecliningTriage(summary)).toBe(true);
    }

    // Meta-rótulos escritos pelo LLM nunca podem ativar `hasProduct` / `hasActiveCommercialLead`
    const metaPlaceholders = [
      "Solicitação de remoção de número do cadastro (opt-out)",
      "Reclamação e solicitação de remoção da lista de contatos",
      "Contato incorreto. Usuário do número é funcionário do decisor.",
      "Nenhum equipamento no momento",
      "Retorno de campanha de reengajamento (seladora atual é suficiente)",
      "Recusou contato comercial para FRP600",
      "Seladora em L (projeto futuro)",
      "Túnel de encolhimento (informou que já consertou o equipamento atual)",
    ];
    for (const label of metaPlaceholders) {
      expect(isNonDemandInterestPlaceholder(label)).toBe(true);
    }
    expect(isNonDemandInterestPlaceholder("Seladora a vácuo DZ400")).toBe(false);
    expect(isNonDemandInterestPlaceholder("Envasadora de sachês")).toBe(false);
  });

  test("W8.6: Despedidas naturais do bot reconhecidas por isBotClosingOrInformativeMessage + guarda anti-falso-descarte em handoff ativo", () => {
    const naturalBotClosings = [
      "Qualquer necessidade futura com seus equipamentos ou para novos projetos, pode contar conosco. Tenha um ótimo dia!",
      "Se precisar de qualquer outro equipamento, peça de reposição ou suporte técnico no futuro, pode contar conosco. É só chamar por aqui.",
      "Qualquer coisa que precisar no futuro, é só me chamar por aqui. Estarei à disposição!",
      "Permanecemos à disposição.",
      "Estaremos à disposição.",
      "Fico à sua disposição para quando precisar de qualquer solução para sua linha de produção.",
      "Pode ficar tranquilo. Quando a demanda aumentar e precisarem de novos equipamentos, conte conosco. É só chamar por aqui.",
      "Deixei registrado aqui para retomarmos o contato na segunda quinzena de janeiro, conforme você pediu. Até lá!",
      "Disponha, Ana! 😊",
      "Tenha um ótimo dia!",
      "Um ótimo dia para você também!",
      "Qualquer coisa, é só chamar. Um ótimo final de ano!",
      "Já solicitei a remoção do seu número de nossa base para que não receba mais nossas comunicações.",
      "Seu feedback sobre a experiência é realmente levado a sério por nós. Como não há outra necessidade no momento, deixo nossos canais à disposição.",
    ];
    for (const msg of naturalBotClosings) {
      expect(isBotClosingOrInformativeMessage(msg)).toBe(true);
    }

    // Mensagens que prometem continuidade pela equipe/especialista NUNCA são despedida sem transferência!
    expect(
      isBotClosingOrInformativeMessage(
        "Já registrei a alteração aqui. Nossa equipe dará continuidade ao contato pelo novo número informado para falarmos sobre sua solicitação.",
      ),
    ).toBe(false);
    expect(
      isBotClosingOrInformativeMessage(
        "Combinado! Já anotei o número e estou direcionando para nossa equipe te chamar por lá.",
      ),
    ).toBe(false);
    expect(
      isBotClosingOrInformativeMessage(
        "Ficamos à disposição! Qual produto você pretende embalar e qual a sua produção diária?",
      ),
    ).toBe(false);

    // shouldAllowCordialClosingOverActiveLead libera despedida genuína sem escalar lead frio, mas protege leads vivos
    expect(
      shouldAllowCordialClosingOverActiveLead({
        clientText: "Igual para você",
        botMessages: ["Qualquer coisa, é só chamar. Um ótimo final de ano!"],
      }),
    ).toBe(true);
    expect(
      shouldAllowCordialClosingOverActiveLead({
        clientText: "Meu CNPJ é 12.345.678/0001-99, quero orçamento da DZ400",
        botMessages: ["Qualquer necessidade futura, pode contar conosco."],
      }),
    ).toBe(false);
    expect(
      shouldAllowCordialClosingOverActiveLead({
        clientText: "Se vcs tiverem algum grupo ou canal que eu consiga vender, eu preciso de outros produtos de vcs",
        botMessages: ["Fico à sua disposição. Quando estiver pronto para reavaliar o projeto, pode me chamar."],
      }),
    ).toBe(false);
  });

  test("W8.7: Cortesia pós-encerramento com emojis (Carlos Pimentel) e bênçãos/despedidas (Ronaldo Junior) nunca reabrem fluxo fechado", () => {
    const postCloseCourtesies = [
      "Obrigado 🙂", // Carlos Pimentel (5B_CURRICULO)
      "Deus abençoe", // Ronaldo Junior
      "Igual para você", // Jovane
      "obrigada pra vc tbm!", // Ana
      "Obrigado, para vc também!", // Odair
      "certo obrigado🤝", // victor
      "🤝👍", // Seladora continua
      "👍🙏", // Aldair
      "Onrigado", // João CAMILO
      "obeigada", // Oi bom dia
      "Agradeço", // Emanuelle
      "Muito obrigada eu", // Cris
    ];
    for (const msg of postCloseCourtesies) {
      expect(isPostCloseCourtesyOnlyMessage(msg)).toBe(true);
    }
    expect(isPurePoliteClosingReply("Deus abençoe")).toBe(true);
    expect(isPurePoliteClosingReply("Igual para você")).toBe(true);
    expect(isPurePoliteClosingReply("obrigada pra vc tbm!")).toBe(true);

    // Nova demanda real após fechamento CONTINUA reabrindo!
    expect(isPostCloseCourtesyOnlyMessage("Obrigado 🙂 mas preciso cotar uma seladora")).toBe(false);
    expect(isPostCloseCourtesyOnlyMessage("Deus abençoe, qual o preço da DZ400?")).toBe(false);

    // Ownership guard bloqueia reabertura de fluxo fechado em cortesia com emoji ou opt-out
    expect(
      isReopenableCompletedIndustrialFlow({
        queueState: "automacao",
        operatorId: null,
        flowOutcome: "completed",
        flowCurrentStep: "Concluído (Informativo)",
        flowMetadata: { handoffStatus: "resolved", subflow: "5B_CURRICULO" },
        incomingText: "Obrigado 🙂",
        hasIncomingMedia: false,
      }),
    ).toBe(false);

    expect(
      evaluateIndustrialSdrOwnershipGuard({
        queueState: "automacao",
        operatorId: null,
        flowOutcome: "completed",
        flowCurrentStep: "Encerrado (Sem interesse)",
        flowMetadata: { handoffStatus: "resolved" },
        incomingText: "Deus abençoe",
        hasIncomingMedia: false,
      }).blocked,
    ).toBe(true);

    expect(
      isReopenableCompletedIndustrialFlow({
        queueState: "automacao",
        operatorId: null,
        flowOutcome: "completed",
        flowCurrentStep: "Encerrado (Sem interesse)",
        flowMetadata: { handoffStatus: "resolved" },
        incomingText: "Aproveitando, ainda não recebi as seladoras que comprei",
        hasIncomingMedia: false,
      }),
    ).toBe(true);

    // URA horário de atendimento sem "retornaremos" (marcos) também é ignorada
    expect(
      isAutomatedBotOrUraMessage({
        phone: "5514981172234",
        text: "Olá, obrigado pelo contato. Nosso horário de atendimento é de segunda a sexta-feira, das 7:00 as 12:00 e das 14:00 as 17:30.",
      }),
    ).toBe(true);
  });

  test("W8.8: Integração no SdrEngine e InboundProcessor + isolamento 100% da Valem (Valentina intocada)", () => {
    const engineSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/valentina/sdr-engine.ts"),
      "utf8",
    );
    const inboundSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/whatsapp/inbound.ts"),
      "utf8",
    );

    // Reavaliação pós-áudio + encerramento limpo com sdrHidden + finalizados em WhatsApp
    expect(engineSrc).toContain("isClientOptOutOrWrongContactWithoutReferral");
    expect(engineSrc).toContain("shouldAllowCordialClosingOverActiveLead");
    expect(engineSrc).toContain("isCleanNonLeadDeclineClosure");
    expect(engineSrc).toContain("nonLeadAutoClosed: true");
    expect(engineSrc).toContain("optOutRequested: true");

    // Inbound não reabre conversas auto-encerradas (informativas ou não-lead) em cortesia pós-fechamento
    expect(inboundSrc).toContain("skipReopenForPostCloseCourtesy");
    expect(inboundSrc).toContain("lastMeta.nonLeadAutoClosed === true");

    // Isolamento estrito multi-tenant: bloco Valem / Valentina intocado
    const valemBlockStart = engineSrc.indexOf("🏢 FLUXO VALENTINA SDR (VALEM) — INALTERADO");
    const valemBlockEnd = engineSrc.indexOf("// 10. Se a qualificação foi concluída agora");
    expect(valemBlockStart).toBeGreaterThan(0);
    expect(valemBlockEnd).toBeGreaterThan(valemBlockStart);
    const valemSection = engineSrc.slice(valemBlockStart, valemBlockEnd);
    expect(valemSection).not.toContain("isCleanNonLeadDeclineClosure");
    expect(valemSection).not.toContain("nonLeadAutoClosed");
    expect(valemSection).not.toContain("optOutRequested");
  });
});
