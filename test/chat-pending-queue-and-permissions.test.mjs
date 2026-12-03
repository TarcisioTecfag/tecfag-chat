import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadAccessSource } from "./helpers/access-harness.mjs";

const {
  canReadConversation,
  conversationReadRules,
  OWN_CONVERSATIONS_PRESET,
  VENDEDOR_MINE_AND_QUEUE_PRESET,
} = loadAccessSource("src/lib/access-control/conversation-policy.ts");

const {
  normalizeGroupPermissions,
  ROLE_PRESETS,
  DEFAULT_ADMIN_PERMISSIONS,
} = loadAccessSource("src/lib/rbac.ts");

const aiPersonaMod = loadAccessSource("src/lib/ai-persona.ts");
const chatPreviewMod = loadAccessSource("src/lib/chat-preview.ts");

const {
  PENDING_QUEUE_ANNOUNCEMENT_KEY,
  isPersonalPendingQueueEnabled,
  isSystemTransferMessage,
  classifyPendingQueueConversation,
  resolveConversationPendingQueueReason,
  getPendingQueueReasonLabel,
  formatPendingQueueBadge,
} = loadAccessSource("src/lib/chat-pending-queue.ts", {
  "./ai-persona": aiPersonaMod,
  "./chat-preview": chatPreviewMod,
});

const makePrincipal = (chat = {}, patch = {}) => ({
  tenantId: "tecfag",
  operator: { id: "op-vendedor", role: "agent" },
  permissions: { views: { chat: true }, chat: { canViewAllChats: false, ...chat } },
  accessGroup: { allowedChannels: ["whatsapp", "livechat"] },
  ...patch,
});

const makeRecord = (patch = {}) => ({
  id: "conv-1",
  tenantId: "tecfag",
  operatorId: "op-vendedor",
  queueState: "meus",
  mainChannel: "whatsapp",
  whatsappConnectionId: null,
  ...patch,
});

test("ROLE_PRESETS.vendedor enforces Meus + Fila tabs only while allowing read-only closed history without breaking active isolation", () => {
  const normalized = normalizeGroupPermissions({ permissions: ROLE_PRESETS.vendedor.permissions });
  assert.equal(normalized.chat.restrictToOwnChats, true);
  assert.equal(normalized.chat.canViewAllChats, false);
  assert.equal(normalized.chat.canViewQueueAll, false);
  assert.equal(normalized.chat.canViewQueueMine, true);
  assert.equal(normalized.chat.canViewQueueWaiting, true);
  assert.equal(normalized.chat.canViewQueueBot, false);
  assert.equal(normalized.chat.canViewQueueClosed, false);
  assert.equal(normalized.chat.canReadOwnClosedHistory, true);
  assert.equal(normalized.chat.canReadAllClosedHistory, true);

  const p = makePrincipal(normalized.chat);
  const rules = conversationReadRules(p);
  assert.deepEqual(rules.queues, ["meus", "fila"]);
  assert.equal(rules.canViewAllTab, false);
  assert.equal(rules.ownOnly, true);
  assert.equal(rules.allowOwnClosedHistory, true);
  assert.equal(rules.allowAllClosedHistory, true);

  // Pode ver seus próprios atendimentos ativos em Meus e histórico finalizado (próprio, sem operador ou de outros operadores) na base
  assert.equal(canReadConversation(p, makeRecord({ queueState: "meus", operatorId: "op-vendedor" })), true);
  assert.equal(canReadConversation(p, makeRecord({ queueState: "finalizados", operatorId: "op-vendedor" })), true);
  assert.equal(canReadConversation(p, makeRecord({ queueState: "finalizados", operatorId: null })), true);
  assert.equal(canReadConversation(p, makeRecord({ queueState: "finalizados", operatorId: "op-outro" })), true);

  // Continua bloqueando atendimentos ATIVOS de outros vendedores, bot, fila sem dono, canal bloqueado e outro tenant
  assert.equal(canReadConversation(p, makeRecord({ queueState: "meus", operatorId: "op-outro" })), false);
  assert.equal(canReadConversation(p, makeRecord({ queueState: "fila", operatorId: null })), false);
  assert.equal(canReadConversation(p, makeRecord({ queueState: "automacao", operatorId: null })), false);
  assert.equal(canReadConversation(p, makeRecord({ queueState: "automacao", operatorId: "op-vendedor" })), false);
  assert.equal(canReadConversation(p, makeRecord({ queueState: "finalizados", operatorId: "op-outro", mainChannel: "instagram" })), false);
  assert.equal(canReadConversation(p, makeRecord({ queueState: "finalizados", operatorId: "op-outro", tenantId: "valem" })), false);
  assert.equal(canReadConversation(p, makeRecord({ tenantId: "valem", operatorId: "op-vendedor" })), false);

  // Se canReadAllClosedHistory=false e apenas canReadOwnClosedHistory=true, mantém restrição estrita ao próprio histórico
  const ownClosedOnly = makePrincipal({ ...normalized.chat, canReadAllClosedHistory: false, canReadOwnClosedHistory: true });
  assert.equal(canReadConversation(ownClosedOnly, makeRecord({ queueState: "finalizados", operatorId: "op-vendedor" })), true);
  assert.equal(canReadConversation(ownClosedOnly, makeRecord({ queueState: "finalizados", operatorId: "op-outro" })), false);
  assert.equal(canReadConversation(ownClosedOnly, makeRecord({ queueState: "finalizados", operatorId: null })), false);
});

test("canViewQueueAll explicitly controls visibility of the Todos tab and resolves contradictions", () => {
  // Múltiplas filas habilitadas mas canViewQueueAll=false => aba Todos oculta
  const noTodos = conversationReadRules(
    makePrincipal({
      restrictToOwnChats: false,
      canViewAllChats: true,
      canViewQueueAll: false,
      canViewQueueMine: true,
      canViewQueueWaiting: true,
      canViewQueueBot: true,
      canViewQueueClosed: true,
    }),
  );
  assert.equal(noTodos.canViewAllTab, false);

  // restrictToOwnChats=true vence canViewQueueAll=true e canViewAllChats=true
  const ownWins = conversationReadRules(
    makePrincipal({
      restrictToOwnChats: true,
      canViewAllChats: true,
      canViewQueueAll: true,
      canViewQueueMine: true,
      canViewQueueWaiting: true,
    }),
  );
  assert.equal(ownWins.ownOnly, true);
  assert.equal(ownWins.canViewAllTab, false);

  // Admin default mantém aba Todos visível
  const adminRules = conversationReadRules(
    makePrincipal(DEFAULT_ADMIN_PERMISSIONS.chat, { operator: { id: "op-admin", role: "admin" } }),
  );
  assert.equal(adminRules.canViewAllTab, true);
  assert.deepEqual(adminRules.queues, ["meus", "fila", "automacao", "finalizados"]);

  // Compatibilidade legada: grupos sem canViewQueueAll herdam de canViewAllChats
  const legacyWithAll = normalizeGroupPermissions({
    permissions: { views: { chat: true }, chat: { canViewAllChats: true, restrictToOwnChats: false } },
  });
  assert.equal(legacyWithAll.chat.canViewQueueAll, true);

  const legacyWithoutAll = normalizeGroupPermissions({
    permissions: { views: { chat: true }, chat: { canViewAllChats: false, restrictToOwnChats: false } },
  });
  assert.equal(legacyWithoutAll.chat.canViewQueueAll, false);

  // Presets coerentes
  assert.equal(OWN_CONVERSATIONS_PRESET.canViewQueueAll, false);
  assert.equal(VENDEDOR_MINE_AND_QUEUE_PRESET.canViewQueueWaiting, true);
  assert.equal(VENDEDOR_MINE_AND_QUEUE_PRESET.canReadOwnClosedHistory, true);
});

test("personal pending Fila mode is enabled exclusively for industrial triage policy (Tecfag) and preserves Valem", () => {
  assert.equal(isPersonalPendingQueueEnabled("tecfag"), true);
  assert.equal(isPersonalPendingQueueEnabled("valem"), false);
  assert.equal(isPersonalPendingQueueEnabled(null), false);
  assert.equal(isPersonalPendingQueueEnabled(undefined), false);
  assert.equal(PENDING_QUEUE_ANNOUNCEMENT_KEY, "chat_fila_pending_filter_v1");
});

test("classifyPendingQueueConversation enforces transfer and unanswered rules without changing queueState", () => {
  // 1. Transferido sem 1ª mensagem humana
  assert.equal(
    classifyPendingQueueConversation({
      queueState: "meus",
      operatorId: "op-1",
      currentOperatorId: "op-1",
      hasPendingTransfer: true,
      lastRealSenderRole: "client",
      lastAgentMessageAtMs: null,
      lastTransferEventAtMs: 2000,
    }),
    "transferred_no_first_reply",
  );

  // 2. Transferido após mensagem humana antiga de outro vendedor -> ainda precisa da 1ª mensagem
  assert.equal(
    classifyPendingQueueConversation({
      queueState: "meus",
      operatorId: "op-1",
      currentOperatorId: "op-1",
      hasPendingTransfer: false,
      lastRealSenderRole: "operator",
      lastAgentMessageAtMs: 1000,
      lastTransferEventAtMs: 2000,
    }),
    "transferred_no_first_reply",
  );

  // 3. Operador enviou mensagem pública depois da transferência -> sai da Fila
  assert.equal(
    classifyPendingQueueConversation({
      queueState: "meus",
      operatorId: "op-1",
      currentOperatorId: "op-1",
      hasPendingTransfer: false,
      lastRealSenderRole: "operator",
      lastAgentMessageAtMs: 3000,
      lastTransferEventAtMs: 2000,
    }),
    null,
  );

  // 4. Cliente mandou última mensagem -> Sem resposta
  assert.equal(
    classifyPendingQueueConversation({
      queueState: "meus",
      operatorId: "op-1",
      currentOperatorId: "op-1",
      hasPendingTransfer: false,
      lastRealSenderRole: "client",
      lastAgentMessageAtMs: 3000,
      lastTransferEventAtMs: 2000,
    }),
    "unanswered",
  );

  // 5. Bot mandou última mensagem sem humano nunca ter respondido -> Transferido sem 1ª msg
  assert.equal(
    classifyPendingQueueConversation({
      queueState: "meus",
      operatorId: "op-1",
      currentOperatorId: "op-1",
      hasPendingTransfer: false,
      lastRealSenderRole: "bot",
      lastAgentMessageAtMs: null,
      lastTransferEventAtMs: null,
    }),
    "transferred_no_first_reply",
  );

  // 6. Outro operador ou conversa finalizada -> nunca entra
  assert.equal(
    classifyPendingQueueConversation({
      queueState: "meus",
      operatorId: "op-2",
      currentOperatorId: "op-1",
      hasPendingTransfer: true,
      lastRealSenderRole: "client",
    }),
    null,
  );
  assert.equal(
    classifyPendingQueueConversation({
      queueState: "finalizados",
      operatorId: "op-1",
      currentOperatorId: "op-1",
      hasPendingTransfer: true,
      lastRealSenderRole: "client",
    }),
    null,
  );
});

test("resolveConversationPendingQueueReason handles reading, internal notes, retroactive transfers and human replies", () => {
  const t1 = "2026-11-30T10:00:00.000Z";
  const t2 = "2026-11-30T10:05:00.000Z";
  const t3 = "2026-11-30T10:06:00.000Z";
  const t4 = "2026-11-30T10:10:00.000Z";

  // Cliente falou, operador leu e mandou apenas nota interna -> continua na Fila ("unanswered")
  assert.equal(
    resolveConversationPendingQueueReason(
      {
        queue: "meus",
        operatorId: "op-1",
        messages: [
          { id: "m1", author: "Cliente", text: "Olá, quero orçamento", time: "10:00", side: "in", senderType: "client", sentAtISO: t1 },
          { id: "m2", author: "Victor", text: "Vou verificar estoque", time: "10:05", side: "out", senderType: "agent", isInternalNote: true, sentAtISO: t2 },
        ],
      },
      "op-1",
    ),
    "unanswered",
  );

  // Transferência retroativa detectada por log de sistema após mensagem antiga de outro operador
  assert.equal(
    resolveConversationPendingQueueReason(
      {
        queue: "meus",
        operatorId: "op-1",
        messages: [
          { id: "m1", author: "SDR", text: "Vou te encaminhar agora", time: "10:00", side: "out", senderType: "agent", sentAtISO: t1 },
          { id: "m2", author: "Sistema", text: "Atendimento transferido para Victor Goes (Setor: Máquinas)", time: "10:05", side: "out", senderType: "system", isInternalNote: true, sentAtISO: t2 },
        ],
      },
      "op-1",
    ),
    "transferred_no_first_reply",
  );

  // Operador responde publicamente depois da transferência -> sai imediatamente da Fila
  assert.equal(
    resolveConversationPendingQueueReason(
      {
        queue: "meus",
        operatorId: "op-1",
        pendingQueueReason: "transferred_no_first_reply",
        pendingTransferAtISO: t2,
        messages: [
          { id: "m1", author: "Cliente", text: "Olá", time: "10:00", side: "in", senderType: "client", sentAtISO: t1 },
          { id: "m2", author: "Sistema", text: "Atendimento transferido para Victor Goes", time: "10:05", side: "out", senderType: "system", isInternalNote: true, sentAtISO: t2 },
          { id: "m3", author: "Victor", text: "Bom dia! Como posso ajudar?", time: "10:10", side: "out", senderType: "agent", isInternalNote: false, sentAtISO: t4 },
        ],
      },
      "op-1",
    ),
    null,
  );

  // Transferência pendente do backend + nota interna posterior (sem resposta pública) -> continua pendente
  assert.equal(
    resolveConversationPendingQueueReason(
      {
        queue: "meus",
        operatorId: "op-1",
        pendingQueueReason: "transferred_no_first_reply",
        pendingTransferAtISO: t2,
        messages: [
          { id: "m1", author: "Cliente", text: "Quero uma seladora", time: "10:00", side: "in", senderType: "client", sentAtISO: t1 },
          { id: "m2", author: "Victor", text: "Nota interna: checar frete", time: "10:06", side: "out", senderType: "agent", isInternalNote: true, sentAtISO: t3 },
        ],
      },
      "op-1",
    ),
    "transferred_no_first_reply",
  );

  assert.equal(isSystemTransferMessage({ senderType: "system", content: "Atendimento transferido para Victor Goes" }), true);
  assert.equal(isSystemTransferMessage({ senderType: "client", content: "Atendimento transferido para Victor Goes" }), false);

  // Follow-up outbound antigo do Fagner (fu-ind-s1-*) sem transferência pendente NÃO polui a Fila
  assert.equal(
    resolveConversationPendingQueueReason(
      {
        queue: "meus",
        operatorId: "op-1",
        messages: [
          { id: "fu-ind-s1-123", author: "Fagner (SDR)", text: "Oi! Ainda precisa de ajuda?", time: "10:00", side: "out", senderType: "bot", sentAtISO: t1 },
        ],
      },
      "op-1",
    ),
    null,
  );

  // Espelhamento Site→WhatsApp (lcx-*) ou aviso de encaminhamento (hconf-*) ENTRA na Fila
  assert.equal(
    resolveConversationPendingQueueReason(
      {
        queue: "meus",
        operatorId: "op-1",
        messages: [
          { id: "m-old", author: "Lucimara", text: "Vou verificar", time: "09:00", side: "out", senderType: "agent", sentAtISO: t1 },
          { id: "lcx-999", author: "Fagner (SDR)", text: "Já avisei o pós-venda para te retornar!", time: "10:05", side: "out", senderType: "bot", provider: "livechat", sentAtISO: t2 },
        ],
      },
      "op-1",
    ),
    "unanswered",
  );
  assert.equal(
    resolveConversationPendingQueueReason(
      {
        queue: "meus",
        operatorId: "op-1",
        messages: [
          { id: "hconf-888", author: "Fagner (SDR)", text: "Seu atendimento foi encaminhado para Victor Goes.", time: "10:05", side: "out", senderType: "bot", sentAtISO: t2 },
        ],
      },
      "op-1",
    ),
    "transferred_no_first_reply",
  );
});

test("badge formatting and reason labels match product spec", () => {
  assert.equal(formatPendingQueueBadge(0), null);
  assert.equal(formatPendingQueueBadge(-3), null);
  assert.equal(formatPendingQueueBadge(1), "1");
  assert.equal(formatPendingQueueBadge(17), "17");
  assert.equal(formatPendingQueueBadge(99), "99");
  assert.equal(formatPendingQueueBadge(100), "99+");
  assert.equal(formatPendingQueueBadge(245), "99+");
  assert.equal(getPendingQueueReasonLabel("transferred_no_first_reply"), "Transferido · sem 1ª msg");
  assert.equal(getPendingQueueReasonLabel("unanswered"), "Sem resposta");
});

test("Design System and multi-tenant security guards hold across new UI and API modules", () => {
  const root = process.cwd();
  const wizardSrc = fs.readFileSync(path.join(root, "src/components/chat/FilaFeatureWizardSpotlight.tsx"), "utf8");
  const groupsSrc = fs.readFileSync(path.join(root, "src/components/chat/GroupsView.tsx"), "utf8");
  const announcementsSrc = fs.readFileSync(path.join(root, "src/routes/api/auth/announcements.ts"), "utf8");
  const pendingDbSrc = fs.readFileSync(path.join(root, "src/lib/chat-pending-queue-db.ts"), "utf8");

  assert.equal(/\stitle=/.test(wizardSrc), false, "FilaFeatureWizardSpotlight.tsx não deve usar atributo nativo title=");
  for (const [label, src] of [["FilaFeatureWizardSpotlight.tsx", wizardSrc], ["GroupsView.tsx", groupsSrc]]) {
    assert.equal(/<select[\s>]/.test(src), false, `${label} não deve usar <select> nativo`);
    assert.equal(/type="(?:date|time|datetime-local)"/.test(src), false, `${label} não deve usar inputs de data/hora nativos`);
  }

  assert.match(announcementsSrc, /requireSession\(/, "announcements API deve usar requireSession");
  assert.match(announcementsSrc, /eq\(operators\.tenantId,\s*session\.tenantId\)/, "announcements API deve isolar por session.tenantId");
  assert.match(announcementsSrc, /eq\(operators\.id,\s*session\.operator\.id\)/, "announcements API deve atualizar apenas o operador da sessão");

  assert.match(pendingDbSrc, /eq\(conversations\.tenantId,\s*session\.tenantId\)/);
  assert.match(pendingDbSrc, /eq\(messages\.tenantId,\s*tenantId\)/);
  assert.match(pendingDbSrc, /eq\(commercialTransferResponseEvents\.tenantId,\s*tenantId\)/);
});
