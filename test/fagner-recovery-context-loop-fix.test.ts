import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { filterRecoveryMessagesForChannel } from "../src/lib/valentina/sdr-recovery";
import {
  evaluateIndustrialTurnRecovery,
  selectRecentCycleMessages,
} from "../src/lib/triage/industrial-silence-policy";

const ROOT = path.resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("Hotfix P0 (C-1) — Fim do loop infinito SdrRecovery × context_changed (Cleide)", () => {
  test("Caso Cleide (conv-1796656863133-kxmk): mensagem do cliente espelhada do Site (livechat) após resposta Meta não dispara recovery infinito", () => {
    const startedAt = new Date("2026-12-07T15:20:58.508Z");
    const now = new Date("2026-12-07T15:25:00.000Z");

    // Ordem descendente retornada pela query do SdrRecovery
    const rawRecentDesc = [
      {
        id: "lcx-bot-site",
        senderType: "bot",
        provider: "livechat",
        sentAt: new Date("2026-12-07T15:23:25.441Z"),
        content: "Olá! Cleide, vi que já estamos conversando pelo WhatsApp...",
      },
      {
        id: "lcx-client-site",
        senderType: "client",
        provider: "livechat",
        sentAt: new Date("2026-12-07T15:23:18.648Z"),
        content: "Mola de Tração da Alavanca - A03D",
      },
      {
        id: "bot-durable-meta",
        senderType: "bot",
        provider: "meta",
        sentAt: new Date("2026-12-07T15:23:18.210Z"),
        content: "Para registrar seu orçamento, qual é o seu CNPJ ou CPF?",
      },
      {
        id: "msg_in_meta_name",
        senderType: "client",
        provider: "meta",
        sentAt: new Date("2026-12-07T15:22:45.000Z"),
        content: "Cleide Francisca de Oliveira",
      },
    ];

    const filtered = filterRecoveryMessagesForChannel("conv-1796656863133-kxmk", rawRecentDesc);
    expect(filtered.map((m) => m.id)).toEqual(["bot-durable-meta", "msg_in_meta_name"]);

    const cycleMsgs = selectRecentCycleMessages(filtered, startedAt, 20);
    const decision = evaluateIndustrialTurnRecovery({
      now,
      isDebouncerBusy: false,
      conversation: {
        id: "conv-1796656863133-kxmk",
        queueState: "automacao",
        operatorId: null,
      },
      flow: {
        id: "fs-sdr-tecfag-conv-1796656863133-kxmk",
        startedAt,
        outcome: "in_progress",
        completedAt: null,
        metadata: {},
      },
      recentMessages: cycleMsgs,
    });

    expect(decision.shouldRecover).toBe(false);
  });

  test("Caso Larissa Dias (W10.1 preservado): mensagem nativa do WhatsApp sem resposta continua sendo recuperada mesmo com espelho livechat mais recente", () => {
    const startedAt = new Date("2026-12-05T12:18:27.000Z");
    const now = new Date("2026-12-05T12:25:00.000Z");

    const rawRecentDesc = [
      {
        id: "lcx-bot-site",
        senderType: "bot",
        provider: "livechat",
        sentAt: new Date("2026-12-05T12:20:05.000Z"),
        content: "Seguimos no WhatsApp!",
      },
      {
        id: "lcx-client-site",
        senderType: "client",
        provider: "livechat",
        sentAt: new Date("2026-12-05T12:20:00.000Z"),
        content: "Pode usar saco sem ranhuras?",
      },
      {
        id: "msg_in_wa_unanswered",
        senderType: "client",
        provider: "meta",
        sentAt: new Date("2026-12-05T12:19:00.000Z"),
        content: "Olá, tenho interesse na DZ280/2SE",
      },
    ];

    const filtered = filterRecoveryMessagesForChannel("conv-1796473111941-idod", rawRecentDesc);
    expect(filtered.map((m) => m.id)).toEqual(["msg_in_wa_unanswered"]);

    const cycleMsgs = selectRecentCycleMessages(filtered, startedAt, 20);
    const decision = evaluateIndustrialTurnRecovery({
      now,
      isDebouncerBusy: false,
      conversation: {
        id: "conv-1796473111941-idod",
        queueState: "automacao",
        operatorId: null,
      },
      flow: {
        id: "fs-sdr-tecfag-conv-1796473111941-idod",
        startedAt,
        outcome: "in_progress",
        completedAt: null,
        metadata: {},
      },
      recentMessages: cycleMsgs,
    });

    expect(decision.shouldRecover).toBe(true);
    expect(decision.lastClientMessageId).toBe("msg_in_wa_unanswered");
  });

  test("Canal Site (conv-lc-*) preserva integralmente mensagens provider=livechat no SdrRecovery", () => {
    const siteRows = [
      { id: "lc-client-1", senderType: "client", provider: "livechat" },
      { id: "lc-bot-1", senderType: "bot", provider: "livechat" },
    ];
    const filtered = filterRecoveryMessagesForChannel("conv-lc-e702fa28-7483", siteRows);
    expect(filtered.map((m) => m.id)).toEqual(["lc-client-1", "lc-bot-1"]);
  });

  test("Circuit breaker em sdr-engine.ts: só limpa turnRecovery* após confirmação real de envio (sentBotReply === true)", () => {
    const engineSrc = readSrc("src/lib/valentina/sdr-engine.ts");
    const deliverySrc = readSrc("src/lib/valentina/industrial-delivery-context.ts");
    const recoverySrc = readSrc("src/lib/valentina/sdr-recovery.ts");

    // 1. Paridade total entre sdr-recovery e industrial-delivery-context sobre provider !== "livechat"
    expect(recoverySrc).toContain('row.provider !== "livechat"');
    expect(deliverySrc).toContain('ne(messages.provider, "livechat")');

    // 2. sdr-engine não zera turnRecovery* incondicionalmente antes do envio e só limpa se sentBotReply === true
    expect(engineSrc).toContain("const sentBotReply = await this.sendHumanizedBotMessages(");
    expect(engineSrc).toContain("sentBotReply &&");
    expect(engineSrc).toContain("eq(agentFlowStates.tenantId, tenantId)");
    expect(engineSrc).toContain(
      "if (sentBotReply && isInformativeNonLeadClosure && !signal?.aborted)",
    );

    // 3. Regressão P0 (07/12/2026): nunca referenciar `isNonLeadAutoCloseTurn` (inexistente — causava ReferenceError)
    //    e garantir que todas as flags da guarda de limpeza pré-envio existam declaradas no escopo.
    expect(engineSrc).not.toContain("isNonLeadAutoCloseTurn");
    expect(engineSrc).toMatch(
      /isClientDeclinedTurn\s*\|\|\s*isInformativeNonLeadClosure\s*\|\|\s*isCleanNonLeadDeclineClosure/,
    );
    expect(engineSrc).toMatch(/\bconst\s+isInformativeNonLeadClosure\b/);
    expect(engineSrc).toMatch(/\bconst\s+isCleanNonLeadDeclineClosure\b/);
    expect(engineSrc).toMatch(/\blet\s+isClientDeclinedTurn\b/);
  });
});
