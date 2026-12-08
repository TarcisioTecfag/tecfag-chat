import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  buildInvalidDocumentPromptDirective,
  claimsOutOfFlowNominalOperatorPromise,
  detectInvalidDocumentCandidateInText,
  isAutomatedBotOrUraMessage,
  isValidTriageDocument,
  messagesAskToVerifyInvalidDocument,
  shouldBlockInvalidIndustrialDocumentPersistence,
} from "../src/lib/triage/industrial-policy";
import {
  detectIntegratedPersonnaliteLine,
  extractMachineDosageRangeMl,
  extractRequestedPackagingVolumesMl,
  hasVolumetricRangeConflict,
  prepareMachineDecision,
} from "../src/lib/triage/industrial-decisor";
import { getDefaultIndustrialCatalog } from "../src/lib/triage/tecfag-default-catalog";
import { emptyIndustrialSettings } from "../src/lib/triage/industrial-settings";
import {
  countRecentRodizioLeads,
  sortIndustrialRodizioCandidatesWithPendingLoad,
} from "../src/lib/triage/industrial-approval-store";
import {
  isMessageQuotableOnChannel,
  resolveMetaReplyContextMessageId,
} from "../src/lib/triage/industrial-citations";
import { sanitizeRewrittenIndustrialMessages } from "../src/lib/triage/industrial-reply-rewriter";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import { getAiPersona } from "../src/lib/ai-persona";

const ROOT = path.resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("Wave 11 — 9 Bugs Técnicos da Auditoria Diária Fagner (07/12 08h – 08/12 08h BRT)", () => {
  test("W11.1 (Raimundo Albino — CPF 81206503253): detecta mod-11 inválido, bloqueia persistência na 1ª tentativa e exige conferência real", () => {
    expect(isValidTriageDocument("81206503253")).toBe(false);
    expect(
      detectInvalidDocumentCandidateInText("81206503253", { botAskedDocumentRecently: true }),
    ).toEqual({ kind: "cpf", digits: "81206503253" });

    // 1ª tentativa bloqueia persistência; 2ª tentativa (>=1) não prende o cliente
    expect(shouldBlockInvalidIndustrialDocumentPersistence("81206503253", 0)).toBe(true);
    expect(shouldBlockInvalidIndustrialDocumentPersistence("81206503253", 1)).toBe(false);
    // CNPJ válido nunca é bloqueado
    expect(shouldBlockInvalidIndustrialDocumentPersistence("11.222.333/0001-81", 0)).toBe(false);

    // Mensagem que diz "Documento registrado" e pergunta produto NÃO satisfaz conferência de CPF
    expect(
      messagesAskToVerifyInvalidDocument([
        "Certo, Sr. Raimundo. Documento registrado.",
        "Qual produto o senhor pretende selar e qual a média de produção diária?",
      ]),
    ).toBe(false);

    // Mensagem que efetivamente pede conferência do dígito satisfaz
    expect(
      messagesAskToVerifyInvalidDocument([
        "Conferi aqui o CPF informado (81206503253) e parece que trocou algum dígito. Consegue conferir e me reenviar?",
      ]),
    ).toBe(true);

    const directive = buildInvalidDocumentPromptDirective({ kind: "cpf", digits: "81206503253" });
    expect(directive).toContain("ALERTA DE CPF INVÁLIDO");
    expect(directive).toContain("Documento registrado");

    // Confirma integração nas 3 camadas do sdr-engine.ts
    const sdrSrc = readSrc("src/lib/valentina/sdr-engine.ts");
    expect(sdrSrc).toContain("buildInvalidDocumentPromptDirective");
    expect(sdrSrc).toContain("shouldBlockInvalidIndustrialDocumentPersistence");
    expect(sdrSrc).toContain("messagesAskToVerifyInvalidDocument");
  });

  test("W11.2 (José Luiz / Geovane-BEEF): direct_operator_requested sincroniza deals abertos órfãos no CRM com isolamento multi-tenant", () => {
    const handoffSrc = readSrc("src/lib/triage/industrial-handoff-store.ts");
    expect(handoffSrc).toContain("export async function syncOrphanOpenDealsOperatorForConversations");
    expect(handoffSrc).toContain("await syncOrphanOpenDealsOperatorForConversations(tx, {");
    expect(handoffSrc).toContain("eq(crmConversationDeals.tenantId, params.tenantId)");
    expect(handoffSrc).toContain("eq(crmDeals.tenantId, params.tenantId)");
    expect(handoffSrc).toContain("isNull(crmDeals.operatorId)");
  });

  test("W11.3a (Leonardo): solução completa de embalagem com seladora automática em L + túnel + esteiras confirma PERSONNALITE mesmo com múltiplos matches", () => {
    const catalog = getDefaultIndustrialCatalog();
    const settings = { ...emptyIndustrialSettings(), catalog };
    const leonardoInput = {
      interest:
        "Solução completa de embalagem (seladora automática em L ou selagem lateral contínua com túnel de encolhimento, esteiras, instalação e treinamento)",
      application: "Embalagem termocontrátil de potes/caixas em linha",
      production: "300 pacotes/hora",
      customerContext:
        "Precisamos de uma solução completa de embalagem com seladora automática em L ou selagem lateral contínua com túnel de encolhimento, esteiras, instalação e treinamento para 300 pacotes por hora.",
    };

    const directIntegrated = detectIntegratedPersonnaliteLine(leonardoInput, 1);
    expect(directIntegrated).not.toBeNull();
    expect(directIntegrated?.status).toBe("confirmed");
    expect(directIntegrated?.line).toBe("PERSONNALITE");
    expect(directIntegrated?.reason).toBe("integrated_multi_machine_line");

    const prepared = prepareMachineDecision(settings, 1, leonardoInput);
    expect(prepared.decision?.status).toBe("confirmed");
    expect(prepared.decision?.line).toBe("PERSONNALITE");

    // Simula catálogo de produção onde "seladora" + "tunel de encolhimento" geram exact match misto (Semi + Personnalité)
    const mixedCatalogSettings = {
      ...emptyIndustrialSettings(),
      catalog: [
        {
          id: "cat-semi-tunel",
          name: "Túnel de Encolhimento",
          sku: "",
          code: "ST01",
          line: "SEMI-INDUSTRIAL" as const,
          production: "",
          description: "Túnel de encolhimento compacto",
          aliases: [],
          active: true,
        },
        {
          id: "cat-pers-l",
          name: "Seladora Automática em L",
          sku: "",
          code: "SL01",
          line: "PERSONNALITE" as const,
          production: "",
          description: "Seladora automática em L industrial",
          aliases: [],
          active: true,
        },
      ],
    };
    const mixedPrepared = prepareMachineDecision(mixedCatalogSettings, 1, leonardoInput);
    expect(mixedPrepared.decision?.status).toBe("confirmed");
    expect(mixedPrepared.decision?.line).toBe("PERSONNALITE");
    expect(mixedPrepared.decision?.reason).toBe("integrated_multi_machine_line");
  });

  test("W11.3b (Gabrielly — refil 500ml a 1L vs ALF100-4B 5/100ML): bloqueia envasadoras subdimensionadas ignorando volume agregado L/dia", () => {
    const volumes = extractRequestedPackagingVolumesMl(
      "Envasadora automática de líquidos para refil de sabonete líquido de 500ml a 1L, produção de 5.000 L/dia",
    );
    expect(volumes).toContain(500);
    expect(volumes).toContain(1000);
    // 5.000 L/dia é produtividade periódica, NÃO embalagem de 5.000L!
    expect(volumes).not.toContain(5_000_000);

    const catalog = getDefaultIndustrialCatalog();
    const alf100 = catalog.find((m) => m.name.includes("ALF100-4B"));
    const alf1000 = catalog.find((m) => m.name.includes("ALF1000-4B"));
    const alf2500 = catalog.find((m) => m.name.includes("ALF2500-4B"));
    expect(alf100).toBeDefined();
    expect(alf1000).toBeDefined();
    expect(alf2500).toBeDefined();

    expect(extractMachineDosageRangeMl(alf100!)).toEqual({ minMl: 5, maxMl: 100 });
    expect(extractMachineDosageRangeMl(alf1000!)).toEqual({ minMl: 100, maxMl: 1000 });
    expect(extractMachineDosageRangeMl(alf2500!)).toEqual({ minMl: 300, maxMl: 2500 });

    const gabriellyInput = {
      interest: "Envasadora automática de líquidos",
      application: "Refil de sabonete líquido 500ml a 1L",
      production: "5.000 L/dia",
      customerContext: "Preciso envasar refil de sabonete líquido de 500ml a 1L, 5.000 litros por dia",
    };

    expect(hasVolumetricRangeConflict(gabriellyInput, alf100!)).toBe(true);
    expect(hasVolumetricRangeConflict(gabriellyInput, alf1000!)).toBe(false);
    expect(hasVolumetricRangeConflict(gabriellyInput, alf2500!)).toBe(false);

    const prepared = prepareMachineDecision(
      { ...emptyIndustrialSettings(), catalog },
      1,
      gabriellyInput,
    );
    expect(prepared.candidates.some((m) => m.name.includes("ALF100-"))).toBe(false);
    expect(prepared.candidates.some((m) => m.name.includes("ALF1000-"))).toBe(true);
  });

  test("W11.3c (Jhefersson / Jesus Mauro): prompt proíbe afirmar disponibilidade de fabricar gelo ou masseira artesanal 8–10 kg fora do catálogo", () => {
    const prompt = buildTecfagFagnerPrompt({
      aiPersona: getAiPersona("tecfag"),
      hasPreviousEmoji: false,
      isFirstTurn: false,
      collectedData: {},
      missingFields: ["name", "document"],
      currentChannel: "whatsapp",
      nowBrtLabel: "08/12/2026 08:30",
      knowledgeContext: "",
      businessHoursSection: "",
    });
    expect(prompt).toContain("fabricar gelo");
    expect(prompt).toContain("masseira/tambor artesanal");
  });

  test("W11.4 (Rodízio Comercial — Denise 20/31 vs Victor Goes 0/31): gira entre todos os elegíveis mesmo com grande abismo histórico em aprovações sequenciais", () => {
    const tueMs = Date.parse("2026-12-08T14:00:00.000Z"); // Terça 11:00 BRT

    expect(
      countRecentRodizioLeads(
        [
          { receivedAt: "2026-12-08T12:00:00.000Z" }, // 2h atrás (conta)
          { receivedAt: "2026-12-08T13:00:00.000Z" }, // 1h atrás (conta)
          { receivedAt: "2026-12-05T10:00:00.000Z" }, // >24h atrás na terça (não conta)
        ],
        tueMs,
      ),
    ).toBe(2);

    // Simula cenário real da auditoria: Denise muito atrás no acumulado global (85) vs Victor (115),
    // com aprovações sequenciais uma a uma (pending sempre volta a 0).
    const ops = [
      { id: "op-denise", leadsReceivedCount: 85, compensation: 0, recentLeads: [] as { receivedAt: string }[] },
      { id: "op-evelyn", leadsReceivedCount: 92, compensation: 0, recentLeads: [] as { receivedAt: string }[] },
      { id: "op-beatriz", leadsReceivedCount: 104, compensation: 0, recentLeads: [] as { receivedAt: string }[] },
      { id: "op-victor", leadsReceivedCount: 115, compensation: 0, recentLeads: [] as { receivedAt: string }[] },
    ];

    const suggestedCounts = new Map<string, number>();
    for (let i = 0; i < 16; i++) {
      const stepMs = tueMs + i * 5 * 60_000;
      const picked = sortIndustrialRodizioCandidatesWithPendingLoad(ops, new Map(), stepMs)[0];
      suggestedCounts.set(picked.id, (suggestedCounts.get(picked.id) || 0) + 1);
      picked.leadsReceivedCount += 1;
      picked.recentLeads.unshift({ receivedAt: new Date(stepMs).toISOString() });
    }

    // Todos os 4 vendedores — incluindo Victor Goes — devem ser sugeridos equilibradamente (4 cada em 16 leads!)
    expect(suggestedCounts.get("op-victor") || 0).toBeGreaterThanOrEqual(3);
    expect(suggestedCounts.get("op-denise") || 0).toBeLessThanOrEqual(5);
    expect(suggestedCounts.size).toBe(4);
  });

  test("W11.5 (Alelo 551140037779): silencia URA corporativa de encerramento por inatividade e prompt de CNPJ alfanumérico sem bloquear clientes reais", () => {
    expect(
      isAutomatedBotOrUraMessage({
        phone: "551140037779",
        text: 'Parece que você não pode falar agora, por isso vou encerrar o atendimento. Sempre que precisar, é só dizer *"oi"*. A Alelo agradece o seu contato!',
      }),
    ).toBe(true);

    expect(
      isAutomatedBotOrUraMessage({
        phone: "551140037779",
        text: "Por favor, digite o *CNPJ da sua empresa*. Alguns CNPJs podem conter números e letras. _Exemplo: 12ABC345000175_",
      }),
    ).toBe(true);

    // Cliente humano real pedindo cotação nunca pode ser silenciado
    expect(
      isAutomatedBotOrUraMessage({
        phone: "5511998765432",
        text: "Bom dia! Preciso de um orçamento de seladora a vácuo, segue o CNPJ da minha empresa: 11.222.333/0001-81",
      }),
    ).toBe(false);
  });

  test("W11.6 (Citações rd_conversas / MetaAdapter): bloqueia msg_rdc_* sem wamid real e reduz log de quoteDropped para console.info", () => {
    expect(resolveMetaReplyContextMessageId("msg_rdc_abc123", "tecfag", "rd_conversas")).toBeNull();
    expect(resolveMetaReplyContextMessageId(null, "tecfag", "rd_conversas")).toBeNull();
    expect(
      resolveMetaReplyContextMessageId("wamid.HBgMNTUxMTk5OTk5OTk5", "tecfag", "rd_conversas"),
    ).toBe("wamid.HBgMNTUxMTk5OTk5OTk5");

    expect(
      isMessageQuotableOnChannel(
        {
          id: "msg_rdc_1795086309207",
          senderType: "client",
          provider: "rd_conversas",
          externalId: null,
          content: "Olá",
        },
        "whatsapp",
        "tecfag",
      ),
    ).toBe(false);

    const metaSrc = readSrc("src/lib/whatsapp/adapters/meta.ts");
    expect(metaSrc).toContain("console.info(\n            `[MetaAdapter] Citação ignorada");
    expect(metaSrc).not.toContain("console.warn(\n            `[MetaAdapter] Citação ignorada");
  });

  test("W11.7 (CNPJ Redirect Log Level): usa console.info em vez de console.warn no redirecionamento benigno de conta CNPJ", () => {
    const sdrSrc = readSrc("src/lib/valentina/sdr-engine.ts");
    expect(sdrSrc).toContain("console.info(\n                `[SdrEngine] ℹ️ CNPJ ${candidateDoc} já pertence à conta");
    expect(sdrSrc).not.toContain("console.warn(\n                `[SdrEngine] ℹ️ CNPJ ${candidateDoc} já pertence à conta");
  });

  test("W11.8 (Luís Fernando → Guilherme + CLEIDE duplicada): bloqueia promessa de notificar operador fora da escala e arquiva collecting irmão", () => {
    expect(
      claimsOutOfFlowNominalOperatorPromise(["Perfeito! O Guilherme será notificado sobre a sua demanda."], [
        "Guilherme",
      ]),
    ).toBe(true);
    expect(
      claimsOutOfFlowNominalOperatorPromise(["Já direcionei para nossa equipe comercial dar continuidade."], [
        "Guilherme",
      ]),
    ).toBe(false);

    const sanitized = sanitizeRewrittenIndustrialMessages(
      "direct_operator_out_of_flow",
      [
        "O Guilherme será notificado assim que possível.",
        "Já direcionei o seu atendimento para nossa equipe responsável dar continuidade.",
      ],
      false,
      "5A_CLIENTE",
      ["Guilherme"],
    );
    expect(sanitized).toEqual([
      "Já direcionei o seu atendimento para nossa equipe responsável dar continuidade.",
    ]);

    const handoffSrc = readSrc("src/lib/triage/industrial-handoff-store.ts");
    const approvalSrc = readSrc("src/lib/triage/industrial-approval-store.ts");
    expect(handoffSrc).toContain("export async function archiveDuplicateInProgressWhatsappFlowsForContact");
    expect(handoffSrc).toContain("await archiveDuplicateInProgressWhatsappFlowsForContact(tx, {");
    expect(approvalSrc).toContain("await archiveDuplicateInProgressWhatsappFlowsForContact(tx, {");
  });

  test("W11.9 (EventLoopWatchdog PID 1 no Railway): launcher start-production.mjs roda servidor como filho PID > 1 com forwarding de SIGTERM/SIGINT", () => {
    const railwayJson = JSON.parse(readSrc("railway.json"));
    const pkgJson = JSON.parse(readSrc("package.json"));
    const launcherSrc = readSrc("scripts/start-production.mjs");

    expect(railwayJson.deploy.startCommand).toBe("node scripts/start-production.mjs");
    expect(pkgJson.scripts.start).toBe("node scripts/start-production.mjs");
    expect(launcherSrc).toContain("scripts/apply-platform-access-migration.mjs");
    expect(launcherSrc).toContain(".output/server/index.mjs");
    expect(launcherSrc).toContain('forwardSignal("SIGTERM")');
    expect(launcherSrc).toContain('forwardSignal("SIGINT")');
    expect(launcherSrc).toContain("SIGKILL");
  });
});
