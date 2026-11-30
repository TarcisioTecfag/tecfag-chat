import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getAiPersona } from "../src/lib/ai-persona";
import {
  isAutomatedBotOrUraMessage,
  isTollFree0800Phone,
} from "../src/lib/triage/industrial-policy";
import {
  buildIndustrialPostCloseReopenPatch,
  evaluateIndustrialSdrOwnershipGuard,
  isReopenableStoppedUraIndustrialFlow,
} from "../src/lib/triage/industrial-ownership-guard";
import {
  isDirectWhatsappCallCommand,
  isSiteChannelMigrationOrCallRequest,
} from "../src/lib/livechat/site-mid-triage-whatsapp";
import { buildSiteCrossChannelDialogPrompt } from "../src/lib/livechat/site-cross-channel-dialog";
import { buildTecfagFagnerPrompt } from "../src/lib/valentina/sdr-tecfag-prompt";
import { guardVtexMessages } from "../src/lib/vtex/turn";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

describe("Pacote de Correções dos 5 Bugs Estruturais do FDS (27–30/11/2026)", () => {
  const tenantId = "tecfag";

  describe("1. P0 URA stopped deadlock (Marcos Madrona) + ausência (Gabriel Ramos)", () => {
    it("distingue telefones 0800 de celulares comuns", () => {
      expect(isTollFree0800Phone("558007222652")).toBe(true);
      expect(isTollFree0800Phone("0800-947-5000")).toBe(true);
      expect(isTollFree0800Phone("553399927708")).toBe(false);
    });

    it("detecta ausência automática de fim de semana (Gabriel Ramos / UAI Sucos) sem falso positivo", () => {
      expect(
        isAutomatedBotOrUraMessage({
          phone: "553496688831",
          text: "Olá! Tudo bem? Estarei fora de área de sexta a domingo (27 a 29/11).\nSe for algo da UAI Sucos, pode falar direto com o Fernando pelo WhatsApp (34) 99112-9571 🍊",
        }),
      ).toBe(true);

      expect(
        isAutomatedBotOrUraMessage({
          phone: "553496688831",
          text: "Oi, estou viajando hoje mas gostaria de um orçamento de envasadora para suco",
        }),
      ).toBe(false);
    });

    it("reabre automaticamente fluxo parado por URA externa quando um humano responde ('Sim, podemos!')", () => {
      const guard = evaluateIndustrialSdrOwnershipGuard({
        queueState: "automacao",
        operatorId: null,
        flowOutcome: "stopped",
        flowCurrentStep: "Ignorado (URA/Bot externo)",
        flowMetadata: { ignoredReason: "external_bot_or_ura" },
        incomingText: "Sim, podemos!",
      });
      expect(guard).toEqual({ blocked: false, reason: null, reopenCompletedFlow: true });

      const patch = buildIndustrialPostCloseReopenPatch({
        collectedData: { "NOME COMPLETO": { value: "Marcos Madrona", status: "filled" } },
        metadata: { ignoredReason: "external_bot_or_ura" },
        currentStep: "Ignorado (URA/Bot externo)",
      });
      expect(patch.metadata.ignoredReason).toBeUndefined();
      expect(patch.collectedData["NOME COMPLETO"]?.value).toBe("Marcos Madrona");
    });

    it("mantém bloqueio permanente em 0800, nova mensagem URA ou conversa fora de automacao", () => {
      expect(
        isReopenableStoppedUraIndustrialFlow({
          queueState: "automacao",
          operatorId: null,
          flowOutcome: "stopped",
          flowCurrentStep: "Ignorado (URA/Bot externo)",
          flowMetadata: { ignoredReason: "toll_free_0800" },
          incomingText: "Sim, podemos!",
        }),
      ).toBe(false);

      expect(
        isReopenableStoppedUraIndustrialFlow({
          queueState: "automacao",
          operatorId: null,
          flowOutcome: "stopped",
          flowCurrentStep: "Ignorado (URA/Bot externo)",
          flowMetadata: { ignoredReason: "external_bot_or_ura" },
          incomingText: "Olá! Biscoitos Delicia agradece o seu contato. Como podemos ajudar você?",
        }),
      ).toBe(false);

      expect(
        evaluateIndustrialSdrOwnershipGuard({
          queueState: "meus",
          operatorId: "op-1",
          flowOutcome: "stopped",
          flowCurrentStep: "Ignorado (URA/Bot externo)",
          flowMetadata: { ignoredReason: "external_bot_or_ura" },
          incomingText: "Sim, podemos!",
        }).blocked,
      ).toBe(true);
    });
  });

  describe("2. P1 Site: 'Me chama no WhatsApp' / 'Mim chama' aciona ponte direto sem 'Pode ser?'", () => {
    it("identifica comandos diretos de WhatsApp sem confundir com ligação telefônica ou recusa", () => {
      expect(isDirectWhatsappCallCommand("Me chama no WhatsApp")).toBe(true);
      expect(isDirectWhatsappCallCommand("Mim chama")).toBe(true);
      expect(isDirectWhatsappCallCommand("Pode me chamar no zap")).toBe(true);
      expect(isDirectWhatsappCallCommand("Vamos continuar pelo whatsapp")).toBe(true);
      expect(isSiteChannelMigrationOrCallRequest("Mim chama")).toBe(true);

      expect(isDirectWhatsappCallCommand("Pode me ligar?")).toBe(false);
      expect(isDirectWhatsappCallCommand("Vocês têm WhatsApp?")).toBe(false);
      expect(isDirectWhatsappCallCommand("Não, prefiro ficar aqui no site")).toBe(false);
    });

    it("prompt do Site com telefone já conhecido instrui confirm_whatsapp direto", () => {
      const prompt = buildTecfagFagnerPrompt({
        aiPersona: getAiPersona(tenantId),
        knowledgeContext: "",
        conversationHistoryText: "",
        batchSummary: 'Cliente: "Me chama no WhatsApp"',
        currentDataSummary: { "NOME COMPLETO": "Nelson Oliveira" },
        cnpjDirective: "",
        firstMessageRule: "Conversa em andamento.",
        hasPreviousEmoji: false,
        hasPreviousAudio: false,
        siteMigrationContext: {
          isSiteChannel: true,
          knownPhoneFormatted: "(12) 98172-9558",
          offerPending: false,
        },
      });
      expect(prompt).toContain('NÃO pergunte "Pode ser?"');
      expect(prompt).toContain('"intent": "confirm_whatsapp"');
    });
  });

  describe("3. P1 Resgate parcial do Site (FUNIL CWR) + fim do loop/perda de CNPJ pós-ponte", () => {
    it("sdr-followup-engine usa ensureCwrDealOnContacting em vez de criar card órfão em Máquinas", () => {
      const src = fs.readFileSync(
        path.join(REPO_ROOT, "src/lib/valentina/sdr-followup-engine.ts"),
        "utf8",
      );
      expect(src).toContain("ensureCwrDealOnContacting");
      expect(src).not.toContain("ensureLocalCrmDealBeforeTransfer({");
    });

    it("buildSiteCrossChannelDialogPrompt reconhece 'Seguir pelo WhatsApp' como accept_whatsapp sem loop", () => {
      const prompt = buildSiteCrossChannelDialogPrompt({
        tenantId,
        siteConversationId: "conv-lc-fernando",
        whatsappConversationId: "conv-wa-fernando",
        aiPersona: getAiPersona(tenantId),
        crossChannelReason: "whatsapp_awaiting_approval",
        clientName: "Fernando jose nunes da silva",
        contactPhone: "558393363195",
        whatsappHistoryExcerpt: "",
        siteHistoryExcerpt: "",
        latestClientMessage: "Seguir pelo WhatsApp",
        alreadyAskedChannelChoice: false,
      });
      expect(prompt).toContain('"Seguir pelo WhatsApp"');
      expect(prompt).toContain('defina `decision: "accept_whatsapp"`');
    });
  });

  describe("4. P1 Crash RD Marketing (messages.timestamp inexistente -> messages.sentAt)", () => {
    it("sdr-template-dispatch.ts não referencia messages.timestamp e usa messages.sentAt", () => {
      const src = fs.readFileSync(
        path.join(REPO_ROOT, "src/lib/rd-marketing/sdr-template-dispatch.ts"),
        "utf8",
      );
      expect(src).not.toContain("messages.timestamp");
      expect(src).toContain("sentAt: messages.sentAt");
      expect(src).toContain("orderBy(desc(messages.sentAt))");
    });
  });

  describe("5. P1 guardVtexMessages (Rosi/Pablo) + coleta do número do CPF (Aderlande/Cássia)", () => {
    it("libera recusa/delegação de frete grátis e estoque institucional/peças, mantendo bloqueios comerciais", () => {
      const rosiMsg =
        "Sobre cupom de desconto ou frete grátis, nosso especialista comercial verifica as condições disponíveis para você.";
      const pabloMsg =
        "Sim, temos peças de reposição em estoque nacional com suporte técnico próprio em Bauru/SP.";
      const fakeFreeShipping = "Boa notícia: oferecemos frete grátis nessa compra!";
      const fakeStock = "Temos a DZ400 disponível em estoque a pronta entrega!";
      const fakePrice = "Essa máquina custa R$ 1.990,00.";

      expect(guardVtexMessages([rosiMsg])).toEqual([rosiMsg]);
      expect(guardVtexMessages([pabloMsg])).toEqual([pabloMsg]);
      expect(guardVtexMessages([fakeFreeShipping])[0]).toContain("precisam ser confirmados");
      expect(guardVtexMessages([fakeStock])[0]).toContain("precisam ser confirmados");
      expect(guardVtexMessages([fakePrice])[0]).toContain("precisam ser confirmados");
    });

    it("prompt do Fagner instrui pedir os 11 dígitos do CPF quando o cliente diz apenas 'CPF'", () => {
      const prompt = buildTecfagFagnerPrompt({
        aiPersona: getAiPersona(tenantId),
        knowledgeContext: "",
        conversationHistoryText: "",
        batchSummary: 'Cliente: "CPF"',
        currentDataSummary: { "NOME COMPLETO": "Aderlande" },
        cnpjDirective: "",
        firstMessageRule: "Conversa em andamento.",
        hasPreviousEmoji: false,
        hasPreviousAudio: false,
      });
      expect(prompt).toContain('Quando o cliente responder apenas "CPF"');
      expect(prompt).toContain("peça educadamente o número do CPF (11 dígitos)");
    });
  });
});
