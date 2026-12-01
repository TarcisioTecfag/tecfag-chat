import { describe, expect, test } from "bun:test";
import type { MarketingPhraseDeparaRule } from "../src/db/schema";
import { mergeContactEmails } from "../src/lib/crm/contact-emails";
import { isNoisyWhatsappPushName } from "../src/lib/crm/contact-merge-service";
import { DEFAULT_MARKETING_AUDIT_SETTINGS } from "../src/lib/marketing/marketing-audit-settings";
import {
  canonicalizeDeparaFixedSource,
  DEFAULT_PHRASE_DEPARA_SEED,
  matchPhraseAgainstDeparaRules,
  normalizePhraseForDepara,
} from "../src/lib/marketing/phrase-depara-matcher";
import {
  computeCandidateConfidence,
  computeLeadNameSimilarity,
  decideAttributionMatchAction,
  extractBrazilDdd,
  isWithinConversionTimeWindow,
  processInboundWhatsAppAttribution,
} from "../src/lib/marketing/rd-wa-attribution-engine";

function buildSeedRules(tenantId = "tenant-test"): MarketingPhraseDeparaRule[] {
  const now = new Date("2026-11-26T12:00:00.000Z");
  return DEFAULT_PHRASE_DEPARA_SEED.map((entry, idx) => ({
    id: `rule-${idx + 1}`,
    tenantId,
    phrase: entry.phrase,
    normalizedPhrase: normalizePhraseForDepara(entry.phrase),
    ruleType: entry.ruleType,
    primaryCampaign: entry.primaryCampaign,
    secondaryCampaign: entry.secondaryCampaign ?? null,
    rdFlowIds: [],
    fixedSource: entry.fixedSource ?? null,
    ambiguousRequiresReview: Boolean(entry.ambiguousRequiresReview),
    priority: entry.priority,
    enabled: true,
    notes: entry.notes ?? null,
    createdAt: now,
    updatedAt: now,
  }));
}

describe("Auditoria MKT — Normalização De-Para e Fontes Fixas", () => {
  test("normaliza acentos, pontuação, espaços e canoniza daTecfag / doTecfag", () => {
    expect(
      normalizePhraseForDepara(
        "Olá! Gostaria de saber mais sobre os túneis de encolhimento daTecfag.",
      ),
    ).toBe("ola gostaria de saber mais sobre os tuneis de encolhimento da tecfag");

    expect(
      normalizePhraseForDepara(
        "Olá! Gostaria de saber mais sobre os túneis de encolhimento da Tecfag.",
      ),
    ).toBe(
      normalizePhraseForDepara(
        "Olá! Gostaria de saber mais sobre os túneis de encolhimento daTecfag.",
      ),
    );

    expect(normalizePhraseForDepara("Soluções doTecfag!")).toBe("solucoes do tecfag");
  });

  test("remove prefixos de URL de anúncios no início da mensagem (Site:https://fb.me/...)", () => {
    expect(
      normalizePhraseForDepara(
        "Site:https://fb.me/6AbCdEfGh\nOlá! Posso ter mais informações sobre isso?",
      ),
    ).toBe("ola posso ter mais informacoes sobre isso");

    expect(
      normalizePhraseForDepara(
        "Link: https://tecfag.com.br/lp-semi | Olá! Gostaria de saber mais sobre as soluções semi-automáticas da Tecfag.",
      ),
    ).toBe("ola gostaria de saber mais sobre as solucoes semi automaticas da tecfag");
  });

  test("normaliza fontes fixas para taxonomia canônica do RD CRM", () => {
    expect(canonicalizeDeparaFixedSource("Busca Paga | metaads")).toBe("Busca Paga | Meta");
    expect(canonicalizeDeparaFixedSource("Busca Paga | facebook")).toBe("Busca Paga | Meta");
    expect(canonicalizeDeparaFixedSource("Busca Paga | google-rede-pesquisa")).toBe(
      "Busca Paga | google-rede-pesquisa",
    );
    expect(canonicalizeDeparaFixedSource("Social | instagram")).toBe("Social | Instagram");
    expect(canonicalizeDeparaFixedSource("")).toBeNull();
    expect(canonicalizeDeparaFixedSource(null)).toBeNull();
  });
});

describe("Auditoria MKT — Seed De-Para (12 regras únicas + variação Personnalité)", () => {
  const rules = buildSeedRules();

  test("seed contém 13 entradas sem duplicatas normalizadas (Softgel deduplicada)", () => {
    expect(DEFAULT_PHRASE_DEPARA_SEED.length).toBe(13);
    const normalizedSet = new Set(
      DEFAULT_PHRASE_DEPARA_SEED.map((e) => normalizePhraseForDepara(e.phrase)),
    );
    expect(normalizedSet.size).toBe(DEFAULT_PHRASE_DEPARA_SEED.length);
  });

  test("casa exatamente todas as 12 regras únicas do depara.txt + variação sem 'da'", () => {
    const cases: Array<{
      input: string;
      ruleType: "rd_conversion" | "fixed_source";
      primaryCampaign: string;
      secondaryCampaign?: string | null;
      fixedSource?: string | null;
      ambiguous?: boolean;
    }> = [
      {
        input:
          "Olá! Gostaria de saber mais sobre a linha de equipamentos para fabricação de cápsulas Softgel.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | LP Softgel",
      },
      {
        input: "Olá! Gostaria de saber mais sobre os túneis de encolhimento daTecfag.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | LP Túneis",
      },
      {
        input: "Olá! Gostaria de saber mais sobre os túneis de encolhimento da Tecfag.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | LP Túneis",
      },
      {
        input: "Olá! Gostaria de saber mais sobre as Fechadoras de Caixas daTecfag.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | Fechamento de Caixas",
      },
      {
        input: "Olá! Gostaria de saber mais sobre as Fechadoras de Caixas da Tecfag.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | Fechamento de Caixas",
      },
      {
        input: "Olá! Gostaria de saber mais sobre as soluções do Grupo Tecfag.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | Site Grupo Tecfag",
      },
      {
        input: "Olá! Gostaria de saber mais sobre as Seladoras em L daTecfag.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | LP Seladoras em L",
      },
      {
        input: "Olá! Gostaria de saber mais sobre as soluções da Tecfag.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | Site Tecfag",
      },
      {
        input: "Olá! Gostaria de saber mais sobre as soluções da Tecfag Personnalité.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | LP Personnalité",
        secondaryCampaign: "Botão Whatsapp | Site Personnalité",
        ambiguous: true,
      },
      {
        input: "Olá! Gostaria de saber mais sobre as soluções semi-automáticas da Tecfag.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | LP Semi",
      },
      {
        input:
          "Olá! Vim através do Fagner e gostaria de mais informações sobre as soluções da Tecfag.",
        ruleType: "rd_conversion",
        primaryCampaign: "CRM | Fagner",
      },
      {
        input: "Olá! Posso ter mais informações sobre isso?",
        ruleType: "fixed_source",
        primaryCampaign: "SITE TECFAG",
        fixedSource: "Busca Paga | Meta",
      },
      {
        input:
          "Pesquisei vocês no vocês no Google e gostaria de mais informações sobre os equipamentos Tecfag.",
        ruleType: "fixed_source",
        primaryCampaign: "SITE TECFAG",
        fixedSource: "Busca Paga | google-rede-pesquisa",
      },
      {
        input: "Olá! Gostaria de saber mais sobre os equipamentos da Tecfag Personnalité.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | Site Personnalité",
      },
      {
        input: "Olá! Gostaria de saber mais sobre os equipamentos Tecfag Personnalité.",
        ruleType: "rd_conversion",
        primaryCampaign: "Botão Whatsapp | Site Personnalité",
      },
    ];

    for (const c of cases) {
      const m = matchPhraseAgainstDeparaRules(c.input, rules);
      expect(m).not.toBeNull();
      expect(m!.rule.ruleType).toBe(c.ruleType);
      expect(m!.rule.primaryCampaign).toBe(c.primaryCampaign);
      expect(m!.rule.secondaryCampaign).toBe(c.secondaryCampaign ?? null);
      expect(m!.rule.fixedSource).toBe(c.fixedSource ?? null);
      expect(m!.rule.ambiguousRequiresReview).toBe(Boolean(c.ambiguous));
    }
  });

  test("frases específicas vencem frase genérica 'Site Tecfag' mesmo com mesma prioridade", () => {
    const equalPriorityRules = rules.map((r) => ({ ...r, priority: 100 }));
    const m = matchPhraseAgainstDeparaRules(
      "Olá! Gostaria de saber mais sobre as soluções da Tecfag Personnalité.",
      equalPriorityRules,
    );
    expect(m).not.toBeNull();
    expect(m!.rule.primaryCampaign).toBe("Botão Whatsapp | LP Personnalité");
    expect(m!.rule.ambiguousRequiresReview).toBe(true);
  });

  test("tolera sufixos digitados pelo cliente (.sim, datador) e prefixos de anúncio Meta", () => {
    const withDotSim = matchPhraseAgainstDeparaRules(
      "Olá! Gostaria de saber mais sobre as soluções da Tecfag.sim",
      rules,
    );
    expect(withDotSim).not.toBeNull();
    expect(withDotSim!.matchType).toBe("prefix");
    expect(withDotSim!.rule.primaryCampaign).toBe("Botão Whatsapp | Site Tecfag");

    const withDatador = matchPhraseAgainstDeparaRules(
      "Olá! Gostaria de saber mais sobre as soluções da Tecfag datador",
      rules,
    );
    expect(withDatador).not.toBeNull();
    expect(withDatador!.matchType).toBe("prefix");
    expect(withDatador!.rule.primaryCampaign).toBe("Botão Whatsapp | Site Tecfag");

    const withFbPrefix = matchPhraseAgainstDeparaRules(
      "Site:https://fb.me/123abc456\nOlá! Posso ter mais informações sobre isso?",
      rules,
    );
    expect(withFbPrefix).not.toBeNull();
    expect(withFbPrefix!.matchType).toBe("exact");
    expect(withFbPrefix!.rule.ruleType).toBe("fixed_source");
    expect(withFbPrefix!.rule.fixedSource).toBe("Busca Paga | Meta");

    const withGreetingPrefix = matchPhraseAgainstDeparaRules(
      "Bom dia! Olá! Gostaria de saber mais sobre as soluções semi-automáticas da Tecfag.",
      rules,
    );
    expect(withGreetingPrefix).not.toBeNull();
    expect(withGreetingPrefix!.matchType).toBe("contains");
    expect(withGreetingPrefix!.rule.primaryCampaign).toBe("Botão Whatsapp | LP Semi");
  });

  test("ignora regras desativadas e não casa mensagens orgânicas comuns", () => {
    const disabledRules = rules.map((r) => ({ ...r, enabled: false }));
    expect(
      matchPhraseAgainstDeparaRules(
        "Olá! Gostaria de saber mais sobre as soluções da Tecfag.",
        disabledRules,
      ),
    ).toBeNull();

    expect(matchPhraseAgainstDeparaRules("Bom dia, tudo bem? Quero um orçamento.", rules)).toBeNull();
    expect(matchPhraseAgainstDeparaRules("Oi", rules)).toBeNull();
    expect(matchPhraseAgainstDeparaRules("", rules)).toBeNull();
  });
});

describe("Auditoria MKT — Extração de DDD Brasileiro", () => {
  test("extrai DDD válido de celulares e fixos brasileiros em múltiplos formatos", () => {
    expect(extractBrazilDdd("5531999998888")).toBe("31");
    expect(extractBrazilDdd("+55 (11) 98765-4321")).toBe("11");
    expect(extractBrazilDdd("41 99123-4567")).toBe("41");
    expect(extractBrazilDdd("551932324545")).toBe("19");
    expect(extractBrazilDdd("(62) 3333-4444")).toBe("62");
    expect(extractBrazilDdd("5555999998888")).toBe("55");
  });

  test("retorna null para números internacionais, incompletos ou DDD inválido", () => {
    expect(extractBrazilDdd("+1 415 555 2671")).toBeNull();
    expect(extractBrazilDdd("+351 912 345 678")).toBeNull();
    expect(extractBrazilDdd("5500999998888")).toBeNull();
    expect(extractBrazilDdd("00999998888")).toBeNull();
    expect(extractBrazilDdd("12345")).toBeNull();
    expect(extractBrazilDdd("")).toBeNull();
    expect(extractBrazilDdd(null)).toBeNull();
  });
});

describe("Auditoria MKT — Similaridade de Nome e Detecção de pushName Ruidoso", () => {
  test("detecta pushNames ruidosos (emojis, pontuação, números, genéricos)", () => {
    expect(isNoisyWhatsappPushName(".")).toBe(true);
    expect(isNoisyWhatsappPushName("...")).toBe(true);
    expect(isNoisyWhatsappPushName("😊🔥")).toBe(true);
    expect(isNoisyWhatsappPushName("+55 31 99999-8888")).toBe(true);
    expect(isNoisyWhatsappPushName("31999998888", "5531999998888")).toBe(true);
    expect(isNoisyWhatsappPushName("Cliente")).toBe(true);
    expect(isNoisyWhatsappPushName("Lead")).toBe(true);
    expect(isNoisyWhatsappPushName("")).toBe(true);

    expect(isNoisyWhatsappPushName("João Carlos Silva")).toBe(false);
    expect(isNoisyWhatsappPushName("Maria Oliveira")).toBe(false);
  });

  test("retorna 0 para pushName ruidoso e pontua corretamente nomes reais / typos", () => {
    expect(computeLeadNameSimilarity(".", "João Carlos Silva")).toBe(0);
    expect(computeLeadNameSimilarity("🚀✨", "Maria Fernanda")).toBe(0);
    expect(computeLeadNameSimilarity("5511999998888", "Pedro Alves")).toBe(0);

    expect(computeLeadNameSimilarity("João Carlos Silva", "João Carlos Silva")).toBe(1);
    expect(computeLeadNameSimilarity("José da Silva", "Jose Silva")).toBeGreaterThanOrEqual(0.85);
    expect(computeLeadNameSimilarity("Matheus Pereira", "Mateus Pereira")).toBeGreaterThanOrEqual(
      0.8,
    );
    expect(computeLeadNameSimilarity("Carlos Eduardo", "Fernanda Costa")).toBeLessThan(0.35);
  });
});

describe("Auditoria MKT — Janela Temporal, Webhook RD Atrasado e Decisão de Colisão", () => {
  test("valida fronteiras exatas da janela [-30s, +180s]", () => {
    const rdConv = new Date("2026-11-26T14:00:00.000Z");

    expect(
      isWithinConversionTimeWindow(new Date("2026-11-26T13:59:30.000Z"), rdConv, 30, 180),
    ).toEqual({ inWindow: true, deltaSeconds: -30 });

    expect(
      isWithinConversionTimeWindow(new Date("2026-11-26T13:59:29.000Z"), rdConv, 30, 180),
    ).toEqual({ inWindow: false, deltaSeconds: -31 });

    expect(
      isWithinConversionTimeWindow(new Date("2026-11-26T14:03:00.000Z"), rdConv, 30, 180),
    ).toEqual({ inWindow: true, deltaSeconds: 180 });

    expect(
      isWithinConversionTimeWindow(new Date("2026-11-26T14:03:01.000Z"), rdConv, 30, 180),
    ).toEqual({ inWindow: false, deltaSeconds: 181 });
  });

  test("webhook RD atrasado (15 min depois) continua dentro da janela usando last_conversion.created_at", () => {
    // Cliente preenche formulário às 14:00:00 (Phone A) e manda WhatsApp às 14:00:22 (Phone B).
    // O webhook do RD Station só chega às 14:15:10, mas o timestamp real de conversão no payload é 14:00:00.
    const conversionOccurredAt = new Date("2026-11-26T14:00:00.000Z");
    const waMessageOccurredAt = new Date("2026-11-26T14:00:22.000Z");
    const webhookReceivedAt = new Date("2026-11-26T14:15:10.000Z");

    const usingPayloadTimestamp = isWithinConversionTimeWindow(
      waMessageOccurredAt,
      conversionOccurredAt,
      30,
      180,
    );
    expect(usingPayloadTimestamp).toEqual({ inWindow: true, deltaSeconds: 22 });

    // Contraste: se usasse webhookReceivedAt (errado), cairia fora da janela (-888s)
    const usingArrivalTimestamp = isWithinConversionTimeWindow(
      waMessageOccurredAt,
      webhookReceivedAt,
      30,
      180,
    );
    expect(usingArrivalTimestamp.inWindow).toBe(false);
  });

  test("calcula confiança crescente com proximidade temporal e similaridade de nome", () => {
    const closeStrongName = computeCandidateConfidence(12, 0.92);
    const farNoName = computeCandidateConfidence(150, 0);
    expect(closeStrongName).toBeGreaterThan(farNoName);
    expect(closeStrongName).toBeLessThanOrEqual(0.99);
    expect(farNoName).toBeGreaterThanOrEqual(0.85);
  });

  test("colisão de 2+ candidatos no mesmo DDD e janela NUNCA faz auto-merge (sempre pending_review)", () => {
    expect(decideAttributionMatchAction(0, true)).toEqual({ action: "no_match" });
    expect(decideAttributionMatchAction(1, true)).toEqual({
      action: "auto_merge",
      winnerIndex: 0,
    });
    expect(decideAttributionMatchAction(1, false)).toEqual({
      action: "pending_review",
      reason: "auto_merge_disabled",
    });
    expect(decideAttributionMatchAction(2, true)).toEqual({
      action: "pending_review",
      reason: "multiple_candidates_in_window",
    });
    expect(decideAttributionMatchAction(4, true)).toEqual({
      action: "pending_review",
      reason: "multiple_candidates_in_window",
    });
  });
});

describe("Auditoria MKT — Preservação de Dados, Opt-in Seguro e Guards Rápidos", () => {
  test("mergeContactEmails preserva e-mail primário e acumula secundários sem perda", () => {
    const merged = mergeContactEmails(
      "compras@empresa.com.br",
      { ramo: "alimentos" },
      "diretoria@empresa.com.br",
    );
    expect(merged.primaryEmail).toBe("compras@empresa.com.br");
    expect((merged.customFields as Record<string, unknown>).ramo).toBe("alimentos");
    expect((merged.customFields as Record<string, unknown>).secondaryEmails).toEqual([
      "diretoria@empresa.com.br",
    ]);

    const fromEmpty = mergeContactEmails(null, {}, "lead.rd@empresa.com.br");
    expect(fromEmpty.primaryEmail).toBe("lead.rd@empresa.com.br");
  });

  test("configuração padrão nasce desativada (opt-in por tenant — Valem 100% intacta)", () => {
    expect(DEFAULT_MARKETING_AUDIT_SETTINGS.enabled).toBe(false);
    expect(DEFAULT_MARKETING_AUDIT_SETTINGS.windowBeforeSeconds).toBe(30);
    expect(DEFAULT_MARKETING_AUDIT_SETTINGS.windowAfterSeconds).toBe(180);
    expect(DEFAULT_MARKETING_AUDIT_SETTINGS.delayedRdLookbackMinutes).toBe(60);
  });

  test("processInboundWhatsAppAttribution ignora imediatamente canais não-oficiais e texto vazio", async () => {
    const nonOfficial = await processInboundWhatsAppAttribution({
      tenantId: "tenant-any",
      conversationId: "conv-baileys-1",
      contactId: "cont-1",
      phone: "5531999998888",
      pushName: "João",
      rawText: "Olá! Gostaria de saber mais sobre as soluções da Tecfag.",
      messageOccurredAt: new Date(),
      isOfficialWhatsappChannel: false,
    });
    expect(nonOfficial).toEqual({ status: "skipped", reason: "non_official_channel" });

    const emptyText = await processInboundWhatsAppAttribution({
      tenantId: "tenant-any",
      conversationId: "conv-meta-1",
      contactId: "cont-1",
      phone: "5531999998888",
      pushName: "João",
      rawText: "   ",
      messageOccurredAt: new Date(),
      isOfficialWhatsappChannel: true,
    });
    expect(emptyText).toEqual({ status: "skipped", reason: "empty_text" });
  });
});
