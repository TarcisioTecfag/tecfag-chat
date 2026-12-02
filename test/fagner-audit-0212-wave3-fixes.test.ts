import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getTenantOwnCnpjs, isTenantOwnCnpj, isTenantOwnCompanyName } from "../src/lib/ai-persona";
import {
  extractCnpjFromText,
  extractValidCnpjFromDocumentText,
} from "../src/lib/valentina/cnpj-service";
import {
  applyValidatedCnpjToCollectedData,
  formatCompanyNameForCustomerSpeech,
} from "../src/lib/triage/known-client-lookup";
import {
  detectIntegratedPersonnaliteLine,
  hasMultiFormatTraySealerConflict,
  prepareMachineDecision,
  validateMachineSuggestion,
} from "../src/lib/triage/industrial-decisor";
import {
  convertLegacyMachineCatalog,
  industrialSettingsSchema,
} from "../src/lib/triage/industrial-settings";
import defaultTecfagCatalog from "../src/lib/triage/tecfag-default-catalog.json";
import {
  isClientDecliningTriage,
  isPostCloseCourtesyOnlyMessage,
  resolveIndustrialRoute,
  shouldPreserveRichMultiMachineInterest,
  stripCourtesyAssistancePhrases,
} from "../src/lib/triage/industrial-policy";
import { isClientReschedulingTurn } from "../src/lib/triage/industrial-silence-policy";
import {
  evaluateIndustrialMachineSuggestionGate,
  hasExplicitMachineModelCode,
} from "../src/lib/valentina/sdr-tecfag-prompt";
import {
  expandTdmFamilyCodesInQuery,
  searchIndustrialCatalogEntries,
} from "../src/lib/valentina/knowledge-service";
import {
  INAUDIBLE_AUDIO_TRANSCRIPTION_MARKER,
  isDegenerativeAudioTranscription,
  isUnusableAudioTranscription,
} from "../src/lib/call-transcriber";
import { shouldSuppressRdTemplateForExistingSdrFlow } from "../src/lib/rd-marketing/sdr-template-dispatch";
import { fetchMediaObjectBuffer } from "../src/lib/object-storage";

const defaultSettings = industrialSettingsSchema.parse({
  version: 1,
  catalog: convertLegacyMachineCatalog(defaultTecfagCatalog),
  blockedFamilies: [],
  destinations: {},
});

describe("Auditoria 02/12 Wave 3 — 8 correções estruturais do Fagner e infraestrutura", () => {
  describe("Fix 1 — Exclusão de CNPJ/razão social próprios em DANFE (caso TAMIRES / IMEP)", () => {
    it("identifica CNPJ e razão social próprios do tenant tecfag sem afetar valem", () => {
      expect(getTenantOwnCnpjs("tecfag")).toContain("14050364000190");
      expect(getTenantOwnCnpjs("valem")).toEqual([]);
      expect(isTenantOwnCnpj("tecfag", "14.050.364/0001-90")).toBe(true);
      expect(isTenantOwnCnpj("tecfag", "14050364000190")).toBe(true);
      expect(isTenantOwnCnpj("valem", "14.050.364/0001-90")).toBe(false);
      expect(
        isTenantOwnCompanyName("tecfag", "TECFAG COMERCIO E IMPORTACAO DE MAQUINAS LTDA"),
      ).toBe(true);
      expect(isTenantOwnCompanyName("tecfag", "IMEP INDUSTRIA MECANICA LTDA")).toBe(false);
    });

    it("extrai CNPJ do DESTINATÁRIO em DANFE ignorando emitente Tecfag (14.050.364/0001-90)", () => {
      const danfeText = `
        DANFE - DOCUMENTO AUXILIAR DA NOTA FISCAL ELETRONICA
        EMITENTE: TECFAG COMERCIO E IMPORTACAO DE MAQUINAS LTDA
        CNPJ: 14.050.364/0001-90
        DESTINATÁRIO / REMETENTE
        RAZÃO SOCIAL: IMEP EQUIPAMENTOS INDUSTRIAIS LTDA
        CNPJ / CPF: 04.252.011/0001-10
      `;
      const extracted = extractValidCnpjFromDocumentText(danfeText, {
        excludeCleanCnpjs: getTenantOwnCnpjs("tecfag"),
      });
      expect(extracted).toBe("04.252.011/0001-10");
    });

    it("retorna null quando texto contém exclusivamente o CNPJ próprio do tenant", () => {
      const ownOnly = "Emitente TECFAG CNPJ 14.050.364/0001-90";
      expect(
        extractCnpjFromText(ownOnly, { excludeCleanCnpjs: getTenantOwnCnpjs("tecfag") }),
      ).toBeNull();
      expect(
        extractValidCnpjFromDocumentText(ownOnly, {
          excludeCleanCnpjs: getTenantOwnCnpjs("tecfag"),
        }),
      ).toBeNull();
    });
  });

  describe("Fix 2 — Personnalité linhas integradas multi-máquinas + anti-truncamento (Caio & Reginaldo)", () => {
    const settings = defaultSettings;

    it("confirma PERSONNALITE para linha integrada de 4 máquinas (caso Reginaldo — Água de Coco)", () => {
      const input = {
        interest: "Envasadora de 2 bicos + Rotuladora automática + Datador + Esteira",
        application: "Água de coco em garrafas de 300ml",
        production: "600 garrafas/hora",
        customerContext:
          "Preciso de envasadora de 2 bicos, rotuladora, datador e esteira para água de coco",
      };
      const direct = detectIntegratedPersonnaliteLine(input, 1);
      expect(direct?.status).toBe("confirmed");
      expect(direct?.line).toBe("PERSONNALITE");
      expect(direct?.reason).toBe("integrated_multi_machine_line");

      const prepared = prepareMachineDecision(settings, 1, input);
      expect(prepared.decision?.status).toBe("confirmed");
      expect(prepared.decision?.line).toBe("PERSONNALITE");
      expect(prepared.decision?.reason).toBe("integrated_multi_machine_line");
    });

    it("confirma PERSONNALITE para 2 linhas paralelas multi-máquinas (caso Caio / CPP Cosméticos)", () => {
      const input = {
        interest:
          "2 linhas paralelas com envasadora, rosqueadora, rotuladora, empacotadora e túnel de encolhimento",
        application: "Cosméticos em frascos",
        production: "2.500 frascos/hora",
        customerContext:
          "Estamos montando duas linhas paralelas para 2.500 frascos por hora com envasadora, rosqueadora, rotuladora e túnel",
      };
      const prepared = prepareMachineDecision(settings, 1, input);
      expect(prepared.decision?.status).toBe("confirmed");
      expect(prepared.decision?.line).toBe("PERSONNALITE");
      expect(prepared.decision?.reason).toBe("integrated_multi_machine_line");
    });

    it("NÃO trata escolha alternativa simples ('Envasadora ou Dosadora') como linha integrada", () => {
      const input = {
        interest: "Envasadora ou Dosadora",
        application: "Mel em potes de 500g",
        production: "200 potes/dia",
        customerContext: "Quero uma envasadora ou dosadora de bancada para mel",
      };
      expect(detectIntegratedPersonnaliteLine(input, 1)).toBeNull();
    });

    it("preserva interesse multi-máquina rico contra truncamento em turno de CNPJ (caso Caio)", () => {
      const existing =
        "2 linhas paralelas (envasadora, rosqueadora, rotuladora, empacotadora e túnel de encolhimento)";
      expect(
        shouldPreserveRichMultiMachineInterest(
          existing,
          "Túnel de Encolhimento",
          "Segue o CNPJ: 12.345.678/0001-95",
        ),
      ).toBe(true);

      // Se o cliente explicitamente mudar de ideia e pedir SÓ o túnel, permite substituir
      expect(
        shouldPreserveRichMultiMachineInterest(
          existing,
          "Túnel de Encolhimento",
          "Na verdade quero só o túnel de encolhimento",
        ),
      ).toBe(false);
    });
  });

  describe("Fix 7A — Proteção contra falso catalog_confirmed em Delpak G7/G7V vs catalog-951 (Mariana Santos)", () => {
    const settings = defaultSettings;
    const sbv210r = settings.catalog.find((m) => m.id === "catalog-951");

    it("detecta conflito entre bandejas com divisórias / Delpak G7V e SBV210R (Corte em Anel)", () => {
      expect(sbv210r).toBeDefined();
      const input = {
        interest: "Seladora de bandejas com divisórias estilo Delpak G7V com gabarito D120",
        application: "Marmitas congeladas em bandejas multiformatos com divisórias",
        production: "500 bandejas/dia",
        customerContext:
          "Procuro seladora de bandejas com divisórias parecida com a Delpak G7V usando gabarito D120",
      };
      expect(hasMultiFormatTraySealerConflict(input, sbv210r!)).toBe(true);

      const validated = validateMachineSuggestion(
        { machineId: "catalog-951", confidence: 0.98, reason: "tray sealer" },
        [sbv210r!],
        1,
        input,
      );
      expect(validated.status).toBe("review");
      expect(validated.reason).toBe("category_conflict");

      // Mesmo via prepareMachineDecision, catalog-951 nunca deve estar entre candidatos elegíveis
      const prepared = prepareMachineDecision(settings, 1, input);
      expect(prepared.candidates.some((c) => c.id === "catalog-951")).toBe(false);
    });
  });

  describe("Fix 3 — Anti-alucinação TDM100P / Dosadora 100P e liberação de foto (caso Luciano Neves)", () => {
    it("reconhece 'dosadora 100p' e 'TDM100P' como modelos explícitos sem confundir pesos ('500g', '100ml')", () => {
      expect(hasExplicitMachineModelCode("Qual e a dosadora 100p?")).toBe(true);
      expect(hasExplicitMachineModelCode("Pode mandar uma foto da TDM100P?")).toBe(true);
      expect(hasExplicitMachineModelCode("Preciso de informação da TDM-P")).toBe(true);
      expect(hasExplicitMachineModelCode("Quero uma dosadora para pacotes de 500g")).toBe(false);
      expect(hasExplicitMachineModelCode("Preciso envasar frascos de 100ml")).toBe(false);
    });

    it("libera a ficha exata da TDM-P (para Pós) no gate antes da coleta completa e em pedido de foto subsequente", () => {
      const gateTurn1 = evaluateIndustrialMachineSuggestionGate({
        currentDataSummary: {},
        batchSummary: "Qual e a dosadora 100p?",
        conversationHistoryText: "",
      });
      expect(gateTurn1.mode).toBe("client_asked_specific_model");
      expect(gateTurn1.suppressModelListing).toBe(false);
      expect(gateTurn1.onlyExplicitMatchedModels).toBe(true);

      const gateTurn2Photo = evaluateIndustrialMachineSuggestionGate({
        currentDataSummary: {},
        batchSummary: "Pode me enviar uma foto dela?",
        conversationHistoryText: "[Cliente]: Qual e a dosadora 100p?\n[Fagner]: A TDM100P...",
      });
      expect(gateTurn2Photo.mode).toBe("client_asked_specific_model");
      expect(gateTurn2Photo.suppressModelListing).toBe(false);

      expect(expandTdmFamilyCodesInQuery("Qual e a dosadora 100p?")).toContain("TDM-P");
      const catalogSection = searchIndustrialCatalogEntries(
        "Qual e a dosadora 100p?",
        undefined,
        [],
        10,
        {
          suppressModelListingUntilQualified: false,
          onlyExplicitMatchedModels: true,
        },
      );
      expect(catalogSection).toContain("Dosadora com Balança Eletrônica de Bancada para Pós");
      expect(catalogSection).toContain("TDM-P");
      expect(catalogSection.toLowerCase()).not.toContain("líquidos e pastosos");
    });
  });

  describe("Fix 4 — Loop degenerativo de transcrição de áudio (caso Robson Gonçalves — 30x 'não é')", () => {
    it("detecta repetição degenerativa de ASR sem dar falso positivo em falas reais", () => {
      const robsonLoop = Array(20).fill("não é").join(", ");
      expect(isDegenerativeAudioTranscription(robsonLoop)).toBe(true);
      expect(isUnusableAudioTranscription(robsonLoop)).toBe(true);
      expect(isUnusableAudioTranscription(INAUDIBLE_AUDIO_TRANSCRIPTION_MARKER)).toBe(true);

      const shiftedLoop = "é, não é, não é, não é, não é, não é, não é, não é";
      expect(isDegenerativeAudioTranscription(shiftedLoop)).toBe(true);

      const realAudio =
        "Bom dia, eu trabalho com molho de pimenta artesanal e preciso embalar cerca de quinhentos frascos por dia, não é muito grande ainda mas quero crescer";
      expect(isDegenerativeAudioTranscription(realAudio)).toBe(false);
      expect(isUnusableAudioTranscription(realAudio)).toBe(false);
    });
  });

  describe("Fix 5 — Falso positivo 'obrigado pela assistência' (caso Carlos Andriatti)", () => {
    it("não classifica agradecimento cortês como 3_AT e reconhece como cortesia pós-encerramento", () => {
      expect(stripCourtesyAssistancePhrases("muito obrigado pela assistencia")).toBe("");
      expect(
        resolveIndustrialRoute({
          text: "Muito obrigado pela assistência!",
          collectedData: {},
        }).subflow,
      ).not.toBe("3_AT");
      expect(
        resolveIndustrialRoute({
          text: "Ok, agradeço pela assistência e atenção.",
          collectedData: {},
        }).subflow,
      ).not.toBe("3_AT");
      expect(isPostCloseCourtesyOnlyMessage("Muito obrigado pela assistência!")).toBe(true);
      expect(isClientDecliningTriage("Não, muito obrigado pela assistência")).toBe(true);
    });

    it("mantém classificação 3_AT intacta para pedidos reais de assistência técnica", () => {
      expect(
        resolveIndustrialRoute({
          text: "Preciso de assistência técnica para minha seladora a vácuo",
          collectedData: {},
        }).subflow,
      ).toBe("3_AT");
      expect(isPostCloseCourtesyOnlyMessage("Preciso de assistência técnica")).toBe(false);
    });
  });

  describe("Fix 6 — Sanitização de prefixo numérico MEI na fala após Receita (caso Wilson - Pitt)", () => {
    it("remove prefixo numérico MEI para fala natural mantendo razão fiscal no CRM", () => {
      expect(formatCompanyNameForCustomerSpeech("32.070.743 WILSON OLIVEIRA ARAGAO FILHO")).toBe(
        "WILSON OLIVEIRA ARAGAO FILHO",
      );
      expect(
        formatCompanyNameForCustomerSpeech(
          "32.070.743 WILSON OLIVEIRA ARAGAO FILHO",
          "PITT EMBALAGENS",
        ),
      ).toBe("PITT EMBALAGENS");
      expect(formatCompanyNameForCustomerSpeech("VALEM VALVULAS E EMBALAGENS LTDA")).toBe(
        "VALEM VALVULAS E EMBALAGENS LTDA",
      );

      const applied = applyValidatedCnpjToCollectedData(
        {},
        {
          valid: true,
          cnpjFormatted: "11.222.333/0001-81",
          razaoSocial: "32.070.743 WILSON OLIVEIRA ARAGAO FILHO + 11.222.333/0001-81",
        },
      );
      expect(applied["EMPRESA"]?.value).toBe("32.070.743 WILSON OLIVEIRA ARAGAO FILHO");
      expect(applied["CNPJ OU CPF"]?.value).toBe("11.222.333/0001-81");
    });
  });

  describe("Fix 7B & 7C — Corrida RD Marketing (Viviane) e reagendamento (Charles)", () => {
    it("suprime disparo automático de template RD quando debouncer está ativo ou cliente falou recentemente", () => {
      const now = Date.now();
      expect(
        shouldSuppressRdTemplateForExistingSdrFlow({
          flow: null,
          debouncerBusy: true,
          nowMs: now,
        }),
      ).toEqual({ suppress: true, reason: "recent_inbound_client_message" });

      expect(
        shouldSuppressRdTemplateForExistingSdrFlow({
          flow: null,
          recentInboundClientMessageAt: new Date(now - 2_000),
          debouncerBusy: false,
          nowMs: now,
        }),
      ).toEqual({ suppress: true, reason: "recent_inbound_client_message" });

      // Mensagem antiga (> 24h) sem flow ativo permite disparo normal
      expect(
        shouldSuppressRdTemplateForExistingSdrFlow({
          flow: null,
          recentInboundClientMessageAt: new Date(now - 48 * 60 * 60 * 1000),
          debouncerBusy: false,
          nowMs: now,
        }),
      ).toEqual({ suppress: false });

      // Disparo manual explícito continua liberado
      expect(
        shouldSuppressRdTemplateForExistingSdrFlow({
          flow: null,
          debouncerBusy: true,
          manualTrigger: true,
          nowMs: now,
        }),
      ).toEqual({ suppress: false });
    });

    it("detecta reagendamento real do caso Charles ('Estou em deslocamento de viagem / Até sexta feira')", () => {
      expect(
        isClientReschedulingTurn(
          "Estou em deslocamento de viagem\nAté sexta feira ligou para vc\nDesculpa por não conseguir responder agora",
        ),
      ).toBe(true);
    });
  });

  describe("Fix 8 — Resiliência de runtime Railway (S3 retry 408, Meta URI guard, inbound 23505, AuditService)", () => {
    it("faz retry automático em HTTP 408 no fetchMediaObjectBuffer e retorna bytes na 2ª tentativa", async () => {
      const originalFetch = globalThis.fetch;
      let calls = 0;
      const expectedPayload = Buffer.from("ogg-opus-audio-bytes");

      globalThis.fetch = (async () => {
        calls += 1;
        if (calls === 1) {
          return new Response("Request Timeout", { status: 408 });
        }
        return new Response(expectedPayload, {
          status: 200,
          headers: { "content-length": String(expectedPayload.length) },
        });
      }) as typeof fetch;

      try {
        const result = await fetchMediaObjectBuffer("tecfag/audio/test.ogg", {
          config: {
            bucket: "test-bucket",
            endpoint: "https://storage.example.com",
            region: "auto",
            accessKeyId: "test-key",
            secretAccessKey: "test-secret",
            keyPrefix: "media",
            forcePathStyle: true,
          },
          maxAttempts: 3,
          retryBaseDelayMs: 5,
        });
        expect(calls).toBe(2);
        expect(result?.toString()).toBe("ogg-opus-audio-bytes");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("mantém guards estruturais de 23505 (inbound.ts), URI pública (meta.ts) e thinkingBudget (audit-service.ts)", () => {
      const root = process.cwd();
      const inboundSrc = fs.readFileSync(path.join(root, "src/lib/whatsapp/inbound.ts"), "utf8");
      expect(inboundSrc).toContain('pgCode === "23505"');
      expect(inboundSrc).toContain("contacts_tenant_phone_identity");

      const metaSrc = fs.readFileSync(path.join(root, "src/lib/whatsapp/adapters/meta.ts"), "utf8");
      expect(metaSrc).toContain("isValidPublicMediaUri");

      const auditSrc = fs.readFileSync(path.join(root, "src/lib/audit-service.ts"), "utf8");
      expect(auditSrc).toContain("thinkingBudget: 0");
      expect(auditSrc).toContain("maxOutputTokens: 8192");

      const sdrEngineSrc = fs.readFileSync(
        path.join(root, "src/lib/valentina/sdr-engine.ts"),
        "utf8",
      );
      expect(sdrEngineSrc).toContain("!clientRescheduledNow &&");
      expect(sdrEngineSrc).toContain("isTenantOwnCnpj(tenantId, v)");
      expect(sdrEngineSrc).toContain("shouldPreserveRichMultiMachineInterest");
      expect(sdrEngineSrc).toContain("effectivePhotoQueryText");
    });
  });
});
