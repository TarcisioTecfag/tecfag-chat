// ══════════════════════════════════════════════════════════════════════════════
// 🔌 LIVECHAT WEBSOCKET — Servidor de mensageria em tempo real
// Endpoint: /ws/livechat
// Auth: ?tenantId=valem&cookieId=XXXXXXXX (identificador do visitante)
//       ?tenantId=valem&operatorToken=JWT (para painel de operador)
// Integração: LiveChatDebouncer (Acúmulo + Stop & Restart + Fragmentação)
// ══════════════════════════════════════════════════════════════════════════════

import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "http";
import crypto from "crypto";
import {
  upsertVisitor,
  updateVisitorData,
  getOrCreateActiveChat,
  updateChatStatus,
  saveMessage,
  getChatHistory,
  getVisitorAllMessages,
  recordPageview,
  updatePageviewMetrics,
  recordClickEvent,
  getActiveVisitors,
  getVisitorPageviews,
  getChatById,
  applyOperatorChatAction,
} from "./livechatStorage";
import { generateProactiveGreeting, isNoise } from "./livechatAI";
import { bridgeLiveChatToWhatsApp } from "./livechat-bridge";
import { calculateIntentScore, scoreToTemperature, isAtacadoQualificado } from "./livechatScoring";
import { searchProducts, extractSearchTermFromUrl } from "./trayCatalogService";
import { LiveChatDebouncer } from "./livechatDebouncer";
import { extractMediaContent } from "./livechatDocumentReader";
import { getAuthSessionByToken } from "../auth-session";
import { canMonitorAllSiteVisitors } from "../access-control/channel-permissions";
import { persistDataUrlToObjectStorage } from "../object-storage";
import { isSdrTenant } from "../ai-persona";
import { siteGateway } from "./site-gateway";
import { buildSiteCatalogMediaUrl, clampSiteText, isSiteOriginAllowed } from "./site-channel-policy";
import {
  captureSiteContext,
  isExternalSiteReferrer,
  mergeSiteContexts,
  siteProductInquiryText,
  type SiteContext,
} from "./site-context";
import {
  applySiteIdentity,
  handleIndustrialSiteMessage,
  loadSiteChannelSettings,
  restartIndustrialSiteConversation,
  usesIndustrialSiteCore,
} from "./site-industrial-adapter";

const uuid = () => crypto.randomUUID();

// ── Tipos de eventos ──────────────────────────────────────────────────────────

type ClientType = "visitor" | "operator";

interface LcConnection {
  ws: WebSocket;
  type: ClientType;
  tenantId: string;
  visitorId?: string; // para visitors
  chatId?: string; // chat ativo
  operatorId?: string; // para operators
  operatorToken?: string;
  delivery?: Promise<void>;
  pendingEvents?: number;
  /** Tenant com núcleo de triagem industrial: o site usa o mesmo atendimento do WhatsApp. */
  industrial?: boolean;
  siteOrigin?: string;
  siteContext?: SiteContext | null;
}

// Mapas de conexões ativas
const visitorConnections = new Map<string, LcConnection>(); // key: visitorId
const operatorConnections = new Map<string, LcConnection>(); // key: operatorId

// ── Helpers ───────────────────────────────────────────────────────────────────

function send(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToOperators(tenantId: string, event: unknown) {
  for (const conn of operatorConnections.values()) {
    if (conn.tenantId === tenantId) {
      conn.pendingEvents = (conn.pendingEvents ?? 0) + 1;
      if (conn.pendingEvents > 200) { conn.ws.close(1008, "Reconecte para atualizar o painel"); continue; }
      conn.delivery = (conn.delivery ?? Promise.resolve()).then(async () => {
        if (await authorizeOperatorConnection(conn)) send(conn.ws, event);
      }).catch(() => { conn.ws.close(1008, "Sessão inválida"); }).finally(() => { conn.pendingEvents = Math.max(0, (conn.pendingEvents ?? 1) - 1); });
    }
  }
}

async function authorizeOperatorConnection(conn: LcConnection) {
  if (conn.ws.readyState !== WebSocket.OPEN) return null;
  const session = conn.operatorToken ? await getAuthSessionByToken(conn.operatorToken) : null;
  if (!session || session.tenantId !== conn.tenantId || session.operator.id !== conn.operatorId || !canMonitorAllSiteVisitors(session)) {
    conn.ws.close(1008, "Permissão de monitoramento revogada"); return null;
  }
  return session;
}

// ── Setup do WebSocket Server ─────────────────────────────────────────────────

export function setupLiveChatWebSocket(wss: WebSocketServer) {
  console.log("[LC WS] Servidor WebSocket Live Chat inicializado em /ws/livechat");

  wss.on("connection", async (ws: WebSocket, req: IncomingMessage) => {
    const url = new URL(req.url || "/", "http://localhost");
    const tenantId = url.searchParams.get("tenantId") || "";
    const cookieId = url.searchParams.get("cookieId") || "";
    const operatorToken = url.searchParams.get("operatorToken") || "";
    const currentUrl = url.searchParams.get("currentUrl") || "";
    const currentTitle = url.searchParams.get("currentTitle") || "";

    if (!tenantId) {
      ws.close(1008, "tenantId obrigatório");
      return;
    }
    // O tenant informado pelo widget é apenas um seletor: precisa existir no servidor.
    if (!isSdrTenant(tenantId)) {
      ws.close(1008, "Empresa não reconhecida");
      return;
    }

    // ── Conexão de OPERADOR ────────────────────────────────────────────────
    if (operatorToken) {
      const session = await getAuthSessionByToken(operatorToken);
      if (!session) {
        ws.close(1008, "Sessão de operador inválida ou expirada");
        return;
      }
      if (session.tenantId !== tenantId) {
        ws.close(1008, "Acesso não autorizado para este tenant");
        return;
      }
      if (!canMonitorAllSiteVisitors(session)) { ws.close(1008, "Permissão insuficiente para monitorar visitantes"); return; }

      const operatorId = session.operator.id;
      const conn: LcConnection = { ws, type: "operator", tenantId: session.tenantId, operatorId, operatorToken };
      operatorConnections.set(operatorId, conn);

      console.log(
        `[LC WS] Operador ${session.operator.name} (${operatorId}) conectado (tenant: ${session.tenantId})`,
      );

      // Envia snapshot dos visitantes ativos
      try {
        const visitors = await getActiveVisitors(session.tenantId);
        if (await authorizeOperatorConnection(conn)) send(ws, { type: "visitors_snapshot", visitors });
      } catch (e) {
        console.error("[LC WS] Erro ao carregar visitantes:", e);
      }

      if (ws.readyState !== WebSocket.OPEN) {
        if (operatorConnections.get(operatorId) === conn) operatorConnections.delete(operatorId);
        return;
      }
      const authorizationTimer = setInterval(() => { void authorizeOperatorConnection(conn).catch(() => ws.close(1008, "Sessão inválida")); }, 15000);
      ws.on("message", (data) => handleOperatorMessage(conn, data.toString()));
      ws.on("close", () => {
        clearInterval(authorizationTimer);
        if (operatorConnections.get(operatorId) === conn) operatorConnections.delete(operatorId);
        console.log(`[LC WS] Operador ${operatorId} desconectado`);
      });
      return;
    }

    // ── Conexão de VISITANTE ───────────────────────────────────────────────
    if (!cookieId || cookieId.length > 200) {
      ws.close(1008, "cookieId obrigatório para visitante");
      return;
    }

    const industrial = usesIndustrialSiteCore(tenantId);
    const siteContext = industrial ? captureSiteContext({
      page: { url: currentUrl, title: currentTitle, referrer: url.searchParams.get("referrer") },
      entry: { url: url.searchParams.get("entryUrl"), title: url.searchParams.get("entryTitle"), referrer: url.searchParams.get("entryReferrer") },
    }, req.headers.origin, new Date()) : null;
    if (industrial) {
      try {
        const siteSettings = await loadSiteChannelSettings(tenantId);
        if (!siteSettings.enabled) {
          ws.close(1008, "Atendimento pelo site indisponível");
          return;
        }
        if (!isSiteOriginAllowed(req.headers.origin, siteSettings.allowedOrigins)) {
          ws.close(1008, "Origem não autorizada");
          return;
        }
      } catch (e: any) {
        console.error("[LC WS] Erro ao validar canal do site:", e?.message);
        ws.close(1011, "Erro interno");
        return;
      }
    }

    let visitor: any;
    let chat: any;
    let initialPageviewId: string | undefined;

    try {
      // Cria/atualiza visitante (só persiste referrer quando for externo ao domínio do site)
      const initialExternalReferrer = industrial
        ? isExternalSiteReferrer(siteContext?.entry.referrer, siteContext?.entry.url || siteContext?.page.url)
          ? siteContext?.entry.referrer
          : isExternalSiteReferrer(siteContext?.page.referrer, siteContext?.page.url)
            ? siteContext?.page.referrer
            : undefined
        : isExternalSiteReferrer(url.searchParams.get("referrer"), currentUrl)
          ? url.searchParams.get("referrer") || undefined
          : undefined;
      visitor = await upsertVisitor(tenantId, cookieId, {
        currentUrl: industrial ? siteContext?.page.url : currentUrl || undefined,
        currentTitle: industrial ? siteContext?.page.title : currentTitle || undefined,
        ...(initialExternalReferrer ? { referrer: initialExternalReferrer } : {}),
        ipAddress:
          (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ||
          req.socket.remoteAddress,
        userAgent: req.headers["user-agent"] || undefined,
      });

      // Cria/recupera chat ativo
      chat = await getOrCreateActiveChat(tenantId, visitor.id);

      // Registra pageview de entrada
      if (industrial ? siteContext : currentUrl) {
        const pv = await recordPageview(tenantId, visitor.id, siteContext?.page.url || currentUrl, industrial ? siteContext!.page.title : currentTitle);
        initialPageviewId = pv?.id;
      }
    } catch (e: any) {
      console.error("[LC WS] Erro ao criar visitante:", e?.message);
      ws.close(1011, "Erro interno");
      return;
    }

    const conn: LcConnection = {
      ws,
      type: "visitor",
      tenantId,
      visitorId: visitor.id,
      chatId: chat.id,
      industrial,
      siteOrigin: req.headers.origin,
      siteContext,
    };
    visitorConnections.set(visitor.id, conn);
    const unregisterSite = industrial
      ? siteGateway.register(tenantId, visitor.id, (payload) => send(ws, payload))
      : null;

    console.log(`[LC WS] Visitante ${visitor.id} conectado (tenant: ${tenantId})`);

    if (initialPageviewId) {
      send(ws, { type: "pageview_recorded", pageviewId: initialPageviewId });
    }

    // Envia histórico unificado de todas as conversas/sessões anteriores do visitante
    try {
      const history = await getVisitorAllMessages(tenantId, visitor.id, 80);
      send(ws, { type: "chat_history", chatId: chat.id, messages: history });
    } catch (e) {
      console.error("[LC WS] Erro ao carregar histórico persistente:", e);
    }

    // Notifica operadores do novo visitante
    broadcastToOperators(tenantId, {
      type: "visitor_connected",
      visitor,
      chatId: chat.id,
    });

    // Saudação proativa (perfil industrial: a apresentação da persona é feita pelo núcleo
    // na primeira mensagem do visitante, evitando saudação duplicada e regras de outro tenant)
    if (!industrial && (!chat.status || chat.status === "active")) {
      const historyCount = (await getChatHistory(tenantId, chat.id, 1)).length;
      if (historyCount === 0) {
        setTimeout(async () => {
          try {
            const greeting = await generateProactiveGreeting(tenantId, currentUrl, currentTitle);
            await saveMessage(tenantId, chat.id, "ai", greeting);
            send(ws, { type: "message", chatId: chat.id, sender: "ai", content: greeting });
            broadcastToOperators(tenantId, {
              type: "new_message",
              chatId: chat.id,
              visitorId: visitor.id,
              sender: "ai",
              content: greeting,
            });
          } catch (e) {
            console.error("[LC WS] Erro na saudação proativa:", e);
          }
        }, 1000);
      }
    }

    // ── Listener de mensagens do visitante ──────────────────────────────────
    ws.on("message", async (data) => {
      try {
        const payload = JSON.parse(data.toString());
        await handleVisitorMessage(conn, visitor, chat, payload, tenantId);
      } catch (e: any) {
        console.error("[LC WS] Erro ao processar mensagem do visitante:", e?.message);
      }
    });

    ws.on("close", async () => {
      LiveChatDebouncer.getInstance().clearSession(visitor.id);
      unregisterSite?.();
      if (visitorConnections.get(visitor.id) === conn) visitorConnections.delete(visitor.id);
      console.log(`[LC WS] Visitante ${visitor.id} desconectado`);
      broadcastToOperators(tenantId, {
        type: "visitor_disconnected",
        visitorId: visitor.id,
        chatId: chat.id,
      });
    });
  });
}

// ── Handler de mensagens do VISITANTE ─────────────────────────────────────────

async function handleVisitorMessage(
  conn: LcConnection,
  visitor: any,
  chat: any,
  payload: any,
  tenantId: string,
) {
  let { type, content } = payload;
  const url = payload.url || payload.currentPage;
  const title = payload.title || payload.pageTitle;
  let capturedSiteContext: SiteContext | null = null;
  if (conn.industrial) {
    const inquiry = type === "product_inquiry" || type === "PRODUCT_INQUIRY";
    const captured = captureSiteContext(payload.siteContext || {
      page: { url: url || visitor.currentUrl, title: title || visitor.currentTitle, referrer: payload.referrer },
      entry: payload.entryUrl || payload.entryReferrer
        ? { url: payload.entryUrl, title: payload.entryTitle, referrer: payload.entryReferrer }
        : undefined,
      product: { url: payload.productUrl, name: payload.productName || payload.productSlug },
    }, conn.siteOrigin, new Date(), inquiry);
    capturedSiteContext = captured;
    conn.siteContext = mergeSiteContexts(conn.siteContext, captured);
    if (inquiry) {
      const requestText = siteProductInquiryText(captured);
      const inquiryMsgId =
        typeof payload.messageId === "string" && payload.messageId && payload.messageId.length <= 200
          ? payload.messageId
          : type === "PRODUCT_INQUIRY"
            ? `inq_${Date.now()}`
            : "";
      if (!requestText || !inquiryMsgId) {
        send(conn.ws, { type: "product_inquiry_rejected", messageId: payload.messageId,
          message: "Não foi possível identificar o produto. Envie sua dúvida pelo chat." });
        return;
      }
      payload.messageId = inquiryMsgId;
      type = "visitor_message";
      content = requestText;
    }
  }

  if (type === "VISITOR_CONNECT") {
    let connectPageviewId: string | undefined;
    if (conn.industrial && conn.siteContext) {
      const connectExternalRef =
        !isExternalSiteReferrer(visitor.referrer, visitor.currentUrl) &&
        isExternalSiteReferrer(
          conn.siteContext.entry.referrer,
          conn.siteContext.entry.url || conn.siteContext.page.url,
        )
          ? conn.siteContext.entry.referrer
          : undefined;
      await updateVisitorData(tenantId, visitor.id, {
        currentUrl: conn.siteContext.page.url,
        currentTitle: conn.siteContext.page.title,
        ...(connectExternalRef ? { referrer: connectExternalRef } : {}),
      });
      if (connectExternalRef) visitor.referrer = connectExternalRef;
      if (!visitor.currentUrl && conn.siteContext.page.url) {
        const pv = await recordPageview(
          tenantId,
          visitor.id,
          conn.siteContext.page.url,
          conn.siteContext.page.title,
        );
        connectPageviewId = pv?.id;
      }
      visitor.currentUrl = conn.siteContext.page.url;
      visitor.currentTitle = conn.siteContext.page.title;
    } else if (url) {
      if (!visitor.currentUrl) {
        const pv = await recordPageview(tenantId, visitor.id, url, title);
        connectPageviewId = pv?.id;
      }
      await updateVisitorData(tenantId, visitor.id, {
        currentUrl: url,
        currentTitle: title,
      });
      visitor.currentUrl = url;
      visitor.currentTitle = title;
    }
    send(conn.ws, {
      type: "CONNECTED",
      visitorId: visitor.id,
      chatId: chat.id,
      pageviewId: connectPageviewId,
    });
    try {
      const recent = await getVisitorAllMessages(tenantId, visitor.id, 40);
      for (const msg of recent) {
        if (msg.sender === "ai" || msg.sender === "operator") {
          const msgContent =
            msg.contentType === "image" && msg.mediaUrl
              ? `[Anexo_Cliente: ${buildSiteCatalogMediaUrl(tenantId, msg.mediaUrl)}]`
              : msg.content || "";
          if (!msgContent || /^\[[A-Z0-9_]+[:\]]/.test(msgContent.trim())) continue;
          send(conn.ws, {
            type: "CHAT_REPLY",
            chatId: msg.chatId || chat.id,
            messageId: msg.id,
            sender: msg.sender === "operator" ? "agent" : "ai",
            content: msgContent,
            timestamp: msg.sentAt ? new Date(msg.sentAt).toISOString() : new Date().toISOString(),
            ...(msg.quotedMessageContent
              ? {
                  quotedMessageId: msg.quotedMessageId || undefined,
                  quotedMessageSender: msg.quotedMessageSender || undefined,
                  quotedMessageContent: msg.quotedMessageContent,
                }
              : {}),
            fromHistory: true,
          });
        }
      }
    } catch {}
    return;
  }

  if (type === "HEARTBEAT") {
    await updateVisitorData(tenantId, visitor.id, {});
    return;
  }

  if (type === "RESTART_CHAT") {
    LiveChatDebouncer.getInstance().clearSession(visitor.id);
    await updateChatStatus(tenantId, chat.id, "closed", { outcome: "abandoned" });
    const nextChat = await getOrCreateActiveChat(tenantId, visitor.id);
    conn.chatId = nextChat.id;
    Object.assign(chat, nextChat);
    if (conn.industrial && typeof restartIndustrialSiteConversation === "function") {
      await restartIndustrialSiteConversation(tenantId, visitor.id);
    }
    return;
  }

  if ((type === "visitor_identify" || type === "SET_VISITOR_NAME") && conn.industrial) {
    const identity = await applySiteIdentity(
      tenantId,
      visitor.id,
      payload.name,
      payload.doc,
      payload.email,
      payload.phone,
    );
    const fields: Record<string, unknown> = {};
    if (identity.name) fields.name = identity.name;
    if (identity.email) fields.email = identity.email;
    if (identity.phone) fields.phone = identity.phone;
    if (identity.cnpj) fields.cnpj = identity.cnpj;
    if (conn.siteContext) Object.assign(fields, { currentUrl: conn.siteContext.page.url, currentTitle: conn.siteContext.page.title });
    if (Object.keys(fields).length) await updateVisitorData(tenantId, visitor.id, fields);
    if (identity.name) visitor.name = identity.name;
    if (identity.email) visitor.email = identity.email;
    if (identity.phone) visitor.phone = identity.phone;
    if (identity.cnpj) visitor.cnpj = identity.cnpj;
    broadcastToOperators(tenantId, {
      type: "visitor_updated",
      visitorId: visitor.id,
      name: identity.name || undefined,
      email: identity.email || undefined,
      phone: identity.phone || undefined,
      cnpj: identity.cnpj || undefined,
    });
    return;
  }

  if (type === "request_whatsapp_continuation" && conn.industrial) {
    try {
      const { createSiteContinuation } = await import("./site-continuity");
      const result = await createSiteContinuation(tenantId, visitor);
      send(
        conn.ws,
        result.ok
          ? { type: "whatsapp_continuation", url: result.url, code: result.code, expiresAt: result.expiresAt }
          : { type: "whatsapp_continuation_unavailable", message: result.message },
      );
    } catch (e: any) {
      console.error("[LC WS] Erro ao gerar código de continuidade:", e?.message);
      send(conn.ws, {
        type: "whatsapp_continuation_unavailable",
        message: "Não foi possível gerar o link agora. Tente novamente em instantes.",
      });
    }
    return;
  }

  // Identificação do visitante (Onboarding Pré-Chat com Nome + CPF/CNPJ)
  if (type === "visitor_identify" || type === "SET_VISITOR_NAME") {
    const { name, doc } = payload;
    const cleanDoc = (doc || "").replace(/\D/g, "");
    const isCpf = cleanDoc.length === 11;
    const isCnpj = cleanDoc.length === 14;

    const updatedFields = {
      name: name || visitor.name,
      cpf: isCpf ? doc : null,
      cnpj: isCnpj ? doc : null,
      ...(url ? { currentUrl: url, currentTitle: title } : {}),
    };

    await updateVisitorData(tenantId, visitor.id, updatedFields);
    visitor.name = updatedFields.name;
    visitor.cpf = updatedFields.cpf;
    visitor.cnpj = updatedFields.cnpj;

    broadcastToOperators(tenantId, {
      type: "visitor_updated",
      visitorId: visitor.id,
      name,
      cpf: isCpf ? doc : undefined,
      cnpj: isCnpj ? doc : undefined,
    });
    return;
  }

  // Pageview update (nova página visitada)
  if (type === "pageview" || type === "PAGE_UPDATE") {
    if (conn.industrial) {
      const current = capturedSiteContext?.page;
      if (current) {
        const pv = await recordPageview(tenantId, visitor.id, current.url, current.title);
        await updateVisitorData(tenantId, visitor.id, { currentUrl: current.url, currentTitle: current.title });
        visitor.currentUrl = current.url;
        visitor.currentTitle = current.title;
        if (pv?.id) {
          send(conn.ws, { type: "PAGEVIEW_RECORDED", pageviewId: pv.id });
          send(conn.ws, { type: "pageview_recorded", pageviewId: pv.id });
        }
        broadcastToOperators(tenantId, {
          type: "visitor_updated",
          visitorId: visitor.id,
          currentUrl: current.url,
          currentTitle: current.title,
        });
      }
      return;
    }
    if (url) {
      const pv = await recordPageview(tenantId, visitor.id, url, title);
      await updateVisitorData(tenantId, visitor.id, {
        currentUrl: url,
        currentTitle: title,
      });
      if (pv?.id) {
        send(conn.ws, { type: "PAGEVIEW_RECORDED", pageviewId: pv.id });
        send(conn.ws, { type: "pageview_recorded", pageviewId: pv.id });
      }
      broadcastToOperators(tenantId, {
        type: "visitor_updated",
        visitorId: visitor.id,
        currentUrl: url,
        currentTitle: title,
      });
    }
    return;
  }

  // Métricas de tempo na página e rolagem (scroll depth)
  if (type === "pageview_update" || type === "PAGEVIEW_UPDATE") {
    await updatePageviewMetrics(tenantId, visitor.id, {
      pageviewId: payload.pageviewId,
      url: url || visitor.currentUrl,
      timeOnPage: payload.timeOnPage ?? payload.timeSpent,
      scrollDepth: payload.scrollDepth,
    });
    return;
  }

  // Rastreamento de cliques em CTAs, botões, WhatsApp, etc.
  if (type === "nps_rating" || type === "NPS_RATING") {
    const rating = Number(payload.rating);
    if (Number.isFinite(rating) && rating >= 1 && rating <= 5) {
      await saveMessage(tenantId, chat.id, "visitor", `[Avaliação NPS: ${rating}/5 estrelas]`);
    }
    return;
  }
  if (type === "click_event" || type === "CLICK_EVENT") {
    const clickEvt = await recordClickEvent(
      tenantId,
      visitor.id,
      payload.clickType || payload.eventType || "cta_click",
      {
        url: url || visitor.currentUrl,
        title: title || visitor.currentTitle,
        elementId: payload.elementId,
        elementText: payload.elementText,
        clickType: payload.clickType || payload.eventType,
      },
    );
    broadcastToOperators(tenantId, {
      type: "visitor_click",
      visitorId: visitor.id,
      clickEvent: clickEvt,
    });
    return;
  }

  const clientMessageId =
    typeof payload.messageId === "string" && payload.messageId.length <= 200
      ? payload.messageId
      : undefined;
  const stableId = clientMessageId
    ? "lc_" +
      crypto
        .createHash("sha256")
        .update(tenantId + ":" + visitor.id + ":" + clientMessageId)
        .digest("hex")
    : undefined;
  const acknowledge = (msg: { duplicate?: boolean }) => {
    if (clientMessageId) send(conn.ws, { type: "message_ack", messageId: clientMessageId });
    return msg.duplicate === true;
  };

  // ── Mensagem de texto (com Debounce, Stop & Restart e Fragmentação) ──
  const userText = conn.industrial ? clampSiteText(content || payload.text) : content || payload.text;
  if ((type === "message" || type === "visitor_message" || type === "CHAT_MESSAGE") && userText) {
    // Salva imediatamente no banco para o histórico
    const savedMsg = await saveMessage(
      tenantId,
      chat.id,
      "visitor",
      userText,
      stableId ? { id: stableId } : {},
    );
    let industrialText = userText;
    let attachmentItem: Partial<Parameters<typeof handleIndustrialSiteMessage>[2]> | null = null;
    if (conn.industrial && userText.includes("[Anexo_Cliente:")) {
      try {
        const { extractLegacyAttachmentFromText } = await import("./chat-upload-store");
        const extracted = extractLegacyAttachmentFromText(userText);
        if (extracted.attachment) {
          industrialText = extracted.cleanText || `[Arquivo: ${extracted.attachment.fileName}]`;
          attachmentItem = {
            mediaType: extracted.attachment.mediaType,
            mimeType: extracted.attachment.mimeType,
            mediaBase64: extracted.attachment.base64,
            aiMedia: true,
            fileName: extracted.attachment.fileName,
          };
        }
      } catch {}
    }
    if (conn.industrial) {
      await handleIndustrialSiteMessage(tenantId, visitor, {
        siteMessageId: savedMsg.id,
        text: industrialText,
        ...(attachmentItem || {}),
        siteContext: conn.siteContext,
      });
      acknowledge(savedMsg);
      return;
    }
    if (acknowledge(savedMsg)) return;
    if (isNoise(userText)) return; // guardar/confirmar antes de suprimir efeitos de IA

    // Notifica operadores em tempo real
    broadcastToOperators(tenantId, {
      type: "new_message",
      chatId: chat.id,
      visitorId: visitor.id,
      messageId: savedMsg.id,
      sender: "visitor",
      content: userText,
    });

    // Se operador já assumiu, não acionar IA
    if (chat.status === "operator_took_over") {
      return;
    }

    // Encaminha para o motor de Debounce & Stop-and-Restart da Valentina
    LiveChatDebouncer.getInstance().pushIncomingMessage(
      tenantId,
      visitor,
      chat,
      {
        type: "text",
        content: userText,
        receivedAt: new Date(),
      },
      (p) => send(conn.ws, p),
      (p) => broadcastToOperators(tenantId, p),
    );
    return;
  }

  // ── Mensagem de Áudio ──────────────────────────────
  if (type === "visitor_audio" || type === "audio") {
    const { audioBase64, mimeType = "audio/webm", durationSec = 0 } = payload;
    if (!audioBase64) return;

    const mediaDataUrl = audioBase64.startsWith("data:")
      ? audioBase64
      : `data:${mimeType};base64,${audioBase64}`;

    const persistedAudio = await persistDataUrlToObjectStorage({
      tenantId,
      rawValue: mediaDataUrl,
      namespace: "livechat",
      fileName: "audio-visitante.webm",
    });
    const storedAudioUrl = persistedAudio.value || mediaDataUrl;

    const savedAudio = await saveMessage(tenantId, chat.id, "visitor", "[Áudio do visitante]", {
      ...(stableId ? { id: stableId } : {}),
      contentType: "audio",
      mediaUrl: storedAudioUrl,
      mediaType: mimeType,
    });
    if (conn.industrial) {
      await handleIndustrialSiteMessage(tenantId, visitor, {
        siteMessageId: savedAudio.id,
        text: "",
        mediaType: "audio",
        mimeType: String(mimeType || "audio/webm").split(";")[0].trim() || "audio/webm",
        mediaBase64: audioBase64,
        fileName: "audio-visitante.webm",
        siteContext: conn.siteContext,
      });
      acknowledge(savedAudio);
      return;
    }
    if (acknowledge(savedAudio)) return;

    broadcastToOperators(tenantId, {
      type: "new_message",
      chatId: chat.id,
      visitorId: visitor.id,
      sender: "visitor",
      content: "[Áudio do visitante]",
      contentType: "audio",
      mediaUrl: storedAudioUrl,
      durationSec,
    });

    if (chat.status === "operator_took_over") return;

    // Transcreve áudio com Vertex AI Gemini Flash
    let transcribedText = "";
    try {
      const { vertexAi } = await import("../vertex-ai");
      const cleanMimeType = (mimeType || "audio/webm").split(";")[0].trim() || "audio/webm";
      const cleanBase64 = audioBase64.replace(/^data:[^;]+;base64,/, "");
      const rawTranscription = await vertexAi.generateText(
        [
          { inlineData: { mimeType: cleanMimeType, data: cleanBase64 } },
          {
            text: "Você é um transcritor de áudio em português brasileiro. Transcreva fielmente o que a pessoa falou. Se o áudio for inaudível, vazio ou puro ruído, responda apenas: [INAUDIVEL]",
          },
        ],
        "gemini-2.5-flash",
        undefined,
        {
          feature: "call_transcription",
          tenantId,
          metadata: { chatId: chat.id, visitorId: visitor.id },
        },
      );
      const cleaned = (rawTranscription || "").trim();
      if (cleaned && !cleaned.includes("[INAUDIVEL]")) {
        transcribedText = cleaned;
      }
    } catch (err: any) {
      console.error("[LC WS] Erro ao transcrever áudio do visitante:", err?.message);
    }

    const promptToProcess = transcribedText
      ? `[Áudio transcrito do visitante]: "${transcribedText}"`
      : "[O visitante enviou uma mensagem de áudio curta]";

    LiveChatDebouncer.getInstance().pushIncomingMessage(
      tenantId,
      visitor,
      chat,
      {
        type: "audio",
        content: promptToProcess,
        mediaUrl: storedAudioUrl,
        durationSec,
        receivedAt: new Date(),
      },
      (p) => send(conn.ws, p),
      (p) => broadcastToOperators(tenantId, p),
    );
    return;
  }

  // ── Mensagem com Anexo / Mídia (Foto, Vídeo, PDF, Planilha, RAR) ──
  if (type === "visitor_media" || type === "media") {
    const {
      fileBase64,
      fileName = "arquivo",
      fileType = "application/octet-stream",
      fileSize = 0,
    } = payload;
    if (!fileBase64) return;

    const isImg = fileType.startsWith("image/");
    const isVid = fileType.startsWith("video/");
    const contentType = isImg ? "image" : isVid ? "video" : "document";

    const rawMediaDataUrl = fileBase64.startsWith("data:")
      ? fileBase64
      : `data:${fileType || "application/octet-stream"};base64,${fileBase64}`;
    const persistedMedia = await persistDataUrlToObjectStorage({
      tenantId,
      rawValue: rawMediaDataUrl,
      namespace: "livechat",
      fileName: String(fileName || "arquivo").slice(0, 200),
    });
    const storedMediaUrl = persistedMedia.value || fileBase64;

    const savedFile = await saveMessage(
      tenantId,
      chat.id,
      "visitor",
      payload.text || `[Arquivo: ${fileName}]`,
      {
        ...(stableId ? { id: stableId } : {}),
        contentType,
        mediaUrl: storedMediaUrl,
        fileName,
        mediaType: fileType,
      },
    );
    if (conn.industrial) {
      const isPdf = fileType === "application/pdf";
      await handleIndustrialSiteMessage(tenantId, visitor, {
        siteMessageId: savedFile.id,
        text: clampSiteText(payload.text) || `[Arquivo: ${String(fileName).slice(0, 200)}]`,
        mediaType: isImg ? "image" : "document",
        mimeType: fileType,
        mediaBase64: fileBase64,
        aiMedia: isImg || isPdf,
        fileName: String(fileName).slice(0, 200),
        siteContext: conn.siteContext,
      });
      acknowledge(savedFile);
      return;
    }
    if (acknowledge(savedFile)) return;

    broadcastToOperators(tenantId, {
      type: "new_message",
      chatId: chat.id,
      visitorId: visitor.id,
      sender: "visitor",
      content: payload.text || `[Arquivo: ${fileName}]`,
      contentType,
      mediaUrl: storedMediaUrl,
      fileName,
      fileSize,
    });

    if (chat.status === "operator_took_over") return;

    // Extrai conteúdo real do anexo (leitura de imagem, tabela de planilha, texto de PDF/DOCX)
    const mediaContent = await extractMediaContent(fileBase64, fileName, fileType);
    const mediaPrompt = `${mediaContent.extractedSummary || `[O cliente enviou o anexo "${fileName}"]`} ${payload.text ? `com a mensagem: "${payload.text}"` : ""}`;

    LiveChatDebouncer.getInstance().pushIncomingMessage(
      tenantId,
      visitor,
      chat,
      {
        type: "media",
        content: mediaPrompt,
        mediaUrl: storedMediaUrl,
        fileName,
        fileSize,
        inlineAttachment: mediaContent.inlineData,
        receivedAt: new Date(),
      },
      (p) => send(conn.ws, p),
      (p) => broadcastToOperators(tenantId, p),
    );
    return;
  }
}

// ── Handler de mensagens do OPERADOR ─────────────────────────────────────────

async function handleOperatorMessage(conn: LcConnection, rawData: string) {
  try {
    const session = await authorizeOperatorConnection(conn);
    if (!session) return;
    const payload = JSON.parse(rawData);
    const { type, chatId, messageId } = payload;
    let visitorId: string | undefined = payload.visitorId;
    const content = typeof payload.content === "string" ? payload.content.slice(0, 4000) : "";
    const { tenantId } = conn;

    let applied: Awaited<ReturnType<typeof applyOperatorChatAction>> | undefined;
    if (["operator_message", "take_over", "release_to_ai", "close_chat"].includes(type)) {
      if (usesIndustrialSiteCore(tenantId)) {
        send(conn.ws, {
          type: "error",
          code: "USE_CONVERSATIONS",
          message: "Atenda este visitante pelo módulo de Conversas.",
        });
        return;
      }
      if (typeof chatId !== "string" || !chatId || chatId.length > 160) { send(conn.ws, { type: "error", code: "BAD_REQUEST" }); return; }
      applied = await applyOperatorChatAction(tenantId, chatId, session.operator.id, type, session.permissions.chat, content);
      visitorId = applied.chat.visitorId;
    }

    // Operador enviando mensagem ao visitante
    if (type === "operator_message" && chatId && content) {
      const savedMsg = applied!.message!;

      // Envia ao visitante
      const visitorConn = [...visitorConnections.values()].find(
        (c) => c.chatId === chatId && c.tenantId === tenantId,
      );
      if (visitorConn) {
        send(visitorConn.ws, {
          type: "message",
          chatId,
          messageId: savedMsg.id,
          sender: "operator",
          content,
        });
      }

      // Broadcast para outros operadores
      broadcastToOperators(tenantId, {
        type: "new_message",
        chatId,
        visitorId,
        sender: "operator",
        content,
      });
      return;
    }

    // Operador assumindo conversa
    if (type === "take_over" && chatId && conn.operatorId) {
      if (visitorId) {
        LiveChatDebouncer.getInstance().clearSession(visitorId);
      }

      broadcastToOperators(tenantId, {
        type: "operator_took_over",
        chatId,
        visitorId,
        operatorId: conn.operatorId,
      });

      // Notifica o visitante
      const visitorConn = [...visitorConnections.values()].find(
        (c) => c.chatId === chatId && c.tenantId === tenantId,
      );
      if (visitorConn) {
        send(visitorConn.ws, {
          type: "operator_joined",
          message: "Um de nossos especialistas entrou na conversa.",
        });
      }
      return;
    }

    // Operador devolvendo para IA
    if (type === "release_to_ai" && chatId) {
      broadcastToOperators(tenantId, { type: "released_to_ai", chatId, visitorId });
      return;
    }

    // Operador encerrando chat
    if (type === "close_chat" && chatId) {
      if (visitorId) {
        LiveChatDebouncer.getInstance().clearSession(visitorId);
      }

      const visitorConn = [...visitorConnections.values()].find(
        (c) => c.chatId === chatId && c.tenantId === tenantId,
      );
      if (visitorConn) {
        send(visitorConn.ws, {
          type: "chat_closed",
          message: "Atendimento encerrado pelo operador. Obrigado!",
        });
      }
      broadcastToOperators(tenantId, { type: "chat_closed", chatId, visitorId });
      return;
    }
  } catch (e: any) {
    send(conn.ws, { type: "error", code: e?.code ?? "INTERNAL_ERROR", message: e?.statusCode ? e.message : "Não foi possível alterar o atendimento." });
    console.error("[LC WS] Erro ao processar mensagem do operador:", e?.message);
  }
}
