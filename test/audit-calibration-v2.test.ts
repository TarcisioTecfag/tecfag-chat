import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  computeBusinessSecondsBetween,
  computeCycleBusinessSlaMetrics,
  isNonExpectingClientCourtesy,
  isPermanentIneligibleAuditError,
  parseAuditManagerAck,
  resolveAuditTrendDate,
  resolveFactualLongResponseGap,
  selectActiveAuditCycleMessages,
  shouldPreserveManagerAckOnReaudit,
  validateMissingPartSignalFactual,
} from "../src/lib/audit-cycle-policy";
import { formatCriticalCaseNpsReason } from "../src/lib/one-on-one-deck-builder";
import {
  buildMissingPartUniqueModelMap,
  isGenericSingleWordPart,
  normalizeMachineModelForTenant,
  normalizePartName,
  pickPreferredPartDisplayName,
  resolveMissingPartGroupKey,
} from "../src/lib/recurrence-taxonomy";

describe("Calibração Factual 0082 v2 — Corte de Ciclo, SLA Útil, Peças & Normalização", () => {
  test("bloqueia conversas que só possuem histórico legado rd_conversas (caso Gabriel Navarro OXQuim)", () => {
    const res = selectActiveAuditCycleMessages([
      {
        senderType: "client",
        senderName: "Gabriel Navarro OXQuim",
        content: "olá, bom dia é sobre referencia comercial",
        sentAt: "2026-07-15T12:33:11.000Z",
        provider: "rd_conversas",
      },
      {
        senderType: "bot",
        senderName: "Bot RD Conversas",
        content: "Você foi transferido para o setor SDR",
        sentAt: "2026-07-15T12:40:00.000Z",
        provider: "rd_conversas",
      },
      {
        senderType: "agent",
        senderName: "Cesar Trassatte",
        content: "Atendimento finalizado.",
        sentAt: "2026-07-15T19:29:04.000Z",
        provider: "rd_conversas",
      },
    ]);

    expect(res.eligible).toBe(false);
    expect(res.droppedLegacyCount).toBe(3);
    expect(res.ineligibleReason).toContain("rd_conversas");
  });

  test("corta ciclos antigos separados por >14 dias (caso Eduardo França: Agosto não vaza para Dezembro)", () => {
    const res = selectActiveAuditCycleMessages([
      {
        senderType: "client",
        senderName: "Eduardo França",
        content: "Preciso de peça",
        sentAt: "2026-08-03T13:00:00.000Z",
        provider: "meta",
      },
      {
        senderType: "agent",
        senderName: "Melissa Bueno",
        content: "Despachei com rastreio",
        sentAt: "2026-08-03T14:00:00.000Z",
        provider: "meta",
      },
      // 4 meses depois — novo ciclo com Maria Vitoria
      {
        senderType: "client",
        senderName: "Eduardo França",
        content: "Minha dosadora TDM 100f não abre o funil",
        sentAt: "2026-12-02T15:00:00.000Z",
        provider: "meta",
      },
      {
        senderType: "agent",
        senderName: "Maria Vitoria",
        content: "Muda para o médio ali que volta a abrir",
        sentAt: "2026-12-02T15:05:00.000Z",
        provider: "meta",
      },
      {
        senderType: "client",
        senderName: "Eduardo França",
        content: "Exato Obg pela explicação a máquina está funcionando!",
        sentAt: "2026-12-02T15:24:04.000Z",
        provider: "meta",
      },
      {
        senderType: "agent",
        senderName: "Maria Vitoria",
        content: "Maravilha, fico feliz! Posso ajudar em algo mais?",
        sentAt: "2026-12-02T15:31:47.000Z",
        provider: "meta",
      },
    ]);

    expect(res.eligible).toBe(true);
    expect(res.cycleMessages.length).toBe(4);
    expect(res.droppedPriorCyclesCount).toBe(2);
    expect(res.primaryHumanAgentName).toBe("Maria Vitoria");
    expect(res.humanAgentNamesInCycle).toEqual(["Maria Vitoria"]);
  });

  test("horário comercial BRT (08h–18h Seg–Sex) zera pré-expediente, pernoite e fim de semana (casos Carlos e Diogo)", () => {
    // Pernoite: Terça 18:01 BRT -> Quarta 08:00 BRT = 0s úteis
    expect(
      computeBusinessSecondsBetween("2026-12-01T18:01:00-03:00", "2026-12-02T08:00:00-03:00"),
    ).toBe(0);

    // Sexta 18:05 BRT -> Segunda 08:10 BRT = 10 min úteis (600s)
    expect(
      computeBusinessSecondsBetween("2026-12-04T18:05:00-03:00", "2026-12-07T08:10:00-03:00"),
    ).toBe(600);

    // Caso real Carlos: 07:18 cliente -> 08:19 handoff Fagner -> 08:27 Maria Vitoria (7min 41s úteis!)
    const slaCarlos = computeCycleBusinessSlaMetrics([
      {
        senderType: "client",
        senderName: "Carlos",
        content: "Fp 100",
        sentAt: "2026-12-02T07:12:03-03:00",
        provider: "meta",
      },
      {
        senderType: "bot",
        senderName: "Fagner (SDR)",
        content:
          "Como estamos fora do nosso horário comercial, o time dará continuidade ao seu chamado hoje a partir das 8h.",
        sentAt: "2026-12-02T07:12:45-03:00",
        provider: "meta",
      },
      {
        senderType: "client",
        senderName: "Carlos",
        content: "Fico no aguardo",
        sentAt: "2026-12-02T07:18:23-03:00",
        provider: "meta",
      },
      {
        senderType: "bot",
        senderName: "Fagner (SDR)",
        content:
          "Seu atendimento foi encaminhado para Maria Vitoria. A equipe dará continuidade por aqui.",
        sentAt: "2026-12-02T08:19:21-03:00",
        provider: "meta",
      },
      {
        senderType: "agent",
        senderName: "Maria Vitoria",
        content: "Olá bom diaa Carlos, tudo bem?",
        sentAt: "2026-12-02T08:27:02-03:00",
        provider: "meta",
      },
    ]);

    expect(slaCarlos.turnSampleCount).toBe(1);
    expect(slaCarlos.medianBusinessSeconds).toBe(461); // 7min 41s!
    expect(slaCarlos.overdueBusiness15mCount).toBe(0);
    expect(slaCarlos.shouldForceLongGap).toBe(false);
  });

  test("guarda determinística bloqueia os falsos positivos reais de Peças Faltantes e preserva rupturas reais", () => {
    // ── Falsos positivos reais da auditoria de 08/12 ──
    expect(
      validateMissingPartSignalFactual({
        partNameRaw: "correia de transporte PAACSLSA035",
        evidenceQuote: "Tenho 5 unidades disponiveis para envio imediato",
        partType: "peca",
      }).valid,
    ).toBe(false);

    expect(
      validateMissingPartSignalFactual({
        partNameRaw: "Cabeçote inferior",
        evidenceQuote:
          "Segue proposta, Bruno referente ao cabeço inferior eu tenho 1 unidade apenas em estoque a pronta entrega.",
        partType: "peca",
      }).valid,
    ).toBe(false);

    expect(
      validateMissingPartSignalFactual({
        partNameRaw: "cartucho de tinta",
        evidenceQuote:
          "o cartucho não esta incluso na nota, vou verificar aqui agora como iremos prosseguir com o envio dos cartuchos e ja te retorno",
        partType: "insumo",
      }).valid,
    ).toBe(false);

    expect(
      validateMissingPartSignalFactual({
        partNameRaw: "Item 20",
        evidenceQuote: "Item 20 e item 49 são itens de importação, não tenho eles a pronta entrega",
        partType: "peca",
      }).valid,
    ).toBe(false);

    expect(
      validateMissingPartSignalFactual({
        partNameRaw: "item 2 (não especificado)",
        evidenceQuote: "segue o orçamento Silvio, apenas o item 2 que não temos em estoque",
        partType: "peca",
      }).valid,
    ).toBe(false);

    expect(
      validateMissingPartSignalFactual({
        partNameRaw: "Dosadora com Balança Eletrônica TDM500F",
        evidenceQuote:
          "Então na verdade tem uma maquina que ainda não, essa vamos te entregar assim que der entrada em nosso estoque",
        partType: "equipamento",
      }).valid,
    ).toBe(false);

    // ── Rupturas reais da auditoria de 08/12 (DEVEM passar!) ──
    const realShortages = [
      {
        partNameRaw: "BLOCO DE AJUSTE SUPERIOR DO TEFLON",
        evidenceQuote: "O item 2 bloco de ajuste superior n temos em estoque para envio imediato",
        partType: "peca",
      },
      {
        partNameRaw: "BLOCO DE AQUECIMENTO INFERIOR P/ SEL. FRD1000/SF150/TERMOPAR",
        evidenceQuote:
          "item 1 PAACSLSA012 BLOCO DE AQUECIMENTO INFERIOR P/ SEL. FRD1000/SF150/TERMOPAR estamos sem estoque.",
        partType: "peca",
      },
      {
        partNameRaw: "Suporte Baquelite",
        evidenceQuote: "O suporte Baquelite prevista chegar 45 dias uteis",
        partType: "peca",
      },
      {
        partNameRaw: "Contra Faca",
        evidenceQuote:
          "segue orçamento no momento o item 2 contra faca não esta disponível para envio imeditato.",
        partType: "peca",
      },
      {
        partNameRaw: "placa",
        evidenceQuote:
          "A placa eu vou ter que cotar com o setor de compras ta! Assim que obter retorno te aviso",
        partType: "peca",
      },
      {
        partNameRaw: "bloco do ajuste superior",
        evidenceQuote:
          "Referente ao bloco o setor de compras mencioncio que a estimativa é para fim de Dezembro",
        partType: "peca",
      },
      {
        partNameRaw: "CLP",
        evidenceQuote:
          "tentariamos resolver com ela aqui, pois não temos um novo clp em estoque, para a chegada de um novo são 45 dias",
        partType: "peca",
      },
      {
        partNameRaw: "Graxa atóxica",
        evidenceQuote: "*Guilherme Bertola - 115:*Não fornecemos esse item",
        partType: "insumo",
      },
    ];

    for (const item of realShortages) {
      const check = validateMissingPartSignalFactual(item);
      expect(check.valid).toBe(true);
    }
  });

  test("unifica nomes fragmentados de peças e modelos de máquinas sem perder compatibilidade", async () => {
    // Suporte Baquelite (3 variações reais -> mesma chave)
    expect(normalizePartName("Suporte Baquelite")).toBe("suporte baquelite");
    expect(normalizePartName("baquelite")).toBe("suporte baquelite");
    expect(
      normalizePartName(
        "SUPORTE DA RESISTENCIA P/FQL450A/T",
        "o item dois suporte Baquelite estamos sem em estoque.",
      ),
    ).toBe("suporte baquelite");

    // Bloco de ajuste superior (2 variações reais -> mesma chave)
    expect(normalizePartName("BLOCO DE AJUSTE SUPERIOR DO TEFLON")).toBe(
      "bloco de ajuste superior",
    );
    expect(normalizePartName("bloco do ajuste superior")).toBe("bloco de ajuste superior");

    // Compatibilidade com testes anteriores
    expect(normalizePartName("Resistência de Selagem 300mm")).toBe(
      normalizePartName("resistencias de selagem 300 mm"),
    );

    // Máquinas padronizadas (sem split FRD 1000 vs FRD1000)
    const frdA = await normalizeMachineModelForTenant("tecfag", "FRD 1000");
    const frdB = await normalizeMachineModelForTenant("tecfag", "FRD1000");
    expect(frdA).toBe(frdB);

    const fxA = await normalizeMachineModelForTenant("tecfag", "FX-800");
    const fxB = await normalizeMachineModelForTenant("tecfag", "FX 800");
    expect(fxA).toBe(fxB);
  });

  test("regressão estática: NPS oficial usa apenas npsScore nativo e Deck protege base pré-virada < 20", () => {
    const qaRoute = readFileSync(
      resolve(process.cwd(), "src/routes/api/gestao/quality-analytics.ts"),
      "utf8",
    );
    const deckBuilder = readFileSync(
      resolve(process.cwd(), "src/lib/one-on-one-deck-builder.ts"),
      "utf8",
    );
    const perfRoute = readFileSync(
      resolve(process.cwd(), "src/routes/api/gestao/performance.ts"),
      "utf8",
    );
    const auditSvc = readFileSync(resolve(process.cwd(), "src/lib/audit-service.ts"), "utf8");

    expect(qaRoute).not.toContain("deriveAuditNpsScore");
    expect(qaRoute).toContain("getNativeAuditNpsScore");
    expect(deckBuilder).not.toContain("Math.round(a.performanceScore / 10)");
    expect(deckBuilder).toContain("hasReliablePrevBaseline");
    expect(perfRoute).not.toContain("Math.round(a.performanceScore / 10)");
    expect(auditSvc).toContain("selectActiveAuditCycleMessages");
    expect(auditSvc).toContain("BOT AUTOMÁTICO");
    expect(auditSvc).toContain("resolveFactualLongResponseGap");
    expect(auditSvc).not.toContain("Boolean(result.hadLongResponseGap || overdueCount > 0)");
  });

  test("Deck 1:1 rotula corretamente NPS 0-6 como Detrator e NPS 7-8 como Neutro · Atrito", () => {
    expect(formatCriticalCaseNpsReason(3)).toBe("NPS 3/10 (Detrator)");
    expect(formatCriticalCaseNpsReason(6)).toBe("NPS 6/10 (Detrator)");
    expect(formatCriticalCaseNpsReason(7)).toBe("NPS 7/10 (Neutro · Atrito)");
    expect(formatCriticalCaseNpsReason(8)).toBe("NPS 8/10 (Neutro · Atrito)");
    expect(formatCriticalCaseNpsReason(9)).toBe("NPS 9/10 (Atrito pontual)");
    expect(formatCriticalCaseNpsReason(null)).toBe("Cliente frustrado");
  });

  test("consolidação de peças unifica Suporte Baquelite (null + FQL450A/T -> 4) sem colapsar placa/motor genéricos", () => {
    const signals = [
      {
        partNameRaw: "Suporte Baquelite",
        partNameNormalized: "suporte baquelite",
        machineModel: null,
      },
      { partNameRaw: "baquelite", partNameNormalized: "suporte baquelite", machineModel: null },
      {
        partNameRaw: "SUPORTE DA RESISTENCIA P/FQL450A/T",
        partNameNormalized: "suporte baquelite",
        machineModel: "FQL450A/T",
      },
      {
        partNameRaw: "Suporte da Resistência p/FQL450A/T (Alojamento Baquelite)",
        partNameNormalized: "suporte baquelite",
        machineModel: "FQL450A/T",
      },
      { partNameRaw: "placa", partNameNormalized: "placa", machineModel: "SM10H" },
      { partNameRaw: "placa", partNameNormalized: "placa", machineModel: "OP150" },
      { partNameRaw: "motor", partNameNormalized: "motor", machineModel: "BCFNG" },
      { partNameRaw: "motor", partNameNormalized: "motor", machineModel: null },
    ];

    expect(isGenericSingleWordPart("suporte baquelite")).toBe(false);
    expect(isGenericSingleWordPart("placa")).toBe(true);
    expect(isGenericSingleWordPart("motor")).toBe(true);

    const uniqueMap = buildMissingPartUniqueModelMap(signals);
    expect(uniqueMap.get("suporte baquelite")).toBe("FQL450A/T");
    expect(uniqueMap.get("placa")).toBeNull();
    expect(uniqueMap.get("motor")).toBeNull();

    const groups = new Map<string, { display: string; model: string | null; count: number }>();
    for (const s of signals) {
      const { groupKey, effectiveMachineModel } = resolveMissingPartGroupKey(
        s.partNameNormalized,
        s.machineModel,
        uniqueMap,
      );
      const cur = groups.get(groupKey);
      if (cur) {
        cur.count++;
        cur.display = pickPreferredPartDisplayName(cur.display, s.partNameRaw);
      } else {
        groups.set(groupKey, { display: s.partNameRaw, model: effectiveMachineModel, count: 1 });
      }
    }

    // Suporte Baquelite consolidado em 1 única linha com count=4 e modelo FQL450A/T
    expect(groups.get("suporte baquelite||FQL450A/T")).toEqual({
      display: "Suporte Baquelite",
      model: "FQL450A/T",
      count: 4,
    });
    expect(groups.has("suporte baquelite||")).toBe(false);

    // Genéricos mantidos rigorosamente separados por máquina
    expect(groups.get("placa||SM10H")?.count).toBe(1);
    expect(groups.get("placa||OP150")?.count).toBe(1);
    expect(groups.get("motor||BCFNG")?.count).toBe(1);
    expect(groups.get("motor||")?.count).toBe(1);
  });

  test("calibração v2.1 de hadLongResponseGap ignora cortesias isoladas e não pune promotores rápidos de Peças/Suporte", () => {
    // Cortesias isoladas NÃO abrem cronômetro de espera; perguntas e "Fico no aguardo" SIM
    expect(isNonExpectingClientCourtesy("Obrigado!")).toBe(true);
    expect(isNonExpectingClientCourtesy("Ok 👍")).toBe(true);
    expect(isNonExpectingClientCourtesy("Combinado, valeu")).toBe(true);
    expect(isNonExpectingClientCourtesy("Fico no aguardo")).toBe(false);
    expect(isNonExpectingClientCourtesy("Vocês têm a resistência?")).toBe(false);

    // Promotor rápido em Peças (mediana ~2 min, 1 checagem de estoque de 40 min + "Obrigado" 3h antes de despedida)
    const fastPecasMsgs = [
      {
        senderType: "client",
        senderName: "Ricardo",
        content: "Preciso do orçamento da resistência da FRD1000",
        sentAt: "2026-12-03T09:00:00-03:00",
        provider: "meta",
      },
      {
        senderType: "agent",
        senderName: "Keicy Cardoso",
        content: "Bom dia Ricardo! Vou confirmar no estoque e já te mando.",
        sentAt: "2026-12-03T09:02:00-03:00",
        provider: "meta",
      },
      {
        senderType: "client",
        senderName: "Ricardo",
        content: "Perfeito, pode cotar com frete para SP também",
        sentAt: "2026-12-03T09:05:00-03:00",
        provider: "meta",
      },
      {
        senderType: "agent",
        senderName: "Keicy Cardoso",
        content: "Segue proposta completa com frete incluso!",
        sentAt: "2026-12-03T09:45:00-03:00", // 40 min úteis (consulta estoque/frete)
        provider: "meta",
      },
      {
        senderType: "client",
        senderName: "Ricardo",
        content: "Obrigado!",
        sentAt: "2026-12-03T09:46:00-03:00",
        provider: "meta",
      },
      {
        senderType: "agent",
        senderName: "Keicy Cardoso",
        content: "Imagina, qualquer coisa estamos à disposição!",
        sentAt: "2026-12-03T13:30:00-03:00", // 3h44 depois de "Obrigado!" -> NÃO deve contar como SLA!
        provider: "meta",
      },
    ];

    const pecasSla = computeCycleBusinessSlaMetrics(fastPecasMsgs, [], "pecas");
    expect(pecasSla.turnSampleCount).toBe(2); // "Obrigado!" ignorado
    expect(pecasSla.severeBusiness60mCount).toBe(0);
    expect(pecasSla.shouldForceLongGap).toBe(false);
    // Mesmo se LLM marcar true por engano, reconciliador factual de Peças derruba para false (0 turnos > 60m)
    expect(resolveFactualLongResponseGap(true, pecasSla, "pecas")).toBe(false);
    // Já no Comercial, 40 min úteis (> 30m) permite aceitar o flag se o LLM sinalizou
    const comSla = computeCycleBusinessSlaMetrics(fastPecasMsgs, [], "comercial");
    expect(resolveFactualLongResponseGap(true, comSla, "comercial")).toBe(true);

    // Demora real grave em Suporte (cliente esperando 4h30 úteis na máquina parada -> FORÇA true)
    const slowSupportMsgs = [
      {
        senderType: "client",
        senderName: "Lindomar",
        content: "Estou parado aqui na máquina aguardando suporte!",
        sentAt: "2026-12-03T09:00:00-03:00",
        provider: "meta",
      },
      {
        senderType: "agent",
        senderName: "Raiane Aguiar",
        content: "Olá, só consegui ver agora",
        sentAt: "2026-12-03T13:30:00-03:00", // 4h30 úteis (> 4h)
        provider: "meta",
      },
    ];
    const slowSla = computeCycleBusinessSlaMetrics(slowSupportMsgs, [], "pos_venda");
    expect(slowSla.shouldForceLongGap).toBe(true);
    expect(resolveFactualLongResponseGap(false, slowSla, "pos_venda")).toBe(true);
  });

  test("parseAuditManagerAck e shouldPreserveManagerAckOnReaudit preservam Visto em reauditoria e reabrem se houver nova mensagem", () => {
    expect(parseAuditManagerAck(null)).toBeNull();
    expect(parseAuditManagerAck({})).toBeNull();
    expect(parseAuditManagerAck({ seen: false, seenAt: "2026-12-08T15:00:00.000Z" })).toBeNull();
    expect(parseAuditManagerAck({ seen: true, seenAt: "" })).toBeNull();

    const validAck = parseAuditManagerAck({
      seen: true,
      seenAt: "2026-12-08T15:00:00.000Z",
      seenByOperatorId: "op-patricia",
      seenByOperatorName: "Patrícia Silva",
    });
    expect(validAck).toEqual({
      seen: true,
      seenAt: "2026-12-08T15:00:00.000Z",
      seenByOperatorId: "op-patricia",
      seenByOperatorName: "Patrícia Silva",
    });

    // Reauditoria técnica do mesmo ciclo (última mensagem <= seenAt) PRESERVA o visto
    expect(shouldPreserveManagerAckOnReaudit(validAck, new Date("2026-12-08T14:55:00.000Z"))).toBe(
      true,
    );
    expect(shouldPreserveManagerAckOnReaudit(validAck, new Date("2026-12-08T15:00:00.000Z"))).toBe(
      true,
    );

    // Nova interação do cliente após seenAt REABRE automaticamente para Pendentes
    expect(shouldPreserveManagerAckOnReaudit(validAck, new Date("2026-12-08T15:05:00.000Z"))).toBe(
      false,
    );
    expect(shouldPreserveManagerAckOnReaudit(null, new Date("2026-12-08T14:00:00.000Z"))).toBe(
      false,
    );
  });

  test("regressão estática: botão Visto de detratores é multi-tenant, validado por escopo e sem controles nativos", () => {
    const qaRoute = readFileSync(
      resolve(process.cwd(), "src/routes/api/gestao/quality-analytics.ts"),
      "utf8",
    );
    const uiTab = readFileSync(
      resolve(process.cwd(), "src/components/chat/QualityAndRecurrencesTab.tsx"),
      "utf8",
    );
    const auditSvc = readFileSync(resolve(process.cwd(), "src/lib/audit-service.ts"), "utf8");

    expect(qaRoute).toContain('action === "set_detractor_ack"');
    expect(qaRoute).toContain("requireSession");
    expect(qaRoute).toContain("conversationReadCondition");
    expect(qaRoute).toContain("jsonb_set");
    expect(qaRoute).toContain("invalidateAllGestaoCachesForTenant");
    expect(qaRoute).toContain("detractorSummary");
    expect(qaRoute).toContain("resolveAuditTrendDate");
    expect(qaRoute).toContain("classifyNpsBand");
    expect(qaRoute).toContain('url.searchParams.get("npsBand")');
    expect(auditSvc).toContain("shouldPreserveManagerAckOnReaudit");
    expect(uiTab).toContain('action: "set_detractor_ack"');
    expect(uiTab).toContain("handleOpenNpsBandModal");
    expect(uiTab).toContain("activeDot=");
    expect(uiTab).toContain("SystemTooltip");
    const uiTabWithoutBlockComments = uiTab.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(uiTabWithoutBlockComments).not.toMatch(/\btitle\s*=\s*["'{]/);
    expect(uiTabWithoutBlockComments).not.toMatch(/<select[\s>]/);
  });

  test("resolveAuditTrendDate prioriza data real do atendimento (cycleEndAt -> lastMessageTime -> auditedAt)", () => {
    const auditedToday = new Date("2026-12-08T18:00:00.000Z");
    const lastMsgDec05 = new Date("2026-12-05T14:30:00.000Z");

    // 1. cycleEndAt tem prioridade máxima (impede concentrar backfill inteiro no dia da auditoria)
    expect(
      resolveAuditTrendDate({
        cycleEndAt: "2026-12-04T16:10:00.000Z",
        conversationLastMessageTime: lastMsgDec05,
        auditedAt: auditedToday,
        createdAt: auditedToday,
      }).toISOString(),
    ).toBe("2026-12-04T16:10:00.000Z");

    // 2. Sem cycleEndAt válido, cai para lastMessageTime da conversa
    expect(
      resolveAuditTrendDate({
        cycleEndAt: "data-invalida",
        conversationLastMessageTime: lastMsgDec05,
        auditedAt: auditedToday,
        createdAt: auditedToday,
      }).toISOString(),
    ).toBe("2026-12-05T14:30:00.000Z");

    // 3. Sem cycleEndAt nem lastMessageTime, cai para auditedAt
    expect(
      resolveAuditTrendDate({
        cycleEndAt: null,
        conversationLastMessageTime: null,
        auditedAt: auditedToday,
        createdAt: new Date("2026-12-01T10:00:00.000Z"),
      }).toISOString(),
    ).toBe("2026-12-08T18:00:00.000Z");
  });

  test("automação 30d: isPermanentIneligibleAuditError separa erros permanentes de transitórios e banner não exibe aviso pré-NPS", () => {
    expect(
      isPermanentIneligibleAuditError(
        "Conversa possui apenas histórico legado importado (rd_conversas), sem atendimento nativo no sistema.",
      ),
    ).toBe(true);
    expect(
      isPermanentIneligibleAuditError(
        "Transcrição muito curta no ciclo ativo (menos de 3 mensagens visíveis entre cliente e consultor).",
      ),
    ).toBe(true);
    expect(
      isPermanentIneligibleAuditError(
        "Ciclo recente sem interação de consultor humano (apenas bot ou mensagens sem resposta).",
      ),
    ).toBe(true);
    expect(isPermanentIneligibleAuditError("Vertex AI 429 Resource Exhausted")).toBe(false);
    expect(isPermanentIneligibleAuditError(null)).toBe(false);

    const auditSvc = readFileSync(resolve(process.cwd(), "src/lib/audit-service.ts"), "utf8");
    const qaRoute = readFileSync(
      resolve(process.cwd(), "src/routes/api/gestao/quality-analytics.ts"),
      "utf8",
    );
    const mcpTools = readFileSync(
      resolve(process.cwd(), "src/lib/mcp/valem-tecfag-mcp-quality-tools.ts"),
      "utf8",
    );
    const uiTab = readFileSync(
      resolve(process.cwd(), "src/components/chat/QualityAndRecurrencesTab.tsx"),
      "utf8",
    );

    expect(auditSvc).toContain("INTERVAL '30 days'");
    expect(auditSvc).toContain("OR (a.status = 'done' AND a.nps_score IS NULL)");
    expect(auditSvc).toContain("curr.npsScore === null");
    expect(auditSvc).toContain("initialScanTimeout");
    expect(qaRoute).toContain("c.queue_state = 'finalizados'");
    expect(qaRoute).toContain("ac.last_msg_at <= NOW() - INTERVAL '24 hours'");
    expect(mcpTools).toContain("ac.last_msg_at <= NOW() - INTERVAL '24 hours'");
    expect(uiTab).not.toContain("pré-NPS ficam de fora");
  });
});
