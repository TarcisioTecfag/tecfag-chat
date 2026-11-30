export type WhatsAppProviderType = "baileys" | "meta";

export type DeliveryStatus =
  "pending" | "sending" | "accepted" | "delivered" | "read" | "failed" | "unknown";

export type MessageDirection = "in" | "out";

export interface UniversalOutboundMessage {
  whatsappConnectionId?: string | null; // resolved from the server conversation
  idempotencyKey?: string; // clientMessageId para evitar duplicidade de envio
  tenantId: string;
  conversationId: string;
  recipientPhone: string;
  recipientUserId?: string; // BSUID da Meta, resolvido no servidor por tenant e contato
  text?: string;
  mediaUrl?: string;
  mediaType?: "image" | "audio" | "video" | "document" | "sticker";
  fileName?: string;
  quotedMessageId?: string;
  templateName?: string;
  templateLanguage?: string;
  templateComponents?: any[];
  operatorId?: string | null;
  senderType?: "agent" | "bot";
  senderName?: string;
  senderId?: string;
  isInternalNote?: boolean;
}

export interface UniversalOutboundResult {
  success: boolean;
  messageId: string;
  externalId?: string;
  status: DeliveryStatus;
  error?: string;
  code?: string;
  sentAtISO?: string;
}

export interface UniversalInboundMedia {
  url?: string;
  mediaType?: "image" | "audio" | "video" | "document" | "sticker";
  mimeType: string;
  fileName?: string;
  fileSize?: number;
  localPath?: string;
  dataBuffer?: Buffer;
}

export interface UniversalInboundMessage {
  whatsappConnectionId?: string | null;
  externalEventId: string; // provider:tenantId:externalId para deduplicação em pending_inbounds
  tenantId: string;
  provider: WhatsAppProviderType;
  fromPhone: string;
  fromUserId?: string;
  whatsappUsername?: string | null;
  senderName?: string;
  text?: string;
  media?: UniversalInboundMedia;
  quotedExternalId?: string;
  timestamp: Date;
  rawPayload?: any;
}

export interface ChannelSettings {
  tenantId: string;
  activeProvider: WhatsAppProviderType;
  connectionStatus: "disconnected" | "connecting" | "connected" | "qr_ready" | "error";
  connectionVersion: number;
  baileysPhoneNumber?: string | null;
  metaPhoneNumberId?: string | null;
  metaBusinessAccountId?: string | null;
  metaAccessToken?: string | null;
  metaVerifyToken?: string | null;
  metaAppSecret?: string | null;
  lastError?: string | null;
}

export interface WhatsAppAdapter {
  readonly provider: WhatsAppProviderType;
  send(
    tenantId: string,
    message: UniversalOutboundMessage,
  ): Promise<{
    externalId: string;
    status: DeliveryStatus;
    error?: string;
    retryable?: boolean;
    quoteDropped?: boolean;
  }>;
  getStatus(tenantId: string): Promise<{
    status: "disconnected" | "connecting" | "connected" | "qr_ready" | "error";
    phone?: string;
    details?: any;
  }>;
  connect?(tenantId: string, options?: any): Promise<void>;
  disconnect?(tenantId: string): Promise<void>;
  testCredentials?(
    tenantId: string,
    config?: Partial<ChannelSettings>,
  ): Promise<{
    valid: boolean;
    error?: string;
    details?: any;
  }>;
}
