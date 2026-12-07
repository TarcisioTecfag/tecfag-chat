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
      DisconnectReason: { loggedOut: 401, timedOut: 408, restartRequired: 515, connectionReplaced: 440 },
      Browsers: { ubuntu: (name) => ["Ubuntu", name, "1.0"] },
      fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1057478004], isLatest: true }),
      fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 1057478004], isLatest: true }),
      proto: {
        WebMessageInfo: { fromObject: (value) => ({ ...value }), toObject: (value) => value },
      },
    },
  });
  SessionManager.prototype.autoBootFromDB = async () => {};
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

test("408 (QR refs attempts ended) on unregistered session stops auto-reconnect loop, releases lease, clears QR, sets lastError and notifies SSE", async () => {
  await db
    .update(schema.whatsappConnections)
    .set({
      authEncrypted: null,
      baileysSessionStatus: "disconnected",
      lastError: null,
      leaseToken: null,
      leaseUntil: null,
      qrEncrypted: null,
      qrExpiresAt: null,
    })
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));

  const { createdSockets, makeWASocket } = createFakeSocketHarness();
  const { SessionManager } = await loadSessionManagerWithFakeSocket(makeWASocket);

  const sharedEvents = [];
  const shared = SessionManager.getInstance();
  shared.booted = true;
  shared.registerListener(tenant, (evt) => sharedEvents.push(evt), false);

  const mgr = SessionManager.forConnection(tenant, "conn-denis");
  await mgr.initSession(tenant);
  assert.equal(createdSockets.length, 1);

  const sock = createdSockets[0];
  sock.ev.emit("connection.update", { qr: "fake-qr-payload-408" });
  await new Promise((r) => setTimeout(r, 40));

  const [whileQr] = await db
    .select()
    .from(schema.whatsappConnections)
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));
  assert.equal(whileQr.baileysSessionStatus, "qr_ready");
  assert.ok(whileQr.qrEncrypted, "QR deve ser persistido enquanto aguarda leitura");
  assert.ok(whileQr.leaseToken, "Lease deve estar ativo durante exibição do QR");

  // WhatsApp closes after QR refs attempts ended (408) without scan
  sock.ev.emit("connection.update", {
    connection: "close",
    lastDisconnect: {
      error: Object.assign(new Error("QR refs attempts ended"), {
        output: { statusCode: 408 },
      }),
    },
  });
  await new Promise((r) => setTimeout(r, 60));

  const [afterExpired] = await db
    .select()
    .from(schema.whatsappConnections)
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));
  assert.equal(afterExpired.baileysSessionStatus, "disconnected");
  assert.equal(afterExpired.leaseToken, null, "Lease deve ser liberado após 408 de QR expirado");
  assert.equal(afterExpired.qrEncrypted, null, "QR expirado deve ser limpo");
  assert.match(afterExpired.lastError || "", /Tempo limite do QR Code expirado/i);

  const sseEvt = sharedEvents.find(
    (e) => e.type === "whatsapp_connection_status" && e.connectionId === "conn-denis",
  );
  assert.ok(sseEvt, "Evento SSE deve notificar expiração do QR");
  assert.equal(sseEvt.status, "disconnected");
  assert.match(sseEvt.lastError || "", /Tempo limite do QR Code expirado/i);
  assert.equal(mgr.getStatus(tenant), "disconnected");
  assert.equal(createdSockets.length, 1, "Não deve reabrir socket em loop após 408 QR refs");
});

test("408 network timeout on REGISTERED session still schedules automatic reconnect (preserves Valem and paired chips)", async () => {
  await db
    .update(schema.whatsappConnections)
    .set({
      authEncrypted: crypto.encryptConnectionAuth(
        tenant,
        "conn-denis",
        JSON.stringify({ creds: { registered: true, me: { id: "5514981227447:1@s.whatsapp.net" } }, keys: {} }),
      ),
      baileysSessionStatus: "connected",
      lastError: null,
      leaseToken: null,
      leaseUntil: null,
    })
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));

  const scheduledDelays = [];
  const origSetTimeout = globalThis.setTimeout;
  const fakeTimers = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (typeof ms === "number" && ms >= 1000 && ms <= 120000) {
      scheduledDelays.push(ms);
      const id = origSetTimeout(() => {}, 0);
      fakeTimers.push(id);
      return id;
    }
    return origSetTimeout(fn, ms, ...args);
  };

  try {
    const { createdSockets, makeWASocket } = createFakeSocketHarness();
    const { SessionManager } = await loadSessionManagerWithFakeSocket(makeWASocket);
    const shared = SessionManager.getInstance();
    shared.booted = true;

    const mgr = SessionManager.forConnection(tenant, "conn-denis");
    await mgr.initSession(tenant);
    assert.equal(createdSockets.length, 1);

    createdSockets[0].ev.emit("connection.update", {
      connection: "close",
      lastDisconnect: {
        error: Object.assign(new Error("Timed Out"), {
          output: { statusCode: 408 },
        }),
      },
    });
    await new Promise((r) => origSetTimeout(r, 60));

    assert.ok(
      scheduledDelays.some((ms) => ms === 3000),
      `Sessão registrada deve reconectar em 408 de rede (delays capturados: ${scheduledDelays.join(",")})`,
    );
    await mgr.shutdown();
  } finally {
    globalThis.setTimeout = origSetTimeout;
    for (const id of fakeTimers) clearTimeout(id);
  }
});

test("getMessage enforces fromMe=true, outbound direction, non-client senderType, and excludes internal notes (GHSA-mchp-4q3r-rw7m)", async () => {
  await db.insert(schema.contacts).values({
    id: "ct-retry-1",
    tenantId: tenant,
    name: "Cliente Retry",
    phone: "5514999990001",
  }).onConflictDoNothing();
  await db.insert(schema.conversations).values({
    id: "conv-retry-1",
    tenantId: tenant,
    contactId: "ct-retry-1",
    whatsappConnectionId: "conn-denis",
    status: "open",
  }).onConflictDoNothing();
  await db.insert(schema.messages).values([
    {
      id: "msg-inbound-1",
      tenantId: tenant,
      conversationId: "conv-retry-1",
      whatsappConnectionId: "conn-denis",
      senderType: "client",
      senderName: "Cliente",
      content: "Mensagem secreta recebida do cliente",
      direction: "inbound",
      isInternalNote: false,
      externalId: "stanza-inbound-1",
    },
    {
      id: "msg-note-1",
      tenantId: tenant,
      conversationId: "conv-retry-1",
      whatsappConnectionId: "conn-denis",
      senderType: "agent",
      senderName: "Denis",
      content: "Nota interna confidencial",
      direction: "outbound",
      isInternalNote: true,
      externalId: "stanza-note-1",
    },
    {
      id: "msg-outbound-1",
      tenantId: tenant,
      conversationId: "conv-retry-1",
      whatsappConnectionId: "conn-denis",
      senderType: "agent",
      senderName: "Denis",
      content: "Olá, segue proposta comercial",
      direction: "outbound",
      isInternalNote: false,
      externalId: "stanza-outbound-1",
    },
  ]).onConflictDoNothing();

  await db
    .update(schema.whatsappConnections)
    .set({ authEncrypted: null, leaseToken: null, leaseUntil: null })
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));

  const { createdSockets, makeWASocket } = createFakeSocketHarness();
  const { SessionManager } = await loadSessionManagerWithFakeSocket(makeWASocket);
  SessionManager.getInstance().booted = true;

  const mgr = SessionManager.forConnection(tenant, "conn-denis");
  await mgr.initSession(tenant);
  const getMessage = createdSockets[0].config.getMessage;
  assert.equal(typeof getMessage, "function");

  // 1. Inbound message with fromMe=false MUST return undefined
  assert.equal(
    await getMessage({ id: "stanza-inbound-1", remoteJid: "5514999990001@s.whatsapp.net", fromMe: false }),
    undefined,
  );
  // 2. Even a forged retry with fromMe=true targeting an inbound client message MUST return undefined
  assert.equal(
    await getMessage({ id: "stanza-inbound-1", remoteJid: "5514999990001@s.whatsapp.net", fromMe: true }),
    undefined,
  );
  // 3. Internal notes MUST NEVER be returned to WhatsApp retry receipts
  assert.equal(
    await getMessage({ id: "stanza-note-1", remoteJid: "5514999990001@s.whatsapp.net", fromMe: true }),
    undefined,
  );
  // 4. Legitimate outbound operator message with fromMe=true returns conversation content
  assert.deepEqual(
    await getMessage({ id: "stanza-outbound-1", remoteJid: "5514999990001@s.whatsapp.net", fromMe: true }),
    { conversation: "Olá, segue proposta comercial" },
  );

  await mgr.shutdown();
});

test("useDrizzleAuthState supports Baileys 7.1 SignalKeyStore (app-state-sync-key hydration, list, listIds, clear) and real Baileys 7.1.1 WASM core loads", async () => {
  const realBaileys = await import("@whiskeysockets/baileys");
  const realCore = await import("@whiskeysockets/baileys-core");

  assert.equal(typeof realBaileys.default, "function");
  assert.equal(realBaileys.DisconnectReason.timedOut, 408);
  assert.equal(typeof realBaileys.proto.WebMessageInfo.fromObject, "function");
  assert.equal(typeof realBaileys.proto.WebMessageInfo.toObject, "function");
  assert.equal(typeof realBaileys.proto.Message.AppStateSyncKeyData.fromObject, "function");
  assert.ok(Object.keys(realCore).length > 0, "baileys-core WASM exports must be available");

  // Verify drizzle-auth with real Baileys proto & BufferJSON
  await db
    .update(schema.whatsappConnections)
    .set({ authEncrypted: null, leaseToken: null, leaseUntil: null })
    .where(orm.eq(schema.whatsappConnections.id, "conn-denis"));

  const lease = await connectionService.acquireConnectionLease(tenant, "conn-denis");
  const { useDrizzleAuthState } = loadAccessSource("src/lib/baileys/drizzle-auth.ts", {
    "@whiskeysockets/baileys": realBaileys,
    "../../db": { db },
    "../../db/schema": schema,
    "drizzle-orm": orm,
    "../whatsapp/connections": connectionService,
    "../whatsapp/connection-crypto": crypto,
  });

  const auth = await useDrizzleAuthState(tenant, "conn-denis", lease);
  assert.equal(typeof auth.state.creds.registrationId, "number");
  await auth.state.keys.set({
    "sender-key": { "grp-1": new Uint8Array([1, 2, 3]) },
    "sender-key-memory": { "grp-1": { "user@s.whatsapp.net": true } },
    "app-state-sync-key": {
      "key-1": { keyData: new Uint8Array([9, 8, 7]), fingerprint: { rawId: 42 } },
    },
  });
  await auth.saveCreds();

  const reopened = await useDrizzleAuthState(tenant, "conn-denis", lease);
  const syncKeys = await reopened.state.keys.get("app-state-sync-key", ["key-1"]);
  assert.ok(syncKeys["key-1"], "app-state-sync-key deve reabrir hidratado");
  assert.equal(syncKeys["key-1"].fingerprint?.rawId, 42);

  // Prefix collision guard: listIds("sender-key") MUST NOT include "sender-key-memory"
  const senderIds = [];
  for await (const id of reopened.state.keys.listIds("sender-key")) senderIds.push(id);
  assert.deepEqual(senderIds, ["grp-1"]);

  const listedSync = [];
  for await (const [id, val] of reopened.state.keys.list("app-state-sync-key")) {
    listedSync.push([id, val.fingerprint?.rawId]);
  }
  assert.deepEqual(listedSync, [["key-1", 42]]);

  await reopened.state.keys.clear();
  const afterClear = [];
  for await (const id of reopened.state.keys.listIds("sender-key")) afterClear.push(id);
  assert.deepEqual(afterClear, []);

  await connectionService.releaseConnectionLease(tenant, "conn-denis", lease, true);
});
