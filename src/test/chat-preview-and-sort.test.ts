// @ts-expect-error bun:test is provided by Bun runtime
import { describe, expect, it } from "bun:test";
import { getConversationSortTimestamp, type Conversation, type Message } from "../lib/mockData";
import {
  classifyConversationMessageSender,
  formatBrtDateDDMMYYYY,
  formatBrtTimeAndDate,
  formatBrtTimeHHMM,
  getConversationLastRealMessage,
  getConversationPreviewMessage,
  getConversationPreviewPrefix,
  getConversationPreviewTime,
  resolveEffectiveConversationUnreadCount,
} from "../lib/chat-preview";

function makeMsg(overrides: Partial<Message>): Message {
  return {
    id: `m-${Math.random().toString(36).slice(2, 7)}`,
    author: "Teste",
    text: "Mensagem",
    time: "10:00",
    side: "in",
    ...overrides,
  };
}

function makeConv(overrides: Partial<Conversation>): Conversation {
  return {
    id: "conv-1",
    name: "Cliente Teste",
    avatar: "",
    tags: [],
    channel: "whatsapp",
    queue: "meus",
    messages: [],
    lastMessageTime: "10:00",
    unreadCount: 0,
    ...overrides,
  };
}

describe("chat-preview sender classification & prefixes", () => {
  it("classifies client messages as 'client' with prefix 'Ele'", () => {
    const msg = makeMsg({ side: "in", senderType: "client", author: "João", text: "Bom dia" });
    expect(classifyConversationMessageSender(msg)).toBe("client");
    expect(getConversationPreviewPrefix(msg)).toBe("Ele");
  });

  it("classifies human operator messages as 'operator' ('Você'), regular bot outbound as 'operator' ('IA'), and Site mirror/handoff bot as 'bot' ('IA')", () => {
    const confirmed = makeMsg({ side: "out", senderType: "agent", author: "Você", text: "Olá!" });
    const optimistic = makeMsg({ side: "out", author: "Você", text: "Enviando..." });
    const botOutbound = makeMsg({
      id: "fu-ind-s1-abc",
      side: "out",
      senderType: "bot",
      author: "Assistente IA",
      text: "Olá! Conseguiu ver minha última mensagem?",
    });
    const botHandoff = makeMsg({
      id: "hconf-abc",
      side: "out",
      senderType: "bot",
      author: "Assistente IA",
      text: "Seu atendimento foi encaminhado para Isabella.",
    });

    expect(classifyConversationMessageSender(confirmed)).toBe("operator");
    expect(getConversationPreviewPrefix(confirmed)).toBe("Você");
    expect(classifyConversationMessageSender(optimistic)).toBe("operator");
    expect(getConversationPreviewPrefix(optimistic)).toBe("Você");
    expect(classifyConversationMessageSender(botOutbound)).toBe("operator");
    expect(getConversationPreviewPrefix(botOutbound)).toBe("IA");
    expect(classifyConversationMessageSender(botHandoff)).toBe("bot");
    expect(getConversationPreviewPrefix(botHandoff)).toBe("IA");
  });

  it("returns 'none' / null prefix for internal notes and system logs", () => {
    const note = makeMsg({
      side: "out",
      senderType: "agent",
      isInternalNote: true,
      text: "Nota interna",
    });
    const sys = makeMsg({
      side: "out",
      senderType: "system",
      author: "Sistema",
      text: "Transferido",
    });

    expect(classifyConversationMessageSender(note)).toBe("none");
    expect(getConversationPreviewPrefix(note)).toBeNull();
    expect(classifyConversationMessageSender(sys)).toBe("none");
    expect(getConversationPreviewPrefix(sys)).toBeNull();
  });

  it("keeps card color based on the last REAL message even when followed by an internal note or system log", () => {
    const clientThenNote = [
      makeMsg({ id: "1", side: "in", senderType: "client", text: "Oi, qual o valor?" }),
      makeMsg({
        id: "2",
        side: "out",
        senderType: "agent",
        isInternalNote: true,
        text: "Responder urgente",
      }),
    ];
    const lastReal1 = getConversationLastRealMessage(clientThenNote);
    expect(lastReal1?.id).toBe("1");
    expect(classifyConversationMessageSender(lastReal1)).toBe("client");

    const operatorThenSystem = [
      makeMsg({ id: "1", side: "in", senderType: "client", text: "Oi" }),
      makeMsg({ id: "2", side: "out", senderType: "agent", text: "Enviei a proposta!" }),
      makeMsg({
        id: "3",
        side: "out",
        senderType: "system",
        author: "Sistema",
        text: "Negociação atual vinculada",
      }),
    ];
    const lastReal2 = getConversationLastRealMessage(operatorThenSystem);
    expect(lastReal2?.id).toBe("2");
    expect(classifyConversationMessageSender(lastReal2)).toBe("operator");
  });
});

describe("getConversationSortTimestamp (sort on both client and operator messages)", () => {
  it("moves conversation to the top when operator sends a newer message", () => {
    const convWithNewerClient = makeConv({
      id: "conv-client",
      lastMessageAtISO: "2026-11-19T13:10:00.000Z",
      lastClientMessageAtISO: "2026-11-19T13:10:00.000Z",
      messages: [
        makeMsg({
          id: "c1",
          side: "in",
          senderType: "client",
          sentAtISO: "2026-11-19T13:10:00.000Z",
        }),
      ],
    });

    const convRepliedByOperator = makeConv({
      id: "conv-operator",
      lastMessageAtISO: "2026-11-19T13:15:00.000Z",
      lastClientMessageAtISO: "2026-11-19T13:00:00.000Z",
      messages: [
        makeMsg({
          id: "o1",
          side: "in",
          senderType: "client",
          sentAtISO: "2026-11-19T13:00:00.000Z",
        }),
        makeMsg({
          id: "o2",
          side: "out",
          senderType: "agent",
          sentAtISO: "2026-11-19T13:15:00.000Z",
        }),
      ],
    });

    const ordered = [convWithNewerClient, convRepliedByOperator].sort(
      (a, b) => getConversationSortTimestamp(b) - getConversationSortTimestamp(a),
    );
    expect(ordered[0].id).toBe("conv-operator");
    expect(ordered[1].id).toBe("conv-client");
  });

  it("keeps client message rising to the top when client replies later", () => {
    const convOperatorEarlier = makeConv({
      id: "conv-operator",
      lastMessageAtISO: "2026-11-19T13:15:00.000Z",
      messages: [
        makeMsg({ side: "out", senderType: "agent", sentAtISO: "2026-11-19T13:15:00.000Z" }),
      ],
    });

    const convClientLater = makeConv({
      id: "conv-client",
      lastMessageAtISO: "2026-11-19T13:20:00.000Z",
      lastClientMessageAtISO: "2026-11-19T13:20:00.000Z",
      messages: [
        makeMsg({ side: "in", senderType: "client", sentAtISO: "2026-11-19T13:20:00.000Z" }),
      ],
    });

    const ordered = [convOperatorEarlier, convClientLater].sort(
      (a, b) => getConversationSortTimestamp(b) - getConversationSortTimestamp(a),
    );
    expect(ordered[0].id).toBe("conv-client");
  });

  it("ignores internal notes and system messages when computing sort timestamp", () => {
    const convWithNote = makeConv({
      id: "conv-note",
      lastMessageAtISO: "2026-11-19T13:00:00.000Z",
      messages: [
        makeMsg({ side: "in", senderType: "client", sentAtISO: "2026-11-19T13:00:00.000Z" }),
        makeMsg({
          side: "out",
          senderType: "agent",
          isInternalNote: true,
          sentAtISO: "2026-11-19T13:50:00.000Z",
        }),
        makeMsg({
          side: "out",
          senderType: "system",
          author: "Sistema",
          sentAtISO: "2026-11-19T13:55:00.000Z",
        }),
      ],
    });

    const convNewerReal = makeConv({
      id: "conv-real",
      lastMessageAtISO: "2026-11-19T13:10:00.000Z",
      messages: [
        makeMsg({ side: "out", senderType: "agent", sentAtISO: "2026-11-19T13:10:00.000Z" }),
      ],
    });

    expect(getConversationSortTimestamp(convWithNote)).toBe(Date.parse("2026-11-19T13:00:00.000Z"));
    expect(getConversationSortTimestamp(convNewerReal)).toBe(
      Date.parse("2026-11-19T13:10:00.000Z"),
    );
    expect(getConversationSortTimestamp(convNewerReal)).toBeGreaterThan(
      getConversationSortTimestamp(convWithNote),
    );
  });
});

describe("getConversationPreviewTime (HH:mm - DD/MM/YYYY in BRT)", () => {
  it("formats ISO timestamps in America/Sao_Paulo including UTC day rollover", () => {
    expect(formatBrtTimeHHMM("2026-11-27T13:08:00.000Z")).toBe("10:08");
    expect(formatBrtDateDDMMYYYY("2026-11-27T13:08:00.000Z")).toBe("27/11/2026");
    expect(formatBrtTimeAndDate("2026-11-27T13:08:00.000Z")).toBe("10:08 - 27/11/2026");
    // 01:15 UTC em 28/11 equivale a 22:15 BRT de 27/11
    expect(formatBrtTimeAndDate("2026-11-28T01:15:00.000Z")).toBe("22:15 - 27/11/2026");
    expect(formatBrtTimeAndDate("invalid-date")).toBeNull();
  });

  it("shows time and date from the last non-system message", () => {
    const conv = makeConv({
      lastMessageTime: "15:47",
      lastMessageAtISO: "2026-11-26T18:47:00.000Z",
      messages: [
        makeMsg({
          id: "m1",
          side: "out",
          senderType: "agent",
          time: "15:47",
          sentAtISO: "2026-11-26T18:47:00.000Z",
          text: "Olá, seja bem-vindo(a)",
        }),
        makeMsg({
          id: "m2",
          side: "out",
          senderType: "system",
          author: "Sistema",
          time: "16:00",
          sentAtISO: "2026-11-27T19:00:00.000Z",
          text: "Transferido",
        }),
      ],
    });

    const previewMsg = getConversationPreviewMessage(conv.messages);
    expect(previewMsg?.id).toBe("m1");
    expect(getConversationPreviewTime(conv, previewMsg)).toBe("15:47 - 26/11/2026");
  });

  it("combines time and date fields when message has no sentAtISO", () => {
    const convWithDateField = makeConv({
      lastMessageTime: "10:08",
      messages: [
        makeMsg({
          id: "m1",
          time: "10:08",
          date: "27/11/2026",
          sentAtISO: undefined,
        }),
      ],
    });
    expect(getConversationPreviewTime(convWithDateField)).toBe("10:08 - 27/11/2026");

    const convWithConvIsoFallback = makeConv({
      lastMessageTime: "08:43",
      lastMessageAtISO: "2026-11-26T11:43:00.000Z",
      messages: [
        makeMsg({
          id: "m2",
          time: "08:43",
          date: undefined,
          sentAtISO: undefined,
        }),
      ],
    });
    expect(getConversationPreviewTime(convWithConvIsoFallback)).toBe("08:43 - 26/11/2026");
  });

  it("falls back to conversation.lastMessageAtISO when messages are empty and to lastMessageTime when no ISO exists", () => {
    const emptyMsgsWithIso = makeConv({
      lastMessageTime: "12:22",
      lastMessageAtISO: "2026-11-26T15:22:00.000Z",
      messages: [],
    });
    expect(getConversationPreviewTime(emptyMsgsWithIso)).toBe("12:22 - 26/11/2026");

    const legacyNoIso = makeConv({
      lastMessageTime: "Agora",
      lastMessageAtISO: undefined,
      messages: [],
    });
    expect(getConversationPreviewTime(legacyNoIso)).toBe("Agora");
  });
});

describe("resolveEffectiveConversationUnreadCount & bot mirroring visibility", () => {
  it("preserves unreadCount and avoids 'operator' status when mirrored Site→WhatsApp ends with a bot reply (caso Gabriel/Lucimara)", () => {
    const mirroredMsgs = [
      makeMsg({
        id: "lcx-client-1",
        side: "in",
        senderType: "client",
        author: "Gabriel Nogueira",
        text: "retorna quando? pq ja estou esperando esse retorno a 5 dias",
      }),
      makeMsg({
        id: "lcx-bot-1",
        side: "out",
        senderType: "bot",
        author: "Fagner (SDR)",
        text: "Entendido, Gabriel. Peço desculpas pelo atraso. Vou verificar com a Lucimara...",
      }),
      makeMsg({
        id: "note-sxch-abc",
        side: "out",
        senderType: "system",
        author: "Fagner (Site → WhatsApp)",
        isInternalNote: true,
        text: "Recado do cliente enviado pelo Chat do Site",
      }),
    ];

    const lastReal = getConversationLastRealMessage(mirroredMsgs);
    expect(lastReal?.id).toBe("lcx-bot-1");
    expect(classifyConversationMessageSender(lastReal)).toBe("bot");
    expect(classifyConversationMessageSender(lastReal) === "operator").toBe(false);
    expect(getConversationPreviewPrefix(lastReal)).toBe("IA");
    expect(resolveEffectiveConversationUnreadCount(24, mirroredMsgs)).toBe(24);
  });

  it("preserves unreadCount after handoff notice from bot and system logs", () => {
    const handoffMsgs = [
      { id: "m1", senderType: "client", content: "Quero comprar", isInternalNote: false },
      {
        id: "hconf-1",
        senderType: "bot",
        content: "Seu atendimento foi encaminhado.",
        isInternalNote: false,
      },
      {
        id: "sys-1",
        senderType: "system",
        senderName: "Sistema",
        content: "Triagem aprovada",
        isInternalNote: true,
      },
    ];
    expect(resolveEffectiveConversationUnreadCount(5, handoffMsgs)).toBe(5);
  });

  it("clears stale unreadCount when the last real message is from a human operator without later attention notes", () => {
    const repliedMsgs = [
      { id: "m1", senderType: "client", content: "Bom dia", isInternalNote: false },
      { id: "m2", senderType: "bot", content: "Encaminhado", isInternalNote: false },
      {
        id: "m3",
        senderType: "agent",
        content: "Bom dia! Já vou verificar seu pedido.",
        isInternalNote: false,
      },
    ];
    expect(resolveEffectiveConversationUnreadCount(3, repliedMsgs)).toBe(0);
    expect(resolveEffectiveConversationUnreadCount(0, repliedMsgs)).toBe(0);
  });

  it("preserves unreadCount even after human reply when a supervisor whisper or Site mirror note arrives afterwards", () => {
    const withWhisper = [
      { id: "m1", senderType: "agent", content: "Já vou ver", isInternalNote: false },
      {
        id: "m2",
        senderType: "agent",
        content: "Cobrar entrega urgente",
        isInternalNote: true,
        metaDetails: { supervisorWhisper: true },
      },
    ];
    expect(resolveEffectiveConversationUnreadCount(1, withWhisper)).toBe(1);

    const withSiteNote = [
      { id: "m1", senderType: "agent", content: "Já vou ver", isInternalNote: false },
      {
        id: "note-sxch-999",
        senderType: "system",
        content: "Recado do cliente enviado pelo Chat do Site",
        isInternalNote: true,
      },
    ];
    expect(resolveEffectiveConversationUnreadCount(2, withSiteNote)).toBe(2);
  });

  it("preserves unreadCount when only internal notes/system logs are in the recent window", () => {
    const onlyNotes = [
      {
        id: "n1",
        senderType: "system",
        senderName: "Sistema",
        content: "Nota 1",
        isInternalNote: true,
      },
      { id: "n2", senderType: "agent", content: "Nota 2", isInternalNote: true },
    ];
    expect(resolveEffectiveConversationUnreadCount(4, onlyNotes)).toBe(4);
    expect(resolveEffectiveConversationUnreadCount(4, [])).toBe(4);
  });

  it("clears stale unreadCount when the last real message is a bot outbound/follow-up without client reply (caso fila Isabella 23/11)", () => {
    const staleFollowupMsgs = [
      {
        id: "msg_in_1",
        senderType: "client",
        provider: "meta",
        content: "Olá! Gostaria de saber mais sobre as soluções da Tecfag.",
        isInternalNote: false,
      },
      {
        id: "msg-1795384882670-w8ngi",
        senderType: "bot",
        provider: "meta",
        content: "Olá, tudo bem? Aqui é o Fagner, da Tecfag...",
        isInternalNote: false,
      },
      {
        id: "fu-ind-s1-958455ff",
        senderType: "bot",
        provider: "meta",
        content: "Olá! Conseguiu ver minha última mensagem?",
        isInternalNote: false,
      },
      {
        id: "sys-sdr-off-aaa19900",
        senderType: "system",
        senderName: "Sistema",
        content: "Atendimento direcionado automaticamente para Isabella Inhesta",
        isInternalNote: true,
      },
    ];
    expect(resolveEffectiveConversationUnreadCount(1, staleFollowupMsgs)).toBe(0);
  });
});
