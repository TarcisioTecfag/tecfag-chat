import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import {
  assertDealContextVersion,
  DealContextError,
  findActiveGraceDeal,
  isCurrentDealEligible,
} from "../src/lib/crm/conversation-deal-policy";

function extractPostHandler(filePath: string, bindings: Record<string, unknown>) {
  const source = readFileSync(filePath, "utf8");
  const tree = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  let initializer: string | undefined;
  function walk(node: ts.Node) {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(tree) === "POST" &&
      ts.isArrowFunction(node.initializer)
    ) {
      initializer = node.initializer.getText(tree);
    }
    ts.forEachChild(node, walk);
  }
  walk(tree);
  if (!initializer) throw new Error(`Handler POST não encontrado em ${filePath}`);
  const compiled = ts.transpileModule(`const handler = ${initializer};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function(...Object.keys(bindings), `${compiled}; return handler;`)(
    ...Object.values(bindings),
  ) as (ctx: { request: Request }) => Promise<Response>;
}

describe("Finalizar conversa sem negociação + Minimizar hub de negociação (somente leitura)", () => {
  const root = process.cwd();
  const updateQueuePath = join(root, "src/routes/api/chats/update-queue.ts");

  function createUpdateQueueHarness(
    opts: {
      conv?: Partial<{
        id: string;
        tenantId: string;
        contactId: string;
        operatorId: string | null;
        sectorId: string | null;
        queueState: string;
        whatsappConnectionId: string | null;
        version: number;
      }>;
      operatorId?: string;
      role?: "agent" | "admin";
      permissions?: Partial<{
        canFinishChat: boolean;
        canCaptureChat: boolean;
        canTransferChat: boolean;
        canOverrideChat: boolean;
      }>;
      dealContext?: {
        currentDealId: string | null;
        previousDealId: string | null;
        selectionRequired: boolean;
        version: number;
      };
      deals?: Array<{
        id: string;
        title: string;
        status: string;
        isLinked: boolean;
        closedAt?: string | null;
        closedByOperatorId?: string | null;
      }>;
    } = {},
  ) {
    const tenantId = opts.conv?.tenantId ?? "tenant-x";
    const convRow = {
      id: opts.conv?.id ?? "conv-1",
      tenantId,
      contactId: opts.conv?.contactId ?? "cont-1",
      operatorId: opts.conv?.operatorId !== undefined ? opts.conv.operatorId : "op-1",
      sectorId: opts.conv?.sectorId ?? null,
      queueState: opts.conv?.queueState ?? "meus",
      whatsappConnectionId: opts.conv?.whatsappConnectionId ?? null,
      version: opts.conv?.version ?? 1,
    };

    const recordedActions: Array<Record<string, unknown>> = [];
    const endContextCalls: string[] = [];
    const insertedMessages: Array<Record<string, unknown>> = [];
    let updatedConvRow: Record<string, unknown> | null = null;

    const makeTableStub = (name: string) => ({
      __table: name,
      id: `${name}.id`,
      tenantId: `${name}.tenantId`,
      version: `${name}.version`,
      name: `${name}.name`,
      conversationId: `${name}.conversationId`,
      completedAt: `${name}.completedAt`,
      metadata: `${name}.metadata`,
    });

    const conversationsTbl = makeTableStub("conversations");
    const contactsTbl = makeTableStub("contacts");
    const messagesTbl = makeTableStub("messages");
    const operatorsTbl = makeTableStub("operators");
    const sectorsTbl = makeTableStub("sectors");
    const agentFlowStatesTbl = makeTableStub("agentFlowStates");

    const makeSelectChain = (table: unknown) => ({
      where: () => {
        if (table === conversationsTbl) return Promise.resolve([convRow]);
        if (table === operatorsTbl) return Promise.resolve([{ id: "op-2", name: "Colega" }]);
        if (table === sectorsTbl) return Promise.resolve([{ id: "sec-1", name: "Comercial" }]);
        return Promise.resolve([]);
      },
    });

    const tx = {
      update: (table: unknown) => ({
        set: (data: Record<string, unknown>) => ({
          where: () => ({
            returning: async () => {
              if (table === conversationsTbl) {
                updatedConvRow = {
                  ...convRow,
                  ...data,
                  version: convRow.version + 1,
                };
                return [updatedConvRow];
              }
              if (table === contactsTbl) {
                return [{ name: "Cliente Teste" }];
              }
              return [];
            },
          }),
        }),
      }),
      insert: (table: unknown) => ({
        values: async (val: Record<string, unknown>) => {
          if (table === messagesTbl) insertedMessages.push(val);
          return [];
        },
      }),
      select: () => ({
        from: (table: unknown) => makeSelectChain(table),
      }),
    };

    const dbStub = {
      select: () => ({
        from: (table: unknown) => makeSelectChain(table),
      }),
      transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    };

    const stateContext = opts.dealContext ?? {
      currentDealId: null,
      previousDealId: null,
      selectionRequired: true,
      version: 3,
    };
    const stateDeals = opts.deals ?? [];

    const bindings = {
      requireSession: async () => ({
        session: {
          tenantId,
          operator: {
            id: opts.operatorId ?? "op-1",
            name: "Operador Teste",
            role: opts.role ?? "agent",
          },
          permissions: {
            chat: {
              canFinishChat: opts.permissions?.canFinishChat ?? true,
              canCaptureChat: opts.permissions?.canCaptureChat ?? true,
              canTransferChat: opts.permissions?.canTransferChat ?? true,
              canOverrideChat: opts.permissions?.canOverrideChat ?? false,
            },
          },
        },
      }),
      requireConversationAccess: async () => null,
      requireConversationSendAccess: async () => null,
      requireCrmDealAccess: async () => null,
      hasWhatsappConnectionAccess: async () => true,
      loadOperatorAccess: async () => null,
      isDedicatedBaileysRoutingEnabled: async () => false,
      resolveTargetConnectionForTransfer: async () => ({
        featureEnabled: false,
        connectionId: null,
        connectionInfo: null,
      }),
      handoffConversationAcrossChannels: async () => ({ redirected: false }),
      syncConversationDeals: async () => stateDeals.length > 0,
      DEAL_REQUIRED_MESSAGE: "Todo contato e atendimento precisa de uma negociação.",
      getAiPersona: () => ({ name: "Fagner", triagePolicy: "standard" }),
      setAttendanceActor: async () => {},
      getDealContext: async () => ({
        conversation: convRow,
        context: stateContext,
        deals: stateDeals,
      }),
      assertDealContextVersion,
      isCurrentDealEligible,
      findActiveGraceDeal,
      DealContextError,
      recordConversationAction: async (_tx: unknown, input: Record<string, unknown>) => {
        recordedActions.push(input);
      },
      selectDealContext: async () => {},
      endDealContext: async (_tx: unknown, _t: string, convId: string) => {
        endContextCalls.push(convId);
      },
      SdrDebouncer: { getInstance: () => ({ clearSession: () => {} }) },
      recordCrmAction: async () => {},
      recordCommercialTransfer: async () => {},
      SlaEngine: { getInstance: () => ({ syncConversationQueueChange: async () => {} }) },
      SessionManager: { getInstance: () => ({ notifyPublic: () => {} }) },
      auditService: { enqueueAudit: async () => {} },
      db: dbStub,
      conversations: conversationsTbl,
      contacts: contactsTbl,
      messages: messagesTbl,
      operators: operatorsTbl,
      sectors: sectorsTbl,
      agentFlowStates: agentFlowStatesTbl,
      and: (...args: unknown[]) => args,
      eq: (...args: unknown[]) => args,
      isNull: (...args: unknown[]) => args,
      sql: (strings: TemplateStringsArray, ...vals: unknown[]) => ({ strings, vals }),
    };

    return {
      post: extractPostHandler(updateQueuePath, bindings),
      recordedActions,
      endContextCalls,
      insertedMessages,
      getUpdatedConv: () => updatedConvRow,
    };
  }

  test("permite finalizar conversa em 'meus' sem nenhuma negociação vinculada (sem expectedContextVersion)", async () => {
    const h = createUpdateQueueHarness({
      conv: { queueState: "meus", operatorId: "op-1", version: 2 },
      deals: [],
      dealContext: {
        currentDealId: null,
        previousDealId: null,
        selectionRequired: false,
        version: 1,
      },
    });

    const res = await h.post({
      request: new Request("http://localhost/api/chats/update-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv-1",
          queueState: "finalizados",
          expectedVersion: 2,
        }),
      }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.queueState).toBe("finalizados");
    expect(json.responsibleName).toBe("Finalizado");
    expect(h.endContextCalls).toEqual(["conv-1"]);
    expect(h.recordedActions).toHaveLength(1);
    expect(h.recordedActions[0].dealId).toBeNull();
  });

  test("permite finalizar conversa em 'meus' mesmo quando existem negociações elegíveis e nenhuma foi selecionada como atual (nem mesmo com versão de contexto defasada)", async () => {
    const h = createUpdateQueueHarness({
      conv: { queueState: "meus", operatorId: "op-1", version: 4 },
      deals: [
        { id: "deal-1", title: "Proposta A", status: "open", isLinked: true },
        { id: "deal-2", title: "Proposta B", status: "paused", isLinked: true },
      ],
      dealContext: {
        currentDealId: null,
        previousDealId: "deal-1",
        selectionRequired: true,
        version: 7,
      },
    });

    const res = await h.post({
      request: new Request("http://localhost/api/chats/update-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv-1",
          queueState: "finalizados",
          expectedVersion: 4,
          expectedContextVersion: 2, // versão antiga não deve bloquear encerramento
        }),
      }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.queueState).toBe("finalizados");
    expect(h.endContextCalls).toEqual(["conv-1"]);
  });

  test("permite finalizar conversa sem dono na fila/automação sem negociação quando operador possui canFinishChat e canCaptureChat", async () => {
    for (const initialQueue of ["fila", "automacao"] as const) {
      const h = createUpdateQueueHarness({
        conv: { queueState: initialQueue, operatorId: null, version: 1 },
        deals: [],
        permissions: { canFinishChat: true, canCaptureChat: true },
      });

      const res = await h.post({
        request: new Request("http://localhost/api/chats/update-queue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId: "conv-1",
            queueState: "finalizados",
            expectedVersion: 1,
          }),
        }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.queueState).toBe("finalizados");
    }
  });

  test("preserva proteções RBAC: bloqueia finalizar atendimento ativo de outro operador, bloqueia fila sem canCaptureChat e bloqueia sem canFinishChat", async () => {
    // 1. Atendimento ativo de outro operador
    const hOtherOwner = createUpdateQueueHarness({
      conv: { queueState: "meus", operatorId: "op-other", version: 1 },
      operatorId: "op-1",
      permissions: { canFinishChat: true, canCaptureChat: true, canOverrideChat: true },
    });
    const resOther = await hOtherOwner.post({
      request: new Request("http://localhost/api/chats/update-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv-1",
          queueState: "finalizados",
          expectedVersion: 1,
        }),
      }),
    });
    expect(resOther.status).toBe(403);

    // 2. Conversa na fila sem canCaptureChat
    const hNoCapture = createUpdateQueueHarness({
      conv: { queueState: "fila", operatorId: null, version: 1 },
      permissions: { canFinishChat: true, canCaptureChat: false },
    });
    const resNoCapture = await hNoCapture.post({
      request: new Request("http://localhost/api/chats/update-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv-1",
          queueState: "finalizados",
          expectedVersion: 1,
        }),
      }),
    });
    expect(resNoCapture.status).toBe(403);

    // 3. Próprio atendimento sem canFinishChat
    const hNoFinish = createUpdateQueueHarness({
      conv: { queueState: "meus", operatorId: "op-1", version: 1 },
      permissions: { canFinishChat: false, canCaptureChat: true },
    });
    const resNoFinish = await hNoFinish.post({
      request: new Request("http://localhost/api/chats/update-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv-1",
          queueState: "finalizados",
          expectedVersion: 1,
        }),
      }),
    });
    expect(resNoFinish.status).toBe(403);
  });

  test("mantém exigência de negociação selecionada ao transferir e preserva registro na negociação atual ao finalizar com card selecionado", async () => {
    // Transferir com 2 negociações elegíveis sem seleção atual continua retornando 409 DEAL_CONTEXT_REQUIRED
    const hTransfer = createUpdateQueueHarness({
      conv: { queueState: "meus", operatorId: "op-1", version: 1 },
      deals: [
        { id: "deal-1", title: "Proposta A", status: "open", isLinked: true },
        { id: "deal-2", title: "Proposta B", status: "open", isLinked: true },
      ],
      dealContext: {
        currentDealId: null,
        previousDealId: null,
        selectionRequired: true,
        version: 3,
      },
    });

    const resTransfer = await hTransfer.post({
      request: new Request("http://localhost/api/chats/update-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv-1",
          queueState: "meus",
          operatorId: "op-2",
          expectedVersion: 1,
          expectedContextVersion: 3,
        }),
      }),
    });
    expect(resTransfer.status).toBe(409);
    expect((await resTransfer.json()).code).toBe("DEAL_CONTEXT_REQUIRED");

    // Finalizar quando HÁ negociação atual selecionada continua gravando no card atual
    const hCloseWithDeal = createUpdateQueueHarness({
      conv: { queueState: "meus", operatorId: "op-1", version: 1 },
      deals: [{ id: "deal-1", title: "Proposta A", status: "open", isLinked: true }],
      dealContext: {
        currentDealId: "deal-1",
        previousDealId: null,
        selectionRequired: true,
        version: 3,
      },
    });

    const resClose = await hCloseWithDeal.post({
      request: new Request("http://localhost/api/chats/update-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv-1",
          queueState: "finalizados",
          expectedVersion: 1,
          expectedContextVersion: 3,
        }),
      }),
    });
    expect(resClose.status).toBe(200);
    expect(hCloseWithDeal.recordedActions[0].dealId).toBe("deal-1");
  });

  test("UI: hub ConversationDealRequirement permite minimizar para modo somente leitura, expandir e finalizar respeitando 100% o Design System", () => {
    const dealReqSrc = readFileSync(
      join(root, "src/components/crm/ConversationDealRequirement.tsx"),
      "utf-8",
    );
    const chatPanelSrc = readFileSync(join(root, "src/components/chat/ChatPanel.tsx"), "utf-8");
    const useChatStateSrc = readFileSync(join(root, "src/hooks/useChatState.tsx"), "utf-8");
    const mobileActionsSrc = readFileSync(
      join(root, "src/components/mobile/MobileActionsModal.tsx"),
      "utf-8",
    );

    // Hub minimizável + modo somente leitura + botão finalizar + anotação preservada
    expect(dealReqSrc).toContain('data-chat-deal-hub-toggle="minimize"');
    expect(dealReqSrc).toContain('data-chat-deal-hub-toggle="expand"');
    expect(dealReqSrc).toContain('data-chat-deal-hub-minimized="true"');
    expect(dealReqSrc).toContain('data-chat-deal-hub-finish="true"');
    expect(dealReqSrc).toContain("Somente leitura");
    expect(dealReqSrc).toContain('data-chat-annotation-trigger="deal-requirement"');
    expect(dealReqSrc).toContain("SystemTooltip");

    // Proibição estrita de controles HTML nativos (AGENTS.md)
    expect(dealReqSrc).not.toMatch(/\btitle\s*=/);
    expect(dealReqSrc).not.toMatch(/<select[\s>]/i);
    expect(dealReqSrc).not.toMatch(/type=["'](?:date|time|datetime-local)["']/i);

    // ChatPanel integra estado minimizado, badge Somente leitura, bloqueio de interação e finalização sem deal
    expect(chatPanelSrc).toContain("isDealHubMinimized");
    expect(chatPanelSrc).toContain("isDealSelectionReadOnly");
    expect(chatPanelSrc).toContain("canFinishActiveChat");
    expect(chatPanelSrc).toContain("minimized={isDealHubMinimized}");
    expect(chatPanelSrc).toContain("onMinimizedChange={setIsDealHubMinimized}");
    expect(chatPanelSrc).toContain("onRequestFinish={canFinishActiveChat");

    // finishChat em useChatState é resiliente à ausência/falha de dealContext e invalida cache pós-encerramento
    expect(useChatStateSrc).toContain("invalidateDealContextCache(id)");
    expect(useChatStateSrc).toContain(
      "...(expectedContextVersion !== undefined ? { expectedContextVersion } : {})",
    );

    // MobileActionsModal também libera finalização na fila sem negociação para quem tem canCapture + canFinish
    expect(mobileActionsSrc).toContain("(isMine || (isPendingInQueue && canCapture)) && canFinish");

    // ChatMessageBubble evita closure stale no React.memo ao alternar modo somente leitura (hub minimizado / escolha de deal)
    const messageBubbleSrc = readFileSync(
      join(root, "src/components/chat/ChatMessageBubble.tsx"),
      "utf-8",
    );
    expect(chatPanelSrc).toContain("interactionReadOnly={isChatInteractionReadOnly}");
    expect(chatPanelSrc).toContain("(!isDedicatedMetaBlocked || isOwner)");
    expect(messageBubbleSrc).toContain("interactionReadOnly?: boolean;");
    expect(messageBubbleSrc).toContain(
      "if (Boolean(prev.interactionReadOnly) !== Boolean(next.interactionReadOnly)) return false;",
    );

    // GET /api/chats/:id/deals?statusOnly=1 não exige negociação em conversas já finalizadas
    const dealsRouteSrc = readFileSync(
      join(root, "src/routes/api/chats/$conversationId/deals.ts"),
      "utf-8",
    );
    expect(dealsRouteSrc).toContain(
      'const isClosedConversation = conv.queueState === "finalizados";',
    );
    expect(dealsRouteSrc).toContain(
      "const dealRequired = isClosedConversation || isLookupReadOnly || gracePeriodActive || hasActiveCurrentDeal",
    );
    expect(dealsRouteSrc).toContain(
      "currentDealRequired: !isClosedConversation && !isLookupReadOnly && !gracePeriodActive && !hasActiveCurrentDeal && eligibleCount > 0 && isOwnerInMeus,",
    );
  });

  test("GET /api/chats/:id/deals?statusOnly=1 retorna dealRequired=false e currentDealRequired=false para conversa finalizada sem negociação", async () => {
    const dealsRoutePath = join(root, "src/routes/api/chats/$conversationId/deals.ts");
    const source = readFileSync(dealsRoutePath, "utf8");
    const tree = ts.createSourceFile(dealsRoutePath, source, ts.ScriptTarget.Latest, true);
    let initializer: string | undefined;
    function walk(node: ts.Node) {
      if (
        ts.isPropertyAssignment(node) &&
        node.name.getText(tree) === "GET" &&
        ts.isArrowFunction(node.initializer)
      ) {
        initializer = node.initializer.getText(tree);
      }
      ts.forEachChild(node, walk);
    }
    walk(tree);
    if (!initializer) throw new Error("Handler GET não encontrado em deals.ts");

    const compiled = ts.transpileModule(`const handler = ${initializer};`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;

    const convRow = {
      id: "conv-closed-no-deal",
      tenantId: "tenant-x",
      contactId: "cont-1",
      operatorId: "op-1",
      queueState: "finalizados",
    };

    const bindings: Record<string, unknown> = {
      corsHeaders: {},
      requireSession: async () => ({
        session: {
          tenantId: "tenant-x",
          operator: { id: "op-1", name: "Op 1", role: "agent" },
          permissions: { views: { chat: true }, crm: { canViewCrm: true } },
        },
      }),
      requireConversationAccess: async () => null,
      requireCrmPermission: () => null,
      canReadCrmDeal: () => true,
      conversationHasDeal: async () => false,
      getDealContext: async () => ({
        conversation: convRow,
        context: { currentDealId: null, previousDealId: null, selectionRequired: true, version: 2 },
        deals: [],
      }),
      isCurrentDealEligible,
      findActiveGraceDeal,
      getDealPostCloseGraceExpiresAt: () => null,
      crmService: {},
      handleCrmError: (err: unknown) => Response.json({ error: String(err) }, { status: 500 }),
      listCustomFields: async () => [],
      conversations: { id: "conversations.id", tenantId: "conversations.tenantId" },
      contacts: {},
      crmAccounts: {},
      eq: (...args: unknown[]) => args,
      and: (...args: unknown[]) => args,
      db: {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [convRow],
            }),
          }),
        }),
        transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}),
      },
    };

    const getHandler = new Function(...Object.keys(bindings), `${compiled}; return handler;`)(
      ...Object.values(bindings),
    ) as (ctx: { request: Request; params: { conversationId: string } }) => Promise<Response>;

    const res = await getHandler({
      request: new Request("http://localhost/api/chats/conv-closed-no-deal/deals?statusOnly=1"),
      params: { conversationId: "conv-closed-no-deal" },
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.dealRequired).toBe(false);
    expect(data.currentDealRequired).toBe(false);
  });
});
