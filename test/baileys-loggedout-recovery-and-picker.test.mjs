import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import * as orm from "drizzle-orm";
import * as pg from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";
import { loadAccessSource, routeStub, apiRequest } from "./helpers/access-harness.mjs";

const schema = loadAccessSource("src/db/schema.ts", {
  "drizzle-orm": orm,
  "drizzle-orm/pg-core": pg,
});
const policy = loadAccessSource("src/lib/whatsapp/connection-policy.ts");
const crypto = loadAccessSource("src/lib/whatsapp/connection-crypto.ts", {
  "./connection-policy": policy,
});

let client;
let db;
let connectionService;
let access;
let eventsModule;
const tenant = "tecfag-test";
const otherTenant = "valem-test";
const originalFlag = process.env.WHATSAPP_MULTI_CONNECTION_TENANTS;
const originalKey = process.env.WHATSAPP_CONNECTION_ENCRYPTION_KEY;

function isolatedModule(file, overrides) {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const imports = Object.fromEntries(
    source.statements.filter(ts.isImportDeclaration).map((item) => [item.moduleSpecifier.text, {}]),
  );
  return loadAccessSource(file, { ...imports, ...overrides });
}

const makeSession = (tenantId, operatorId, role = "agent") => ({
  tenantId,
  operator: { id: operatorId, role, name: operatorId, groupId: "grp-vendedor" },
  permissions: {
    views: { chat: true, settings: role === "admin" },
    settings: { canManageWhatsapp: role === "admin" },
    chat: { canCaptureChat: true, canViewAllChats: role === "admin", restrictToOwnChats: role !== "admin" },
  },
  accessGroup: { allowedChannels: ["whatsapp"] },
});

before(async () => {
  process.env.WHATSAPP_MULTI_CONNECTION_TENANTS = `${tenant},${otherTenant}`;
  process.env.WHATSAPP_CONNECTION_ENCRYPTION_KEY = "ef".repeat(32);
  client = new PGlite();
  db = drizzle(client, { schema });

  for (const table of [
    schema.tenants,
    schema.accessGroups,
    schema.operators,
    schema.contacts,
    schema.conversations,
    schema.messages,
    schema.mediaFiles,
    schema.pendingInbounds,
    schema.channelConfigs,
    schema.crmActionHistory,
  ]) {
    const config = pg.getTableConfig(table);
    const columns = config.columns
      .filter((c) => c.name !== "whatsapp_connection_id")
      .map((c) => {
        const type = c.getSQLType();
        const defaultValue = type.includes("timestamp")
          ? " DEFAULT now()"
          : type === "integer"
            ? " DEFAULT 0"
            : type === "boolean"
              ? " DEFAULT false"
              : type === "jsonb"
                ? " DEFAULT '{}'::jsonb"
                : "";
        return `"${c.name}" ${type}${c.name === "id" ? " PRIMARY KEY" : defaultValue}`;
      });
    await client.exec(`CREATE TABLE "${config.name}" (${columns.join(",")})`);
  }

  await client.exec(
    fs.readFileSync("src/db/migrations/0047_whatsapp_multi_connection.sql", "utf8"),
  );
  await client.exec(
    fs.readFileSync("src/db/migrations/0048_whatsapp_connection_group_access.sql", "utf8"),
  );

  await db.insert(schema.tenants).values([
    { id: tenant, name: "Tecfag Test", slug: "tecfag-test", connectionType: "meta" },
    { id: otherTenant, name: "Valem Test", slug: "valem-test", connectionType: "baileys" },
  ]);
  await db.insert(schema.operators).values([
    { id: "op-denis", tenantId: tenant, name: "Denis Menezes", email: "denis@test.invalid", passwordHash: "x", role: "agent" },
    { id: "op-outro", tenantId: tenant, name: "Outro Vendedor", email: "outro@test.invalid", passwordHash: "x", role: "agent" },
    { id: "op-admin", tenantId: tenant, name: "Admin", email: "admin@test.invalid", passwordHash: "x", role: "admin" },
    { id: "op-valem", tenantId: otherTenant, name: "Valem Admin", email: "valem@test.invalid", passwordHash: "x", role: "admin" },
  ]);
  await db.insert(schema.channelConfigs).values([
    {
      id: "cfg-tecfag",
      tenantId: tenant,
      activeProvider: "meta",
      connectionStatus: "connected",
    },
    {
      id: "cfg-valem",
      tenantId: otherTenant,
      activeProvider: "baileys",
      connectionStatus: "connected",
      baileysSessionStatus: "connected",
      baileysPairedPhone: "5514999990001",
      baileysAuthKeys: { creds: { registered: true, keepMe: "valem-secret" }, keys: {} },
    },
  ]);
  await db.insert(schema.whatsappConnections).values({
    id: "conn-denis",
    tenantId: tenant,
    name: "WhatsApp Denis",
    ownerOperatorId: "op-denis",
    baileysPairedPhone: "5514981227447",
    baileysSessionStatus: "connected",
    authEncrypted: crypto.encryptConnectionAuth(
      tenant,
      "conn-denis",
      JSON.stringify({ creds: { registered: true }, keys: {} }),
    ),
  });

  const overrides = { "../../db": { db }, "../../db/schema": schema, "drizzle-orm": orm };
  connectionService = loadAccessSource("src/lib/whatsapp/connections.ts", {
    ...overrides,
    "./connection-policy": policy,
    "./connection-crypto": crypto,
  });
  access = loadAccessSource("src/lib/access-control/conversation-access.ts", overrides);
  eventsModule = loadAccessSource("src/lib/access-control/conversation-events.ts", {
    ...overrides,
    "./conversation-access": access,
    "./channel-permissions": loadAccessSource("src/lib/access-control/channel-permissions.ts"),
  });
});

after(async () => {
  await client?.close();
  if (originalFlag === undefined) delete process.env.WHATSAPP_MULTI_CONNECTION_TENANTS;
  else process.env.WHATSAPP_MULTI_CONNECTION_TENANTS = originalFlag;
  if (originalKey === undefined) delete process.env.WHATSAPP_CONNECTION_ENCRYPTION_KEY;
  else process.env.WHATSAPP_CONNECTION_ENCRYPTION_KEY = originalKey;
});

function createFakeSocketHarness() {
  const createdSockets = [];
  const makeWASocket = (config) => {
    const ev = new EventEmitter();
    const sock = {
      ev,
      user: { id: "5514981227447:1@s.whatsapp.net" },
      config,
      end: () => {},
      logout: async () => {},
    };
    createdSockets.push(sock);
    return sock;
  };
  return { createdSockets, makeWASocket };
}

async function loadSessionManagerWithFakeSocket(makeWASocket) {
  const singletons = new Map();
  const drizzleAuth = loadAccessSource("src/lib/baileys/drizzle-auth.ts", {
    "@whiskeysockets/baileys": {
      initAuthCreds: () => ({ registered: false, freshQrCreds: true }),
      BufferJSON: { replacer: (_, v) => v, reviver: (_, v) => v },
    },
    "../../db": { db },
    "../../db/schema": schema,
    "drizzle-orm": orm,
    "../whatsapp/connections": connectionService,
    "../whatsapp/connection-crypto": crypto,
  });

  const { SessionManager } = isolatedModule("src/lib/baileys/session-manager.ts", {
    "node:crypto": await import("node:crypto"),
    "node:async_hooks": await import("node:async_hooks"),
    pino: { default: () => ({}) },
    "node-cache": {
      default: class NodeCache {
        get() { return undefined; }
        set() {}
      },
    },
    "../../db": { db },
    "../../db/schema": schema,
    "drizzle-orm": orm,
    "../graceful-shutdown": {
      registerShutdownTask: () => () => {},
      installGracefulShutdownHandlers: () => {},
    },
    "../runtime-singleton": {
      runtimeSingleton: (key, create) => {
        if (!singletons.has(key)) singletons.set(key, create());
        return singletons.get(key);
      },
      getRuntimeSingleton: (key) => singletons.get(key),
    },
    "../whatsapp/connections": connectionService,
    "../whatsapp/connection-policy": policy,
    "./drizzle-auth": drizzleAuth,
    "./jid-validator": loadAccessSource("src/lib/baileys/jid-validator.ts"),
    "@whiskeysockets/baileys": {
      default: makeWASocket,
      DisconnectReason: { loggedOut: 401, restartRequired: 515, connectionReplaced: 440 },
      Browsers: { ubuntu: (name) => ["Ubuntu", name, "1.0"] },
      fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1057478004], isLatest: true }),
      fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 1057478004], isLatest: true }),
      proto: {
        WebMessageInfo: { fromObject: (value) => ({ ...value }), toObject: (value) => value },
      },
    },
  });
  return { SessionManager, singletons };
}

test("401 loggedOut (Stream Errored conflict / device_removed) on additional connection clears authEncrypted, releases lease, saves lastError, preserves phone, and notifies SSE", async () => {
  const { createdSockets, makeWASocket } = createFakeSocketHarness();
  const { SessionManager } = await loadSessionManagerWithFakeSocket(makeWASocket);

  // Register a listener on the shared singleton without triggering autoBootFromDB
  const sharedEvents = [];
  const shared = SessionManager.getInstance();
  shared.booted = true;
  shared.registerListener(tenant, (evt) => sharedEvents.push(evt), false);

  const mgr = SessionManager.forConnection(tenant, "conn-denis");
  await mgr.initSession(tenant);
  assert.equal(createdSockets.length, 1);

  const sock = createdSockets[0];
  sock.ev.emit("connection.update", {
    connection: "close",
    lastDisconnect: {
      error: {
        message: "Stream Errored (conflict)",
        output: { statusCode: 401 },
        data: { tag: "conflict", attrs: { type: "device_removed" } },
      },
    },
  });

  // Allow async close handler to complete
  await new Promise((resolve) => setTimeout(resolve, 60));

  const [row] = await db
    .select()
    .from(schema.whatsappConnections)
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));

  assert.equal(row.baileysSessionStatus, "disconnected");
  assert.equal(row.authEncrypted, null, "authEncrypted revogado deve ser limpo no 401 loggedOut");
  assert.equal(row.leaseToken, null, "leaseToken deve ser liberado no 401 loggedOut");
  assert.equal(row.leaseUntil, null, "leaseUntil deve ser liberado no 401 loggedOut");
  assert.equal(row.baileysPairedPhone, "5514981227447", "Telefone pareado deve ser preservado");
  assert.match(row.lastError || "", /14 dias|QR Code/i);

  const statusEvt = sharedEvents.find(
    (e) => e.type === "whatsapp_connection_status" && e.connectionId === "conn-denis",
  );
  assert.ok(statusEvt, "Deve emitir whatsapp_connection_status para o SSE");
  assert.equal(statusEvt.status, "disconnected");
  assert.match(statusEvt.lastError || "", /QR Code/i);

  // Must NOT auto-reconnect without manual user trigger
  await new Promise((resolve) => setTimeout(resolve, 320));
  assert.equal(createdSockets.length, 1, "Sem clique manual, 401 não deve gerar QR em background");
});

test("manual Conectar / QR with stale creds hitting 401 automatically clears creds and generates a fresh QR session once without looping", async () => {
  // Seed stale encrypted credentials again
  await db
    .update(schema.whatsappConnections)
    .set({
      baileysSessionStatus: "disconnected",
      lastError: null,
      leaseToken: null,
      leaseUntil: null,
      authEncrypted: crypto.encryptConnectionAuth(
        tenant,
        "conn-denis",
        JSON.stringify({ creds: { registered: true, stale: true }, keys: {} }),
      ),
    })
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));

  const { createdSockets, makeWASocket } = createFakeSocketHarness();
  const { SessionManager } = await loadSessionManagerWithFakeSocket(makeWASocket);

  const mgr = SessionManager.forConnection(tenant, "conn-denis");
  await mgr.initSession(tenant, { allowFreshQrRetryOn401: true });
  assert.equal(createdSockets.length, 1);
  assert.equal(createdSockets[0].config.auth.creds.stale, true);

  // First attempt fails with 401 Connection Failure
  createdSockets[0].ev.emit("connection.update", {
    connection: "close",
    lastDisconnect: {
      error: {
        message: "Connection Failure",
        output: { statusCode: 401 },
      },
    },
  });

  // Wait for 250ms automatic fresh-QR retry
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(createdSockets.length, 2, "Deve regenerar 1 sessão limpa de QR automaticamente");
  assert.equal(createdSockets[1].config.auth.creds.freshQrCreds, true);

  // If the second attempt also fails with 401, it must NOT loop infinitely
  createdSockets[1].ev.emit("connection.update", {
    connection: "close",
    lastDisconnect: {
      error: {
        message: "Connection Failure",
        output: { statusCode: 401 },
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(createdSockets.length, 2, "Retry único consumido — nunca pode entrar em loop de 401");
});

test("corporate Baileys (valem, connectionId=null) NEVER wipes baileysAuthKeys on 401 close event", async () => {
  const { createdSockets, makeWASocket } = createFakeSocketHarness();
  const { SessionManager } = await loadSessionManagerWithFakeSocket(makeWASocket);

  const corpMgr = SessionManager.getInstance();
  corpMgr.booted = true;
  await corpMgr.initSession(otherTenant);
  assert.equal(createdSockets.length, 1);

  createdSockets[0].ev.emit("connection.update", {
    connection: "close",
    lastDisconnect: {
      error: {
        message: "Connection Failure",
        output: { statusCode: 401 },
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 60));

  const [cfg] = await db
    .select()
    .from(schema.channelConfigs)
    .where(orm.eq(schema.channelConfigs.tenantId, otherTenant));
  assert.equal(cfg.baileysSessionStatus, "disconnected");
  assert.equal(cfg.baileysPairedPhone, "5514999990001");
  assert.equal(cfg.baileysAuthKeys?.creds?.keepMe, "valem-secret");
});

test("GET /api/whatsapp/connections exposes hasDisconnectedPersonalBaileys while keeping canUseNumberPicker=false; POST connect resets stale auth and requests fresh QR", async () => {
  await db
    .update(schema.whatsappConnections)
    .set({
      baileysSessionStatus: "disconnected",
      lastError: "Sessão expirada (401)",
      leaseToken: null,
      leaseUntil: null,
      authEncrypted: crypto.encryptConnectionAuth(tenant, "conn-denis", '{"creds":{"registered":true}}'),
    })
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));

  let currentSession = makeSession(tenant, "op-denis", "agent");
  const initCalls = [];
  const route = isolatedModule("src/routes/api/whatsapp/connections.ts", {
    "node:crypto": await import("node:crypto"),
    "@tanstack/react-router": routeStub,
    "drizzle-orm": orm,
    "../../../db": { db },
    "../../../db/schema": schema,
    "../../../lib/auth-session": { requireSession: async () => ({ session: currentSession }) },
    "../../../lib/baileys/session-manager": {
      SessionManager: {
        getInstance: () => ({ notifyPublic() {} }),
        forConnection: () => ({
          initSession: async (t, opts) => {
            initCalls.push({ tenantId: t, opts });
          },
          disconnectSession: async () => {},
        }),
        disposeConnection: async () => {},
      },
    },
    "../../../lib/whatsapp/connection-crypto": crypto,
    "../../../lib/whatsapp/connection-policy": policy,
    "../../../lib/whatsapp/prepare-conversation": {},
    "../../../lib/access-control/conversation-access": access,
    "../../../lib/access-control/conversation-policy": loadAccessSource(
      "src/lib/access-control/conversation-policy.ts",
    ),
    "../../../lib/access-control/channel-permissions": loadAccessSource(
      "src/lib/access-control/channel-permissions.ts",
    ),
  }).Route.server.handlers;

  // Denis (owner with disconnected personal Baileys)
  const denisState = await (await route.GET({ request: apiRequest(undefined, "GET") })).json();
  assert.equal(denisState.canUseNumberPicker, false);
  assert.equal(denisState.hasOwnBaileysConnection, true);
  assert.equal(denisState.hasDisconnectedPersonalBaileys, true);

  // Outro vendedor (without personal Baileys)
  currentSession = makeSession(tenant, "op-outro", "agent");
  const outroState = await (await route.GET({ request: apiRequest(undefined, "GET") })).json();
  assert.equal(outroState.canUseNumberPicker, false);
  assert.equal(outroState.hasOwnBaileysConnection, false);
  assert.equal(outroState.hasDisconnectedPersonalBaileys, false);

  // Denis clicks Conectar / QR -> stale authEncrypted cleared before initSession({ allowFreshQrRetryOn401: true })
  currentSession = makeSession(tenant, "op-denis", "agent");
  const connectRes = await route.POST({
    request: apiRequest({ action: "connect", connectionId: "conn-denis" }),
  });
  assert.equal(connectRes.status, 202);
  const [afterConnect] = await db
    .select()
    .from(schema.whatsappConnections)
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));
  assert.equal(afterConnect.authEncrypted, null, "authEncrypted expirado deve ser zerado antes de gerar novo QR");
  assert.equal(afterConnect.lastError, null);
  assert.equal(initCalls.length, 1);
  assert.equal(initCalls[0].opts?.allowFreshQrRetryOn401, true);
});

test("SSE filterConversationEvent restricts whatsapp_connection_status strictly to owner and tenant admins", async () => {
  const evt = {
    type: "whatsapp_connection_status",
    connectionId: "conn-denis",
    status: "disconnected",
    lastError: "Sessão expirada",
  };

  // Owner receives it
  const forDenis = await eventsModule.filterConversationEvent(
    makeSession(tenant, "op-denis", "agent"),
    evt,
  );
  assert.equal(forDenis?.connectionId, "conn-denis");
  assert.equal(forDenis?.status, "disconnected");

  // Same-tenant admin receives it
  const forAdmin = await eventsModule.filterConversationEvent(
    makeSession(tenant, "op-admin", "admin"),
    evt,
  );
  assert.equal(forAdmin?.connectionId, "conn-denis");

  // Another seller in same tenant does NOT receive it
  const forOutro = await eventsModule.filterConversationEvent(
    makeSession(tenant, "op-outro", "agent"),
    evt,
  );
  assert.equal(forOutro, null);

  // Cross-tenant admin (valem) does NOT receive it
  const forValem = await eventsModule.filterConversationEvent(
    makeSession(otherTenant, "op-valem", "admin"),
    { ...evt, tenantId: tenant },
  );
  assert.equal(forValem, null);

  // refreshOnly hint delivers safely without leaking connection fields
  const refreshHint = await eventsModule.filterConversationEvent(
    makeSession(tenant, "op-outro", "agent"),
    { type: "whatsapp_connection_status", refreshOnly: true, connectionId: "secret" },
  );
  assert.deepEqual(refreshHint, { type: "whatsapp_connection_status", refreshOnly: true });
});

test("UI contracts: WhatsappNumberPicker & useWhatsappConnections handle disconnected warning, inline QR, SSE sync, and zero native controls", () => {
  const pickerSrc = fs.readFileSync("src/components/chat/WhatsappNumberPicker.tsx", "utf8");
  const hookSrc = fs.readFileSync("src/hooks/useWhatsappConnections.ts", "utf8");
  const panelSrc = fs.readFileSync("src/components/chat/ChatPanel.tsx", "utf8");
  const stateSrc = fs.readFileSync("src/hooks/useChatState.tsx", "utf8");

  assert.match(pickerSrc, /Seu WhatsApp pessoal está desconectado/);
  assert.match(pickerSrc, /Reconectar \/ Ler QR/);
  assert.match(pickerSrc, /SystemTooltip/);
  assert.doesNotMatch(pickerSrc, /\btitle=/, "Proibido usar atributo nativo title=");
  assert.doesNotMatch(pickerSrc, /<select\b/, "Proibido usar <select> nativo");

  assert.match(hookSrc, /whatsapp:connections-changed/);
  assert.match(hookSrc, /chat:reconnected/);
  assert.match(hookSrc, /inFlightRefreshByTenant/);

  assert.match(stateSrc, /data\.type === "whatsapp_connection_status"/);
  assert.match(panelSrc, /hasOwnBaileysConnection/);
});
